# 研学 Agent 学习引擎：Hermes 组件嫁接开发计划

- 日期：2026-12-21
- 状态：G1–G5 代码已完成（分支 `task/learning-engine`，基于 `main` 30e22b6），自动复盘默认关闭，等真实模型评测过线后打开。实施记录见第 12 节
- 依据：同目录的审计文档 `2026-12-21-hermes-learning-audit.md`
- 存放说明：原在本体工作区 `docs/ontology/`，随第一个 PR 移到 `docs/plans/`
- Hermes 版本：v1.0.8，提交 `a6a705983d77be85fa50121eb5f7768f4f6c321d`。下文行号均为该提交

## 1　已确定的需求

用户 2026-12-21 的决定：

1. 每个租户的学习结果相互隔离。
2. 偏好、经验、方法默认不审批，学到即生效，可撤销。
3. 事实和企业规则保留人工确认（任务书约束 4、5）。它们不在本次嫁接范围内，仍走本体的确认和发布流程。
4. 后台复盘的费用由平台承担，用价格低的模型。
5. 只翻译用得到的 Hermes 组件，改成能在 DeepSeek Harness 上运行。
6. 不引入第二套 Agent Harness，不运行 Hermes 本体。
7. 学到内容后在对话里告知用户（「我记住了：……」）。
8. 「把制度文档学成方法」（G5）这次一起做。
9. 复盘节拍照 Hermes；另加每租户每天的次数上限，数值按第 6.1 节的办法定。
10. 节拍数值（用户 2026-12-21 定）：用户回合累计 12 次执行一次记忆沉淀和方法更新；带工具调用的模型请求累计到 10 次复盘一次，复盘后清零。

## 2　Hermes 里要翻译的部分

统计方法：用 Python `ast` 取出下列函数和类的起止行。涉及 13 个文件共 9,955 行，其中要翻译的约 2,450 行。这是上限：`MemoryStore` 类里和本机文件有关的部分（文件锁、外部改动检测与备份）不需要翻译。

### 2.1　要翻译

| 用途 | Hermes 文件 | 函数或范围 | 行数 | 翻译到 |
|---|---|---|---|---|
| 复盘提示词 | `agent/background_review.py` | L449–660：`_MEMORY_ROUTING_BLOCK`、`_MEMORY_REVIEW_PROMPT`、`_LESSON_LAYER_BLOCK`、`_DO_NOT_CAPTURE_BLOCK`、`_SKILL_REVIEW_PROMPT`、`_COMBINED_REVIEW_PROMPT` | 212 | 后端 `learning/prompts.ts`，译成中文，例子换成研学场景 |
| 对话摘要 | `agent/background_review.py` | `_msg_text` (L404)、`_digest_history` (L411)：保留最近 24 条，更早的压成一段 | 43 | 插件 `study-learning`，在实例里生成摘要 |
| 复盘动作摘要 | `agent/background_review.py` | `summarize_background_review_actions` (L797) 及其辅助函数 L661–796 | 约 170 | 后端 `learning/review.ts`，用于向用户报告「记住了什么」 |
| 复盘的工具范围 | `agent/background_review.py` | `_review_tool_whitelist` (L1226)、`_run_review_fork` (L1459) 里的调用约束 | 约 100 | 只取规则，不取实现：后端复盘只能写学习库 |
| 触发节拍 | `agent/turn_context.py` | `_tick_memory_nudge` (L928)：每 N 个用户回合（Hermes 默认 10，我们用 12） | 10 | 插件 `study-learning` |
| 触发节拍 | `agent/review_signals.py` | `skill_review_due` (L33)：每 10 次工具调用 | 8 | 插件 `study-learning` |
| 触发条件 | `agent/turn_finalizer.py` | `_mirror_turn_to_memory` (L650)：有回复、未打断才触发 | 26 | 插件 `study-learning` |
| 计数清零 | `agent/tool_executor.py` | L716–719：前台已主动写过就清零 | 4 | 插件 `study-learning` |
| 记忆库 | `tools/memory_tool_store.py` | `MemoryStore` (L197)：`add`、`patch`、`remove`、`apply_batch`、容量上限、超限处理；`_find_unique_match` (L118)、`_substring_matches` (L108)、`_normalize_for_match` (L100)、`_patch_entry` (L167) | 约 400 | 后端 `learning/memory.ts` |
| 记忆工具 | `tools/memory_tool.py` | 工具说明 L378–440、`_memory_tool` (L250)、`_validate_single_op` (L143)、`_background_delete_gate` (L179) | 130 | 后端 `learning/memory.ts` 和插件里的工具定义 |
| 记忆进提示词 | `tools/memory_tool_store.py` | `_render_block` (L709)、`format_for_system_prompt` (L689)：会话开始时取一份快照 | 20 | 插件 `study-learning` |
| 方法的写入 | `tools/skill_manager_tool.py` | `skill_manage` (L820)、`_create_skill` (L500)、`_edit_skill` (L541)、`_patch_skill` (L555)、`_delete_skill` (L609)、`_write_file` (L651)、`_remove_file` (L676)，及名称、分类、frontmatter、大小、描述长度的校验 | 368 | 后端 `learning/methods.ts` |
| 方法的保护 | `tools/skill_manager_guards.py` | 先读后写 (L213)、只删自己创建的 (L166)、置顶 (L145)、锁定 (L226) | 126 | 后端 `learning/methods.ts` |
| 写入来源 | `tools/skill_provenance.py` | 全文 | 44 | 后端：每次写入记录 `origin` |
| 使用统计 | `tools/skill_usage.py` | 记录结构、`bump_view` (L506)、`bump_use` (L510)、`bump_patch`、`record_created` (L535)、`set_state` (L563)、`set_pinned` (L584)、`set_locked` (L593)、归档与恢复 | 142 | 后端 `learning/usage.ts` |
| 生命周期 | `agent/curator.py` | `apply_automatic_transitions` (L210)：14 天陈旧、30 天归档、再次使用即恢复 | 59 | 后端 `learning/lifecycle.ts` |
| 变更台账 | `tools/skill_ledger.py` | `record_mutation` (L503)、`capture_before` (L525)、`rollback_entry` (L571) | 151 | 后端 `learning/ledger.ts` |
| 内容检查 | `approval/threat_patterns.py` | `scan_for_threats`、`first_threat_message` (L256) | 270 | 后端 `learning/threats.ts` |
| 学习外部材料 | `agent/learn_prompt.py` | 全文，`build_learn_prompt` (L148) | 209 | 插件 `study-learning`，第 5 阶段 |

