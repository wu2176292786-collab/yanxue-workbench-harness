# Spawner（调度与认证服务）

M3 的 Spawner 骨架与认证模块。当前状态：

| 任务 | 状态 | 内容 |
|---|---|---|
| TASK-3.1 | ✅ | 配置校验、PostgreSQL 表结构与迁移、模块骨架、单元测试、类型检查 |
| TASK-3.2 | ✅ | 邀请码注册、登录、登出、HttpOnly+Secure+SameSite Cookie、argon2id、登录限流、隐私提示 |
| TASK-3.3 | ✅ | 按需创建实例（数据卷/虚拟密钥/租户 JWT）、契约 v0.2 健康检查、闲置停机、预热池、全局上限与排队 |
| TASK-3.4 | ✅ | HTTP/WS 反向代理、服务端代认证、双实例隔离、SSE 流式、长连接与断线重连 |
| TASK-3.5 | ✅ | 管理台：用户列表、邀请码生成、实例状态、当日用量（mock 标注）、停用/恢复、审计 |
| TASK-3.6 | ✅ | 用户数据删除：实例/数据卷/虚拟密钥处置 + 脱敏审计留存，自服务与管理员两条入口 |

> 网关虚拟密钥客户端在 `src/gateway/`（M2 TASK-2.2，所有权不同，本波未改动）。
> 本服务读取 Harness launch token（secret 文件）但只放内存，不落库、不打日志。
> 各波验证与真实/mock 边界见 `docs/deploy/m3-wave2-report.md`、`m3-wave3-report.md`。

## 目录

```
services/spawner/
├── src/
│   ├── index.ts            启动入口：配置校验 → 数据库 → 迁移检查 → 监听
│   ├── config.ts           环境变量读取与启动期校验（失败即退出）
│   ├── db.ts               pg 连接池、事务、健康检查
│   ├── migrate.ts          迁移执行器（advisory lock + checksum）
│   ├── migrate-cli.ts      npm run migrate
│   ├── errors.ts           对外错误信封与中文提示
│   ├── audit.ts            审计日志写入（脱敏约定见文件头）
│   ├── auth/
│   │   ├── service.ts      注册 / 登录 / 登出业务
│   │   ├── sessions.ts     服务端会话（只存 token 摘要）
│   │   ├── invites.ts      邀请码生成、校验、事务内消费
│   │   ├── password.ts       argon2id 哈希与校验
│   │   ├── policy.ts       用户名 / 密码 / 称呼规则
│   │   ├── rate-limit.ts   登录失败滑动窗口（账号 + IP）
│   │   └── tokens.ts       随机 token、SHA-256、邀请码格式
│   ├── http/
│   │   ├── app.ts          路由与安全响应头
│   │   ├── request.ts      请求体、客户端 IP、同源校验、安全头
│   │   ├── cookies.ts      Set-Cookie / Cookie 解析
│   │   └── pages.ts        登录/注册/隐私/账户页（纯服务端渲染）
│   ├── instances/
│   │   ├── status.ts       实例状态机（契约 §9 迁移表）
│   │   ├── repository.ts   实例表访问（状态迁移、按用户/状态查询、上限统计）
│   │   ├── manager.ts      生命周期：创建/复用/停机/销毁/预热/排队/对账
│   │   ├── docker-runtime.ts  Docker CLI 编排 + 可替换 EndpointResolver（D12）
│   │   ├── runtime.ts      容器运行时接口（测试替身实现它）
│   │   ├── health.ts       契约 v0.2 三层探针（401 / 303 / 200）
│   │   ├── key-issuer.ts   虚拟密钥签发（mock / M2 网关真实实现）
│   │   └── tenant-token.ts 租户 JWT（HS256）签发与测试侧校验
│   ├── cli/invite.ts       邀请码生成 CLI（3.5 管理页之前的过渡）
│   └── gateway/            M2 网关客户端（未改动）
├── migrations/001_init.sql users / invites / sessions / instances / audit_log
├── test/                   单元测试 + 需要 PostgreSQL 的集成测试
├── docker-compose.yml      本地开发用 PostgreSQL（不用于生产）
└── .env.example            环境变量模板（真实 .env 不入库）
```

## 本地运行

```sh
cd services/spawner
cp .env.example .env              # 按需修改；生产不要沿用示例值
docker compose up -d              # PostgreSQL 17，127.0.0.1:55432
npm install
npm run migrate                   # 必须先迁移，服务启动会检查
npm run invite -- --note "张三" --days 7
npm run dev                       # http://127.0.0.1:8080
```

