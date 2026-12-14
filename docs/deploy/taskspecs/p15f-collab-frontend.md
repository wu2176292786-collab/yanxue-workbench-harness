# P15F 团队协作 v1 前端：空间首页 + 素材共享 + 企业空间预览（契约驱动开发）

你在 orca 分配的隔离 worktree 里工作（harness-poc 仓库的独立副本，基于 main）。**不要碰** /Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc 主工作树——另一个 worker 正在那里做后端。不要改 study-mock/ 任何文件。只做 plugins/study-material-design 的前端。

## 必读（动手前）
1. harness-poc/COLLAB-ENTERPRISE-REFS.md 第 5.2 节——**API 契约以此为准**，是冻结的（后端 worker 正在按它实现）。数据模型/角色矩阵/交互清单都在里面
2. 现有 liquid glass 样式体系：plugins/study-material-design/src/client/shell.tsx、shell.css.ts、pages/ 目录（模板中心/素材中心/项目空间是现成的范式）
3. docs/reports/WORKSPACE-V1-REPORT.md 的六态设计（加载/空/错误/权限/过期/断线）

## 范围（全部前端，后端未就绪用 fixture）
### 1. API 接缝层（最关键的设计决策）
新建 apiClient 模块：workspace/members/invites/share 的全部调用收口在一处，带 `USE_FIXTURE` 开关——fixture 模式返回按契约构造的演示数据（标注"演示数据"字样供开发期识别），false 时走真实 /api/workspaces 端点。**集成 worker 后续只需要翻开关**，这是本任务的交付核心。
### 2. 团队协作页（现在是 ComingSoon 占位）
空间首页：空间名称/plan 徽标、成员头像组+角色徽标（owner/admin/editor/viewer 四色区分）、邀请入口（手机号+角色选择的玻璃弹层）、「共享素材」「团队模板」两个 Tab（团队模板本期是诚实空态："下一期上线"）、成员列表（移除/改角色，二次确认）
### 3. 素材中心联动
素材卡加「个人/团队」徽标；卡片操作加「共享到团队」（二次确认弹层，文案如实说明"团队成员将能看到并使用此素材"）；已在团队的素材显示取消共享
### 4. 企业空间页
按 Phase 0 语义做诚实预览页：功能清单（成员角色/共享库/配额/品牌定制/审计）+"内测申请"入口（点击留资弹层或 mailto，明确标注未正式上线），不假装已可用
### 5. 设计质量
沿用 liquid glass  tokens；六态齐全；四角色视觉区分清晰；hover/pressed/focus/disabled/loading 全按钮态；响应式不溢出

## 验证（无后端条件下的诚实验证）
- typecheck/build 过；不引入新依赖除非必要
- fixture 模式下做组件级截图（可用 vite dev/独立渲染页/任何可行方式），证明视觉与交互落地；无法截图的如实说明
- 明确标注哪些验证必须等集成后做（真实 API/双账号/权限 404），写进报告"集成验收清单"章节——这将成为集成 worker 的验收依据
- 报告放仓库根 docs/reports/P15F-FRONTEND-REPORT.md；在自己的分支上提交，task-update completed 汇报分支名与 worktree 路径
