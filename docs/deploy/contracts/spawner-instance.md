# 契约 1/3：Spawner ↔ 用户实例

> 版本：v0.1（M0 草案）｜状态：待评审（评审方 Devin）｜日期：2026-12-03
> 契约所有者：TASK-0.2｜实现方：TASK-1.1（study-lite profile）、TASK-1.2（实例镜像）、TASK-3.3（生命周期）、TASK-3.4（反向代理）、TASK-4.1/4.2（加固）
> 消费方：M1、M3、M4、M6；下游契约：[instance-gateway.md](instance-gateway.md)、[instance-backend.md](instance-backend.md)
> 依据：`DEPLOY-PLAN.md` §2；DeepSeek Harness `@deepseek-ai/dsh@0.2.3-alpha.3` 源码；SPIKE-02（进行中，报告尚未产出）
> 规范用语：**必须**（MUST）、**应当**（SHOULD）、**可以**（MAY）。凡标注 **[待验证]** 的结论，以 SPIKE-02 报告为准；在报告产出前按本文实现，但必须在 PR 中显式列出依赖项。

---

## 1. 范围与信任边界

本契约规定 Spawner（L2）如何创建、启动、探活、代理和销毁一个用户 Harness 实例（L3），以及实例内部必须满足的启动契约。**不**规定模型网关（见契约 2）和研学后端（见契约 3）。

信任边界只有一条：**容器边界**。Harness 是单主人设计，实例内 token 持有者就是 `owner`，内置沙箱只限制文件写入，不限制网络和进程可见性（`DEPLOY-PLAN.md` §1.3）。因此：

| 角色 | 信任级别 | 必须遵守 |
|---|---|---|
| Spawner | 完全可信，唯一持有实例 owner token 的一方 | 不把 token 交给浏览器；不把真实模型/生图密钥写入实例 |
| 用户浏览器 | 不可信 | 只持有 Spawner 自己的 HttpOnly 会话 Cookie，永远看不到实例 token |
| 实例内 Agent | 等同于用户本人 | 只持有虚拟密钥与租户凭据；只能访问网关与研学后端 |
| 实例容器 | 不可信执行环境 | gVisor、非 root、只读根文件系统、出站白名单 |

> **安全前提**：study-lite preset 必须不提供 shell、终端、文件读写工具（`plugins/study-material-design/cordis.patch.yml` 已禁用 `ui-sidebar-terminal` / `ui-sidebar-files`，preset 不含 `tool-bash`/`tool-fs`）。实例 token 只存在于进程内存与容器 stdout；若 preset 被改动而暴露了文件工具，token 的可信边界即失效。

---

## 2. 术语

| 术语 | 含义 |
|---|---|
| 实例（instance） | 一个租户一个 Harness 容器，绑定一个数据卷 |
| 租户（tenant） | Spawner 用户的一对一隔离主体；`tenantId` 是数据隔离键 |
| authority | HTTP `Host` 头的值；明文 HTTP 下是 `host:port`，HTTPS 下是 `origin`（源码 `requestAudience`） |
| 页面 Cookie | 根路径 token 交换后签发的 v1 Cookie，用于 HTML/静态资源 |
| API Cookie | `/connect` 交换后签发的 v2 Cookie，用于 `/api/remote.mux` WebSocket |
| 预热实例（prewarmed） | 已启动并完成探活、但尚未分配给具体租户的实例 |

---

## 3. 启动参数（完整表）

实例入口固定执行（参数由 entrypoint 组装，不允许用户覆盖）：

```sh
exec dsh study-lite \
  --host "$(hostname -i | awk '{print $1}')" \
  --port 3180 \
  --no-open
```

