# P15 团队协作 v1 地基：workspace 模型 + 成员/邀请 + 共享素材库

工作目录 /Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc（git，新分支 task/p15-workspace）。不动 upstream/。3180 可重启验证，汇报注明。

## 必读（动手前）
1. `docs/reports/COLLAB-ENTERPRISE-REFS.md` 全文——调研结论、数据模型、API 形状、角色权限矩阵、风险清单都已定型，**照它实施，不要重新发明**
2. study-mock 现有结构：server/src/{assets,templates}/routes.ts、store.ts，users/会话模型，workspace/overview 聚合端点
3. 前端 plugins/study-material-design 的 NAV 注册（团队协作/企业空间目前是 ComingSoon 占位）与 liquid glass 样式体系

## 许可证红线（严格遵守调研报告）
AGPL/BSL/EE 项目（Documenso/Immich/Plane/Twenty/Outline/AFFiNE 后端）**只参考设计不复制代码**；MIT/BSD/MPL（Canvix/Appwrite/Penpot/Wekan）可借鉴实现形状。不得在源码里留下复制痕迹。

## 本次范围（Phase 1 的前半）
### 1. 数据模型与迁移（study-mock，JSONL/Postgres 双驱动沿用现状）
- 新表：`workspace`、`workspace_member`（字段按报告 5.2；四角色 owner/admin/editor/viewer；status invited/active）
- 归属扩展：`project.workspaceId`、`asset.workspaceId`、`template.workspaceId`（可空，null=个人/历史；origin=seed 模板保持 null=官方公开）
- 首次登录自动创建个人 workspace 并回填现有 projects/assets/templates 的 workspaceId
- 匿名数据 adopt 策略：登录时把 anonKey/null 归属数据收进个人空间
- 索引按报告第 6 节建好
### 2. API（形状照搬报告 5.2，与现有 REST 风格一致）
- workspaces CRUD + members 列表/邀请/改角色/移除
- 邀请复用现有手机号验证码：invited + 一次性 token，登录后接受；接口限流；不引入邮件
- assets 按 workspaceId 过滤 + 共享到团队动作
- 跨空间访问一律 404（服务端强制，不靠前端隐藏）；跨用户 404 现有策略扩展为跨空间
### 3. 前端
- 「团队协作」页从占位变真实空间首页：成员头像组+邀请入口+角色徽标、共享素材/我的空间信息
- 素材中心卡片加「个人/团队」徽标与「共享到团队」动作（二次确认，说明影响范围）
- 企业空间页保持诚实：按 Phase 0 语义做成「企业版功能预览」页（成员/角色/共享库/配额列表+申请入口），不假装已上线
- 全部沿用 liquid glass 体系；加载/空/错误/权限四态齐全
### 4. 不做（明确出界）
实时协作/SSE、评论审核、团队模板库（下一期 P16）、配额、品牌注入、公开分享页

## 验证
- 双用户场景实测：用户 A 建空间邀请用户 B（手机号验证码登录两个测试账号），B 接受后看到共享素材，C（非成员）访问空间资源拿 404——playwright 或 API 级实测留证
- 迁移验证：老数据回填正确、匿名数据 adopt 正确
- 后端测试全过（含既有 P12 契约测试不回归）；typecheck/build
- playwright 截图：团队协作首页/成员管理/素材共享徽标/企业空间预览页
- 报告 harness-poc/P15-WORKSPACE-REPORT.md；task-update completed 汇报
