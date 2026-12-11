# 问题解决方案文档（2026-12-11，issue-fix-loop）

- 基线：`fix/issue-loop-integration` = `e3e39e2`（task/cloud-wave2 尖端，含 s1s6 上线修复 cc00ce0+0ed10ed）合并 `aedee92`（比例修复）。合并无冲突。此基线 >= 线上 s1s6 镜像（另加 ratiofix 镜像里的比例修复，两者都已上线但此前没有一份代码同时包含）。
- 证据来源：feature-test-20261211.md（ratiofix 镜像）、stress7-s1s6-20261211.md（s1s6 镜像）、/tmp/yx-ft 会话原始记录。
- 重要前提：feature-test 跑的 ratiofix 镜像**不含** 0ed10ed/cc00ce0（S1–S6 修复）；stress7 跑的 s1s6 镜像**不含** aedee92（比例修复）。因此凡 feature-test 报告的问题与 S1–S6 修复重叠的，先按集成后代码重新判断，不重做。

## 逐条判定与方案

### 1. 超宽物料（条幅 50:7、手环 10:1）— P1，未解决，需产品侧方案
- 根因：上游模型能力。能力表实测：flare 超宽被压回约 2.4–2.9:1，H3 硬上限 3:1（超出直接 400）。**没有任何一个当前模型能直接出 50:7/10:1**。aedee92 已做：比例吸附到 3:1 + 提示词引导「内容集中中央横向带，为裁切留余量」。
- 方案（产品侧）：生成后**服务端确定性裁切**到目标比例：以生成位图为底图，内容感知（非纯居中）地裁出目标宽高比的成品条，与底图一起登记；文件名/物料行写明「已按 50:7 裁切」。文字超宽场景由提示词保证主体在中央带，裁切保留中央带即成品。UI/Agent 文案明确「单张直出不可能，本图已自动裁切为印刷比例」。不允许假装模型已支持。
- 验证：构造 3:1/2.7:1 测试图，单测裁切函数输出比例精确 = 目标比；端到端走 study-mock。

### 2. 策划工作台标签页不随项目切换 — P1，未解决
- 待查：plugins/study-planning 前端标签页的项目订阅。方案：标签页订阅当前项目 id，变化时刷新或提示关闭。

### 3. 生图失败工具卡暴露网关原始 JSON（T2）— 部分已修，需补
- s1s6 的 cc00ce0 已把 PI_AI_ERROR/upstream 映射进 execution-canvas gateway（plain-language notices）。但 feature-test 在 ratiofix 镜像上仍见 `[YX:upstream_error]`/`yanxue_gateway_error`/request_id——该镜像不含 cc00ce0。**需用集成代码静态核对**工具失败卡渲染路径是否还有漏网（dsh-image-gen 失败卡不走 execution-canvas 映射时）。
- 待查：patch-tool-output.mjs、execution-canvas fold/types。

### 4/6. 同团重复项目无去重提示/选择器不可区分 — P1/P2，未解决
- 方案：项目列表/选择器补创建时间与团单/学校等可区分信息；study_list_projects（或前端）对同名同团项目给出合并/归档提示。先查 projects store 与选择器 UI。

### 5. study_register_asset 误拒 — P2，根因已查明，未修
- 证据（/tmp/yx-ft/b1）：① generate_image 报告的 savedTo 是**全哈希文件名**（image-<64hex>.png），而磁盘上工作区副本实际是**短哈希**（image-<8hex>.png）——用 8 位短哈希路径登记成功为铁证；② attachments 仓库存放路径是 `/data/dsh-home/attachments/v1/objects/<2位>/<全哈希>.png`（带扩展名）或不带扩展名两种形态，模型两种都试过，一带扩展名报「找不到」（磁盘上无扩展名），不带扩展名时因 `extname` 为空被判「只接收 PNG/JPEG…」误拒——**文件本身是 PNG，只是文件名没有扩展名**。
- 方案：readGeneratedFile 做路径解析容错：文件不存在时，在同目录试 8 位短哈希变体；扩展名缺失时用**文件内容魔数**判定类型而不是扩展名；错误文案按真实原因区分「路径不对」与「格式不对」。

