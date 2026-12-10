# 西溪湿地工作流第三轮修复与验证

分支 `task/cloud-wave2`。本轮增量修改基于工作区现有改动。本地验证共 144 项，142 项通过，2 项因沙箱禁止监听回环地址受阻。新增 12 项测试。两个 TypeScript 插件均通过类型检查和构建。验证使用本地样例、模拟服务和回放数据，无付费模型或生图调用。线上实例滚动、真实浏览器到网关的往返和付费业务流程仍待部署后验证。

## 各项结果

| 项目 | 根因与改动 | 新增测试 |
| --- | --- | --- |
| E1 质量门 | 日期与名称直接包含匹配，包计划省略逐文件校验条件；失败计数原先只有文字提醒。日期与名称统一忽略空白，接受括号前主名、由明确标点分开的至少四字完整片段。数值保留数字边界。包计划正文从校验器与目录生成章节同义词、最低字数、必用事实、占位与待填规则、适用行业规则及日期提醒。默认人工确认模式下，同文件连续两次打回后再次提交会请求真实审批。 | **4**。自然日期和主名通过、缺失和错年份被拦；持久计数跨写法及选包、通过后清零；模型可见包计划；再次提交的审批只影响该文件。 |
| E2 实时审批 | 原有时间线只记录决策，真正的决定权属于会话内存中的请求。采用方案 b，画布直接订阅和答复宿主的同一请求。紧凑布局和其他画布页签也能处理。 | **1**。一次性答复、会话隔离、请求替换和撤回。另做 DOM 点击验证。 |
| E3 断流 | 原生成指示无法提示用户处理连接断开或长期静默。画布顶部订阅宿主连接状态，断线或重连时提示刷新。连接仍显示正常时，执行序号和流式正文连续 90 秒不变也会提示。采样间隔 5 秒，忽略计时器和正常等待人工输入的时间。界面承诺的恢复范围为已保存内容。 | **1**。断线、空闲、内容增长和静默超时。 |
| E4 行话 | 原聊天补丁只移除模型调用标记。追加数值版本赋值、已知的分步写入解说、独立的“正在准备调用”占位行三组显示过滤。把“避免整批被拒”的处理限定到实证句式，保留正常送审建议。 | **3**。每条规则均含移除样例与保留样例。 |
| E5 审批条目 | 原时间线把问题、结果、时长都放进同一选中工具按钮。历史条目现在是只读列表项，标题、问题、结果和耗时分别呈现。实时条目中只有“允许一次”和“拒绝”承担决策。 | **1**。回放同一条审批的提出与决定，核对字段、结果和耗时。 |
| E6 项目对话 | 项目详情没有调用已有的项目会话导航。详情按钮读取项目映射，按原有最近优先顺序排除已删除和子会话，交给同一个 openProject 跳转或预填新对话。映射读取失败会显示错误，允许重试。 | **1**。有效主会话、删除记录和空映射。另做详情按钮 DOM 点击验证。 |
| E7 重复调用 | 证据只有工具名和次数，不能推出四次参数一致。模型按文件探测或重试可增加调用数。地图客户端此前每次都访问代理。现在对地点和周边查询按完整请求体缓存成功响应，每个客户端最多 64 项，保留 120 秒；路线继续查询实时路况。工作流技能同时提示复用不变的包计划和地图结果。 | **1**。相同地点命中，更换城市重查，查询失败后可重试。 |

### E1 的生产归因边界

原源码按团单内的文件 key 累计，每次质量检查失败先写入 trip.json，再抛错。同一份文件改写、改为另一种质量问题、切到另一个包，都不会清零；该文件通过才清零。错误发生在识别文件或进入质量检查之前，以及外部手册工具的 JSON 校验失败，均不会增加这个计数。原提示位于全部问题之后，且模型可以忽略它继续提交。现在连续失败提示位于报错开头，下一次提交走宿主审批，写作技能也要求第二次失败即向用户说明。

工作区原有的 `plugins/study-trip-workflow/dsh-study-trip-workflow-0.2.0.tgz` 中，`package/src/trips.js` 没有 `gateFailures`。本轮用当前源码另行打包到临时目录，并逐字节核对包内的 gates、trips、index、map 和工作流技能。部署时应重新从本次源码打包。同版本号不能证明旧包有计数功能。生产证据缺少每次调用的团单编号、文件 key、失败阶段及已部署包摘要，无法将八次提交全部归入同一个计数序列。

### E2 的审批链路与恢复

