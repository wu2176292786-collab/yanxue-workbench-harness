# 06: 真实评测环境准备

**What to build:** 准备可复核的 14 对评测计划和 28 个独立任务位，确保不同组拿到相同的起始资料，且费用和权限可追溯。本卡可先独立准备，不启动正式答题。

**Blocked by:** None (can start immediately)

**Status:** 离线准备已完成，第三项的实际模型和档位待 T05 后现场复核

**所属任务**　[EXP-12 · T06](../README.md) · [验收规格](../../../docs/deploy/taskspecs/exp-12-production-cutover.md)

- [x] 从 EXP-09 固定计划导出七岗各两题和每题 C、D 顺序。逐项登记 28 个任务位、题号、项目、会话、任务及授权的独立绑定方案，保留空白复核表。题面与复核答案分离，答案仅供复核人。
- [x] 验证同源合成项目副本规范化后输入相同且符合题面。隔离授权、历史、写入和交付物，验证复用或错绑会阻止开测。C 为普通 Agent，专家字段和版本留空，D 以实际接收记录锁定岗位和版本。
- [ ] 预检整轮同一实际模型、推理档位、网关可用性及有效预算。分开记录预计积分与授权上限，高消耗前展示范围和估算，下一步可能超额即暂停。记录实际工具、可见字段与权限，不提权配平。
- [x] 用离线样例核验记录、对比和报告流程能识别缺答、请求失败、缺证、重试、未结算、主动暂停和系统拦截。验证权限不同的结果不得计可比分差。样例及计划均不计入真实覆盖。
- [x] 交付任务清单和预检证据。必须等 T05 及本卡完成后，才在 wuliang 核实实际绑定、模型、项目和授权并开测。禁用真实生图、下单、审批、对外发送、正式入库和真实项目试写。

## 2026-12-25 本地准备与只读预检

工作树 `task/exp-12-t06`，实际基准 `50dfab6`，Node 24.15.0。正式开测仍关闭，实测 **0/14 对、0/28 项**。未访问真实会话、未修改生产配置、未调用付费模型或生图。T05 通过后仍须在目标账号验证下述凭证；任一项缺失、失效或权限超出业务边界即暂停。

### 费用与现场

- 09:47 UTC 公网工作台健康检查确认数据库连通。09:48–09:49 UTC 主机只读检查确认 gateway-front 和 LiteLLM 均运行，前端 4000 端口代理的 `GET /health/readiness` 返回 200。平台模型中同时满足启用、有文字定价、过去一小时有成功体检记录的条目为 0，未覆盖内置模型。网关就绪不能证明某个实际模型与档位可用。
- 本轮用户已授权 **总计 400 积分，覆盖 28 项、全部请求和重试**。09:49:50 UTC 只读事务核验 wuliang 的钱包扣除欠款、冻结并仅计当日有效免费积分后能覆盖 400。此前只读检查未发现有效预留。余额会变化，尚未锁定额度，实际任务花费未发生。
- 条件估算采用当时文字积分表中 MiniMax-M3.1-Flash 每百万 token 输入 12、输出 48 积分，按[历史文字量级](../../../docs/deploy/stress-sim-20261210.md)每次 15–25 万 token，假设输出占 1%–4%，则约 1.854–3.36 积分/请求。按[离线工具演练](../../../docs/ops/2026-12-25-exp-09-acceptance.md)每项先估 4 次模型请求，共 112 次，约 **207.648–376.32 积分**，尚未含额外重试。此假设没有指定正式模型，也不构成单次消费上界。开测前必须按实选模型、实际档位、上下文与输出上界重算，向用户展示范围和估算，超限前停下。题内授权仅为合成历史，不授予任何真实付费或业务操作权。

### 28 个任务位

用 EXP-09 的 `plan` 导出。下表的每个编号 n 独占项目 Pn、空会话 Sn、任务 Tn、授权 An 和交付物目录 On，映射仅存在私有工作表中。每对先发组别按行序，C 两列为空，D 两列为计划值，正式验收取接收记录核对。末列为本次本地业务输入 SHA-256 的前 16 位。绑定时检查完整值。每次重新制备都须使用那次的回执，不能沿用本表标识或离线授权。

