# 物料「效果预览」空白修复 + 真实用户工作流测试报告 — 2026-12-10

- **测试对象**：`https://i-b135e1ab80.i.anxinban.art:9500`（wuliang 实例，滚动至 `yx-harness:previewfix-20261210`）
- **测试方式**：ego-browser 驱动真实生产 UI（wuliang 账号视角）；运维用临时铸会话（SHA-256 token 写 spawner-pg `sessions`），测试完 DELETE 吊销、本地 token 文件已删除
- **费用**：真实生图 **1 张**（红线内：研学条幅小样）；文本对话走 MiniMax；wuliang 账号「今日已用」292.17 → 316.45（净增 24.3 积分，含 1 次生图 10 积分 + 手册生成/对话）
- **截图证据**：`docs/deploy/previewfix-shots/`（18 张）

## 一、预览空白修复：根因、修复、验证链

### 生产实证（先实证后定因，未猜）

薄荷会话打实例 API 逐环取证：

| 链路环节 | 实测 | 结论 |
|---|---|---|
| 物料行 | `pm_a118/pm_a2bf` 等 status=done、assetId 已登记 | ✅ 生成与归档链完好 |
| 素材文件本体 | `/study/files/api/files/tenants/…/a_bfdb….png` **200 image/png**（1.3MB） | ✅ 文件可服务 |
| 卡片实际请求的 URL | `/study/api/files/tenants/…` **404** | 🔴 **断点在此** |

**根因**：`plugins/study-execution-canvas/src/client/gallery.tsx`（commit `2cfe6b8` 引入）的 `documentAsset` 分支裸拼 `` `/study${documentAsset.url}` ``，而 asset.url 是后端路径 `/api/files/...`，拼出 `/study/api/files/...`；宿主机唯一文件桥是 `/study/files` 前缀（`plugins/study-material-design/src/index.ts:610`），`/study/api/files` 既不在 PASSTHROUGH_PREFIX 又无 route → 404。**素材中心从来没错**（一直用 `fileUrl()`），画布 gallery 是唯一错用点。证伪了两条备择线索：生成任务全部 succeeded（非死循环事故残留）；并发线改动仅波及下载按钮后缀，非回归源。

### 修复（精确小补丁，未碰并发线的块）

1. `gallery.tsx` 两处：预览帧 backgroundImage 与下载链接 href 均改走 `fileUrl(documentAsset.url)` → `/study/files/api/files/...`
2. `manual-schema.ts:335` 解包警告补「已自动解开，不需要人工加层、无需重试」（记忆指定顺手小修）
3. 新增回归测试：断言 `fileUrl('/api/files/...')` 形状，防再裸拼

**本地验证**：study-execution-canvas 29/29（含新回归）、typecheck 干净、build 通过；study-manual 9/9（`node --test` 裸跑因 Node 24 strip-only 不支持 parameter property 报错是测试基建既有问题，`--experimental-transform-types` 下全过，非本次引入）。

### 部署与生产验证

- 只同步 3 个文件到云端（逐文件 sha256 比对通过），不动并发线其余未提交改动
- 镜像 `yx-harness:previewfix-20261210`（构建约 3 分钟，缓存命中）；**镜像内实证**：坏模式 `"/study${"` count=0（旧镜像 simfix2 为 1），manual 修复文本在包
- `.env` 切换 → spawner recreate → `POST /admin/models/republish` 303 → `inst_0cee9339c411d003` 滚动 healthy（备份 `/root/yx-backups/previewfix-20261210/.env.before`）
- **浏览器端到端**：
  - 南京力学小学项目（存量数据）：条幅卡、手环卡预览帧 DOM backgroundImage 全为 `/study/files/api/files/...`，浏览器内 fetch 两张均 **206 image/png**，截图真实渲染（`design-results-tab.png`、`wristband-card.png`）
  - 手册卡下载链接 `/study/files/api/files/...` **200 application/pdf**
  - 新工作流真实生成条幅后卡片立即渲染（`wf-a-banner-visible.png`）
- 旧镜像清理：simfix/manualfix/ragfix 已删；`simfix2-20261210` 与 `importv2-20261209` 保留为回滚候选；`.env` 备份在 `/root/yx-backups/previewfix-20261210/`