- `npm run migrate` 只要求 `YX_DATABASE_URL` 等配置完整；它和执行器共用 `loadConfig`。
- 服务启动时若 `schema_migrations` 为空会以非 0 退出，不会带病启动。
- 本地 `.env` 不会被读取（Node 不自动加载）；请用 `export`、direnv 或容器环境注入。

## 验证

```sh
cd services/spawner
npx tsc -p tsconfig.json --noEmit                 # 类型检查
npm test                                          # 无数据库时集成测试自动跳过
YX_TEST_DATABASE_URL='postgres://.../yx_spawner' npm test   # 含数据库集成测试

# 真实 Docker（可选，本机 M1 镜像；创建/删除真实容器与数据卷，不产生模型费用）
node scripts/smoke-instance.mjs
YX_TEST_DATABASE_URL='postgres://.../yx_spawner' YX_SPAWNER_DOCKER_TESTS=1 \
  node --test --test-name-pattern 'real Docker' test/instances-manager.test.mjs
```

## 仅向一个账号发布候选工作台

默认关闭。只在 Spawner 设置这两项，不改变全站的 `YX_INSTANCE_IMAGE`、预热池或平台插件发布配置：

- `YX_INSTANCE_CANARY_USER_ID`：按已确认的账号在平台查得的内部 `users.id`（`u_` 后 12 位），不是用户名。只允许一个 ID，不支持列表或通配符。
- `YX_INSTANCE_CANARY_IMAGE_ID`：目标 Docker 主机上 `docker image inspect --format '{{.Id}}' <候选镜像>` 的完整输出（`sha256:…`），不是 tag，也不是仓库摘要。未加载或实际 ID 不符就失败，不联网拉取或改用默认版。

上线前先提交代码，确认主机可用空间、镜像架构与插件清单兼容，保存原 Spawner 配置和目标容器的 `docker inspect --format '{{.Image}}'` 值，保留对应镜像。候选版使用独立标签，不得覆盖默认标签。先在隔离环境校验两项配置；缺一或格式错误时 Spawner 拒绝启动。

在无实例启动中、目标账号无进行中任务时，仅更新 Spawner（可能短暂断开代理连接）。已有健康实例继续原版本；配置只在下次实际创建容器时生效。需立即切换时，以该账号会话依次调用 `POST /api/instances/stop` 和 `POST /api/instances/ensure`，不要直接停止实例容器或执行全站刷新。核对实例就绪、数据卷和实际 `.Image` 值，再确认非目标实例和预热池不变。请求参数不能选镜像，候选版本身也不代表付费权限。

回滚：若目标原版本不同于默认版，保留账号 ID，将固定镜像改为刚才记录的原镜像 ID；若要回归默认版则同时清空两项。更新 Spawner 后仅重开此账号，若状态已是 `failed` 则直接 `ensure`，验证原镜像与数据卷。不要销毁用户实例或数据卷。

## HTTP 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/healthz` | 存活 + 数据库连通性；不泄露版本/库名 |
| GET | `/login` `/register` `/privacy` | 纯 HTML，无 JavaScript |
| POST | `/login` `/register` `/logout` | 表单流程，303 重定向 |
| GET | `/api/auth/me` | 当前会话用户 |
| POST | `/api/auth/login` | JSON 登录 |
| POST | `/api/auth/register` | JSON 注册（邀请码） |
| POST | `/api/auth/logout` | JSON 登出 |
| GET | `/api/instances/me` | 当前用户实例状态（不含 token/endpoint） |
| POST | `/api/instances/ensure` | 按需创建/复用实例；上限满时排队 |
| POST | `/api/instances/stop` | 停止实例（保留数据卷与密钥） |
| POST | `/api/instances/destroy` | 销毁实例、数据卷并吊销虚拟密钥 |
| GET | `/api/instances/stats` | 实例池统计（仅管理员） |
| GET | `/admin` | 管理台（仅管理员，非管理员 403） |
| POST | `/admin/invites` | 生成邀请码（明文只显示一次） |
| POST | `/admin/users/:id/disable` `/enable` | 停用/恢复用户；停用立即撤销会话 |
| POST | `/api/admin/learning` | 以管理员会话查看策略、调整试点、关联成员、查询回执和日报 |
| GET | `/api/admin/learning/tasks` | 最早的 100 条待同步账号任务，包括已删除账号的退出任务 |
| POST | `/api/admin/learning/tasks/retry` | 管理员按 `requestId` 重试一条已保存的任务 |
| GET/POST | `/admin/users/:id/delete` | 删除确认页 / 执行删除 |
| GET/POST | `/account/delete` | 本人注销账号、清理工作台并发起个人学习数据清理，保留企业共享资料 |
| * | `https://i-<id>.<YX_INSTANCE_DOMAIN>/**` | 反向代理到本人实例（HTTP + WebSocket，TASK-3.4） |

