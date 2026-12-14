# R2 调研：GitHub 高星 AI 项目对研学工作台的可借鉴/可用性扫描

> **调研时间**：2026-12-03 04:24 UTC
> **数据来源**：GitHub REST API 实测（`stargazers_count` / `language` / `license` / `pushed_at`），未使用记忆中的星数；`license` 为 `NOASSERTION` 的项目，另行读取仓库 `LICENSE` 原文确认条款。架构判断基于 README、仓库文件树，以及权限/租户/密钥相关源码文件。
> **筛选标尺**：研学/团建行业 AI 工作台（DSH 单用户 harness + study-mock 后端 + dsh-image-gen + study-manual DOCX/PDF 薄层 + 模板配方 + 素材库 + 计划中的团队协作/企业空间多租户）。
> **结论口径**：星数是抓取时点快照，会持续变化；本文所有星数均可在附录表中回溯到具体仓库。

---

## 0. 结论先行（TL;DR）

1. **多用户平台里，最推荐、且“许可证干净 + 架构可直接抄”的是 LibreChat（MIT，47,771★）**。它的 `tenant.ts`（AsyncLocalStorage 租户上下文 + 严格模式 fail-closed + 预认证守卫）和通用资源权限接口，是把 DSH 从单用户 harness 改成网页多用户的最短路径。
2. **LobeChat 的 workspace/workspace_member 数据模型最值得读，但许可证不允许“改完再分发”**。读 3 个 schema 文件、重写数据模型即可；不要复制代码、不要 fork 后对外分发。
3. **Dify / FastGPT / Open WebUI 名气更大，但都不适合直接拿来做我们的多租户底座**：Dify、FastGPT 的附加条款明确限制“多租户运营”，Open WebUI 禁止“30 天内终端用户超过 50 人”的部署去除品牌。它们只适合“读架构、重写实现”。
4. **文档管线是当下投入产出比最高的可落地项**：`python-docx + docxtpl` 做 DOCX 模板，`Typst` 做 PDF，`docling` 做素材解析；三者许可证都干净（docxtpl 为 LGPL，按动态依赖使用即可）。
5. **图像自托管现在不建议做**。ComfyUI 是 GPL-3.0 且需要 GPU 常驻/模型运维；云 API 在低频行业物料场景更划算。若未来要做，ComfyUI 只能作为“独立服务”接，不能把代码嵌进主产品；许可证更干净的同位替代是 InvokeAI（Apache-2.0）。
6. **Agent 沙箱/computer-use 与当前产品阶段不匹配**。OpenSandbox（Apache-2.0）是未来做“代码执行/浏览器操作型 Agent”时的自托管首选；现在引入只会增加 K8s/Firecracker 运维负担。

---

## 1. 多用户 AI 对话/应用平台（最重要）

### 1.1 横向对比

| 项目 | Stars | 语言 | 许可证 | 最近提交 | 活跃度 | 关系定性 | 许可风险 |
|---|---:|---|---|---|---|---|---|
| **LibreChat** | 47,771 | TypeScript | MIT | 2026-12-03 | 活跃 | **能抄架构（读代码，可安全复用）** | 🟢 |
| **LobeChat** | 86,380 | TypeScript | LobeHub Community License | 2026-12-03 | 活跃 | **能抄架构（仅数据模型重写）** | 🔴 衍生分发需商业许可 |
| **Dify** | 162,324 | Python | Modified Apache-2.0 | 2026-12-03 | 活跃 | **只能参考理念** | 🔴 多租户运营需商业许可 |
| **FastGPT** | 30,138 | TypeScript | Modified Apache-2.0 | 2026-12-03 | 活跃 | **只能参考理念** | 🔴 多租户 SaaS 需商业许可 |
| **Open WebUI** | 160,099 | Svelte | Custom BSD-3 + 品牌条款 | 2026-12-03 | 活跃 | **只能参考理念** | 🔴 30 天内 >50 终端用户不得去品牌 |
| **Langflow** | 157,075 | Python | MIT | 2026-12-03 | 活跃 | **能抄架构 / 参考** | 🟢 |
| **n8n** | 212,915 | TypeScript | Sustainable Use License | 2026-12-03 | 活跃 | **只能参考理念** | 🔴 商限（非 OSI） |

> 许可证图例：🟢 宽松（MIT/Apache-2.0/BSD），可直接依赖、修改、分发；🟡 有 copyleft 或边界条件，但存在安全用法；🔴 网络 copyleft / 商业限制 / 归档，不建议直接用于商业多租户产品。

### 1.2 LibreChat — 最推荐的多租户改造蓝本

- **实测数据**：47,771★｜TypeScript｜MIT｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能抄架构（读代码）**。MIT 许可证允许复制代码片段；在本文扫描范围内，它是唯一同时具备“完整多租户实现”和“可安全复用代码”的多用户平台。
- **它怎么解决多租户**：
  - `packages/api/src/middleware/tenant.ts`：用 Node `AsyncLocalStorage`（`tenantStorage`）把 `tenantId` / `userId` / `requestId` 贯穿整个请求链路；`TENANT_ISOLATION_STRICT=true` 时，认证后没有租户上下文直接 403（fail-closed），并有 `createPreAuthTenantGuard` 在认证前拦截。
  - `config/migrate-tenant-indexes.js`：为各集合补租户维度索引，说明它是“在既有单租户数据上渐进加 tenant 维度”，而不是推倒重来——和我们的迁移场景高度一致。
  - `api/server/controllers/PermissionsController.js`：通用资源权限接口，`principal` 支持 user / group / role 三类；权限更新带审计（`runAuditedPermissionUpdate`）和 lease 并发控制。
  - `api/server/services/ApiKeys/grants.js`：API Key 授权模型（scope/grant），不是简单的“一把全权限 key”。
  - README 明示：OAuth2 / LDAP / Email 登录、用户/组/角色管理 UI、按角色/组实时改权限、Agent Marketplace、MCP 插件。
