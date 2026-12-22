# 路由组管理台 —— 测试计划与 Eval 评测（含 Hooks / Loop）

适用范围：Spawner 管理台的模型管理、路由组（主备 + 渠道池）、渠道体检。
评测入口：`services/spawner/evals/route-groups/run.mjs`（本目录）。

## 1. 功能重要性分级（主次）

分级依据：**失败后被谁感知、造成什么后果**。P0 是安全/资金/发布一致性红线，任何一条不过直接判不通过；P1 是核心功能；P2 是运营体验与保护；P3 是细节打磨。

| 级别 | 权重 | 功能 | 为什么重要 / 失败后果 |
|---|---|---|---|
| **P0** | 5 | 权限隔离与密钥不泄漏 | 管理台只给管理员；模型密钥不落页面、目录、路由组网关载荷。失败＝越权或凭据泄漏。 |
| **P0** | 5 | 发布原子性（网关拒绝不留下半个组） | 网关写入失败时库/目录/成员必须保持原样，否则老师会看到调不通的模型名或错误顺序。 |
| **P0** | 5 | 主备顺序与同优先级渠道池写入网关 | 决定线上请求先走谁、故障切谁、同优先级是否分摊；目录/白名单必须同步出现组名。写错＝故障切换失效或分流错误。 |
| **P0** | 5 | 生图模型永不进入自动切换链 | 生图失败自动重试可能重复扣费；必须拒绝入组，且已被引用的文字模型不能改成生图用途。 |
| **P1** | 3 | 路由组创建 / 调整 / 删除闭环 | 主流程：落库、网关、目录、虚拟密钥白名单同步，删除后成员模型不受影响。 |
| **P1** | 3 | 非法输入拒绝与无副作用 | 少于两个成员、重复成员、优先级非 1–999 整数、组名非法/重名、未知模型、生图模型都要被明确拒绝，且不改任何状态。 |
| **P1** | 3 | 成员模型生命周期联动 | 模型改名要跟着改成员名、网关、体检记录；被路由组引用的模型不能删/不能改用途并给出明确提示；移除引用后可删。 |
| **P1** | 3 | 多把密钥的渠道池 | 同组不同成员各自用自己的密钥注册网关；同优先级＝分摊池，改成不同优先级＝主备。 |
| **P1** | 3 | 渠道体检（正常/异常、连续失败、恢复、SSRF） | 复用安全探针：记录每次结果、连续失败累加、恢复清零；探针必须拒绝回环/内网地址。 |
| **P1** | 3 | 模型管理：添加/删除与密钥隔离 | 添加同步网关/目录/白名单；密钥文件 0400、明文不进目录与页面；删除清理完整。 |
| **P2** | 1 | 页面信息清晰、空态有出口、文案可懂 | 同优先级要写“分摊”而不是“先试/第几个尝试”；空态、候选不足、错误提示都要给运营看得懂的下一步。 |
| **P2** | 1 | 体检/探测限流 | 一分钟超过 20 次被挡住并提示等待，避免高频探测打爆上游。 |
| **P3** | 0.5 | 发布确认文案细节 | 有在线实例说清在线数和活跃保护；不知道数量时不编造数字。 |

## 2. Eval 用例（自动化，按上表顺序）

| 用例 id | 级别 | 覆盖点 |
|---|---|---|
| `p0-access-and-no-secret-leak` | P0 | 未登录/普通用户被拒；403 不产生副作用；页面、目录、网关路由载荷无明文密钥 |
| `p0-publish-atomicity` | P0 | 假网关拒绝 `/config/update` 时新建/调整/删除都被拒绝；不留下半个组；恢复后可正常删除 |
| `p0-routing-priority-and-pool` | P0 | 主备按优先级排序写 `routing_groups`；同优先级同数字；目录/白名单含组名；每次全量同步 |
| `p0-image-never-failover` | P0 | 生图模型入组被拒（页面提示可读，服务层理由明确提到重复扣费）；已引用模型不能改成生图并提示先移除引用；候选列表不出现生图模型 |
| `p1-route-group-lifecycle` | P1 | 表单创建→页面→调整→删除；目录/网关/白名单联动；成员模型保留；空态 |
| `p1-validation` | P1 | 12 类非法新建（成员/优先级/组名/未知/生图）＋非法调整；全部不产生副作用；中文提示可读 |
| `p1-member-lifecycle` | P1 | 成员模型改名四处联动（成员/网关/页面/体检）；被引用删除被拦并指路；移除引用后可删 |
| `p1-key-pool-multi-key` | P1 | 两个成员各自密钥独立注册；同优先级分摊；改优先级变主备顺序 |
| `p1-health-check` | P1 | 3 个模型（2 文 1 图）体检；汇总/落库/连续失败累加/恢复清零；页面展示；探针拒绝回环地址且不发请求 |
| `p1-model-admin` | P1 | 添加模型写入网关/目录/白名单；密钥 0400 且不进目录与页面；删除清理完整 |
| `p2-ux-and-copy` | P2 | 分摊池文案、表单 required/确认文案、导航、空态、错误提示 |
| `p2-health-rate-limit` | P2 | 高频体检触发 `too_many_probes` 并给出等待提示 |
| `p3-ux-confirm-details` | P3 | 有实例数/未知实例数两种确认文案不编造数字 |

