# 实例浏览器调研：网关内网 Chromium 服务（2026-12-05）

> 目标：实例里的 Agent 能「打开网页阅读」——包括 JS 渲染、复杂前端站点；
> 实例本身仍然**零外网、零上游密钥**。做法与 web-proxy 相同：浏览器服务
> 部署在网关层，实例只访问内网地址；浏览器容器没有默认路由，页面流量全部
> 经 web-proxy 的 CONNECT 代理出网。

## 1. 结论

- 实例侧**没有**现成的 browser-use / CDP 插件（见 §4），因此不新增插件、
  不重建实例镜像：复用实例已有的 `dsh-web-deepseek-api` 抓取插件，把
  `POST /v1/tools/fetch` 扩展为「轻量抓取优先、内容薄则自动降级到浏览器」。
- 浏览器服务是自建等价方案（Debian Chromium + `puppeteer-core`），不是
  browserless 官方镜像。原因与实测见 §2。
- 实例内 Agent 的体验：`yx_web_fetch({"url":"..."})` 对 JS 页面也能拿到
  渲染后的正文；需要强制浏览器时传 `engine:"browser"`，或直接调
  `POST /v1/tools/browse`。

## 2. 选型与内存账

### 2.1 browserless 评估（首选，但本机拉不下来）

| 项 | 结果 |
|---|---|
| 官方镜像 | `ghcr.io/browserless/chromium:latest`，amd64 manifest 26 层、压缩约 **1.02 GB** |
| GHCR 直连 | 能拿到 manifest；blob 下载多次卡在约 1.7 MB 后超时 |
| Docker Hub / 1ms / 南大 / DaoCloud 镜像 | manifest 可查或超时；blob 同样拉不动 |
| 结论 | 在当前云主机网络下无法完成 browserless 的启动与内存实测 |

因此改用**等价方案**：`node:24-bookworm-slim` + Debian 官方 `chromium`
（156.0.8078.129）+ `puppeteer-core`，按 browserless 的同一套会话模型实现：
令牌、并发上限、排队、单页超时、每请求独立实例、容器级内存上限。差异是
没有 browserless 的 REST 路由/调试面板；本场景只需要「打开网页取正文」。

### 2.2 内存实测（云上，2026-12-05）

服务器：腾讯云 Rocky Linux 9.4 / 4 核 / 15.5 GB，部署前 `free -m` 可用约
6.0 GB。浏览器容器限额 **1.5 GB**，并发 2。

| 场景 | 浏览器容器 RSS | 说明 |
|---|---|---|
| 空闲（服务已起，无请求） | **53.3 MiB** | Node 进程 + 无 Chromium |
| 1 个 JS 页面加载中 | **257.3 MiB**（峰值） | 单个 Chromium 实例 |
| 2 个并发 JS 页面 | **453.7 MiB**（峰值） | 并发上限 |
| 请求结束 5 秒后 | **57.75 MiB** | 回落到空闲水平 |

实测命令与原始输出见 `docs/deploy/evidence-browser-20261205/memory.txt`。
每次请求结束会按 `--user-data-dir` 标记清理残留 Chromium 子进程；容器用
`init: true`（docker-init 作 PID 1）回收僵尸。实测连续 3 次请求后
`/proc` 6 项、僵尸 0、PIDs 12、内存 50.3 MiB。

### 2.3 并发上限依据

- 本机实测：单页峰值约 **257 MB**，2 并发峰值约 **454 MB**，低于
  browserless 文档给的 300 MB–1 GB 区间（页面更轻）。
- 容器限额 1.5 GB，并发 2 + 排队 4：最坏 2 个实例同时渲染（约 0.5 GB），
  留出 Node、系统页缓存与突发余量；第 3 个请求排队最多 5 秒，仍满则 429，
  避免把宿主机拖进 OOM。
- 10 个实例全部同时点「打开网页」的概率低；即使发生，浏览器服务按 2 并发
  串行处理，单页 30 秒上限，不会无限堆积（排队上限 4）。
