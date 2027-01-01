# 研学标书提取 Benchmark — `bid-extraction-18` v1.0.0

这是给「研学标书 18 项结构化提取」设的固定考卷与通过线。模型只看解析后的招标 Markdown，按生产同一套提示词、切块、归一化输出 18 项结构化结果；确定性金标正则打分，不用 LLM 裁判。它不评价方案正文写作，也不评价上传、确认、汇编等产品链路。

- 机器定义：`eval/bid/benchmark.json`
- 评测样本与金标：`corpus.json`、`gold/*.json`
- 执行器：`backend/study/scripts/bid-eval.mjs --benchmark`
- 判分代码：`src/bid/eval/benchmark.ts`、`src/bid/eval/scorer.ts`

## 1. 考卷固定了什么

| 项 | 固定值 |
|---|---|
| 样本 | 3 份真实公开招标 PDF：陕西杨陵、永州第一次、永州第二次（同一项目重招），共 2 个不同项目 |
| 金标 | 151 条要点：critical 46、high 78、normal 27 |
| 提示词 | `PROMPT_VERSION=v2`（保证金否定语义、完整资格条件、服务内容细节） |
| 切块 | 每块 24,000 字符，生产同款 `segmentText`，每项 2 块 |
| 温度 | 0.1 |
| 项数 | 18 项全部跑满，不允许只挑项 |
| 调用量 | 每样本 18 项 × 2 块 = 36 次，全量 108 次（重试另计） |
| 真实输出上限 | 由上游模型决定，适配器不传 `max_tokens` |
| 瞬时重试 | 连接失败与 HTTP 408/425/429/5xx 最多再试 2 次，等 800 ms、2,500 ms；超时、空输出、截断、其他 4xx 与输出结构错误不重试 |
| 模型入口 | 同一套 `ENHANCE_BASE_URL` / `ENHANCE_MODEL` / `ENHANCE_API_KEY`；模型只换 `ENHANCE_MODEL` |

`benchmark.json` 固定 `corpus.json` 与 3 个金标文件的 sha256，协议固定提示词版本、切块、温度与项数。CLI 在读取缓存、金标、调用任何模型之前核对：

1. 当前代码的 `PROMPT_VERSION`、`analysisChunkChars`、`EVAL_TEMPERATURE`、`BID_ITEM_IDS.length` 与定义一致；
2. 固定文件的字节哈希一致，且 corpus 中每个样本的金标都在固定列表里；
3. 不允许与 `--sample` 或 `--corpus` 同用，必须跑完整考卷。

任何一项不满足就退出码 1，不产生报告、不消耗模型调用。

## 2. 怎么判分

- 金标是「关键要点召回清单」，按正则检查归一化后的字段文本；去空白后匹配，支持 `notMatch` 排除张冠李戴。
- `recall = hits / 151`，端到端口径，缺失、抽错与 `parser_loss` 都算未命中。
- `criticalRecall` / `highRecall` / `normalRecall` 按严重度分别计算。
- `precision = hits / (hits + wrongs)`，只覆盖已标注字段，是偏乐观口径，不是字段级精确率。
- `itemCoverage = success 项数 / 54`。
- `parser_loss`：金标正则连解析后的源文都找不到，属于考卷/解析可得性问题，不归咎模型。
- 每次失败项的具体错误文本（已脱敏）写入报告 `itemErrors`，避免只看到 `model_error` 却不知道是 HTTP、JSON 还是结构问题。

### 通过门槛

六道门全部通过且运行模式为 `live`，才判 **PASS**：

| 门槛 | 要求 | 理由 |
|---|---|---|
| `parserLossChecks` | `= 0` | 考卷前提：151 条要点必须都能在源文里找到，否则先修解析或金标，不比较模型 |
| `criticalRecall` | `≥ 100%` | 预算、截止时间、保证金、资格红线等关键事实不允许漏 |
| `recall` | `≥ 95%` | 总体要点至少抽到 95%，允许少量非关键失误 |
| `highRecall` | `≥ 95%` | 重要事实不能成片丢失 |
| `precision` | `≥ 95%` | 防「多填多错」：抽出的金标字段不能大量与原文矛盾 |
| `itemCoverage` | `≥ 95%` | 54 个应跑项至少 52 项成功，防靠报错逃避评分 |