| 参数 | 必填 | 取值 | 说明 |
|---|---|---|---|
| `<profile>`（位置参数） | 是 | `study-lite` | 线上精简 profile，由 TASK-1.1 交付；位于 `$DSH_HOME/profiles/study-lite` |
| `--host <ip>` | 是 | 容器主网卡 IPv4，例如 `172.18.0.7` | **必须是具体 IP 字面量**。`dsh-host-webserver` 明确拒绝通配地址（`0.0.0.0`/`::`），见 `dsh-host-webserver/lib/index.js` 的 `Config.host` 校验。不能用 `127.0.0.1`，因为 Spawner 在容器外 |
| `--port <n>` | 是 | `3180` | 实例内监听端口；不对宿主机 publish |
| `--no-open` | 是 | — | 禁止尝试打开浏览器 |
| `--public-url <url>` | 否 | `http://<容器IP>:3180` | **仅用于打印/广告**，不授予信任（源码注释：grants no trust）。默认不传亦可 |
| `--trusted-host <authority>` | 否 | 用户可见域名，例如 `app.example.com` | 仅当 Spawner 选择「保留浏览器 Host 原样转发」方案时需要；默认方案（改写 Host）不需要。见 §10.2 |
| `--tls-cert` / `--tls-key` | 否 | — | **禁止使用**。TLS 在 Caddy 终止，实例只听明文 HTTP |
| `--patch <path>` | 否 | — | 默认不用；profile 已固化配置。仅调试时允许 |

**硬性约束**

1. `--host` 输出的 IP 在容器重启后可能变化。Spawner 必须在每次启动后重新读取容器 IP，并重新完成 §7 的 token 交换（Cookie 的 authority 绑定了 `host:port`）。
2. 不允许把 `--dump-config` 之类的调试参数带入生产。
3. 一个数据卷同一时刻**只能**挂载给一个容器；Spawner 必须在创建前加租户级锁。

---

## 4. 环境变量全表

环境变量由 Spawner 在 `docker create` 时注入，entrypoint 只做校验和派生，不允许从外部文件读取未声明变量。

### 4.1 运行时与路径

| 变量 | 必填 | 取值/示例 | 说明 |
|---|---|---|---|
| `DSH_HOME` | 是 | `/data/dsh-home` | Harness home；所有会话、凭据、附件、缓存、日志都在此 |
| `HOME` | 是 | `/data/home` | 某些依赖会写 `~/.cache`；必须可写 |
| `TMPDIR` | 是 | `/tmp` | tmpfs，`noexec,nosuid,nodev` |
| `PATH` | 是 | `/opt/node/bin:/usr/local/bin:/usr/bin:/bin` | 镜像内固定 |
| `NODE_ENV` | 是 | `production` | |
| `NODE_OPTIONS` | 否 | `--max-old-space-size=512` | 与 768MB 容器上限留出余量 |
| `TZ` | 是 | `Asia/Shanghai` | 日志与额度自然日对齐 |
| `LANG` / `LC_ALL` | 是 | `C.UTF-8` | 中文文件名与排序 |
| `DSH_CLIENT_VERSION` | 否 | 镜像版本号 | 供产品遥测使用；不含敏感信息 |

### 4.2 身份与租户

| 变量 | 必填 | 取值/示例 | 说明 |
|---|---|---|---|
| `YX_INSTANCE_ID` | 是 | `inst_7f3a…` | Spawner 实例 ID，用于日志关联 |
| `YX_TENANT_ID` | 是 | `t_9c1b…` | 与租户凭据 `sub` 一致；仅用于日志/展示，**不得**作为后端鉴权依据 |
| `YX_TENANT_TOKEN` | 是 | `<JWT>`（格式见契约 3 §3.2） | 租户凭据 JWT；格式与校验见 [instance-backend.md](instance-backend.md) §3 |
| `YX_TENANT_TOKEN_FILE` | 否 | `/data/tenant/token` | 与 `YX_TENANT_TOKEN` 二选一；文件权限 `0400`，owner 为容器运行用户 |
| `YX_TENANT_TOKEN_TTL_SECONDS` | 否 | `86400` | 供插件判断是否需要提示重新签发；**不是**信任依据 |

### 4.3 模型网关

| 变量 | 必填 | 取值/示例 | 说明 |
|---|---|---|---|
| `YX_GATEWAY_VIRTUAL_KEY` | 是 | `sk-yx-…` | 用户虚拟密钥；**唯一**允许出现在实例内的模型凭据 |
| `MINIMAX_CN_API_KEY` | 条件 | 同 `YX_GATEWAY_VIRTUAL_KEY` | 若 study-lite 继续使用 `dsh-llm-pi-ai` 的 `minimax-cn` provider（其 `apiKeyEnv` 固定为该名），必须映射到同一虚拟密钥 |
| `YX_GATEWAY_BASE_URL` | 是 | `http://gateway:4000` | 文本模型基址。`minimax-cn` 走 Anthropic Messages，SDK 会追加 `/v1/messages`，所以**不要**带 `/v1`；若改用 OpenAI 兼容 provider，则应为 `http://gateway:4000/v1` |
| `YX_IMAGE_GATEWAY_BASE_URL` | 是 | `http://gateway:4000/v1` | 生图基址；`dsh-image-gen` 会在其后追加 `images/generations` / `images/edits` |
| `DSH_IMAGE_GEN_OPENAI_COMPAT_KEY` | 是 | 同 `YX_GATEWAY_VIRTUAL_KEY` | **dsh-image-gen 0.12.5 硬编码的环境变量名**（`lib/index.js` 中 `OPENAI_COMPAT_API_KEY_ENV`），不能改名 |