1. 工具的 pre-execute 钩子要求人工确认。Host 的 user-approval 服务写入 `approval/asked` 日志，同时发出会话作用域的 `approval/request` waterfall。
2. ui-chat 和 ui-tool 渲染聊天和工具过程。交互卡由 **ui-approval** 注册在 **conversation.composer**。它用 `uiSession.registerPendingInteraction` 发布 `PendingApproval`。正常连接时，卡片调用该对象的 `answer('allowed-once' | 'rejected')`。
3. 浏览器的 Remote Events 处理器等待决定，使用 `connection.rpc.call('/api', '$events/result', …)` 回传 clientId、eventId 和 outcome。网关按实时 eventId 与投递对象结算一次，忽略已完成或已撤回投递的迟到答复；Host 写入 `approval/decided`。
4. 只重载页面时，只要 Host 的请求仍存活，网关就能向新接入的应答客户端重新投递。实例进程重启会丢失内存中的 waterfall 与 pendingRemoteEvents；回放日志只能还原历史。生产截图的“允许一次”来自已有 decidedAt 的历史分支，说明这条记录已经答复过，不能仅据此认定当时另有同一条活审批。
5. 画布使用公开的 `uiSession.pendingInteractions`，仅显示当前会话可答复的请求。点击时再次核对对象身份和 answerable，直接结算聊天卡使用的同一个对象。实例重启后，有中断记录的轮次可用“恢复”让 Agent 核对已完成操作、重新发起所需审批。恢复动作本身不批准任何操作。

依据文件位于 upstream/deepseek-harness/packages 下的 interaction/user-approval/src/index.ts、api/remotes/src/index.ts、api/gateway/src/index.ts、api/gateway/src/client/remote-events.ts、client/ui-session/src/client/index.ts，以及 client/ui-approval/src/client 的 index.ts、ApprovalPanel.tsx 和 contract/slots.ts。实际安装的 ui-session、ui-approval bundle 也含相同接口。

### E3 与 E7 的限制

宿主 InputBar 根据会话 running、草稿、steeringAvailable、发送状态以及 session/cancel 权限决定停止按钮的展示和可用状态。实例进程退出后，客户端无法向已退出的执行发送取消。此处保留宿主的停止机制，断流恢复提示位于执行画布内。90 秒阈值属于启发式提示，长时间无输出但仍在工作的工具也可能触发。

供应商匹配按企业当前数据、地区、学段、人数等条件查询，包计划读取最新文件进度并设置当前包。两者保留原有读取行为。地图缓存只减少相同请求的下游查询，未测量真实整轮的模型调用次数、耗时或积分变化。

## 验证记录

| 范围 | 通过 / 总数 | 类型检查与构建 |
| --- | ---: | --- |
| study-trip-workflow 全包 | 33 / 33 | JavaScript 包，无 tsc 脚本；源码打包核验通过 |
| study-execution-canvas 全包 | 35 / 35 | tsc --noEmit 和 build 通过 |
| study-material-design 全包 | 50 / 52 | tsc --noEmit 和 build 通过 |
| deploy/images/harness 全部 *.test.mjs | 24 / 24 | 实际安装的 ui-chat bundle 补丁通过语法和二次应用检查 |
| 合计 | **142 / 144** | **2 项环境受阻** |

物料包的两项都来自 tests/asset-register.test.ts，分别验证 multipart 上传后 completeMaterial，以及后端错误转 StudyApiError。两项均在本地 mock HTTP 服务监听 127.0.0.1 时得到 listen EPERM。沙箱外复跑的审批请求返回 approval request failed，未取得这两项的业务断言结果。

补充 DOM 冒烟使用本地 JSDOM 与模拟数据。在构建后的画布里点击“允许一次”，宿主真实 PendingApproval 类的 result 返回 allowed-once；撤回后按钮消失。在项目详情里两次点击“打开项目对话”，打开项目回调分别收到了最近有效会话 ID 和新建分支所需的 undefined。这两项未计入上表，也未连接生产网关。

## 本轮改动文件

| 范围 | 相对该目录的文件 |
| --- | --- |
| plugins/study-trip-workflow | src/gates.js、src/trips.js、src/index.js、src/map.js、skills/yanxue-trip-workflow/SKILL.md、test/workflow.test.mjs、test/plugin.test.mjs |
| plugins/study-execution-canvas | src/client/approval.ts、src/client/stream-watch.ts、src/client/conversation.tsx、src/client/index.tsx、src/client/ExecutionWorkspace.tsx、src/client/model.ts、src/client/panels.tsx、src/host/index.ts、tests/approval.test.ts、tests/model.test.ts、tests/stream-watch.test.ts |
| plugins/study-material-design | src/client/index.tsx、src/client/pages/index.tsx、src/client/pages/Projects.tsx、src/client/session-focus.ts、src/client/shell.tsx、tests/projects-account.test.ts |
| deploy/images/harness | patch-chat-text.mjs、patch-chat-text.test.mjs |
| docs/deploy | workflow-fixes-round3-20261210.md |
