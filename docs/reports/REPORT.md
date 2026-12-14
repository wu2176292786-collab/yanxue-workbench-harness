# 研学实践宝 × DeepSeek Harness 插件化架构验证报告（第一阶段：最小技术验证）

日期：2026-12-02　目录：`harness-poc/`（与现有 `主体/` 完全隔离，`主体/` 未做任何修改）

## 结论摘要

| 问题 | 结论 |
|---|---|
| 能否以 Harness 为底座、只靠插件把研学实践宝做成 Agent Native 平台？ | **单机 / 单团队形态：可以。** 品牌、主题、导航页面、业务工具、业务卡片、技能、预设、小程序事件桥全部以外部插件实现，**上游源码修改 0 处**。 |
| 能否直接作为多租户 SaaS 生产环境？ | **不能。** Harness 官方声明未经安全审计、不可用于生产；它是"一个 owner + 可选受邀访客"的单宿主模型，没有租户、计费、配额与隔离执行环境。SaaS 需要在 Harness 之外加一层租户网关与"每租户一个隔离实例"的编排。 |
| AG-UI 是否需要立即引入？ | **PC 工作台不需要。** Harness 原生的 Session follow 流、工具卡片 slot 和插件 HTTP 路由已满足需求。**小程序需要一个轻量 AG-UI 桥**，本次已用 `study-agui-bridge` 验证可行。 |
| 真实 Agent 端到端 | **已跑通（2026-12-02 10:21–10:41 UTC）。** 用户在原生「设置 → 模型」配置的 OpenAI 兼容模型 MiniMax-M2.7，按「方案 → 物料确认 → 付费审批 → 主视觉选择 → 套图 → 人工审核交付」完整走完，见「补充：真实 Agent 端到端记录」。 |
| 尚未完成 | 业务决策（选定主视觉、审核结论）还没写回研学后端；真实生图 2 张（等待你确认）。详见文末。 |

## TASK-01 技术基线

**上游锁定版本**

| 仓库 | commit | 说明 |
|---|---|---|
| deepseek-harness | `841f76d3c51966375ebed9b25512ebce4ac02079` | = tag `dsh-v0.2.3-alpha.3` = npm `@deepseek-ai/dsh@0.2.3-alpha.3`（2026-11-28） |
| dsh-superagent-prototype | `8c32a9dc5d72c033816c6a8110b37f40cf94fba4` | 外部 bundle 参考实现 |
| ag-ui | `497efca88695fac56df65d99d1330c1c52670196` | npm `@ag-ui/core@1.0.5` |

**双方技术栈**

| | 研学实践宝（现有） | DeepSeek Harness |
|---|---|---|
| 运行时 | Node ≥24（本机 24.15） | Node ^24.22.3（本机不满足，已在 `harness-poc/.tools` 隔离安装 24.22.3，校验和通过） |
| 前端 | React 19 + Vite 7，hash 路由，glisse 设计系统 | React 19.3.1，Cordis 插件化 Web Client（Slots / Client Modules / Conversation） |
| 后端 | Fastify 5，REST 接口（/api/generate、/api/tasks、/api/projects、/api/upscale、/api/plans/parse…） | Cordis 4.2.0-alpha.2 插件树，Typert Remote + WebSocket mux，插件可注册 HTTP 路由 |
| 数据 | JSONL（开发）/ PostgreSQL（迁移 001–007），BullMQ + Redis 队列，本地或 COS 存储 | 每个 `DSH_HOME` 下按工作区存放会话日志（`session.v4.jsonl.zstd`），另有 storage/凭据目录 |
| 小程序 | 原生微信小程序（TS） | 无 |
| 包管理 | npm | pnpm 11.28.5，368 个 `@deepseek-ai/*` 包 |

**验证环境（全部隔离）**：`runtime/`（npm 0.2.3-alpha.3）、`dsh-home/`（独立 `DSH_HOME`，profile `study`，端口 3180，不碰你自己的 `~/.dsh` 和 3080 端口）、`study-mock/`（研学后端副本，去掉 `config.local.json`、零密钥、只开 mock 生图，端口 8896）。

## TASK-02 原生 Web UI 扩展

全部通过 `dsh-study-material-design` 插件的 bundle patch 与 Client 插件完成：