- **集成成本与风险**：低。无需引入其运行时，只抄“租户上下文 + 数据层自动过滤 + 预认证守卫 + 资源权限接口”四件事；Node/TS 栈与我们网页版一致。风险仅在“抄代码后要保留 MIT 版权声明”。
- **一句话价值**：**把单用户 harness 改造成多租户 Web 产品的最完整、许可证最安全的参考实现。**

### 1.3 LobeChat — 企业空间/工作区数据模型的最佳参考

- **实测数据**：86,380★（仓库已由 `lobehub/lobe-chat` 更名为 `lobehub/lobehub`）｜TypeScript｜LobeHub Community License｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能抄架构（读代码）**，但仅限“理解后重写数据模型”；许可证不允许复制代码后分发衍生作品。
- **它怎么解决多租户/工作区**：
  - `packages/database/src/schemas/workspace.ts`：`workspaces` 表含 `slug`、`primaryOwnerId`（唯一 Owner，绑定订阅付款方式）、`settings`、`frozen/frozenReason/frozenAt`（风控冻结）；`workspace_members` 以 `(workspaceId, userId)` 复合主键，含 `role`、`title`、`responsibilities`、`config`、`deletedAt` 软删除。
  - 关键约束：`workspace_members_unique_active_owner_idx` 用部分唯一索引保证“一个 workspace 只能有一个活跃 Owner”，所有权转移在同一事务里完成——这是很多自研多租户容易写错的地方。
  - 另有 `workspaceTeam.ts`、`workspaceAuditLog.ts`、`workspaceUserSettings.ts`，以及 `workspaceAgentGuard.ts`、`workspaceScope` 系列测试，说明“工作区”是贯穿 Agent、文档、配额、会话的一等隔离维度。
  - `apps/auth` 是独立认证应用，认证与业务服务解耦。
- **集成成本与风险**：低（只读 3–4 个 schema/guard 文件即可提炼模型）；**许可证是红色**：LobeHub Community License 允许“不修改源码的商业使用”，但“开发并分发基于 LobeChat 的衍生作品”必须取得商业许可。结论：**读设计、重写 SQL/ORM，不复制代码、不 fork 分发。**
- **一句话价值**：**“企业空间 + 成员角色 + Owner 唯一性 + 软删除 + 审计”这套数据模型，可以直接照着画我们的多租户表。**

### 1.4 Dify — RBAC 资源定位器模式最干净，但不能拿来做多租户底座

- **实测数据**：162,324★｜Python｜Modified Apache-2.0｜最近提交 2026-12-03（活跃）。
- **关系定性**：**只能参考理念**。许可证明确：未经书面授权，不得用 Dify 源码运营多租户环境（一个 tenant 对应一个 workspace），且不得去除 LOGO/版权信息。
- **它怎么解决 RBAC/租户**：
  - `api/controllers/common/rbac/checks.py`：`RBACCheck(scene, locator)` 把“权限场景”和“资源定位器”绑定；`enforce_rbac_checks` 先定位资源，再判断 owner 直通，最后调 `RBACService.CheckAccess.check(tenant_id, account_id, scene, resource_type, resource_id)`。
  - `api/controllers/common/rbac/locators.py`：`ResourceLocator` 协议 + `Workspace` / `App` / `Dataset` 等定位器，把“URL 参数 → 资源身份 → 所属租户”的解析收敛到一处。
  - `api/controllers/console/workspace/rbac/{roles,policies,resources,members}.py`：完整的角色/策略/资源/成员四件套。
  - `api/core/helper/provider_encryption.py`：模型供应商凭据加密；`api/models/model.py` 中 `App.tenant_id`、`Conversation.from_account_id/from_end_user_id` 体现“应用归属租户、会话归属账号/终端用户”的双层归属。
  - 注意：OSS 代码中 RBAC 受 `RBAC_ENABLED` 与 `services.enterprise.rbac_service` 控制，基础角色之外的能力是企业版边界。
- **集成成本与风险**：高（Python/Flask + 庞大平台，不适合嵌入）；许可证红色。**只建议读 `rbac/` 两个文件，把“资源定位器 + 场景权限”模式重写成我们的轻量实现。**
- **一句话价值**：**“资源定位器（ResourceLocator）+ 场景权限（scene）”是比“给每个接口写 if role==admin”更可维护的 RBAC 写法。**

### 1.5 FastGPT — 团队级资源快照与权限继承值得抄

- **实测数据**：30,138★｜TypeScript｜Modified Apache-2.0｜最近提交 2026-12-03（活跃）。
- **关系定性**：**只能参考理念**。许可证同样限制“运营与 FastGPT 类似的多租户 SaaS”，并要求保留 LOGO/版权。
- **它怎么解决团队/权限**：
  - `packages/global/support/permission/` 下按资源分目录：`app`、`dataset`、`collection`、`model`，另有 `collaborator`、`memberGroup`、`inheritPermission`——典型的“协作者 + 成员组 + 继承”模型。
  - `packages/dal/db/repos/teamMember`、`teamInstalledPlugin`：团队是成员与“已安装插件”的归属主体，插件安装是团队级而不是用户级。
  - 设计文档（`.agents/design/core/app/app-resource-permission.md`）明确：应用资源做“快照”，发布时阻断无权限引用，运行时做 JIT 按需鉴权与加载；并区分“保存不阻断、发布才阻断”，避免编辑过程被权限打断。
- **集成成本与风险**：中（TS/Mongo 栈相近，但代码量大）；许可证红色。**建议只抄两个理念：团队级插件安装、资源快照 + 发布时校验。**
- **一句话价值**：**“资源快照 + 发布时阻断 + 运行时 JIT 鉴权”正好对应我们的“模板配方发布/素材引用”场景。**

### 1.6 Open WebUI — 组继承与权限 JSON 实用，但品牌条款是硬限制