**遗留**：prewarmed 备用实例 `inst_fa12ad1d026bfe42` 仍跑 `yx-harness:nobudget-20261209`（republish 未滚它），其镜像因此无法删除。建议下次发版时按 DEPLOY-RESUME 手法把它一并滚掉；ceshi01 等 stopped 实例下次访问自动以新镜像重建。

## 二、真实用户工作流测试（机构运营视角）

### 工作流 A：立项 → 策划 → 锁团单 → 物料生图 → 手册 → 归档 — ✅ 主干全通

1. 一句话建项目「仰望星空·天文探索一日研学营（南师大附小四年级）」：**立项成功**，Agent 先查企业档案/既有团单防重、查地图实测车程（6.4km/27min 进方案）、查供应商库报「资源全空白」并给出诚实建议（截图 `wf-a-tools-tab.png`：13 种工具 × 19 次调用，study_trip_open/list、study_match_suppliers×4、study_map_route 等全绿）
2. 锁团单审批门正常弹出（拒绝/允许一次），批准后生效（`wf-a-lock-gate.png`）
3. 条幅生图 1 次成功，质量检查如实分级（可解码 1536×1024 通过；比例 1.5:1 vs 要求 4:1 如实标出；无 OCR/出血检测的项目诚实标「未检查」）
4. 手册初稿生成 + 自动归档素材中心（PDF 379KB，自动打 研学手册/学生手册 标签，素材中心 20 素材缩略图全部渲染）
5. Agent 行为亮点：主动列出 7 项「需要你补的信息」而非编造；主动提醒「物料槽位标了完成但实际只做了条幅 1 条+手环 1 款，胸牌手举牌还没做，状态与交付量不符」——诚实性符合设计意图

### 工作流 B：企业空间/供应商库 — ✅ 走通 + 1 个表单小问题

- 供应商库列表、批量删除入口、行内展开、搜索、类别筛选全部正常
- 手工新建供应商保存成功（toast「供应商已新建，可以继续添加服务和报价」）
- ⚠️ 小问题：新建表单「类别」下拉无空档提示，默认选中第一项「交通用车」（天文台被错标为交通用车）；「地址」输入落进了「用途」字段（表单字段布局易误填）。测试供应商已清理删除（DELETE + expectedRevision 契约正常）
- 「企业经营档案还没有填写」提示诚实展示

### 工作流 C：商机雷达 + 模板中心 — ✅ 渲染完整 + 1 个数据噪音

- 雷达页与设计稿一致：统计卡（今日新增/跟进中/即将截止/已收藏）、商机类型 tab、监测任务列表（2/5）、最新推送均真实数据
- ⚠️ 噪音：监测命中「用车」关键词把「公务用车采购」「生产用车运输」等无关公告混入研学商机列表（命中原因如实显示「命中关键词：用车」），运营人员需手动甄别——监测关键词设计偏宽
- 模板中心：模板卡片、文案槽位数、风格标签、「使用模板→」入口完整

### 工作流 D：积分体系 — ✅ 主干对 + 🔴 1 个死按钮 + ⚠️ 1 个不一致

- 顶栏积分 chip 点击可打开积分面板（`hasPanel: true`）
- 设置页定价卡完整（物料 10 积分/张、文档/优化按 token、诚实声明「是平台售价不是上游成本」）
- 🔴 **死按钮**：设置页「打开积分面板」按钮点击无任何效果（modalCount 前后均为 0、URL 不变，DOM 级验证）——违反「不做死按钮」原则（`wf-credits-panel.png`）
- ⚠️ 定价卡写 `gpt-image-2.6-flare`，积分明细实扣记 `gpt-image-2.6-sunburst`（与 simtest-20261210 报告同一问题，仍未修）

## 三、新发现（本次首报）