| 需求 | 实现方式 | 是否需改上游 | 实测 |
|---|---|---|---|
| 替换 LOGO、产品名 | bundle 禁用 `ui-brand-official`，Client 占据 `sidebar.brand.mark/name`、`conversation.hero.brand.mark` slot | 否 | 侧栏显示「研学实践宝」、首页星标替换 |
| 主题色、字体 | `ctx.theme.overrideTokens()` 覆盖 `--dsw-alias-brand-primary`、按钮色、`--dsh-font-family-text` | 否 | 按钮变品牌橙，token 值 `#ff9418` |
| 研学工作台导航 + 研学项目页 | `sidebar.panellist` + `main` keyed slot | 否 | 「研学项目」页读取真实项目数据 |
| 批量生成页 | 同上，页面调用插件 HTTP 路由 | 否 | 条幅 + 胸牌 2 张 mock 生成成功，预览图与印刷 PDF 可打开 |
| 右侧项目工作面板 | `ctx.sidebarRightTabs.register()` + `sidebar.right.pane.tab` | 否 | 已注册，**未做目视验证**（需要会话页） |
| 隐藏编程功能 | bundle 禁用终端、文件侧栏；新增默认预设「研学设计助手」，不含 shell / 文件读写工具 | 否 | dump-config 确认 |

**插件做不到或还没做的**：浏览器标签标题是构建期变量 `DSH_CLIENT_TITLE`（要改发行构建）；首页文案「探索未至之境 / 预览版」、「默认工作区」「插件」「自动化任务」等入口还在，要靠更多 slot 覆盖或配置继续处理；另外 Harness 会在 `~/Documents/deepseek-harness/default-workspace` 建默认工作区目录。

## TASK-03 业务插件 `study-material-design`

位置：`plugins/study-material-design/`（独立 npm 包，`dsh plugin --profile study add link:…` 安装）。

- **Host Service**：`StudyApi` 封装现有研学后端（物料目录、建项目、加物料、生图、任务查询、文件代理）。页面路由 `/study/api/*` 与 Agent 工具调用的是**同一个** `StudyApi`。张数上限在服务层统一执行。
- **Tool Registry**：`study_list_materials`、`study_confirm_plan`、`study_generate_designs`、`study_task_status`、`study_request_review`。`study_generate_designs` 通过 `tools/pre-execute` 返回 `ask`，走 Harness 原生审批（付费前必须由人批准）。
- **Skills**：`yanxue-material-design`（研学物料设计流程）以 `ctx.skills.register()` 注册。
- **复用现有能力**：生图请求走研学后端的真实 Material Prompt Engine、排版与印刷 PDF 渲染，只是出图 provider 用 mock。实测 `/api/generate` 产出 `image.png / preview.png / print.pdf`。
- **页面调用**：已用批量生成页实测通过。**Agent 调用**：已用真实模型实测通过，调用的是同一个 `StudyApi`。

## TASK-04 Study Agent UI

已实现（`src/client/ui.tsx`），通过 `tool.call.toolview` 按工具名替换通用工具行：

| 卡片 | 绑定工具 | 确认后如何驱动后端 |
|---|---|---|
| 策划方案确认 + 可编辑物料清单 | `study_confirm_plan` | 写入研学项目物料，并 `followup()` 一条用户消息唤醒 Agent 继续 |
| 主视觉选择 + 任务进度 | `study_generate_designs` | 轮询真实任务状态；选定候选后 `followup()` |
| 设计成果预览 + 人工审核交付 | `study_request_review` | 通过或退回意见经 `followup()` 回到 Agent |

卡片数据来自工具结果的 `presentationMeta`（持久化，回放可重现）和研学后端的真实任务数据。重新加载页面时，方案卡会查询项目物料来判断是否已确认，不会重复提交。

**已验证**：真实模型下的完整链路，见文末记录。另外两个选择说明一下：这次没有采用 `ConversationNodeDefinition`，因为它要求自定义持久化 Session 事件，第一阶段用工具卡片就能满足；如果以后要做不依附于工具调用的业务节点，再用它。

## TASK-05 原生 API Gateway

