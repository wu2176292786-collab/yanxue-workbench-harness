# Study Agent Guard 开发报告

日期：2026-12-05

## 当前调用链审计

本地 upstream/deepseek-harness 版本为 `0.2.3-alpha.3`。`dsh-home/profiles/study/cordis.patch.yml` 只覆盖模型、网页 provider 和生图网关配置，没有 guard 插件。`dsh-tool-web` 与自定义网页工具最终进入 Tool Registry，工具执行层提供正式的 `tools/pre-execute` 与 `tools/post-execute` waterfall。官方 `repeat-tool-reminder` 已验证使用 post-execute 观察重复调用，但只给模型提醒，不阻止调用。

Agent 循环通过会话事件提交 turn、step、tool call/result 和结束事件。`session/event` 适合恢复和审计，工具拦截必须使用 `tools/pre-execute`，因为这里能在 dispatch 前拒绝。`agent/turn-stopping` 可观察停止阶段。上下文压缩插件折叠会话事件，压缩结果不应作为业务状态账本。

审计结论是模型调用和积分结算发生在 deploy/gateway 的 LiteLLM 链路，实例内积分桥目前是只读 GET，study-agent-guard 不伪造余额或扣费。要满足服务端原子预算预留，下一步应在 spawner/gateway 增加带幂等键的 reserve/settle/release API，并由 gateway 在模型请求前强制调用。当前插件对工具侧做调用次数、重复、失败和付费操作幂等保护。

## 插件实现

目录为 `plugins/study-agent-guard/`，通过 cordis patch 插入，未修改上游源码。正式使用的接口只有已核实的 `tools/pre-execute` 和 `tools/post-execute`。每个 Agent 会话维护任务时间、工具次数、连续失败、重复调用和付费 operationId 状态。

- 超时、工具次数、连续失败和相同工具参数达到阈值时熔断。
- DNS、超时、人机验证、权限、限流、积分不足、未知结果和服务异常分类提示。
- 未知结果明确要求先查询原任务状态，避免盲目重试。
- 配置中的付费工具必须携带 `operationId` 或 `idempotencyKey`，同一 Agent 内重复操作被拒绝。
- 用户新消息重置本轮重复和失败计数，已熔断任务不会被普通工具调用绕过。

## 验证

`npm run build` 已通过，产物生成在插件 `lib/`。本次未调用真实模型、图片 provider 或线上部署。工作区已有的无关改动未触碰。

## 未完成事项

服务端积分预算仍需 gateway/spawner 的原子 reserve/settle/release 接口和数据库事务实现，前端积分卡片与费用摘要仍需接入权威桥。故障注入、重启恢复、压缩恢复和真实费用展示需要在该接口完成后补齐。
