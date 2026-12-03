# P12 报告：种子模板比例对齐

工作区：`harness-poc/`（未修改 `upstream/`）
分支：`task/p12-ratio-align`
服务：研学数据后端 `http://127.0.0.1:8896`（已重启）、Harness `http://127.0.0.1:3180`（已重启）

## 0. 摘要

`ratioOk` 的失败不是「模型画错了」，而是**模板给出的 `imageGenArgs.aspect_ratio` 根本不在当前生图通道的产出集合里**。

- 12 个种子模板中，5 个本来就能对上；**7 个一直在请求通道产不出的比例**（21:9、16:9、4:3、3:4）。
- dsh-image-gen 的 `openai-compat` 通道在 `openaiCompatSizes: {}` 时回退到 `LEGACY_OPENAI_TABLE`，实际只会产出 **1:1 / 3:2 / 2:3**。其它比例会被插件**静默改写**成 1536×1024 或 1024×1536，但工具调用记录里仍保留原比例，画布检查就按原比例去比，必然失败。
- 修复后 `imageGenArgs` 只使用通道真正能产出的三个比例；`prompt` 同时写明「印刷画幅」「实际生成画幅」「裁切方向与保留比例」。条幅 4:1 无法由单次生成直接得到，按最接近的 3:2 生成，并明确标注为**主视觉底图**，成品需重新延展/排版，不伪造已满足 4:1。

## 1. 通道能力核查（先查清再改）

证据链：

| 位置 | 事实 |
| --- | --- |
| `dsh-home/profiles/study/cordis.patch.yml` | `provider: openai-compat`，`openaiCompatModel: gpt-image-2.6-flare`，`openaiCompatSizes: {}` |
| dsh-image-gen 0.12.5 `lib/index.js` `openAICompatTable()` | 配置表为空时回退 `LEGACY_OPENAI_TABLE` |
| 同文件 `LEGACY_OPENAI_TABLE` | `{ "1:1": 1024x1024, "3:2": 1536x1024, "2:3": 1024x1536 }` |
| 同文件 `openAIRequestSize()` | 比例不在表中时：横图 → `1536x1024`，竖图 → `1024x1536`，方图 → `1024x1024`（不报错） |
| 同文件 `generate_image` 参数 `aspect_ratio` 枚举 | 1:1、3:2、2:3、4:3、3:4、4:5、5:4、16:9、9:16、21:9 —— 这是**工具层**枚举，不是当前通道的产出能力 |

结论：当前部署下，`imageGenArgs.aspect_ratio` 可诚实取值的只有 **1:1 / 3:2 / 2:3**。写 16:9、21:9、4:3、3:4 不会报错，但实际拿到的是 3:2 或 2:3，属于「调用声称 A、产物是 B」。

## 2. 全量种子模板审计

「修复前 prompt」统一格式为：首句 `…画幅 {印刷比例}` + 末句 `画幅建议：生成时使用 {旧比例}，最终按 {印刷比例} 印刷比例裁切`。下表只摘录比例相关部分。

| # | 模板 | 物料 | 印刷尺寸 | 印刷比例 | 修复前 aspect_ratio | 修复前通道实际产出 | 修复前结论 | 修复后 aspect_ratio | 修复后生成尺寸 | 修复后裁切关系 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `tpl_seed_naturalist` 山野课堂 | poster | 600×900mm | 2:3 (0.667) | 2:3 | 1024×1536 (2:3) | 一致 ✅ | 2:3 | 1024×1536 | 无需裁切 |
| 2 | `tpl_seed_oriental` 寻迹古韵 | backdrop | 6000×3000mm | 2:1 (2.000) | 16:9 | 1536×1024 (3:2) | 声称 16:9、实际 3:2 ❌ | 3:2 | 1536×1024 | 上下裁切，保留约 75% 高度 |
| 3 | `tpl_seed_swiss-tech` 26 科技研学 | poster | 600×900mm | 2:3 (0.667) | 2:3 | 1024×1536 (2:3) | 一致 ✅ | 2:3 | 1024×1536 | 无需裁切 |
| 4 | `tpl_seed_retro-camp` 野外探索营 | flag | 1500×1000mm | 3:2 (1.500) | 3:2 | 1536×1024 (3:2) | 一致 ✅ | 3:2 | 1536×1024 | 无需裁切 |
| 5 | `tpl_seed_dopamine-labor` 劳动最光荣 | sign | 400×300mm | 4:3 (1.333) | 4:3 | 1536×1024 (3:2) | 声称 4:3、实际 3:2 ❌ | 3:2 | 1536×1024 | 左右裁切，保留约 89% 宽度 |
| 6 | `tpl_seed_ai-lab` AI 未来实验室 | backdrop | 6000×3000mm | 2:1 (2.000) | 16:9 | 1536×1024 (3:2) | 声称 16:9、实际 3:2 ❌ | 3:2 | 1536×1024 | 上下裁切，保留约 75% 高度 |
| 7 | `tpl_seed_long-march` 重走长征路 | banner | 4000×1000mm | 4:1 (4.000) | 21:9 | 1536×1024 (3:2) | 声称 21:9、实际 3:2 ❌ | 3:2 | 1536×1024 | 上下裁切，仅保留约 38% 高度；生成图只作主视觉底图 |
| 8 | `tpl_seed_camp-badge` 星空营学员证 | badge | 90×120mm | 3:4 (0.750) | 3:4 | 1024×1536 (2:3) | 声称 3:4、实际 2:3 ❌ | 2:3 | 1024×1536 | 上下裁切，保留约 89% 高度 |
| 9 | `tpl_seed_red-poster` 星火少年 | poster | 600×900mm | 2:3 (0.667) | 2:3 | 1024×1536 (2:3) | 一致 ✅ | 2:3 | 1024×1536 | 无需裁切 |
| 10 | `tpl_seed_wetland-banner` 湿地观鸟 | banner | 4000×1000mm | 4:1 (4.000) | 21:9 | 1536×1024 (3:2) | 声称 21:9、实际 3:2 ❌ | 3:2 | 1536×1024 | 上下裁切，仅保留约 38% 高度；生成图只作主视觉底图 |
| 11 | `tpl_seed_robot-flag` 机器人战队 | flag | 1500×1000mm | 3:2 (1.500) | 3:2 | 1536×1024 (3:2) | 一致 ✅ | 3:2 | 1536×1024 | 无需裁切 |
| 12 | `tpl_seed_farm-badge` 小小农场主 | badge | 90×120mm | 3:4 (0.750) | 3:4 | 1024×1536 (2:3) | 声称 3:4、实际 2:3 ❌ | 2:3 | 1024×1536 | 上下裁切，保留约 89% 高度 |