- Harness 原生通信：Typert `@Remote` 方法 + 逻辑流 + `$events` 事件转发；Session `follow` 流负责持久事件同步与断线重连（baseline + 增量）。
- 对 PC 工作台：对话、工具卡片、审批、重连都由原生机制完成，业务页面用插件 HTTP 路由（经 Harness Cookie 鉴权）。**满足需求，第一阶段不建 AG-UI Gateway。**
- 限制：`@Remote` 需要上游构建期代码生成（`build:lib`），外部插件能否独立生成**未验证**。superagent 原型同样选择了 HTTP 路由，本次沿用这条路。

## TASK-06 微信小程序扩展（`study-agui-bridge`）

- 桥插件：`plugins/study-agui-bridge/`。`POST /agui/run` 接收 AG-UI `RunAgentInput`，把消息交给 Harness 会话，再把会话事件转换成 AG-UI 1.0 事件以 SSE 返回。确认类工具会以 `RUN_FINISHED{outcome:interrupt}` 结束这次 run。
- 单元测试：转换结果全部通过 `@ag-ui/core/schemas` 官方 schema 校验（2/2 通过）。
- 真实事件：curl 收到 `RUN_STARTED → STEP_STARTED → STEP_FINISHED → RUN_ERROR`（因为还没有模型密钥，本轮失败，但事件本身是真实的）。
- **微信原生小程序实测**：`miniprogram-agui/`（原生 JS，没有移植任何 React 组件）。用 `wx.request` 的 `enableChunked` 分块接收，自写 SSE 解析（已测按 3 字节切块的中文流）。在微信开发者工具模拟器中由 `miniprogram-automator` 驱动，收到同样的 4 个真实事件，页面状态显示「失败：本轮执行失败（error）」。
- 验证期间的妥协：鉴权用的是固定 Bearer 令牌，生产必须换成按租户、按用户签发的短期凭据。

## TASK-07 SaaS 安全边界评估

| 项目 | 现状（0.2.3-alpha.3） | 风险 | SaaS 必须补的 |
|---|---|---|---|
| 多租户认证 | 一个进程一个启动 Token；持有者即 owner；非 owner 访客经 RemoteAccess 策略授权 | 无租户概念 | 前置租户网关；**每租户（或每机构）一个独立 Harness 实例** |
| 数据隔离 | 会话、凭据、设置都在该实例的 `DSH_HOME` | 共用实例 = 数据混在一起 | 每租户独立 `DSH_HOME` 和存储卷 |
| Session 隔离 | 同一实例内会话不隔离 | 同上 | 同上 |
| 项目与文件权限 | 研学插件路由只要求"已登录"，不区分 principal；研学后端此时为 `AUTH_REQUIRED=false` | 越权读取项目 | 插件路由校验 principal；研学后端开启鉴权、按租户 scope |
| 工具白名单 | 预设可以裁剪工具（研学预设已去掉 shell / 文件工具）；`ctx.tools.guard()` 可做单调拒绝 | 用户可切回 `standard` 预设拿到 shell | 禁用其他预设或用 guard 强制白名单 |
| 插件安装权限 | Web 里有插件管理器（owner 可装 npm 包） | 任意代码执行 | SaaS 实例禁用插件管理器，插件由运维预装 |
| Shell / 文件系统 | 默认 `workspace-write`，审批策略 `ask`，macOS 用 sandbox-exec；官方说明沙箱"不保证隔离" | 宿主被破坏 | 容器或 VM 级隔离，不依赖内置沙箱 |
| 模型额度与计费 | 有 token 计量，没有租户计费 | 成本失控 | 网关侧按租户计量模型调用；生图费用以研学后端成本账本为准 |
| 独立执行环境 | 无 | — | 每租户容器，资源配额 |
| 长任务持久化与重启恢复 | 会话日志持久；重启时未完成的轮次标记为中断，不会自动续跑；生图任务由研学后端队列负责 | 重启丢失进行中的对话轮次 | 工作流状态放研学后端，Agent 断点由业务状态驱动续跑 |

结论：**原生 Harness 不能直接作为多租户生产环境**，与官方 SAFETY 声明一致。

## TASK-08 上游升级兼容性

- 同一份插件代码（零修改），先后在 npm `0.2.3-alpha.2` 和 `0.2.3-alpha.3` 上安装、编译、启动。
- 在 alpha.2 上回归通过：插件路由 200、Client 进入启动图、品牌 slot 正确、品牌色 token 生效、无 slot 报错、桥鉴权 401 正常。
- **上游源码修改：0 处。** 所有定制都落在 profile、bundle patch、配置覆盖和两个外部插件包里。
- 注意：Harness 自称开发者预览、"会有破坏性变更"。插件用了 `as any` 绕开部分类型（验证期取舍），正式开发要补类型检查，并在每次升级时跑回归。

