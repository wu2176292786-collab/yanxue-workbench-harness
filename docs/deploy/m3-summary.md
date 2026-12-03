# M3 里程碑总结：Spawner 多租户隔离层（TASK-3.1 – 3.6）

> 日期：2026-12-03｜分支：`task/m3-spawner`｜工作目录：`services/spawner/`
> 结论：**六个任务全部完成，验收标准逐项有测试或实测证据；无失败的验收项。**
> 但“完成”指单机、mock 网关、开发配置下的完成；真实网关联调、HTTPS/泛解析、
> 浏览器 E2E 与生产部署不属于 M3，已列入遗留风险与 M4 输入。
> 红线遵守：全程未调用真实付费模型或生图 API；所有改动已提交；本总结如实区分
> 真实与 mock。

---

## 1. 六个任务最终验收状态

| 任务 | 交付 | 验收标准 | 状态 | 关键证据 |
|---|---|---|---|---|
| **3.1** Spawner 骨架 | 配置校验、5 张业务表 + 迁移（advisory lock/checksum）、审计、健康检查、CLI | 能启动、能迁移、配置错误明确退出 | ✅ | `8bdfc0c`；迁移 6 表实测；缺配置/空库/生产 HTTP/弱密钥四类启动失败路径；`tsc` 通过 |
| **3.2** 邀请码认证 | 邀请码注册、登录/登出、argon2id、服务端会话、限流、CSP/无 JS 页面、隐私口径 | 邀请码一次性、会话可撤销、限流生效、无账号枚举 | ✅ | `8bdfc0c`、`324a035`；54 测试全过；第 6 次登录 429；跨源 POST 403；Cookie `HttpOnly/SameSite/Secure(生产)` |
| **3.3** 实例生命周期 | Docker 运行时、卷挂载、健康检查（secret 文件换 token）、闲置停机、预热、全局上限排队、注册表对账 | 按需创建、复用、闲置回收、超限排队、失败不假装成功 | ✅ | `08149b8`；69 测试（68 过 + 1 真实 Docker opt-in）；真实 `yx-harness:m1` 冷启动 **1776–1913ms** 到 ready；修正了 M1 镜像缺 `--trusted-host` 的真实缺陷 |
| **3.4** 反向代理 | HTTP/WS/SSE 透明代理、服务端代认证、双实例隔离、断线自动恢复、长连接防回收 | 两用户互不可见；WS 稳定 30 分钟 | ✅ | `afc3c73`；代理测试 6/6；D13 真实计时 **1861.6s**：替身 WS 全程在线、SSE 1859 事件 p99 **1006ms** 无缓冲突发、真实 M1 容器 WS 1860s 并回应 dsh 927 次心跳；证据 JSON 已提交 |
| **3.5** 最简管理页 | 用户列表、邀请码、实例状态、当日用量（mock/真实读取器）、停用/恢复、Liquid Glass 页面 | 仅管理员（服务端 403 实测）；操作写审计 | ✅ | 本波提交；8 个集成测试（7 默认 + 1 真实 Docker）；普通用户 GET/POST → 403 且邀请码数不变；停用后旧会话立即失效；审计含 actor/target；页面 headless Chrome 视觉核对 |
| **3.6** 用户数据删除 | 自服务 + 管理员删除；销毁实例 → 删卷 → 吊销密钥 → 运行时复核；脱敏审计 | 删除后卷不存在、密钥不可用、审计可查且不含 PII | ✅ | 本波提交；替身测试 + **真实 Docker opt-in 12.7s 通过**（真实容器与卷均移除）；mock 密钥 `isRevoked=true`；审计扫描不含用户名/昵称/租户/IP |

**总计**：含数据库全量测试 **84 个，82 通过、0 失败、2 个真实 Docker 用例默认跳过**
（两处均在 opt-in 时实测通过）；`tsc --noEmit` 无输出。

---

## 2. 各波报告与提交索引

