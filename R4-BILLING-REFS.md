# R4 调研：AI 产品的积分消耗与收费体系——GitHub 开源方案参照

> 调研日期：2025-12-03。所有结论均来自对下列仓库的**真实代码阅读**（浅克隆于调研时
> 的最新 main），文末附每个结论的代码出处。纯调研文档，不改产品代码。

## 0. 调研对象速览（star/许可证/活跃度）

| 仓库 | license | 活跃度（调研时点） | 对我们的角色 | 许可证红线 |
|---|---|---|---|---|
| `songquanpeng/one-api` | **MIT** | 最后提交 2025-02，已停更 | quota 模型/兑换码/分组倍率的**设计原型** | 无，可直接借鉴思路（仍建议自己写） |
| `QuantumNous/new-api`（原 Calcium-Ion/new-api 已迁移） | **AGPL-3.0** | 极活跃（调研当天有提交） | 支付对接/订阅/钱包双轨的**参照**，功能最全 | ⚠️ **AGPL：只读不抄，不能引入其代码**；引入整个 new-api 则我们的 SaaS 须开源或买商业授权 |
| `getlago/lago` | **AGPL-3.0**（有商业云） | 极活跃 | metering→billing 重型标杆 | 同上；且自托管整套约 6+ 组件 |
| `openmeterio/openmeter` | **Apache-2.0** | 极活跃 | 云原生 metering + credit/ledger/entitlement | Apache 友好，但架构重（Kafka+ClickHouse+PostgreSQL+K8s） |
| `BerriAI/litellm` | MIT（核心） | 极活跃 | **我们已在用**，spend 数据模型直接可读 | 无 |
| `danny-avila/LibreChat` | MIT | 活跃 | 用户余额 + auto-refill + reservation 的 TS 参照 | 无 |
| `lobehub/lobe-chat` | LobeHub Community License（**非 OSI 开源**，商用受限） | 活跃 | 开源版**没有**计费层——计费在其闭源 Cloud | ⚠️ 许可证本身就不允许自由使用，且无可借鉴代码 |

注：任务书写的 `songquanwei/one-api` 不存在，实际指 JustSong 的 `songquanpeng/one-api`。

---

## 1. 核心问题逐条回答

### Q1. 积分模型选型：预付费积分 vs 订阅额度 vs 混合？

**业界 AI 产品的主流答案是「混合」，但小团队起步只做「预付费积分」。**

- **one-api/new-api（中文 LLM 网关事实标准）**：纯预付费 quota。`user.quota`（钱包余额）+ 兑换码充值，没有订阅概念。new-api 在 2024–2025 演进中**后补了订阅**（`SubscriptionPlan`/`UserSubscription`），且订阅与钱包并存——说明市场的需求演化路径就是：先钱包，后订阅。
  - 出处：`one-api/model/user.go`（quota/used_quota 字段）；`new-api/model/subscription.go:159`（SubscriptionPlan：price_amount、duration、total_amount 配额、quota_reset_period 周期重置、upgrade_group 升级分组）。
- **Lago**：prepaid credits + subscriptions with allowances + overages 全部支持，明确写明「prepaid credits with automatic top-ups」「subscriptions with allowances, minimum commitments, and overages」（`lago/README.md`）。
- **LibreChat**：预付费 tokenCredits + **auto-refill**（按周期自动补充到固定额度或累加，`refillMode`），本质是「管理员配置的免费/订阅式额度」用预付费账本实现。
  - 出处：`librechat/packages/data-schemas/src/types/balance.ts`（tokenCredits、autoRefillEnabled、refillIntervalValue/Unit、refillAmount、refillMode、allotment）。

**给研学工作台的结论**：
1. 起步只做**预付费积分钱包**（一个余额数 + 一本流水账），免费内测额度=管理员手工赠送的积分。
2. **不要一开始做订阅**。等出现「机构客户包月」的真实付费需求，再叠加订阅层。new-api 的混合模型（订阅配额先扣、耗尽后回落钱包，`AllowWalletOverflow`）是届时可直接参照的设计，出处 `new-api/service/funding_source.go` + `billing_session.go:455-464`（subscription_first/wallet_first 回退）。
3. 免费额度防刷见 Q4。

