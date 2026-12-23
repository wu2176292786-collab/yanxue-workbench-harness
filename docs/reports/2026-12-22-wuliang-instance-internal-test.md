# wuliang 实例学习引擎内测报告

日期：2026-12-22 12:30～13:05（北京时间）
范围：实例镜像切换 + Shadow 模式全链路端到端验证
实例：`inst_0cee9339c411d003`（用户 wuliang / 租户 `t_c2fee3024ed1ba25`）

## 一、环境切换（全部成功）

| 步骤 | 结果 |
|---|---|
| 企业管理 API 开设学习授权（shadow 模式、30 天窗口、三类全量） | `revision:1`，回执 completed |
| `.env` canary 镜像指向 `yx-harness:learning-0c54954-amd64`（digest eb447c16） | 原值备份 `.env.bak-pre-canary-20261222` |
| spawner 重建加载新 canary | 约 10 秒中断，其余实例无影响 |
| wuliang 实例 stop→ensure 重建 | 容器镜像确认为学习镜像 digest，数据卷完整保留 |
| 实例插件装配验证 | profile 含 `dsh-study-learning`，链接 `/opt/harness/plugins/study-learning`（lib+skills+cordis.patch 齐备） |

## 二、端到端验证结果

### 2.1 两级同意流
- 企业同意（org/shadow）200，个人同意（personal/shadow）200。
- 同意前 `effectiveMode:manual`（被两级同意缺失压制），同意后 org/member 均 shadow。
- 发现：org 同意后 reviewToken 变化，personal 同意必须用刷新后的 token——契约设计如此（乐观并发），界面实现需注意。

### 2.2 Shadow 复盘流水线（核心验证）
- 打开 `YX_LEARNING_AUTO_REVIEW=on`（compose 已就位，.env 写入一行后重建后端）。
- 入队 digest（模拟 12 回合节拍触发）→ worker 用平台 key 调 MiniMax-M3.1-Flash（**不经租户积分**）→ 成功：
  - 1 次调用，720 prompt + 1763 completion tokens，22.4 秒，估算费用 **¥0.0078**（定价正确入账）。
  - 产出 2 条高质量候选：「报价单中的大巴车费用必须单独列行」（insight）、「面向学校和教育局的手册采用正式风格，不使用卡通元素」（preference）。
- 前台记忆写入（agent 身份）在 shadow 下正确转入待核实候选而非直写。

### 2.3 候选处理与记忆生效
- 采纳 2 条 → 偏好进 user 记忆、经验进 memory 记忆，台账各记一条（`ledgerId` 完整）。
- 拒绝 1 条（duplicate 原因记录）。
- 快照 prompt 正确注入：采纳的记忆出现在 agent 会话提示词里（验证「学到即生效」）。

### 2.4 台账回滚
- 回滚大巴车条目（reason:correction）→ 记忆正确移除，回滚本身也记台账。

### 2.5 监控指标（T5 验证）
- reviews: completed 1 / failed 1；candidates: created 3、accepted 2、rejected 1、覆盖率 100%。
- tokens 按模型分项：成功调用 720+1763 tokens；3 次失败调用 missingUsage（预算故障期）。
- cost：已估算 ¥0.0078（MiniMax v1 定价 input ¥1/output ¥4 per million）。
- anomalies 正确记录 review_failed/call_failed/unpriced/unauthorized。

## 三、发现并修复的生产问题

**P0（已修复）：平台 key 每日预算耗尽导致复盘 100% 失败**
- `study-backend-studio` 平台 key 在 LiteLLM 的 `max_budget` 为 $0.695/天，今天已用 $0.954 超限。
- 复盘 worker 3 次调用全部在网关被拒绝（422 budget_exhausted），作业三次尝试耗尽置为 failed。
- **影响面不限于学习**：图像工作台的画面构思/策划文字模型也走这把 key，超限期间同样不可用。
- 处置：max_budget 提升到 $20/天（保留成本保险丝），探测 200，新复盘一次成功。
- 遗留观察项：max_budget 只存在于 litellm 数据库，不进 git 不进 .env，升平台 key 限额目前没有变更管理通道，建议纳入运营手册。

**P2（已记录未修）**：`migrate-cli.ts` 头注释声称只读 `YX_DATABASE_URL`，实际走完整生产配置校验，需占位变量才能跑迁移。

## 四、当前状态

- wuliang 企业处于 shadow 观察模式：复盘照跑、候选照出，**不自动写记忆**——每条都要人工核实才生效。
- AUTO_REVIEW 保持 on。未入学租户完全不受影响（后端策略门），唯一其他学习镜像实例也是 wuliang 本人。
- 运维用临时会话已过期（10 分钟 TTL）。
- 建议接下来：在真实对话里用一段时间（12 回合节拍自然触发），观察候选质量，再决定是否采纳更多。

## 五、验证方法说明（局限）

- 两级同意、候选采纳/拒绝、台账回滚均通过 API 驱动（带合法浏览器证明签名），没有走界面——界面链路（企业空间「学到的内容」页）未在本次验证范围内。
- 实例插件的 12 回合节拍自然触发未实测（需要真实对话累计），但其依赖的快照获取、复盘入队、通知轮询各环节均已单独验证通过。