## 最终验收清单

| 验收项 | 状态 |
|---|---|
| 实际运行的研学品牌 Web 工作台 | ✅ 运行在 http://127.0.0.1:3180（启动 URL 见 `/tmp/dsh-study.log`） |
| 已注册的研学 UI 插件及 Host Plugin | ✅ `dsh-study-material-design`、`dsh-study-agui-bridge` |
| 真实 Agent 调用研学业务工具的记录 | ✅ 会话 `session-766d7923…`，5 种工具共 12 次调用、3 次原生审批 |
| 动态物料清单及人工确认演示 | ✅ Agent 生成 6 项物料清单卡，确认后写入项目并驱动 Agent 继续 |
| 现有生图服务联调结果 | ✅ mock provider 走真实提示词引擎和排版链路（页面路径）；⏳ 真实 provider 2 张待你确认 |
| 上游代码修改数量及必要性说明 | ✅ 0 处 |
| AG-UI 是否需要立即引入 | ✅ PC 不需要；小程序用轻量桥 |
| SaaS 安全评估报告 | ✅ 见 TASK-07 |
| 插件升级兼容性测试记录 | ✅ alpha.2 / alpha.3 |
| 未完成事项及阻塞原因 | 见下 |

## 未完成事项

1. **业务决策没有写回研学后端**：生图走 `/api/generate` 独立任务，没有绑定项目物料行（项目仍是 `active`，物料行仍是 `pending`）；选定主视觉和审核结论只作为消息发给 Agent。正式改造时，应改走 `/api/projects/:id/produce` 并持久化选择和审核结果。
1. **被中断的回合不会自动续跑**：见文末记录。
2. **真实生图 2 张**：需要把插件的 `studyApiBase` 指向带真实 provider 的研学后端；每次生成前会先问你。
3. **右侧项目面板目视验证**、首页文案和剩余编程入口的替换、浏览器标题（构建期变量）。
4. 外部插件使用 Typert `@Remote` 的可行性。
5. 正式化工作：插件类型检查、自动化测试、本地化词典补全、生产鉴权。

## 补充：按设计稿重做研学外壳（2026-12-02）

仍然只用插件实现，上游源码 0 改动。宽屏验证截图（1440×860）：`~/Desktop/未命名文件夹/.playwright-mcp/shot-4.png`。

| 设计稿区域 | 实现方式 |
|---|---|
| 左侧导航栏（品牌、9 个菜单、已安装插件、Harness 卡片） | 用更高优先级的单槽注册占据 `sidebar`，整栏替换。插件列表按 profile 实际安装的包和版本读取；另加「最近对话」入口，避免历史会话无处可进 |
| 顶栏 + 页签（对话协同、任务计划、工具与资源、运行日志） | 占据 `conversation.session.header`；后三个页签对应插件注册的主区页面 |
| 中间对话区 | Harness 原生会话，业务卡片仍按工具名替换 |
| 右侧生成工作区（6 步进度、批量生成卡、AI 设计策略、设计成果网格、生产进度） | 注册为右侧栏标签页类型，会话打开时自动展开。数据来自研学后端真实项目和任务（当前出图为 mock） |
| 浅色主题、品牌橙 | 主题设为浅色，并覆盖品牌色 token |

占据 `rightbar` 槽位会让原生右侧栏服务报错（没有会话界面），所以改用右侧栏标签页。这是插件能做到的最接近设计稿的方式。

与设计稿仍有的差异：
- 对话区的项目摘要卡和 ①–④ 步骤清单要靠真实模型调用工具才会出现，仍然在等模型密钥。
- 右侧宽度是 Harness 的右侧栏宽度（可拖拽），插件不能直接设定。
- 「分享」「成员」「通知」「暂停生成」目前是禁用状态，并有原因提示。
- 「设计工作台、模板中心、素材中心、团队协作、企业空间」目前是「即将上线」页，带返回按钮。

## 补充：真实 Agent 端到端记录（2026-12-02）

