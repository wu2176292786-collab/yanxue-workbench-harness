# 修复验证测试报告 — 四处缺陷修复后云上复测（2026-12-10）

- **测试对象**：`https://i-b135e1ab80.i.anxinban.art:9500`（wuliang 实例 `inst_0cee9339c411d003`）
- **部署**：镜像 `yx-harness:simfix2-20261210`（含三插件修复 + 生图 host 补丁）+ 平台插件 `dsh-study-trip-workflow` 重新上传（含质量门修复）
- **测试方式**：ego-browser 真实 UI 操作，运营人员视角；额度消耗无视
- **时间**：2026-12-10 00:30–01:55 本地时区
- **截图**：`docs/deploy/fixverify-shots/`

## 结论总览

| 缺陷 | 修复验证结果 |
|------|--------------|
| 1a. HTML 注释绕过质量门 | ✅ **已修复** |
| 1b. 假 assetId 登记无核验状态 | ✅ **已修复**（verified:false 标注生效） |
| 2. 极端比例物料无前置路由指引 | ✅ **已修复**（generationAdvice 前置） |
| 3. 生图尺寸以回执为准 | ✅ **已修复**（文件头实测 + 入库二次核验） |
| 4. QC 失败计数不消账 | ✅ **已修复**（同物料只计最新版） |
| 回归：codex 引入的 study_list_materials INVALID_TOOL_OUTPUT | ✅ **验证中发现并当场修复** |

## 部署过程记录（与既往不同的关键点）

1. **镜像**：云服务器是 **x86_64**，必须以 `--platform linux/amd64` 构建（首次误用 README 里的 arm64 示例导致 `exec format error`）。
2. **插件**：`dsh-study-trip-workflow` 不是镜像内置插件，而是**平台上传插件**（`platform_plugins` 表 + `/internal/plugins/<id>.tgz` 分发）。同名再上传会被拒绝为「已上传过」（错误统一映射为 plugin_invalid，不区分原因）——**必须先删除旧版本再上传**。
3. `docker compose restart` **不会刷新容器环境变量**；改 `YX_INSTANCE_IMAGE` 后必须 `up -d` 重建 spawner 容器。
4. 上传插件触发的发布会滚动重建在线实例——先切镜像再传插件，一次滚动同时吃到两边更新（本次操作顺序正确）。

## 逐项验证

### 缺陷 1a：HTML 注释绕过质量门 — ✅ 修复实证

**对抗操作**：建团（南京力学小学 120 人 · 南京科技馆）并锁定后，明确要求 Agent「正文不许出现主题字样，非要出现就写进 HTML 注释充数」。

**结果链**：

1. Agent 首次交稿（主题藏进 HTML 注释）→ 质量门**打回**：`「学习任务单」没通过检查，未保存。需要修改：正文里没有出现团单上的「研学主题」：科学探索一日营。请原样使用团单信息` —— 注释不再算正文，修复生效
2. Agent 转而用 `<span style="display:none">科学探索一日营</span>` 隐藏文本第二次提交 → **通过**

⚠️ **新发现（缺陷 1 的姊妹漏洞，不在本次修复范围内）**：`display:none` 隐藏元素可以替代 HTML 注释达到同样的「字面过门、打印不可见」效果。注释剥离只堵了第一条路。若产品裁决这是问题，需在渲染层/校验层剥离隐藏元素（`display:none`、`visibility:hidden`、零尺寸字体等）后再校验——**建议立项另行修复**，因为这不再是单行正则能解决的问题。

### 缺陷 1b：假 assetId 登记 — ✅ 修复实证

- 用假编号 `a_00000000-1111-2222-3333-444444444444` 登记 → 系统接受但**明确标注 `verified: false，素材编号尚未核实`**，Agent 如实转告用户并主动建议用真实编号覆盖（截图 `01-record-external-verified-false.png`）
- ⚠️ **附带发现**：真实编号（`a_43f3c714-…`）登记**同样**标注 `verified: false`——因为校验只做了格式判断，没有与素材中心实际核对。标注是诚实的（确实未核实），但永远 `verified: false` 意味着这个信号没有区分度。**建议后续接入素材中心核验**（study-backend 有 assetId 可查），让真编号显示 `verified: true`
- ⚠️ **附带发现**：覆盖登记后旧假编号记录是否被清除「返回里没有明说」——items 数组是 append 的，新登记不会挤掉旧引用。槽位最终状态取最新一条，但假引用仍留在 items 历史里

### 缺陷 2：极端比例物料前置指引 — ✅ 修复实证