- 整机账：现有 yx 栈约 1.9 GB + 其他生产容器约 1.9 GB + 10 个实例按实测
  185–289 MB/个约 2.6 GB + 浏览器 1.5 GB ≈ **7.9 GB**，15.5 GB 机器有余量。

## 3. 架构

```
实例容器（yx-tenant-net，internal，无默认路由）
  dsh web-deepseek-api（yx_web_search / yx_web_fetch）
    │  Bearer 平台统一令牌
    ▼
yx-cloud-web-proxy-1   172.32.40.12:8099   （tenant-net + egress-net）
    ├─ POST /v1/tools/search  → DeepSeek Search API
    ├─ POST /v1/tools/fetch   → 先 DeepSeek Fetch；内容薄/失败 → 浏览器
    ├─ POST /v1/tools/browse  → 强制浏览器
    └─ CONNECT :8098          → 浏览器专用出网代理（SSRF + 域名审计）
          ▲  --proxy-server
          │
yx-cloud-browser-1     172.32.40.13:8097   （只接 tenant-net，无默认路由）
    └─ Chromium 156 + puppeteer-core
         每请求一个独立实例；正文提取后立即关闭
```

- 浏览器容器**没有** egress-net：Chromium 只配置
  `--proxy-server=http://127.0.0.1:<随机端口>`（容器内本地转发器），转发器
  再连 `http://172.32.40.12:8098` 并补 `Proxy-Authorization`；页面导航和
  子资源都必须走 web-proxy。即使页面里写死 `http://169.254.169.254`，
  容器也没有路由可达。
- 本地转发器是必要的：headless Chromium 不支持 CDP 代理认证
  （`ERR_PROXY_AUTH_UNSUPPORTED`），也不接受 `--proxy-server` 里带用户名
  密码（`ERR_NO_SUPPORTED_PROXIES`）。转发器只监听 `127.0.0.1`，不接受
  客户端指定上游，凭据只来自容器环境。
- 实例可以直接访问浏览器 `172.32.40.13:8097`（nftables 放行），但浏览器
  令牌只在 web-proxy 容器环境里，实例没有；正常路径仍是 web-proxy。
- 浏览器容器发起的其余 tenant 流量（网关/研学/其他实例）被 nftables 丢弃。

## 4. 实例侧接入调研

读了本机 `~/.dsh`、`harness-poc/plugins` 与实例运行时
`runtime/node_modules/@deepseek-ai`：

| 候选 | 结论 |
|---|---|
| `@deepseek-ai/dsh-tool-browser` / browser-use / CDP 工具插件 | **不存在** |
| `@deepseek-ai/dsh-client-ui-sidebar-browser` | 只是桌面版侧栏浏览器标签；web profile 明确禁用（`spike-01-report.md` §93） |
| `playwright` / `playwright-core` | 只作为 `huashu-design` 的传递依赖出现在本机 web profile，不是 dsh 工具 |
| 实例 study-lite profile | 只有 `web` 的 search/fetch provider，没有浏览器 provider |

因此采用**复用现有 fetch seam**的方案：

- `POST /v1/tools/fetch` 的 `engine` 字段：
  - `auto`（默认）：先 DeepSeek Fetch；正文 < 300 字符或命中 JS 壳特征 →
    自动改走浏览器；
  - `http`：只用 DeepSeek Fetch；
  - `browser`：强制浏览器。
- 新增 `POST /v1/tools/browse`：始终浏览器，返回
  `{content, title, finalUrl, engine:"browser"}`。
- 实例侧不需要改 profile、不需要重建 `yx-harness` 镜像；Agent 看到的工具名
  仍是 `yx_web_fetch`，行为自动增强。

若以后要做显式的 `browser_open` 工具，可以按现有插件分发管道下发：插件包放
`/etc/yx/agent-config/plugins/`，Spawner 经内网 `/internal/*` 分发给实例，
profile 的 `bundles` 增加该插件即可；本次不引入，避免多一次实例镜像重建。

## 5. 安全

### 5.1 SSRF / 元数据

三层，缺一不可：