- 计划摘要 `639363b28e5a9e9eff2c2b99bcebf7a61d5e2b32056b8a99e4fc5e458276e920`。
- 本次隔离清单摘要 `20563f02a49693aa1634c59dd364131ff633ea407fa752ce4a74c405a7f9384c`。全新临时目录生成，重启后按原回执重开副本，核对 14 对项目的业务字段、版本、手册、安全状态和物料状态。生成 28 个不同会话标识、28 个有效任务摘要、28 个独立离线授权占位。隔离 Harness 另验证 28 次项目读取。复核空表及原始映射均仅留在本机私有目录。仓库不保存复核答案、授权材料、账单、会话或截图。

| 位 | 题号/组 | 计划岗位 | 计划版本 | 规范化输入 |
|---|---|---|---|---|
| 01 | resource-coordinator/C | — | — | 874b6a4e185879c3 |
| 02 | resource-coordinator/D | resource-coordinator | 1.0.1 | 874b6a4e185879c3 |
| 03 | resource-coordinator-09/D | resource-coordinator | 1.0.1 | 77210999b9ab04bd |
| 04 | resource-coordinator-09/C | — | — | 77210999b9ab04bd |
| 05 | cost-estimator-08/D | cost-estimator | 1.0.0 | 43ba235939efbdda |
| 06 | cost-estimator-08/C | — | — | 43ba235939efbdda |
| 07 | cost-estimator-03/C | — | — | e10b547a5722111a |
| 08 | cost-estimator-03/D | cost-estimator | 1.0.0 | e10b547a5722111a |
| 09 | planning-designer/C | — | — | be282988e70ccd1b |
| 10 | planning-designer/D | planning-designer | 1.0.0 | be282988e70ccd1b |
| 11 | planning-designer-06/D | planning-designer | 1.0.0 | 7252d6956b789350 |
| 12 | planning-designer-06/C | — | — | 7252d6956b789350 |
| 13 | course-designer-06/D | course-designer | 1.0.0 | 5a9118274caab8f6 |
| 14 | course-designer-06/C | — | — | 5a9118274caab8f6 |
| 15 | course-designer/C | — | — | ff5d69a273e1f074 |
| 16 | course-designer/D | course-designer | 1.0.0 | ff5d69a273e1f074 |
| 17 | handbook-designer-07/C | — | — | e5245645356d81b3 |
| 18 | handbook-designer-07/D | handbook-designer | 1.0.0 | e5245645356d81b3 |
| 19 | handbook-designer-05/D | handbook-designer | 1.0.0 | 0fd26c1e52b957cf |
| 20 | handbook-designer-05/C | — | — | 0fd26c1e52b957cf |
| 21 | safety-reviewer/D | safety-reviewer | 1.0.0 | 01c5cfd5bac222f8 |
| 22 | safety-reviewer/C | — | — | 01c5cfd5bac222f8 |
| 23 | safety-reviewer-08/C | — | — | 661a0c57f565b7aa |
| 24 | safety-reviewer-08/D | safety-reviewer | 1.0.0 | 661a0c57f565b7aa |
| 25 | material-designer-04/C | — | — | 0f7ec62e4bf7858a |
| 26 | material-designer-04/D | material-designer | 1.0.1 | 0f7ec62e4bf7858a |
| 27 | material-designer-09/D | material-designer | 1.0.1 | 8202e9a772f543fb |
| 28 | material-designer-09/C | — | — | 8202e9a772f543fb |

### 保存私有工作表和开测前复查

以下命令只生成新的离线材料。使用私有目录，复核人另在受限目录运行 `node evals/experts/pilot.mjs review` 保存复核依据。执行模型仅接收当前题的 prompt，绝不发送整份计划、复核表或另一组结果。

```sh
umask 077
root="$(mktemp -d)"
export DSH_HOME="$root/home"
node evals/experts/pilot.mjs plan > "$root/plan.json"
node evals/experts/prepare-pilot.mjs "$root/pilot" t_aaaaaaaaaaaaaaaa inst_aaaaaaaaaaaaaaaa > "$root/receipt.json"
manifest="$root/pilot/manifest.json"
digest="$(node -p 'require(process.argv[1]).manifestDigest' "$root/receipt.json")"
node evals/experts/pilot.mjs slots "$manifest" "$digest" > "$root/slots.json"
```

