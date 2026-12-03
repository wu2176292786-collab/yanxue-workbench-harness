# M3 第四波报告：管理台与用户数据删除（TASK-3.5 / TASK-3.6）

> 日期：2026-12-03｜分支：`task/m3-spawner`｜工作目录：`services/spawner/`
> 范围：最简管理台、停用/恢复、邀请码生成、实例状态、当日用量（mock）、用户数据删除与脱敏审计。
> 约束遵守：未调用真实付费 API；用量与密钥吊销走 mock；真实 Docker 仅创建/删除本地容器与数据卷。
> 验证：`tsc --noEmit` 通过；含数据库全量测试 84 个（默认 82 通过、2 个真实 Docker 用例跳过）；
> 真实 Docker 删除用例 opt-in 通过（12.7s）。

---

## 1. 交付清单

| 交付物 | 位置 | 说明 |
|---|---|---|
| 管理业务层 | `src/admin/service.ts` | 用户/实例/用量列表、邀请码、停用/恢复、删除编排；权限双重校验 |
| 用量读取 | `src/admin/usage.ts` | `MockUsageReader`（示例值，明确标注）+ `GatewayUsageReader`（M2 `/key/info`） |
| 管理台页面 | `src/http/admin-pages.ts` | 纯服务端渲染、无脚本；Liquid Glass tokens 对齐 `plugins/study-material-design` |
| 删除确认页 | 同上 | 自服务 `/account/delete` 与管理员删除共用组件，列出不可恢复范围 |
| 路由 | `src/http/app.ts` | `/admin`、`/admin/invites`、`/admin/users/:id/{disable,enable,delete}`、`/account/delete` |
| 数据处置 | `src/instances/manager.ts` `deleteUserData` | 销毁实例 → 删卷 → 吊销密钥 → 运行时复核；任一步失败不删用户 |
| 卷存在性 | `src/instances/runtime.ts` + Docker/替身 | `volumeExists` 查真实运行时，不信任内存缓存 |
| 装配 | `src/index.ts` | 按 `YX_GATEWAY_MODE` 选择真实/mock 用量读取与密钥签发 |
| 测试 | `test/admin.test.mjs` | 权限 403、邀请码、停用、自服务/管理员删除、审计脱敏 + 真实 Docker opt-in |
| 文档 | `README.md`、`.env.example` 无需新增变量 | 管理员指定 SQL、路由与 mock 用量说明 |

---

## 2. 验收对照

| 验收要求 | 实现 | 证据 |
|---|---|---|
| 仅管理员可访问（服务端强制） | 每个路由先解析会话，再检查 `users.role`；非管理员 403，未登录 303 `/login` | 集成测试：普通用户 GET `/admin` → 403；POST `/admin/invites` → 403 且邀请码数量不变 |
| 用户列表 | `listUsers`：用户名/昵称/角色/状态/实例状态/注册与最近登录 | 管理台页面测试断言两个用户名与 `ready` |
| 邀请码生成 | 表单（备注/次数/有效期）；明文只在响应中出现一次 | 测试校验页面 `YX-` 码、数据库 `max_uses`、审计无备注/无明文 |
| 实例状态 | LATERAL 取每用户最近未销毁实例 | 测试断言 `ready`；统计卡“运行中的实例” |
| 当日用量（读网关，mock 即可） | mock 按 userId 派生 0–29.99 元，页面标“示例”；真实模式 `GatewayUsageReader` | 页面测试断言 `示例` 与金额格式；真实网关未联调（见 §5） |
| 一键停用用户 | `setDisabled`：改状态 + 撤销全部会话 + 停止实例 | 测试断言状态 disabled、活跃会话 0、旧 Cookie 访问被重定向；恢复测试通过 |
| 全部操作写审计 | 邀请码 `invite.created`、停用/恢复 `user.disabled/enabled`、删除 `user.deleted`，均与业务同事务 | 测试逐项查询 `audit_log` 并核对 actor/target |
| 用户申请删除 | `/account/delete` 确认页 + POST，自服务删除 | 测试走完整页面与 POST |
| 删除数据卷 | `deleteUserData` 对每个相关卷调用 `volumeExists`/`removeVolume` 并复核 | 替身测试 + 真实 Docker 测试：删除后 `volumeExists=false` |
| 吊销密钥（M2 客户端 mock） | `MockVirtualKeyIssuer.revoke`；真实模式走 `GatewayVirtualKeyIssuer` 按 alias 删除 | 测试用共享 mock issuer 断言 `isRevoked(keyId)=true` |
| 保留脱敏审计 | 删除审计只有 `requestedBy` 与三个布尔计数；不写用户名/昵称/租户/IP | 测试扫描审计行文本，确认不含用户名、昵称、租户编号，`actor_ip=null` |
| 删除后审计可查 | `audit_log.actor_user_id` 无外键，用户删除后记录仍在 | 同上查询 `user.deleted` 成功 |