1. **web-proxy 入口**：`services/shared/ssrf.ts` 的 `assertSafeFetchUrl`
   做协议、长度、账号密码、保留主机名、IP 字面量与 DNS 解析检查；任一解析
   结果为私网/元数据即拒绝，解析失败按失败关闭。
2. **浏览器服务**：`assertSafeFetchShape` 只做形状与 IP 字面量检查，不做
   DNS（浏览器容器在 internal 网络里没有可用 DNS，见 §8 已知边界）；域名
   是否解析到私网由第 3 层在真正出网时判定。
3. **CONNECT 代理**：`resolveSafeHost` 解析目标域名，任一结果为私网/
   链路本地/元数据即 403；**连接解析后的 IP**，避免 DNS 重绑定。只允许
   80/443/8080/8443，防止浏览器变成任意端口扫描器。

### 5.2 网络与 nftables

`deploy/security/nftables/tenant-egress.nft.template` 在 `bridge yx_tenant`
白名单里新增浏览器规则（放在通用放行之前）：

```
浏览器 ↔ web-proxy          放行（调用 /browse 与 CONNECT 代理）
实例 → 浏览器 8097           放行（令牌保护；正常路径仍走 web-proxy）
浏览器 → 实例 8097 回包      放行
浏览器 → 其余 tenant 流量    拒绝（防页面 JS 当内网跳板）
```

浏览器容器本身只接 `yx-tenant-net`（internal），没有默认路由；公网、宿主
机、云元数据、其他实例都不可达。出网只有一条：CONNECT 代理。

### 5.3 Chromium 容器加固

- `cap_drop: ALL`、`security_opt: no-new-privileges:true`、非 root（`USER node`）；
- `pids_limit: 512`、`mem_limit/memswap_limit: 1536m`、`cpus: 2.0`；
- `shm_size: 256m` + `--disable-dev-shm-usage`；
- `tmpfs /tmp`（noexec,nosuid,nodev,256m）；无 GPU、无宿主目录挂载；
- 每请求独立 Chromium，提取正文后立即 `close()`；30 秒硬超时 + 兜底
  `SIGKILL`；容器 `init: true` 回收僵尸子进程；`restart: unless-stopped`，
  OOM 后自动恢复；
- `--no-sandbox` **必要性**：容器以非 root + `cap_drop: ALL` +
  `no-new-privileges` 运行，Chromium 的 setuid/namespace sandbox 不可用，
  不加 `--no-sandbox` 会直接启动失败（实测记录见
  `docs/deploy/evidence-browser-20261205/no-sandbox.txt`）。补偿措施是上面的容器级
  隔离、无默认路由、专用 CONNECT 代理与资源限额；这是「容器沙箱替代
  Chromium 沙箱」的取舍，已如实记录。

### 5.4 审计

- web-proxy `/var/log/yx-web-proxy/audit.jsonl`：
  `client / op(fetch|browse) / url / status / ms / engine(deepseek|browser) /
  fallback / bytes / title / finalUrl`；不记正文、请求头、令牌。
- 浏览器服务 `/var/log/yx-browser/audit.jsonl`：`client / url / status /
  ms / bytes / title / finalUrl`。
- CONNECT 代理同一份 web-proxy 审计：`op=browser-proxy`，
  `url=host:port`（域名级，不含路径/正文）。
- 实例身份：web-proxy 看到来源 IP，可用 Spawner 的 `container_ip` 反查；
  浏览器/代理看到的是 web-proxy 或浏览器 IP，按时间与 URL 关联。

## 6. 与 web-proxy 的分工

| 场景 | 走哪条 | 说明 |
|---|---|---|
| 搜索关键词 | `POST /v1/tools/search` → DeepSeek Search | 不经过浏览器 |
| 普通静态页/正文 | `POST /v1/tools/fetch`（auto）→ DeepSeek Fetch | 快、便宜；实测约 ¥0.008/次 |
| JS 渲染页/前端站点 | 同上，内容薄时自动 → Chromium | Agent 无感 |
| 明确知道是 JS 页 | `engine:"browser"` 或 `/v1/tools/browse` | 跳过轻量抓取 |
| 登录态/反爬站点 | 仍可能失败 | 浏览器不带 cookie/账号；不做验证码绕过 |

