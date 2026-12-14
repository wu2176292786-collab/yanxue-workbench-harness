# P15I 团队协作 v1 集成与真实全链路验收 — 报告

- 日期：2026-12-03
- 主工作树：`/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc`（分支 `main`）
- 分支：后端 `task/p15-workspace` → `main`（fast-forward）；前端 `task/p15f-frontend` → `main`（merge commit）
- 结论：**合并完成、fixture 已关闭、真实登录与双账号全链路 16/16 通过**。PG 迁移未实测（见 §9）。

---

## 1. 合并结果

| 步骤 | 结果 |
|---|---|
| `main` 更新到最新 | `main` 原本就在最新本地提交 `5761c1e`；仓库无 remote，无上游可拉 |
| 合 `task/p15-workspace` | fast-forward `5761c1e..41c8a81`，22 文件 / +3142 −73 |
| 合 `task/p15f-frontend` | merge commit `aceed60`（`--no-ff`），47 文件 / +3303 −18 |
| 冲突 | **0 处冲突**，无手工解冲突 |
| 越界检查 | 后端分支未改 `plugins/`；前端分支未改 `study-mock/`。`git diff --stat 41c8a81 HEAD -- study-mock/` 为空（前端侧），`-- plugins/` 仅前端文件。与任务预期一致 |

> 本次集成的全部代码、测试、报告与截图都已提交到 `main`（提交见文末），没有再出现「报完工但没提交」的情况。

---

## 2. 关闭 fixture

- `plugins/study-material-design/src/client/collab/apiClient.ts`：`USE_FIXTURE` 默认值 **`true` → `false`**。
- 仍保留运行时覆盖：`window.__STUDY_COLLAB_FIXTURE__ = true`（演示/六态截图仍可用）；`?collab=` 场景参数仅在 fixture 模式生效。
- 实测：真实登录后页面 **不出现「演示数据」横幅**；Network 面板请求为 `/study/api/workspaces`，返回 200；数据来自 8896。

---

## 3. 端点逐项比对（前端调用 ↔ 后端挂载）

依据 `P15-API-CONTRACT.md` 与 `study-mock/server/src/workspaces/routes.ts`、`assets/routes.ts`：

| 前端 `collabApi` | 前端路径 | 后端挂载 | 结果 |
|---|---|---|---|
| `listWorkspaces` | `GET /api/workspaces` | ✅ | 一致 |
| `getWorkspace` | `GET /api/workspaces/:id` | ✅ | 一致 |
| `createWorkspace` | `POST /api/workspaces` | ✅ | 一致 |
| `listMembers` | `GET /api/workspaces/:id/members` | ✅ | 一致 |
| `inviteMember` | `POST /api/workspaces/:id/invites` | ✅ | 一致 |
| `updateMemberRole` | `PATCH /api/workspaces/:id/members/:userId` | ✅ | 一致 |
| `removeMember` | `DELETE /api/workspaces/:id/members/:userId` | ✅ | 一致 |
| `listMyInvites` | `GET /api/workspaces/invites` | ✅（注册在 `/:id` 之前） | 一致 |
| `acceptInvite` | `POST /api/workspaces/invites/:token/accept` | ✅ | 一致 |
| `listTeamAssets` | `GET /api/assets?workspaceId=` | ✅ | 一致 |
| `shareAsset` | `POST /api/assets/:id/share` | ✅ | 一致 |
| 新增 `authApi` | `POST /api/auth/send-code` / `login` / `logout` | ✅ | 一致 |

**唯一不一致（已修）**：团队共享素材的图片/链接原来直接用后端返回的 `/api/files/...`，浏览器会请求宿主 3180 的 `/api/files/...`（不是插件代理），得到 404。已改为 `fileUrl(a.url)` → `/study/files/api/files/...`，并补上 `Authorization`/cookie 转发所需的同站 cookie。
文件：`plugins/study-material-design/src/client/collab/TeamPage.tsx`（`SharedAssetsPanel`）。

---

## 4. 宿主代理与会话机制核对

前端 worker 的改动（`plugins/study-material-design/src/index.ts`、`src/study-api.ts`）：

- `PASSTHROUGH_PREFIX` 已包含 `workspaces|auth` —— 核对通过；
- 普通 API 与文件代理都会转发 `authorization` 与 `cookie` —— 核对通过；
- 实测登录态可穿透到 8896：`/study/api/workspaces` 返回 200，团队素材图片可加载。

**本次补的后端缺口**：`study-mock/server/src/app.ts` 原先只解析 `Authorization: Bearer`，不读 cookie；而 `<img>` 无法自带请求头。已在会话解析处增加同站 cookie `study_token` 作为第二通道（Bearer 优先），登录 UI 同时写 localStorage 与 cookie。新增单测断言：
- 成员用 `cookie: study_token=<token>` 读团队素材文件 → 200；
- 非成员同 cookie → 404。