---

## 3. 界面（Liquid Glass）

- 复用 `plugins/study-material-design/src/client/shell.css.ts` 的核心 tokens：
  `--st-glass-fill`、`--st-glass-edge`、`--st-glass-hi/lo`、`--st-shadow*`、
  柔和玻璃蓝 `#a8c5ee/#8fb4e8/#6a9be0`、24px 圆角、PingFang 字体栈。
- 页面：顶部品牌 + 管理员身份；统计卡（账号数/运行实例/今日消费）；左侧邀请码
  表单与一次性明文；右侧用户表（状态 pill、用量“示例”标签、停用/恢复/删除）。
- 无 JavaScript、无外部资源；沿用 `HTML_CSP`（`style-src 'unsafe-inline'`）。
- 用 headless Chrome 以 1440×1100 渲染示例数据截图核对（仅本地视觉检查，
  未提交二进制）。发现并修正：停用 pill 换行、时间列折行、按钮与链接嵌套。
- 移动端 720px 以下表格转为卡片，操作按钮左对齐。

---

## 4. 删除流程（失败即停）

```
用户/管理员确认
  → manager.deleteUserData(userId)
      1. 找到全部实例行（含历史 destroyed），记录 keyId
      2. 有活动实例 → destroyInstance（停容器、删卷、吊销）
      3. 复核 findLatestByUser 仍存在 → 抛 service_unavailable
      4. 对每个 volume_name：volumeExists → removeVolume → 再复核
      5. keys.revoke(userId, keyId)；真实网关按 alias，mock 支持 keyId 或全量
      6. 任一步失败 → 抛错，用户行不删，可重试
  → 事务内 DELETE users + 写 user.deleted 脱敏审计
  → 自服务响应清 Cookie；管理员 303 /admin?ok=deleted
```

删除用户会级联清理 `sessions` 与 `instances` 行；`invites.used_by_user_id` 置空。
`instance.destroyed` 审计由生命周期层照常写入，target 为实例，不含个人信息。

---

## 5. 真实 / mock 边界

| 部分 | 验证方式 | 真实性 |
|---|---|---|
| 管理台权限、邀请码、停用、审计 | 真实 PostgreSQL + 真实 HTTP 服务 | **真实** |
| 删除卷/容器 | 真实 Docker `yx-harness:m1`（opt-in 用例 12.7s） | **真实** |
| 虚拟密钥吊销 | `MockVirtualKeyIssuer`，断言 `isRevoked` | **mock**（真实网关按 alias 的路径只做代码接线） |
| 当日用量 | `MockUsageReader`，页面标注“示例” | **mock**；真实 `/key/info` 读取未联调 |
| 浏览器完整点击流程 | 未做；HTTP 表单与 Cookie 已在测试中真实请求 | 页面渲染用 headless Chrome 静态核对 |

---

## 6. 已知限制

1. 删除只有“确认页 + 同源校验”，没有要求再次输入密码；会话被劫持时可被删除。
2. 管理员账号不能在页面删除/停用（防止误锁死），但也没有“最后一个管理员”数据库约束，直接改库仍可能失去管理入口。
3. 管理台一次最多列 200 个账号，无分页；真实网关模式下用量是每用户一次 `/key/info`，账号多时需缓存或批量接口。
4. 审计只能通过 SQL 查询，管理台没有审计查看页；审计表可被数据库管理员修改，未做 WORM。
5. 没有软删除/冷静期与删除前备份；删除立即执行。
6. 自服务删除入口在账号页，未在隐私说明中展开操作步骤（只说联系管理员）。
7. 用量“当日”依赖网关每日 00:00 重置脚本；本波未验证该脚本在真实环境运行。

---

## 7. 验证命令与结果

```text
$ cd services/spawner && npx tsc -p tsconfig.json --noEmit
（通过）

$ YX_TEST_DATABASE_URL='postgres://…/yx_spawner' npm test
tests 84｜pass 82｜fail 0｜skipped 2（两处真实 Docker opt-in）
admin.test.mjs：7 通过 + 1 skip；proxy.test.mjs 6/6；instances-manager：12 通过 + 1 skip

$ YX_SPAWNER_DOCKER_TESTS=1 YX_TEST_DATABASE_URL='postgres://…/yx_spawner' \
  node --test --test-name-pattern 'real Docker' test/admin.test.mjs
✔ real Docker: deletion removes the real container and volume (12694ms)

$ docker ps -a --filter label=yx.spawner.managed=true   # 无残留
$ docker volume ls | grep '^yx-tenant-'                  # 无残留
```