- **实测数据**：160,099★｜Svelte｜Custom BSD-3 + 品牌条款｜最近提交 2026-12-03（活跃）。
- **关系定性**：**只能参考理念**。许可证第 4 条：除“30 天内终端用户不超过 50 人”等少数情形外，不得修改/移除/替换任何 “Open WebUI” 品牌标识。做白标商业产品直接踩线。
- **它怎么解决权限/隔离**：
  - `backend/open_webui/models/groups.py`：`Group.permissions` 是 JSON；`GroupMember` 关联用户；用递归 CTE 实现 `ancestor_groups` / `descendant_groups`（组层级继承）；组变更后 `refresh_group_sessions` 主动刷新用户会话权限。
  - `backend/open_webui/utils/tool_permissions.py`、`models/users.py`、SCIM 迁移：工具级权限、用户/组同步、会话表。
  - `backend/open_webui/models/chats.py`：聊天以 `user_id` 归属并建复合索引；分享走 `SharedChats` 快照（`insert_shared_chat_by_chat_id`），而不是把原会话直接暴露——这是“会话隔离 + 可控分享”的实用做法。
- **集成成本与风险**：中（Python/FastAPI + Svelte，可读性强）；许可证红色。**只读 `groups.py` 的组继承与会话刷新逻辑。**
- **一句话价值**：**“组层级 + 权限 JSON + 组变更刷新会话”是比扁平角色更适合企业客户的权限模型。**

### 1.7 Langflow — MIT 的通用 flow builder，适合参考“工作流即 API/MCP”

- **实测数据**：157,075★｜Python｜MIT｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能抄架构 / 参考**。MIT 许可证干净；但产品形态是通用可视化 flow builder，不是垂直行业工作台。
- **能力**：可视化编排 Agent/工作流；每个 flow 可部署为 API 或 MCP server；自带用户管理 API、API Key、认证开关（`LANGFLOW_SUPERUSER_PASSWORD`）。
- **集成成本与风险**：低（许可证），但“套壳成研学工作台”产品匹配度低；OSS 版以单工作区 + 用户/API Key 为主，未见企业级多租户 RBAC 的完整实现（以代码树为据）。
- **一句话价值**：**“把模板配方发布成 API/MCP 工具”的产品化思路可借，平台本身不必引入。**

### 1.8 n8n — 星最高，但许可证不适合嵌入

- **实测数据**：212,915★｜TypeScript｜Sustainable Use License（非 OSI）｜最近提交 2026-12-03（活跃）。
- **关系定性**：**只能参考理念**。SUL 限制“将软件作为商业服务提供给第三方”等场景；`.ee.` 文件为独立商业许可。
- **集成成本与风险**：不适用（不建议嵌入）；许可证 🔴。即使只做内部使用，也要注意 SUL 对“对外提供服务”的限制。
- **一句话价值**：**工作流自动化的节点 UX 可参考，但不要把 n8n 嵌进商业产品。**

### 1.9 跨项目可抄模式总结（多租户改造清单）

把上面 5 个平台的做法抽出来，落到 DSH 的改造上，建议按这个顺序做：

1. **租户上下文**：引入 `workspace_id`（企业空间）作为一级隔离维度，`user_id` 保留为资源 owner；请求入口建立上下文（Node 用 `AsyncLocalStorage`，Python 用 `contextvars`），数据访问层自动带 `workspace_id` 过滤。参考：LibreChat `tenant.ts`。
2. **Fail-closed 严格模式**：认证后没有租户上下文直接拒绝，而不是“默认放行”。参考：LibreChat `TENANT_ISOLATION_STRICT` + `createPreAuthTenantGuard`。
3. **预认证守卫**：认证前不允许按用户邮箱/ID 查库，避免跨租户探测。参考：LibreChat `preAuthTenant`。
4. **角色 + 资源级权限**：角色只做粗粒度（owner/admin/member/viewer），资源级用“资源定位器 + 场景权限”表达。参考：Dify `RBACCheck + ResourceLocator`；FastGPT `collaborator + memberGroup + inheritPermission`。
5. **组继承**：企业客户常要“部门/组继承权限”，用组层级 + 递归查询，组变更后刷新在线会话。参考：Open WebUI `groups.py`。
6. **资源快照**：模板配方/素材被引用时保存快照；发布时校验引用权限，运行时按需鉴权。参考：FastGPT 资源快照设计。
7. **密钥管理**：供应商密钥按 workspace 加密存储（信封加密/每租户 DEK），API Key 用 scope/grant 而不是全权限；日志与错误信息不回显密钥。参考：Dify `provider_encryption.py`、LibreChat `ApiKeys/grants.js`。
8. **分享用快照**：会话/成果分享生成只读快照，不直接暴露原对象。参考：Open WebUI `SharedChats`。
9. **审计**：权限变更、密钥变更、成员变更写审计表。参考：LobeChat `workspaceAuditLog.ts`、LibreChat `runAuditedPermissionUpdate`。
10. **插件边界走 MCP**：不要把第三方插件做成进程内代码；用 MCP server 作为插件边界，按 workspace 安装/授权。参考：LibreChat Agent Plugins、LobeChat Marketplace、FastGPT `teamInstalledPlugin`。

---

## 2. Agent 运行时与沙箱

> OpenHands（94,783★，MIT）与 E2B（15,108★，Apache-2.0）已有结论，本节不重复分析，仅保留数据供对照。

### 2.1 OpenSandbox — 未来自托管 Agent 沙箱的首选

