# M3 第一波报告：Spawner 骨架 + 认证（TASK-3.1 / TASK-3.2）

> 日期：2026-12-03｜分支：`task/m3-spawner`（基于 `main`）｜工作目录：`services/spawner/`
> 范围：只做 TASK-3.1 与 TASK-3.2；TASK-3.3–3.6 仅留接缝，未实现。
> 约束遵守：未改 `upstream/`；未调用任何真实付费 API；未触碰 3180/8896；未改 M2 的 `src/gateway/`。
> 提交：`8bdfc0c`（主体）、`324a035`（注册 IP 限流补强）。

---

## 1. 交付清单

### TASK-3.1 Spawner 骨架

| 交付物 | 位置 | 说明 |
|---|---|---|
| 项目结构 | `services/spawner/src/` | 配置、DB、迁移、错误、审计、auth、http、instances、CLI |
| 启动配置校验 | `src/config.ts`、`src/index.ts` | 缺必填项/占位符/生产 HTTP/弱密钥 → 汇总报错并非 0 退出 |
| 表结构与迁移 | `migrations/001_init.sql`、`src/migrate.ts` | users / invites / sessions / instances / audit_log；advisory lock + checksum |
| 迁移 CLI | `src/migrate-cli.ts` | `npm run migrate` |
| 本地 PG | `docker-compose.yml` | PostgreSQL 17，只绑 `127.0.0.1:55432`，开发专用 |
| 单元/集成测试 | `test/` | 39 个无 DB 测试；+15 个 DB 集成测试（共 54） |
| 类型检查 | `tsconfig.json` | `tsc --noEmit` 通过 |
| 邀请码 CLI | `src/cli/invite.ts` | TASK-3.5 管理页之前的过渡工具 |
| 文档 | `services/spawner/README.md`、本报告 | 运行、验证、安全约定、后续接缝 |

**为什么多一张 `sessions` 表**：任务要求四张业务表，但服务端会话必须有落点，且不能把 token 明文放 Cookie 以外的任何地方。`sessions` 只存 token 的 SHA-256 摘要，属于认证实现的必要表，已在迁移文件中注明。

### TASK-3.2 认证

| 交付物 | 位置 | 说明 |
|---|---|---|
| 邀请码注册 | `auth/service.ts`、`auth/invites.ts` | 一次性/可过期/可撤销；事务内 `FOR UPDATE` 消费；并发重放被拒 |
| 登录 / 登出 | `auth/service.ts`、`http/app.ts` | JSON API + 无 JavaScript 表单流程；登出撤销服务端会话 |
| 密码哈希 | `auth/password.ts` | argon2id（m=19456 KiB, t=2, p=1, 32B 输出） |
| 会话 Cookie | `http/cookies.ts` | `HttpOnly; Secure（生产）; SameSite=Lax; Path=/; Max-Age` |
| 登录限流 | `auth/rate-limit.ts` | 账号 5 次/15 分钟；IP 30 次/15 分钟；滑动窗口 + 内存上限 |
| 隐私提示 | `http/pages.ts` | 登录/注册/隐私页均展示「不上传真实学生信息」完整口径 |
| 安全自评 | 本报告 §4 | 逐项威胁与残余风险 |

---

## 2. 验证记录（可重复）

环境：Node v24.15.0、Docker 29.4.3 / Compose v5.1.4、PostgreSQL 17（容器 `yx-spawner-dev-postgres-1`）。

```sh
cd services/spawner
cp .env.example .env    # 或按下方 env 直接注入
docker compose up -d
npm install
npm run migrate
```

### 2.1 迁移实测（不是空跑）

```text
$ npm run migrate
applied 001_init.sql
迁移完成：新执行 1 个，跳过 0 个。

$ docker compose exec -T postgres psql -U yx -d yx_spawner -c '\dt'
 public | audit_log         | table
 public | instances         | table
 public | invites           | table
 public | schema_migrations | table
 public | sessions          | table
 public | users             | table
(6 rows)
```

再次执行迁移返回 `新执行 0 个，跳过 1 个`（checksum 一致），集成测试中亦有断言。

### 2.2 启动失败路径