| 波次 | 报告 | 提交 |
|---|---|---|
| 第一波（3.1 / 3.2） | `docs/deploy/m3-wave1-report.md` | `8bdfc0c`、`324a035` |
| 第二波（3.3） | `docs/deploy/m3-wave2-report.md` | `08149b8`、`4afc6e6` |
| 第三波（3.4） | `docs/deploy/m3-wave3-report.md` + `evidence/d13-2026-12-03T19-46-21-477Z.json` | `afc3c73` |
| 第四波（3.5 / 3.6） | `docs/deploy/m3-wave4-report.md` | 本波提交 |
| 里程碑 | 本文件 | 随本波提交 |

---

## 3. 遗留风险清单

按“会不会挡住下一阶段”排序，不按发现顺序排列。每条都标注现状与建议归属。

### 3.1 会挡住真实上线（M4/M7 前必须处理）

| # | 风险 | 现状 | 建议 |
|---|---|---|---|
| R1 | **真实网关未联调**：虚拟密钥签发/轮换/吊销、用量读取都只用 mock 或只做代码接线 | 红线禁止触发真实付费，M3 无法验证 | 在有预算与审批的环境做一次“签发→调用最小请求→查用量→吊销”的闭环；M4.4 前完成 |
| R2 | **容器加固未做**：当前只读根、非 root、tmpfs、内存/pids 限制已具备，但未启用 `runsc`、未去 capabilities、无出站白名单 | M3 刻意留给 M4 | TASK-4.1 / 4.2，按 DEPLOY-PLAN 验收 |
| R3 | **HTTPS / Caddy / 泛解析未做**：本地 `*.localhost`、无 TLS、authority 带端口 | 生产差异已在 3.4 报告中列明 | TASK-7.2；上线前用真实浏览器在 HTTPS 下走一遍登录→子域→WS |
| R4 | **浏览器 E2E 未做**：代理与表单都用 HTTP 客户端 + 手工 Cookie 验证 | 页面逻辑真实，但跨子域 Cookie 的浏览器行为未验证 | 用 Playwright（或 CUA 浏览器）在本地 hosts/父域 Cookie 下补一条端到端 |
| R5 | **多副本不成立**：实例上限 `reserved`、等待队列、登录限流都是进程内状态 | 单副本部署可用；扩容会失真 | 上多副本前改 DB 租约/Redis；M7 前处理 |
| R6 | **日志脱敏未做**：当前代码不主动打印密钥/Cookie，但没有统一脱敏层与回归测试 | M4.3 任务 | 按 TASK-4.3 加中间件并构造敏感字段测试 |

### 3.2 不挡上线但应尽快补

| # | 风险 | 说明 |
|---|---|---|
| R7 | 管理台无 CSRF token、无 MFA、删除不要求二次密码 | 依赖 SameSite + Origin 校验；会话被劫持时可执行删除。建议 M4.4 评估 |
| R8 | 无审计查看页、审计可被 DB 管理员篡改 | 删除后审计可查（SQL），但没有 WORM/外送。建议 M7 接日志外送 |
| R9 | 管理台无分页（最多 200 账号）；真实用量读取是 N+1 次 `/key/info` | 账号上百后需批量或缓存接口 |
| R10 | 删除无冷静期/备份；管理员账号不能在页面删除 | 符合“删除后不可恢复”的产品口径，但误删无退路。建议 TASK-7.4 备份覆盖 |
| R11 | 租户 JWT 24h 不续签；实例长跑后凭据过期 | 3.3 报告已列；需后端接受短期凭据或重启策略 |
| R12 | 限流为进程内内存，重启清零；无告警 | M7.5 监控/告警 |
| R13 | M1 镜像的 `--trusted-host` 修复只在本机构建 | 需同步到镜像源与构建流水线，否则重建丢修复 |
| R14 | 真实 Harness 的 SSE 端点未找到，SSE 用契约替身验证 | 代理逻辑相同；接入真实 SSE 时应复测不缓冲 |
| R15 | 删除审计刻意不含 IP（隐私优先） | 若合规要求“谁在什么 IP 发起”，需要重新权衡；当前 `requestedBy` + actor_user_id 可追溯登录者 |

