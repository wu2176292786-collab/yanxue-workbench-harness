# M2 收尾 B：TASK-2.4 额度与排队状态展示 — 完成报告

- 日期：2026-12-03
- 分支：`task/m2-canvas-ui`（worktree `m2-canvas-ui`）
- 范围：`plugins/study-execution-canvas`（纯前端插件改造）
- 契约：`docs/deploy/contracts/instance-gateway.md` §6 / §7
- 红线遵守：未触发真实生图或付费调用；未改 `upstream/`；未碰 3180 / 8896；未改网关/后端代码。
  验证使用构造的 mock 错误响应，全部前端渲染。

## 1. 结论

画布与对话区都能识别网关错误码并展示真实状态：

| 错误 | 界面文案 | 数据来源 |
|---|---|---|
| `[YX:budget_exhausted]` / 422 | 今日额度已用完 · 次日 00:00（北京时间）恢复 | `error.code` 或 `[YX:]` 前缀；`details.reset_at` |
| `[YX:image_quota_exhausted]` / 402 | 今日生图张数已用完 · 次日 00:00（北京时间）恢复 | 同上 |
| `[YX:rate_limited]` / 429 + 排队 | 排队中 · 第 N 位 | **只读** `details.queue_position`；没有数据时只显示「排队中」 |
| `[YX:rate_limited]` / 429 无排队数据 | 请求太频繁，请稍后再试 | 不使用任何推测位置 |
| `[YX:<未知>]` | 生成服务暂时不可用，请稍后重试 + 「错误代码：YX:…」小字 | 保留原始 code |
| 422 无 code | 不判定为额度类（契约 §6.4：422 可能是内容策略） | 保持通用错误展示 |
| 非网关错误 | 原文展示，行为不变 | — |

**没有假进度**：未知状态一律不画进度条/百分比；排队位置只在响应携带
`queue_position` 时出现；额度恢复只按 Asia/Shanghai 自然日计算。

## 2. 改动

| 文件 | 作用 |
|---|---|
| `src/shared/gateway.ts` | 解析结构化错误、`[YX:code]` 前缀、夹带 JSON、LiteLLM 原生形状；映射 §6.2 枚举；Asia/Shanghai 自然日与恢复时间；过期判定 |
| `src/shared/i18n.ts` | 网关文案词典（`zh` 基线 + `en`），按 `gateway.<code>.*` 组织，缺键回退中文 |
| `src/client/gateway-state.ts` | 从执行投影里取「当前仍未恢复」的网关错误：最后一轮失败 → `run.failed`；否则最后一笔业务调用；后续成功即清除；跨日额度错误自动过期 |
| `src/client/GatewayError.tsx` | 统一的行内/块级错误展示与顶部状态横幅；未知 code 小字 |
| `src/client/conversation.tsx` | 对话区两个入口：`turn-error` 渲染器（文本模型被 422/429 拒绝时给友好文案）；`conversation.composer.dock` 状态条（生图工具失败也覆盖） |
| `src/client/ExecutionWorkspace.tsx` | 工作区顶部新增当前网关状态横幅 |
| `src/client/{panels,inspector,gallery}.tsx` | 时间线、工具详情、设计成果、任务详情统一使用网关文案 |
| `src/client/index.tsx` | 注册词典与对话区入口 |
| `package.json` | client inject 增加 `dsh-client-ui-conversation` / `dsh-client-ui-chat`（对话区插槽所属模块） |
| `tests/gateway.test.ts` | 16 个单测：各错误码、队列、未知 code、422 歧义、自然日边界、过期与清除 |
| `scripts/preview/*` | 可重复的视觉验证页与 Playwright 断言脚本 |
| `docs/deploy/task-2.4-shots/*.png` | 七类场景截图证据 |

### 2.1 对话区的边界

- `turn-error` 为等价替换：非网关错误仍显示原文与原始 code；停止/退出等状态沿用原文案。
- `conversation.composer.dock` 是**新增**状态条，不替换任何现有控件。
- **没有接管** `generate_image` / `generate_images` / `edit_image` 的成果卡片，
  避免丢失图片画廊与下载能力；生图失败通过输入框上方的状态条与画布展示。

## 3. 验证

### 3.1 命令（可重复运行）

```bash
cd plugins/study-execution-canvas
npm install
npm run typecheck              # tsc --noEmit
node --test tests/*.test.ts    # 26/26
npm run build                  # tsdown
node scripts/preview/build.mjs
node scripts/preview/verify.mjs
```

### 3.2 结果

- 单测：**26/26 通过**（原有 10 个 + 新增 16 个，原有用例未改）。
- 类型检查：通过。
- 构建：通过（仅 rolldown 对第三方 `"use client"` 指令的既有告警）。
- Playwright：**7/7 场景通过**，无 console error / pageerror，无百分比。

| 截图 | 场景 | 断言 |
|---|---|---|
| `normal.png` | 正常成功调用 | 无额度/排队横幅，画布原有布局正常 |
| `budget.png` | 422 budget_exhausted | 「今日额度已用完」「次日 00:00（北京时间）恢复」 |
| `image-quota.png` | 402 image_quota_exhausted | 「今日生图张数已用完」 |
| `queue.png` | 429 + `queue_position: 2` | 「排队中」「第 2 位」 |
| `rate-no-queue.png` | 429 无位置 | 「请求太频繁，请稍后再试」，不出现「第 N 位」 |
| `unknown.png` | `[YX:some_new_limit]` | 通用降级文案 + 「错误代码：YX:some_new_limit」 |
| `conversation.png` | 对话区 | 轮次失败文案、文本/生图额度状态条、排队第 2 位、未知 code |

截图目录：`docs/deploy/task-2.4-shots/`（900×1060，2x）。

## 4. 已知限制 / 待办

1. **实时排队位置没有轮询端点**：契约 §7.2 明确当前只在最终响应里给
   `queue_position`（超时/队满错误）与 `x-yanxue-queue-position`。前端不轮询、
   不估算；要做「实时第 N 位」需要网关新增只读状态端点（M2 可选，未实现）。
2. **响应头里的位置到不了前端**：`dsh-image-gen` 只把响应体拼进 `Error.message`，
   丢失 `x-yanxue-queue-position`。目前可展示的是错误体 `details.queue_position`。
   若成功请求的排队位置也要显示，需要 dsh-image-gen 或网关把位置写入错误/结果体。
3. **自然日依赖网关时钟**：前端按 `reset_at` 展示；缺失时按本机 Asia/Shanghai
   计算「次日 00:00」。两者不一致时以前端本地时间为准（契约 §9.15 说明网关时钟为准）。
4. **对话区 `turn-error` 为渲染器替换**：沿用宿主相同的语义与 code 小字，样式用
   inline token 实现；如宿主升级该行结构，需要复查。
5. 未在真实 dsh 宿主中联调（3180 属他人运行环境）；本轮用真实组件 + mock fetch
   验证，注册路径与 `study-manual` 的 `tool.call.toolview` 用法一致。
