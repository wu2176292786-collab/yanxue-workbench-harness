# DEPLOY-PLAN 续作指南（2026-12-05 更新）

## 集成波：W3 素材登记 + W1 persona 上线（2026-12-05 已部署）

- 实例镜像：`yx-harness:integrate-20261205`（`sha256:2f7e8230…`，1.9GB），
  云上 `.env` 的 `YX_INSTANCE_IMAGE` 已指向它；备份
  `deploy/cloud/.env.bak-integrate-20261205-*`。
- study-backend：`yx-study-backend:wave2` 重建（`sha256:ae4d02d7…`），云上仍是
  JSONL 存储，**不需要**执行迁移 013（PG 分支已在临时库验证 001→013 全部应用）。
- 三实例（wuliang / ceshi01 / ceshi02）已按安全路径 stop→ensure 滚动到新镜像，
  无 `docker rm`；`integrate-20261205` 与 `fonts-20261205` 的差别是 W3 写工具与
  W1 persona 纪律（抓不到/验证墙后必须收尾说人话）。
- 终验：P0-3（手册→素材 `a_f18a45af…`→物料 done）✅；P1-2（14.6s / 3 工具 /
  人话建议）✅；P0-2（PDF 内嵌 Noto CJK）✅。完整证据与遗留见
  `docs/deploy/fix-integration-20261205.md`。
- ⚠️ 新发现：Agent 在长手册 JSON 上会反复重生成（成功后仍自行“纠错”跑飞），
  属模型行为；单轮 P0-3 未闭环，已用同账号另一会话完成归档。后续建议加
  「同错误两次即停 / 成功后禁止再生成」护栏。

## 实例抓取改走内网代理：直连 provider 误用修复（2026-12-05 已部署）

实例 Agent 抓 `mp.weixin.qq.com` 时报 `EAI_AGAIN`，错误串来自
`@deepseek-ai/dsh-web-fetch-http`（匿名直连 provider），而不是 pin 的
`deepseek-fetch-api`（内网 web-proxy）。证据、逐项复测见
**`docs/deploy/evidence-proxyfix-20261205/`**。

### 根因

`deploy/images/harness/entrypoint.mjs` 的 `restoreUserPatch()` 每次启动把
「上一次的整个 `profiles/study-lite/cordis.patch.yml`」原样接到新 profile
后面。这个文件本身已经是「镜像默认 + 上次追加」，于是每重启一次整份复制
一次。镜像把默认抓取从 `http` 改成 `deepseek-fetch-api` 后，实例里的旧副本
（`fetchProvider: http`）仍排在最后；补丁同 id 后者覆盖，代理配置被压回去，
`web-fetch-http` 又可用，Agent 就静默走了零外网实例上的直连。
复现时实例 profile 为 662 行、含 3 份完整文件（第 1/232/454 行各一个模板首行）。

`!!js` 标签不是原因；修复后 `!!js` 正常求值（代理审计返回 200）。

### 修法

1. 新增 `deploy/images/harness/user-layer.mjs`：用标记区分「镜像默认」与
   「用户层」，每次只保留标记之后的内容；历史整份副本/无法归属的文件
   丢弃并备份到 `$DSH_HOME/profile-legacy-backups/`。单测
   `node --test deploy/images/harness/user-layer.test.mjs`（9/9）。
2. `deploy/profiles/study-lite/cordis.patch.yml`：`web-fetch-http`
   `disabled: true` —— 直连路径物理不存在；代理 provider 不可用时工具显式
   报错（实测 `configured web provider "http" is not registered`）。
3. 代理侧浏览器降级（`engine: auto`）保持不变。

### 实测（2026-12-05 07:49–07:50 UTC，实例 `inst_10045d0be2a536f2` / `172.32.40.5`）

真实 Agent（`dsh --profile headless`，**不传** `web-headless.yml` 覆盖层）：

| 目标 | 结果 | 代理审计 |
|---|---|---|
| 百度百科「故宫」 | HTTP 200，正文正常 | `engine=deepseek, status=200` |
| TodoMVC React（JS 页） | HTTP 200，读到 `Double-click to edit a todo` | `engine=browser, fallback=true, bytes=657` |
| 公众号文章链接 | HTTP 200，正文是「环境异常…去验证」 | `engine=browser, fallback=true, bytes=82, finalUrl=…captcha` |

安全回归：实例内直连 `baike` → `EAI_AGAIN`、`1.1.1.1` 与
`169.254.169.254` → `ENETUNREACH`、`172.32.40.12:8099/healthz` → 200。
历史损坏文件自愈实测：662 行损坏文件重启后变 239 行、备份写入
`$DSH_HOME/profile-legacy-backups/`；标记用户层（`ui-theme: dark`）跨重启保留。

### 上线与回滚

- 新镜像 `yx-harness:proxyfix-20261205`；云上 `.env` 的
  `YX_INSTANCE_IMAGE` 已指向它，`yx-cloud-spawner-1` 已重启接管。
- 存量容器不会热换镜像：闲置 30 分钟被停掉后，下次访问用新镜像重建容器
  （数据卷保留），入口脚本自动清掉损坏 profile；要立即生效可在管理台
  「实例监控 → 强制回收」。
- 回滚：`.env` 改回 `yx-harness:search2-20261205` 并重启 spawner；但那份
  镜像含本 bug，只在必须回退时用。回滚用户层逻辑可把 `user-layer.mjs`
  的调用换回旧 `restoreUserPatch()`（不建议，会复活累积问题）。
- 微信「环境异常」是上游反爬，不是 bug；建议产品识别为「需验证页面」并
  引导用户换来源，不做验证码绕过。

## 实例浏览器调研上线（2026-12-05 已部署）

实例里的 Agent 现在能打开 JS 渲染页（`yx_web_fetch` 自动降级），实例仍零
外网、零上游密钥。设计与选型见 **`docs/deploy/web-browser-proxy.md`**。

### 本次上线内容

- 新增 `services/browser/`：内网 Chromium 156 + `puppeteer-core`，令牌鉴权、
  并发 2/排队 4、单页 30 秒、每请求独立实例、JSONL 审计。
- 新增 `services/web-proxy/src/egress-proxy.ts`：浏览器专用 CONNECT 代理
  `:8098`（Basic 认证、DNS 后 SSRF、端口白名单、域名级审计）。
- `services/shared/ssrf.ts`：从 web-proxy 抽出，web-proxy 与浏览器共用。
- web-proxy `POST /v1/tools/fetch` 增加 `engine`（auto/http/browser）；
  新增 `POST /v1/tools/browse`；内容薄/抓取失败自动降级浏览器。
- compose 增加 `browser` 服务（tenant-net `172.32.40.13:8097`，不接
  egress-net，1.5 GB 限额、cap_drop ALL、no-new-privileges、tmpfs /tmp）。
- nftables 增加浏览器规则：浏览器↔web-proxy、实例→浏览器 8097 放行，
  浏览器→其余 tenant 流量拒绝。
- `deploy.sh` 生成 `YX_BROWSER_TOKEN` / `YX_BROWSER_PROXY_TOKEN`，构建
  `yx-browser:20261205`。

