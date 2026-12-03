# TASK-0.2 报告：三份接口契约（M0）

日期：2026-12-03  
状态：**半成品收尾**（项目方暂停 DEPLOY-PLAN，按指示停止深入验证并落盘）  
分支：`task/0.2-contracts`  
交付目录：`docs/deploy/contracts/`

> 本报告因项目暂停而补写，用于交接。契约文件本身已成型，但尚未经过 TASK-0.2 评审方 Devin 评审，也未做任何实现侧联调。

## 1. 交付物

| 文件 | 内容 | 状态 |
|---|---|---|
| `contracts/spawner-instance.md` | 启动参数、环境变量全表、卷/网络/健康检查、token 注入、状态机、反向代理约定、边界情况 | v0.1 可评审 |
| `contracts/instance-gateway.md` | 虚拟密钥、Anthropic/OpenAI/生图端点形态、模型白名单、结构化错误码、额度与排队语义、客户端兼容性 | v0.1 可评审 |
| `contracts/instance-backend.md` | JWT HS256 租户凭据、校验规则与错误码、插件改造要求、38 个已挂载 API 的租户化清单、数据模型/文件隔离 | v0.1 可评审 |
| `contracts/README.md` | 契约索引、交叉点、评审状态、变更流程 | v0.1 |

三份契约均包含字段表、错误码枚举和边界情况清单，满足原任务的形式验收要求。

## 2. 已验证结论（源码级）

以下结论来自本仓库源码阅读，不是推测：

1. **dsh 启动参数**：`--host` 必须是具体 IPv4/IPv6 字面量，通配地址被 `dsh-host-webserver` 明确拒绝；`--port`、`--no-open`、`--public-url`、`--trusted-host`、TLS 参数均存在。`DSH_HOME` 未设置时默认 `~/.dsh`。
2. **launch token 机制**：token 每个进程随机生成（32 字节），保存在进程级 Map，**没有**环境变量或配置项可固定指定；Web 运行时把 `http://<host>:<port>/?token=<token>` 打印到 stdout。依据 `dsh-host-authentication-token/src/browser-auth.ts:73-79,270`、`src/index.ts:147-150`、`dsh-web-app/lib/index.js:179-181`。
3. **Cookie 交换**：
   - `GET /?token=` → `303` + v1 页面 Cookie + `Location: ./`；
   - `GET /connect?token=` → `302` + v2 API Cookie + `Location: ./api/remote.mux`；
   - 两种 Cookie **同名**（`dsh-auth-` + Base64URL(sha256(authority))），必须分开保存。
4. **`interactions` 语义**：`/connect` 的 `interactions` 省略时默认 `none`；`none` 的 API Peer 转发人工交互事件会被 `dsh-api-gateway` 以 `gateway/interactions-forbidden` 拒绝。因此 Spawner 必须显式使用 `interactions=answer`。
5. **API Cookie 可并存**：每次 `/connect` 都创建新的 API Peer 并签发新的 v2 Cookie；一个 v2 Cookie 只允许一条 WebSocket，同一 Cookie 第二次升级返回 `409`。因此并发 WebSocket 应各申请一个 Cookie 槽位，而不是复用或排队。
6. **WebSocket 关闭即撤销**：Socket 关闭时 `apiPeers.delete(id)`，该 v2 Cookie 失效；launch token 在进程生命周期内仍有效，可重新 `/connect`。
7. **信任围栏**：`/api` 的 Host 必须是 loopback、监听器绑定地址或 `--trusted-host`；带 `Origin` 时必须与 Host 同 authority。默认方案改写 Host 为容器 IP 即可通过。
8. **dsh-image-gen 调用形态**：`openai-compat` provider 读取 `DSH_IMAGE_GEN_OPENAI_COMPAT_KEY`，文生图 `POST {baseURL}/images/generations`，编辑 `POST {baseURL}/images/edits`（multipart，`image`/`image[]`）；错误只拼进 `Error.message` 字符串。依据 `dsh-image-gen@0.12.5/lib/index.js` 约 10745/11450/10915 行。
9. **模型与配置**：当前 study profile 默认 `MiniMax-M3.1-Flash`，`minimax-cn` 使用 Anthropic Messages（`/v1/messages`）；生图默认 `gpt-image-2.6-flare`，编辑默认 `gpt-image-2.6-sunburst`。依据 `dsh-home/profiles/study/cordis.patch.yml`。
10. **study-mock 实际路由**：`app.ts` 实际注册 38 个端点（含动态注册的 `trash`/`restore`）；`API.md` 中的 `/api/generate`、`/api/edits`、`/api/compose` 等生图路由**未注册**，不在本次租户化范围。
11. **study-mock 端口/监听**：代码默认 `PORT=8790`、`HOST=127.0.0.1`；部署必须设 `PORT=8896`（DEPLOY-PLAN §2）、`HOST=0.0.0.0`。
12. **插件鉴权现状**：`study-material-design` 的 `StudyApi.call()` 与 `/study` 代理都**不转发** `Authorization`，`file()` 也不带凭据；租户鉴权开启后会全部 401，必须按契约 3 §5.2 改造。
13. **数据库结构**：`projects`/`templates` 有 `user_id` 列；`assets`/`asset_folders` 是 JSONB `record` + 生成列（`id`/`owner_user_id` 等），迁移 `010_tenants.sql` 与现有结构兼容。