### 3.3 已接受的开发态差异

- 本地 `YX_COOKIE_SECURE=false`、`YX_GATEWAY_MODE=mock`、PostgreSQL 在 `127.0.0.1:55432`；
- 测试数据库会被 `TRUNCATE`，不能指向真实业务库；
- 真实 Docker 测试默认跳过，需 `YX_SPAWNER_DOCKER_TESTS=1` 显式开启。

---

## 4. 给 M4 的输入

### 4.1 直接可用的基础

- 容器创建参数集中在 `src/instances/docker-runtime.ts`（`createArgs`）：M4.1 在此加
  `--runtime=runsc`、`--cap-drop=ALL`、`--security-opt=no-new-privileges`，并保持
  现有 `--read-only`、tmpfs、`--memory`、`--pids-limit` 不回归。
- 网络模式与端点解析在 `EndpointResolver` 与 `YX_INSTANCE_ENDPOINT_MODE`：M4.2 的
  出站白名单应替换/包裹 `tenant-net`，不要改动 Manager 对 endpoint 的消费方式。
- 健康检查、secret 文件读取、Cookie 交换逻辑在 `health.ts`：加固后必须复测
  401→303→200 链路与 `--trusted-host`。
- 审计写入统一走 `writeAudit`（`src/audit.ts`）：M4.3 的脱敏应加在日志层，不要
  改审计字段语义（3.6 依赖其“无 PII”契约）。
- 管理台有 `users.role='admin'` 与 403 强制：M4.4 的越权测试可直接复用
  `test/admin.test.mjs` 的会话夹具。

### 4.2 需要 M4 先回答的问题

1. `runsc` 下 `bubblewrap`、`node-pty`、只读 rootfs 是否仍工作（SPIKE-03 结论需复测）。
2. 出站白名单后，Harness 的 web 搜索工具（直连目标站点/模型 API）如何处置：
   经网关转发、加白名单，还是从 preset 移除。
3. 日志脱敏要不要覆盖审计 `metadata`（当前设计只放枚举，但未来可能扩展）。
4. 管理台是否需要 CSRF token 与删除二次确认——这会影响 3.5/3.6 的页面与测试。
5. 真实网关联调环境由谁提供、预算上限多少（R1 是 M4.4 的前置）。

### 4.3 建议的 M4 顺序

1. **4.1 容器加固**（改 `createArgs` + 真实 M1 冒烟 + 内存 OOM 隔离测试）；
2. **4.2 出站白名单**（网络规则 + 容器内 curl 负向测试）；
3. **4.3 日志脱敏**（可并行，不依赖 4.1/4.2）；
4. **4.4 安全评审**（逐项跑 2.3 威胁表，含提示词注入读环境变量、越权访问他人实例；
   本文 §3 的 R1–R15 可直接作为输入清单）。

---

## 5. 复现全部验收

```sh
cd services/spawner
npx tsc -p tsconfig.json --noEmit

# 含数据库全量（需本地 compose PostgreSQL）
YX_TEST_DATABASE_URL='postgres://yx:<password>@127.0.0.1:55432/yx_spawner' npm test
# 期望：tests 84 | pass 82 | fail 0 | skipped 2

# 真实 Docker 用例（会创建/删除本地容器与卷）
YX_SPAWNER_DOCKER_TESTS=1 YX_TEST_DATABASE_URL='…' npm test
# 期望：全过，无残留 yx-tenant-* 卷与 yx.spawner.managed 容器

# D13 31 分钟长跑（真实计时）
D13_DURATION_SECONDS=1860 node scripts/d13-longrun.mjs
```