### Q2. 计量数据流：LiteLLM spend + image-quota 怎么流入积分系统？分组倍率值不值得抄？

**现有设施的现状**（harness 仓库实读）：
- LiteLLM 侧：每个虚拟 key 的 `LiteLLM_SpendLogs`/`LiteLLM_UserTable.spend`（**美元成本**），有 `max_budget`/RPM。LiteLLM 计费是**成本视角**（spend = 上游 token 成本），不是**售价视角**。
  - 出处：`litellm/litellm/proxy/_types.py:1821-1835`（max_budget、model_max_budget）；`litellm/proxy/spend_tracking/`。
- image-quota 侧：Lua 原子 `reserve(n)`→`settle(data.length)`/`release()`/`markUnknown()`，幂等键为 Idempotency-Key，状态机单向。**这套预扣-结算语义已经是对的**，和 new-api 的 BillingSession 同构。
  - 出处：`harness-poc/services/image-quota/README.md`。

**数据流建议（薄积分层方案）**：
```
LiteLLM SpendLogs（成本$） ──sync──┐
                                   ├─→ 积分账本（ledger）：每次消耗记一行
image-quota settle（张数） ────────┘    {user, source, amount, cost, price, ref_id}
                                            │
                          余额 = Σ流水（或缓存余额 + 定期对账）
```
- 关键设计：**成本与售价分离**。流水行同时记 `cost`（上游花了我们多少钱）和 `price`（扣用户多少积分）。LiteLLM 只给你 cost，price 由我们自己的定价表决定（文本按 token×模型售价倍率，图片按张数×张价）。
- **分组倍率（modelRatio × groupRatio × completionRatio）值得抄思想、不值得抄实现**：
  - 它的本质是「同一上游成本，对不同用户群卖不同价」（vip/svip 分组）+「输出 token 比输入贵」的定价系数表。出处：`one-api/relay/billing/ratio/group.go`（内存 JSON 配置）、`new-api/setting/ratio_setting` + `service/quota.go:49-88`（quota = (input + output×completionRatio + audio…×ratios) × modelRatio × groupRatio）。
  - 我们不需要多用户分组（研学工作台用户是同质机构的运营/老师），**只需要一张模型定价表**（模型 → 每千 token 售价 / 每张图售价）。这恰好就是 LiteLLM `model_prices_and_context_window.json` 的成本表结构，照抄格式、换成我们的售价即可。OpenMeter 甚至把这张成本表做成了独立子系统 `openmeter/openmeter/llmcost/`（全局价 + 租户 override），印证「模型价格表」是独立一等公民。
  - new-api 还有个值得抄的小设计：`UsePrice`（固定价）vs ratio（比率）双模式——按次计费的模型（如图像/视频生成）用固定价，token 模型用比率。出处 `new-api/service/quota.go:31-38`。

### Q3. 冷启动收费路径：无企业资质的个体/小团队在国内收款的真实选项（如实标注风险）

开源世界（new-api）现实集成的支付方式及其实际含义：

| 路径 | 资质要求 | 合规风险 | 说明 |
|---|---|---|---|
| **微信支付/支付宝官方商户** | **营业执照**（个体工商户即可，注册成本趋近于零）| 无风险，正路 | new-api 本身**没有**直连微信/支付宝官方通道——因为目标用户大多没资质。有营业执照就应走官方，别走下面的野路子 |
| **易支付类（epay）** | 无（个人身份证）| ⚠️ **高风险**：多为第四方聚合支付，无支付牌照属违规经营，平台随时跑路/冻结/涉洗钱连坐；资金不经你手，结算 T+n 看人品 | new-api 的 `go-epay` 对接就是这类（`new-api/controller/topup.go:306-356`，Calcium-Ion/go-epay 是彩虹易支付类程序的通用协议）。开源圈普遍在用 ≠ 合规。它技术上也有回调验签+pid 校验（`topup.go:473-491`），但技术正确不解决资金合规问题 |
| **Stripe / Creem / Waffo** | 境外主体或 Stripe 支持的地区 | 对国内个体基本不可用；Creem/Waffo 是面向开发者的 MoR（记录商户），可解决合规开票但面向海外收款 | new-api 都有对接（`topup_stripe.go`、`topup_creem.go`、`topup_waffo*.go`）——只在我们做海外版时有意义 |
| **兑换码 + 线下收款**（微信/支付宝个人收款码、对公转账） | 无 | ⚠️ 灰色但常见：个人收款码经营性收款违反微信/支付宝协议，量大易被风控限制；无法开票；但法律风险远低于易支付 | **内测转商业化初期最现实的路径**：人工/半自动发兑换码。one-api/new-api 的 redemption 机制天然支持（见 Q6），机构客户本来就会要合同+对公转账+发票，到那时你已经有营业执照了 |
| **淘宝/微店卖兑换码** | 店铺资质（个人可开淘宝店）| 低风险但有平台抽成和虚拟商品类目限制 | 中文 SaaS 小团队的现实常用路径 |