### 7. 执行画布状态矛盾 + 比例误报 — P2，待查
- 查 study-execution-canvas 的质检逻辑（比例判定读的是工具报告值还是实际像素）与状态汇总。

### 8. 素材 url 原样 404（T5）— P2，未修
- 根因：后端 `/api/assets` 返回 `url:/api/files/...`，但工作台浏览器侧只有插件代理前缀 `/study/files` 可达；url 字段机读不可用。
- 方案：插件 passthrough 代理层把响应里的 `url` 字段重写为 `/study/files` 前缀（浏览器/机读一致可用）。

### 9. ?projectId= 过滤被忽略（T6）— P2，根因已查明，未修
- 根因：`GET /api/assets` 根本没有把 `projectId` 传入 store.list；内存与 Postgres 两个 store 的 list 都没有 projectId 条件。
- 方案：加过滤参数 + 测试。

### 16. T1 公文双写 — 大概率已修，需验证
- 0ed10ed 加了 `fromTrip`（直接读团单已审核 Markdown 排版，一字不改）+ 门禁（未定稿不得自称定稿、行前通知必须含回执）。feature-test 在 ratiofix 镜像上复现**不能证明 s1s6 仍坏**。残留风险：Agent 不主动用 fromTrip 时仍双写——skill/hint 已指向 fromTrip，属提示级约束。判定：集成代码中修复已在，测试验证 fromTrip 链路；额外补强：submit_document 完成后 hint 更强制。

### 17. S5 文档结构校验连打回 — 部分已修，观察
- 0ed10ed 已有 meta 兜底合成、新报错文案。feature-test 的 5 次打回在 ratiofix 镜像（无此修复）。集成代码需复测；若仍频繁，考虑 schema 容错再加强。

### W1. 手册双重编码 JSON 括号配平失败 — P0，未解决
- 根因：模型必须把巨大的 manual 对象作为双重编码 JSON 字符串生成；长字符串生成中括号计数漂移，结尾缺 1–2 个 `}`。缩短体积无效（2840 字符照样缺）。
- 方案：**容错解析修复括号配平**——validateManual 的字符串解析失败时，进入修复模式：扫描括号栈，截断到最后一个完整值边界，按栈补齐 `}`/`]`，再解析。此方案确定性强、成本最低（缺的是末尾结构符，内容完整）；配合「截断修复」警告写入 warnings 如实告知。另把 fromTrip 思路推广：手册也可考虑分块，但作为后续备选，先上容错解析（它直接覆盖 stress5 截断与 stress7 缺括号两个形态）。
- 验证：构造缺 1/2/3 个收尾括号、截断在字符串中、截断在 key 中等用例。

### W2. 会话加载失败 → 输入框死亡 — P0，根因待查
- patch-composer-guard 已有 error 态提示「请重新打开」，但重新打开/新建会话后输入框仍死、消息不进会话。需读 dsh-client-ui-conversation 的 openState 机：error 后是否有重试路径。方案方向：error 态自动重试 open，或会话切换时重置卡死的 openState。
- 难点：上游包闭源 minified，补丁按锚点替换。本轮尽力定位；定位不到就写明。

### S3. PI_AI_ERROR 长轮次复发 — 上游稳定性，缓解非根治
- cc00ce0 已做界面文案映射。复发根因在上游/网关长轮次稳定性，非本仓库可根治。记录为已知限制。

## 观察项判定
- 设置页定价首屏「定价未配置」：未复现，疑加载时序瞬态 → 观察，不改。
- 上传对话框重复触发产生重复文件：仅自动化路径复现 → 观察，不改。
- 模板风格与主题不匹配无提示：体验问题，非缺陷 → 记录，不改。
- 地图服务当日额度用尽：配额问题 → 不是代码缺陷。
- 查询串个别汉字损坏：编码噪声，结果未受影响 → 观察。