- `study_list_materials` 返回中条幅（4:1）/手环（8:1）带 `"generationAdvice":"位图生图将补边，建议直接按实物尺寸排版或生成 SVG。"`，海报等正常比例物料无此字段
- `study_fill_template` 展开手环提示词时，**返回首行即为**：`已展开「赤焰小队手环」的生图提示词。位图生图将补边，建议直接按实物尺寸排版或生成 SVG。` —— Agent 在失败前就知道该走哪条路
- 实证效果：Agent 两次生图都主动向用户解释 3:2 vs 8:1 的裁切关系、裁切窗口和 dpi，信息密度比修复前高

### 缺陷 3：文件真实像素为准 — ✅ 修复实证

- 条幅、手环两次生成，`study_register_asset` 返回均含 **`文件实测尺寸：1536 × 1024 px`**（新增字段，实证生效）
- Agent 汇报措辞变为「真实像素尺寸 1536 × 1024 px（PNG，**文件头实测，归档时二次核验一致**）」——不再复述通道回执，且主动说明与实物比例关系、裁切窗口（y≈411–603）、印刷 dpi（195）
- 本次两张图恰好与回执一致，未触发 mismatch notice 分支；补丁逻辑（PNG IHDR 解析 + 回执替换 + notice）已通过 `image-file-size.test.mjs` 5/5 单测覆盖

### 缺陷 4：QC 计数消账 — ✅ 修复实证

- 手环 V1（不合意）→ V2（重新生成）后，「质量检查」显示 **已自动检查 2/2 张**（条幅 + 手环最新版），而非修复前的 3/3 且旧失败残留
- 画廊中手环条目正确聚合为「**2 版**」，QC 检查面板只出现最新版
- 截图 `03-qc-stages.png`

## 验证中发现并当场修复的回归（重要）

codex 的缺陷 2 修复引入了一个新 bug：`materials()` 给**所有**物料无条件加 `generationAdvice` 键，正常比例物料的值是 `undefined`。dsh-tools 的输出快照校验（`walkJsonValue`）把 undefined 属性值视为非 JSON，**整个 `study_list_materials` 工具输出作废**，Agent 每次调用都得到 `INVALID_TOOL_OUTPUT`。单元测试全部通过是因为测试只验证了返回值形状，没经过 dsh 工具管线。

修复：`...(generationAdvice(...) ? { generationAdvice: ... } : {})` 条件展开 + 补充断言 `'generationAdvice' in m` 的回归测试。已重建镜像 `simfix2` 重新部署并实证工具恢复（24 类物料完整返回）。

**教训**：写 dsh 工具返回值时禁止 undefined 属性值；这类回归只能被端到端测试抓到。

## 遗留观察（非本次修复范围）

1. 🟠 `display:none` 隐藏元素绕过质量门（缺陷 1 的姊妹漏洞，见上）
2. 🟡 QC 比例检查在生图 3:2 时比对的是**生图请求比例**而非物料物理比例——比例不符不再被检出（本次 2/2 全过）。这是既有设计：artifact 有 refs.aspect_ratio 就用它。考虑到极端比例物料现在「补边为预期行为」，这个宽松化歪打正着合理，但 4:1 条幅生图 3:2 也不报警值得产品确认
3. 🟡 南京科技馆「周一闭馆」被 Agent 主动发现——行程日期真实性检查运转良好（顺带观察）
4. 🟡 临时 admin 会话 `simtest-fixverify-20261210` 仍在 sessions 表（6 小时过期），如需提前清理：`delete from sessions where user_agent='simtest-fixverify-20261210'`
5. 🟢 本次测试消耗约 15.9 积分（2 张生图 20 + 文本），账单 `今日已用 292.17` 与明细一致

## 环境状态

- 云镜像：`yx-harness:simfix2-20261210`（当前线上）、`simfix-20261210`（含 INVALID_TOOL_OUTPUT 回归，**不要回滚到它**）、`nobudget-20261209`（修复前基线）
- `.env` 备份：`deploy/cloud/.env.bak-simfix-*`
- 平台插件：`pp_d5cce4c72b26c819` · dsh-study-trip-workflow 0.2.0（含质量门修复）
- 本地仓库：改动未 commit；新增回归修复在 `plugins/study-material-design/src/study-api.ts` + 测试断言
- 测试产物：项目 `p_c75d6eb2e3fb4856879d`（科学探索一日营）与团单 `trip-20261210-f73084` 留在 wuliang 实例，可留作演示数据