`normalRecall`、`sourceAvailableRecall` 与耗时照常报告，不设门槛。门槛是项目验收约定，不是从大样本统计推出的置信界。`--mode mock --benchmark` 可验证定义与报告链路，但 Mock 运行永远判 FAIL、退出码 2。

CLI 退出码：`0` 完成且（未启用 benchmark 或通过）；`2` 完成但 Benchmark 未通过（报告已写出）；`1` 参数、协议、哈希、缓存或执行错误。

## 3. 怎么跑

在 `backend/study` 下，先离线核对定义与调用量（不调用模型）：

```bash
node scripts/bid-eval.mjs --mode live --estimate --benchmark eval/bid/benchmark.json
```

通过本机 magpie 换模型跑全量（真实调用，需用户批准；示例里的 key 只是回环非空占位，不是真实密钥）：

```bash
ENHANCE_BASE_URL=http://127.0.0.1:3425/v1 \
ENHANCE_MODEL=<gateway model id> \
ENHANCE_API_KEY=<loopback-placeholder> \
BID_LLM_MODE=live BID_EVAL_LIVE_APPROVED=1 \
  node scripts/bid-eval.mjs --mode live --allow-live --benchmark eval/bid/benchmark.json
```

报告写到 gitignored `eval/bid/runs/bid-eval-live-<时间戳>.{json,md}`，含 Benchmark 判定、逐门实测、参考基线差值、逐项与逐样本指标、失败摘录和 `itemErrors`。真实调用费用由所用路由结算，本仓库不计量金额；不要把任何 provider 密钥写进提交或报告。

## 4. 参考基线

DeepSeek V4.1 Flash（`minimax-code/DeepSeek-Flash`）2027-01-01 全量运行 `bid-eval-live-20270101-051337`，在本 Benchmark 设置之前测得，作为历史参考，不参与新模型的判定。

| 指标 | 参考值 | 门槛 |
|---|---:|---:|
| 项 success / error | 53 / 1（itemCoverage 98.1%） | ≥ 95% |
| hits / misses / wrongs | 148 / 1 / 2 | — |
| recall | 98.0% | ≥ 95% |
| criticalRecall | 100.0%（46/46） | = 100% |
| highRecall | 97.4% | ≥ 95% |
| normalRecall | 96.3% | 报告 |
| precision | 98.7% | ≥ 95% |
| parserLossChecks | 0 | = 0 |
| 调用 / 耗时 | 108 / 983,036 ms | 报告 |

参考基线仍有一条 high `model_error`（永州第二次 `signingProcess`）与两条 `wrong_value`（永州第二次 `serviceRequirements`），不是满分。

## 5. 结果

同一 v1.0.0 协议、同一 3 份样本、每模型一次全量。每次只代表单次运行，不是稳定性均值；未做重复方差、等价改写或跨地区泛化。

| 模型 | 日期 | 运行报告 | 判定 | 项成功 | recall | criticalRecall | highRecall | normalRecall | precision | parserLoss |
|---|---|---|---|---|---:|---:|---:|---:|---:|---:|
| DeepSeek V4.1 Flash（`minimax-code/DeepSeek-Flash`） | 2027-01-01 | `bid-eval-live-20270101-051337` | 参考基线；六门均达线 | 53/54 | 98.0% | 100.0% | 97.4% | 96.3% | 98.7% | 0 |
| MiniMax-M4（`minimax-code/MiniMax-M4`） | 2027-01-01 | `bid-eval-live-20270101-061837` | **FAIL**；3/6 门通过 | 52/54 | 92.1% | 91.3% | 93.6% | 88.9% | 99.3% | 0 |

原始报告留在本机 gitignored `runs/`，均为 v1.0.0 冻结口径下的单次全量。

### MiniMax-M4 首测（2027-01-01）

同一个本机 magpie 路由只把 `ENHANCE_MODEL` 换成 `minimax-code/MiniMax-M4`，协议、数据、判分未动。耗时 2,691,495 ms（44 分 51 秒，约参考基线 16 分 23 秒的 2.74 倍），实际 `llm.complete` 调用 107 次：有一个解析项在首块超时后按生产语义停止该项剩余块。