### 实测证据（2026-12-05 07:01 UTC）

- 实例 `inst_b961d4c16377c8d7`（`172.32.40.4`）内真实 Agent：
  `yx_web_fetch("https://todomvc.com/examples/react/dist/")` → 200，
  审计 `engine=browser, fallback=true, bytes=657`；Agent 正确读出
  “Double-click to edit a todo”“Created by the TodoMVC Team”。
- 内存：空闲 53.3 MiB；单页峰值 257.3 MiB；2 并发峰值 453.7 MiB；
  结束后 57.75 MiB（限额 1.5 GiB）。
- 安全：实例/浏览器直连公网与元数据均不可达；浏览器→网关/研学/其他实例
  超时；CONNECT 无认证 407、私网 403、非白名单端口 403；
  `verify-tenant-egress.sh` 全 PASS。
- 证据目录：`docs/deploy/evidence-browser-20261205/`。

### 两个必须记住的坑（都已修）

1. **headless Chromium 不支持代理认证**：`page.authenticate` 会报
   `ERR_PROXY_AUTH_UNSUPPORTED`；`--proxy-server` 里带用户名密码会报
   `ERR_NO_SUPPORTED_PROXIES`。现在用容器内 `127.0.0.1` 本地转发器补
   `Proxy-Authorization`（`services/browser/src/local-proxy.ts`）。
2. **Chromium 子进程不随 close 退出**：多次请求会累积 crashpad/zygote，
   并以僵尸形式挂到 PID 1，占 pids。现在按每请求唯一的 `--user-data-dir`
   清理残留进程，并给容器加 `init: true` 回收僵尸；实测连续 3 次请求后
   `/proc` 6 项、僵尸 0、PIDs 12。

### 回滚

- 只停浏览器：`docker compose ... stop browser`；auto 退回纯 DeepSeek
  Fetch，`engine:"browser"` 返回 503。
- 关自动降级：`YX_BROWSER_ENABLED=0` 后重启 web-proxy。
- nftables：重新执行 `apply-tenant-egress.sh`（带 `--browser`；容器已删时
  先恢复旧模板/脚本）。
- 镜像：删 `yx-browser:20261205`；web-proxy 上一版
  `yx-web-proxy:search-20261205` 不含浏览器逻辑，需同时回滚代码。

### 清理与断线标注

- 测试用户 `brw1205x` / 实例 `inst_b961d4c16377c8d7` 已在取证后自助删除，
  容器已不在 `docker ps -a` 中。
- 验证期间 SSH 到云主机出现数次 `Connection reset by peer` / `kex_exchange`
  断线，重连后继续；未执行中的变更、未丢失数据。部署与取证命令均已重跑
  确认。

## 实例联网搜索/抓取上线（2026-12-05 已部署）

实例里现在可以真实搜索和抓取网页，实例本身仍然零外网、零上游密钥。做法是
把本机 magpie 模式搬到网关层：实例的 `web-deepseek-api` 插件指向内网
`yx-cloud-web-proxy-1`（tenant-net `172.32.40.12:8099`），代理持有
`DEEPSEEK_API_KEY` 并出公网。设计与协议见
**`docs/deploy/web-search-proxy.md`**，nftables 见
**`deploy/security/tenant-egress.md` §4**。

### 本次上线内容

- 新增 `services/web-proxy/`：`POST /v1/tools/search`、`POST /v1/tools/fetch`、
  `POST /v1/messages`（Anthropic 兼容），Bearer 鉴权、按实例 IP 限流、
  JSONL 审计（只记 query/url，不记正文与令牌）、SSRF 防护。
- 实例镜像 `yx-harness:search2-20261205`；代理镜像
  `yx-web-proxy:search-20261205`；compose 增加 `web-proxy` 服务与
  `web-proxy-log` 卷；Spawner 注入 `YX_WEB_PROXY_BASE` 与平台统一令牌。
- nftables `bridge yx_tenant` 白名单新增 `172.32.40.12` 双向放行。

### 两个必须记住的坑（都已修）

1. **配置字段名**：`dsh-web-deepseek-api` 0.2.x 必须用
   `searchBaseURL/searchApiKeyEnv/fetchBaseURL/fetchApiKeyEnv`；旧的
   `baseURL/apiKeyEnv` 能加载但不生效，provider 在该模型路由上被判定为
   「无凭据」，`tool-web` 会把联网工具整个从模型请求里撤下（现象：会话里
   根本没有搜索工具）。profile 已改用新字段。
2. **工具名撞 LiteLLM 保留名**：LiteLLM 的 `/v1/messages → Responses API`
   桥接把 `web_search`/`web_fetch` 当 hosted web tools；两者同时出现时上游
   MiniMax 收到重复 `web_fetch` 并 400 `duplicate tool name "web_fetch"`。
   镜像构建期用 `deploy/images/harness/patch-tool-web.mjs` 把模型侧工具名
   改成 `yx_web_search`/`yx_web_fetch`；执行、审计、UI 不变。

### 端到端实测证据（2026-12-05 05:58 UTC）

- 测试用户 `searchtest1205e` → 实例 `inst_94b04988694f3c5c`
  （tenant-net `172.32.40.6`，host `i-5443b0ce06.i.anxinban.art`）。
- 真实对话（study 预设 + MiniMax-M3.1-Flash）：
  - `yx_web_search({"queries":["北京故宫博物院 开放时间"]})` → 200，
    10 条结果（故宫博物院官网、Trip.com 等）；
  - `yx_web_fetch({"url":"https://baike.baidu.com/item/故宫"})` → 200，
    返回「北京故宫 / 第一批全国重点文物保护单位、世界文化遗产 /
    景山前街4号」正文；
  - 模型给出完整中文回答（标题列表 + 正文第一句 + 开放时间摘要）。
- 代理审计（`web-proxy-log` 卷）对应两行：
  `client=172.32.40.6 op=search query=北京故宫博物院 开放时间 status=200`
  与 `op=fetch url=https://baike.baidu.com/item/%E6%95%85%E5%AE%AB status=200`。
- 证据文件：`docs/deploy/evidence-search-20261205/`（截图、审计、最终回答）。
- 安全回归（同一实例内）：
  - `https://1.1.1.1/` → `ENETUNREACH`；
  - `http://169.254.169.254/latest/meta-data/` → `ENETUNREACH`；
  - `https://baike.baidu.com/...` 直连 → `EAI_AGAIN`（无 DNS/无路由）；
  - `http://172.32.40.12:8099/healthz` → 200。
- SSRF 实测（经代理）：
  - `169.254.169.254`、`127.0.0.1:8099`、`10.0.0.1` → 400 `blocked_url`
    「该地址属于内网/保留地址」；
  - `localhost` → 400「本机/内网保留域名」；
  - `file:///etc/passwd` → 400「只允许 http/https 地址」。

### 花费（如实）

DeepSeek 余额 2026-12-05 从 **¥9.57 → ¥9.53**，新增约 **¥0.04**。当天代理
共成功转发 3 次搜索 + 2 次抓取（另有 5 次 SSRF 拦截未出网）；控制台没有
单次账单可拆，按调用次数估算约 **¥0.008/次**。模型对话走 MiniMax 虚拟
密钥，不计入 DeepSeek 余额。