补充核对：

- 种子正文里只有 `tpl_seed_long-march` 的 compositionNotes 写了比例（「标语字号按 4:1 长宽比适配」），与印刷规格一致，不需要改；其余 11 个模板正文没有额外比例表述。
- 种子记录本身不存储 `imageGenArgs`，比例是 fill 时由物料规格推导的，因此**没有数据迁移**，也不需要改种子槽位。
- 5 个原就一致的模板（1、3、4、9、11）保持不变；7 个不一致的全部按「印刷规格 → 通道可产出集合」重新吸附。

## 3. 修复内容

### 3.1 比例映射（`study-mock/server/src/templates/model.ts`）

- `IMAGE_GEN_ASPECTS`（10 个工具枚举值）改为 `CHANNEL_ASPECTS`（当前通道真实可产出的 3 个值），并在注释里写明配置来源、回退表与静默改写行为，提醒换通道时同步。
- 新增 `channelAspectFor()`，仍用对数距离选最接近比例；`imageGenAspectFor()` 保留为兼容包装。
- 新增 `cropFor()`：当印刷比例 ≠ 生成比例时，算出裁切方向（上下/左右）与保留百分比。
- `buildPromptPackage()`：
  - 首句改为「实际印刷尺寸 …，**印刷画幅** …」，明确这是印刷事实；
  - 末段改为「**画幅要求**：生图通道只支持 1:1、3:2、2:3，与印刷画幅 X 最接近的是 Y（尺寸 px），请按 Y 生成；交付前按 X 裁切（裁掉上下/左右，保留约 N%），不要整体拉伸，主体/留白/文字集中在中央…」；
  - 比例差 > 1%（即需要裁切）时，`notes` 说明通道不支持 X、按 Y 生成、如何裁切；
  - 保留比例 < 60%（条幅 38%）时再加一条强提示：单次生成无法直接得到成品比例，生成图只作主视觉底图，成品需重新延展或排版。
  - 完全一致时写「按 Y（尺寸 px）生成，与印刷画幅一致」。

### 3.2 文档

`study-mock/server/API.md` 更新了 fill 响应示例与画幅说明：明确「工具枚举 ≠ 通道能力」，列出当前通道的 1:1 / 3:2 / 2:3 与回退行为。

### 3.3 质量检查失败后的引导（`plugins/study-execution-canvas`）

- `src/client/inspector.tsx`：检查面板的「发现的问题」在比例失败时显示
  `建议：回到对话让 Agent 按 {要求比例} 的正确画幅重新生成，或在成果展台点「重新生成」。`
  其它失败仍给通用的「在成果展台重新生成」建议；只加引导，不改检查结论。
- `src/client/model.ts`：画布「质量检查」节点的 note 在比例失败时显示
  `已自动检查 X/Y 张，有 N 张画面比例与要求不符——可回到对话让 Agent 按物料比例重新生成`；
  文件类失败时显示「有文件未通过检查——可在成果展台重新生成」。状态仍是真实的 failed。

## 4. 条幅 4:1 的取舍

