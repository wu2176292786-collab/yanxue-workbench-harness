# P15I 团队协作 v1 集成：合并双分支 + 关 fixture + 真实全链路验收

工作目录 /Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc（git，主工作树）。不动 upstream/。3180 可重启验证，汇报注明新 token。

## 现状
两路并行工作都已完成，等你集成：
- **后端**：分支 task/p15-workspace（在本仓库），workspace/member 模型+迁移 010+全部 API+跨空间 404，单测 86 pass/0 fail，三用户 smoke 15/15。读 docs/reports/P15-WORKSPACE-REPORT.md + P15-API-CONTRACT.md
- **前端**：分支 task/p15f-frontend（在 git worktree，可 git merge 直接合），apiClient fixture 接缝+团队协作页+素材共享+企业预览，15/15 交互断言。读 docs/reports/P15F-FRONTEND-REPORT.md（在 task/p15f-frontend 分支上）的「集成验收清单」

## 步骤
1. **合并**：main 先进到最新，依次合 task/p15-workspace 和 task/p15f-frontend。冲突逐个看懂再解（两边按理不重叠：后端没碰 plugins，前端没碰 study-mock；若出现意外冲突说明有越界，如实记录）。**所有工作必须提交**——上一个 worker 报了完工没提交，差点丢 86 个文件的改动，你不要重蹈覆辙
2. **关 fixture**：apiClient 的 USE_FIXTURE 翻 false（或按前端报告的运行时覆盖方式默认关闭），核实前端调的端点路径与后端实际挂载完全一致（逐端点比对 P15-API-CONTRACT.md，不一致的改齐并记录）
3. **宿主代理核对**：前端 worker 加了 workspaces|auth 的代理转发——核实与 harness 实际会话/凭据机制匹配，登录态能真实穿透到 8896
4. **构建重启**：npm run build 插件 + 重启 8896/3180（脚本 start-mock.sh/start-harness.sh）
5. **集成验收**（照前端报告的清单+以下必做项）：
   - 真实登录（手机号验证码测试账号）进团队协作页：看到真实空间而非 fixture 演示数据
   - 双账号全链路 playwright 或 API+UI 混合实测：A 建空间邀请 B→B 登录接受→B 看到共享素材→B 在 UI 上可见成员变化；viewer 角色做写操作被 403；非成员 C 访问空间资源 404
   - 素材共享/取消共享 UI 全流程；六态抽查；24 张参考截图的关键页面复查
   - 原有功能回归：工作台首页/模板中心/项目空间/研学 Agent 对话页无异常
   - study-mock 全量测试过
6. 合并后把 worktree 分支同步信息写清，git worktree 可保留

## 诚实红线
任何一项验收不过，如实报告不过，不许降级标准假装通过。PG 迁移未实测是已知限制，不算失败但要复述。报告 harness-poc/P15I-INTEGRATION-REPORT.md；task-update completed 汇报（含新 token）