| 场景 | 命令 | 结果 |
|---|---|---|
| 缺配置 | 清空环境后 `npx tsx src/index.ts` | stderr 列出 `YX_DATABASE_URL` / `YX_PUBLIC_BASE_URL` / `YX_SESSION_SECRET`；退出码 1 |
| 未迁移的库 | 指向空库 `yx_spawner_empty` | `数据库表结构尚未初始化，请先运行 npm run migrate`；退出码 1 |
| 生产 HTTP 地址 | 单测 `NODE_ENV=production` + `http://` | 配置校验拒绝 |
| 生产非 Secure Cookie | 单测 `YX_COOKIE_SECURE=false` | 配置校验拒绝 |
| 弱/占位会话密钥 | 单测 | 配置校验拒绝 |

### 2.3 测试与类型检查

```text
$ npx tsc -p tsconfig.json --noEmit
tsc OK

$ npm test                                   # 无数据库：集成测试跳过
ℹ tests 39  ℹ pass 39  ℹ fail 0

$ YX_TEST_DATABASE_URL='postgres://…/yx_spawner' npm test
ℹ tests 54  ℹ pass 54  ℹ fail 0
```

集成测试覆盖：迁移幂等、健康检查、页面隐私提示与无脚本、注册成功与 Cookie 属性、邀请码重放、用户名重复、弱密码不消耗邀请码、登录/`me`/登出撤销、无 JS 表单登录、**5 次失败后第 6 次返回 429 且正确密码在锁定期同样被拒**、审计行、跨源 POST 403、停用账号不泄露状态、SQL 风格用户名被拒、生产 Secure/HSTS、注册失败 IP 限流（第 4 次 429）。

### 2.4 手动端到端（真实 HTTP）

```text
$ npx tsx src/cli/invite.ts --note "e2e manual" --days 1
YX-…-GD02  可用 1 次 到期：2026-12-04T…

$ curl /healthz
{"status":"ok","database":"up"}

$ curl /login
200 text/html; charset=utf-8     # 含隐私提示、CSP default-src 'none'

$ curl -X POST /api/auth/register（邀请码 + 用户名 + 密码）
201 {"user":{"id":"u_…","tenantId":"t_59933790e97f02cc",…}}
set-cookie: yx_session=…; Path=/; Max-Age=604800; HttpOnly; SameSite=Lax

$ curl -b cookie /api/auth/me
200 {"user":{…}}

$ curl -b cookie -X POST /api/auth/logout
{"ok":true}

$ curl -b cookie /api/auth/me
401
```

登录页的 Cookie 因本地 `YX_COOKIE_SECURE=false` 不含 `Secure`；生产配置的 `Secure` 由集成测试（`NODE_ENV=production` + `https://`）断言，服务端同时输出 HSTS。

---

## 3. 设计说明

### 3.1 配置校验

`loadConfig()` 一次性收集所有问题再抛出，避免运维改一条重启一次。只报变量名，不回显值。生产硬约束：

- `YX_PUBLIC_BASE_URL` 必须 `https://`；
- `YX_COOKIE_SECURE` 不得为 false；
- `YX_SESSION_SECRET` ≥ 32 字符且不是占位符；
- `YX_COOKIE_SAMESITE` 只允许 Lax / Strict（不使用 None）。

### 3.2 会话模型

- 浏览器持有 32 字节随机 token；数据库 `sessions.token_hash = sha256(token)`。
- 每次请求联表检查 `users.status`，停用用户即使有未过期 Cookie 也无法继续使用。
- 登出把 `revoked_at` 置为 now；清理过期行是惰性/运维脚本，不依赖后台定时器。
- 绝对有效期默认 7 天（`YX_SESSION_TTL_HOURS`），暂未做滑动续期与「记住我」。

### 3.3 邀请码

- 格式 `YX-XXXX-XXXX-XXXX`，12 个 Crockford 字符（约 60 bit），便于口述。
- 数据库只存 SHA-256 与末 4 位 `code_hint`；完整码只在创建时打印一次。
- 默认一次；支持 `maxUses`、过期时间、撤销；注册事务中 `SELECT … FOR UPDATE` 后消费。
- 邀请码错误区分 `invite_invalid` / `invite_expired` / `invite_exhausted`：只有持码人能看到，不构成账号枚举。