- 当前通道可选集合只有 1:1、3:2、2:3；最宽是 3:2（1.5:1），与 4:1 差距很大。**没有 3:1、也没有 21:9 的真实产出**，所以不写 21:9。
- 选择 3:2 的理由：在对数距离上最接近 4:1，且是唯一横向宽幅选项；至少方向正确、主体可以横向展开。
- 代价：3:2 裁成 4:1 只剩约 38% 的画面高度。因此 prompt 要求「主体、留白和文字集中在中央横向带」，notes 明确「生成图只作为主视觉底图，成品需按 4:1 重新排版或延展，不要直接拉伸变形」。
- 这是**诚实的能力上限**，不是把 4:1 伪装成已满足：生成比例检查能通过（因为请求与实际一致），但印刷比例仍需后期工序。若业务要求单次直出 4:1，需要更换/新增支持超宽画幅的生图通道，或引入专门的延展/排版步骤。

## 5. 验证

### 5.1 测试与类型

```sh
cd study-mock/server && node --test --test-concurrency=1
# 77 tests, 71 pass, 0 fail, 6 skipped
cd study-mock/server && npx tsc -p tsconfig.json --noEmit      # exit 0
cd plugins/study-execution-canvas && npm test                  # 10/10 pass
cd plugins/study-execution-canvas && npx tsc --noEmit          # exit 0
cd plugins/study-execution-canvas && npm run build             # 成功
cd plugins/study-material-design && npx tsc --noEmit           # exit 0
```

`study-mock/server/test/templates.test.mjs` 新增一条全量测试：

- 遍历 12 个种子模板逐个 fill；
- 断言 `aspectRatio ∈ {1:1, 3:2, 2:3}`；
- 断言 `imageGenArgs.aspect_ratio === aspectRatio`；
- 断言 prompt 同时出现「印刷画幅 X」与「按 Y 生成」；
- 一致时出现「与印刷画幅一致」，不一致时出现「交付前按 X 裁切」且 notes 说明通道不支持 X；
- 条幅专项断言「保留约 38% 画面高度」与「成品需重新延展或排版」。

### 5.2 真实 fill（重启 8896 后）

`POST /api/templates/tpl_seed_long-march/fill`：

```
aspectRatio    = 3:2
imageGenArgs   = 3:2
printSizeMm    = 4000 × 1000 (4:1)
prompt 首句    = …实际印刷尺寸 4000 × 1000 mm，印刷画幅 4:1…
prompt 画幅段  = 生图通道只支持 1:1、3:2、2:3，与印刷画幅 4:1 最接近的是 3:2（1536x1024 px），
                 请按 3:2 生成；交付前按 4:1 裁切（裁掉上下，保留约 38% 画面高度），不要整体拉伸…
notes          = 生图通道不支持 4:1，将按最接近的 3:2（1536x1024）生成；印刷前需按 4:1 裁掉上下…
                 研学条幅的 4:1 画幅超出单次生图能力：3:2 底图只能保留约 38% 的高度，成品需重新延展或排版。
```

三处核对：印刷规格 4:1、`imageGenArgs.aspect_ratio` 3:2、prompt 明确写「按 3:2 生成」并对 4:1 给出裁切契约——不再有「调用说 A、通道做 B」的矛盾。

### 5.3 重启

- 8896：旧进程停止，`./start-mock.sh` 重启；listener PID 58848，日志 `/tmp/yx-mock-p12.log`，`/api/templates/:id/fill` 正常。
- 3180：旧进程停止，`./start-harness.sh` 重启；PID 59068，日志 `/tmp/dsh-study-p12.log`，无插件加载错误（画布客户端改动已重新 build）。
- 未触发任何真实付费生图。

## 6. 遗留与风险

1. **画布 ratioOk 检查的是「生成比例」，不是「印刷比例」**。`ExecutionWorkspace.tsx` 的 `expectedRatio` 优先取工具调用里的 `refs.aspect_ratio`，只有缺失时才回退物料印刷比例。这解释了为什么旧模板会被判失败：请求 21:9、产物 3:2。修复后请求与产物一致，检查通过；但 4:1 条幅的印刷比例仍靠 prompt/notes 里的裁切契约保证，画布没有验证裁切是否真的执行（「排版安全区域」仍是未检查项）。
2. **通道能力是部署配置**。若以后 `openaiCompatSizes` 填入更多比例，或切换到 `openai` provider（支持 7 个比例），`CHANNEL_ASPECTS` 必须同步，否则又会开始请求通道产不出的比例。代码注释已标注同步位置。
3. **条幅/背景板/手举牌/胸牌仍有裁切或重排成本**。这是当前生图通道的上限，不是本次改动能消除的；报告与 prompt 已如实说明，未把「生成图」说成「成品」。
4. **种子记录不需要迁移**。`imageGenArgs` 是 fill 时派生字段，历史模板记录不含比例，重启后自动使用新逻辑。

## 7. 改动文件

```
study-mock/server/src/templates/model.ts
study-mock/server/test/templates.test.mjs
study-mock/server/API.md
plugins/study-execution-canvas/src/client/inspector.tsx
plugins/study-execution-canvas/src/client/model.ts
P12-RATIO-ALIGN-REPORT.md
```