**如实结论**：不存在「无资质+低风险的在线自动收款」。推荐路径：**尽快注册个体工商户（或公司）拿微信/支付宝官方商户号**；过渡期用「个人收款码 + 兑换码」手工流程，控制规模、如实记账；**不要碰无牌照易支付平台**。

### Q4. 免费→付费衔接：内测免费额度怎么和积分体系共存、怎么防刷？

业界做法（从代码里读到的）：
- **免费额度就是钱包余额的一部分**：new-api `QuotaForNewUser`（注册赠送）、`QuotaForInviter/Invitee`（拉新奖励），全部直接打进同一个 `quota` 字段，出处 `new-api/common/constants.go:130-132`、`model/user.go:574-576`。**不需要单独的免费额度系统**——赠送积分与充值积分可以同池。
- **但更优做法是分池**：OpenMeter/Lago 的 credit grant 模型里，每笔 grant 有**过期时间**和优先级，免费赠送的 grant 可以设 30 天过期、充值的不设。OpenMeter 有独立的 `credit/grant` + `balance` + `entitlement` 子系统。建议我们的账本流水行上加 `kind`（grant_free/grant_paid/consume/refund）和 `expires_at`，消耗时**先扣快过期的免费积分**（FIFO by expiry）。
- **防刷（内测 10 人场景几乎不用做，但要知道的攻击面）**：
  - 一人多号：邀请制 + 手机号验证即可，内测阶段人工审核；
  - 免费额度被脚本刷爆：现有 LiteLLM max_budget + RPM 已是第一道闸，image-quota 按自然日限额是第二道；积分层再加**每用户每日消耗上限**（流水表按日聚合判断，成本低）；
  - LibreChat 的 auto-refill 模式（每天/每月自动补到 N 积分，`refillMode` 区分「补满」与「累加」）恰好是「内测 ¥5/天」语义的现成实现参照——**每日免费额度 = refillMode=补满、refillAmount=¥5 等值积分、每日触发**，用账本就能实现，不用单独系统。

### Q5. 架构决策：自建薄积分层 vs 引入 new-api vs Lago/OpenMeter

**决策矩阵**（功能覆盖 / 侵入度 / 维护成本 / 与现有 gateway-front 兼容性）：

| 方案 | 功能覆盖 | 侵入度 | 维护成本 | 兼容性 | 评 |
|---|---|---|---|---|---|
| **A. 自建薄积分层**：读 LiteLLM spend + image-quota settle 事件，写 PostgreSQL/SQLite 账本，钱包余额+流水+兑换码 | 起步够用：余额/流水/兑换码/每日免费额度/定价表。订阅、发票、优惠券以后再加 | **低**：gateway-front 内嵌一个模块（同 image-quota 模式），LiteLLM 不变 | **低**：~1-2k 行代码，无新基础设施 | **完美**：我们的 quota 语义（reserve/settle/release/unknown）与计费语义天然同构 | ✅ **推荐** |
| **B. 引入 new-api 替换 LiteLLM+gateway-front** | 最全：钱包/订阅/兑换码/epay/Stripe/分组倍率/渠道管理 | **极高**：网关层重做，image-quota、gateway-front 全部废弃重写；模型路由/白名单/并发队列都要在 new-api 体系里重建或绕过 | **高**：跟上游 AGPL 项目升级节奏，或 fork 后背维护包袱 | **差**：它与 LiteLLM 是**竞争关系**，功能重叠面大 | ❌ 否决：功能重叠 70% 却要多背 30% 不适配的复杂度；且 AGPL 要求我们的 SaaS 开源 |
| **C. Lago（AGPL）** | 最全（企业级：metering/pricing/credits/entitlement/invoice/payment） | 高：事件要全部重新打点成 Lago events；它只做 billing 不做网关，**网关还是要自己维护** | **极高**：Rails 应用 + PostgreSQL + Redis + Kafka + ClickHouse + events-processor（Go），6+ 组件的自托管 | 中：API-first，理论上可集成 | ❌ 否决：10 个内测用户用航空母舰；AGPL |
| **D. OpenMeter（Apache-2.0）** | metering/entitlement/credit 强，invoice 弱于 Lago | 高：同上，事件重新打点；Kafka+ClickHouse 不可省 | 高：K8s 化部署，组件多 | 中 | ❌ 现阶段否决；**但它是最值得长期关注的**（Apache-2.0、有 llmcost 子系统、credit/ledger 设计干净），未来日事件量到百万级再评估 |

