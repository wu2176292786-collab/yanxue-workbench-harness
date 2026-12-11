# 问题解决方案文档（2026-12-11，issue-fix-loop）

- 基线：`fix/issue-loop-integration` = `e3e39e2`（task/cloud-wave2 尖端，含 s1s6 上线修复 cc00ce0+0ed10ed）合并 `aedee92`（比例修复）。合并无冲突。此基线 >= 线上 s1s6 镜像（另加 ratiofix 镜像里的比例修复，两者都已上线但此前没有一份代码同时包含）。
- 证据来源：feature-test-20261211.md（ratiofix 镜像）、stress7-s1s6-20261211.md（s1s6 镜像）、/tmp/yx-ft 会话原始记录。
- 重要前提：feature-test 跑的 ratiofix 镜像**不含** 0ed10ed/cc00ce0（S1–S6 修复）；stress7 跑的 s1s6 镜像**不含** aedee92（比例修复）。因此凡 feature-test 报告的问题与 S1–S6 修复重叠的，先按集成后代码重新判断，不重做。

## 逐条判定与方案

### 1. 超宽物料（条幅 50:7、手环 10:1）— P1，已修复（dfed35b）：裁切管线
- 根因：上游模型能力。能力表实测：flare 超宽被压回约 2.4–2.9:1，H3 硬上限 3:1（超出直接 400）。**没有任何一个当前模型能直接出 50:7/10:1**。aedee92 已做：比例吸附到 3:1 + 提示词引导「内容集中中央横向带，为裁切留余量」。
- 方案（产品侧）：生成后**服务端确定性裁切**到目标比例：以生成位图为底图，内容感知（非纯居中）地裁出目标宽高比的成品条，与底图一起登记；文件名/物料行写明「已按 50:7 裁切」。文字超宽场景由提示词保证主体在中央带，裁切保留中央带即成品。UI/Agent 文案明确「单张直出不可能，本图已自动裁切为印刷比例」。不允许假装模型已支持。
- 验证：构造 3:1/2.7:1 测试图，单测裁切函数输出比例精确 = 目标比；端到端走 study-mock。

### 2. 策划工作台标签页不随项目切换 — P1，已修复（803e27b）：Studio.tsx 监听 study:workspace-changed
- 待查：plugins/study-planning 前端标签页的项目订阅。方案：标签页订阅当前项目 id，变化时刷新或提示关闭。

### 3. 生图失败工具卡暴露网关原始 JSON（T2）— 已修复（803e27b）
- s1s6 的 cc00ce0 已把 PI_AI_ERROR/upstream 映射进 execution-canvas gateway（plain-language notices）。但 feature-test 在 ratiofix 镜像上仍见 `[YX:upstream_error]`/`yanxue_gateway_error`/request_id——该镜像不含 cc00ce0。**需用集成代码静态核对**工具失败卡渲染路径是否还有漏网（dsh-image-gen 失败卡不走 execution-canvas 映射时）。
- 待查：patch-tool-output.mjs、execution-canvas fold/types。

### 4/6. 同团重复项目无去重提示/选择器不可区分 — P1/P2，已修复（803e27b）：重复横幅+区分信息+列表⚠️标记
- 方案：项目列表/选择器补创建时间与团单/学校等可区分信息；study_list_projects（或前端）对同名同团项目给出合并/归档提示。先查 projects store 与选择器 UI。

### 5. study_register_asset 误拒 — P2，已修复（1cd17d4）：内容魔数判型+短哈希回退+无扩展名附件
- 证据（/tmp/yx-ft/b1）：① generate_image 报告的 savedTo 是**全哈希文件名**（image-<64hex>.png），而磁盘上工作区副本实际是**短哈希**（image-<8hex>.png）——用 8 位短哈希路径登记成功为铁证；② attachments 仓库存放路径是 `/data/dsh-home/attachments/v1/objects/<2位>/<全哈希>.png`（带扩展名）或不带扩展名两种形态，模型两种都试过，一带扩展名报「找不到」（磁盘上无扩展名），不带扩展名时因 `extname` 为空被判「只接收 PNG/JPEG…」误拒——**文件本身是 PNG，只是文件名没有扩展名**。
- 方案：readGeneratedFile 做路径解析容错：文件不存在时，在同目录试 8 位短哈希变体；扩展名缺失时用**文件内容魔数**判定类型而不是扩展名；错误文案按真实原因区分「路径不对」与「格式不对」。

### 7. 执行画布状态矛盾 + 比例误报 — P2，已修复（803e27b）：重试成功链识别+比例判定宽容+裁切语义
- 查 study-execution-canvas 的质检逻辑（比例判定读的是工具报告值还是实际像素）与状态汇总。

### 8. 素材 url 原样 404（T5）— P2，已修复（1cd17d4）：passthrough 代理 rewriteAssetUrls
- 根因：后端 `/api/assets` 返回 `url:/api/files/...`，但工作台浏览器侧只有插件代理前缀 `/study/files` 可达；url 字段机读不可用。
- 方案：插件 passthrough 代理层把响应里的 `url` 字段重写为 `/study/files` 前缀（浏览器/机读一致可用）。

### 9. ?projectId= 过滤被忽略（T6）— P2，已修复（1cd17d4）：store/路由加过滤+入参校验
- 根因：`GET /api/assets` 根本没有把 `projectId` 传入 store.list；内存与 Postgres 两个 store 的 list 都没有 projectId 条件。
- 方案：加过滤参数 + 测试。