- **实测数据**：18,120★｜Go｜Apache-2.0｜最近提交 2026-12-03（活跃）；AAIF（Agentic AI Foundation）项目。
- **关系定性**：**能直接用（作为独立服务）**，但当前阶段不需要。
- **能力**：在自有基础设施上跑 Agent 沙箱；本地 Docker 起步，Kubernetes 统一 API 扩展；Firecracker + OverlayBD 快沙箱（README 称 P50 创建 65.3ms、单 Fastlet 最多 800 个并发 MicroVM、2GiB 沙箱约 10.2MiB PSS）；支持暂停/恢复、预热池、网络出入控制、Credential Vault（出站 TLS 注入凭据，不把真实密钥暴露给沙箱）、Python/Java/TS/C#/Go SDK、CLI、MCP。
- **集成成本与风险**：高（K8s + Firecracker + 镜像/网络运维）；许可证 🟢。**只有当我们真的要做“让 Agent 跑代码/操作浏览器/操作桌面”时才引入。**
- **一句话价值**：**如果未来要做“代码执行型研学工具 Agent”，它是最完整的 Apache-2.0 自托管底座。**

### 2.2 CubeSandbox — 腾讯系备选

- **实测数据**：13,537★｜Go｜Apache-2.0（含第三方组件例外）｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能直接用（作为独立服务）**，备选。
- **集成成本与风险**：高（同样是 microVM/K8s 级基础设施）；许可证需核对第三方组件清单。
- **一句话价值**：**OpenSandbox 之外的国产化/腾讯云生态备选。**

### 2.3 agent-desktop — 桌面 computer-use 的轻量底座

- **实测数据**：27,817★｜Rust｜Apache-2.0｜最近提交 2026-12-03（活跃）；Vercel Labs。
- **关系定性**：**能直接用**（如果需要桌面自动化）。
- **能力**：不靠截图/像素匹配，直接读 macOS/Windows/Linux 的 accessibility tree，返回带 ref 的 JSON；Agent 用 ref 点击/输入，再读一次验证；CLI + C 库，本身不含模型。
- **集成成本与风险**：中（需要系统辅助功能权限；跨平台适配）；许可证 🟢。与研学工作台当前形态无关，除非要做“帮用户操作本地 Office/浏览器”的 Agent。
- **一句话价值**：**未来做“桌面操作型 Agent”时，比截图方案更稳、更省 token。**

### 2.4 browser-use — 浏览器 Agent 的事实标准

- **实测数据**：122,622★｜Python｜MIT｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能直接用**（如果需要网页操作）。
- **集成成本与风险**：中（浏览器实例、反爬、登录态管理）；许可证 🟢。与当前“物料生成 + 文档渲染”主线无关。
- **一句话价值**：**如果要做“自动查基地/酒店/票价”的调研 Agent，它是最省事的浏览器执行层。**

### 2.5 Daytona — 已归档，不要采用

- **实测数据**：71,216★｜语言字段为空｜许可证字段为空｜最近提交 2026-07-24｜**archived: true**。
- **关系定性**：**不建议**。归档意味着不再维护，安全修复与兼容性无人负责。
- **集成成本与风险**：不适用（归档项目，无维护）；许可证字段为空，无法做合规判断。
- **一句话价值**：**星很高，但已归档；不要因为星数选它。**

---

## 3. 图像生成自托管管线

### 3.1 ComfyUI — 能力最强，但 GPL-3.0 + GPU 运维是两道门槛

- **实测数据**：149,696★（仓库已迁至 `Comfy-Org/ComfyUI`）｜Python｜GPL-3.0｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能直接用（作为独立服务）**。GPL-3.0 的边界：通过 HTTP 调用独立进程通常不构成衍生作品；修改 ComfyUI 源码再分发、或把其代码链接进主产品，才会触发 GPL 义务。
- **能力**：节点图编排图像/视频/音频/3D/文本工作流；本地 API（`/prompt` 等）；App Mode 把复杂工作流收成简单 UI；异步队列、部分图重执行、VRAM/RAM 管理、模型卸载、量化模型支持；工作流模板库。
- **集成成本与风险**：高（GPU 常驻/冷启动、模型下载与存储、节点/依赖版本漂移、安全隔离）；许可证 🟡（独立服务安全，修改/分发需开源）。**当前不建议自托管**：行业物料是低频、格式敏感的场景，云 API 的按量成本通常低于 GPU 常驻 + 运维人力。
- **一句话价值**：**“工作流 JSON”天然对应我们的“模板配方”，但它是重资产方案，只在量/成本算得过账时启用。**

### 3.2 ComfyUI-Manager — 自托管时的运维必需件

- **实测数据**：17,006★（`Comfy-Org/ComfyUI-Manager`）｜Python｜GPL-3.0｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能直接用**（仅在决定自托管 ComfyUI 时）。
- **集成成本与风险**：低（插件）；许可证随 ComfyUI 的 GPL 边界。
- **一句话价值**：**节点/模型/依赖的安装与版本管理，省掉自托管最烦的运维工作。**

### 3.3 ComfyUI-Copilot — “自然语言 → 工作流”的参考实现

- **实测数据**：5,600★｜TypeScript｜MIT｜最近提交 2026-09-11（维护）。
- **关系定性**：**能抄架构**。MIT 可安全读代码。
- **能力**：在 ComfyUI 内做工作流生成、调试、重写、参数调优；v2 定位为“工作流开发协作者”；官方 API 服务已暂停，改为用户自带 API Key/Base URL。
- **集成成本与风险**：中（依赖 ComfyUI 生态）；许可证 🟢。
- **一句话价值**：**如果要做“用户一句话生成行业物料模板”，它的“生成-调试-重写”闭环值得抄。**

### 3.4 InvokeAI — Apache-2.0 的许可证友好替代

- **实测数据**：29,217★｜TypeScript｜Apache-2.0｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能直接用（作为独立服务）**。
- **能力**：本地 Web 服务器 + React UI；节点式工作流 + 画廊/元数据；统一队列；支持 SD/SDXL/Flux 等，部分新模型仅走 API。
- **集成成本与风险**：中高（GPU/模型/运维与 ComfyUI 类似）；许可证 🟢，比 ComfyUI 更适合“要改一点代码再商用”的场景。
- **一句话价值**：**如果自托管且不想碰 GPL，InvokeAI 是首选替代。**

### 3.5 Fooocus — 星高但停更 + GPL，不建议

