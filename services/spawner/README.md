# Spawner（调度与认证服务）

M3 的 Spawner 骨架与认证模块。当前状态：

| 任务 | 状态 | 内容 |
|---|---|---|
| TASK-3.1 | ✅ | 配置校验、PostgreSQL 表结构与迁移、模块骨架、单元测试、类型检查 |
| TASK-3.2 | ✅ | 邀请码注册、登录、登出、HttpOnly+Secure+SameSite Cookie、argon2id、登录限流、隐私提示 |
| TASK-3.3–3.6 | ⏳ | 实例生命周期 / 反向代理 / 管理页 / 数据删除：本目录已留接缝，未实现 |

> 网关虚拟密钥客户端在 `src/gateway/`（M2 TASK-2.2，所有权不同，本波未改动）。
> 本服务不接触 Harness launch token，也不代理实例；那是 TASK-3.3/3.4。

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
│   │   └── repository.ts   实例表访问接缝（3.3–3.6 使用）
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

- **TASK-3.3**：`src/instances/repository.ts` + `status.ts`；创建实例时调用 `src/gateway/client.ts` 签发虚拟密钥，只把 `keyId` 写入 `instances.gateway_key_id`。
- **TASK-3.4**：代理层只认 `sessions` 表解析出的用户；按 `instances.host` 找实例；launch token / Cookie 只放内存。
- **TASK-3.5**：管理页复用 `audit_log`、`invites`、`instances` 表；管理员角色已由 `users.role` 预留。
- **TASK-3.6**：删除用户时删除实例与卷、吊销网关密钥；`audit_log.actor_user_id` 不设外键，脱敏记录保留。
