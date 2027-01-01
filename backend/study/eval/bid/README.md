# 研学标书 18 项提取评测

## 目的

用一套可重复、确定性的评测衡量「十八项招标解析」在真实招标文件上的抽取质量：

- **调用链路与生产一致**：同一套 `BID_ITEMS` 的 system/user 提示词、`segmentText` 切块（默认 `config.bid.analysisChunkChars` = 24000）、`temperature 0.1`、`salvageJson`、逐块 `def.normalize`、`mergeResults` 合并、最终 `def.normalize`；按 `BID_ITEM_IDS` 注册顺序对每个样本跑满 18 项。`LiveBidLlm` 不向上游传 `max_tokens`，由推理模型自行决定输出预算；连接失败与 HTTP 408/425/429/5xx 最多有限重试 2 次。
- **Benchmark 可判定**：`benchmark.json` 固定数据集哈希、协议与通过门槛；报告附带 PASS/FAIL、逐门实测、参考基线与 `itemErrors`，详见 `eval/bid/BENCHMARK.md`。
- **评分不调用任何 LLM 裁判**：只对整理好的金标要点做正则检查，同样输入永远得到同样的分数。
- **区分解析损失与模型失误**：每条检查都会在样本解析出的 Markdown 里查一遍要点是否存在（`sourceAvailable`）；源文里找不到的要点记 `parser_loss`，不归咎模型，并单独给出源文本可得召回。
- **对 PDF 断行鲁棒**：匹配前去掉候选字段文本与解析 Markdown 两边的全部 Unicode 空白，金标正则可以直接写 `四天三晚`、`2025年07月18日` 这类跨行拆开的词。
- **产物可复查**：每次评测写出 JSON（逐项、逐样本、逐检查明细与失败列表）和 Markdown（中文摘要）。

## 文件布局

```
backend/study/
  eval/bid/
    corpus.json              样本清单（版本化：PDF 来源 URL、字节数、sha256、金标文件名）
    benchmark.json           Benchmark 定义：固定文件哈希、协议、通过门槛与参考基线
    BENCHMARK.md             Benchmark 口径、门槛、运行方法与模型结果
    gold/<goldFile>          每个样本的金标要点检查（GoldSample）
    cache/                   PDF 缓存（gitignore；--prepare 下载并校验）
    runs/                    评测报告 bid-eval-<mode>-<YYYYMMDD-HHMMSS>.json / .md（gitignore）
  src/bid/eval/
    types.ts                 评测领域类型
    scorer.ts                纯函数：resolveFieldText / normalizeForMatch / isSourceAvailable / scoreCheck / validateGoldSample / buildReport / renderMarkdownReport
    run.ts                   生产同构调用：runEvaluation / estimateCalls / safeErrorMessage
    benchmark.ts             纯函数：validateBenchmarkManifest / evaluateBenchmark
  scripts/bid-eval.mjs       CLI
  test/bid-eval.test.mjs     离线测试（不下载 PDF、不依赖真实缓存与金标、不调用真实模型）
```

## 指标口径与读法

金标检查 `GoldCheck` 用 `path` 指向该项**归一化结果**里的字段（点路径，数组自动展开：`items.name` 收集每个元素的 name，`items` 收集所有元素的标量；也支持 `items[0].name`）。`match` 里的正则必须全部命中解析出的整段字段文本才算 `hit`；任一 `notMatch` 命中，或 `match` 没全中，判 `wrong`。

### 空白归一（双方都做）

应用 `match` / `notMatch` 之前，**候选字段文本**和用于 `sourceAvailable` 的**解析 Markdown** 都会用 `normalizeForMatch(text) = text.replace(/\s+/gu, '')` 去掉全部 Unicode 空白（空格、换行、制表符、全角空格等）。中文招标 PDF 常把每个词/字符排成单独一行，因此金标正则直接写 `四天三晚`、`2025年07月18日` 就能跨行命中原文里的「四天\n三晚」。字段摘录（`actualExcerpt`）仍取自**未去空白**的字段文本（仅折叠为单空格并截断到 160 字），方便人读。