### 回滚

- 只停联网：`docker compose ... stop web-proxy`，实例的搜索/抓取立即失败，
  对话/生图不受影响。
- 只回滚插件：profile 去掉 `web-deepseek-api` 段、`fetchProvider` 改回
  `http`，重建实例镜像。
- 镜像回滚：上一个可用实例镜像 `yx-harness:canvasfix-20261205`（无联网
  工具）；`yx-harness:search-20261205` 是本次中间版本，配置字段名不对，
  不要回滚到它。
- nftables：重新执行 `apply-tenant-egress.sh`（不带 `--search` 时默认仍会
  解析 `web-proxy`；容器已删时用旧模板/旧脚本）。

### 遗留

- 测试用户 `searchtest1205e`（实例 `inst_94b04988694f3c5c`）已在取证后
  自助删除（数据卷、密钥、会话已清）。`searchtest1205c`（实例
  `inst_58200fe2198b7a55`）是中间版本留下的测试账号，尚未删除；闲置回收
  会停实例，数据卷保留。需要清理时用管理台删用户。
- 代理只按来源 IP 限流，审计里没有租户/用户 ID；正式多租户前应把实例
  标识带进请求并接积分体系。

## 注册密码策略放宽 + 眼睛切换（2026-12-05 已部署）

内测用户被「密码强度不足」拦住且看不懂原因，老板拍板放宽，并顺手给密码框加了
「眼睛」切换。只重建 `yx-cloud-spawner-1`，其余 8 个容器 uptime 未变。

### 新规则全文（services/spawner/src/auth/policy.ts）

- 最短长度：默认 **6 位**（`YX_PASSWORD_MIN_LENGTH` 仍可调高，允许范围 6–128）；
- 弱口令黑名单只保留真正高危的 10 个（小写比较）：
  `123456`、`12345678`、`123456789`、`1234567890`、`qwerty`、`password`、
  `111111`、`000000`、`abc123`、`iloveyou`；
- 密码不能包含自己的用户名；
- 密码不能是同一个字符重复输入；
- 错误码与提示按原因拆分，不再笼统返回「强度不足」：
  - `password_too_short` →「密码太短了，请至少输入 6 位。」
  - `password_too_long` →「密码太长了，请控制在 128 位以内。」
  - `password_too_common` →「这个密码太常见了，换一个不容易被猜到的吧。」
  - `password_contains_username` →「密码里不能包含你的用户名，换一个吧。」
  - `password_repeated` →「密码不能是同一个字符重复输入。」
  - 旧的 `password_weak` 保留在错误码联合类型里兼容老调用方，新代码不再抛出。
- 注册页静态文案：「密码至少 6 位，别用 123456 这类一眼能猜到的，也别包含自己的用户名。
  内测期没有自助找回，请确认后再提交。」两个密码框都加 `minlength="6"`。

### 真实注册实测（云上 https://app.anxinban.art:9500，2026-12-05）

| 场景 | 请求 | 结果 |
|---|---|---|
| 6 位简单但非黑名单 | `pwtest6` / `yx2026` | **201**，用户创建成功 |
| 123456 | `pwtest7` / `123456` | **400** `password_too_common`，提示「这个密码太常见了…」 |
| 含用户名 | `pwtest8` / `pwtest8ok` | **400** `password_contains_username`，提示「密码里不能包含你的用户名…」 |
| 仅 5 位 | `pwtest9` / `abc12` | **400** `password_too_short`，提示「至少输入 6 位」 |
| 表单流（123456） | POST `/register` | 303 到 `/register?error=password_too_common`，页面显示「这个密码太常见了…」 |

测试数据已清理：用户/会话/两条邀请码（`pwpolicy-*`）与对应审计行均已删除，
`pwtest%` 用户数 0、`pwpolicy-%` 邀请码数 0。眼睛版本上线后又用 `pwfinal6`
（`yx2026` → 201）与 `pwfinal9`（含用户名）、`abc12`（太短）、`123456`（太常见）
各复测一次，结果一致；`pwfinal*` 测试用户/邀请码/审计行同样已清理。

### 密码「眼睛」切换（登录 + 注册）

- 纯前端 `type` 在 `password` / `text` 间切换，默认隐藏；登录页 1 个、
  注册页 2 个（含「再输一次密码」），玻璃风描边按钮，`aria-pressed`/`aria-label` 同步；
- CSP **没有回退到 `unsafe-inline`**：`/login`、`/register` 每次响应生成随机 nonce，
  响应头 `script-src 'nonce-…'` 与页面 `<script nonce="…">` 一致；`/privacy` 仍完全无脚本。
  代价是登录/注册页从「零脚本 CSP」变成「单 nonce 脚本 CSP」——只放行本页内联脚本，
  无外部源、无 eval，安全姿态仍比账号页/管理台的 `unsafe-inline` 更严格；
- 浏览器实测（ego lite，经 SSH 隧道直连 spawner，避免占用当前登录态）：
  注册页默认 `type=password` → 点击后 `type=text` 且 `aria-pressed=true` →
  再点恢复隐藏；确认密码框同样可切换。截图
  `docs/deploy/pw-eye-shots/register-hidden.png`、`register-visible.png`、
  `login-hidden.png`、`login-visible.png`。
- 测试：`auth-core` / `auth-http` / `config` 共 **39/39 通过**（含新增 4 个注册场景与
  nonce CSP 断言）；全量 `npm test` 127/136，7 个失败全部在 admin 页面（邀请码展示、
  租户编号、用量页文案、实例状态依赖），与本次改动无关，属既有测试与页面文案/环境漂移。

### 部署与回滚

- 同步：`rsync` 到 `/root/yx-workbench-cloud/`；构建 `yx-spawner:wave2`；
  `docker compose up -d --no-deps spawner`；`/register` 200，页面已含新文案与眼睛按钮。
- 回滚镜像（本次改动前）：`sha256:9f703f0779ac1aa9812a32c816f76cdc9b7381dbdb78f28e36bec5dceffddce6`
  → `docker tag 9f703f… yx-spawner:wave2 && up -d --no-deps spawner`。

## 无限画布补落修复（2026-12-05 已部署）

用户症状：生成成功、图片在图库/预览里可见，但「无限画布」空白，手动点一次
「无限画布」才出现。根因是 dsh-image-gen 0.12.5 的三段时序叠加：

1. `pushTlLandingsLive` 只在画布已挂载时入队，图库页展开（StudioView 卸载）
   时完成的结果被整批丢弃；
2. 最后一个画布卸载时清理逻辑删除 `fromConversation/onlyWhileCanvasOpen`
   待落项，切页即丢图；
3. `canvasSurface !== "infinite"` 时 tldraw 整块卸载，生成在预览界面完成时
   消费者不存在，只能等手动切回重挂载。

修法（`deploy/images/harness/patch-image-gen.mjs`，不改宿主/不 fork）：