代理链路已验证：浏览器 `<img src="/study/files/api/files/...">` → 3180 代理带 cookie → 8896 → 200 图片。

---

## 5. 集成时补齐的 UI（前端交付缺口）

P15F 报告明确写着「不含登录 UI」「邀请接受页未做」。本次按集成方职责补齐：

1. **手机号验证码登录卡片**（`collab/AuthPanel.tsx`）
   - 未登录 / 401 过期时在团队页直接出现，不再是死胡同；
   - 开发环境显示服务端返回的测试验证码，正式环境无 `devCode`；
   - 登录成功写 `study.auth.token` + `study.auth.user` + `study_token` cookie，然后刷新页面；
   - 顶部显示当前账号与「退出登录」。
2. **我的邀请 / 接受邀请**（`TeamPage.tsx`）
   - 登录后拉取 `GET /api/workspaces/invites`，展示空间名、角色、剩余有效期；
   - 点击「接受邀请」调用真实接口，**自动切到新空间**（修复了接受后仍停在个人空间的问题）。
3. **团队素材图片鉴权**：`fileUrl()` + cookie（见 §3、§4）。

---

## 6. 构建与运行状态

| 项 | 结果 |
|---|---|
| 插件 `npx tsc --noEmit` | exit 0 |
| 插件 `npm run build` | `lib/client.js` 1.41 MB，成功 |
| 后端 `npx tsc --noEmit` | exit 0 |
| 8896 | 已用 `start-mock.sh` 重启，`AUTH_DEV_MODE=true`、`AUTH_REQUIRED=false`、`auth=memory`、`imageGen=external:dsh-image-gen`；**未触发生图** |
| 3180 | 已用 `start-harness.sh` 重启，新 token 见 worker_done 汇报（日志 `/tmp/p15i-harness.log` 的 `dsh web:` 行；不写入仓库，避免凭据入库） |
| 数据目录 | `study-mock/data`（JSONL + 本地文件），验收账号与空间为本地测试数据 |

---

## 7. 验收结果

### 7.1 后端自动化

| 项目 | 结果 |
|---|---|
| `node --test --test-concurrency=1 'test/*.test.mjs'` | **91 tests / 84 pass / 7 skipped / 0 fail**（7 个为 PG-gated） |
| `study-mock/scripts/p15-two-user-smoke.mjs` | **15/15 PASS**（A/B/C 登录、建团队、邀请、接受、共享、文件读取、跨空间 404、editor 403、匿名 401） |

### 7.2 真实浏览器全链路（Playwright，3180 + 真实 8896）

16/16 PASS。账号与场景（每次运行使用新手机号，避免短信限流）：

- A `13900095328`（所有者）、B `13800095328`（编辑者→查看者）、C `13700095328`（非成员）
- 团队：`P15I验收团队5328`；素材：`p15i-asset-00095328.png`

| # | 断言 | 结果 |
|---|---|---|
| 1 | A 手机号 + 开发验证码真实登录 | PASS |
| 2 | 团队页显示真实个人空间，无「演示数据」横幅 | PASS |
| 3 | `/study/api/workspaces` 真实请求 200 | PASS |
| 4 | A 新建团队空间 | PASS |
| 5 | A 邀请 B，UI 返回 48 位一次性邀请码、7 天有效 | PASS |
| 6 | A 上传素材并共享到团队（UI 徽标变「团队」） | PASS |
| 7 | B 登录后看到待接受邀请（正确空间名/角色） | PASS |
| 8 | B 接受邀请并自动进入团队空间 | PASS |
| 9 | B 在成员列表看到 A、B（2 位成员）与共享素材；图片实际加载成功（`naturalWidth > 0`） | PASS |
| 10 | A 刷新后看到 B，成员数变为 2（真实成员变化） | PASS |
| 11 | A 通过 UI 把 B 改为查看者 | PASS |
| 12 | B 刷新后权限收窄；直接调邀请/共享写接口 → **403 `role_not_permitted`** | PASS |
| 13 | 非成员 C：UI 看不到团队；空间/成员/空间素材 → **404**（不泄露存在性） | PASS |
| 14 | A 在素材中心取消共享，素材回到个人库（`workspaceId=null`） | PASS |
| 15 | 六态抽查 empty / forbidden / expired（fixture 模式）渲染正确 | PASS |
| 16 | 回归：工作台 / 模板中心 / 研学项目 / 研学 Agent 对话页 / 企业空间均正常 | PASS |

浏览器控制台仅有预期错误：未登录首次加载 401、viewer 写操作 403、非成员 404；**无 React/脚本异常**。

### 7.3 六态与截图复查