### 16. T1 公文双写 — 修复已在基线（0ed10ed 的 fromTrip），集成验证通过
- 0ed10ed 加了 `fromTrip`（直接读团单已审核 Markdown 排版，一字不改）+ 门禁（未定稿不得自称定稿、行前通知必须含回执）。feature-test 在 ratiofix 镜像上复现**不能证明 s1s6 仍坏**。残留风险：Agent 不主动用 fromTrip 时仍双写——skill/hint 已指向 fromTrip，属提示级约束。判定：集成代码中修复已在，测试验证 fromTrip 链路；额外补强：submit_document 完成后 hint 更强制。

### 17. S5 文档结构校验连打回 — 修复已在基线+W1 容错解析兜底，仿真一次通过
- 0ed10ed 已有 meta 兜底合成、新报错文案。feature-test 的 5 次打回在 ratiofix 镜像（无此修复）。集成代码需复测；若仍频繁，考虑 schema 容错再加强。

### W1. 手册双重编码 JSON 括号配平失败 — P0，已修复（1cd17d4）
- 根因：模型必须把巨大的 manual 对象作为双重编码 JSON 字符串生成；长字符串生成中括号计数漂移，结尾缺 1–2 个 `}`。缩短体积无效（2840 字符照样缺）。
- 方案：**容错解析修复括号配平**——validateManual 的字符串解析失败时，进入修复模式：扫描括号栈，截断到最后一个完整值边界，按栈补齐 `}`/`]`，再解析。此方案确定性强、成本最低（缺的是末尾结构符，内容完整）；配合「截断修复」警告写入 warnings 如实告知。另把 fromTrip 思路推广：手册也可考虑分块，但作为后续备选，先上容错解析（它直接覆盖 stress5 截断与 stress7 缺括号两个形态）。
- 验证：构造缺 1/2/3 个收尾括号、截断在字符串中、截断在 key 中等用例。

### W2. 会话加载失败 → 输入框死亡 — P0，已修复（dfed35b）
- 根因（已查明）：浏览器侧会话控制器在 `@deepseek-ai/dsh-api-session-controller`（不是最初怀疑的 dsh-client-runtime——后者是旧 rc 线，不在生产 lockfile 里）。其 `doOpen` 失败（history 请求错误结果或 transport 异常）后 `openState` 停在 `error`，**全链路没有任何重试路径**：`open()` 只在视图挂载时调一次，resync 只在 WS 重连时跑——一次瞬时失败（实例重启/网络抖动/上游 5xx）会话即永久死亡；`acceptLiveEvent` 在非 open 状态丢弃事件，输入框被 composer-guard 锁死，「请重新打开」无从操作。
- 修复：`deploy/images/harness/patch-session-reopen.mjs`——两个失败分支挂 `scheduleOpenRetry`：有界指数退避（1s→32s，最多 6 次，约一分钟窗口），沿用 openGeneration 失效守卫（resync 后旧定时器自动作废），成功后清零；非 RemoteFailure 异常保持上游 rethrow 不吞错。composer 文案同步改为「会话加载失败，正在自动重试…」。
- 验证：`patch-session-reopen.test.mjs`（4 例，在真实 alpha.3 压缩产物锚点上验证退避序列/代次作废/状态守卫/幂等 + vm 语法解析）；浏览器层 `s6-session-reopen` 场景验证断连自愈与消息真实送达。

### S3. PI_AI_ERROR 长轮次复发 — 上游稳定性，缓解非根治
- cc00ce0 已做界面文案映射。复发根因在上游/网关长轮次稳定性，非本仓库可根治。记录为已知限制。

## 观察项判定
- 设置页定价首屏「定价未配置」：未复现，疑加载时序瞬态 → 观察，不改。
- 上传对话框重复触发产生重复文件：仅自动化路径复现 → 观察，不改。
- 模板风格与主题不匹配无提示：体验问题，非缺陷 → 记录，不改。
- 地图服务当日额度用尽：配额问题 → 不是代码缺陷。
- 查询串个别汉字损坏：编码噪声，结果未受影响 → 观察。

## 修复验证总结（2026-12-11 收尾）

### 修复提交（fix/issue-loop-integration，本地，未推送未部署）
- `1cd17d4` T6 projectId 过滤 + T5 素材 url 代理重写 + 登记容错（5）+ W1 手册 JSON 修复
- `803e27b` 画布状态矛盾与比例误报（7）+ T2 失败卡人话 + 策划标签页跟随（2）+ 重复项目提示（4/6）
- `dfed35b` 超宽裁切管线（1）+ W2 会话重试自愈
- 未提交修复链上的事故级发现：patch-tool-output 模板转义把宿主 client.js 打成语法错误（整个工作台白屏）——已修并补 patch-tool-output.test.mjs 锁定

### 多轮测试与仿真
- 可重复测试环：`loadtest/issue-loop/`（README 有完整用法），一轮 = 单元/补丁测试 + 干净编排 + 6 场景浏览器/API 仿真 + 汇总报告
- 场景结果见 `loadtest/issue-loop/out/round-N/round-report.json` 与逐场景 JSON
- 驱动器已修复 stress7 两个 bug：审批点击跨步骤累计、输入框假死误判完成

### 覆盖边界（诚实声明）
- W2 应用层 error 分支由补丁单测锁定（真实压缩产物锚点），浏览器侧验证的是连接级断连恢复；两者合起来覆盖「一次失败永久死亡」
- mock 模型 ≠ 真实模型：验证产品链路不验证模型推理；真实模型的遣词/循环倾向仍以云端实测为准
- 策划工作台视觉跟随验证到机制层（事件+后端状态），未做像素级断言
- S3 PI_AI_ERROR：上游稳定性问题，非本仓库可根治，文案缓解已在 cc00ce0