- `yx-landing-keep-v1`：始终入队；卸载不删待落项，队列只由「清空画布」清空；
- `yx-canvas-keepalive-v2`：StudioView 挂载期间 tldraw 常驻，预览界面下
  `position:absolute; inset:0; visibility:hidden; pointer-events:none`，
  切回时复用同一编辑器；
- `yx-canvas-column-pos-v1`：画布列补 `position:relative`；
- `yx-canvas-camera-guard-v1`：零尺寸隐藏视口跳过 fit，避免相机被压到 5%。

实测：本地 3180 用页面内 mock 生图（未调真实 provider）跑通 A 正常生成、
B 图库展开期间生成、C 生成在预览界面完成、D 落地中切页四个场景，`shapes`
与图片数量均正确；C 切回后 `sameNode:true`、缩放 86%。第一版 `display:none`
会把缩放压到 5%，已回退并加相机守卫。详见
`docs/deploy/canvas-landing-report.md`，截图 `docs/deploy/canvas-landing-shots/`。

云上部署：构建 `yx-harness:canvasfix-20261205`，重建两个在线实例
（`inst_01ef…`/`inst_0cee…`）与预热实例；数据卷保留、实例 `ready`。三个容器
内 `client.js` 4,987,592 字节、五个标记全部命中；浏览器实测工作台/图像工作台
正常，切预览后画布 `visibility:hidden` 但 tldraw 仍在，切回 `sameNode:true`。
**云上没有触发生图**（避免付费）。

⚠️ 镜像标签坑：`docker build` 后 `yx-harness:0.1.0` 出现旧/新镜像重复条目，
`docker create` 仍解析到旧镜像（手工 `docker run` 却是新镜像）。本次改用显式
标签 `canvasfix-20261205`，云上 `deploy/cloud/.env` 的 `YX_INSTANCE_IMAGE`
已指到它；后续构建建议每次用新的显式标签。旧 `.env` 备份在
`deploy/cloud/.env.bak-20261205`。

## 生图工作台实测 + 模型选择持久化（2026-12-05 已部署）

浏览器级真实实测（普通账号 `imgtest01`，非 admin）走完「图像工作台 → 文生图 →
出图 → 扣积分 → 管理台归因」全流程，并修掉三个生产问题：

1. **实例拿不到上游图片 URL**：provider 返回 `url` 时，实例在内部租户网无外网，
   `openai-compat image download failed … EAI_AGAIN`。gateway-front 新增
   `inlineImageUrls()`：在网关侧下载上游图片并改写为 `b64_json`（16MB 上限、
   15s 超时、拒绝私网地址；`YX_IMAGE_INLINE_ALLOW_PRIVATE=1` 仅测试用）。
2. **积分归因错模型**：gateway-front 记账事件补 `model` 字段，spawner 不再回退到
   「第一条生图定价」。账本 43/44 行为 flare、45 行为 sunburst，与请求模型一致。
3. **模型选择刷新丢失**：构建期补丁 `deploy/images/harness/patch-image-gen.mjs`
   改 dsh-image-gen 0.12.5 产物：选择写入 `localStorage["dsh-ig:studio:model"]`，
   刷新/重开工作台后在平台下发的候选列表内恢复；候选列表仍来自 catalog，
   管理台增删模型会自动跟随。不改宿主源码、不 fork npm 包。

视觉追加：「Agent 执行流程」面板黑底改蓝白网栅格（`study-execution-canvas`
插件 CSS 覆盖 `color-scheme: light dark` 的 `#141414`），蓝白渐变 + 36/12px 网格，
与玻璃风一致；宿主包未改。前后截图 `/tmp/yx-agent-panel-before.png`、
`/tmp/yx-agent-panel-after.png`。

- 部署：构建 `yx-gateway-front:wave2` 与 `yx-harness:0.1.0`；只重建
  `yx-cloud-gateway-front-1`，并删除测试实例容器后 `POST /api/instances/ensure`
  按新镜像重建（`created:true`）。其余容器未动。
- 验证：gateway-front 35/35、`tsc --noEmit` 通过；实例内 `models.patch.yml`
  含双模型、`client.js` 含持久化标记。
- 真实花费（本次新增）：生图 3 张 = **30 积分 / ¥3.00**（上游成本 ¥0.1767）；
  当日该账号累计 4 张 = 40 积分 / ¥4.00（其中 1 张为当天更早的旧账）。
  积分钱包 `free_remaining` 50→10，与 4×10 完全一致；网关图片日配额 used=3/10。
- UI 层坑（已在 2026-12-05 修复，见上节）：图库展开时画布已卸载，图片只留在
  待落地队列；切换一次「无限画布」重挂载才补落。现改为始终入队 + 画布常驻，
  不再需要手动切换。
- 已知边界：`/admin/usage` 只按用户聚合（张数/积分/成本），模型级归因在
  `credit_ledger.model` 与 `/admin/credits` 的定价表；本次以账本 SQL 核验。

## UX 信息气味修复（2026-12-04 已部署）

按 `docs/deploy/ux-information-scent-audit.md` §6 修复 P0 两条 + P1 批量，详见
`docs/deploy/ux-scent-fix-report.md`（含 29 条状态与实测证据）。

- P0-1：新账号「创建工作台」改为状态驱动 + 无 JS 表单，全新账号实测从 `none`
  到 `ready` 并进入工作台。
- P0-2：用量面板改读 `credit_ledger`；`2026-12-04` 云端实测 22.53 积分 /
  ¥0.3289 / 30 条 / 2 张，与账本 SQL 完全一致。
- P1：状态词中文化、邀请码整句分享、改价页重排 + 实时预览 + 网关操作分离、
  模型表单去技术化 + 发布确认、禁用用户侧模型配置与远程连接、模板弹窗确认画面、
  移除未开放的搜索框等；未完成项（P1-4 测试连接、P1-8 默认落点、P1-9 账号链接、
  P1-10 SSO）在报告中如实标注原因。
- 部署：同步仓库 → 构建 `yx-spawner:wave2` 与 `yx-harness:0.1.0` → 仅重建
  spawner；`/healthz` 200，其余容器 uptime 未变；测试账号已删除、测试邀请码已撤销。


> 状态：**M0-M5 + 云端上线 + 运营控制台 v1 + 薄积分层 v1 全部完成**
> 本文件替代旧版暂停存档；旧 spike 细节见各报告

## 里程碑终态

| 里程碑 | 状态 | 关键证据 |
|---|---|---|
| M0 契约与验证 | ✅ | contracts v0.2 + DECISIONS-v0.2.md（15 项拍板） |
| M1 容器化 | ✅ | 镜像 1.71GB、只读 rootfs、容器 e2e 全链+重启恢复（m1-e2e-report） |
| M2 网关与额度 | ✅ | LiteLLM+gateway-front+image-quota；13/13 E2E；D4 结论：薄适配器路线 |
| M3 Spawner | ✅ | 六任务全清；WS 31 分钟实测；84 测试 82 pass；m3-summary.md |
| M4 安全 | ✅（本机可及） | 脱敏三服务落地；加固本机实测；runsc/nftables 备稿待云（m4-wave1-report） |
| M5 租户隔离 | ✅ 5.1/5.2 | 38 端点覆盖表；108 测试 0 fail；双模式兼容（m5-tenant-report） |
| 云端上线 | ✅ | app.anxinban.art:9500（Caddy TLS 真证书）+ i-\*.i.anxinban.art 实例域 |
| 运营控制台 v1 | ✅ | commit a4b6405 + bca7bc0 + 34b0132；云上全功能实测通过 |
| 薄积分层 v1 | ✅ 已部署 | migration 005 + spawner/gateway-front 重建；文本/生图记账云端实测 |

