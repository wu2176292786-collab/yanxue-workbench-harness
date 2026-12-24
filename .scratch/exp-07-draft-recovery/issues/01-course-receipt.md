# 01: 保存回执与重复提交识别

**What to build:** 课程研发师再次提交同一批次时，能确认上次是否生效，并分清原保存版本与项目当前版本。

**Blocked by:** None (can start immediately)

**Status:** 本地已关闭，已合入 `task/exp-07-integration`。环境限制见[集成报告](../../../docs/plans/exp-07-integration-report.md)。

**所属任务**　[EXP-07 · 专家草稿保存与异常恢复](../README.md) · Q1、Q2、Q4、Q20

## 业务验收

- [x] 修改已有课、新增课、混合批次都使用同一判定。重放同一批次只生效一次，修改参数或依据版本不能借用旧回执。
- [x] 依据第 7 版保存为第 8 版后丢失响应，同事再保存第 9 版。重查原批次不覆盖同事的内容，只产生一次原批次修改和一次相应的成果状态变化。
- [x] 保留与实际保存一致的独立回执。超过最近 30 次变更后仍能核对新机制下的原保存结果。旧记录缺乏证据时不推断成功，不记录草稿全文。
- [x] 查询结果前复查所属范围、操作主体、项目与写权。拒绝跨项目、撤权、伪造批次、旧版新写、删除行程和把交通行改成课程。

## 三层验收

- [x] **专家工具**　分别重放已有课程与新增课程，只收到本岗位可见的结果。
- [x] **项目服务**　通过项目内容、版本和历史核实一次写入。模拟并发重复请求及同标识不同内容。
- [x] **工作台**　显示上次已保存、当前第 9 版及查看最新内容入口。无保存版本证据时不显示推测值。

[技术规格](../../../docs/plans/exp-07-draft-recovery.md) · [原始验收规则](../../../docs/deploy/taskspecs/exp-07-draft-recovery.md)

## 本地验证记录

基准 `3c68bcf`。课程工具携带 `courseDraft` 和 `courseProjectId`，服务端按项目与批次查找回执，复核当前权限、身份、作用域和包含依据版本的请求摘要。回执里的 `savedRevision` 指原保存版本，`revision` 指查询时的当前版本。JSONL 将回执和文档写入同一条记录，PostgreSQL 使用迁移 018 和一条带版本比较的写入语句。旧批次缺少独立证据时按原版本检查，未自动重试。

- `node --test study-mock/server/test/planning{,-stage-gate,-handbook,-suggestions,-transport}.test.mjs` 通过 58 项。包含并发重放、原第 8 版与当前第 9 版、成果过期、重启后第 40 版核对、同标识改载荷、跨项目标记及改写交通拒绝。
- `npm --prefix study-mock/server run build` 通过。离线 `node scripts/check.mjs --only plugins/study-planning --install` 通过 16 项，含插件 91 个用例、类型、构建与 Harness。
- 工作台用真实工具裁剪结果与 React 静态渲染验证版本和按钮。未做浏览器点击、PostgreSQL 实库、付费调用或部署。自动恢复及待核实交互由 02、03 跟进。

合入集成基准 `205780d` 后重跑 `node --test study-mock/server/test/planning*.test.mjs` 通过 103 项，`node --test study-mock/server/test/workspaces.test.mjs` 通过 8 项，包含冒用他人批次和降为只读后的权限拒绝。服务构建及 `node scripts/check.mjs --only plugins/study-planning` 12 项均通过。

## 集成核验

独立回执区分原保存版本与当前版本。第 7 版保存至第 8 版、同事再改至第 9 版后，重查不增加版本。不完整回执保留待核实状态。