## 3. 分层测试策略

1. **单元/集成测试（快，已进仓库检查）**：`services/spawner/test/routes-admin.test.mjs`（16 条）、`models-admin.test.mjs`、`probe.test.mjs`。覆盖纯函数、路由处理器、服务层边界；需要 `YX_TEST_DATABASE_URL` 的用例无库自动跳过。
2. **Eval 评测（本目录，按重要性加权评分）**：真实 Spawner HTTP 表单 + 真实 PostgreSQL + 真实 HTTP 的假 LiteLLM 管理接口；体检探针注入。不打真实上游、不花钱、不出图。**验证管理面契约**。
3. **真实 LiteLLM 数据面验证（手工/按需，不纳入此自动 eval）**：用 `litellm-spike:local` 容器验证主成员 500 时自动切到备成员、同优先级分摊。此前已实测过一次；每次改动网关接入层后建议复跑。
4. **浏览器模拟用户测试（按需）**：用真实浏览器走创建/编辑/删除/体检表单，检查布局与确认框；上一轮已执行并修复 5 个 UX 问题。

## 4. 评分与门禁

- 总分 = 通过检查的权重和 / 全部检查的权重和 × 100（保留 1 位小数）。
- 门禁 **必须同时满足**：① 所有 P0 检查通过（一票否决）；② 总分 ≥ `--target`（默认 100）。
- 另有两类**内置钩子守卫**（见下），任何一条失败都会作为 P0 失败检查计入并触发一票否决：
  - `invariant:no-secret-leak`：本用例期间所有 HTTP 响应、`catalog.json`、网关 `/config/update` 与 `/key/update` 载荷、体检消息里都不得出现已知明文密钥；
  - `invariant:state-consistency`：`catalog.json` 模型集合 = 内置模型 + 启用的已添加模型 + 路由组名；网关 `routing_groups` = 数据库路由组按优先级排序后的载荷；虚拟密钥白名单 = 上述模型集合。

## 5. Hooks（钩子）

两套钩子走同一条事件总线（`hooks.mjs`）：

### 5.1 内置钩子

| 事件 | 钩子 | 作用 |
|---|---|---|
| `run:start` | `preflight` | 数据库可连、假网关健康、管理员会话可用 |
| `case:before` | `reset-fixture` | 清空平台表、密钥目录、假网关状态、响应审计与探针记录，物化干净目录（用例独立性） |
| `case:after` | `invariant:no-secret-leak` | 密钥明文泄漏审计（失败→P0 失败检查） |
| `case:after` | `invariant:state-consistency` | 目录/白名单/网关路由组与数据库一致性审计（失败→P0 失败检查） |

### 5.2 外部命令钩子（`hooks.json`）

同目录 `hooks.json` 默认挂了一个事件日志钩子 `hooks/event-log.mjs`，把事件元数据追加到 `$YX_EVAL_OUT/hook-events.jsonl`（不记密钥、不记完整载荷）。可挂自己的命令，例如：

```json
{
  "case:failed": [{ "name": "notify", "cmd": "node scripts/notify-failure.mjs", "timeoutMs": 10000 }],
  "loop:fix": ["echo fix requested"],
  "loop:end": [{ "name": "ci-summary", "cmd": "cat $YX_EVAL_REPORT | head" }]
}
```

- 可用事件：`run:start`、`case:before`、`case:after`、`case:failed`、`iteration:start`、`iteration:end`、`loop:start`、`loop:iteration:end`、`loop:fix`、`loop:end`。
- 载荷 JSON 从 stdin 传入；环境变量 `YX_EVAL_EVENT`、`YX_EVAL_OUT`、`YX_EVAL_ITERATION`。
- 命令非零退出会记入报告；默认不阻断，加 `--strict-hooks` 后也会变成失败检查。
- 用 `--hooks <文件>` 换配置，或删掉 `hooks.json` 不挂外部钩子。