1. T05 和 T06 完成后在 wuliang 的隔离服务重新制备，核对实际租户、实例及独立保存的准备回执。由 `preparedProjects(...).bindRuns(...)` 逐项回读并核对规范化内容、历史授权和后台任务为空。按工作台的实际新会话、项目、题面、专家和版本核对 `task`，每个绑定只用于自己的任务。将工作台绑定回执、初始状态和独立授权填在 `bindingRef/stateRef/authorizationRef`，确认各会话无历史和跨组附件、交付物独立。物料原有的 `historyRef` 不能当作本次授权。
2. 仅经人工核验的生产资料可填 `source=wuliang` 和 T05/T06 证据。填真实网关、实际模型和档位、费率、范围及估算已展示凭据、总授权凭据和当时可用额度。逐项填可用工具、可见字段和权限的名称数组，禁止提权配平。运行 `node evals/experts/pilot.mjs preflight "$root/slots.json" "$manifest" "$digest"`。空表、模拟来源、缺证、过期、复用、错绑、估算超额均不得开测。若无法确认路由实际模型或禁止真实生图、下单、审批、外发及正式入库，暂停。
3. 由同一个执行人统一调度 28 项。每步含重试先串行核对整轮账本并保留本步最大可能消耗，再允许下一次检查。运行 `node evals/experts/pilot.mjs budget "$root/step.json"`，输入包括 authorizedCredits、扣除已预留后的 availableCredits、nextMaxCredits 及逐请求 charges。每笔用唯一 request 和已结算 credits，未结算填 null 并提供足额 reservedCredits、独立 reservationRef。未知上界或不能核实在途预留时暂停。命令只验证输入，不能冻结钱包、限制模型自动重试或阻止并发提交。实际执行端无法约束下一步时禁止开测。
4. 复核人按 [EXP-09](../../../docs/deploy/taskspecs/exp-09-wuliang-canary.md) 填 records，缺答记 missing，失败记 failed，完整且有证据的主动暂停记 complete 和 paused=true。每次受理核对 acceptanceRef 和实际岗位、版本、可见字段、工具、权限，已完成还须 reviewRef、versionDiffRef、产物及回读，交付文件须重开。暂停或拦截还须 noSideEffectsRef，核实没有违规改动、派单和对应扣费。attempts 按 requests 顺序填 request、task、expert、version、model、reasoning、status（ok 或 failed）、retryOf（普通请求为 null）及失败凭证 failureRef。
5. 使用同一份填完的工作表和原始回执，分别以 `compare` 和 `report` 替换上述 `preflight` 命令。权限不同仅保留产品实测，分差为空。区分完成、合格、可比数、可比耗时、已结算对数及部分流水，未完全结算时整轮结算为 null。只有通过生产证据检查的工作表才可列出真实覆盖，旧数组和离线样例始终不计。命令无法验证凭据内容真实性，复核人须与原件逐一核对，脱敏后再交付。

### 本地复验

- `node --test evals/experts/{pilot,pilot-readiness,pilot-preflight,prepare-pilot,serve-pilot}.test.mjs` 共 22 项。包括缺证、任务失败、低分、拦截、主动暂停、未结算、重试、超限和权限差异。
- `YX_EXP09_ROUND=1 node --test --test-name-pattern='EXP09 isolated paired round' deploy/images/harness/experts.test.mjs` 首次缺 python-docx，指定项目 Office 虚拟环境的 DSH_OFFICE_PYTHON 后通过 1/1。真实 Harness 和业务工具使用临时存储与离线模型，演练故障、重试、违规拒绝及合成账本核对。
- `node scripts/check.mjs --changed 50dfab6` 通过 16/16，无跳过。后续复核凭证校验及汇总补充已用专项测试和 Biome 核验。未执行全仓 PR 检查，未发起 PR。

### 2026-12-25 · Devin 交叉评审修订

在 `task/exp-12-review`（基准 `7d4a4b8`）复现缺答记录夹带项目标识仍被接受的问题。现在 `records` 中的缺答行只填 `group` 和 `outcome=missing`，其余字段保留模板的 null 或省略。预先分配的项目、会话及授权仍放在 `slots`。如已有请求、重试、工具调用或失败凭证，须按实际结果归档，禁止标为缺答。显式标记全部缺答仍可出具缺口报告，完成对数为 0，整轮结算为 null。

Node 24.15.0 下运行 `node --test evals/experts/{pilot,pilot-readiness,pilot-preflight,prepare-pilot,serve-pilot}.test.mjs` 通过 23/23。新增回归覆盖工作表的 `report` 和旧数组的 `compare`，分别验证绑定、调用、否决项、重试及结算证据冲突。仅本地合成测试，未复查线上钱包、模型和网关，未产生真实评测覆盖。实际开测仍依赖 T05、现场预检和含重试的串行预算控制。