**new-api 与 LiteLLM 竞争关系的账**：两者在「模型路由/渠道管理/key 池/重试/预算控制」上功能高度重叠，引入 new-api 意味着 LiteLLM 能做的它都能做——但反过来不成立的是**我们已经投入的**：gateway-front（认证/白名单/并发队列/幂等）、image-quota（按张预扣）、与 harness Agent 运行时打通的虚拟 key 体系。重写成本远大于「薄积分层」的新增成本，而且 new-api 的计费是围绕「卖 API 转发」设计的（token 倍率、渠道差价），我们的业务是「卖成品物料（手册/海报/方案）」——计费单位迟早是「件」而不是 token，薄积分层反而更贴业务。

### Q6. 防滥用：积分系统攻击面与开源世界的防御（全部有代码出处）

1. **并发超花（同一余额并发扣两次）**：
   - 原子条件更新：`UPDATE users SET quota = quota - ? WHERE id = ? AND quota >= ?`，`RowsAffected==1` 才成功。出处 `new-api/model/quota_reserve.go:143-148`（reserveUserQuotaDB）。
   - Redis 快路径 + 降级：cache 命中用 Redis 原子扣减，miss/异常降级到 DB 条件更新；持久化失败要**补偿回滚缓存**。出处 `quota_reserve.go:164-190`。
   - 我们的 image-quota 已经是这个模式（Lua 原子 check+INCRBY）——文本侧照抄即可。
2. **重放（支付回调/退款/结算重复执行）**：
   - 支付回调：进程内锁只是优化，正确性靠**数据库行锁（SELECT … FOR UPDATE）+ 状态机**（pending→success 单向），重复回调识别为 `alreadyDone` 幂等返回。出处 `new-api/model/topup.go:177-201`（RechargeEpay）、`controller/topup.go:494-520`。
   - 兑换码：**CAS**——`UPDATE redemptions SET status=used WHERE id=? AND status=enabled`，`RowsAffected==0` 即并发抢兑失败（即使 SQLite 无行锁也安全）。出处 `new-api/model/redemption.go:161-176`。
   - 退款：**非幂等操作（quota += N）绝不重试**；幂等退款（带 requestId 的订阅退款）才允许重试，且最多 3 次退避。出处 `new-api/service/funding_source.go:66-69, 118-131`。
   - 结算两阶段提交：资金来源先提交、令牌额度后调整；若资金已提交而令牌失败，**标记 fundingSettled 防止后续 Refund 误退资金**。出处 `new-api/service/billing_session.go:35-70`。
3. **负数积分**：条件更新天然杜绝（quota >= ? 不满足则扣减失败）；new-api 另有 `QuotaClamp` 边界保护。入口校验 `quota < 0` 直接拒绝（`quota_reserve.go:165`）。
4. **预扣膨胀攻击**（用巨大 max_tokens 请求占住额度）：预扣量 = promptTokens + maxTokens，但有「信任旁路」优化——余额 > 100×预扣量时跳过 token 级预扣（`one-api/relay/controller/helper.go:82-87`）。注意这是**性能优化不是安全机制**，安全边界仍是原子扣减。
5. **密钥泄露面**：image-quota 已有好实践——Redis 里只存虚拟 key 的 sha256，不落明文。积分层同样原则：账本里记 user_id，不记 key。