### 企业学习试点

在「用户管理 → 更多操作 → 企业学习试点」设置指定账号的上限、类型、有效期或成员关系。入口为 `GET /admin/users/:id/learning`。用户确认授权、采纳建议和管理个人或共享内容均在工作台「企业空间 → 学到的内容」完成。

先运行 `npm run migrate`，确认 `016_learning_account_tasks.sql` 已应用。Spawner 和 Study Backend 各自配置相同的独立 `YX_LEARNING_ADMIN_KEY`（至少 32 个可打印非空格 ASCII 字符）。Spawner 从 `YX_LEARNING_ADMIN_BASE_URL` 指定的服务根地址调用 `POST /internal/learning/admin`，默认沿用 `YX_INSTANCE_STUDY_API_BASE`。管理密钥只放在这两个服务中，不向实例、前端和日志分发。内部调用超时为 5 秒，不跟随重定向。

平台 JSON 接口使用现有管理员会话和同源校验。每次提供 `action`、`userId`（平台账号编号）和 `requestId`（建议 UUID）。Spawner 从账号表解析 JWT 的 `sub`，从会话取操作者。浏览器不得提交 `tenantId`、`orgTenantId` 或 `actor`。

| action | 其他参数与含义 |
|---|---|
| `status` | 查实际模式、原因代码、策略和成员版本 |
| `policy` | 用所有者账号设置 `maxMode`，可选 `allowedTypes`、`startsAt`、`expiresAt`。时间为 Unix 毫秒 |
| `pause` / `resume` | 用所有者账号暂停或恢复企业学习 |
| `member` | `userId` 指成员，`orgUserId` 指组织所有者。`role` 为 `owner/admin/editor/viewer/removed`，回到本人空间用 `owner` 且两个账号相同 |
| `receipt` | `receiptId` 指原操作编号，省略时用 `requestId` |
| `expiring` / `metrics` | 未来七天到期企业 / 账号所在企业的北京时间日报，日报可传 `day`（`YYYY-MM-DD`） |

更新策略、暂停、恢复、设置成员均须附 `reason`（只填操作目的，最长 256 字符）和 `expectedRevision`。从 `status` 取成员的 `membershipRevision` 或策略的 `revision`，首次为 0。收到 409 时重读状态。超时后先查回执，重发时沿用原编号和参数。

停用、恢复和删除沿用原账号入口，不能通过学习接口直接指定 `disable`、`enable`、`exit`。停用和删除先撤销平台会话、断开本进程代理连接，恢复后需重新登录。鉴权实时读库，不再使用 `YX_SESSION_CACHE_TTL_MS`。缺少 016 时拒绝删除。已迁移但未配置密钥时，账号操作和待同步任务仍一同落库。未确认前应按待重试处理，实例卷删除不代表学习数据已清理。实例处置失败时由管理员重试删除该停用账号。

配好密钥后启动即扫描任务，每 30 秒最多处理 20 条，按账号顺序重试，失败退避最长 32 分钟。也可向重试接口提交 `{"requestId":"待同步任务编号"}`。200 表示已确认，202 表示待重试，409 表示正在执行或需先处理更早的任务。只有后端返回同编号、同动作的 `completed` 才从队列移除，结果保留在 `learning.sync` 脱敏审计中。

### 实例子域名代理（TASK-3.4）

- 只认 `instances.host` 对应的实例，且必须属于当前登录用户；他人域名一律 `403`。
- 浏览器只携带 Spawner 的会话 Cookie。Harness 页面 Cookie 与每条 WebSocket 的
  API Cookie 都由 Spawner 在服务端用 launch token 换取后注入，`Set-Cookie` 与
  浏览器同名 Cookie 均被剥离；token / Cookie 只在内存，不落库、不写日志。
- 普通 HTTP 走 pageCookie；每个 `/api/remote.mux` 升级单独 `/connect` 换 v2
  Cookie（一条连接一个槽位），断线重连自动换新。