- **模型**：用户在 Harness 原生「设置 → 模型 → 添加模型提供商」里配置，会话请求头记录为 `provider: minimax-cn`、`model: MiniMax-M2.7`。密钥存在凭据服务，没有出现在配置文件里。
- **会话**：`session-766d7923-60c0-4f39-9849-737165fc32fb`，预设 `study`（研学设计助手）。原始事件在 `dsh-home/sessions/…/session.v4.jsonl.zstd`。
- **业务后端**：`study-mock`（8896，只配了 mock 生图），项目 `p_080b556b047d4c558894`。生图费用为 0，模型 token 约 114K。

| 时间（UTC） | 发生了什么 |
|---|---|
| 10:21:45 | 用户发出方案文字（崇礼实验小学、五年级 120 人、1/20–1/24、三门课程） |
| 10:21:51 | Agent 加载技能 `yanxue-material-design`，调用 `study_list_materials` |
| 10:21:58 | 调用 `study_confirm_plan`，在后端建项目，对话里出现「策划方案确认」卡：事实字段 + 6 项物料清单，可删除、可添加 |
| 10:26:47 | 用户在卡片上点「确认方案和物料」，物料写入项目，`followup()` 唤醒 Agent |
| 10:27:28 | Agent 调用 `study_generate_designs` 生成 2 个主视觉候选，Harness 原生审批 `approval/asked`：「将生成 2 张设计图（mock）」 |
| 10:28:20 | 用户点「允许一次」，任务提交；Agent 用 `study_task_status` 轮询，「主视觉候选」卡显示 2/2 完成 |
| 10:29:22 | 用户选择候选 2，消息已写入会话，但 Host 进程同时退出（见下），turn 3 以 `interrupted` 结束 |
| 10:36:00 | 服务重启后，用户再次选择候选 2，turn 4 开始 |
| 10:36:15 / 10:36:24 | 两批套图（4 张 + 1 张）各触发一次原生审批，都批准 |
| 10:36:39 | Agent 调用 `study_request_review`，出现「设计成果与交付」卡，7 张设计都有印刷 PDF |
| 10:39:44 | 用户点「审核通过，交付」，Agent 汇总交付规格，并提示还需要排版的文字 |

截图：`~/Desktop/未命名文件夹/.playwright-mcp/shot-6.png`（方案卡出现后）、`shot-7.png`（审核交付后）。

**途中意外验证了服务重启和任务恢复**：

- Harness 和 mock 后端先后退出，原因是启动它们的后台终端被回收，不是 Harness 自身崩溃。之后改成用 `start-harness.sh`、`start-mock.sh` 后台常驻运行。
- 重启后刷新页面，会话、方案卡（已确认）和主视觉卡（2/2 完成）都从持久化事件和后端数据完整恢复。
- 被 `interrupted` 的回合，Harness 重启后**不会自动续跑**，需要用户重做最后一步。研学流程如果要求无人值守恢复，需要业务侧记录"待处理决策"，重启后由 Host 插件补发。
- 重启 mock 后端时，我一度漏传数据目录 `YX_DATA_DIR`，卡片立即显示"读取失败，会自动重试"，补上后自动恢复。说明卡片对后端暂时不可用的处理是正确的。
- 有一次浏览器 `POST /study/api/plan-confirm` 返回 405（`allow: GET, HEAD`），重试后正常，可能发生在 Host 退出前那段时间。原因没有确认。

**其他问题**：

- 我排查时用 curl 直接给该项目加了 1 行宣传海报，所以后端的物料是 7 行，不是 6 行。只影响 mock 数据。
- 自定义左栏还没有「新建对话」按钮，这次用 ⌥⌘N 新建的，需要补上。
- 模型在对话里有一句英文开场白（"I'll start by loading…"），研学预设的提示词要加上"始终使用中文"。

## 补充：右侧生成工作区 V2.0 — Agent Execution Canvas（2026-12-02 / 03）

**交付**：新插件 `plugins/study-execution-canvas/`（Host + Client），说明、注册方式、事件映射表见 `plugins/study-execution-canvas/README.md`。上游 Harness 源码改动 0；研学业务插件 0 改动（同一 tab key，优先级 -200 覆盖其视图，卸载即回退）。

