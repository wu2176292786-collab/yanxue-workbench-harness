# 积分原子预算开发报告

日期：2026-12-06

## 审计结论与设计

现有账本位于 spawner Postgres 的 `credit_wallets` 与 append-only `credit_ledger`。现有 `charge()` 已使用 `SELECT ... FOR UPDATE` 串行化消费，但它是调用完成后的记账，不能防止多个尚未完成的调用共同超支。实例侧 `/__yx/credits/*` 与 study-agent-guard 仍保持只读和软熔断职责。

本次新增迁移 `006_credit_budget.sql`。钱包增加 `reserved_credits`，并新增 `credit_reservations` 状态表。reserve 在事务中锁定钱包行，按 `balance + free_remaining - reserved_credits` 条件判断并递增预留。settle 或 release 在同一事务中锁定预留行，幂等处理状态，并归还预留。过期预留由 `expire()` 使用 `FOR UPDATE SKIP LOCKED` 标记为 expired 并归还。预留本身不伪造消费流水，settle 才扣减既有钱包余额，因此没有第二套积分账本。

## 已实现

- `services/spawner/src/credits/budget.ts` 提供 reserve、settle、release、expire。
- `/internal/credits/reserve`、`/internal/credits/settle`、`/internal/credits/release` 仅接受 `x-yx-budget-token`，预留不足返回 409 语义，内部接口不暴露给实例。
- `deploy/gateway/hooks/yanxue_guard.py` 在 `async_pre_call_hook` 为每次 LiteLLM router 尝试预留，在成功 hook 按 usage settle，在失败 hook release。LiteLLM fallback 会重新经过 pre-call，因此每次实际尝试都有独立幂等键。
- 文本与原生生图请求都经过同一个 LiteLLM hook 路径。生图按当前配置的默认预留额度保护，实际图片价格仍由现有 ingest 定价表记账。
- reserve、settle、release 使用 reservation idempotency key 和状态转换，重复 release 不会重复归还。

## LiteLLM 覆盖边界

已核实本仓库使用的 `CustomLogger.async_pre_call_hook`、`async_post_call_success_hook`、`async_post_call_failure_hook`。这能覆盖进入 LiteLLM logger 生命周期的普通 completion、router fallback 和 native image 路由。调用方进程在 reserve 成功后、LiteLLM failure hook 未执行前崩溃时，只能依赖 TTL 和后续 `expire()` 调度归还。

上下文压缩是否由上层 harness 自己调用模型，取决于该调用是否重新进入 LiteLLM。进入 LiteLLM 的调用会覆盖，绕过 LiteLLM 的本地或其他 provider 调用无法由本 hook 观察。当前 hook 的 actual credits 对文本使用可配置的 token 估算，生产部署应设置与 pricing 表一致的 `YX_BUDGET_CREDITS_PER_MTOK`，并将生图预留值设置为最大单次图片成本。

## 付费工具链路

image-gen 等付费工具最终走 gateway 的 LiteLLM native image endpoint，因此已由同一 pre/success/failure hook 保护。实例内直接调用第三方 provider 或绕过 gateway 的工具不在本次覆盖范围，必须改为经过 gateway 才能获得服务端预算强制。

## 验证

全部测试使用本地代码和 mock 配置，没有模型、图片 provider 或云端调用。

```text
python3 -m py_compile deploy/gateway/hooks/yanxue_guard.py
cd services/spawner && npm run typecheck
81 tests passed, 0 failed, 3 skipped
```

既有测试未配置真实 Postgres，因而未宣称完成线上并发数据库故障注入。部署前必须在隔离 Postgres 执行迁移并补跑 reserve 不足、并发超支、TTL、settle 多退少补、重复 release 五项集成测试。

## 部署指引

1. 在 spawner 数据库执行迁移 006。
2. 设置 spawner 与 gateway 共享的随机 `YX_BUDGET_TOKEN`，gateway 设置 `YX_BUDGET_URL` 指向 spawner 内网地址。
3. 设置 `YX_BUDGET_RESERVE_CREDITS`、`YX_BUDGET_CREDITS_PER_MTOK`，按生产定价表核对。
4. 由调度器周期调用 `CreditBudgetService.expire()`，或增加独立内部定时任务。当前代码提供过期处理，但本次没有改已有 scheduler 的启动策略。
5. 先在 mock gateway 配置验证 HTTP 409、settle、release，再由协调者部署。未执行 SSH、rsync、重启或真实付费调用。