- SSE / chunked 边收边发（`flushHeaders` + pipe）；WS 双向直通，长连接期间禁止
  闲置回收。上游 401 时会重换页面会话并重试一次 GET/HEAD。
- 本地模拟泛解析：macOS 的 `*.localhost` 已由系统解析到 `::1`/`127.0.0.1`，
  因此本机默认 `YX_INSTANCE_DOMAIN=instances.localhost`。`/etc/hosts` 不支持
  `*` 通配，生产必须用泛解析 DNS（如 `*.instances.example.com`）+ Caddy。
- 非 443 本地端口需设 `YX_INSTANCE_PUBLIC_PORT`（与 Spawner 端口一致）；
  跨子域共享登录态需设 `YX_SESSION_COOKIE_DOMAIN` 为父域（本地留空时可用
  `Host` 子域 + 手工 Cookie 验证）。

### D13 长跑证据

```sh
YX_DATABASE_URL='postgres://...' \
YX_SESSION_SECRET=... YX_TENANT_TOKEN_SECRET=... \
node scripts/d13-longrun.mjs          # 默认 31 分钟，可加 D13_DURATION_SECONDS
```

同时跑：契约替身 WS + SSE、真实 M1 容器 WS，逐事件/逐心跳记录到达时间，
证据写入 `docs/deploy/evidence/d13-*.json`。不调用模型、不产生费用；真实容器
结束后销毁。Docker 不可用时该段标记 skipped，不影响其余段。

管理员账号用 SQL 指定（没有自助提权入口）：

```sql
UPDATE users SET role = 'admin' WHERE lower(username) = lower('你的用户名');
```

管理台的「今日用量」在 `YX_GATEWAY_MODE=mock` 下是按账号派生的示例值，页面
标注「示例」；真实模式通过 M2 网关 `/key/info` 读取并换算人民币。删除用户时，平台先撤销访问并保存退出任务，
再销毁实例、删除数据卷、吊销虚拟密钥。这三步完成后才移除账号。删除审计不包含用户名、昵称、租户编号或 IP。

错误统一为 `{ "error": { "code": "...", "message": "中文提示" } }`。
登录限流命中返回 `429` + `Retry-After`。

## 安全要点（详情见 `docs/deploy/m3-wave1-report.md`）

- 密码 argon2id（m=19 MiB, t=2, p=1），只存 PHC 字符串。
- 会话 token 32 字节随机，数据库只存 SHA-256；Cookie `HttpOnly; Secure; SameSite=Lax; Path=/`。
- 生产环境强制 HTTPS + Secure Cookie，否则拒绝启动。
- 账号 5 次失败 / 15 分钟、IP 30 次失败 / 15 分钟；未知用户名只计 IP，避免锁死他人。
- 注册失败按 IP 限流（默认 20 次 / 15 分钟），防止邀请码枚举。
- 邀请码一次性、可过期、可撤销，事务内 `FOR UPDATE` 消费，数据库只存摘要。
- POST 同源校验 + SameSite（纵深防御）；CSP 禁止脚本；所有输入参数化查询。
- 不记录密码、Cookie、会话 token、邀请码明文、租户 JWT、虚拟密钥。

## 给后续任务留的接缝

- **TASK-3.3（已完成）**：`InstanceManager.getRuntimeSession(instanceId)` 是给 3.4 的内存接缝，返回 endpoint 与页面 Cookie；不要把它写入数据库或日志。
- **TASK-3.4（已完成）**：`src/proxy/instance-proxy.ts`；代认证、双实例隔离、
  WS/SSE 流式与 D13 证据见 `docs/deploy/m3-wave3-report.md`。
- **TASK-3.5（已完成）**：`src/admin/` + `src/http/admin-pages.ts`；管理台与审计见
  `docs/deploy/m3-wave4-report.md`。
- **TASK-3.6（已完成）**：`InstanceManager.deleteUserData` 严格复核卷与密钥；
  `audit_log.actor_user_id` 不设外键，脱敏记录保留。

## 管理台模型与路由组评测（eval）

按功能重要性（P0 红线 / P1 核心 / P2 体验 / P3 细节）加权的自动化评测，含生命周期钩子与多轮循环：

```sh
npm run test:eval                 # 评估框架自测（不需要数据库）
npm run eval:routes -- --list     # 查看用例与权重
npm run eval:routes -- --loop 3 --out /tmp/yx-route-eval
```

测试计划、评分门禁、hooks / loop 说明与基线见 `evals/route-groups/TEST-PLAN.md`。