### 3.4 审计

`audit_log` 记录注册、登录成功/失败/被限流、登出、邀请码创建等；`actor_user_id` 故意不设外键，用户删除后脱敏记录仍保留（TASK-3.6）。`metadata` 只放安全枚举（原因、范围、重试秒数），不放输入值。

### 3.5 为 3.3–3.6 留的接缝

- `instances/status.ts`：契约 §9 的 12 状态与迁移表，`canTransition()` 可直接被生命周期使用。
- `instances/repository.ts`：`createRequested` / `findLiveByUser` / `findByHost` / `updateStatus` / `markActive` / `countByStatus`；不存 launch token、Cookie、租户 JWT、虚拟密钥明文，只存 `gateway_key_id`。
- `users.role` 预留 `admin`，供 TASK-3.5 管理页。
- 数据库部分唯一索引保证「每用户最多一个活动实例」「未销毁 host 唯一」。

---

## 4. 安全自评

> 这是实现方自评，不等于「安全评审通过」。按计划仍需 Devin/Codex 交叉评审；TASK-4.4 会做完整威胁验证。

### 4.1 威胁与控制

| # | 威胁 | 控制 | 验证 |
|---|---|---|---|
| 1 | 数据库泄露后还原密码 | argon2id + 随机 salt；只存 PHC 字符串 | 集成测试断言 `$argon2id$` 且不含明文 |
| 2 | 数据库泄露后冒用会话 | 只存 token 的 SHA-256，不存原值 | 集成测试比对 `sha256(cookie) === sessions.token_hash` |
| 3 | 暴力破解 | 账号 5 次/15 分钟 + IP 30 次/15 分钟；锁定期正确密码也拒绝 | 集成测试第 6 次 429 + `Retry-After`，审计 `auth.login_blocked` |
| 4 | 用伪造用户名锁死他人 | 未知用户名只计 IP，不计账号 | 单测 `unknown usernames count only against the IP` |
| 5 | 账号枚举 | 未知用户也执行 dummy argon2；统一 `invalid_credentials`；停用账号需先通过密码校验才提示 | 集成测试「不泄露账号状态」 |
| 6 | 会话窃取（XSS） | Cookie `HttpOnly`；页面无 JS；CSP `default-src 'none'`；输出全部转义 | 页面测试断言无 `<script>` |
| 7 | CSRF | `SameSite=Lax/Strict` + POST `Origin` 同源校验（纵深防御） | 集成测试跨源 POST 返回 403 |
| 8 | 明文传输 | 生产强制 HTTPS 公开地址 + `Secure` Cookie + HSTS 1 年 | 配置单测 + 生产配置集成测试 |
| 9 | SQL 注入 | 全部参数化查询；用户名白名单正则；测试含 `admin'--` | 集成测试拒绝并 400 |
| 10 | 邀请码泄露/重放 | 只存摘要；一次性默认；事务锁消费；可撤销/过期 | 集成测试重放返回 `invite_exhausted` |
| 11 | 日志泄露凭据 | 启动日志只打非敏感字段；错误只打动作名/类名；审计元数据受限 | 代码评审 + 测试夹具非真实凭据 |
| 12 | 请求体/慢速攻击 | 16KB body 上限、30s 请求超时、10s header 超时、`Cache-Control: no-store` | 代码检查 |
| 13 | 邀请码暴力枚举 | 60 bit 熵 + 注册失败按 IP 限流（默认 20 次/15 分钟）+ 无效码预检不消耗 argon2 | 集成测试第 4 次注册尝试返回 429 |
| 14 | 点击劫持 / MIME 嗅探 | `X-Frame-Options: DENY`、`nosniff`、`frame-ancestors 'none'` | 页面响应头（可 curl 复核） |
| 15 | 依赖供应链 | 仅 `pg` + `@node-rs/argon2`；无 Web 框架；提交 `package-lock.json` | `npm audit`：0 vulnerabilities（安装时） |

### 4.2 残余风险（如实列出）