- **实测数据**：54,020★｜Python｜GPL-3.0｜最近提交 2025-12-01（停更约 12 个月）。
- **关系定性**：**只能参考理念**（极简出图 UX）。
- **集成成本与风险**：中（自托管 GPU/模型）；许可证 🟡 GPL-3.0，且停更导致依赖老化；不建议作为底座。
- **一句话价值**：**“少参数、开箱即用”的产品思路可借，代码不要作为底座。**

### 3.6 stable-diffusion-webui — AGPL-3.0 + 停更，明确不建议

- **实测数据**：165,415★｜Python｜AGPL-3.0｜最近提交 2026-03-02（停更约 9 个月）。
- **关系定性**：**不建议**。AGPL 的网络使用条款对“改一改再作为服务提供”极不友好；且已停更。
- **集成成本与风险**：高（AGPL 合规 + GPU 运维 + 停更）；许可证 🔴。不要用于商业服务。
- **一句话价值**：**历史地位很高，但既老又有网络 copyleft，不要碰。**

### 3.7 comfyui-api — 把 ComfyUI 变成无状态 API 的薄壳

- **实测数据**：463★｜TypeScript｜MIT｜最近提交 2026-09-18（维护）。
- **关系定性**：**能直接用**（如果自托管 ComfyUI）。
- **能力**：把 ComfyUI 包装成无状态 API：请求带工作流，响应返回图片或 webhook 回调；支持图生图、按需下载模型、预构建 Docker 镜像。
- **集成成本与风险**：低（薄壳）；许可证 🟢；但项目星数少，需自行评估维护风险。
- **一句话价值**：**自托管 ComfyUI 时，用它把“工作流服务化”的成本降到最低。**

### 3.8 本类结论

- **现在**：继续用云 API（dsh-image-gen），不自托管。
- **触发条件**：月生成量足以覆盖 GPU 常驻成本，或对数据出境/模型可控性有硬要求。
- **自托管选型**：优先 ComfyUI（能力/生态）+ comfyui-api（服务化）+ 工作流 JSON 模板；若许可证洁癖优先，选 InvokeAI（Apache-2.0）。sd-webui / Fooocus 直接排除。

---

## 4. 文档/报告生成

### 4.1 python-docx — DOCX 底层操作的事实标准

- **实测数据**：5,781★｜Python｜MIT｜最近提交 2026-08-01（维护）。
- **关系定性**：**能直接用**。
- **能力**：创建/修改 DOCX：段落、样式、表格、图片、页眉页脚、分节；是 docxtpl 的底层依赖。
- **集成成本与风险**：低；许可证 🟢。复杂排版（浮动图片、精确分页）仍要写不少代码。
- **一句话价值**：**程序化生成/微调 DOCX 的首选底层库。**

### 4.2 docxtpl — Word 模板 + Jinja2，最贴合“研学手册模板”

- **实测数据**：2,741★｜Python｜LGPL-2.1｜最近提交 2026-07-07（维护）。
- **关系定性**：**能直接用**。
- **能力**：在 DOCX 里写 Jinja2 标签（`{{ }}`、`{% %}`），用 Python 数据渲染；支持富文本、表格行循环、图片替换；底层是 python-docx。
- **集成成本与风险**：低；许可证 🟡 LGPL-2.1。安全用法：作为动态依赖使用、不修改库源码、保留许可证声明；若要把库源码嵌进闭源分发，需评估 LGPL 的重新链接义务（Python 场景通常按动态依赖处理）。
- **一句话价值**：**让运营/教研用 Word 做模板，代码只负责灌数据——这正是“模板配方”的产品形态。**

### 4.3 Typst — 现代排版引擎，PDF 输出的最佳候选

- **实测数据**：57,662★｜Rust｜Apache-2.0｜最近提交 2026-12-01（活跃）。
- **关系定性**：**能直接用**。
- **能力**：标记式排版语言 + 编译器；增量编译快；输出 PDF/PNG/SVG；模板函数能力强；CLI 与 Rust 库均可嵌入。
- **集成成本与风险**：中（团队要学 Typst 语法/模板；中文字体需显式嵌入与字体授权确认）；许可证 🟢。
- **一句话价值**：**比“HTML→PDF”更可控、比 LaTeX 更轻，适合做研学手册的精品 PDF。**

### 4.4 Pandoc — 格式转换的万能胶

- **实测数据**：47,160★｜Haskell｜GPL-2.0｜最近提交 2026-12-02（活跃）。
- **关系定性**：**能直接用（作为 CLI 独立进程）**。
- **能力**：Markdown/DOCX/HTML/LaTeX/EPUB 等互转；模板、过滤器、引用管理；可配合 Typst/LaTeX 出 PDF。
- **集成成本与风险**：低（CLI）；许可证 🟡 GPL-2.0。安全用法：以独立进程调用，不把 Pandoc 代码链接进闭源产品；分发修改版 Pandoc 才需要开源。生成的文档本身不受 GPL 影响。
- **一句话价值**：**“LLM 产出 Markdown → Pandoc/Typst → DOCX/PDF”这条链路里最省事的转换器。**

### 4.5 docling — 素材解析与知识化的入口

- **实测数据**：71,363★｜Python｜MIT｜最近提交 2026-12-02（活跃）。
- **关系定性**：**能直接用**。
- **能力**：解析 PDF/DOCX/PPTX/XLSX/HTML/EPUB/图片/音频等；PDF 版面、阅读顺序、表格结构、代码、公式、图片分类；OCR；导出 Markdown/HTML/DocTags/JSON；可与 VLM 结合。
- **集成成本与风险**：中（PDF 解析质量依赖模型/版面；大批量需队列与存储）；许可证 🟢。
- **一句话价值**：**把基地资料、旧手册、PDF 行程单变成结构化 Markdown/JSON，喂给素材库和 RAG。**

### 4.6 gpt-researcher — 长报告“规划-执行-发布”的参考架构