---

## 2. 明确推荐与实施路线草图

### 推荐：方案 A「自建薄积分层」，分三期

**第一期（内测期，~1 周工作量）——积分账本 + 每日免费额度**
```
services/credits/   （与 image-quota 同级的内嵌模块，gateway-front 调用）
├─ ledger 表：id, user_id, kind(grant_free/grant_paid/consume/refund),
│   amount, cost_cny, source(text_token/image_count/manual), ref_id,
│   idempotency_key UNIQUE, expires_at, created_at
├─ balance = Σ流水（加 user_id 索引）；余额校验用条件 UPDATE 或
│   Redis 计数器（照抄 image-quota Lua 模式）
├─ 消耗接入：① 文本——gateway-front 读 LiteLLM SpendLogs 增量同步
│   （按 request_id 幂等）或在代理路径上直接用 usage 记账（更实时）
│   ② 图片——image-quota settle/release 钩子里同步记账
├─ 每日免费额度：cron/惰性触发，¥5 等值积分「补满式」grant_free，当日过期
└─ 用户侧只读 API：余额 + 流水列表（给工作台 UI「我的消耗」）
```

**第二期（商业化启动，~1-2 周）——兑换码 + 定价表 + 收款**
```
├─ 定价表：模型 → 售价（token 比率 or 按张固定价，双模式抄 new-api）
├─ 兑换码：随机 32 字符、CAS 核销（抄 new-api redemption 设计，自己写）、
│   管理后台批量生成/作废
├─ 收款：个体户/公司注册 → 微信+支付宝官方商户（PC 网站支付 Native 扫码），
│   回调验签 + 订单状态机 + FOR UPDATE 行锁（全部有 new-api 现成设计可参照）
└─ 流水增加 payment 关联，金额/积分汇率管理后台可配
```

**第三期（有机构包月需求时）——订阅层**
```
参照 new-api UserSubscription：总额度 + 周期重置 + 耗尽回落钱包 + 到期降级。
届时再评估是否值得引入 OpenMeter（Apache-2.0）做专业 metering。
```

### 贯穿三期的纪律
- **诚实优先**：流水不可变（只增不改），余额只是流水的缓存；每日对账任务比对 `Σ流水 == 余额`，不一致报警——继承 image-quota `markUnknown` 对账集合的思路。
- AGPL 红线：new-api/lago 只读设计不抄代码；我们全部自己写（它们的 Go/gorm 实现本来也无法直接搬进 TS 技术栈）。
- 计量与售价分离（cost vs price 两列），定价调整不动历史流水。

## 3. 关键代码出处索引

| 主题 | 文件 |
|---|---|
| 原子预扣/条件更新 | `new-api/model/quota_reserve.go:143-190` |
| 兑换码 CAS 核销 | `new-api/model/redemption.go:136-176`；`one-api/model/redemption.go:54-90` |
| 支付回调幂等 | `new-api/model/topup.go:177-230`；`new-api/controller/topup.go:430-527` |
| epay 协议对接 | `new-api/controller/topup.go:306-356`（Calcium-Ion/go-epay）|
| 订阅+钱包双轨 | `new-api/service/funding_source.go`；`new-api/service/billing_session.go`；`new-api/model/subscription.go:159-300` |
| 预扣-结算-退款生命周期 | `one-api/relay/controller/helper.go:60-140`；`new-api/service/billing_session.go` |
| 分组/模型倍率 | `one-api/relay/billing/ratio/group.go`、`ratio/model.go`；`new-api/service/quota.go:49-88` |
| LibreChat 余额+auto-refill+reservation | `librechat/packages/data-schemas/src/types/balance.ts` |
| OpenMeter credit/llmcost 子系统 | `openmeter/openmeter/credit/`、`openmeter/openmeter/llmcost/` |
| Lago 事件管线 | `lago/events-processor/`（Go）、`lago/README.md` |
| LiteLLM budget/spend 模型 | `litellm/litellm/proxy/_types.py:1821-1835`、`litellm/proxy/spend_tracking/` |
| 现有 image-quota 记账语义 | `harness-poc/services/image-quota/README.md` |