- 金标正则不要依赖字面空格或换行来限定边界；需要「中间可隔任意字符」时用 `.{0,N}`，数字千分位等可选符号用 `,?`。
- `\s*` 写法仍然可用：去空白后的文本里没有空白可匹配，恰好等价于「允许任意空白或换行」。
- `notMatch` 同样在去空白后的字段文本上匹配；`sourceAvailable` 不使用 `notMatch`。

### 源文本可得性（sourceAvailable）与 parser_loss

真实 PDF 解析会有未映射字形告警、乱码或丢字。为了让这类损失不被算成模型的错：对每条金标检查，用它的**全部 `match` 正则**（忽略 `notMatch`）在去空白后的该样本解析 Markdown 里做存在性查找——全部能找到则 `sourceAvailable: true`，否则 `false`，写进每条检查结果。`runEvaluation` 的每个运行结果会保留解析出的 Markdown（`sourceText`）；报告 JSON 只记录布尔值，不内嵌原文。

**判定规则（先判源文本，再看模型输出）**：

| 条件 | outcome | reason | 计入失败分类 |
|---|---|---|---|
| `sourceAvailable === false` | `miss` | `parser_loss` | 是（不是 `model_error` / `missing_value` / `wrong_value`） |
| 源文可得，但该项出错或缺失（`status === 'error'` / `result === null`） | `miss` | `model_error` | 是 |
| 源文可得，字段为空 / 路径不存在 | `miss` | `missing_value` | 是 |
| 源文可得，字段有值但 `match` 未全中或触发 `notMatch` | `wrong` | `wrong_value` | 是 |
| 源文可得，字段有值且 `match` 全中、未触发 `notMatch` | `hit` | — | 否 |

`sourceAvailable === false` 一律记 `parser_loss`，优先级高于其他分类：即使该项调用报错（本来是 `model_error`）、字段为空、字段抽到了值但不符合金标，甚至字段文本恰好命中了 `match`，都只记 `parser_loss`——模型没拿到完整源文时，这次检查无法归因于模型。

| 结果 | 含义 |
|---|---|
| `hit` | 字段有值，`match` 全中且未触发 `notMatch` |
| `miss` | 未命中；`reason` 为 `parser_loss`（源文缺该要点）、`model_error`（该项调用/JSON 解析/归一化失败）或 `missing_value`（字段为空或路径不存在） |
| `wrong` | 字段有值但不满足 `match` 或触发 `notMatch` → `wrong_value` |

- `recall` = hits / 全部 checks（**端到端口径**：`parser_loss` 留在分母里并算未命中）。没有检查项时为 `—`。
- `sourceAvailableRecall` = 仅 `sourceAvailable === true` 的检查中 hits / checks。分母为 0（全部检查都判为源文不可得，或没有检查项）时为 `—`。它回答「源文里确实有这条事实时，模型抽对的概率」，与端到端 `recall` 的差距主要来自解析损失。
- `parserLossChecks` = `reason === 'parser_loss'` 的检查数（即 `failureCounts.parser_loss`，也等于因 `sourceAvailable === false` 被判未命中的检查数）。
- `precision` = hits / (hits + wrongs)，分母为 0 时为 `—`。**只对金标检查覆盖的字段计算**，口径不受源文本可得性影响：未标注的字段即使漏抽或抽错也不扣分，所以它只是「已抽出的值不与金标矛盾」的乐观指标，不是字段级精确率。`parser_loss` 是 `miss` 不是 `wrong`，不进精度分母。
- `criticalRecall` / `highRecall` / `normalRecall`：按 `severity` 分组的 hits / checks（某级别没有检查项时为 `—`）。
- `itemCoverage` = 成功解析项数 / (样本数 × 18)。任一 chunk 的调用、JSON 解析或 `normalize` 抛错，该项记 `error` 并停止该项剩余 chunk，其余项继续；错误原因脱敏后保留在报告里。
- `calls` = 实际 `llm.complete` 调用次数（失败或 JSON 非法的那个 chunk 也计入）。

报告里各处的列：`## 总体指标` 同时列出 `recall`、`sourceAvailableRecall`、`parserLossChecks` 与失败的分类计数；`## 按解析项` 与 `## 按样本` 表含 `解析损失` 列，按样本表还含 `源文本可得召回`；`## 失败分析` 的分类表含 `parser_loss` 行。Markdown 顶部口径提示会写明上述启发式与去空白规则。

