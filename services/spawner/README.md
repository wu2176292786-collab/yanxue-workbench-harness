# Spawner（调度与认证服务）

M3 的 Spawner 骨架与认证模块。当前状态：

| 任务 | 状态 | 内容 |
|---|---|---|
| TASK-3.1 | ✅ | 配置校验、PostgreSQL 表结构与迁移、模块骨架、单元测试、类型检查 |
| TASK-3.2 | ✅ | 邀请码注册、登录、登出、HttpOnly+Secure+SameSite Cookie、argon2id、登录限流、隐私提示 |
| TASK-3.3 | ✅ | 按需创建实例（数据卷/虚拟密钥/租户 JWT）、契约 v0.2 健康检查、闲置停机、预热池、全局上限与排队 |
| TASK-3.4–3.6 | ⏳ | 反向代理 / 管理页 / 数据删除：生命周期接缝已实现，代理未实现 |

> 网关虚拟密钥客户端在 `src/gateway/`（M2 TASK-2.2，所有权不同，本波未改动）。
> 本服务读取 Harness launch token（secret 文件）但只放内存；反向代理见 TASK-3.4。
> 本波验证与真实/mock 边界见 `docs/deploy/m3-wave2-report.md`。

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
- **TASK-3.4**：代理层只认 `sessions` 表解析出的用户；按 `instances.host` 找实例；launch token / Cookie 只放内存。
- **TASK-3.5**：管理页复用 `audit_log`、`invites`、`instances` 表；管理员角色已由 `users.role` 预留。
- **TASK-3.6**：删除用户时删除实例与卷、吊销网关密钥；`audit_log.actor_user_id` 不设外键，脱敏记录保留。