1. **限流是进程内内存**（登录与注册各一个计数器）：Spawner 重启会清零；多副本部署时各副本独立计数。生产必须由 Caddy 做 IP 限流，且 Spawner 保持单副本或改 Redis/DB 计数（M6/M7 前处理）。
2. **账号锁定可被用于短时 DoS**：攻击者对一个已知用户名连续输错 5 次可将该账号锁定 15 分钟（这是限流的固有代价）。缓解：IP 维度限制、管理员可清理；未做「按设备指纹」或验证码。
3. **无 MFA、无邮箱/手机验证、无找回密码**：内测邀请制下的已知缺口；用户忘记密码只能由管理员重置（重置流程未实现）。
4. **无邮箱/短信通道**：邀请码需管理员线下私发，容易出现在群聊；CLI 只打印一次，管理员需自行安全传递。
5. **会话无空闲超时、无主动轮换**：7 天绝对有效期；改密码/停用会通过 `users.status` 立即生效，但已泄露的旧会话在过期前仍有效（修改密码时未批量撤销；`revokeAllForUser` 已实现但尚无改密流程调用）。
6. **CSP 允许内联样式**：页面无内联脚本，但 `style-src 'unsafe-inline'` 仍放宽了 CSS 注入面；当前没有用户可控的样式输入。
7. **Origin 缺失时放行**：非浏览器客户端不带 Origin，因此同源校验只对浏览器生效；真正的会话保护依赖 SameSite + HttpOnly。
8. **审计只追加、不做 WORM/签名**：拥有数据库写权限的人可篡改；M7 需接入日志外送/只写存储。
9. **无静态加密**：数据库依赖磁盘/云盘加密；应用层未加密 PII（当前也不应存真实学生信息）。
10. **无告警**：连续 `auth.login_blocked` 只留审计，没有阈值告警；属 M7 监控。
11. **代理层安全头与限流未覆盖实例响应**：TASK-3.4 的代理需要单独处理（不在本波）。
12. **`@node-rs/argon2` 是预编译原生绑定**：macOS 已验证；Linux/gVisor 下需在 M1/M4 镜像验收时复测加载。
13. **明文 HTTP 开发模式**：本地 `YX_COOKIE_SECURE=false` 仅用于 127.0.0.1 调试；生产配置校验会拒绝该组合，但开发环境若暴露到局域网会明文传输，需自行避免。
14. **隐私文案是产品口径，不是法律合规审查**：已明确「不上传真实学生信息」与「内容可能发送给模型服务商」，正式对外前需项目方/法务确认。

---

## 5. 未完成项 / 下一波

| 项 | 归属 | 说明 |
|---|---|---|
| 实例创建、健康检查、闲置停机、预热池、上限 | TASK-3.3 | 仅留 repository/status 接缝 |
| HTTP + WebSocket 反向代理、代认证 | TASK-3.4 | 未开始 |
| 管理页（用户列表、邀请码管理、停用） | TASK-3.5 | 邀请码先用 CLI |
| 用户数据删除 | TASK-3.6 | 审计表已按「删除后保留」设计 |
| 密码重置 / 修改密码 | 未排期 | 内测期由管理员处理 |
| 持久化限流 / 多副本一致性 | M6/M7 | 见 §4.2 第 1 条 |
| 安全交叉评审 | 计划 | 本报告为自评，需 Devin/Codex 复核 |

---

## 6. 变更文件

```text
services/spawner/package.json                # 增加依赖与脚本
services/spawner/package-lock.json           # 锁定依赖
services/spawner/tsconfig.json               # 未改（沿用 M2）
services/spawner/docker-compose.yml          # 新增：开发用 PostgreSQL
services/spawner/.env.example                # 新增：变量模板（无真实值）
services/spawner/migrations/001_init.sql     # 新增
services/spawner/src/{config,db,errors,audit,migrate,migrate-cli,index}.ts
services/spawner/src/auth/*                  # 新增
services/spawner/src/http/*                  # 新增
services/spawner/src/instances/*             # 新增（骨架）
services/spawner/src/cli/invite.ts           # 新增
services/spawner/test/*                      # 新增 4 个测试文件
services/spawner/README.md                   # 新增
docs/deploy/m3-wave1-report.md               # 本报告
```

未改动：`services/spawner/src/gateway/**`（M2 所有）、`upstream/`、`deploy/` 其他目录、任何 3180/8896 服务。