## 6. Loop（循环）

父进程按轮次驱动评测，每一轮启动**全新的子进程**（`--single`），因此修复命令改了源码后，下一轮真正在改动后的代码上运行。

- 每轮：`run:start` → 逐用例（`case:before` → 用例 → `case:after`，失败时 `case:failed`）→ 计分 → `iteration:end`。
- 父进程在轮次之间：`loop:iteration:end`；未通过且有下一轮时，如果配置了 `--fix-cmd`，触发 `loop:fix` 并执行修复命令。
- **停止条件**：门禁通过（P0 全过且总分 ≥ `--target`）提前收敛；否则到 `--loop N` 上限停止。
- **不配置修复命令**时多轮等价于稳定性检查：同一套断言重跑多轮，报告里列出“有时过有时不过”的抖动检查项（`stability.flaky`）。
- **配置 `--fix-cmd`**时是闭环修复：

```sh
node evals/route-groups/run.mjs --loop 3 --fix-cmd 'node scripts/auto-fix.mjs'
```

修复命令可用环境变量：`YX_EVAL_REPORT`（本轮 `iteration-N.json` 路径）、`YX_EVAL_FAILURES`（失败用例 id，逗号分隔）、`YX_EVAL_ITERATION`、`YX_EVAL_OUT`。

## 7. 运行

```sh
cd services/spawner

# 只测评估框架自身（计分/循环/钩子，不需要数据库）
node --test evals/route-groups/lib.test.mjs

# 列出用例与权重
node evals/route-groups/run.mjs --list

# 单轮评测（自动找测试库；推荐显式指定独立库）
YX_EVAL_DATABASE_URL='postgres://…' node evals/route-groups/run.mjs --out /tmp/yx-route-eval

# 3 轮重复性评测（失败会自动重跑，直到通过或到 3 轮）
node evals/route-groups/run.mjs --loop 3 --out /tmp/yx-route-eval

# 只跑红线 + 核心功能
node evals/route-groups/run.mjs --tier P0,P1
```

数据库解析顺序：`YX_EVAL_DATABASE_URL`（原样使用）→ 从 `YX_TEST_DATABASE_URL` 或 docker `yx-test-pg` 取连接信息并尝试创建独立库 `yx_eval_routes` → 建库失败则退回原库并清空平台配置表（报告会注明）。演示库/生产库不要填进来。

输出：`report.md`（人读）、`report.json`（机读，含检查明细、钩子记录、每轮分数、稳定性、修复命令输出）、`iteration-N.json`、`hook-events.jsonl`。

## 8. 边界与不在本 eval 内的事

- 不调用真实模型/生图 provider，不验证计费账本数值；只验证管理面契约与载荷形状。
- 不启动真实 LiteLLM 验证数据面自动切换/冷却（见第 3 节第 3 层，需单独容器验证）。
- 不启动浏览器验证视觉布局（见第 3 节第 4 层）。
- 体检弹窗/确认框的浏览器原生交互不执行，只验证 HTML 契约（`required`、`data-confirm` 文案）。

## 9. 基线

**2026-12-18 首次基线**（本地，独立评测库 `yx_eval_routes`，`node evals/route-groups/run.mjs`）：

- 13 个用例、53 条检查全部通过，总分 **100 / 100**，门禁通过：P0 19/19、P1 26/26、P2 6/6、P3 2/2。
- 评估框架自测 `node --test evals/route-groups/lib.test.mjs`：12/12 通过。
- 循环实测：`--only p0-routing-priority-and-pool,p3-ux-confirm-details --loop 3 --strict-hooks --fix-cmd '…'`
  配合一个只在第 1 轮失败的外部钩子：第 1 轮失败（得分 72.2）→ 修复命令执行 → 第 2 轮 100 分收敛（2/3 轮）。
  持续失败场景 `--loop 2` 正确停在 `max-iterations` 且门禁未通过。
- 全量 Spawner 测试（含本次新增的框架单测）：441 项，437 通过、4 跳过、0 失败。

首次运行结果记录在 `report.md`（输出目录）中；门禁要求 P0 全过、总分 100。若后续有意降低目标分，可用 `--target` 并在变更说明里写明原因。