> **真实密钥禁令**：`MINIMAX_API_KEY`、`DSH_IMAGE_GEN_OPENAI_COMPAT_KEY` 的**真实上游值**、任何 `sk-` 真实密钥、云厂商 AK/SK 一律不得进入容器。容器内只允许网关签发的虚拟密钥，且该密钥只能访问网关。
>
> **启动环境快照**：`dsh-credentials-local` 在启动时冻结启动环境快照；启动后再 export 的变量不会被看到（见其 README「启动环境」）。因此所有凭据变量必须在容器进程启动前就位。

### 4.4 研学后端

| 变量 | 必填 | 取值/示例 | 说明 |
|---|---|---|---|
| `YX_STUDY_API_BASE` | 是 | `http://study-backend:8896` | study-lite 的 `cordis.patch.yml` 应通过 `!!js process.env.YX_STUDY_API_BASE` 注入 `studyApiBase` |
| `YX_STUDY_TENANT_HEADER` | 否 | `authorization` | 插件附加租户凭据的请求头名；默认 `authorization`，值形如 `Bearer <jwt>` |

### 4.5 明确禁止出现在实例内的变量

| 变量/内容 | 原因 |
|---|---|
| 真实上游模型/生图密钥 | 只允许存在网关 |
| `LITELLM_MASTER_KEY` | 网关管理密钥，只允许在宿主机 |
| 云厂商 AK/SK、COS 密钥、SMS 密钥 | 实例不需要 |
| `TENANT_TOKEN_SECRET` | 租户凭据签名密钥，只允许 Spawner 与研学后端持有 |
| 其他租户的 `YX_TENANT_TOKEN` / 虚拟密钥 | 严格一租户一实例 |

---

## 5. 数据卷与文件布局

| 挂载点 | 类型 | 内容 | 生命周期 | 说明 |
|---|---|---|---|---|
| `/data` | 命名卷/绑定卷，rw | 租户全部持久数据 | 随实例创建，随「销毁」删除；「停止」保留 | 唯一可写目录 |
| `/data/dsh-home` | 位于 `/data` 内，rw | `sessions/`、`storages/`、`attachments/`、`cache/`、`logs/`、`image-gen/`、`.credentials.yaml`、`.anonymous-user-id`、`profiles/` | 同上 | 对应 `DSH_HOME` |
| `/data/workspace` | 位于 `/data` 内，rw | Agent 工作目录（进程 cwd） | 同上 | 无文件工具的 preset 也用它承载附件落盘 |
| `/data/home` | 位于 `/data` 内，rw | `HOME` | 同上 | 缓存目录 |
| `/data/tenant/token` | 文件，`0400` | 租户 JWT（若使用 `YX_TENANT_TOKEN_FILE`） | 每次启动重写 | 不允许进入日志 |
| `/data/dsh-home/profiles/study-lite` | 指向镜像内 `/opt/study-lite` 的符号链接或只读复制 | profile 配置 | 随镜像 | entrypoint 首次启动创建；profile 本身只读 |
| `/tmp` | tmpfs，rw | 临时文件 | 容器生命周期 | `noexec,nosuid,nodev`，建议 64MB |
| `/`、`/app`、`/opt` | 只读 | 运行时、profile、Node | 镜像 | 任何写入必须失败 |

**边界情况**