- **实测数据**：31,045★｜Python｜Apache-2.0｜最近提交 2026-11-28（活跃）。
- **关系定性**：**能抄架构**。
- **能力**：planner 生成研究问题，execution agents 并行检索，publisher 聚合为带引用的长报告；支持本地文档 + Web；导出 PDF/Word；成本追踪。
- **集成成本与风险**：中（检索源、引用质量、长文一致性需自己调）；许可证 🟢。
- **一句话价值**：**“先拆问题、再并行取证、最后聚合”的长文生成骨架，可直接映射到研学方案/手册的生成。**

### 4.7 STORM — 大纲先行 + 多视角提问，但已停更

- **实测数据**：32,001★｜Python｜MIT｜最近提交 2025-09-30（停更约 14 个月）。
- **关系定性**：**只能参考理念**。
- **能力**：预写作阶段做多视角提问与资料收集，生成大纲；写作阶段按大纲产出带引用的长文；Co-STORM 维护动态思维导图。
- **集成成本与风险**：中；许可证 🟢，但停更意味着依赖与模型接口会老化。
- **一句话价值**：**“先大纲、后长文”和“多视角提问”是提升长文档质量的关键，值得重写而非直接依赖。**

### 4.8 建议的文档管线

```text
LLM 结构化产出（JSON/Markdown）
        │
        ├─ DOCX：docxtpl 模板（运营可编辑） + python-docx 兜底
        │
        ├─ PDF ：Typst 模板（精品排版）
        │
        └─ 转换：Pandoc（Markdown ↔ DOCX/HTML，必要时）
        
素材入库：docling 解析 PDF/PPTX/DOCX → Markdown/JSON → 素材库/RAG
```

- **DOCX 与 PDF 共用一份结构化数据源**，避免“Word 一份、PDF 一份”漂移。
- **模板配方** = docxtpl 模板 / Typst 模板 + 参数 schema；版本化、可预览、可回滚。
- **长文生成**参考 gpt-researcher 的 planner/executor/publisher，不要直接引入其 Web 检索依赖。

---

## 5. RAG / 知识库

### 5.1 LightRAG — 轻量、可嵌入、许可证干净

- **实测数据**：40,996★｜Python｜MIT｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能直接用**。
- **能力**：图增强 RAG；增量更新；多种存储后端（含 OpenSearch 统一存储）；可选文本分块策略（Fix/Recursive/Vector/Paragraph/自定义）；集成 MinerU/Docling 做多模态解析；提供 Web UI/API。
- **集成成本与风险**：中（图构建的 token 成本、实体/关系质量、存储选型）；许可证 🟢。
- **一句话价值**：**最适合“行程库/基地资源库/安全条款”这种中等规模、需要增量更新的行业知识库。**

### 5.2 RAGFlow — 能力最全，但运维重

- **实测数据**：95,077★｜Go｜Apache-2.0｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能直接用（作为独立服务）**，但不建议嵌入。
- **能力**：深度文档理解；模板化分块；Agentic Retrieval（多步检索、证据校验）；知识编译模板（Wiki/Graph/Tree/PageIndex/MindMap/Timeline）；可视化分块人工干预；Docker 部署。
- **集成成本与风险**：高（Docker 栈通常包含 Elasticsearch/Infinity、MinIO、Redis 等，资源占用与运维复杂度高）；许可证 🟢。
- **一句话价值**：**如果要做“独立知识库产品/后台”，它是最完整的开源底座；作为工作台内嵌层太重。**

### 5.3 kotaemon — RAG UI 的参考，已停更

- **实测数据**：25,949★｜Python｜Apache-2.0｜最近提交 2026-07-14（维护/趋停）。
- **关系定性**：**只能参考理念**。
- **能力**：面向终端用户与开发者的 RAG UI；可定制 RAG pipeline；Docker 一键跑。
- **集成成本与风险**：中；许可证 🟢，但活跃度下降。
- **一句话价值**：**“文档问答 + 引用 + 可定制 pipeline”的交互可参考，不作为长期依赖。**

### 5.4 qdrant — 向量库的稳妥选择

- **实测数据**：35,862★｜Rust｜Apache-2.0｜最近提交 2026-12-03（活跃）。
- **关系定性**：**能直接用**。
- **能力**：向量检索、过滤、混合检索、分布式；Rust 实现，性能与资源占用友好。
- **集成成本与风险**：低到中（自托管集群/备份）；许可证 🟢。
- **一句话价值**：**LightRAG/RAG 的向量存储层，优先选它而不是自己造。**

### 5.5 本类结论

- **近期**：LightRAG + qdrant 作为嵌入式知识层，先做“安全条款/基地资源/行程模板”三类语料。
- **中期**：若知识库要独立对外，再评估 RAGFlow 作为独立服务。
- **不建议**：现在上 RAGFlow 全家桶；也不要把 kotaemon 当长期依赖。

---

## 6. Top 5 推荐清单（按投入产出比排序）

| 排名 | 项目 | 用法 | 投入 | 产出 | 许可证 |
|---|---|---|---|---|---|
| 1 | **LibreChat** | 抄多租户/RBAC 架构（租户上下文、fail-closed、资源权限、API Key grant） | 读 3–5 个文件 + 重写 | 直接解决“单用户 → 多用户 Web”的最大架构风险 | 🟢 MIT |
| 2 | **python-docx + docxtpl** | DOCX 模板管线：运营用 Word 做模板，代码灌数据 | 低 | 研学手册 DOCX 立刻可产品化，模板配方有落点 | 🟢 MIT / 🟡 LGPL-2.1 |
| 3 | **Typst** | PDF 渲染引擎，替代/补充现有 PDF 链路 | 中 | 精品 PDF、编译快、模板可控 | 🟢 Apache-2.0 |
| 4 | **docling** | 素材解析：PDF/PPTX/DOCX → Markdown/JSON | 中 | 旧资料入库、素材库与 RAG 的前置能力 | 🟢 MIT |
| 5 | **LobeChat（仅 schema）** | 读 workspace/workspace_member/workspaceAuditLog，重写企业空间数据模型 | 低（只读 3 个文件） | 企业空间/成员/角色/Owner 唯一性一次设计对 | 🔴 只读，不复制代码 |