逐门结果：

| 门槛 | 要求 | 实测 | 结果 |
|---|---:|---:|---|
| parserLossChecks | = 0 | 0 | PASS |
| criticalRecall | = 100% | 91.3%（42/46） | FAIL |
| recall | ≥ 95% | 92.1%（139/151） | FAIL |
| highRecall | ≥ 95% | 93.6%（73/78） | FAIL |
| precision | ≥ 95% | 99.3%（139/140） | PASS |
| itemCoverage | ≥ 95% | 96.3%（52/54） | PASS |

按样本：

| 样本 | 项成功/出错 | 命中/总 | recall | criticalRecall | highRecall | normalRecall | 耗时(ms) |
|---|---|---|---:|---:|---:|---:|---:|
| shaanxi-2025-yanxue | 18/0 | 47/47 | 100.0% | 100.0% | 100.0% | 100.0% | 838,211 |
| yongzhou-2026-yanxue | 17/1 | 47/52 | 90.4% | 100.0% | 92.9% | 66.7% | 883,442 |
| yongzhou-2026-yanxue-second | 17/1 | 45/52 | 86.5% | 73.3% | 89.3% | 100.0% | 969,838 |

失败构成：`model_error=11`、`wrong_value=1`、`missing_value=0`、`parser_loss=0`。报告新增的 `itemErrors` 记下了两处调用级错误：

1. **永州第一次 `serviceRequirements`：结构化输出不合约定。** 两段调用都返回后归一化报 `serviceRequirements.content 应为数组`，整项记失败，连带该样本服务需求的 5 条检查（high 2、normal 3）全部记 `model_error`。属于模型没有按提示词给出数组字段，不是路由失败；当前生产归一化遇错即整项失败，没有保留部分字段。
2. **永州第二次 `discardedBids`：超时。** 第一块调用 120,022 ms 后报「文字模型这次想得太久，超时了」，超时不属于可重试错误，该项停在第一块、没有跑第二块，连带废标条款 6 条检查（critical 3、high 3）全部记 `model_error`。
3. **永州第二次 `keyInfo` 的 1 条 critical `wrong_value` 是金标格式覆盖不足。** 官方摘录显示模型抽到 `获取竞争性磋商文件…2026年4月27日14:30（北京时间）` 等时间节点，其中包含 `2026年4月27日14:30`；冻结金标只接受 `2026年4月27日14时30分` 或 `2026-04-27T14:30` 这类写法，没覆盖「年月日 + 冒号时刻」。按冻结口径它记 `wrong_value`，官方分不变。敏感性仅作说明：若把这一条按语义等价的 `hit` 计，非官方结果为 hits 140、wrongs 0、recall 92.7%、criticalRecall 93.5%、highRecall 93.6%，precision 变成 100.0%（分母只有命中，更乐观）；**criticalRecall、recall、highRecall 三门仍不过，最终仍 FAIL**。下一版 Benchmark 应扩大日期的等价写法并重新评定，而不是在看到结果后修改 v1.0.0。

结论：MiniMax-M4 在陕西样本 47/47 全中，precision 门槛也通过；但这次运行在永州两份出现结构化输出不合约定与超时，加上一条日期写法判负，未达到 v1.0.0 的三门召回线。按当前生产链路与 Benchmark，**DeepSeek V4.1 Flash 仍是更稳的选择**；该判断只覆盖这次单次运行，不代表模型全面能力排序。重试或重跑可能改变超时与偶发格式错误的结果，需重复运行才能估计稳定性。

## 6. 限制

- 只有 2 个不同项目、3 份 WPS PDF、151 条金标要点，考的是这一组真实招标文件的要点召回，不是通用标书能力认证。
- 金标不是穷尽标注；`precision` 只对已标注字段计算。正则对同义改写、金额写法与措辞敏感。
- 单次通过不等于可无人复核出稿。通过门槛只用于筛选模型与发现回退，不替代人工核验每份投标文件。
- 模型由 `ENHANCE_MODEL` 指向网关或服务商；同一标识的上游版本可能变化，跨时间对比需保留原始报告、调用日期与返回错误。