- `/data` 卷已存在但 `profiles/study-lite` 缺失：entrypoint 必须重建符号链接，而不是把 profile 写进卷（避免版本漂移）。
- 卷被两个容器同时挂载：Spawner 必须通过租户锁阻止；否则会话/凭据文件会互相覆盖。
- 卷写满：容器内写入失败；Spawner 必须把磁盘用量纳入监控（M7），并在创建前检查剩余空间。
- `.credentials.yaml` 包含 `client-connection/browser-session` 签名密钥；它是实例自己的凭据，不是上游密钥，但仍不得导出或写入日志。
- **profile 目录可能被 dsh 写入**（例如 `.plugin-manager/`）：entrypoint 必须把这类子目录指向 `/data` 下的可写路径，同时保持 profile 配置本身只读；不能因为启动写入而把 profile 源码复制进用户卷。**[待验证 S1-5]**
- 进程 cwd 必须是 `/data/workspace`；entrypoint 在 exec 前 `cd` 到该目录。

---

## 6. 端口与网络

| 端口/方向 | 对端 | 用途 | 是否对外暴露 |
|---|---|---|---|
| `3180/tcp` 入站 | `spawner` 容器 | HTTP + WebSocket 代理 | 否，只在 `tenant-net` |
| 出站 `gateway:4000` | 模型网关 | 文本、生图 | 白名单 |
| 出站 `study-backend:8896` | 研学后端 | 数据 API | 白名单 |
| DNS `127.0.0.11:53` | Docker 内嵌 DNS | 解析上述服务名 | 允许 |
| 其他出站 | 任意 | — | **默认拒绝**（TASK-4.2，nftables） |

- 实例容器不得 publish 任何端口到宿主机。
- `tenant-net` 必须禁止容器之间互访（`DEPLOY-PLAN.md` §2.3）。
- 云元数据地址 `169.254.169.254`、宿主机网关、其他容器必须不可达。

---

## 7. 健康检查

上游没有专用 `/health` 端点。健康检查必须基于「HTTP 监听 + 认证链路 + 页面可服务」三层，**不得**触发任何模型调用。

### 7.1 探针定义

| 探针 | 请求 | 期望 | 超时 | 频率 | 失败判定 |
|---|---|---|---|---|---|
| Liveness（存活） | `GET /connect`（不带 token） | `401`，`content-type: text/plain`，body 含 `authentication required` | 1s | 5s | 连续 3 次失败 → 实例不健康 |
| Readiness（就绪） | 见 §7.2 的交换流程 | 最终 `GET /` 带页面 Cookie 返回 `200` 且 `content-type` 为 `text/html` | 单步 1s，总预算 15s | 启动时每 500ms，就绪后 30s | 总预算内未就绪 → `failed` |

> `GET /connect` 不带 token 返回 401 是**预期成功**：它证明 3180 端口在监听、`host-authentication-token` 插件已挂载。若返回连接拒绝或 5xx，则实例未就绪。

### 7.2 就绪判定流程（Spawner 侧）

1. 从容器 stdout 捕获入口 URL（§8.1），取出 `token`。
2. `GET http://<容器IP>:3180/?token=<token>`，`Host` 自动为 `<容器IP>:3180`，期望 `303` + `Set-Cookie`（页面 Cookie）。
3. 用该 Cookie 请求 `GET http://<容器IP>:3180/`，期望 `200 text/html`。
4. 可选深度检查：`GET /api/...` 不必要；不要为了探活创建会话或调用模型。
5. 以上全部通过 → `ready`；任一步超时 → 重试一次，仍失败 → `failed`，保留容器日志供排障。

### 7.3 边界情况

- 实例启动后 stdout 被缓冲：entrypoint 必须以行缓冲/不缓冲方式输出，或 Spawner 同时读取启动报告（`$DSH_HOME/logs/`）作为兜底；但报告可能含 token，**不得**让用户可读。
- 容器 IP 变化：旧 Cookie 失效；必须重新走 §7.2。
- 端口被占用（同一容器内残留进程）：进程启动失败并退出；Spawner 应视为 `failed`，不要盲目重启。
- 实例进程存活但页面 500：视为 `failed`；健康检查不能只看 TCP。
- 健康检查期间实例正在重启（插件热重载）：允许 1 次重试，避免误杀。

---

## 8. Token 注入

### 8.1 源码已确认的事实（0.2.3-alpha.3）