- **Mock 模式要怎么看**：Mock 模型返回固定的「（Mock）…」占位文本。拿它跑真实金标时，项覆盖率和调用数是真实链路证据，但结果是：源文里能找到该要点的检查通常是 `wrong_value`（有占位值，但与真实事实不符）或 `missing_value`；源文里本来就找不到该要点的检查会记 `parser_loss`。两者都**不代表任何真实模型的抽取质量**。Mock 只用来验证评测链路与评分逻辑。
- 金标是「关键要点召回清单」，不是穷尽标注；请以 `recall`、`sourceAvailableRecall` 与 `criticalRecall` 为主，`precision` 辅助判断是否抽错。若 `parser_loss` 占比高，应先修 PDF 解析/OCR，而不是调抽取模型。

## corpus.json 格式

```json
{
  "version": 1,
  "samples": [
    {
      "id": "shaanxi-2025-yanxue",
      "title": "样本标题",
      "filename": "shaanxi-2025-yanxue.pdf",
      "sourceUrl": "https://example.gov.cn/tender.pdf",
      "sha256": "<64 位十六进制小写 sha256>",
      "bytes": 438441,
      "goldFile": "shaanxi-2025-yanxue.json",
      "notes": "可选说明"
    }
  ]
}
```

- `filename` 只能是缓存目录内的文件名（不含路径）；每个样本用独立文件名。`goldFile` 是 `gold/` 内的相对路径。
- CLI 在评分前校验清单：`version` 必须为 1、id 唯一、`sourceUrl` 为 http/https、`sha256` 为 64 位十六进制、`bytes` 为正整数。

## 金标 GoldSample 格式

```json
{
  "sampleId": "shaanxi-2025-yanxue",
  "title": "样本标题",
  "checks": [
    {
      "id": "sha-budget",
      "itemId": "projectInfo",
      "path": "budget",
      "severity": "critical",
      "description": "预算金额 50 万元",
      "match": ["50\\s*万元|500,?000"],
      "notMatch": ["最高限价.{0,4}另行"]
    }
  ]
}
```

- `sampleId` 必须与清单样本 `id` 一致；`checks` 非空；检查 `id` 在样本内唯一。
- `itemId` 必须是 18 个注册标识之一：`projectOverview`、`projectInfo`、`buyerInfo`、`serviceRequirements`、`procurementList`、`qualificationReview`、`complianceCheck`、`responseFileRequirements`、`keyInfo`、`marginInfo`、`evaluationBid`、`techRequirements`、`businessScoring`、`discardedBids`、`signingProcess`、`terminationCondition`、`openBid`、`agentInfo`。
- `severity`：`critical` | `high` | `normal`。
- `match` / `notMatch` 是 **JS 正则源码字符串**（不带 `/.../` 定界符与 flags），空串或语法错误在校验期直接报错。
- 匹配前字段文本与解析 Markdown 会去掉全部 Unicode 空白（见上文「空白归一」），所以 `match` 里直接写连续文本即可（如 `四天三晚`、`2025年07月18日`），不要写 `四天\\s*三晚` 这类依赖空白的模式；`notMatch` 同样作用于去空白后的字段文本。
- `match` 里的每一条正则同时用于 `sourceAvailable` 检测：它们必须都能在**整份样本**解析 Markdown 的任意位置找到（不是只在目标字段里），找不到就记 `parser_loss`。因此 `match` 应写原文里真实出现的词句；不要放只在模型输出里才有的写法（例如 Mock 占位串），否则该检查永远被判 `parser_loss`。
- 金标校验先于缓存下载、PDF 解析和任何模型调用：坏金标不会花掉一次调用。

## 命令

在 `backend/study` 下执行（或 `npm run bid:eval -- <参数>`）：