- 六态抽查：`empty`、`forbidden`、`expired` 均按设计显示；其余 loading/ready/offline/stale 由前端 15/15 交互断言与既有 24 张截图覆盖。
- 前端交付的 24 张截图逐张关键页复查（团队页 4 档宽度、邀请/改角色/移除、六态、企业页、素材共享弹窗）：版式正常、无横向溢出、角色四色可辨。
- 本次真实模式新增截图（`docs/p15i-screenshots/`，13 张）：登录后所有者视图、邀请创建、成员加入、查看者收窄、非成员个人空间、共享/取消共享、empty/expired 六态、三个回归页。

### 7.4 原功能回归

工作台首页、模板中心、研学项目、研学 Agent 对话页、企业空间均正常渲染；后端 91 项测试中既有的 auth / projects / assets / templates / workspace overview 全过。

---

## 8. 数据与可复现性

- 验收脚本：`/tmp/p15i/e2e.mjs`（Playwright，运行时从 `/tmp/p15i-harness.log` 读取当日 3180 token，不落库）。
- 后端 smoke：`study-mock/scripts/p15-two-user-smoke.mjs`。
- 本地测试账号（仅内存 auth；8896 重启后需重新登录）：
  - A `13900095328`、B `13800095328`、C `13700095328`
  - 团队 `P15I验收团队5328`，共享素材 `p15i-asset-00095328.png`
- 验收过程在 `study-mock/data/*.jsonl` 写入了若干测试空间/素材；未删除任何既有业务行。

---

## 9. 已知限制（如实说明）

1. **PostgreSQL 未实测**：本机没有 Postgres/psql，7 个 PG-gated 测试被跳过。迁移 `010_workspaces.sql` 与 PG 驱动通过类型检查、与 JSONL 共用同一批接口测试，但「在真实 PG 上执行迁移」仍缺本地证据，需在有库环境补跑（`YX_TEST_DATABASE_URL=... npm test`）。
2. **8896 当前是内存 auth**：没有 `DATABASE_URL` 时用户/会话只存在内存，重启后需要重新登录；workspace/member 行在 JSONL 中保留，但重启前的用户 id 无法再解析姓名。本轮验收期间未再重启 8896。
3. **图片鉴权依赖 JS 写入的同站 cookie**：`study_token` 不是 HttpOnly（由前端 JS 写）。本地/内网可用；正式部署建议改成 HttpOnly 会话 cookie 或短时签名 URL。
4. **邀请落地页**：本轮在团队页内提供「待接受邀请」列表；没有独立的邀请链接落地页（token URL 直达）。
5. **企业内测申请仍只在本机生成文本**：没有后端收集，`mailto:` 收件人待产品确认；页面明确标注「未正式上线」。
6. **无空间设置页**：改名/换 logo/品牌色设置未做；无撤销邀请接口，UI 已如实说明。
7. **`AUTH_DEV_MODE=true` 仅用于测试**：验证码会直接返回给前端；正式环境必须关闭。

---

## 10. Worktree 同步信息

| 路径 | 分支 | HEAD | 状态 |
|---|---|---|---|
| `/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc` | `main` | 本报告提交 | 主工作树，已合并双分支并完成集成 |
| `/Users/wuliang/orca/workspaces/yanxue-workbench/p15-frontend-hp` | `task/p15f-frontend` | `4d0ce01` | 已完整合入 `main`（merge `aceed60`），可保留或删除 |
| `/Users/wuliang/orca/workspaces/yanxue-workbench/p15-frontend-collab` | `p15-frontend-collab` | `5761c1e` | 旧前端副本，未使用；与本次合并无关，可保留或删除 |
| `task/p15-workspace` | — | `41c8a81` | 已 fast-forward 合入 `main` |

worktree 可保留；后续若继续在 `task/p15f-frontend` 上开发，应先 `git merge main` 同步本次集成提交。

---

## 11. 本次提交清单

- 合并：`aceed60`（前端 merge commit）
- 集成代码：
  - `plugins/study-material-design/src/client/collab/AuthPanel.tsx`（新增）
  - `plugins/study-material-design/src/client/collab/apiClient.ts`（fixture 默认关闭 + 认证/ cookie）
  - `plugins/study-material-design/src/client/collab/TeamPage.tsx`（登录入口、我的邀请、图片 URL、接受后切空间）
  - `plugins/study-material-design/src/client/pages/styles/collab.css`、`src/client/page-css.ts`（登录/邀请样式）
  - `study-mock/server/src/app.ts`（`study_token` cookie 会话通道）
  - `study-mock/server/test/workspaces.test.mjs`（cookie 文件鉴权断言）
- 文档：本报告、`docs/p15i-screenshots/`（13 张真实模式截图）、`docs/deploy/taskspecs/`（任务卡）