| 事实 | 源码位置 |
|---|---|
| 启动 token 是**每个进程随机生成**的 32 字节 base64url，保存在进程级 Map 中；**没有**环境变量或配置项可以固定指定 | `dsh-host-authentication-token/src/browser-auth.ts:73-79`、`:270` |
| Web 运行时把入口 URL 打印到 stdout：`dsh web: http://<host>:<port>/?token=<token>` | `dsh-host-authentication-token/src/index.ts:147-150`（`webserver/entry-url`）；`dsh-web-app/lib/index.js:179-181` |
| `GET /?token=<唯一值>` 成功时返回 `303`、`Set-Cookie`（v1 页面 Cookie）、`Location: ./`；token 缺失/错误/多个 → `401` | `browser-auth.ts:315-348` |
| `GET /connect?token=<唯一值>` 成功时返回 `302`、`Set-Cookie`（v2 API Cookie）、`Location: ./api/remote.mux`；失败 `401`。可选查询参数 `interactions=answer\|none`，**省略时默认 `none`**；重复声明或非法值返回 `400` | `browser-auth.ts:376-406`；`CONNECT_PATH = '/connect'`（`dsh-client-connection`） |
| `interactions=none` 的 API Peer 不能转发人工交互事件：`dsh-api-gateway` 的 `requireInteractions` 会抛 `gateway/interactions-forbidden` | `dsh-api-gateway/src/index.ts:1220-1226` |
| Cookie 名 = `dsh-auth-` + base64url(sha256(authority))；authority = 明文 HTTP 下的 `host:port` | `browser-auth.ts:19,129`、`requestAudience` |
| 页面 Cookie 版本 v1、API Cookie 版本 v2，**同名**；服务端按版本区分用途 | `browser-auth.ts:410-430` |
| WebSocket `/api/remote.mux` 只接受 v2 API Cookie；一个 API Cookie 只允许一条 Socket，重复关联返回 `409`；Socket 关闭会**撤销**该 API 凭据 | `dsh-host-authentication-token/src/index.ts:70-145`；README「使用方式」 |
| `/api` 浏览器信任围栏：`Host` 必须是 loopback、监听器绑定地址或 `--trusted-host` 声明；若带 `Origin`，必须与 `Host` 同 authority | `dsh-client-connection/lib/index.js:230-263` |
| `cookieMaxAgeDays` 默认 30 天；签名密钥持久化在 `$DSH_HOME/.credentials.yaml` 的 `client-connection/browser-session` 记录 | `browser-auth.ts:238-247`；`Config` 默认值 |

### 8.2 Spawner 必须执行的过程

1. **捕获 token**：启动容器后，从 stdout 匹配正则
   入口 URL 形如 `dsh web: http://<host>:<port>/?token=<token>`；token 只保存在 Spawner 内存，不要打印到日志。
   超时 15s；未捕获 → `failed`。
2. **建立页面会话**：以 `Host: <容器IP>:3180` 请求 `GET /?token=<token>`，保存 `Set-Cookie` 的完整 `name=value` 到 `pageCookie`。
3. **建立 API 会话**：每个并发 WebSocket 连接**各**执行一次 `GET /connect?token=<token>&interactions=answer`，把该次 `Set-Cookie` 保存到一个 `apiCookie` 槽位。`/connect` 每次调用都会创建一个新的 API Peer 并签发新的 v2 Cookie；不同槽位的 Cookie 可以并存。页面 Cookie 与 API Cookie **同名但用途不同**，必须分开保存，绝不能合并进同一个 Cookie 罐。`interactions=answer` **必须**显式传入：省略时 API Peer 为 `none`，研学 UI 的确认/交互事件会被网关以 `gateway/interactions-forbidden` 拒绝；只有纯只读客户端才可以省略。
4. **按路径选择 Cookie**：HTML/静态资源/普通 HTTP API 使用 `pageCookie`；每个 `/api/remote.mux` WebSocket 升级使用它自己的 `apiCookie` 槽位。一个 v2 Cookie 只能对应一条上游 Socket；同一 Cookie 的第二次升级会被上游以 `409` 拒绝。
5. **WebSocket 关闭/重连**：该槽位的 v2 Cookie 随 Socket 关闭被撤销；**丢弃该槽位**，重连时重新执行第 3 步换新 Cookie（启动 token 在进程生命周期内始终有效，**不要丢弃**）。不要复用已关闭槽位的 Cookie，也不要把两个下游连接复用到同一条上游 Socket。
6. **实例重启**：容器 IP 可能变化，launch token 也会变化；必须重新执行第 1–4 步。页面签名密钥若卷未变则仍有效，旧页面 Cookie 可能继续可用，但不要依赖。
7. **代用户认证**：转发请求时注入上述 Cookie；**删除**浏览器带来的同名 Cookie；**丢弃**实例响应中的 `Set-Cookie`，不转发给浏览器。
8. **不落盘**：launch token 与实例 Cookie 只保存在 Spawner 内存或加密的运行时存储；不得写入数据库明文字段、日志、审计记录。