**次选/后续**：
- **LightRAG**（MIT）：知识库层，P2 首选。
- **InvokeAI**（Apache-2.0）：未来自托管图像生成的许可证友好替代。
- **OpenSandbox**（Apache-2.0）：未来做代码执行/浏览器/桌面 Agent 时的沙箱底座。
- **gpt-researcher**（Apache-2.0）：长报告生成架构参考。

---

## 7. 星高但不适合我们（防踩坑）

| 项目 | Stars | 为什么不适合 |
|---|---:|---|
| **Dify** | 162,324 | 许可证明确限制“用其源码运营多租户环境”，且不得去 LOGO；平台重，嵌入成本高。只读 RBAC 设计。 |
| **FastGPT** | 30,138 | 同样限制“类似 FastGPT 的多租户 SaaS”；代码量大。只读权限/资源快照设计。 |
| **Open WebUI** | 160,099 | 品牌条款：30 天内终端用户超过 50 人不得移除/替换品牌；做白标商业产品直接踩线。只读组继承模型。 |
| **LobeChat** | 86,380 | 作为产品底座不适合：Community License 规定衍生作品分发需商业许可，不能 fork 后对外分发。只读数据模型（Top 5 第 5 项仅指“读 schema”）。 |
| **n8n** | 212,915 | Sustainable Use License 非 OSI，限制商业服务化；`.ee.` 文件独立商业许可。不要嵌入。 |
| **Flowise** | 55,608 | **已归档（archived）**；Apache-2.0 + enterprise 目录商业许可。不要选归档项目做底座。 |
| **Daytona** | 71,216 | **已归档（archived，2026-07）**；许可证字段为空。星高但无人维护。 |
| **stable-diffusion-webui** | 165,415 | AGPL-3.0 网络 copyleft + 已停更（2026-03）。改一改做服务风险极高。 |
| **Fooocus** | 54,020 | GPL-3.0 + 停更（2025-12）。只可参考极简出图 UX。 |
| **LangChain** | 150,323 | MIT 没问题，但它是通用抽象层、版本漂移快；把产品架构绑在它上面会增加长期维护成本。用 SDK 级集成即可。 |
| **RAGFlow** | 95,077 | 能力全但运维重（ES/Infinity、MinIO、Redis 等）；适合独立知识库产品，不适合作为工作台内嵌层。 |
| **STORM** | 32,001 | 停更约 14 个月；只可参考“大纲先行 + 多视角提问”的理念。 |
| **kotaemon** | 25,949 | 活跃度下降（2026-07 后趋停）；RAG UI 参考即可。 |
| **ComfyUI** | 149,696 | GPL-3.0 + GPU 运维；只能作为独立服务，不能嵌进主产品。当前阶段不建议自托管。 |

---

## 8. 分阶段落地建议

### P0（现在，2–3 周）：多租户骨架
- 在 study-mock 数据模型上加 `workspace_id`；`user_id` 保留为资源 owner。
- 请求入口建立租户上下文（Node `AsyncLocalStorage` / Python `contextvars`），数据访问层强制过滤。
- 加 `TENANT_ISOLATION_STRICT` 等价开关：无租户上下文 fail-closed；加预认证守卫。
- 角色先做 owner/admin/member/viewer；资源级权限用“资源定位器 + 场景”表达。
- 权限/成员/密钥变更写审计表。
- 参考文件：LibreChat `tenant.ts`、`PermissionsController.js`；LobeChat `workspace.ts`；Dify `rbac/checks.py`。

### P1（1–2 个月）：文档管线产品化
- 统一结构化数据源（JSON/Markdown）。
- DOCX：docxtpl 模板 + python-docx 兜底；模板版本化。
- PDF：Typst 模板；中文字体授权与嵌入确认。
- 转换：Pandoc 作为 CLI 子进程。
- 参考：docxtpl / Typst 官方模板示例；gpt-researcher 的 planner/executor/publisher 分层。

### P2（2–4 个月）：素材库 + 知识库
- docling 解析历史资料 → Markdown/JSON → 素材库。
- LightRAG + qdrant 建“安全条款/基地资源/行程模板”知识层。
- 先做引用可追溯，再做多轮 Agentic Retrieval。

### P3（按需）：图像自托管评估
- 先算账：月生成量 × 云 API 单价 vs GPU 常驻 + 运维人力。
- 若自托管：ComfyUI 独立服务 + comfyui-api + 工作流 JSON 模板；许可证洁癖优先则 InvokeAI。

### P4（按需）：Agent 沙箱
- 只有产品出现“让 Agent 跑代码/操作浏览器/操作桌面”的明确需求时，再评估 OpenSandbox。
- 不要把沙箱能力提前塞进当前架构。

---

## 附录 A：完整实测数据表

> 抓取时间：2026-12-03 04:24 UTC；来源：GitHub REST API。`pushed_at` 为仓库最近一次推送时间，作为活跃度代理指标；“活跃”= 30 天内，“维护”= 1–6 个月，“停更”= 6 个月以上，“归档”= archived。