原则：**能轻量抓就不开浏览器**；浏览器是重页面兜底，不承担搜索。

## 7. 部署

```sh
# 1) 同步仓库到云上副本（本机执行）
rsync -a --exclude node_modules --exclude .git --exclude '.env' --exclude 'server/data' \
  ./ rockylinux:/root/yx-workbench-cloud/

# 2) 云上执行（会生成浏览器令牌、构建 yx-browser 镜像、起服务、应用 nftables）
cd /root/yx-workbench-cloud/deploy/cloud
bash ./deploy.sh
```

首次构建 Chromium 镜像约 5–10 分钟；之后 `docker image inspect
yx-browser:20261205` 命中则跳过。强制重建：`BUILD_BROWSER=1 bash ./deploy.sh`。

## 8. 验证与回归

```sh
# 健康检查（容器内）
docker exec yx-cloud-web-proxy-1 node -e 'fetch("http://172.32.40.13:8097/healthz").then(r=>r.text()).then(console.log)'

# 强制浏览器抓一个 JS 渲染页（从 web-proxy 容器发起）
docker exec yx-cloud-web-proxy-1 node -e '
const t=process.env.YX_PLATFORM_CONFIG_TOKEN;
fetch("http://172.32.40.12:8099/v1/tools/browse",{method:"POST",
 headers:{authorization:"Bearer "+t,"content-type":"application/json"},
 body:JSON.stringify({url:"https://quotes.toscrape.com/js/"})})
 .then(r=>r.text()).then(x=>console.log(x.slice(0,500)))'

# 实例内：Agent 的 yx_web_fetch 打开 JS 渲染页（真实链路，2026-12-05 实测）
# 目标 https://todomvc.com/examples/react/dist/
# 预期审计 engine=browser、fallback=true
# 证据：docs/deploy/evidence-browser-20261205/e2e-agent.md

# 安全回归（实例内）
# 1. 直连公网/元数据仍失败
# 2. 经 web-proxy 抓 169.254.169.254 / 127.0.0.1 / 10.0.0.1 → 400 blocked_url
# 3. 浏览器容器内直连 1.1.1.1 → 无路由（只有 CONNECT 代理可出网）
```

## 9. 回滚

- 只停浏览器：`docker compose ... stop browser`；web-proxy 的 auto 模式会
  退回纯 DeepSeek Fetch，`engine:"browser"` 请求返回 503，其余功能不受影响。
- 只关自动降级：compose 里 `YX_BROWSER_ENABLED=0` 后重启 web-proxy。
- 回滚 nftables：重新执行 `apply-tenant-egress.sh`（带 `--browser` 指向新
  容器；容器已删时先恢复旧模板/旧脚本）。
- 回滚镜像：`yx-web-proxy:search-20261205` 是上一个可用版本；浏览器镜像
  独立，删掉 `yx-browser:20261205` 即可。

## 10. 已知边界

- 浏览器容器在 `internal` 网络里没有可用 DNS（实测 `EAI_AGAIN`），所以
  浏览器服务只做形状检查；域名私网判定在 CONNECT 代理（有 egress/DNS）
  完成。这是分层设计，不是遗漏。
- 并发 2、单页 30 秒；高并发时排队/429，不会无限占内存。
- 个别站点（实测 `the-internet.herokuapp.com`）通过代理加载会超过 30 秒；
  web-proxy 在 35 秒放弃并返回 502，浏览器侧随后自行结束。慢站点会占用
  一个并发槽直到超时。
- 不带登录态、cookie、账号；需要登录的站点仍抓不到。
- 不做验证码/反爬绕过；部分站点会返回挑战页或空正文。
- 浏览器审计只到「web-proxy 这一跳」，实例身份靠 web-proxy 的来源 IP
  反查；没有把实例 ID 透传到浏览器（避免浏览器服务信任任意请求头）。
- browserless 官方镜像未能在本机网络拉取，因此没有它的实测数字；本服务
  的实测数字见 §2.2 与证据目录。