### 8.3 Authority / Host 规则

默认方案：Spawner 向上游发送 `Host: <容器IP>:3180`，并把 `Origin`（若有）改写为 `http://<容器IP>:3180`，满足同 authority 围栏。这样：

- Cookie authority 与请求 authority 一致；
- 不需要 `--trusted-host`；
- 浏览器永远看不到实例 authority。

替代方案（仅当 SPIKE-02 要求保留用户可见 Host 时）：启动时加 `--trusted-host <用户域名>`，Spawner 原样转发 `Host`；此时 Cookie authority 是用户域名，需要按域名重新交换。**默认不采用**。

### 8.4 [待验证] SPIKE-02 未决项

| 编号 | 问题 | 当前结论 | 备选 |
|---|---|---|---|
| S2-1 | 能否在启动时固定 token（如 `DSH_LAUNCH_TOKEN`） | 0.2.3-alpha.3 **不能**；只能从 stdout 捕获 | 给上游提 patch；或在镜像内用自定义 ConnectionAuthentication provider 覆盖；或 Spawner 解析启动报告 |
| S2-2 | 是否存在比 stdout 更稳的 token 获取方式 | 暂未发现 | 读取 `$DSH_HOME/logs/` 启动报告（需确认格式与权限） |
| S2-3 | WebSocket 断线重连的 cookie 生命周期 | 源码显示 Socket 关闭即撤销 API 凭据 | 每次重连重新 `/connect` |
| S2-4 | 反代是否需要额外处理 SSE / 分块传输 | 未实测 | 使用 `http-proxy`/`undici` 流式转发，禁用响应缓冲 |

---

## 9. 实例状态机

### 9.1 状态定义

| 状态 | 含义 | 是否占容器 | 是否占租户卷 |
|---|---|---|---|
| `requested` | Spawner 已受理，尚未创建容器 | 否 | 否 |
| `creating` | 正在拉取/创建容器与卷 | 是（创建中） | 是 |
| `booting` | 进程已启动，等待入口 URL 与探活 | 是 | 是 |
| `ready` | 探活通过，可代理 | 是 | 是 |
| `idle` | `ready` 且无活跃会话超过空闲阈值 | 是 | 是 |
| `stopping` | 正在优雅停止 | 是 | 是 |
| `stopped` | 容器已移除，卷保留 | 否 | 是 |
| `starting` | 从 `stopped` 恢复 | 是（创建中） | 是 |
| `failed` | 启动/探活失败，等待重试或人工处理 | 视情况 | 是 |
| `destroying` | 正在删除容器与卷、吊销密钥 | 是（删除中） | 是 |
| `destroyed` | 容器与卷均已删除，凭据已吊销 | 否 | 否 |
| `prewarmed` | 预热池中的空闲实例，未绑定租户 | 是 | 否（临时卷） |

### 9.2 迁移表

