# 物料批量生成后台化 — 交接文档（交给 Codex 开发）

> 写于 2026-12-19，作者 Devin（本机会话）。读者：接手开发的 Codex。
> 目标：让你零上下文开工。先读完本文再动手；文中所有断言都附文件:行号证据，若代码与本文不符，以代码为准并更新本文。

---

## 1. 任务定义（用户原话转述）

用户实测发现：**当前物料批量生成是串行的，且点击批量生成后必须停留在等待页面，无法在后台继续生成**。用户要求改成：批准后生成在服务端后台进行，用户可以离开页面，回来后看结果。

### 根因（已确诊，勿重复诊断）

`plugins/study-material-design/src/client/studio/batch.ts` 的 `runBatch`（line 149）是**浏览器端 for 循环**：逐张串行，每张通过 `waitForImage`（line 93）以 150ms 间隔轮询画布宿主状态机（line 115）。关掉标签页/切换页面，编排循环当场死亡；批量期间画布被独占。这不是 bug，是当前实现的架构形态——**执行编排活在浏览器里**。

### 验收标准（用户视角）

1. 在物料清单批准批次后，关掉浏览器/切走页面，生成继续在服务端推进；
2. 物料清单行实时反映进度（回到页面能看到每张的状态）；
3. 每张生成完成后自动走既有的保存候选/合成管线，行状态推进到待验收；
4. 不破坏既有纪律：批次批准仍是唯一硬成本闸、失败不自动重试、内容变更使批准失效。

---

## 2. 仓库与环境现状（开工前先对齐）

### 分支与工作树

- 工作树：`/tmp/yx-integration`（git worktree），分支 `feat/studio-print-pipeline`
- 最新提交 `d7ae7e8`；**⚠️ 工作树当前有 ~412 行未提交改动（24 文件 + 3 个未跟踪文件）**——这是印刷管线印前证明系统（`print-proof.ts`）、OCR 底图反检、客户端印刷对话框（`PrintDialog.tsx`/`print-api.ts`）等 M2/M3 工作，印刷相关测试已验证全绿。**开工第一件事：与项目负责人确认这批改动的处置（建议：跑全量测试后提交，再继续）**。
- 上游主仓库：`/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc`（生产血统在 `task/cloud-wave2` 系列，本分支基于其上的印刷管线分支）

### 测试纪律（每个改动后必跑）

```bash
cd /tmp/yx-integration/study-mock/server && node --test test/   # 服务端全量（当前 414+ 项）
cd /tmp/yx-integration/plugins/study-material-design && npm test && npm run typecheck && npm run build
```

- 客户端 `materials.ts`/`prompts.ts` 是服务端版本的**逐字镜像**，由 `scripts/sync-studio-core.mjs` 同步，不一致即测试失败——**永远改服务端权威版再同步，不要直接改镜像**。
- ⚠️ **费用红线**：生图连真实付费渠道（tokenfree），测试一律 mock/假生成；任何真实付费出图必须用户明示授权并逐张记账。本地试验台没有积分闸（积分强制在云端网关层），本地点「生成」烧的是真实 tokenfree 额度。

### 本地测试台（现成可用，若进程已死按此重建）

- 研学后端：`127.0.0.1:8921`，日志 `/tmp/yx-test-backend.log`
  启动 env：`PORT=8921 TENANT_AUTH_MODE=off YX_LOCAL_TRUST_BROWSER=1 YX_DATA_DIR=/tmp/yx-studio-test/data NODE_ENV=development YX_UPSCALE_LOCAL=on STUDIO_LLM_API_KEY=<minimax key> STUDIO_LLM_BASE_URL=https://api.minimaxi.com/v1 STUDIO_LLM_MODEL=MiniMax-M2.7`