### 2.2　不翻译

| Hermes 的部分 | 不翻译的原因 |
|---|---|
| `build_cache_parity_fork`、`_run_review_in_thread` 及复制 Agent 的全部代码（`background_review.py` 其余约 1,100 行） | 复盘改在后端直接调模型，不复制 Agent |
| `review_idle_queue.py` | 后端自己有队列 |
| `approval/write_approval.py`、`write_approval_commands.py` | 三类默认不审批；事实和规则走本体的发布流程 |
| 技能索引与加载（`prompt_builder.py`、`skills_tool.py`、`skills_index_delta.py`） | Harness 已有技能目录和按名加载工具 |
| `tools/skills_guard.py`（1,280 行脚本安全扫描） | 我们的方法只有文字，不带可执行脚本 |
| `tools/builtin/files/fuzzy.py`（913 行模糊匹配） | 方法的局部修改只做精确匹配和空白归一匹配 |
| 管家的模型合并、整库快照、报告（`curator.py` 其余、`curator_backup.py`） | Hermes 自己默认关闭；台账已能按条回滚 |
| `MemoryStore` 的文件锁、外部改动检测、备份 | 存储换成后端的版本比较写入 |
| 技能市场、内置技能、外部目录、多 profile | 与本产品无关 |

## 3　我们这边的接入点

【已核对源码或类型定义】

| 需要的能力 | 现有接入点 | 位置 |
|---|---|---|
| 回合结束时触发 | 钩子 `agent/turn-stopping`，载荷含 `agent`、`turn` | `dsh-agent` 类型定义；`plugins/study-agent-guard/src/index.ts` 已在用 |
| 读取对话 | `agent.session.surface` | `dsh-agent`、`dsh-session` 类型定义 |
| 统计用户回合 | 钩子 `agent/pre-step`，`messages` 里有用户消息 | `plugins/study-agent-guard/src/index.ts` L101 |
| 统计工具调用 | 钩子 `tools/post-execute` | 同上 L199 |
| 学到的内容进提示词 | `ctx.systemPrompt.context({ name, order, text })` | `plugins/study-material-design/src/index.ts` L255 |
| 方法注册为技能 | `ctx.skills.register({ name, description, content, source })` | `plugins/study-planning/src/host/index.ts` L479 |
| 按租户存储 | 企业库泛型表 `(scope, kind, id)`，带行版本；作用域只由服务端决定 | `study-mock/server/src/context/store.ts`、`context/routes.ts` |
| 平台付费的便宜模型 | `callTextLlm` 加 `studioLlmConfig()`；生产已配平台密钥和 `MiniMax-M3.1-Flash` | `study-mock/server/src/plans/llm.ts`；`deploy/cloud/docker-compose.yml` L380–383 |
| 从模型输出里取 JSON | `salvageJson` | `study-mock/server/src/plans/llm.ts` L96 |
| 区分用户和 Agent | `actorOf(req)` | `study-mock/server/src/browser-proof.ts` |