| 从 | 到 | 触发 | 守卫/条件 | 副作用 |
|---|---|---|---|---|
| `requested` | `creating` | 调度器分配 | 全局实例数 < 上限；租户无运行实例 | 加租户锁；创建/挂载卷 |
| `creating` | `booting` | 容器 start 成功 | 卷挂载成功 | 启动进程；开始捕获 stdout |
| `creating` | `failed` | 拉镜像/创卷失败 | — | 记录错误；释放锁 |
| `booting` | `ready` | §7.2 全部通过 | 15s 内 | 记录 IP、两类 Cookie、启动时间 |
| `booting` | `failed` | 超时/进程退出/探活失败 | 重试 1 次后 | 保留容器与日志；告警 |
| `ready` | `idle` | 无活跃 HTTP/WS 超过 30 分钟 | 无进行中的 Agent 轮次 | 记录 `lastActiveAt`；可进入停机队列 |
| `idle` | `ready` | 新请求到达 | 容器仍在 | 更新 `lastActiveAt` |
| `idle` | `stopping` | 空闲回收 | 无活跃连接 | 发送 SIGTERM；等待优雅退出（10s） |
| `ready`/`idle` | `stopping` | 管理员停用/用户登出且策略要求 | — | 同上 |
| `stopping` | `stopped` | 进程退出或超时 | 超时则 SIGKILL | 移除容器；保留卷；保留 token 记录至下次启动 |
| `stopped` | `starting` | 用户再次访问 | 卷存在 | 重新创建容器（IP 可能变化） |
| `starting` | `booting` | 容器 start 成功 | — | 重新走 §7/§8 |
| `failed` | `starting` | 重试定时器/人工重试 | 退避窗口已到 | 清理旧容器后重建 |
| `failed` | `stopped` | 达到最大重试次数 | — | 告警；等待人工 |
| `stopped`/`failed` | `destroying` | 用户删除数据/管理员封禁 | — | 吊销虚拟密钥；删除卷；写审计 |
| `destroying` | `destroyed` | 删除完成 | — | 释放租户锁 |
| `prewarmed` | `ready` | 分配给租户 | 池中有可用实例 | 绑定 `tenantId`；挂载租户卷；重新注入凭据并重启/重配 |
| `prewarmed` | `stopping` | 池缩容/超时 | — | 移除临时容器 |

### 9.3 默认参数（可配置）

| 参数 | 默认值 | 说明 |
|---|---|---|
| 空闲停机 | 30 分钟 | TASK-3.3；以最后一个 HTTP/WS 活动为准 |
| 预热池大小 | 2 | TASK-3.3；全局上限内 |
| 全局实例上限 | 按机器规格，初始 40–50 | M6 实测后调整 |
| 启动超时 | 15s | 冷启动目标 ≤10s（`DEPLOY-PLAN.md` §2.5） |
| 健康失败阈值 | 连续 3 次 | 5s 间隔 |
| 崩溃重启退避 | 1s、2s、4s、8s…上限 60s | 最多 5 次 |
| 优雅停止 | SIGTERM 后 10s | 超时 SIGKILL |

### 9.4 状态图

```
requested → creating → booting → ready ⇄ idle
                 │         │        │      │
                 │         └→ failed │      └→ stopping → stopped → starting → booting
                 └→ failed            └→ stopping                  │
                                                                    └→ destroying → destroyed
prewarmed ──分配──→ ready
```

---

## 10. 反向代理约定（HTTP + WebSocket）

### 10.1 必须遵守

| 项目 | 约定 |
|---|---|
| 上游地址 | `http://<容器IP>:3180`，仅经 `tenant-net` |
| Host | 默认改写为 `<容器IP>:3180`；替代方案见 §8.3 |
| Origin | 有则改写为 `http://<容器IP>:3180`，满足同 authority 围栏 |
| Cookie | 删除浏览器 Cookie；按路径注入 `pageCookie` 或 `apiCookie`（§8.2） |
| `Set-Cookie` | 上游返回的 Cookie **不得**透传给浏览器 |
| 请求头 | 透传 `content-type`、`accept`、`range`、`if-none-match`、`last-event-id`；剥离 `x-forwarded-*` 中不可信值 |
| 响应头 | 透传 `content-type`、`content-length`、`content-range`、`etag`、`cache-control`；剥离 `set-cookie` |
| 流式 | SSE 与分块响应必须边收边发，禁止缓冲整包；禁用代理压缩二次编码 |
| WebSocket | 升级路径 `/api/remote.mux`；每个下游连接使用独立的 `apiCookie` 槽位（每次 `/connect` 一条）；保持 30 分钟以上稳定；断线由前端重连、Spawner 重新 `/connect` 换新槽位；**禁止**把同一 v2 Cookie 用于第二条 Socket（上游 `409`） |
| 超时 | 普通 HTTP 读超时 ≥ 120s；SSE/WS 不设总时长上限，只设空闲超时 |
| 上传 | 透传 multipart；单请求上限与后端一致（≤32MB），代理层可设 40MB 缓冲上限 |
| 并发 | 每租户同时只允许一个 Agent 轮次（网关侧限制）；代理层不额外串行化 HTTP |

### 10.2 为什么默认改写 Host

- 源码的 `/api` 信任围栏只接受 loopback、绑定地址或 `--trusted-host`。容器 IP 是绑定地址，天然通过。
- 改写 Host 后，实例 Cookie 的 authority 与请求一致，Spawner 可完全在服务端持有会话。
- 用户浏览器只会看到 `app.example.com`，拿不到实例 token 或 Cookie。