## 认证链路视觉统一（2026-12-04 已部署）

登录 / 注册 / 隐私 / 账号页从米色纸面风改为与管理台、工作台一致的 Apple 玻璃拟态，
纯视觉改动（`services/spawner/src/http/pages.ts`，文案/信息架构/功能不变）。详细验收见
`AUTH-GLASS-REPORT.md`，前后截图在 `shots/auth-glass/`。

- 部署：只同步 `pages.ts` → 构建 `yx-spawner:wave2` → `up -d --no-deps spawner`；
  仅 `yx-cloud-spawner-1` 重建，其余 8 个容器 uptime 未变（2026-12-04 16:28 UTC）。
- 回滚：`/root/yx-workbench-cloud/services/spawner/src/http/pages.ts.bak-39689f6`
  覆盖回源文件后重跑同一构建命令。
- 实测：`/healthz` 200；登录/注册/隐私 200 且 CSP 仍为严格无脚本；真实浏览器截图 +
  管理员真实登录账号页正常。

## 运营控制台 v1（2026-12-04 上线）

四板块全部在 `/admin` 之下，云上实测通过：

| 板块 | 路径 | 功能 |
|---|---|---|
| 用户管理 | `/admin` | 列表（用户名/租户/角色/注册时间/实例状态/当日用量）、禁用（立即踢下线+停实例）、启用、删除（审计） |
| 邀请码 | `/admin/invites` | 生成（次数/天数/备注）、列表（使用状态）、撤销（已撤销不能注册）、审计 |
| 实例监控 | `/admin/instances` | 运行实例（用户/创建时间/闲置时长/内存占用）、强制回收（停实例保数据卷）、预热池重建 |
| 用量面板 | `/admin/usage` | 每用户当日+累计：花费（¥）、文本 token（排除生图模型）、生图张数；全局合计 |

账号页（`/`）新增「我的工作台」入口：实例状态 + 创建/启动按钮 + 「进入工作台」
跳转 `https://i-<hex>.i.anxinban.art:9500`；无 JS 表单兜底可用；账号页 CSP 按需
放宽（script-src 'unsafe-inline' + connect-src 'self'），登录页与实例代理页 CSP 不变。

### 用量数据口径（重要）

- 文本 token/花费：LiteLLM `LiteLLM_SpendLogs` 只读查询，按 `api_key`（key token）归因；
  key 轮换后旧 key 通过 `user_key_hashes` 表归并（migration 003）。
- 生图张数：image-quota Redis 计数，按 `sha256(明文 key)` 指纹归因；
  当日键有过期时间，累计键 `yx:imgq:total:<hash>` 永久（v1 新增，存量环境累计只少不多）。
- LiteLLM 账本的 model 带 provider 前缀（`openai/gpt-image-2.6-flare`），排除生图模型
  用「精确相等或以 `/模型名` 结尾」，不能只写精确匹配（bca7bc0 修过的实测 bug）。

### 已修的关键 bug：实例重启 EACCES（34b0132）

`deploy/images/harness/entrypoint.mjs` 用 `writeFileSync(target, token, { mode: 0o400 })`
写只读 token——mode 只在新建时生效，重启时卷上已存在 0400 文件，覆盖写必然 EACCES，
entrypoint 退出、实例永远无法重启（强制回收后用户回不了工作台）。
修复：临时文件 + rename 原子覆盖（`writeReadOnlyFile`）。云上实测：回收后重启 4.5s 成功。

⚠️ **实例镜像是 `yx-harness:cloud-amd64`，改 entrypoint 必须在云上重新构建该镜像**
（`docker build -f deploy/images/harness/Dockerfile -t yx-harness:cloud-amd64 .`，amd64 约 7 分钟，
多数层有缓存时更快）。compose 栈不含它，光跑 deploy.sh 不会重建（除非 BUILD_HARNESS=1）。

## 平台级模板共享层（2026-12-04）

模板中心的 **13 个官方模板 + 44 张参考图** 已改为平台级全局只读共享层，所有租户可见；
用户自建模板仍按 `tenant_id` 租户私有（M5 隔离不破）。设计、迁移清单、部署与验收见
`docs/deploy/platform-templates.md`。

- 模板层：沿用 `origin='seed'` + `tenant_id=NULL`（不建新表、不复制数据），启动幂等 upsert。
- 参考图层：44 图权威副本由共享研学后端 `GET /api/template-refs/*` 提供；compose 把仓库根
  `template-refs/` 只读挂到 `study-backend:/opt/template-refs`。实例镜像同时内置只读副本
  `/opt/harness/template-refs`，插件本地优先、缺失时回落内网后端（实例 → 172.32.40.11:8896
  是既有白名单）。
- 部署影响：重建 `yx-cloud-study-backend-1` + 实例镜像 `yx-harness:0.1.0`（BUILD_HARNESS=1）；
  不碰 caddy/spawner/宿主机既有生产；存量实例可通过 `docker cp template-refs /data/workspace/`
  即时生效，新实例直接带图。
- 云上副本必须包含 `template-refs/`（旧副本曾漏同步）。

### 云上落地实测（2026-12-04）

| 项 | 结果 |
|---|---|
| study-backend 重建 | `docker compose up -d --build study-backend`；仅该容器重启，litellm/caddy/spawner/实例未动（litellm uptime 保持 44 分钟） |
| 后端参考图 | 容器内 `GET /api/template-refs/manifest` → `total:44`、15 个物料；`banner/01.jpg` → 200 / 52356 bytes |
| 实例镜像 | `yx-harness:0.1.0` 重建（sha256:56a2720b…），镜像内 `/opt/harness/template-refs` 15 目录；新实例直接命中 |
| 存量实例 | admin / 测试 / 预热 3 个实例 `docker cp` 44 图到 `/data/workspace/template-refs`，旧插件即时生效，无需重启 |
| 非 admin 实测 | 新建的普通账号（role=user，非管理员）登录 → `i-a42a50e705.i.anxinban.art` → 模板中心「全部 13 / 官方 13 / 我的 0」，13 张卡片参考图 `naturalWidth>0`、0 张破图 |
| 内网通道实测 | 临时在平台目录放 `banner/99-proxy-test.jpg`（实例镜像内没有），实例 `/study/template-refs/...` 经插件回落后端返回 200 / 52356 bytes；验证后已删除 |
| 断线影响 | 模板中心短时（study-backend 重建数秒）；其他服务零重启 |

遗留：镜像 tag 仍是 `yx-harness:0.1.0`（与既有约定一致，未换 tag）；存量旧实例的参考图是运行时复制，
容器被回收重建后会改用新镜像内的只读副本，行为不变。测试账号保留在云上供复验（role=user）。

