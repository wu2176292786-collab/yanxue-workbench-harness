# 04: 字段保护与自动保存

**What to build:** 老师修改课程时间后，专家仍可完善未受保护的学习目标。人工内容和影响行程的改动留给用户确认。

**Blocked by:** None (can start immediately)

**Status:** 本地已关闭，已合入 `task/exp-07-integration`。环境限制见[集成报告](../../../docs/plans/exp-07-integration-report.md)。

**所属任务**　[EXP-07 · 专家草稿保存与异常恢复](../README.md) · Q3、Q6、Q7、Q10、Q12、Q14

## 业务验收

- [x] 按字段识别人工改动。即使课程最初由专家创建，老师改过的字段也不能被专家覆盖。
- [x] 来源无法确认的旧字段默认保护，首次交由用户决定是否允许专家修改。不得根据课程创建来源放开整行。
- [x] 通过现有授权和校验后，允许自动保存新增草稿及未受保护的教学内容、目标与评价。已有课程的时间、时长、地点、资源需求始终先确认。
- [x] 受限项与可自动保存项混在同一批时，整批暂停并列明原因。已自动保存的改动有记录，不重复列为待采纳。

## 三层验收

- [x] **专家工具**　提交单独优化目标、调整时长及两者混合的请求，核对返回结果。
- [x] **项目服务**　按最新字段来源检验人工修改与旧数据保护，确认混合批次零写入。
- [x] **工作台**　清楚区分已保存记录和待确认改动，显示受保护的字段及理由。

[技术规格](../../../docs/plans/exp-07-draft-recovery.md) · [原始验收规则](../../../docs/deploy/taskspecs/exp-07-draft-recovery.md)

## 本地验证记录

基准 `3c68bcf`。项目服务按实际字段变化记来源，保留人工清空标记，未确认来源的旧字段暂停写入。沿用 01 的课程专家请求标记，普通助手原有调用不变。新增及允许自动保存的内容写入策划事件。课程卡展示人工修改、来源不明和需要确认的字段。

- `node --test --test-concurrency=1 study-mock/server/test/planning*.test.mjs` 通过 101 项，包括重启后人工字段保护、混合批次零写入和旧课程。
- `node scripts/check.mjs --only plugins/study-planning` 通过 12 项检查，含工具模拟请求、课程卡渲染、类型检查、构建和 Harness 检查。
- `node scripts/check.mjs --only study-mock/server` 构建通过，全包测试有 18 项失败，涉及物料、字体及 OCR 等。离线工作树未准备 `study-mock/server/fonts/` 和 `study-mock/server/ocrdata/chi_sim.traineddata.gz`，未联网下载。

项目服务在 409 `course_confirmation_required` 的 `restricted` 中只返回课程编号、字段和原因。06 需用同版授权项目快照与原始批次生成待确认对比，接入首次确认、采纳及拒绝。尚未联验 01 的实际工具请求标记、05 整课锁定以及 06 浏览器交互。

## 集成核验

临时 JSONL 项目经课程工具及 Fastify 核对，旧字段返回来源不明，采纳前后分别保留旧目标和写入新目标。挂载课程组件核对人工保护提示，采纳后待处理卡消失。集成环境补齐字体和 OCR 数据后，服务端全包检查通过。
