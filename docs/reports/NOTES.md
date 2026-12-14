# Harness POC 工作笔记（给自己看的，最终报告另写）

## 环境
- Node 24.22.3 隔离安装：harness-poc/.tools/node-v24.22.3-darwin-arm64/bin（系统 node 24.15 不满足 ^24.22.3）
- 运行时：harness-poc/runtime（npm @deepseek-ai/dsh@0.2.3-alpha.3，安装脚本已 approve：dsh-subprocess-local, koffi, node-pty, protobufjs）
- DSH_HOME=harness-poc/dsh-home，profile `study`（从 web 模板创建）。用户自己的 ~/.dsh（web/superagent/headless profile，3080 端口在用）绝不碰。
- 上游源码：harness-poc/upstream/deepseek-harness @ 841f76d3c51966375ebed9b25512ebce4ac02079 = tag dsh-v0.2.3-alpha.3 = npm 0.2.3-alpha.3（2026-11-28）。pnpm install 在 shell 546976 后台跑。
- superagent 原型 @ 8c32a9dc5d72c033816c6a8110b37f40cf94fba4；ag-ui @ 497efca8（浅克隆）
- mock 研学后端：harness-poc/study-mock/server（rsync 自 主体/server，去掉 config.local.json，零密钥），端口 8896，DEFAULT_PROVIDER=mock，数据 study-mock/data，shell 5eded3。mock 生图验证通过（MPE+print.pdf 走真代码）。
- 用户授权：模型密钥由用户在 Web 设置页填；真实生图 ≤2 张，每次先问。

## 研学后端可复用接口（mock 下可用）
- GET /api/materials（26 种物料）；POST /api/generate {prompt, materialId, provider, textSpec?, deliveryMode?} → 202 taskId；GET /api/tasks/:id → task.state/outputs(imagePng, previewPng, printPdf...)
- POST /api/upscale；/api/projects CRUD；/api/projects/:id/materials；produce
- /api/plans/parse 和 materials/suggest 需要文本 LLM（MiniMax）→ mock 下 503。Harness 方案：由 DeepSeek Agent 自己抽取事实/推荐物料。

## Harness 扩展机制要点
- profile = 有序 bundle + cordis.patch.yml；bundle = package.json `dsh.bundle.patch`；外部插件 `dsh plugin --profile X add link:$PWD`
- 外部插件包：`dsh.client {platform:'web', inject:[...]}` + exports["./client"]（CJS 包在 window.__ModuleLoader__.load({id, factory}) 里，见 superagent tsdown.config.ts）
- Host 插件：`export const name/inject/apply`；superagent 用 `ctx.webServer.register({kind:'prefix', path, handler})` 自建 HTTP API（仅 loopback + same-origin），没用 typert Remote（Remote 需上游构建期代码生成 build:lib）
- 品牌：禁用 `ui-brand-official` 条目，注册 slot `sidebar.brand.mark` / `sidebar.brand.name` / `conversation.hero.brand.mark`；浏览器标题是构建期 DSH_CLIENT_TITLE（可能需改上游构建）
- 导航+页面：`sidebar.panellist`（list，id/order/label/locale + 图标组件）+ `main`（keyed，key=MainPanelId）
- 工具卡片：keyed slot `tool.call.toolview`，key=工具名；owner props ToolCallOwnerProps(callId, toolName, phase, block...)；`output.presentationMeta` 持久化卡片数据
- 业务节点：ConversationNodeDefinition + `conversation.chat.node` keyed renderer，需自定义 SessionEventMap 事件
- 人工确认：tools/pre-execute 返回 ask → ctx.approval；或 ask_user_question（user-questions）
- 工具：defineTool from @deepseek-ai/dsh-tools（parameters DSL，output.schema/render/presentationMeta，execute(args, exec)）；长任务 ctx.jobs.start
- 预设：@deepseek-ai/dsh-agent-preset 条目（superagent cordis.patch.yml 有完整示例），可去掉 shell/fs 工具做「非编程」预设