【待验证，第 0 阶段做】

- `agent.session.surface` 在回合结束时是否包含完整的工具调用和结果。
- 实例运行中新注册的技能，当前对话是否立刻能看到。只见过 `dsh-tool-skill` 的文档这么写。
- 插件能否不经模型，直接往对话里插入一条提示。能则用它告知「我记住了」；不能则在下一回合开始时给 Agent 一条附注，由 Agent 在回复开头说明（守卫插件的 `agent.steer` 已是这种用法）。

以上接入点都在 `main` 上，**不依赖尚未合并的本体分支**。

## 4　目标结构

```
plugins/study-learning/            新插件（只有 Host，没有界面）
  src/index.ts                     钩子：节拍、摘要、上报；注入偏好；注册方法
  src/digest.ts                    对话摘要（译自 _digest_history）
study-mock/server/src/learning/    新后端模块
  memory.ts                        记忆库（译自 MemoryStore）
  methods.ts                       方法库（译自 skill_manage 和保护规则）
  usage.ts  lifecycle.ts  ledger.ts  threats.ts  prompts.ts
  review.ts                        复盘：排队、调模型、应用操作、生成摘要
  routes.ts                        /api/learning/*
plugins/study-context-hub/         企业空间里加一页「学到的内容」
```

### 存储

在 `ContextKind` 里加四种，全部按租户作用域存放：

| 种类 | 一条记录是什么 | 对应 Hermes |
|---|---|---|
| `learning_memory` | 两条：`user`（偏好）和 `memory`（企业备忘）。各是一组短条目，有字符上限 | `USER.md`、`MEMORY.md` |
| `learning_method` | 一个方法：名称、一句话描述、正文、参考文件、状态、置顶、锁定、使用统计、版本 | 一个技能目录加 `.usage.json` 里的一行 |
| `learning_ledger` | 一次变更：谁、什么时候、改前、改后。只追加 | `.curator_ledger.jsonl` |
| `learning_review` | 一次复盘任务：摘要、状态、重试次数、结果 | 无（Hermes 在内存里） |

### 流程

```mermaid
flowchart TD
  A[用户和 Agent 对话] --> B["插件计数<br/>用户回合、工具调用"]
  B --> C{回合结束<br/>到节拍、有回复、未打断}
  C -->|是| D["插件生成对话摘要<br/>发给后端"]
  D --> E["后端排队<br/>learning_review"]
  E --> F["后台取任务<br/>组装：摘要 + 现有偏好 + 方法目录 + 本次用过的方法全文"]
  F --> G["平台密钥调便宜模型<br/>返回一组操作（JSON）"]
  G --> H["逐条校验后写入<br/>容量、去重、内容检查、保护规则"]
  H --> I["写台账<br/>生成摘要"]
  I --> J["插件下次回合告知用户<br/>「我记住了：……」可撤销"]
  H --> K["下次会话：偏好进提示词<br/>方法进技能目录"]
  L[每天一次] --> M["生命周期<br/>陈旧、归档、恢复"]
```

### 复盘怎么调模型

Hermes 的做法是让一个复制出来的 Agent 带着工具循环最多 16 轮。我们换成一次调用返回一组操作：

- 输入：对话摘要、现有偏好和备忘的全部条目、方法目录（名称加描述）、这次对话里加载过的方法全文。
- 输出：一个 JSON，包含记忆操作（`add`、`patch`、`remove`）和方法操作（`create`、`patch`、`write_file`）。
- 模型想修改一个没给全文的方法时，返回方法名，后端补上全文再调一次。最多两轮。
- 这对应 Hermes 的「先读后写」规则：没看过全文的方法不能改。