## 主输入栏生图切换器修复（2026-12-05）

镜像 `yx-harness:pill3-20261205`，云上 `.env` 已切到该 tag（备份
`deploy/cloud/.env.bak-pill3-20261205`），spawner 已重建，实例容器按需重建。

- **根因**：平台模型目录原来用 `dsh --patch models.patch.yml` 下发，overlay 层
  高于 profile 用户层；主输入栏胶囊写设置时被 ConfigEditor 以「更高层覆盖」拒绝，
  界面报「切换失败：设置未保存，请重试」。
- **修复**：entrypoint 改为生成 `yx-platform-config` profile bundle，追加在
  `dsh.profile.bundles` 最后（高于内置 bundle、低于用户层）；不再传 `--patch`；
  `deploy/profiles/study-lite/cordis.patch.yml` 移除重复的 `llm-pi-ai` / `image-gen`。
- **用户层保留**：profile 每次启动从镜像重建，入口脚本保留上一次的
  `cordis.patch.yml` 接在默认层后；catalog revision 变化时剔除受管条目，让管理台
  新增/下线模型生效。
- **实测**：主输入栏出现「生图」胶囊，菜单列出 flare / sunburst；两个方向切换
  都成功并写入实例 `cordis.patch.yml`，`settings/describe` 同步变化；重启实例后
  选择仍在；未触发生图。截图 `docs/deploy/pill-switch-shots/`，细节见
  `docs/deploy/image-model-switch-entry-report.md`。
- **布局代价**：输入栏进入 compact 后文本模型标签收成图标（title/aria 仍完整），
  隐藏工作台快捷图标也无法避免；胶囊保持可见。

## 云端现状

- 云服务器 211.159.186.39；仓库副本 `/root/yx-workbench-cloud/`（rsync 自本机 harness-poc）
- 容器：`yx-cloud-*`（caddy/spawner/spawner-pg/gateway-front/litellm/litellm-pg/redis/study-backend）
  + `yx-inst-*` 用户实例（runsc + 自定义 seccomp）
- 管理凭据在 `/etc/yx/admin-test-creds.env`（0400 root，**不得进 git/报告**）
- 实例子域通配证书走 DNS-01；caddy 配置在 deploy/cloud/caddy/

## 剩余工作

1. **TBD-3 已解**（国内云已上线）；M6 容量实测、M7 运维手册草稿待排期
2. 产品决策待定：tenant 实例内团队空间是否绑定 tenant_id；M2 货币预算每日 cron 清零的安装
3. R4 计费（credits/钱包）是独立任务，不在控制台 v1 范围
4. 知识层手册质量门等待办见主体仓库 AGENT-V2.md（与本仓库独立）

## 关键索引

- 决议权威文件：docs/deploy/contracts/DECISIONS-v0.2.md
- 各里程碑报告：docs/deploy/m1-* 到 m5-*-report.md
- 云端部署操作手册：deploy/cloud/README.md

---

# 收官更新（2026-12-04）：真实 provider 联调完成

## 状态：✅ mock 已解除，云上跑真实 MiniMax + tokenfree 生图

| 事项 | 状态 | 证据/位置 |
|---|---|---|
| 文本上游 MiniMax | ✅ 真实链路通 | 实例内 `/v1/chat/completions` + 流式 `/v1/messages`（研学 65KB 大形状）均 200，usage 真实记账；密钥在云上 `/etc/yx/minimax.env`（0400，不进 git） |
| 生图上游 tokenfree | ✅ 真实链路通 | 实例内 `/v1/images/generations` 200，272 output tokens/张；密钥在 `/etc/yx/tokenfree.env` |
| mock 回退开关 | ✅ | `deploy.sh --mock` 或编辑 `/etc/yx/provider-upstream.env` 后重建 litellm 容器；密钥合成逻辑在 deploy.sh §1.2 |
| TPM/RPM 重标定 | ✅ | 200k TPM / 20 RPM。实测：研学单轮真实输入 ~16-20k tokens；TPM 预扣**不含** max_tokens（max_tokens=8192 不放大预扣）、串行完成即释放、单轮绝不误伤；RPM 限流实测精确拦截。wave2 的 5M/500 系 mock usage 失真，已回退 |
| 定价表落库 | ✅ | `deploy/gateway/PRICING.md`：MiniMax 官方人民币价（M3.1-Flash ¥1/¥4/M token 等）×0.139 折 USD 入 LiteLLM；gpt-image 按官方 $5/$30/M token 记账。用户价规则已定：文本=成本×1.2 折积分（1 积分=¥0.1）、生图 10 积分/张——**积分系统本身是薄积分层独立任务，本期未实现** |
| ¥5/天预算护栏 | ✅ 实测 | 测试密钥 max_budget $0.05 耗尽后请求 422 `budget_exhausted` 拦截（x-yanxue 信封正确） |
| 10 张/天生图护栏 | ✅ 实测 | 计数预置 9 后：第 10 张放行（remaining:0），第 11 张 422 `image_quota_exhausted` 拦截；实例内真实 key 头 `x-yanxue-image-remaining` 正确递减 |
| 计费精度校准 | ✅ 实测 | 生图 token 记账修正（曾踩坑：output_cost_per_image 兜底会覆盖 usage 精确账，spend 0.02 vs 实账 0.0082，已从配置移除，理由写在配置注释） |
| 断线影响 | 最小 | 只重建 litellm 容器（网关 10-20 秒级重启×3 次），spawner/caddy/实例零重启，无用户可感知断线 |

## 本次联调真实花费（2026-12-04）

- 文本：355k tokens（多轮 TPM 标定实验），账本 $0.0499
- 生图：5 张（1391 tokens），账本 $0.0645（其中 2 张按修正前的按张价虚高记账 $0.04）
- **合计账本 $0.114 ≈ ¥0.82**；上游实际扣费以 MiniMax/tokenfree 后台为准，可能更低

## 遗留问题（如实清单）

1. **tokenfree 渠道实际单价未知**：站点无公开定价（403/需登录）。账本按 OpenAI 官方价记，若渠道加价，预算护栏会**少记成本**（护栏偏松方向）。需要老板向渠道方确认单价后回填 PRICING.md。
2. MiniMax 缓存命中读价（1/10）与 M3 >512K 翻倍价无法用 LiteLLM 单一 input 价表达：缓存命中**多记**（偏保守不超支）、>512K **少记**（研学对话远低于 512K，实际不触发）。
3. 生图无 usage 时（上游异常返回）按 $0 记账——不收费方向，可接受。
4. M4 新型号未接入（老板工作台当前用 M3.1-Flash；M4 定价待官方页确认后可加白名单）。
5. 积分系统（钱包/流水/1.2 倍售价结算）不在本期，是薄积分层独立任务。
6. 每日预算清零 cron（reset-daily-spend.sh）内测期仍按需手动，未装 cron。

---

# 返工记录（2026-12-04 晚）：RPM/TPM 标定修正