- Harness：`127.0.0.1:3321`，日志 `/tmp/yx-test-harness.log`，DSH_HOME=`/tmp/yx-studio-test`，token 登录 URL 从日志取（一次性，过期需重新取）
- 凭据 refs 在 `/tmp/yx-studio-test/dsh/.credentials.yaml`：`MINIMAX_CN_API_KEY`（文本，MiniMax-M2.7 可用）、`DSH_IMAGE_GEN_OPENAI_COMPAT_KEY`（tokenfree 生图 key）
- tokenfree `https://creative.tokenfree.dev/v1` 是**纯生图网关**（无聊天模型），模型用 `gpt-image-2.6-sunburst`；DeepSeek key 余额不足（402）勿用
- 详细搭建规程见 `AGENTS.md` 的「本地起一个真实 Harness 点界面」节

---

## 3. 现有架构精确盘点（这些都已经建好，不要重建）

### 3.1 服务端批准/派单链（完整，生产级）

`study-mock/server/src/studio/sheet.ts` + `routes.ts`：

| 机制 | 位置 | 语义 |
|---|---|---|
| `approveRun` | sheet.ts:541 | 用户批准批次：原子写入 `run`（含 `approvedKey` 内容指纹、`inputs`{model, ratios, scenePlan, useHero, visualSpecRevision, heroAssetId}）。只能用户操作（`actor !== 'user'` → 403）。`RUN_LIMIT = 20`（sheet.ts:515）|
| `generationKey` | sheet.ts:117 | 模型+参数指纹，防重复扣费的核心 |
| `dispatchInput` | sheet.ts:446 | 派单前校验：内容/视觉规范/主视觉在批准后变化 → 409 `approval_outdated` |
| `POST .../items/:rowId/dispatch` | routes.ts:197 | **一次性派单**：服务端按当前事实重算最终提示词+generationKey，与批准指纹比对一致才消费批准（`claimedAt` 写入即作废）。同一行只能派发一次 |
| `cancelRun` | sheet.ts（approveRun 之后） | 用户停批次：未派发（claimedAt=null）的行收回批准；**已派发的不动**（图可能已在生成、已扣费）|
| `POST .../sheet/runs` | routes.ts:239 | 创建批次 |
| `POST .../runs/:runId/cancel` | routes.ts:278 | 停批次 |
| `withOutputCheck` | sheet.ts | 归档时出稿自检：像素、请求比例与成品差值、按成品尺寸折算印刷精度 |

### 3.2 Agent 侧执行工具（已建好，含全部纪律）

`plugins/study-material-design/src/index.ts` 的 `study_generate_approved_image`（line 268）：

- 参数只有 `projectId` + `rowId`；**服务端权威提示词/比例/模型全部来自派单，Agent 无法篡改**
- 领取派单**前**先做全部可逆校验（行在批次内、未派发、批准未失效、宿主生图工具存在、主视觉可读且是 PNG/JPEG）——任何一项失败都不消耗批准
- 领取后再做派单一致性核对（模型/主视觉与批准时一致）+ 宿主工具 schema 参数校验
- **直接调 `definition.execute(toolArgs, exec)` 而非 `ctx.tools.execute`**（index.ts:346 注释是有意的：共享 pipeline 拿不到 `savedTo`/`attachmentId` 结构化结果）
- 失败纪律写死在错误文案里：不自动重试、请用户核对是否已出图、重新批准

`plugins/study-material-design/src/studio-tools.ts` 的清单工具群（`study_sheet_get/add/update/prompt`）已经把批次状态机教给 Agent：claimed「不要再生成第二次」/ valid「只有一次」/ outdated「批准失效」（line 106）。

### 3.3 浏览器批量循环（要被替代的旧路径，但其中纪律要继承）

`batch.ts` 的防御设计（**迁移时必须保留这些语义**）：

- 每张提交前重新核对积分单价（`unitPrice` line 72）和视觉规范版本——管线一变坏立即止损，不烧穿积分
- 每项在动清单行与花钱之前先经只读 prompt 接口预检，核对主视觉/单价/提示词与预览一致，**不一致即整批中止**（line 199「清单内容与预览不符，已停止提交」）
- 历史保存失败时该项标「已生成，需核对」并中止后续（line 217）
- `saveBatchDraft`（line 135）：生成后保存候选素材+合成，行推进到待验收

### 3.4 宿主生图工具关键事实（后台化可行性证据）

对 `dsh-image-gen`（第三方包，不 fork）的逆向结论：