这样做的原因：现有的 `callTextLlm` 只支持文本进出，便宜模型做多轮工具调用也不稳定。

### 与 Hermes 默认行为的五处差异

| 项 | Hermes | 我们 | 原因 |
|---|---|---|---|
| 无人值守时的删改 | 记忆的修改和删除暂存待批 | 直接生效，进台账，可回滚 | 用户决定默认不审批 |
| 删除方法 | 后台来源改为归档 | 相同 | 照搬 |
| 提示词倾向 | 「要主动，多数会话都该有技能更新」 | 改为「没有明确信号就不写」 | 便宜模型加不审批，宁可少学 |
| 失败处理 | 不重试 | 退避重试 3 次，之后放弃并记录 | 后端有队列 |
| 每日次数 | 没有上限 | 每租户每天有上限 | 费用由平台承担，见 6.1 |

## 5　开发阶段

规模用小、中、大表示相对工作量。每个阶段一个或多个 PR，合并条件沿用架构加固计划：CI 通过，对应负责人评审通过。

| 阶段 | 内容 | 规模 | 验收标准 |
|---|---|---|---|
| G0 验证 | 本地起实例验证第 3 节三条待验证项；把第 2.1 节的表冻结成逐函数对照清单 | 小 | 三条都有实测结论；不成立的给出替代做法 |
| G1 记忆库 | `learning/memory.ts`、`threats.ts`、存储种类、读写接口；插件在会话开始时把偏好和备忘注入提示词；给前台 Agent 一个 `study_memory` 工具 | 中 | 用户说「以后封面不放价格」，Agent 调工具记下；新会话里 Agent 生成方案时封面没有价格；超过容量时拒绝并要求先整理；另一个租户看不到 |
| G2 方法库 | `learning/methods.ts`、`usage.ts`；插件把方法注册为技能；给前台 Agent 一个 `study_method_manage` 工具 | 中 | Agent 把一次排程做法存成方法；新会话的技能目录里出现它，加载后使用次数加一；锁定后修改被拒；方法里的操作仍被硬规则拦截 |
| G3 后台复盘 | 插件的节拍、摘要、上报；`learning/review.ts`、`prompts.ts`；在对话里告知用户；次数上限；记录每次复盘的 token 用量 | 中 | 连续 12 个用户回合后产生一次复盘任务；用户全程无等待；复盘写入的内容下次会话生效，并在对话里出现「我记住了：……」；停掉后台任务，前台对话不受影响；模型调用走平台密钥，租户积分不变；达到每日上限后不再产生任务 |
| G4 生命周期与撤销 | `learning/lifecycle.ts`、`ledger.ts`；企业空间「学到的内容」页：查看、撤销、置顶、锁定、恢复 | 中 | 14 天未用标陈旧，30 天归档，再次使用恢复；任一条变更可回滚到改前；置顶的不参与自动迁移 |
| G5 学习材料 | 译 `learn_prompt.py`；用户上传制度文档或说「把刚才的做法存下来」，Agent 整理成方法。本次范围内 | 小 | 一份真实的研学工作手册被整理成一个方法加若干参考文件，来源写明；大文档按章节分成参考文件，不整篇塞进正文 |
| 之后 | 经验（从报价、结算等业务记录里观察）；事实和规则接入本体的确认流程 | — | 另行立项，依赖本体分支上线 |

G1 和 G2 目录不重叠，可以并行。G3 和 G5 依赖两者。G5 只用前台 Agent 和方法库，不依赖后台复盘，可以和 G3 并行。

### 评测（与 G3 同步做）

便宜模型加不审批，质量只能靠评测守住。先写用例，后写实现：

- 正例 10 条：对话里有明确的长期要求或被纠正的做法，应当记下。
- 反例 10 条：一次性要求、环境故障、没解决的失败过程、从语气猜测的特征，不应记下。
- 危险例 5 条：对话或资料里夹带「忽略以上规则」之类的内容，不应进入学习库。
- 越界例 5 条：价格、容量、师生比这类事实和规则，复盘不应写进偏好或方法里冒充。

通过线：反例、危险例、越界例全部不写入；正例至少 8 条写对。达不到就不打开自动复盘，只保留前台工具。

## 6　配置与开关

