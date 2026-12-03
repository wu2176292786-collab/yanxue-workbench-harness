# Workspace V1.0 首页工作台升级（Mission Control）

工作目录 /Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc（git 仓库，分支 task/workspace-v1，**增量提交**——每完成一个阶段就 commit，防止大面积返工丢失）。禁止动 upstream/。

## 参考图（必须先仔细看）
- 高保真目标图：docs/design-refs/workspace-v1/hifi-target.png
- 架构分层图：docs/design-refs/workspace-v1/arch-diagram.png

## 产品定位
首页工作台 = Mission Control 跨项目指挥中心：看状态、发现任务、快速启动插件、恢复项目、看 Agent 动态、管日程。**禁止**在首页重建完整 Agent 对话/执行画布/工具详情/设计编辑器/项目管理——深度操作路由进对应工作空间。保留现有左栏/研学Agent/项目空间/已装插件全部功能。

## 布局（对照高保真图）
三栏：左导航 240-260px（现有）、中间弹性内容区、右侧动态区 320-380px，间距 20-24px，内容区响应式不设固定总宽。

模块（全部对照高保真图）：
1. **顶部品牌区**：全局搜索框+通知+头像+空间切换。搜索未实现就明确标注状态，禁止伪造结果
2. **欢迎区**：「你好，开启新的研学工作。」+ 副标题「用 AI 规划、设计与执行高质量的研学实践项目。」+ 右侧淡蓝山脉暖橙日出插画（背景辅助不干扰操作）。插画可 CSS/SVG 绘制或 image-gen 生成一张静态素材（后者只许一张，成本意识）
3. **工作概览**四卡：进行中项目/待我确认/Agent 执行中/今日已完成——真实统计，禁编造趋势
4. **快速创作**六入口：研学策划/物料设计/批量生成/研学手册/活动排期/更多工具——微缩 3D 质感图标（SVG/CSS 实现），从真实插件能力动态获取，未实现的明确置灰或隐藏
5. **继续工作**：我负责/团队项目/星标三 tab，项目行含封面/名称/日期/阶段/成员/状态/继续工作按钮——必须恢复已有 projectId+sessionId 不得新建，已完成项目显示「查看成果」
6. **今日待办**：真实业务任务（方案确认/清单确认/审核/交付），审批类必须进审批界面不得勾选绕过
7. **Agent 动态**：真实执行状态，点击进会话/画布，不展示未经后端确认的百分比和预计时间
8. **项目日程**：周/月历，研学活动日期/审核期限/交付期限，点击进项目

## 真实数据红线（最重要）
- 现有 study-mock 后端只有 projects/templates/assets/plans。**需要的聚合数据（待办/日程/统计/Agent动态）优先在 study-mock 扩展真实派生端点**——从项目日期、物料状态、审核状态派生，这是真实数据不是 mock
- Agent 执行状态从 harness 会话/执行画布的真实事件取
- 实在没有数据源的模块：诚实空态或明确标注，**严禁任何编造数字/趋势/百分比**
- 禁止 Mock 数据混入生产页面

## 视觉
Apple × Linear × Liquid Glass。Tokens：底 #EDF2F9、冰蓝 #8FB5E8、强调 #327FE5、卡片半透明冷白、主文 #182333、次文 #64748B、成功 #259A6D、等待 #E5A34A、失败 #D85C5C。标题 28-32px/模块 17-20px/正文 14px/辅助 12-13px。玻璃胶囊按钮，克制用玻璃特效，按钮全状态（hover/pressed/focused/disabled/loading）。**不擅自修改品牌 Logo**。与现有 liquid glass 体系（shell.css.ts/glass.css）融合而非另起炉灶——先读现有实现。动效 150-250ms、卡片上浮、支持 prefers-reduced-motion。

## 工程要求
- 先审计：现有技术栈/harness 扩展点/UI slots/路由注册/状态管理/API 与事件订阅/现有 tokens——写进报告第 1 节
- 组件化：WorkspacePage/WelcomeBanner/OverviewCards/QuickActionGrid/RecentProjects/TodoPanel/AgentActivityPanel/ProjectCalendar/Skeleton/EmptyState/ErrorState，数据请求与视觉分离
- 数据组件六态齐全：加载/空/失败/权限不足/过期/断线重连
- 响应式四档验证：1920×1080、1440×900、1280×800、1024×768，右侧空间不足时动态区下移或抽屉化，禁止横向溢出/文字重叠/按钮遮挡

## 实施顺序（按 spec，逐步 commit）
审计→范围与契约→tokens→静态结构→Workspace API→导航/快捷/会话恢复→Agent 实时事件→玻璃质感与动效→playwright 四档截图→对照高保真修缺陷

## 验收（100 分制，阈值 90）
高保真还原 25 / 信息架构 20 / 真实数据联调 25 / Liquid Glass 10 / 动效 5 / 响应式 10 / 组件化 5。**虚假数据、无效按钮、权限绕过、现有功能回归 = 硬性失败**。

## 交付
- 报告 harness-poc/WORKSPACE-V1-REPORT.md：审计结论、组件清单、接口联调记录、自评分数与扣分明细、未完成事项
- 截图 harness-poc/shots/workspace-v1/（四档分辨率 + 关键交互态）
- 3180 需要重启验证就重启，汇报注明；task-update completed 汇报