## 进度（插件编写）
- 插件源码：harness-poc/plugins/study-material-design（package.json, src/study-api.ts, src/index.ts host 已写）
- host：tools study_list_materials / study_confirm_plan / study_generate_designs(pre-execute ask 审批) / study_task_status / study_request_review；webServer prefix /study（api/* + files 代理）；skills.register
- 卡片确认 → POST /study/api/plan-confirm|kv-select|review → ctx.agents.get(sid).followup(createUserMessage({content,source:{kind:'user'}}))
- 右侧面板：ctx.sidebarRightTabs.register({id, kind, priority, title, guide:[{id, order, title, description, icon}]}) + slot 'sidebar.right.pane.tab' key=id（参考 ui-sidebar-files/src/client/index.ts、definition.tsx）
- 工具卡片：slot 'tool.call.toolview' key=工具名，props.phase==='result' 时 props.block.meta = presentationMeta
- React 19.3.1，web 已运行 dsh study --port 3180（shell 172121），token 见 /tmp/dsh-study.log
- [OK] 插件已 `dsh plugin --profile study add link:` 安装，bundle 自动加入 profile；dump-config 确认 preset-study 默认、品牌/终端/文件侧栏禁用。
- [OK] dsh study 启动（shell 8f8b9e，3180），浏览器 /study/api/materials 200（cookie 鉴权），sidebar.brand.name=研学实践宝，boot graph 含插件
- client 源码 src/client/index.tsx + ui.tsx；tsdown 构建 lib/index.js(esm) lib/client.js(cjs ModuleLoader 包装)
- [OK] 侧栏：研学实践宝品牌、研学项目、批量生成导航；首页 hero 品牌星标；登录按钮变品牌橙（token 覆盖生效）
- [OK] 批量生成页：条幅+胸牌 2 张 mock 生成成功，预览走 /study/files 代理，印刷 PDF 链接可用
- 待改进观察：首页 hero 文案「探索未至之境」/「预览版」、「默认工作区」、「标准模式」预设显示、侧栏「插件」「自动化任务」仍在 —— 需要后续 slot 覆盖或配置
- 用户暂不配置模型密钥 → 真实 Agent 调用留到最后

## TASK-06 bridge 设计（进行中）
- 包：harness-poc/plugins/study-agui-bridge（host only）
- 事件：ctx.on('session/event', (session, event)) event.type/data；turn/start{turn} turn/end{turn,reason} step/start{turn,step} tool/call{callId,name,arguments(string)} tool/result{message:{toolCallId,content,isError}, meta?}；ctx.on('agent/assistant-stream', ({agent, frame})) frame.type 'chunk' & frame.chunk.type 'text-delta' chunk.text
- 端点：POST /agui/run (RunAgentInput→SSE)，鉴权：route auth anonymous + config.bridgeToken Bearer（POC）
- 用 @ag-ui/core 的 schema 校验输出事件
- [OK] bridge 单测：translate 输出全部通过 @ag-ui/core/schemas EventSchemas 校验（2 tests pass）；文本/工具/中断/错误映射
- 发现：ctx.agents.get(id) 只返回已激活会话；要用 ctx.sessionController.resolveAgent(id) → {agent} | {error}（superagent sessions.ts:140），创建用 sessionController.create({sessionId, workspaceId, agentPreset})
- dsh 默认工作区建在 ~/Documents/deepseek-harness-default-workspace（写到用户 Documents，报告里提）
- dsh study 当前 shell a6b205，token 在 /tmp/dsh-study.log；bridge 已装，401 鉴权 OK，未激活会话返回 RUN_ERROR thread_not_active
- 会话 id 形如 session-<uuid>（目录名即 id）；基线会话 session-8cf92f64-44dd-4f5a-ae3e-5d2185a7882e 预设 standard（装插件前建的）
- [OK] 真实事件：curl POST /agui/run threadId=session-8cf92f64...（无模型）→ RUN_STARTED, STEP_STARTED, STEP_FINISHED, RUN_ERROR（/tmp/agui-run3.txt）。dsh shell a97539
- 小程序原型：harness-poc/miniprogram-agui（原生 JS，utils/sse.js 解析 wx.request enableChunked 分块；pages/index 显示事件）。Node 下按 3 字节切块喂解析器，真实桥事件 RUN_STARTED STEP_STARTED STEP_FINISHED RUN_ERROR 解析正确（/tmp/sse-test.mjs）
- [OK] TASK-06 微信开发者工具实测：cli auto --project miniprogram-agui --auto-port 9420；mp-automation/run.cjs 用 miniprogram-automator@0.12.1 驱动模拟器，wx.request enableChunked 收到真实桥事件 ["RUN_STARTED","STEP_STARTED","STEP_FINISHED","RUN_ERROR"]，状态「失败：本轮执行失败（error）」（因无模型密钥）
## 剩余：TASK-08 升级测试（0.2.3-alpha.2 vs alpha.3）、TASK-05/07 文档研究、真实 Agent（等密钥）、真实生图≤2（先问）、最终报告
- [OK] TASK-08：runtime-a2（npm 0.2.3-alpha.2）+ DSH_HOME dsh-home-a2，插件零改动 link 安装；启动 OK（3181）；/study/api/materials 200；boot graph 含插件 client；品牌 slot=研学实践宝；--dsw-alias-brand-primary=#ff9418；无 slot error；bridge 401 鉴权正常。插件对 alpha.2→alpha.3 均兼容，上游源码修改 0 处。

## 新任务（UI 复刻截图）：用户选「Harness 研学工作台」+「整个外壳都换成图里的样子」
- 截图：左栏(品牌雪山/研学实践宝/AI研学设计与运营平台；导航 工作台/研学Agent(选中)/研学项目/设计工作台/批量生成/模板中心/素材中心/团队协作/企业空间；已安装插件区 4 个带版本+绿点；更多插件；底部 DeepSeek Harness 卡)、顶栏(返回/项目名/进行中/分享/成员(5)/铃铛/头像 研学运营部)、页签(对话协同/任务计划/工具与资源/运行日志)、中左对话(项目摘要卡、用户气泡、分步进度清单①-④、输入框)、右侧生成工作区(6 步 stepper、批量生成全套研学物料(8项)卡+全屏预览/一键下载、AI设计策略面板、设计成果网格 8 项、底部生产进度 3/8 + 暂停生成)。浅色主题，品牌橙。
- 报告已写 harness-poc/REPORT.md；dsh study 运行中 shell a97539（端口 3180），mock 后端 shell 5eded3（8896）
- UI 复刻方案：shadow single slot `sidebar`（root, owner {collapsed,width,drawer,animating}）换整个左栏；`rightbar`（root, owner {width,viewportWidth,canShow}）换成生成工作区；`conversation.session.header`（single, session）换顶栏+页签；对话内用工具卡片（项目摘要卡/进度清单）。
- 导航 API：ctx.layout.selectPanel(id|null)（null=会话主区）、openRightbar(track, fullscreen)/closeRightbar；ctx.uiWorkspace.openSession(target)/openWorkspace(workspaceId)；ctx.theme.setTheme('light')
- 数据：host 维护「当前研学项目」（最近 confirm_plan 或 bind），GET /study/api/workspace → {project, materials, tasks, strategy}；写 JSON 状态文件
- 已改 host：状态文件 .workspace-state.json，路由 GET workspace / POST workspace-seed（演示用，无模型时真实建项目+生成）/ POST workspace-generate；confirm_plan/generate 工具写状态
- 已写 src/client/shell.css.ts（SHELL_CSS，作用域 [data-study-shell]，类 st-*）
- 待写 src/client/shell.tsx：StudySidebar(sidebar slot, priority 负数遮蔽)、StudyTopBar(conversation.session.header)、StudyWorkspace(rightbar)、占位页、任务计划/工具与资源/运行日志页；改 index.tsx 注册；PlanCard/GenerateCard 换成截图样式（摘要卡+①-④清单）；setTheme('light')
- 已写 src/client/shell.tsx（StudySidebar/StudyTopBar/StudyWorkspace/PlanPage/ToolsPage/LogPage/ComingSoon/PageTabs/Steps；ui.tsx 导出 api/fileUrl/Task/TERMINAL/STATE_TEXT）。待：host GET plugins 路由、index.tsx 注册、CSS 注入、PlanCard/GenerateCard 改样式、setTheme light、构建重启验证
- 已写 index.tsx 新注册（sidebar/conversation.session.header/rightbar priority -100 遮蔽；main 页 study-dashboard/projects/batch/plan/tools/log/占位；CSS 注入；setTheme light）；host 加 GET plugins
- [OK] 新外壳生效（zoom 0.39 模拟 1280 宽）：浅色主题、左栏（品牌/导航/已装插件真实 4 个/Harness 卡）、顶栏+页签。右侧 .st-work 已挂载但不可见（rightbar 未展开？）
- dsh study shell c970ea，token 见 /tmp/dsh-study.log
- rightbar 默认关闭：改为 StudyWorkspace 在 width<80 时调用注入的 openRightbar；宽度只能用户拖拽（setRightbar 是 layout store 内部 action，ILayout 未暴露）
- Devin 浏览器只有 500px 宽（zoom 不改 innerWidth，Harness 判定窄屏→rightbar canShow=false）。改用 playwright MCP（browser_resize 1440x900, browser_navigate, browser_take_screenshot）做宽屏验证。dsh study shell 452063
- [OK] playwright 1440x860 截图 /Users/wuliang/Desktop/未命名文件夹/.playwright-mcp/shot-1.png（只能存这个目录）：左栏+顶栏+页签与图一致，默认预设=研学设计助手。问题：右侧工作区未展开；我们的左栏去掉了会话列表（无法切换历史会话）
- rightbarCol 宽 0：openRightbar 后仍 0，怀疑首页无会话时不显示。下一步：左栏加「最近对话」（ctx.sessions 列表 + ctx.uiWorkspace.openSession），打开会话后再看右栏
- 会话列表：ctx.sessions.list 是 ObservableSnapshot<SessionListState>{ids, byId: Record<id, SessionSummary>, phase}；打开 ctx.uiWorkspace.openSession(id)（inject 'sessions','uiWorkspace'）。计划左栏加「最近对话」最多 5 条
- 已加左栏「最近对话」（hooks.sessionList + openSession），已构建；需重启 dsh（shell 452063）后用 playwright 验证打开会话后右栏
- 最近对话可点击打开会话（标题变化确认），但右栏列宽仍 0 → 加 data-w/data-can 调试
- 客户端 HMR 生效（重建 lib/client.js 后刷新即可，无需重启 host）。rightbar owner width=648 canShow=true 但列宽 0 = 未 shown → 改为挂载时调用一次 openRightbar
- openRightbar 无效；改用 ctx.sidebarRight.isExpanded()/toggleExpanded()（见 ui-sidebar-files index.ts）
- 遮蔽 rightbar 会让 sidebarRight 报 "no session surface is mounted" → 改方案：不遮蔽 rightbar；StudyWorkspace 注册为右侧栏标签页（sidebar.right.pane.tab key=TAB_ID, kind study-project），由顶栏（会话作用域）挂载时 ctx.sidebarRight.openTab(TAB_KIND) + toggleExpanded()
- 已改：rightbar 不再遮蔽；StudyWorkspace 注册为 sidebar.right.pane.tab（标题「生成工作区」）；StudyTopBar 挂载时调用注入的 openWorkspace（openTab+toggleExpanded）。已构建，待 playwright 刷新验证
- [OK] shot-2.png：三栏布局成型（左栏/对话+顶栏页签/右侧生成工作区标签页）。待修：顶栏标题被挤没（容器窄），之后点「用示例项目体验」+ 生成看网格
- [OK] 示例项目已建（真实后端），8 项 mock 生成提交中；顶栏 st-lbl 容器查询已加。下一步：等 30s 截图 shot-3，再改对话内卡片样式（PlanCard 摘要卡/进度清单）并更新 REPORT
- [OK] shot-3.png：右侧工作区真实数据 8 项 mock 成品+状态、策略面板、步骤条。改：.st-work 容器查询窄屏单列
- [OK] shot-4.png 完成，REPORT.md 已补「按设计稿重做研学外壳」一节
## 用户反馈（2）：右侧步骤条重叠（横向滚动条压住）；左栏替换后丢了「设置」入口→无法配模型；需要 OpenAI 兼容格式自定义模型
- 原生「设置→模型」支持「添加模型提供商 → 自定义模型 API」（OpenAI/Anthropic/Gemini 兼容，llm-pi-ai 已在 profile 里）。只需在我们的左栏加「设置」入口
- Harness 的设置按钮来自 ui-settings 注册到 'sidebar.settings' slot（ui-sidebar SidebarRoot 渲染）。我们左栏要找打开设置的 API（ui-settings src/client/index.ts）
- 设置面板由 ui-settings-general 注册在 'sidebar.settings'（ui-sidebar 拥有），我们遮蔽 sidebar 后丢失。快捷键命令 id 'settings.open'（web mac: Cmd+Alt+,）。查 ctx.shortcuts 能否按 id 执行
- 方案：左栏「设置」按钮 → 撤销我们的 sidebar 遮蔽（恢复原生侧栏，含设置），再 ctx.shortcuts.invoke('settings.open', {region:'page', modal:null, target:null})；原生侧栏 panellist 加「返回研学导航」重新遮蔽
- Shortcuts 服务没有公开 invoke；打开设置 = 恢复原生侧栏后由用户点原生「设置」，并尝试派发 Cmd/Ctrl+Alt+Comma 键盘事件
- 已改：左栏「设置与模型」按钮（撤销遮蔽+派发快捷键）、原生侧栏 panellist「返回研学导航」(main key study-back 恢复)；步骤条 flex-wrap + flex:none 修重叠。已构建，待 playwright 验证
- [OK] 「设置与模型」按钮打开原生设置（shot-5）；模型页有「添加模型提供商」→「第三方模型提供商 / 自定义模型 API」（OpenAI 兼容）。未保存任何改动
- [OK] 「返回研学导航」恢复研学左栏；步骤条 flex-wrap 后无横向溢出（高 80px 两行）

## M1 后端再同步（2026-12-02 10:0x）
- diff -rq study-mock/server vs 主体/server：仅 app.ts、projects/store.ts、templates/model.ts、templates/seed.ts、test/pg-store|projects.test 落后于主体新增的「DELETE /api/projects/:id + store.deleteProject + 删项目测试」；study-mock 无独立本地改动、无 mock-only 文件
- rsync src/test/migrations/API.md（排除 config.local.json、data、node_modules、.env）；study-mock 仍零密钥（无 config.local.json/.env），mock 生图仍走真代码
- 测试：306 项 289 过 2 败 15 跳过；agent「503 when brain not configured」实际代码按 LEGACY-AGENT-V1 设计返回 404（测试过时，主体同样）；material-registry-contract 找 ../miniprogram（mock 布局没有该目录，主体有）
- 插件 /study 代理原来是写死路由表 → 新增 PASSTHROUGH_PREFIX 兜底：/study/api/{templates,assets,projects,upscale}/* 原样转发（method/query/body/content-type，body 上限 32MB），已构建
- 重启 mock 8896（tsx src/index.ts，DEFAULT_PROVIDER=mock）与 dsh 3180；curl（需 Bearer cookie + Origin 头）验证 templates/assets/projects(含 archive/unarchive/DELETE)/upscale 全部 200/202/404，/study/files 预览 200
## 用户已配好模型（OpenAI 兼容/自定义）→ 开始真实 Agent 端到端：新会话发方案 → confirm_plan 卡 → 确认 → generate 审批 → KV 选择 → 套图 → review
- 模型已选好（会话「Greeting」是用户测试）。我们左栏缺「新建对话」按钮（待加）；临时用 ⌥⌘N 快捷键新建会话
- ⌥⌘N 新会话成功，预设=研学设计助手。console 有 errors（待查 .playwright-mcp/console-2026-12-02T10-20-42-849Z.log）。下一步在 composer 输入方案并发送
- 问题：/study/api/workspace 返回 500（排查中）
- workspace 500 为瞬时（curl 正常）。下一步：browser_type target '[contenteditable=true]' 输入方案 + Enter
- 10:21 已在新会话（研学设计助手）发送方案消息「2026 冬季滑雪研学实践营…崇礼实验小学…120人…」。下一步等 Agent 回复，看是否调用 study_list_materials / study_confirm_plan，截图 shot-6
- [OK] 真实 Agent（用户配的 MiniMax-M2.7，OpenAI 兼容）调用了 study_confirm_plan：右侧工作区切到新项目「2026 冬季滑雪研学实践营」6 项，步骤到「生成设计」；shot-6.png。下一步：在对话里找 PlanCard（[data-study-card]）点「确认方案和物料」
- PlanCard 元素存在但 innerText 为空（可能在折叠的工作步骤组里）。下一步：展开工作步骤再点确认
- 无障碍树找不到「确认方案和物料」按钮（卡片可能已显示「已确认」或状态 loading）。查 PlanCard 状态：GET /study/api/project?id=<新项目> materials 数
- 新项目 p_080b556b047d4c558894，会话 session-766d7923-60c0-4f39-9849-737165fc32fb，materials=0（未确认）
- PlanCard 真实数据渲染 OK（6 项物料、事实字段）；点「确认方案和物料」→「请求失败（405）」排查中
- curl POST /study/api/plan-confirm 路由正常（400 校验）；405 可能来自后端 addMaterials，复现中
- 注意：我用 curl 直接给 p_080b556b047d4c558894 加了 1 行 poster（排查时误操作，mock 后端）→ PlanCard 刷新后会判为「已确认」
- 带 origin 的 curl 正常走到后端（404 dummy 项目）。405 仍未定位：下一步在 playwright 里看网络请求 browser_network_requests
- 浏览器 POST /study/api/plan-confirm → 405（同路由 curl 正常）。查 playwright 请求 128 的请求头（browser_network_request），怀疑 Harness 对浏览器 POST 的 CSRF/fetch-site 校验或 webServer 只放 GET
- 405 响应头 allow: GET, HEAD → 请求被 SPA/未匹配处理器接走，没到我们的 prefix 路由。用 curl 加 sec-fetch-* / referer 头复现
- curl 加各种浏览器头都正常(400)。怀疑：playwright 浏览器的 cookie 属于旧 Peer/或请求在路由注册重载期间（HMR）落空。下一步：在页面里再 fetch 一次 plan-confirm 看状态
- 页面内 fetch POST plan-confirm 现在 400（正常），405 为瞬时（原因未明，可能路由重载窗口）。重试点击确认
- [OK] 10:25 点击 PlanCard「确认方案和物料」成功：卡片显示「已确认，物料清单已保存到项目，AI 正在继续」→ followup 给 Agent。下一步：等 Agent 调 study_generate_designs → 出现原生审批 → 批准（provider=mock，0 费用）→ GenerateCard 选 KV → 套图 → review
- 10:26 Agent 发起原生审批（按钮：拒绝 / 允许一次）。下一步：核对审批内容是 study_generate_designs 后点「允许一次」（mock 0 费用）
- 审批内容：「将生成 2 张设计图（生图服务：mock），可能产生生图费用」→ 点允许一次
- 10:27 已批准生图；现在有 2 张 study 卡（innerText 空，可能在折叠区）。下一步：textContent 读第 2 张（GenerateCard），选主视觉
- [OK] 10:28 GenerateCard「主视觉候选 2/2 完成 · mock」2 张缩略图 + 选择按钮；工作区「设计成果(1) 待生成(5) 生产进度 1/6」。下一步：点「选择候选 2」→ Agent 套图（审批循环）
- 10:31 选中候选 2（卡片显示「已选择」），但 2 分钟内 Agent 没继续（无新审批/卡片）。查 console 和对话尾部
- !! 3180 连接被拒：Harness 进程挂了/重启中。查 /tmp/dsh-study.log
- 10:31 Harness 进程已不存在。/tmp/dsh-study.log 05:26(本地) 被重写为新 token（进程曾自重启）。查 dsh-home 日志找退出原因
- 原因：我的后台 shell 全部已失效（随会话回收），Harness 随之退出。新增 harness-poc/start-harness.sh，nohup 方式常驻
- 10:35 两个服务都用 nohup 脚本重启：start-harness.sh（3180，日志 /tmp/dsh-study.log）、start-mock.sh（8896，/tmp/study-mock.log）。mock 只配 mock provider。下一步：浏览器用新 token 重进，打开会话「2026冬季滑雪研学实践营方案」，重新选主视觉继续
- 重启后恢复测试发现 2 个问题：(1) PlanCard 回到「待你确认」(物料已入库)；(2) GenerateCard 显示 t_2c3b87312bd64feb8ef2 读取失败「会自动重试」。排查
- 根因：重启 mock 时漏了 YX_DATA_DIR=study-mock/data（读到空的 server/data）。已修 start-mock.sh 并重启；同时 unset 各生图 key 防止误连付费服务
- [OK] 重启恢复：两个服务重启 + 页面刷新后，会话从 Harness 持久化事件恢复，PlanCard=已确认、KV 卡 2/2 完成（数据来自后端）。
- [发现] 宕机期间点的「选择候选 2」丢失（选择只在前端状态 + followup，Host 不在时没有持久化/报错提示）→ 改造项：选择要先落业务后端再通知 Agent，失败要提示
- 10:37 重新点「选择候选 2」，进入审批循环
- [OK] 10:39 选 KV 后 Agent 自动套图：审批「4 张 mock」→ 允许，「1 张 mock」→ 允许；出现 2 张进度卡(4/4,1/1 完成) + ReviewCard「设计成果与交付 待你审核 共 7 张」。下一步：ReviewCard 点通过交付，截图 shot-7，导出会话工具调用记录
- 10:41 点 ReviewCard「审核通过，交付」→ 顶栏项目状态变「已完成」。核对后端 + 截图
- [发现] 审核通过后后端项目仍 status=active、物料行 pending：study_generate_designs 走 /api/generate 独立任务，没有绑定项目物料行；kv-select/review 只通知 Agent，不落业务库。顶栏「已完成」是按任务数算的。→ 写入报告未完成项
- 更正：10:29:22 第一次 KV 选择已写入会话（inbox → turn 3 start），但 Host 同时退出，turn 3 以 interrupted 结束；重启后 Harness 不会自动续跑被中断的 turn，需用户重新操作（10:36 第二次选择 → turn 4 正常）。会话事件本身无丢失。
- 证据：会话 session-766d7923… 解压 → /tmp/s766.jsonl；工具调用 study_list_materials→confirm_plan→generate(审批 allowed-once ×3)→task_status→request_review；模型 provider minimax-cn / MiniMax-M2.7

## V2.0 任务：右侧「生成工作区」→ Agent Execution Canvas（新插件 study-execution-canvas）
- 开始审计：现有 rightbar 实现、客户端如何拿会话事件、插件客户端打包方式（能否引入 @xyflow/react / motion）
- 审计结论：
  - 右侧栏 slot `sidebar.right.pane.tab` 是 session scope，组件拿到 `useProjection(key)`、`sessionId`、`useSession`
  - 官方状态同步机制 = Session Projection（ctx.sessionProjections.register，pure fold + wire view，刷新/重启后由日志重放或检查点恢复）→ 用它做 ExecutionEvent 归并，不另建事件总线
  - 事件形状：tool/call{callId,name,arguments}、tool/result{message.isError,toolCallId,content, meta=presentationMeta}、approval/asked{id,toolName,callId,reason}、approval/decided{id,outcome}、turn/start|end{reason.kind}
  - 后端任务记录含 request.userPrompt（Agent 原始）/assembledPrompt（MPE 优化后）/routing.hits（命中规则+原因）/size/providerNote/moderation → 提示词对比与生图详情用真实数据
  - 工具清单：ctx.tools.getAll(agent) 取会话真实可见工具
  - 取消：客户端 Session.cancel()（原生停止）；恢复 = followup「继续」
  - 依赖：@xyflow/react 13.0.3（2026-11-23）、zod 4.6.6（与 Harness 同版本）；动效用 CSS（不引 motion，减少依赖）
- 新插件 plugins/study-execution-canvas；右侧 tab 以同 key 高优先级覆盖 study-material-design 的旧视图（旧插件不改，卸载新插件即回退）
- study-execution-canvas 已实现：shared/fold.ts（纯折叠，6 个单测通过，用真实会话日志做夹具）、host 投影 studyExecution + /study-canvas/tools|followup、client 画布（React Flow 13.0.3，lucide 走 ESM 树摇；client.js 370KB/114KB gz）。tsc 通过。下一步：dsh plugin add link 安装到 study profile 并重启

## P3（2026-12-02）：生图管线下线，全部改走 dsh-image-gen
- 决策：自建生图/任务/套图/超分/提示词/审核/agent/workflow 全部删除；后端只保留数据域（认证/项目/模板/素材/方案解析）。
- 模板重新定义：template = 生成配方 + 提示词模板；`POST /api/templates/:id/fill` 同步返回 `promptPackage`（含物料尺寸、负面词、画幅建议、imageGenArgs），不建任务、不扣费。
- 插件工具收窄为：study_list_materials / study_list_templates / study_fill_template / study_create_project / study_list_projects / study_get_project / study_list_assets；旧四件套删除。
- 前端删除设计工作台、批量生成、图片工具页；模板中心展示提示词包（复制 / 回到对话）；项目页只读物料清单。
- 验证：后端 70 pass / 0 fail（6 个 DB 测试 skip）；插件 typecheck+build 通过；3180 五个页面 Playwright 截图无 console error；旧端点全部 404；fill curl 端到端通过。
- 报告：`PIPELINE-DROP-REPORT.md`。遗留：生成结果不回写项目物料；agui-bridge / execution-canvas 仍有旧工具名映射（无害待清理）。

## P2：dsh-image-gen 安装 + 研学主题适配（2026-12-02 10:2x）
- 安装：`dsh plugin --profile study add dsh-image-gen@latest` 首解到 0.12.4，显式升级 **0.12.5**；bundle 自动加入 profile；pnpm 在 `pnpm-workspace.yaml` 记了 `minimumReleaseAgeExclude: [dsh-image-gen@0.12.5]`。安装体积约 36MB，client.js 4.99MB。
- 启动：3180 重启后无 slot error / 无 console error / 无 4xx。设置 → Plugins → dsh-image-gen 的「Image Generation」卡完整；默认所有 provider `Not configured`，未做付费生成。
- 入口：插件默认隐藏输入栏入口。在设置 Interface 勾选「Show the image model pill and Image Studio button」后，会话输入栏出现 Gemini pill + Open Image Studio；右侧栏 Image Studio（Gallery/Studio/Inspiration/Favorites）可用。
- 主题：它吃 --dsw-alias-*（brand-primary 自动橙），但自有一层 --ig-blue / --inspiration-blue=#2f64f5，以及写死蓝色渐变按钮/软蓝底。已在 `src/client/shell.css.ts` 新增 `IMAGEGEN_CSS` 覆盖（index.tsx 注入），不改 host、不 fork。tldraw 画布内部保持原样（功能优先）。
- 截图：`shots/imagegen/before-*.png` / `after-*.png`（1440×900）。报告：`IMAGEGEN-ADAPT-REPORT.md`。
- 注意：P3 已把 host 收窄为数据工具并用 `study:image-routing` 统一路由到 image-gen；本任务未改 host。
- 10:05 发现另一个 Agent 并行在 harness-poc 工作（study-manual 插件、MANUAL-POC-REPORT.md、给 study profile 装 dsh-image-gen，持有 package.json.lock，3180 已停）。用户选择：等它装完再共用 study profile。
- 10:10 锁释放（对方已装好 dsh-image-gen 0.12.5，3180 未运行）。已 dsh plugin add link study-execution-canvas，用 start-harness.sh 启动 3180
- !! 10:30 另一 Agent 已把 study-material-design 改成「P3 数据层」：删除 study_confirm_plan/generate_designs/task_status/request_review；生图改由 dsh-image-gen（generate_image/generate_images/edit_image，provider=google，真实付费）；新增 study_create_project/list_templates/fill_template/list_projects/get_project/list_assets、study-manual 的 study_generate_manual。右侧 tab 同 key，标题改「项目数据」。8896 mock 后端也被它停/重启中。
- → 画布改为通用：fold 记录 refs（templateId/projectId/size…）与 artifacts（dsh-image-gen 的 attachment 元数据）；阶段按工具→阶段映射；图片经客户端 Session.readAttachment 读取
- 10:50 画布改通用版完成（artifacts 统一：研学任务 + dsh-image-gen 附件；附件经 Session.readAttachment 读成 blob URL；成果展台加「审核通过/退回修改」，发与审核卡相同文案，投影记录决定）。7 测通过，构建通过。8896 数据后端又停了（对方改成 yanxue-data-server，无生图），用其 start-mock.sh 拉起
- 11:00 用户允许真实生图最多 2 张（dsh-image-gen / Gemini）。新会话跑：海报 + 条幅
- 19:22 已发送春季西溪湿地方案（只要海报+条幅 2 张）
- 实时：study_list_templates 连续 3 次 INVALID_TOOL_OUTPUT（对方插件 output schema=array 但返回 {total,templates}）；画布正确显示失败+重试 2 次，阶段「规划物料·执行失败」。canvas-live-1.png
- 实时：generate_image 默认通道 google 缺密钥，Agent 换 xai/openai/zhipu 等多通道均因缺凭据失败（0 费用）。Agent 最终如实说明并请用户去设置图像生成通道。画布同时暴露问题：同列重试连线太乱 → 改为失败尝试合并节点
- 修：项目读取改 /study/api/projects/:id；失败尝试合并为「图像生成·失败 ×N」节点（列间 retry 边）；时间线失败项不重复错误；全屏改为工作区内最大化（Esc 退出；无头浏览器原生 fullscreen 被拒）。窄 400px：无横向溢出、按钮变图标、双栏变单栏、步骤条横向滚动 → canvas-narrow.png；最大化 canvas-full.png
- 阻塞：dsh-image-gen 所有通道无凭据 → 需用户在 设置→插件→图像生成 配置（如 Gemini key）
- 20:13 用户已配生图通道；同一对话发「继续出图，2 张，失败就停」
- 用户配置的是 OpenAI 兼容通道（creative.tokenfree.dev，gpt-image-2.6-*，密钥存凭据库），默认 provider 仍是 google → 默认通道失败。改为明确指定 openai-compat
- 20:15 实时：openai-compat 生图进行中，画布节点呼吸、失败组→当前调用『重试』边、步骤条「生成设计·正在重试」→ canvas-live-5.png
- 20:17 2 张图生成成功（2 个 artifact 节点），但画布图片未显示：readAttachment 读不到 → 排查
- 20:19 [OK] 2 张真实出图（openai-compat/gpt-image-2.6-flare，31.7s + 24.8s），画布显示缩略图；浏览器质检 2/2 已执行→失败（比例与请求不符，真实缺陷）；审核确认=等待人工。canvas-live-6.png。下一步：无模板时按提示词/画幅推断物料；在成果展台点审核通过做闭环
- 20:21 [OK] 成果展台点「审核通过」→ followup → 投影记录 review=approve → 审核确认/交付归档=已完成；质量检查保持「执行失败」（自动检查发现比例不符，人工仍通过）。物料归类：条幅图片按提示词别名未命中、海报命中
- 20:22 暂停：改走 sessions.scope(id).get('conversation').cancel()（与输入框停止按钮同一路径），实测已中断；turn/end reason=aborted 之前被当成失败 → fold 映射为暂停（stateVersion 3），重启 Harness
- 20:24 [OK] 重启后投影回放显示「已中断」+恢复按钮；点恢复→followup→实时=true→Agent 继续读项目。暂停/恢复闭环通过
- 20:27 报告已补 V2.0 章节；自评 88 未达 90
- 20:47 [OK] 工具调用卡片改版：暖奶油底+渐变、微缩立体图标（emoji+底座+地面阴影）、×N 计数徽章、状态丸+同行累计耗时、悬浮微抬升。截图 tools-v2/v3.png

## P5（2026-12-02 21:0x）：模板 handoff 注入 + 画廊缩略图 404
- 修复 1：宿主公开 draft API = `ctx.conversation.input.for(scope).setDraft(text)`（SessionInputResolver）+ `input.notify/focus`；新会话走 `uiWorkspace.startSession({prompt, whenDraftExists})`。当前会话 id 由 `conversation.session.header` 标准属性 sessionId 记到 `client/session-focus.ts`（左栏 openSession 也记），切页面不丢。
- 修复 2 根因：dsh-image-gen 0.12.5 按 `dsh-attachment@0.1.7-rc.2` 构建，`/thumb`、`/preview` 传 `{width,height,maxBytes}`；宿主 0.2.3-alpha.3 要 `maxImageBytes + imageTargetBytes` → `INVALID_ATTACHMENT_REF` 被插件 catch 成 404。直接在 Node 里调 `readRequestImageFile` 复现（legacy FAIL / fixed ok 26493B）。
- 修法：study-material-design host `ctx.inject(['attachments'])` 给 `readImageRequest` 装一次性字段翻译垫片，不改插件包；`/thumb`、`/preview` 均 200，画廊缩略图 213×320 实时渲染。
- 验证：typecheck/build 通过；3180 重启 boot 无 error；Playwright 当前会话 + 全新上下文 handoff 各一次；console error 0。证据 `shots/p5/`；报告 `P5-FIX-REPORT.md`。
- 观察：条幅模板服务端 imageGenArgs=21:9 但 prompt 正文写 4:1，后端配方的文案待统一。

## P6（2026-12-02 21:0x）：模板中心不能滚动（连带素材/项目）
- 根因：page-css 构建器把 `.study-page-host` 编译成 `[data-study-pages] .study-page-host`，但 PageFrame 根节点自己带 data-study-pages → 后代选择器永远不匹配，`height:100%/overflow-y:auto/padding` 全部失效。
- 修：`scripts/build-page-css.mjs` 对 `.study-page-host` 特判为 `[data-study-pages].study-page-host`；重跑 `node scripts/build-page-css.mjs` + typecheck/build。
- 验证：模板 1440×900 `1348/900` 滚到 448 底；素材 1440×600 `682/600` → 82；项目 `739/600` → 139；滚轮实测。证据 `shots/scroll-fix/`，报告 `P6-FIX-REPORT.md`。
- 3180 在构建后由宿主自动重启（PID 79803，PPID 1，detached），仍监听。
- 新增调研：`COLLAB-ENTERPRISE-REFS.md`（团队协作/企业空间 11 个开源参考 + v1 分期建议 + 许可红线）。