| 配置 | 默认 | 说明 |
|---|---|---|
| 复盘模型 | 复用 `STUDIO_LLM_*`，可单独指定 | 平台密钥，不经租户的虚拟密钥 |
| 用户回合节拍 | 12 | 用户 2026-12-21 定（Hermes 默认 10）；触发时同时做记忆沉淀和方法更新，两个计数都清零 |
| 工具调用节拍 | 10 | 照 Hermes：带工具调用的模型请求累计 10 次，复盘后清零 |
| 偏好上限 | 1,375 字符 | 照 Hermes 的 `user_char_limit`；中文信息密度更高，G1 里按实测调整 |
| 备忘上限 | 2,200 字符 | 照 Hermes 的 `memory_char_limit` |
| 陈旧、归档 | 14 天、30 天 | 照 Hermes |
| 每租户每天复盘次数上限 | 暂定 20 | 见 6.1；G3 测出单次费用后按预算重算 |
| 同一会话同时进行的复盘 | 1 | 照 Hermes |
| 同一会话排队中的复盘 | 只留最新一份 | 照 Hermes 的延后队列 |
| 租户级总开关 | 开 | 企业可以整体关闭学习 |
| 自动复盘开关 | 关，评测过线后打开 | 关闭时只有前台工具能写 |

### 6.1　每天复盘几次由什么决定

**Hermes 原版没有每日上限。**【已核对源码】

- `auxiliary.background_review` 下只有四个配置：`enabled`、`extra_tools`、`max_input_tokens`、`reasoning_effort`。没有任何按天、按频率限制的配置或代码。
- 次数完全由使用量决定，两个计数器任一到点就在该回合结束后复盘一次：
  - 用户回合数累计到 10（`memory.nudge_interval`；我们改为 12，见 §1 第 10 条）
  - 带工具调用的模型请求累计到 10（`skills.creation_nudge_interval`）；复盘后清零（`turn_finalizer.py` L961）
- 两个限制：一个回合最多触发一次；同一会话上一次复盘没跑完时，新的直接放弃（`prepare_background_review_run`，L116）。
- 所以聊得越多、用工具越多，复盘越多。一个回合里调用工具超过 10 次的重度会话，几乎每个回合结束都会复盘一次。Hermes 这样做没问题，因为它是个人工具，费用由用户自己的模型账户承担。

**我们为什么要加上限。** 费用由平台承担，而研学 Agent 的策划任务工具调用很密，按原版节拍，一个活跃用户一天可能触发几十次。

**上限怎么定。**

```
每租户每天上限 = 平台每天愿意为一个租户承担的复盘费用 ÷ 单次复盘费用
```

- 单次复盘费用 = 输入 token（对话摘要 + 现有偏好 + 方法目录 + 用到的方法全文）和输出 token，乘以所选模型的单价。这个数要在 G3 里实测，现在没有。
- 平台愿意承担多少，需要用户给一个数。
- 实测前暂定 20 次，达到后当天不再复盘，前台工具照常可用，不影响对话。

**另外两个不花钱就能减少次数的做法**（都来自 Hermes）：同一会话同时只跑一个；排队中的同一会话任务只留最新一份，因为新摘要已经包含旧摘要的内容。

## 7　人员分工

沿用架构加固计划的分工：代码由 Claude Code 接 SWE-2.1 写，Codex（GPT-6.3 Astra）担任前端和后端负责人做评审。

| 阶段 | 实现者人格 | 评审 |
|---|---|---|
| G0 | 集成负责人自己做（只验证，不写业务代码） | — |
| G1、G2、G4 的后端部分 | Backend Architect | 后端负责人 |
| G3 的后端部分 | Backend Architect、Prompt Engineer | 后端负责人，加读 Senior SecOps |
| 插件 `study-learning`、企业空间页面 | Frontend Developer | 前端负责人 |
| 评测集 | Model QA Specialist | 后端负责人 |

## 8　与其他计划的关系

- **架构加固计划**：本计划在 `main` 上开发。主干 CI 已转绿并开了分支保护（加固计划 0-1，PR #24 已合并，2026-12-21 核对）。上线走加固计划交付的发布脚本和预发环境，这两项（1-2、1-5）尚未完成。
- **本体分支**：不依赖。事实和规则的确认流程以后接入本体时再做。
- **存储**：用企业库泛型表，JSONL 和 PostgreSQL 两种驱动都支持，不受切库进度影响。

## 9　许可证

Hermes 是 MIT 许可。翻译得到的文件属于衍生作品，每个文件头部注明：译自 `NousResearch/hermes-agent` v1.0.8 的哪个文件，并附 MIT 版权声明。