| # | 严重度 | 问题 | 证据 |
|---|---|---|---|
| N1 | 🔴 高 | **MiniMax 工具调用 XML 标记泄漏到用户可见对话文本**：`study_planning_update` 的 `<expectedRevision><item>...` 原始标记大段出现在聊天气泡里（数百行）。运营人员看到的是乱码墙。疑似 MiniMax 流式输出未走结构化 tool-call 通道、模型把调用当文本吐出且 UI 未过滤。功能本身靠后续重试走通（立项实际成功），但 UX 是生产事故级 | `wf-a-minimax-leak.png`、`wf-a-tools-tab.png`（背景可见泄漏全文） |
| N2 | 🔴 中 | 设置页「打开积分面板」死按钮（点击零效果，DOM 级实证） | `wf-credits-panel.png` |
| N3 | ⚠️ 中 | 设计成果页签计数只计已完成物料：新项目 11 个物料卡（10 待生成+1 完成）显示「设计成果 (1)」，用户会以为只规划了 1 个物料 | `wf-a-new-banner-card.png` |
| N4 | ⚠️ 低 | 条幅 4m×1m（4:1）生图产出 3:2，质量门如实标出但系统未自动转 SVG/排版路径，需人工再驱动（`generationAdvice` 提示已在，靠 Agent 自觉） | 质量检查截图链 |
| N5 | ⚠️ 低 | 新建供应商表单类别默认选中「交通用车」且地址易落错字段 | `wf-b-supplier-added.png` |
| N6 | ⚠️ 低 | 雷达「用车」关键词混入非研学公告（产品侧关键词设计问题，非缺陷） | `wf-c-radar.png` |

既有问题复核（simtest-20261210 已报，仍存在）：定价卡 flare vs 实扣 sunburst 不一致；HTML 注释绕过质量门未再测（属产品裁决项）。

## 四、部署状态与回滚

- 当前实例镜像：`yx-harness:previewfix-20261210`（spawner `.env` 已指向）
- 回滚：`.env` 改回 `yx-harness:simfix2-20261210`（仍在本地镜像库）+ recreate spawner；`.env` 改动前备份在 `/root/yx-backups/previewfix-20261210/.env.before`
- 未提交状态：本次 3 个源文件改动 + 本报告 + 截图均在 harness-poc 工作区**未 commit 未 push**（遵守并发线规矩，与 simfix 线未提交改动并存；`git status` 可查，改动文件：gallery.tsx、model.test.ts、manual-schema.ts）
- 运维会话已吊销（sessions 表 DELETE 1 行，复核 count=0）
- 测试残留：项目「仰望星空」及其物料/手册/资产**保留在 wuliang 实例**（作为真实演示数据）；测试供应商「紫金山天文台」已删除（连带服务/报价级联删除验证通过）

## 五、N1+N2 修复部署（2026-12-10 第二波，Codex 子智能体实施）

### N2 积分面板死按钮 — ✅ 已上线
- 根因：`openCreditsPanel()` 转译点击 `.stcr-wrap--top .stcr-pill`，但设置页里顶栏胶囊不在 DOM，静默失败。
- 修复（Codex）：`CreditsPill` 增加 `settings` variant 挂载进设置页，复用同一面板（单一数据源）。
- 生产实证：点「打开积分面板」portal 出现、余额 4393.38 / 今日已用 319.9 真实数据、积分明细/计费规则/兑换码充值入口齐全（`n2-settings-panel-open.png`）。

### N1 MiniMax XML 泄漏 — ✅ 已上线（显示层）
- 诊断（Codex，诚实版）：无法判定标记产生于模型输出还是协议转换（缺事故两端原始流），故修复落在助手正文渲染处：构建期补丁 `patch-chat-text.mjs` 给宿主 ui-chat bundle 注入 `yxVisibleAssistantText`，剥离 `]<]minimax[>[<invoke`…`</invoke>` 区间、保留前后正文与普通 XML、流式未闭合片段暂存。锚点不匹配即中止构建。
- 生产实证：事故会话「仰望星空」历史回看，数百行乱码墙消失、前后正文保留（`n1-history-clean.png`；DOM 断言 `]<]minimax[>` 不再可见）。
- 未覆盖：复制/导出等读取原始消息的界面仍可能含原始标记（第一期只修聊天气泡显示）。

### 部署记录
- 镜像 `yx-harness:chatfix-20261210`；镜像内实证 chat 补丁 ×2 处、settings variant 在包后滚动；`inst_0cee9339c411d003` healthy。
- 文件同步 6 个（Settings/CreditsPill/study-settings.test/patch-chat-text×2/Dockerfile）逐文件 sha256 通过；`.env` 备份 `/root/yx-backups/previewfix-20261210/.env.before-n1n2`。
- 沙箱外复核：material-design 44/44、patch 单测 4/4、typecheck/build 全绿。
- 旧镜像已删：previewfix、importv2；保留 chatfix（当前）+ simfix2（回滚）+ nobudget（prewarmed 在用）。
- 运维铸会话已吊销（DELETE 1，复核 count=0）。