```bash
# 1) 补齐缓存：下载缺失或校验不过的 PDF，校验字节数与 sha256 通过后原子写入缓存，然后继续本次评测（默认 mock）
node scripts/bid-eval.mjs --prepare

# 只准备缓存并看调用量估算（不跑评测、不写报告）
node scripts/bid-eval.mjs --prepare --estimate

# 2) 只估算调用量与输入字符数：打印 JSON（模型配置名与是否已配置，绝不含密钥），不发任何模型请求、不写报告
node scripts/bid-eval.mjs --estimate

# 3) 默认离线 Mock 评测（零外呼）：写 eval/bid/runs/bid-eval-mock-<时间戳>.json 和 .md
node scripts/bid-eval.mjs
node scripts/bid-eval.mjs --sample shaanxi-2025-yanxue --out-dir /tmp/bid-eval-run

# 4) 按 Benchmark 定义校准协议/哈希（Mock 演练永远 FAIL、退出码 2，不产生模型调用）
node scripts/bid-eval.mjs --mode live --estimate --benchmark eval/bid/benchmark.json
# 真实模型走 Benchmark：需 live 审批；换模型只改 ENHANCE_MODEL
BID_LLM_MODE=live BID_EVAL_LIVE_APPROVED=1 ENHANCE_API_KEY=... \
  node scripts/bid-eval.mjs --mode live --allow-live --benchmark eval/bid/benchmark.json
```

参数：

| 参数 | 说明 |
|---|---|
| `--mode mock\|live` | 默认 `mock` |
| `--sample <id>` | 可重复；只跑清单里的指定样本（按清单顺序） |
| `--prepare` | 下载缺失/校验不过的 PDF 到缓存并继续本次操作 |
| `--estimate` | 只输出 JSON 估算（模型配置名与是否已配置、样本数、每样本项数=18、每样本切块数、调用数、输入字符数）；不发模型请求、不写报告、不读金标 |
| `--allow-live` | 真实模型审批开关之一 |
| `--out-dir <dir>` | 报告输出目录，默认 `eval/bid/runs` |
| `--corpus <path>` | 覆盖清单路径；该清单所在目录下的 `gold/` 与 `cache/` 作为这份数据集的金标与缓存目录 |
| `--benchmark <path>` | 使用 Benchmark 定义：核对协议与固定文件哈希，跑完整考卷，报告写判定；不能与 `--sample` 或 `--corpus` 同用。完整说明见 `BENCHMARK.md` |

`--estimate` 需要先用缓存里的 PDF 解析出 Markdown 才能算切块数；如果缓存缺失会报错并提示 `--prepare`（不会自动下载）。只有显式 `--prepare` 且缓存缺失/无效时才会发起 PDF 下载；默认 Mock 评测在缓存齐全时不产生任何网络请求。

退出码：评测完成并写出报告为 0（未启用 benchmark 时解析项失败只记入报告，不算命令错误）；启用 `--benchmark` 且完成但未通过门槛为 2（报告已写出）；参数、清单、Benchmark 协议或哈希不符、金标、缓存、下载、PDF 解析、live 审批等错误为 1。

## 真实模型评测（live）审批门与费用警告

**真实调用会产生真实费用。** 先运行 `node scripts/bid-eval.mjs --estimate` 看 `totalCalls`（= 每样本切块数 × 18 之和；内置 3 个样本、每样本 2 块时是 108 次真实调用）与 `totalInputChars`（只算用户消息里的 Markdown 正文，不含系统提示词、模板文字与输出 token）。建议先用 `--sample` 只跑一个样本。

启动 live 前必须**同时**满足（缺任何一项 CLI 立刻以 1 退出，不下载、不解析、不构造 `LiveBidLlm`、不调用模型）：

1. `--mode live`
2. `--allow-live`
3. 环境变量 `BID_EVAL_LIVE_APPROVED=1`（人工批准本次付费调用）
4. 环境变量 `BID_LLM_MODE=live`（与生产一致的双重开关）
5. 文本模型已配置：`ENHANCE_API_KEY`（或本地 `backend/study/config.local.json` 的 `enhance.apiKey`；端点与模型沿用 `ENHANCE_BASE_URL` / `ENHANCE_MODEL`，默认 `https://api.openai.com/v1` / `gpt-4o-mini`）

```bash
BID_EVAL_LIVE_APPROVED=1 BID_LLM_MODE=live ENHANCE_API_KEY=... \
  node scripts/bid-eval.mjs --mode live --allow-live --sample <id>
```