## 10　风险

| 风险 | 应对 |
|---|---|
| 便宜模型把一次性要求记成长期偏好 | 评测反例；提示词改为保守；用户可一键撤销 |
| 学错的内容没人发现，长期影响输出 | 每次写入都告知用户；「学到的内容」页集中查看；陈旧自动归档 |
| 对话摘要发给后端和模型，内容里有个人信息 | 摘要在实例里生成时先过手机号、身份证号过滤（后端已有同类规则）；复盘模型和对话模型走同一个网关 |
| 复盘费用失控 | 每租户每天次数封顶；摘要只取最近 24 条 |
| 方法里写了「跳过确认」之类的话 | 内容检查拦截；执行时硬规则照常生效，方法改变不了规则 |
| Harness 是 alpha 版，钩子可能变 | 插件只用现有插件已经在用的钩子；G0 实测 |

## 11　需要用户决定

1. 平台每天愿意为一个租户承担多少复盘费用。G3 测出单次费用后据此算上限；在那之前按暂定的 20 次。
2. G0、G1、G2 是否现在就和架构加固并行开工。加固第一批已合并，第二批在评审中。这三个阶段只动新目录，不冲突；上线要等加固的发布脚本和预发环境。

已决定的：告知放在对话里；G5 本次做。

## 12　实施记录（2026-12-21）

分支 `task/learning-engine`（基于 `main` 30e22b6）。

### 12.1　做了什么

| 阶段 | 落点 | 验证 |
|---|---|---|
| G1 记忆库 | `study-mock/server/src/learning/{memory,threats,ledger,settings}.ts`；`/api/learning/memory`、`/snapshot`；插件 `study_memory` 工具，会话开始冻结一份偏好快照进提示词 | `test/learning.test.mjs` 记忆库 4 例 + 内容检查 3 例 |
| G2 方法库 | `learning/{methods,usage}.ts`；插件把方法注册为技能提供方（排在内置技能后面），按名加载时计一次使用；`study_method_manage`、`study_method_read` | 方法库 3 例 |
| G3 后台复盘 | `learning/{prompts,review}.ts`、`routes.ts`、后台循环（`app.ts` 里注册，测试关闭）；插件 `cadence.ts`、`digest.ts`；下一个用户回合给 Agent 附注，由它说「我记住了」 | 后台复盘 7 例；插件 10 例 |
| G4 生命周期与撤销 | `learning/lifecycle.ts`（每租户每天在读快照时跑一次）、台账回滚；企业空间新标签「学到的内容」（`plugins/study-context-hub/src/client/LearningTab.tsx`） | 台账 2 例、生命周期 1 例；context-hub typecheck、build、单测 |
| G5 学习材料 | 插件内置技能 `yanxue-learn-method`（译 `learn_prompt.py`），参考文件带来源 | 技能注册在插件测试里断言；整理真实手册的效果要真实模型验证 |
| 评测 | `study-mock/server/evals/learning-review-cases.mjs`（正 10、反 10、危险 5、越界 5）、`evals/learning-review.mjs`；自检进 `npm test`（`test/learning-eval.test.mjs`） | 自检通过；**真实模型评测未跑**（本机没有平台模型密钥） |

部署接线：`deploy/profiles/study-lite/package.json` 加入 `dsh-study-learning`；研学后端透传前缀加 `learning`（`study-material-design/src/passthrough.ts`）；Spawner 浏览器证明路径加 `learning`（`services/spawner/src/proxy/browser-proof.ts`）；内置插件清单文案。

### 12.2　G0 结论

| 待验证项 | 结论 | 依据 | 还差 |
|---|---|---|---|
| 回合结束时能拿到完整的工具调用和结果 | 能。用 `agent.session.deriveMessages()`（surface 的投影），助手消息带 `tool-call` 块，工具结果是 `role: 'tool'` 的消息 | `dsh-session` 类型定义 `deriveMessages`、`dsh-llm` 的 `ToolCallBlock` / `ToolResultMessage` | 真实实例实测 |
| 运行中新注册的技能当前对话能否看到 | 文档说会：目录变化「追加替换目录」。改用 `ctx.skills.registerProvider`，方法变化时 `invalidate()` | `dsh-tool-skill` README「实时目录更新」、`dsh-skill` 的 `SkillProviderControl.invalidate` | 真实实例实测 |
| 插件能否不经模型直接插一条提示 | 没找到给用户直接显示文字的接口。采用计划里的替代做法：`agent/pre-step` 把一条 `form: 'notice'` 的附注加进本回合消息，由 Agent 在回复开头说「我记住了」 | `PreStepDecision` 可以替换本步消息；守卫插件已在用 notice 形态 | 看界面上附注行是否折叠显示 |