**实现要点**
- 真实事件：Harness Session Projection `studyExecution`（纯折叠 `src/shared/fold.ts`），客户端 `useProjection` 读取；刷新、Harness 重启后由会话日志重放恢复（实测两次重启）。
- 工具清单：`ctx.tools.getAll(agent)`（会话真实可见工具，16 个）；历史上调用过但已下线的工具标「已下线」。
- 成果：dsh-image-gen 附件经 `uiConversation.imageUrl()`；旧研学任务经 `/study/api/tasks`（后端已下线该接口，显示「记录已不可用」）。
- 画布：React Flow 13.0.3（确定性列布局，不用 ELK）；动效用 CSS（未引入 Motion），支持减少动态效果。
- 质量检查：浏览器实际执行解码、PDF 可下载、比例比对；文字识别、安全区、主视觉一致性标「未检查」。
- 暂停 = 会话作用域 `conversation.cancel()`；恢复、重新生成、修改、审核 = 以用户消息交给 Agent。

**端到端实测**（会话「西溪湿地研学宣传设计」，模型 MiniMax-M2.7）
1. 建项目成功；`study_list_templates` 连续 3 次 `INVALID_TOOL_OUTPUT`。这是另一个 Agent 改写的研学插件的 bug：output schema 声明为数组，实际返回对象。画布显示「失败 + 重试 2」，阶段为「规划物料·执行失败」。
2. dsh-image-gen 默认 Google 通道缺密钥，Agent 换了 10 个通道，全部因缺凭据失败，没有产生费用。画布合并为一个「图像生成·失败 ×13」节点。
3. 用户配置 OpenAI 兼容通道后，按指定通道生成 2 张（gpt-image-2.6-flare，31.7 s 和 24.8 s）。画布实时显示：节点呼吸、失败组连向新调用的「重试」边、步骤条「正在重试」。
4. 浏览器质检 2/2 已执行：条幅比例不符（实际 1536×1024，要求约 2.33:1），是真实缺陷。
5. 成果展台点「审核通过」后，投影记录审核决定，「审核确认」和「交付归档」变为已完成；「质量检查」仍显示失败。
6. 暂停：Agent 执行中点「暂停」，这一轮以 `aborted` 结束，画布显示「已中断」和「恢复」按钮（Harness 重启后仍然恢复）。点「恢复」后 Agent 继续执行。
- 截图：`~/Desktop/未命名文件夹/.playwright-mcp/` 下的 canvas-live-1…6、canvas-gallery、canvas-inspector、canvas-narrow（400px）、canvas-full（最大化）、canvas-final-page。

**测试**：`npm test` 10 项（fold、阶段推导、图布局、脱敏、暂停恢复、失败合并），夹具是真实会话日志；`tsc --noEmit` 和构建都通过。性能：空闲 120fps；滚动工作区稳态 115–120fps，首次滚动有一次 92–625ms 的首帧（解码、首绘），无主线程长任务。

**评分（自评，按截图和实测）**：执行可视化真实性 23/25、工具与状态准确性 18/20、交互 13/15、视觉 12/15、响应式 9/10、动效 4/5、插件化与可维护性 4/5、性能 5/5，合计 **88**，未达 90。已做 3 轮修正：布局压缩、视口聚焦、失败合并与重试边、最大化、图片读取、暂停通路、路径脱敏。主要扣分点：
- 物料归类在没有模板时靠提示词别名和画幅推断。
- 质检只有 3 项真实检查。
- 文案没有走 Harness 的 locale 词典。
- 没有自动化的 Playwright 回归脚本，只做了人工驱动的截图检查。
- 「设计成果」页签计数目前按可下载项计算。

**未完成或阻塞**
- `study_list_templates` 输出 schema 不符（另一个 Agent 的插件，未改动）。
- dsh-image-gen 默认通道仍是 google，但用户只配置了 OpenAI 兼容通道。
- 右侧标签标题现在是对方插件改的「项目数据」。
- 生成工作区最大化不是浏览器原生全屏。

### 工具调用卡片视觉改版（2026-12-03 补充）

按参考图重做：暖奶油色渐变卡片、微缩立体工具图标（底座光晕 + 地面投影）、右上角 ×N 计数、状态丸与累计耗时同行、悬浮轻微抬升。图标目前用系统emoji 近似微缩立体效果；如需参考图那种定制 3D 插画图标，要用图像生成逐个产出资产（会产生费用），暂未做。截图 `tools-v2.png`、`tools-v3.png`。