审批失败信息只说明缺了哪个条件，不打印任何密钥值；报告与错误信息里的异常文本也做了脱敏（`Bearer …`、`sk-…`、`token=…`）。`--mode live --estimate` 不发模型请求，因此不要求 live 审批。

## 如何新增样本与金标

1. 准备 PDF，记录大小与哈希：`wc -c < x.pdf`、`shasum -a 256 x.pdf`。把文件以清单里的 `filename` 放进 `eval/bid/cache/`（或直接交给 `--prepare` 按 `sourceUrl` 下载并校验；下载跟随重定向，使用普通浏览器 User-Agent，校验失败不会覆盖旧缓存）。
2. 在 `eval/bid/corpus.json` 的 `samples` 里追加条目。
3. 在 `eval/bid/gold/<goldFile>` 写 `GoldSample`：每个解析项挑关键事实，`path` 指向归一化结果的字段名；正则兼容原文的合理写法（如 `50,?000`、日期分隔符 `[年./-]`；空白已被去掉，跨行拆开的 `四天三晚` 直接连着写，不要依赖字面空格或换行）；用 `notMatch` 排除张冠李戴。`match` 要能仅在整份解析 Markdown 里找到，否则该检查会被记为 `parser_loss`。
4. 先 `node scripts/bid-eval.mjs --sample <id> --estimate` 核对切块与调用数，再跑 `--mode mock` 确认链路与金标都能通过校验，并核对 `sourceAvailable` / `parser_loss` 是否符合预期（Mock 报告里若某检查是 `parser_loss`，说明该要点在解析后的 Markdown 里找不到，先检查 PDF 解析结果与金标正则写法），最后才走 live 审批。

## 当前局限

- 金标是「关键要点召回清单」，不是穷尽标注；未标注的字段不进入任何指标，`precision` 偏乐观。
- **`sourceAvailable` 是正则存在性启发式，不是解析正确性的证明**：它只看每条检查的 `match` 正则能否在去空白后的解析 Markdown 任意位置找到（忽略 `notMatch`），分不清三种情况：(a) 解析真的丢字、乱码或字形未映射；(b) 金标正则的写法与原文措辞/格式不一致（例如原文写「伍万元」而正则只认 `50,?000`）；(c) 该事实只出现在 PDF 的图片里、解析器本就不输出。命中只说明「去空白后的源文里有这段文本」，不说明它出现在正确位置或语义完整。因此 `parser_loss` 应读作「源文文本里找不到该要点，待人工确认是解析损失还是金标写法问题」，`sourceAvailableRecall` 是剔除了这类不可得检查后的召回，与端到端 `recall` 一起看才有意义。
- 正则对措辞与格式敏感，不理解同义改写或数值等价（`50,000` 与 `50000`、`伍万元` 需要在 `match` 里自行兼容）；可能把等价写法误判为 `wrong_value`。去空白后字面空格无法匹配，若原文确实含空格而正则写了字面空格会判 `wrong_value`。
- 路径解析把整个字段（含数组所有元素）拼成一段文本：一条检查的两个 `match` 可以分别命中不同数组元素，这是召回清单口径，不是字段级精确校验。
- 逐项顺序调用，无并发。`LiveBidLlm` 仅对连接失败与可重试 HTTP 状态最多再试 2 次（800 ms、2,500 ms）；超时、空输出、截断、输出 JSON/结构校验失败不重试。同一 `checks` 的 `model_error` 只说明该次运行失败，具体脱敏错误见报告 `itemErrors`。temperature 0.1 也不是确定性的，跨次/跨模型比较应重复运行并保留每次报告（`runs/`）。
- 成本估算只统计用户消息中 Markdown 正文字符（切块 × 18），不含系统提示词、模板文字与输出 token；真实计费以模型供应商口径为准。
- `runs/` 被 gitignore，官方真实运行产物只在本机；已记录的真实指标、残余失败与限制见 `BASELINE.md` 与 `BENCHMARK.md`。`--benchmark` 只固定这一次 3 样本考卷，通过不表示稳定或可无人复核出稿。