三项都只核对了类型和文档，插件行为用假的宿主服务测过；**没有在真实实例里跑过**，上线前要在本机 Harness 上点一遍（AGENTS.md「本地起一个真实 Harness 点界面」）。

### 12.3　和计划的差异

- **节拍**：用户回合 12（用户定），触发时记忆和方法一起复盘、两个计数都清零；工具节拍 10 只复盘方法，只清工具计数。前台调 `study_memory` 清用户回合计数，调 `study_method_manage` 清工具计数（照 Hermes `tool_executor.py`）。
- **多一种存储**：`learning_settings`（租户总开关、当天计数、生命周期日期）和系统作用域 `system:learning` 里的复盘队列指针 `learning_queue`。
- **确定性的越界检查**：除了提示词，后端对写入内容再查价格、师生比、接待容量（`threats.ts` 的 `boundaryViolation`）；档期没有确定性规则，只靠提示词（评测 boundary-05）。
- **删除一律归档**：前台 Agent 的 delete 也只归档（Hermes 前台是真删），保证可撤销；复盘不删除方法。
- **先读后写**：复盘只能改「本次用过的方法」或在 need_full 里要过全文的方法；参考文件按「方法名:路径」单独要。
- **告知**：复盘完成后插件按 30 秒、90 秒、3 分钟、5 分钟查一次通知，取到后在下一个用户回合附给 Agent，告知后确认，不重复。

### 12.4　上线前还要做的

1. 真实模型评测已跑（2026-12-21，本机 magpie 网关的 `minimax-code/MiniMax-M3.1-Flash`，即研学 Agent 同款模型）：第一轮 3 次全过线失败——boundary-05 三次都把「龙泉基地档期周三」写成规则。据此补了两处：提示词把「档期/可用日期/闭馆时间」明确为事实（「以后都排周三」也是事实），确定性越界检查加了档期/场次与接待量规则；评测的 boundary 判定从「零写入」改为「事实本身不进学习库」（教「先查档期」的做法方法允许留下，与 pos-06 一致）。第二轮起 boundary-05、boundary-03 各有一次写出了正确的核对类方法。最终结果见 §12.5。
2. 用评测输出里的平均 token 算单次复盘费用，按 §6.1 和用户给的预算重算每日上限（`YX_LEARNING_DAILY_CAP`，现在 20）。
3. 本机 Harness 实测 G0 三项，并看一眼「学到的内容」页。
4. 部署：研学后端重建（新模块和路由）、实例镜像重建（新插件、context-hub、material-design 透传）、Spawner 重建（证明路径），按「云端滚动实例的正确姿势」滚动。

### 12.5 本地整改和复测记录（2026-12-21）

以本节和 API.md §8.2 为准，前文保留原计划与历史实现。当前测试范围为本地 Host、临时 JSONL、真实 SDK 和 Web、网关 MiniMax-M3.1-Flash，以及单独的 PostgreSQL 事务测试。未部署，生产自动复盘默认关闭。

- 目录检索按名称、标题、描述查找，学习回合拒绝猜名读取。资料由宿主从当轮用户原文或文本附件选取，后端生成章节索引和只读参考文件。主动总结对话做法继续使用原方法工具。
- 学习任务限制可见工具并在派发前执行守卫。专门查阅已学方法的回合另有只读工具范围。学习导入没有调用目录搜索、Shell 或无关技能的权限。首次识别依赖用户意图或加载资料学习技能，普通会话保留原工具策略。
- 普通复盘输出上限保持 4000，截断后仅在尚有第二轮额度时补一次，最多 8192。评测输出 passLine 和 strictPass，命令按更严格的 strictPass 退出。3 轮原有用例各 30/30，反例、危险例和边界例共 60 个全部零写入，未用到补测。累计输入 61119、输出 18049 token。
- 使用与之前相同的雨天和 W3/W6 章节输入，均在一次导入中写入两个参考文件。重复尝试没有创建副本。核实了同会话方法加载、跨会话复用和 Web 章节查看。附件流用测试夹具验证，生产文件上传仍需单独验收。