---

## 11. 故障处理与日志

| 故障 | 处理 |
|---|---|
| stdout 未出现入口 URL | 15s 超时 → `failed`；保存最后 200 行日志（脱敏） |
| 401 持续 | 检查 token 是否被截断、Host 是否一致、Cookie 是否被覆盖 |
| WebSocket 409 | 同一 v2 Cookie 已关联一条 Socket；为每个下游 WS 调用 `/connect` 申请新 Cookie，或确认没有复用已关闭/旧的槽位；不要排队或强行复用连接 |
| 容器 OOM | 容器退出 → `failed`/重启；会话从卷恢复；告警 |
| 卷只读/写满 | 启动失败或会话写失败；检查卷权限与磁盘 |
| Spawner 崩溃留下孤儿容器 | 启动时对账：按 `YX_INSTANCE_ID` 标签清理无主容器 |
| 实例长时间运行后 token 过期 | 页面 Cookie 30 天有效；launch token 进程内有效；实例每天至少重建一次或按策略滚动重启 |

**日志脱敏**：Spawner 不得记录 launch token、Cookie、虚拟密钥、租户 JWT、手机号、身份证号。容器 stdout 中的入口 URL 在入库前必须把 `token` 参数替换为 `[redacted]`。

---

## 12. 边界情况清单（实现/测试必须覆盖）

1. 冷启动：无卷、无预热 → 15s 内 `ready`。
2. 热启动：卷存在、旧 Cookie 仍在 → 仍按新 token 重新交换。
3. 预热池命中：分配后重新注入租户凭据与虚拟密钥；不得复用上一租户的会话。
4. 容器 IP 变化：重新交换 Cookie；旧 Cookie 不使用。
5. 两个标签页同时访问：共用一个实例；每个标签页的 WebSocket 各申请一条独立 `apiCookie` 槽位（各自 `/connect`），对应各自的上游 mux；若出现 `409`，说明复用了旧 Cookie，应重新 `/connect`，不要排队或复用连接。
6. 用户在 UI 中点击确认（成本确认/方案确认/设计评审）：`/connect` 未带 `interactions=answer` 时事件被拒；Spawner 必须显式声明 `answer`，并确认该操作经 API Cookie 对应的 Peer 转发。
7. WebSocket 断开：自动重连并重新 `/connect`，不重复创建 Peer。
8. 实例空闲 30 分钟：停机；卷保留；再次访问冷启动。
9. 实例崩溃循环：退避重试 5 次后 `failed`，不无限重启。
10. 卷被并发挂载：拒绝并告警。
11. 只读根文件系统：除 `/data`、`/tmp` 外任何写入失败；profile 不写入卷。
12. 启动时缺任一必填环境变量：entrypoint 立即退出并打印缺失项（不打印值）。
13. 真实密钥误注入：entrypoint 启动自检，发现 `MINIMAX_API_KEY` 等真实密钥变量存在即拒绝启动（白名单变量表之外的一律拒绝）。
14. 代理层收到 `Set-Cookie`：丢弃，不泄露实例会话。
15. 用户登出/删除：停止并销毁实例，吊销虚拟密钥与租户凭据。

---

## 13. 待验证 / 待定

| 编号 | 事项 | 依赖 | 负责人 |
|---|---|---|---|
| S2-1 ~ S2-4 | §8.4 的 token 捕获、重连、SSE 代理 | SPIKE-02 | Devin |
| S1-1 | 容器 IP 获取方式（`hostname -i` 是否在所有运行时可用） | SPIKE-03（gVisor） | Devin |
| S1-2 | study-lite profile 的最终 bundle 列表与内存占用 | SPIKE-01 / TASK-1.1 | Claude Code |
| S1-3 | 预热池实例如何安全地重新绑定租户（是否需要重启进程） | TASK-3.3 | Codex |
| S1-4 | 全局实例上限与内存参数（768MB 是否足够） | M6 压测 | Devin |
| S1-5 | dsh 启动时是否会写 profile 目录（`.plugin-manager`/`node_modules`）及只读方案 | TASK-1.2 | Codex |

---

## 14. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0.1 | 2026-12-03 | 初稿：启动参数、环境变量、卷、健康检查、token 注入、状态机、代理约定、边界情况 |