首轮标定（200k TPM/20 RPM）上线即误伤老板真实使用（`[YX:rate_limited] scope=rpm`）。
根因两条：agentic 串行步速实测 ~31 req/min 超 20 RPM 上限；LiteLLM v3 预扣
= 输入+max_tokens（harness 显式发 131k），重叠请求叠加超 200k TPM。
修正为 **2M TPM / 60 RPM**，云上密钥与 compose 均已生效，实例内 20 连发
burst 与 4×151k 重叠预扣实测零误伤。详细依据见 deploy/cloud/README.md
「速率限制标定结论 v2」。

---

# LiteLLM 高级能力接入（2026-12-04）

## 状态：五项全部落地，云上真实链路实测

| 项 | 结果 | 证据 |
|---|---|---|
| 原生 Dashboard 安全接入 | ✅ | `https://litellm.i.anxinban.art:9500/ui/`；匿名 401、管理员会话 200（curl 双门实测）；ego-browser 用 `ops-admin` 登录后完整可用（Home：201 请求 / $0.52 / 938.9K tokens），截图 `/tmp/yx-litellm-dashboard.png` |
| 模型路由 + fallback | ✅ 演练通过 | 文本：主渠道密钥故意改错 → 经实例网关请求 200、内容正常（fallback 生效）；生图：主渠道密钥改错 → 生图仍 200、耗时 30.8s、账本 $0.03177 |
| 响应缓存 | ✅ 实测命中 | 同一研学 prompt 两次：1.743s → 0.0277s；第二次 SpendLogs spend=0，响应带 `x-litellm-cache-key`；Redis db1 有键 |
| 成本路由 | ✅ 机制验证 | `routing_strategy: cost-based-routing`；验证组 `yx-text-auto`（M3.1-Flash ¥1/M vs M3 ¥2.1/M）实调命中 **MiniMax-M3.1-Flash**（便宜者），usage 207+8 tokens |
| 生图计数面板 | ✅ 修复并实测 | 修复前该账号 `todayImages: null`（显示「不可用」）；真实生图后管理台 今日生图 3 / 累计生图 3，每行数字正常 |

## 关键实现

- Dashboard：Caddy 独立 site 块 + `forward_auth spawner:8080 /admin/litellm-auth`
  （`header_up Host spawner:8080`，避免被 spawner 当实例子域反代）；LiteLLM 自身
  登录为第二道门。账号在 `/etc/yx/litellm-ui.env`（0400），deploy.sh §1.3 首次
  部署自动生成（本次补上，避免新环境 compose 因缺 env_file 启动失败）。
- fallback：每个用户可见模型配 `*-backup` deployment（不在网关白名单，租户请求不到）；
  `enforce_fallback_model_access: false` 否则 LiteLLM 会以「key 无权调用备用模型名」
  跳过 fallback（实测日志 `caller is not authorized to call it`）。`num_retries: 0` 不变。
- 缓存：Redis db1，TTL 3600s，只缓存 completion/acompletion；生图不缓存。
- 成本路由：同一 `model_name` 多 deployment 时选单价最低；当前用户可见模型组各只有
  1 个 deployment，线上行为不变；`yx-text-auto` 仅为内部验证组。
- 生图归属：指纹取 `user_key_hashes.key_hash` 与 LiteLLM key token 的并集
  （生产 token == sha256(明文 key)），修复控制台 v1 之前创建的存量实例计数丢失。

## 本次真实花费

- 生图 1 张（fallback 演练）：$0.03177（1074 tokens）
- 文本 fallback 演练 + 缓存两次 + 成本路由一次：合计 < $0.0002
- **账本合计约 $0.032（≈¥0.23）**；上游实际扣费以渠道后台为准

## 遗留（如实）

1. 备用渠道默认与主渠道同源（deploy.sh 未配置独立灾备端点时）——fallback 机制
   已真实演练，但「跨渠道容灾」要等渠道方提供备用地址后在 `/etc/yx/*.env` 补
   `*_BACKUP_*`，重跑 deploy.sh 生效。
2. 控制台 v1 之前的历史 Redis 计数键若无法对应到当前任何 key 指纹，仍不会出现在
   面板（只影响存量、且只少不多）；新计数全部可归属。
3. 成本路由的 `yx-text-auto` 是验证组，不在租户白名单；真要按业务分流需把候选
   模型加入同一 model_name 组并加入 `YX_TEXT_MODEL_IDS`。
4. LiteLLM Dashboard 顶部提示「Environment-credential login is enabled」：当前用
   env 账号（`/etc/yx/litellm-ui.env`）登录，属预期；后续可改 DB 用户体系。
5. 部署窗口：本次改 litellm 配置时检测到并行 worker 的 RPM 标定也在动 LiteLLM，
   已按「重建前先看实况、只重建 litellm 容器」串行执行；spawner/caddy/实例未受影响。
6. 验证用临时管理员会话已从 DB 删除；ego 浏览器里清理了 `yx_session` Cookie，
   该浏览器中的测试账号需要重新登录一次（服务端会话未吊销）。

## 全局模型 / 插件管理台（2026-12-04）

老板在管理台加模型、上传插件，所有用户实例（存量 + 新开）自动获得；
普通用户没有任何自行配置模型/插件的入口。commit `64e5816` 起，
后续修复 `1f38286`、`2297b5c`、`a24edfb`、`75bc506`。

### 老板操作路径

1. 登录 `https://app.anxinban.art:9500`（admin 账号）→ 顶栏「模型」/「插件」。
2. 模型：填模型名（用户看到的名字）、类型（文本/生图）、上游模型名、渠道
   baseURL、渠道密钥、单价 →「添加并发布」。密钥只写服务器
   `/etc/yx/agent-config/keys/` 下 0400 文件，不进数据库明文、不进浏览器。
3. 插件：上传 `npm pack` 生成的 .tgz（包内 package.json 需带 `dsh.bundle`）→
   「上传并发布」。同名插件需先删旧版。
4. 发布动作：写 LiteLLM `/model/new`（不重启网关）→ 物化目录 → 滚动重建
   在线实例 → 同步存量虚拟密钥白名单。任何一步失败都会在页面上报错并提供
   「重新发布配置」。

### 分发管道

```
管理台 ──写──> PostgreSQL(platform_models / platform_plugins / config_revision)
                     │ PlatformService.materialize()
                     ▼
        /etc/yx/agent-config/catalog.json（不含密钥）
                     │ 内网 http://172.32.40.2:8080，Bearer 分发令牌
                     ▼
   实例 entrypoint 启动时拉取 ──> 生成 yx-platform-config profile bundle
                              └─> 解包插件到 /data/dsh-home/platform/plugins
```

- 存量实例：发布时按用户加锁「停 → 启」，数据卷保留；新实例开箱即用。
- 预热池实例不参与滚动刷新，部署后需销毁重建一次（见下）。
- 白名单读取：litellm 守卫与 gateway-front 都按 mtime 缓存读 catalog，
  加/删模型无需重启这两个服务。
- 插件一期只做「分发 + 启用」；插件运行期依赖需镜像内共享
  `/opt/harness/plugins/node_modules` 已有，否则需要把依赖打进插件包。

### 本次云上落地与实测证据