- `generate_image`/`edit_image`/`generate_images` 的 `execute` 在 **harness 服务端进程**执行，返回结构化结果（`savedTo`/`attachmentId`）——证据：`study_generate_approved_image` 在 Agent 会话里就是这么拿到结果的
- `exec.agent` 在 image-gen 里只被 harness 核心的派发机器（run_code/子调用日志）引用，**生图执行本身不依赖 Agent 会话**；凭据是插件注册时 inject 进闭包的（`inject: ["tools","attachments","credentials"]`）
- ⚠️ **待验证项**：脱离 Agent 会话用最小 `exec`（如仅 `{signal}`）调 `definition.execute` 是否可行——这是方案 A 的命门，开工第一天用测试台实证（见 §6）

---

## 4. 缺口分析（真正要建的东西）

1. **没有任何服务端执行器**：`POST /sheet/runs` 只是写入批准，不会触发任何执行。目前执行只有两条路：浏览器循环（要被替代）、Agent 会话里手动调 `study_generate_approved_image`（需要用户在对话里驱动）
2. **批次行状态推进断档**：生成后清单行停在「已发起生成」，候选保存/合成/验收推进依赖浏览器在场（hindsight 遗留缺口原文：「批量生成后清单行仍停在已发起生成，归档要另做一步；自检不过自动重做未做——怕烧积分」）
3. **无并发**：串行是防御性设计（见 3.3），但服务端执行后可以安全地放开到 2-3 并发（设计决策，见 §5.4）

---

## 5. 设计方案

### 5.1 方案对比（推荐 A）

**方案 A（推荐）：harness 插件宿主侧确定性执行器**

study-material-design 的宿主插件就跑在 harness 服务端进程里，已经持有 `ctx.tools` 注册表、已经通过 `study-api.ts` 调研学后端。执行器是插件宿主侧的一个后台循环：

```
触发（轮询或批准后的 ping）→ 从研学后端读「已批准未派发」的行
→ 逐行：派发校验（复用 dispatch 端点）→ 调 generate_image/edit_image 的 definition.execute
→ 保存候选素材 + 走合成管线 → 更新行状态 → 下一行
```

- 优点：**零 LLM token 消耗**、确定性、重启可恢复（状态全在清单行里）、与 `study_generate_approved_image` 完全同一条执行路径（把它 line 283-368 的领取+执行核心抽成共享函数，Agent 工具和后台执行器共用——不要复制粘贴出两份纪律）
- 风险：最小 exec 可行性待验证（§3.4）；harness 插件宿主侧跑后台定时器没有先例（需确认插件宿主生命周期，找不到就用最小 watchdog 模式）

**方案 B（备选）：派生 Agent 会话执行**

批准后由服务端派生一个 Agent 会话，指示它逐行调 `study_generate_approved_image`。

- 优点：执行代码零新增（工具现成）
- 缺点：每批消耗 MiniMax token（用户已知悉但能不花就不该花）；依赖 harness 会话派生的内部机制（harness 有 goals/jobs/schedule 插件加载记录但未探索）；失败模式不如确定性代码可控
- 定位：方案 A 验证失败时的退路；或作为「生成后需要 Agent 判断」的高级场景的补充

### 5.2 触发机制（方案 A 内）

- **主通道：轮询**。插件宿主每 N 秒（建议 5-10s）向研学后端查询「已批准未派发」的行。重启自愈、无需新通道、天然支持多项目。注意插件宿主调研学后端的认证姿势与 `study-api.ts` 现有工具调用一致
- **加速通道（可选）**：批准窗口确认后由 UI 向插件宿主发一次 ping，消除轮询延迟。只是优化不是必需

### 5.3 必须继承的纪律（逐条对照实现）