| 项目 | Stars | 语言 | 许可证 | 最近提交 | 活跃度 |
|---|---:|---|---|---|---|
| n8n-io/n8n | 212,915 | TypeScript | Sustainable Use License | 2026-12-03 | 活跃 |
| AUTOMATIC1111/stable-diffusion-webui | 165,415 | Python | AGPL-3.0 | 2026-03-02 | 停更 |
| langgenius/dify | 162,324 | Python | Modified Apache-2.0 | 2026-12-03 | 活跃 |
| open-webui/open-webui | 160,099 | Svelte | Custom BSD-3 + 品牌条款 | 2026-12-03 | 活跃 |
| langflow-ai/langflow | 157,075 | Python | MIT | 2026-12-03 | 活跃 |
| langchain-ai/langchain | 150,323 | Python | MIT | 2026-12-03 | 活跃 |
| Comfy-Org/ComfyUI | 149,696 | Python | GPL-3.0 | 2026-12-03 | 活跃 |
| browser-use/browser-use | 122,622 | Python | MIT | 2026-12-03 | 活跃 |
| vercel-labs/agent-desktop | 27,817 | Rust | Apache-2.0 | 2026-12-03 | 活跃 |
| infiniflow/ragflow | 95,077 | Go | Apache-2.0 | 2026-12-03 | 活跃 |
| OpenHands/OpenHands | 94,783 | TypeScript | MIT | 2026-12-03 | 活跃（已有结论） |
| lobehub/lobehub（原 lobe-chat） | 86,380 | TypeScript | LobeHub Community License | 2026-12-03 | 活跃 |
| docling-project/docling | 71,363 | Python | MIT | 2026-12-02 | 活跃 |
| daytonaio/daytona | 71,216 | — | 无 | 2026-07-24 | **归档** |
| typst/typst | 57,662 | Rust | Apache-2.0 | 2026-12-01 | 活跃 |
| FlowiseAI/Flowise | 55,608 | TypeScript | Apache-2.0 + 商业目录 | 2026-08-13 | **归档** |
| lllyasviel/Fooocus | 54,020 | Python | GPL-3.0 | 2025-12-01 | 停更 |
| LibreChat-AI/LibreChat（原 danny-avila） | 47,771 | TypeScript | MIT | 2026-12-03 | 活跃 |
| jgm/pandoc | 47,160 | Haskell | GPL-2.0 | 2026-12-02 | 活跃 |
| HKUDS/LightRAG | 40,996 | Python | MIT | 2026-12-03 | 活跃 |
| qdrant/qdrant | 35,862 | Rust | Apache-2.0 | 2026-12-03 | 活跃 |
| stanford-oval/storm | 32,001 | Python | MIT | 2025-09-30 | 停更 |
| assafelovic/gpt-researcher | 31,045 | Python | Apache-2.0 | 2026-11-28 | 活跃 |
| labring/FastGPT | 30,138 | TypeScript | Modified Apache-2.0 | 2026-12-03 | 活跃 |
| invoke-ai/InvokeAI | 29,217 | TypeScript | Apache-2.0 | 2026-12-03 | 活跃 |
| Cinnamon/kotaemon | 25,949 | Python | Apache-2.0 | 2026-07-14 | 维护/趋停 |
| opensandbox-group/OpenSandbox | 18,120 | Go | Apache-2.0 | 2026-12-03 | 活跃 |
| Comfy-Org/ComfyUI-Manager | 17,006 | Python | GPL-3.0 | 2026-12-03 | 活跃 |
| e2b-dev/E2B | 15,108 | Python | Apache-2.0 | 2026-12-02 | 活跃（已有结论） |
| TencentCloud/CubeSandbox | 13,537 | Go | Apache-2.0（含第三方例外） | 2026-12-03 | 活跃 |
| python-openxml/python-docx | 5,781 | Python | MIT | 2026-08-01 | 维护 |
| ATH-MaaS/ComfyUI-Copilot | 5,600 | TypeScript | MIT | 2026-09-11 | 维护 |
| elapouya/python-docx-template | 2,741 | Python | LGPL-2.1 | 2026-07-07 | 维护 |
| SaladTechnologies/comfyui-api | 463 | TypeScript | MIT | 2026-09-18 | 维护 |

### 数据说明
- 仓库更名已按 API 重定向后的 `full_name` 记录：`lobehub/lobe-chat → lobehub/lobehub`、`danny-avila/LibreChat → LibreChat-AI/LibreChat`、`comfyanonymous/ComfyUI → Comfy-Org/ComfyUI`、`All-Hands-AI/OpenHands → OpenHands/OpenHands`。
- `NOASSERTION` 项目的许可证按仓库 `LICENSE` 原文人工确认；Dify/FastGPT/Open WebUI/LobeChat/n8n/Flowise 的附加条款已在正文标注。
- 星数与最近提交时间会继续变化；本表用于 2026-12-03 时点的选型判断，不应作为长期固定值引用。

---

## 附录 B：许可证速查

| 许可证 | 性质 | 对本产品的含义 |
|---|---|---|
| MIT / Apache-2.0 / BSD | 宽松 | 可直接依赖、修改、分发；保留版权/许可声明。 |
| LGPL-2.1（docxtpl） | 弱 copyleft | 作为动态依赖使用、不修改库源码，通常可闭源分发；保留声明，评估重新链接义务。 |
| GPL-2.0（Pandoc）/ GPL-3.0（ComfyUI、Fooocus、ComfyUI-Manager） | 强 copyleft | 独立进程/CLI 调用通常安全；修改后分发或链接进主产品会触发开源义务。 |
| AGPL-3.0（sd-webui） | 网络 copyleft | 修改后作为网络服务提供也要开源；商业产品避免。 |
| Sustainable Use License（n8n） | 商业限制 | 非 OSI；限制商业服务化；不要嵌入。 |
| Modified Apache-2.0（Dify、FastGPT） | 商业限制 | 多租户运营/去 LOGO 需商业许可；只读设计。 |
| LobeHub Community License | 商业限制 | 不改源码可商用；衍生作品分发需商业许可。 |
| Custom BSD-3 + 品牌条款（Open WebUI） | 商业限制 | 30 天内终端用户超过 50 人不得去品牌；白标产品避免。 |
| SSPL | 强 copyleft（非 OSI） | 本次扫描未纳入 SSPL 项目；未来若引入 SSPL 组件（如某些数据库/搜索服务），按红色处理，不做商业服务化。 |

---

*报告完。本文只做调研，不改动任何代码。*