| 项 | 结果 |
|---|---|
| 迁移 | `004_platform_config.sql` applied；catalog r1 = 6 内置模型 / 0 插件 |
| 管理台加模型 | 加 `yx-test-echo`（上游 MiniMax-M3.1-Flash，¥1/¥4 每百万 token）→ catalog r2 含该模型；LiteLLM `/model/info` 可见；存量密钥 3 把同步 |
| 实例内可选 | 非 admin 新账号实例 `inst_d250…`（14.1s 就绪）内 `/data/dsh-home/platform/models.patch.yml` 含 `yx-test-echo`；`dsh study-lite --patch … --dump-config` 的 llm-pi-ai 模型列表含该项（下拉框数据源） |
| 真实调用 | 实例内用用户虚拟密钥调网关 `model=yx-test-echo` → HTTP 200，usage 203+8 tokens；LiteLLM SpendLogs `openai/MiniMax-M3.1-Flash` spend **$0.0000327（≈¥0.0000045）** |
| 管理台上传插件 | `dsh-platform-hello@0.1.0` → catalog r3；在线实例滚动重建后插件文件、profile dependency/bundles、node_modules 软链齐全；`GET /platform/hello` → 200 `{"ok":true,"plugin":"dsh-platform-hello","version":"0.1.0"}` |
| 删除传播 | 删模型+插件 → catalog r5 只剩 6 内置模型、0 插件；LiteLLM 模型已删；实例重启后读到 r5 |
| 权限边界 | 非 admin：`/admin`、`/admin/models`、`/admin/plugins`、`/admin/instances` 全 403，POST 加模型 403；`/internal/instance-config` 无 token / 错 token 均 404；实例内 `plugin-manager`、`ui-plugin-manager`、`plugin-inventory`、`cordis-host-runner` 均 disabled |
| 预热池 | 旧镜像预热实例销毁后自动补建 `inst_d1c9…`（新镜像），启动日志显示拉取 catalog 200 |

测试账号/模型/插件均已删除，最终库只剩 owner admin + 1 个普通测试账号。

### 本次踩到并修掉的三个坑（都已进代码）

1. **固定 IP 冲突**：`compose run` 迁移容器与运行中的 spawner 同时要占
   tenant-net `172.32.40.2` → `Address already in use`。迁移前先停 spawner，
   跑完再 `up -d`。（`2297b5c`）
2. **catalog 目录权限**：`/etc/yx/agent-config` 原为 0750 root:root，
   gateway-front（uid 1000）与 litellm（uid 65532）读不到 catalog，
   表现为「管理台加了模型，调用仍 403 model_not_allowed」。父目录改 0755，
   keys/plugins 保持 0700。（`75bc506`）
3. **虚拟密钥轮换顺序**：LiteLLM 要求 key_alias 全局唯一，旧钥未删时
   `/key/generate` 直接 400（`Key with alias … already exists`），导致
   spawner 重启后首次启动实例、发布模型触发的滚动刷新全部失败。改为先删
   旧钥再签新钥；删除失败则让本次启动失败并重试。（`a24edfb`）

另外 nftables 白名单补了「实例 → Spawner 8080」双向放行（原先只放行
Spawner → 实例 3180），否则实例拉 catalog 超时并静默回退内置模型。

### 遗留（如实）

1. 首次发布（修复前）滚动刷新失败，owner 的旧实例停在 `stopped`；下次登录
   访问会自动按新镜像启动，用户数据卷未动。
2. 发布是同步动作：滚动重建 1 个实例约 4s，实例多时管理台请求会变长；
   目前只有「重新发布配置」作为失败重试入口。
3. 插件运行期依赖目前只共享镜像内已有的 `@deepseek-ai/dsh-tools`、
   `dsh-llm`；更复杂的插件需要把依赖打进 tarball。
4. 分发令牌（`YX_PLATFORM_CONFIG_TOKEN`）只支持手动轮换：改 `.env` 后需
   重建 spawner 并重启全部实例。
5. 预热池不会随发布自动换镜像；改了实例镜像后要销毁一次预热实例让池子补齐。
6. 宿主机还有 2 个历史预热卷（`yx-prewarm-inst_0d48…`、`…9955…`）未清理，
   属早期销毁实例的残留，不影响运行。
---

# 薄积分层 v1（2026-12-04）

## 状态：已部署云上并通过端到端记账实测（2026-12-04 15:13 UTC）

设计与运维细节见 **`docs/deploy/credits-v1.md`**；价格口径见 `deploy/gateway/PRICING.md`。

- 代码：已 rebase 到 main@f157fef（含管理台全部修复）之上，migration 为
  `005_credits.sql`（管理台保留 `004_platform_config.sql`，编号不冲突）；云端镜像
  已按合并后代码重建，管理台修复与积分层同时生效。
- 测试：spawner 133 tests / 131 pass / 0 fail / 2 skipped（真实 PG 隔离库
  `yx_credits_test`）；gateway-front 34/34；image-quota 14/14；spawner `npm run typecheck` 通过（gateway-front 无独立 tsc 配置）。
- 攻击面实测：并发超花、幂等键重放、兑换码并发抢兑、负数余额、账本 UPDATE/DELETE
  六类用例全部通过（见 `credits-attack.test.mjs`）。
- 部署：只重建 `spawner` + `gateway-front`（`--no-deps`），未重启 litellm/caddy/
  study-backend；`schema_migrations` 止于 `005_credits.sql`；spawner 启动日志
  `credits=on schema=005_credits.sql`，两个容器 `RestartCount=0`。
- 端到端实测（真实付费，最小量）：
  - 生图 2 张 → 账本 2 行 `image_count`，各 10 积分 / 成本 ¥0.0589，
    幂等键 `image:<stream_id>`；Stream 游标推进到 `1796397347319-0`。
  - 文本 1 笔（203 输入 + 1 输出 token）→ `text_token` 0.002484 积分 /
    成本 ¥0.000207；另回填 27 笔部署前历史 SpendLogs（2.5306 积分 / ¥0.2109）。
  - 游标 `litellm_text=2026-12-04 15:15:30.511`、`image_stream=1796397347319-0`、
    `litellm_budget_reset=2026-12-04`。
  - 对账：两个钱包 `balance_credits = Σ流水 = 0`，`free_remaining` 与应发-已用
    完全一致（47.469356 / 29.997516），无欠费。
  - `/admin/credits` 未登录返回 `303 → /login`（路由存在且按管理员鉴权）。
- 本次新增真实花费：生图 2 张 ≈ **$0.0164**（¥0.1178）+ 文本 ≈ **$0.00003**
  （¥0.000207）；历史回填部分为部署前已发生的 $0.0293，不是本次新增支出。
- 云端修掉两个生产 bug（均已补回归测试）：
  1. Redis `XRANGE` 开区间语法写成 `(-` / `(id)` 均非法，正确是 `(id`（无右括号）；
  2. 文本游标窗口锚在 `cursor - 1 hour`，无新事件时每分钟重扫同一批、游标永不前进；
     改为严格 `startTime > cursor`，并把幂等命中计入 `skipped`。
- 验证用临时 LiteLLM key 与 `user_key_hashes` 临时行已清理，未在账本留测试假数据。