## 3. 推断（有源码依据，但未端到端验证）

1. **LiteLLM 可承接三类路由**：文本 Anthropic `/v1/messages`、OpenAI `/v1/chat/completions`、图片 `/v1/images/generations`；`/v1/images/edits` 的 multipart 需要 pass-through 或适配器。依据 SPIKE-04 的源码/文档审查，**未做真实 LiteLLM 容器联调**（SPIKE-04 报告已注明镜像拉取失败）。
2. **按张数配额需前置 quota service/hook**：LiteLLM 原生只有 budget/RPM/TPM/并发，没有「成功生成图片张数」维度；契约给出 Redis Lua 预扣/结算方案，但未实现、未压测。
3. **自然日对齐**：LiteLLM `budget_duration` 是滚动窗口，契约要求 M2 用前置服务或 hook 对齐 Asia/Shanghai 自然日；未验证具体 hook 能力。
4. **JWT HS256 足够**：Spawner 与后端在同一信任域，HS256 + `kid` 轮换 + `alg` 固定即可；未做密钥轮换演练。
5. **预热实例可重新绑定租户**：契约假设分配时重新注入凭据并重启/重配；具体是否需要重启进程未验证（TBD S1-3）。
6. **只读 profile 可行**：契约要求 entrypoint 把 `.plugin-manager` 等可写子目录重定向到 `/data`；dsh 启动时是否真的写 profile 目录未验证（TBD S1-5）。

## 4. 未完成 / 待验证

| 编号 | 事项 | 依赖 |
|---|---|---|
| S2-1 ~ S2-4 | token 捕获稳定性、重连 Cookie 生命周期、SSE 代理实测 | SPIKE-02 报告（尚未产出） |
| S1-1 | `hostname -i` 在 gVisor/各运行时是否可靠 | SPIKE-03 |
| S1-2 | study-lite 最终 bundle 列表与内存占用 | SPIKE-01 / TASK-1.1 |
| S1-3 | 预热池重新绑定租户是否必须重启进程 | TASK-3.3 |
| S1-4 | 768MB 内存与全局实例上限 | M6 压测 |
| S1-5 | dsh 是否写 profile 目录及只读方案 | TASK-1.2 |
| GW-1 ~ GW-7 | LiteLLM 真实路由、图片 pass-through、配额 hook、自然日窗口等 | M2 联调 |
| TB-1 ~ TB-6 | JWT 密钥轮换、legacy 数据认领、文件迁移、限流等 | M5 |

**未做**：
- 未运行或修改任何实现代码；
- 未启动真实 dsh 实例验证 token/Cookie 流程（仅源码阅读）；
- 未调用任何真实付费模型/生图 API；
- 未做 gitleaks 之外的额外密钥扫描（本次只新增文档）。

## 5. 暂停前的最后修正

在收尾自检中修正了以下问题（均已写入契约）：

1. **并发 WebSocket**：原稿假设单个 `apiCookie` 复用于所有连接，会在第二个标签页触发 `409`；改为每个下游 WS 各申请一个 `apiCookie` 槽位，Cookie 可并存。
2. **`interactions=answer`**：原稿 `/connect` 未带该参数，默认 `none` 会导致确认/交互事件被拒；已改为显式传入，并补充边界情况。
3. **study-mock 端口/监听**：补充 `PORT=8896`、`HOST=0.0.0.0` 的部署要求，避免代码默认 `8790`/`127.0.0.1` 导致实例不可达。
4. **API 清单口径**：注明以 `app.ts` 实际注册的 38 个端点为准，`API.md` 中未挂载的生图路由不在范围。
5. **编号冲突**：网关 TBD 改为 `GW-*`、后端 TBD 改为 `TB-*`，与验收编号 `G-*`/`B-*` 分离。

## 6. 评审与交接建议

- 评审方：Devin（TASK-0.2 指定）。三份契约应一并评审，重点看 §8 Token 注入、§6 错误码、§3 Claims 与 §7 迁移。
- 实现方开工前必须把各自依赖的 `[待验证]` 条目列进 PR。
- 恢复开发后第一件事应是补 SPIKE-02 报告并回填 `spawner-instance.md` §8.4；SPIKE-04 的真实联调结果回填 `instance-gateway.md` §11。
- 本报告位于 `docs/deploy/task-0.2-report.md`，按 `task-0.1-report.md` 的惯例放置；原任务限定只改 `contracts/`，此文件是项目暂停指令明确要求的收尾报告。

## 7. 变更文件

- `docs/deploy/contracts/spawner-instance.md`
- `docs/deploy/contracts/instance-gateway.md`
- `docs/deploy/contracts/instance-backend.md`
- `docs/deploy/contracts/README.md`
- `docs/deploy/task-0.2-report.md`（本报告）