1. **批次批准（generationKey 原子消费）仍是唯一硬成本闸**——执行器不得绕过 dispatch 端点，不得自己拼提示词
2. **逐行前预检**（继承浏览器循环的止损语义）：重读行、验 `run.valid`、核对单价与视觉规范版本未变——任一不符**整批中止**并如实标记原因
3. **失败不自动重试**：生图失败/宿主 schema 拒绝，该行如实标记失败原因，继续或中止按批次策略（建议：单行失败不拖死整批，但连续 2 行同类失败则中止——管线大概率坏了）
4. **取消语义**：每行开始前检查批准是否仍在（`cancelRun` 会剥掉未派发行的批准，执行器自然停下）；已派发的行不动（钱可能已花）
5. **人工四确认边界不可逾越**：定清单、选主视觉、批准花费、**选定成品**是人工的——执行器生成的是**候选**，行推进到「待验收」，**绝不自动归档/自动选定**
6. **崩溃对账（最难的边缘案例，必须显式设计）**：派发已消费（claimedAt 写入）但进程在生图返回前死掉——钱是否花了不可知。**保守纪律：绝不自动重新生成**；行标记为「已派发但结果未知」，UI 引导用户核对素材中心后决定是否重新批准。可以在执行器自己的 journal 里记录派发时间窗辅助对账，但 v1 不做自动恢复

### 5.4 并发决策

v1 保持**串行**（继承防御语义，先证明后台化本身正确）；把并发度做成配置项，验证稳定后再开 2-3。注意积分闸在云端网关按次扣，并发不削弱成本闸。

### 5.5 进度呈现

清单行状态机就是进度看板：界面已有「助手改清单后 5 秒内同步」的轮询。v1 不需要新 UI 组件；批量窗口可以加一个「后台执行中」的汇总条（可选）。

---

## 6. 验证计划（按序执行，每步有证据再推进）

1. **命门验证**（第一天）：测试台里写最小脚本，脱离 Agent 会话以最小 exec 调 `generate_image` 的 `definition.execute`——成功则方案 A 成立；失败则查清 exec 里到底什么是必需的，或转方案 B。**此步用 mock 或最便宜参数，真实出图需用户授权**
2. **单元/集成测试**：studio-bench 试验台的生图本来就是假的（「界面组件与后端是真的、只有生图是假的」），在其上建执行器测试：批准→执行→候选落库→行状态推进、整批中止、取消、崩溃对账标记
3. **全量回归**：服务端 `node --test` + 插件 `npm test && npm run typecheck && npm run build` 全绿
4. **真实联调**（需用户授权，烧真钱逐张记账）：测试台批准 2-3 行小批次，关浏览器，验证后台推进与行状态

---

## 7. 必读资料（按优先级）

| 资料 | 位置 |
|---|---|
| 本项目工作指南（约定、铁律、部署生死线） | `/tmp/yx-integration/AGENTS.md`（尤其「批次批准是唯一硬成本闸」「物料清单上的两条内容规则」「谁是用户：浏览器操作证明」节） |
| Hindsight 前史页（物料层 Agentic 化全景，含遗留缺口清单） | hindsight `kp-2098a23ab29f4b89ae8080daed02eb0d`——搜索先于动手 |
| 印刷管线计划（本分支主线，含汇聚架构） | `docs/plans/2026-12-18-studio-print-pipeline.md` |
| 批量生成历史（PR #13/#15 记载的设计决策与评测基线） | 上文 hindsight 页「物料批量生成」「PR #15」段 |

## 8. 明确非目标（不要顺手做）

- **三档提示词策略重写**（艺术标题回模型画/信息字程序叠/禁止加字契约）：已有 20 样本基准数据支撑（108/108 字段正确），但**用户尚未拍板**，是独立工作件。本任务只动执行编排，不碰提示词契约
- 条幅印前的内容感知裁切（模型留白烘焙进底图问题）——已记录为候选问题，不在本任务
- GPU 超分部署、M3 模型路由表/草稿成本阶梯——阻塞在采购/密钥决策
- Agent 会话派生机制深挖——除非方案 A 命门验证失败

## 9. 交接时的未决事项（需要用户/负责人拍板）

1. 工作树里 412 行未提交的印刷管线工作如何处置（建议先提交）
2. 单行失败后的批次策略：跳过继续 vs 中止（本文建议：单行失败跳过、连续同类失败中止——可待评审）
3. 崩溃对账的 UI 呈现粒度（v1 保守文案即可）
