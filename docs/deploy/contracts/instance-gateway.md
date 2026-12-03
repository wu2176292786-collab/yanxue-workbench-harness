# 契约 2/3：用户实例 ↔ 模型网关

> 版本：v0.1（M0 草案）｜状态：待评审（TASK-0.2 评审方：Devin）｜日期：2026-12-03
> 契约所有者：TASK-0.2｜实现方：TASK-2.1（LiteLLM 配置）、TASK-2.2（虚拟密钥）、TASK-2.3（并发闸门/公平排队）、TASK-2.5（生图走网关）、TASK-2.4（额度提示 UI 的消费方）
> 消费方：M1（study-lite 配置）、M2、M5（生图队列）、M6（压测）
> 依据：`DEPLOY-PLAN.md` §2.4/§2.5；`docs/deploy/spike-04-report.md`；`dsh-image-gen@0.12.5` 源码；`@deepseek-ai/dsh-llm-pi-ai` / `@earendil-works/pi-ai` 源码；TBD-1（¥5/天 + 10 张图/天，已确认）
> 规范用语：**必须**（MUST）、**应当**（SHOULD）、**可以**（MAY）。标注 **[待验证]** 的条目以 SPIKE-04 的后续实测或 M2 联调为准。

---

## 1. 范围与信任边界

本契约规定实例内的 Harness 与 `dsh-image-gen` 如何调用模型网关（L4），以及网关返回什么。网关是**唯一**持有真实上游密钥的组件；实例只持有按租户限额的虚拟密钥。

```
实例容器 ──(虚拟密钥 + OpenAI/Anthropic 兼容协议)──▶ gateway:4000 ──(真实密钥)──▶ 上游模型/生图
```

| 角色 | 持有 | 不得持有 |
|---|---|---|
| 实例 | 虚拟密钥、租户凭据 | 真实上游密钥、网关管理密钥 |
| 网关 | 真实上游密钥、虚拟密钥→租户映射、预算账本 | 租户业务数据、用户密码 |
| 上游 | 真实密钥对应的账户 | 租户身份（网关可做二次脱敏） |

**硬性要求**

1. 实例出站只允许到 `gateway:4000` 与 `study-backend:8896`（契约 1 §6）。
2. 虚拟密钥被盗用时的最大损失 = 该租户当日预算 + 生图张数；网关必须按 key 而不是按 IP 限额。
3. 网关不得把真实上游密钥、其他租户信息写入响应或日志。
4. 超限状态必须如实返回，不得伪造排队位置或进度（`DEPLOY-PLAN.md` §1.3 第 4 条）。

---

## 2. 虚拟密钥

| 项目 | 约定 |
|---|---|
| 签发者 | Spawner（TASK-2.2）调用网关管理 API（如 LiteLLM `POST /key/generate`） |
| 形态 | 不透明字符串，例如 `sk-yx-<随机>`；**任何客户端都不得解析其内容** |
| 作用域 | 一个租户一个 key；绑定模型白名单、日预算、RPM/TPM、最大并发 |
| 生命周期 | 创建用户时签发；删除用户/销毁实例时吊销；轮换时旧 key 立即失效 |
| 存储 | Spawner 数据库保存 key 的**哈希或 ID**；明文只在创建时返回一次并注入实例环境变量 |
| 携带 | OpenAI 风格端点用 `Authorization: Bearer <key>`；Anthropic 风格端点用 `x-api-key: <key>`；**禁止**放在 URL query、Cookie、日志 |
| 错误 | 未知/吊销/格式错误统一 `401 invalid_api_key`，不区分原因（避免枚举） |

**默认限额（TBD-1 已确认；TBD-2 待定）**

| 维度 | 默认值 | 说明 |
|---|---|---|
| 日预算 | ¥5 / 自然日（Asia/Shanghai 00:00 重置） | 文本 + 生图合计，按网关成本价计 |
| 日生图张数 | 10 张 / 自然日 | 成功出图计数；失败不扣（见 §7.3） |
| RPM | 20 请求/分钟 | 文本与生图合计或分别，M2 定；本契约要求**至少**文本 20 RPM |
| TPM | 100,000（示例） | 按实际模型调整 |
| 最大并发 | 1 个进行中的 Agent 请求 | 超出的请求排队或 `concurrency_limited` |
| 可用模型 | 见 §5 白名单 | 非白名单一律拒绝 |
| 全局月预算 | TBD-2 | 80% 告警；100% 全站只读（`global_budget_exhausted`） |

> LiteLLM 的 `budget_duration` 是滚动窗口，而 TBD-1 要求自然日。**M2 必须**用前置配额服务或 hook 把窗口对齐到 Asia/Shanghai 自然日；无法对齐时必须在报告中说明，并取得项目方确认。**[待验证]**

---

## 3. 端点形态

网关必须同时满足两类客户端：文本模型（Harness）与生图插件（dsh-image-gen）。**推荐同时暴露 Anthropic Messages 与 OpenAI Chat Completions 两种文本形态**，因为当前 study profile 使用 `minimax-cn` provider，其底层是 Anthropic Messages（`@earendil-works/pi-ai/dist/providers/minimax-cn.js`：`baseUrl: https://api.minimaxi.com/anthropic`、`api: anthropicMessagesApi()`）。

### 3.1 文本：Anthropic Messages 形态（当前 profile 使用）

| 项目 | 值 |
|---|---|
| 方法/路径 | `POST /v1/messages` |
| 基址（实例侧） | `YX_GATEWAY_BASE_URL=http://gateway:4000`（**不带 `/v1`**；Anthropic SDK 自动追加 `/v1/messages`） |
| 认证 | `x-api-key: <虚拟密钥>`；同时 **必须**接受 `Authorization: Bearer <虚拟密钥>` 作为兼容 |
| 必备头 | `content-type: application/json`、`anthropic-version: 2023-06-01` |
| 请求体 | Anthropic Messages 规范：`model`、`max_tokens`、`messages`、`system`、`tools`、`tool_choice`、`stream`、`temperature`、`thinking` 等 |
| 响应 | 非流式：`message` 对象；流式：`text/event-stream`，事件 `message_start` / `content_block_start` / `content_block_delta` / `content_block_stop` / `message_delta` / `message_stop` |
| 工具调用 | **必须**完整保留 `tool_use` / `tool_result` 内容块语义；不得吞掉或改写工具名/参数 |
| 思考 | `thinking` 块按上游能力透传或安全降级；不得破坏后续轮次的前缀缓存语义 |

### 3.2 文本：OpenAI Chat Completions 形态（备选/推荐同时支持）

| 项目 | 值 |
|---|---|
| 方法/路径 | `POST /v1/chat/completions` |
| 基址（实例侧） | `YX_GATEWAY_BASE_URL=http://gateway:4000/v1`（**带 `/v1`**） |
| 认证 | `Authorization: Bearer <虚拟密钥>` |
| 请求体 | `model`、`messages`、`stream`、`tools`、`tool_choice`、`max_tokens`、`temperature` 等 |
| 响应 | `chat.completion`；流式为 `data: {...}` 分块，以 `data: [DONE]` 结束 |
| 工具调用 | 保留 `tool_calls` / `tool` 角色语义 |

> **M1 必须二选一并写入 study-lite**：继续用 `minimax-cn`（Anthropic `/v1/messages`），或改成 OpenAI 兼容 provider（`/v1/chat/completions`）。网关两种都支持最稳；若只支持一种，必须在 TASK-1.1 的 PR 中注明并同步 M2。
>
> `GET /v1/models` **可以**提供，仅供排障；Harness 的模型列表来自 profile，不依赖它。

### 3.3 生图：文生图

| 项目 | 值 |
|---|---|
| 方法/路径 | `POST /v1/images/generations` |
| 基址（实例侧） | `YX_IMAGE_GATEWAY_BASE_URL=http://gateway:4000/v1` |
| 认证 | `Authorization: Bearer <虚拟密钥>` |
| 请求体（dsh-image-gen 0.12.5 实际发送） | `{ model, prompt, size?, quality?, response_format?, ...extraBody }`；当前插件**不发送 `n`**，每次调用默认 1 张 |
| 响应 | OpenAI Images：`{ created, data: [{ b64_json \| url }] }` |
| 内容类型 | 请求 `application/json`；响应 `application/json` |

源码：`dsh-image-gen/lib/index.js` 的 `generateOpenAICompatibleImage`（约 10745 行）与 `imageEndpoint`（约 11450 行）。

### 3.4 生图：图生图/编辑

当前 study profile 配置 `openaiCompatEditFormat: multipart`，因此实际请求为：

| 项目 | 值 |
|---|---|
| 方法/路径 | `POST /v1/images/edits` |
| 认证 | `Authorization: Bearer <虚拟密钥>` |
| Content-Type | `multipart/form-data` |
| 字段 | `image`（单图）或 `image[]`（多图）；`prompt`；`model`；`size`（可选）；`quality`（可选）；`response_format=b64_json` |
| 响应 | 同 §3.3 |

源码：`editOpenAICompatibleImage` 的默认分支（约 10915–10975 行）。

**网关要求**

1. 必须原样接受 `image` 与 `image[]` 两种字段名，不得只支持一种。
2. 必须支持 multipart 透传；若 LiteLLM 原生 image provider 不能翻译该协议，按 SPIKE-04 建议使用 **pass-through endpoint** 或独立适配器，不得假设自动转换。
3. 单请求体上限 ≥ 32MB（与研学后端上传限制一致）；超限 `413 image_too_large`。
4. 只接受 PNG/JPEG/WebP 等上游支持的位图；SVG 返回 `415 unsupported_media`（dsh-image-gen 仅在对话工具中支持 SVG，工作台要求位图）。
5. 上游返回 `url` 时，网关可以透传 URL；但 URL 必须可被实例访问（出站白名单只允许网关，因此**推荐**让网关下载并转成 `b64_json`，或提供网关内的下载代理）。**[待验证]**

> SPIKE-04 结论：LiteLLM 明确支持 `/v1/images/generations`；`/v1/images/edits` 的 multipart 需要 pass-through 或适配器，M2 需真实端到端验收（需项目方确认费用）。

---

## 4. 请求头与关联

| 头 | 方向 | 约定 |
|---|---|---|
| `Authorization` / `x-api-key` | 实例→网关 | 虚拟密钥；二选一，Anthropic 端点优先 `x-api-key` |
| `content-type` | 实例→网关 | 文本 `application/json`；编辑 `multipart/form-data` |
| `x-request-id` | 双向 | 网关生成并回传；格式 `req_<26位>`；日志与前端排障使用 |
| `x-yanxue-error-code` | 网关→实例 | 结构化错误码（§6），与 JSON `error.code` 一致 |
| `x-yanxue-queue-position` | 网关→实例 | 排队位置（1 起）；未排队不返回 |
| `x-yanxue-queue-wait-ms` | 网关→实例 | 实际排队时长；未排队为 0 |
| `x-yanxue-budget-remaining-cny` | 网关→实例 | 当日剩余预算（两位小数）；每次成功响应返回 |
| `x-yanxue-image-remaining` | 网关→实例 | 当日剩余生图张数；每次生图响应返回 |
| `retry-after` | 网关→实例 | 429/503 时的建议重试秒数 |

> 这些头是**附加信息**，前端不得依赖其存在；识别错误必须以 `error.code` 或消息前缀为准。

---

## 5. 模型白名单

网关必须只放行以下模型（ID 以 study-lite profile 为准）；其他一律 `403 model_not_allowed`，且**不得**透传到上游。

### 5.1 文本

| 对外模型 ID | 用途 | 上游映射（示例） |
|---|---|---|
| `MiniMax-M3.1-Flash` | 默认模型 | MiniMax 对应模型 |
| `MiniMax-M3` | 支持图片输入 | MiniMax 对应模型 |
| `MiniMax-M2.7` | 备选 | MiniMax 对应模型 |
| `MiniMax-M2.7-highspeed` | 备选 | MiniMax 对应模型 |

> profile 当前默认 `MiniMax-M3.1-Flash`（`dsh-home/profiles/study/cordis.patch.yml`）。SPIKE-04 示例中的 `MiniMax-Text-01` 只是网关配置样例，**不是**本部署的对外模型名；M2 必须按本表配置别名。

### 5.2 生图

| 对外模型 ID | 用途 |
|---|---|
| `gpt-image-2.6-flare` | 默认文生图 |
| `gpt-image-2.6-sunburst` | 编辑/图生图默认模型 |

### 5.3 禁止

- 任何未列出的模型（含用户自带的 `gpt-4o`、`claude-*`、`dall-e-*`）→ `403 model_not_allowed`。
- 文本模型调用生图端点、或生图模型调用文本端点 → `400 invalid_request`（端点与模型类别不匹配）。

---

## 6. 错误码（结构化，前端可识别）

### 6.1 统一错误体

所有非 2xx 响应**必须**返回以下 JSON（OpenAI 兼容外壳 + 研学扩展）：

```json
{
  "error": {
    "message": "[YX:budget_exhausted] 今日额度已用完，明日 00:00 重置",
    "type": "yanxue_gateway_error",
    "code": "budget_exhausted",
    "param": null,
    "request_id": "req_01JABCDEFGHJKMNPQRSTVWXYZ0",
    "details": {
      "scope": "user_daily_budget",
      "limit": 5.0,
      "used": 5.02,
      "remaining": 0.0,
      "reset_at": "2026-12-04T00:00:00+08:00",
      "retry_after_seconds": 3600
    }
  }
}
```

**三条强制规则**

1. `error.code` 必须是 §6.2 的枚举值之一。
2. `error.message` **必须**以 `[YX:<code>] ` 开头。原因：`dsh-image-gen` 只把上游错误体拼进 `Error.message`（`parseImageResponse`：`${provider} image request failed (${status}): ${text}`），前端最终只能看到字符串；前缀保证代码在字符串传播中不丢失。
3. 同时设置响应头 `x-yanxue-error-code: <code>`，供 Spawner/直连客户端使用。

`details` 字段按错误类型可选，但 `scope`、`limit`、`used`、`remaining`、`reset_at`、`retry_after_seconds`、`queue_position` 中适用的字段**应当**提供，供 TASK-2.4 展示真实额度。

### 6.2 枚举表

| `code` | HTTP | 含义 | 可重试 | `Retry-After` | 前端文案 key（建议） |
|---|---|---|---|---|---|
| `invalid_request` | 400 | 请求体/参数/端点与模型类别不匹配 | 否 | — | `gateway.invalid_request` |
| `invalid_api_key` | 401 | 虚拟密钥未知、吊销或格式错误 | 否 | — | `gateway.auth_failed` |
| `model_not_allowed` | 403 | 模型不在白名单 | 否 | — | `gateway.model_not_allowed` |
| `budget_exhausted` | 402 | 用户当日预算耗尽 | 否 | 到次日 00:00 的秒数 | `gateway.budget_exhausted` |
| `global_budget_exhausted` | 402 | 全站月预算耗尽，进入只读 | 否 | 到月初的秒数 | `gateway.global_budget_exhausted` |
| `image_quota_exhausted` | 402 | 用户当日生图张数耗尽 | 否 | 到次日 00:00 的秒数 | `gateway.image_quota_exhausted` |
| `rate_limited` | 429 | 超过 RPM/TPM | 是 | ≥1 | `gateway.rate_limited` |
| `concurrency_limited` | 429 | 超过每用户并发（1） | 是 | 1–5 | `gateway.concurrency_limited` |
| `queue_full` | 429 | 全局排队已满，无法接纳 | 是 | 5–30 | `gateway.queue_full` |
| `queue_timeout` | 503 | 排队超过最大等待（默认 30s） | 是 | 5 | `gateway.queue_timeout` |
| `upstream_rate_limited` | 429 | 上游限流（网关已尝试其他渠道） | 是 | 上游值或 5 | `gateway.upstream_busy` |
| `upstream_error` | 502 | 上游 5xx/异常响应 | 是 | 5 | `gateway.upstream_error` |
| `upstream_timeout` | 504 | 上游超时；结果可能已产生 | 文本：是；生图：**否** | 5 | `gateway.upstream_timeout` |
| `image_too_large` | 413 | 上传/编辑请求体过大 | 否 | — | `gateway.image_too_large` |
| `unsupported_media` | 415 | 不支持的图片格式 | 否 | — | `gateway.unsupported_media` |
| `content_policy` | 422 | 上游内容策略拒绝 | 否 | — | `gateway.content_policy` |
| `internal_error` | 500 | 网关内部错误 | 是 | 5 | `gateway.internal_error` |

**前端识别规则（TASK-2.4）**

1. 优先读结构化 `error.code`（若响应可解析）。
2. 否则从 `Error.message` 中用正则 `/\[YX:([a-z_]+)\]/` 提取。
3. 若都取不到，按 HTTP 状态归类：401/402/403/429/5xx。
4. 不得把网关错误显示成「生成中」或任何假进度；排队必须显示真实位置或「正在排队」。

### 6.3 流式响应中途出错

若 HTTP 200 与 SSE 头已经发出，之后才发生限流/上游错误：

- **必须**发送一个 `event: error`（Anthropic）或 `data: {"error":{...}}`（OpenAI）事件，随后关闭流；
- 不得静默截断；
- `error.code` 与 `[YX:<code>]` 规则同样适用；
- 已经计费的 token 按上游用量结算，不因中途报错而伪装成 0。

---

## 7. 额度、限流与排队语义

### 7.1 检查顺序（必须固定）

1. 认证：虚拟密钥有效 → 否则 `401 invalid_api_key`。
2. 模型白名单 → 否则 `403 model_not_allowed`。
3. 全局预算 → `402 global_budget_exhausted`。
4. 用户日预算 → `402 budget_exhausted`。
5. 生图张数（仅图片路由）→ `402 image_quota_exhausted`。
6. 并发闸门 → 排队或 `429 concurrency_limited`。
7. RPM/TPM → `429 rate_limited`。
8. 转发上游 → 上游错误映射（§6.2）。

> 顺序影响用户体验与成本：先做便宜的本地检查，再排队，最后才消耗上游。

### 7.2 排队

| 场景 | 行为 |
|---|---|
| 同租户第 2 个并发请求 | 进入该租户的队列，最多等待 30s；获准时返回正常响应 |
| 全局上游接近限流 | 按租户轮转公平放行（TASK-2.3）；不得让某个租户饿死 |
| 排队期间客户端断开 | 立即移除队列项；不扣预算 |
| 排队超时 | `503 queue_timeout`，`details.queue_position` 给出最后位置 |
| 队列满 | `429 queue_full` |
| 排队后成功 | 响应头 `x-yanxue-queue-wait-ms`；正文不伪造进度 |

**注意**：流式响应一旦开始发送 header，就无法再改状态码。因此排队必须发生在写响应头之前；排队位置只在最终响应头中体现，不能在流中途刷新。若产品需要「实时第 N 位」，由 Spawner 或前端轮询网关的只读状态端点（本契约不定义，M2 可选）。

### 7.3 生图张数计量（依 SPIKE-04）

1. 文本请求不计入张数。
2. `/v1/images/generations` 按请求体 `n` 预扣（缺省 1）。
3. `/v1/images/edits` 每次成功输出按 1 张计，除非上游明确返回多张。
4. 预扣必须用 Redis 原子操作（Lua），避免并发穿透日限额。
5. 成功：按响应 `data.length` 结算；失败（明确的 4xx/5xx）：释放预扣。
6. **结果未知**（超时/连接中断）：保守保留预扣，记录 `outcome: "unknown"`，由对账任务处理；不得自动重试生图，避免重复计费。
7. 重试必须携带幂等键（`x-request-id` 或上游 `idempotency-key`），避免重复计数。

### 7.4 重试策略

| 类型 | 网关自身 | 客户端（Harness guard ≤3 次） |
|---|---|---|
| 文本 429/5xx | 可在多渠道间降级一次 | 尊重 `Retry-After`，指数退避 + 抖动 |
| 生图 429/503 | **不自动重试**（可能已计费） | 可重试，但必须先确认预扣已释放；否则会重复扣张数 |
| 生图超时 | 不重试 | 不自动重试；提示用户「结果未知，请检查后再试」 |
| 4xx 预算/白名单 | 不重试 | 不重试 |

---

## 8. 与实例内客户端的兼容性

### 8.1 Harness 文本客户端（`dsh-llm-pi-ai`）

| 配置 | 值 | 说明 |
|---|---|---|
| `providers.minimax-cn.baseURL` | `http://gateway:4000`（Anthropic）或 `http://gateway:4000/v1`（OpenAI 路由） | 见 §3.1/§3.2；**不要**重复 `/v1` |
| `providers.minimax-cn.apiKeyEnv` | `MINIMAX_CN_API_KEY` | 环境变量值 = 虚拟密钥 |
| 模型列表 | 见 §5.1 | 与网关白名单一致 |
| `headers` | 可选 | 若网关需要额外租户头，用 profile 的 `headers` 配置；不要把密钥写进 headers |

### 8.2 生图客户端（`dsh-image-gen@0.12.5`）

| 配置 | 值 | 说明 |
|---|---|---|
| `provider` | `openai-compat` | 当前 profile |
| `openaiCompatBaseURL` | `http://gateway:4000/v1` | 插件追加 `images/generations` / `images/edits` |
| `openaiCompatModel` | `gpt-image-2.6-flare` | 与白名单一致 |
| `openaiCompatEditModel` | `gpt-image-2.6-sunburst` | |
| `openaiCompatEditFormat` | `multipart` | 决定 `image`/`image[]` 字段 |
| `openaiCompatActiveChannel` | `default` | 决定 key 环境变量名 |
| API key 环境变量 | `DSH_IMAGE_GEN_OPENAI_COMPAT_KEY` | **硬编码**，不可改名 |
| `openaiCompatSupportsGif` | `false` | 工作台只要位图 |
| `showProviderPill` | `false`（建议） | 不向用户暴露技术 provider 名 |

### 8.3 错误传播链（重要）

```
上游错误 → 网关 JSON + x-yanxue-error-code
        → dsh-image-gen: throw new Error("<provider> image request failed (<status>): <body>")
        → Harness 工具结果字符串
        → 对话区/画布
```

因此：**消息前缀 `[YX:<code>]` 是唯一能保证跨插件传播的机器可读信号**。网关与 dsh-image-gen 的适配层（若需要）都必须保留它。

---

## 9. 边界情况

1. **预算刚好耗尽**：已授权的流式请求允许完成；下一个请求返回 402。
2. **并发抢最后一张图**：Redis 原子预扣，只有一个成功，另一个 402。
3. **密钥在流式过程中被吊销**：当前流允许完成；后续请求 401。
4. **非白名单模型但上游认识**：必须本地拒绝，不能透传。
5. **`n` > 剩余张数**：整单拒绝（不做部分生成），`details.remaining` 说明余量。
6. **编辑请求同时出现 `image` 与 `image[]`**：按多图处理或 400；不得静默丢弃。
7. **multipart 字段顺序/额外字段**：透传，不因未知字段报错（除非超过大小限制）。
8. **上游 200 但 body 是错误对象**：映射为 `502 upstream_error`，不得返回空图。
9. **上游返回 URL 且实例无法出站下载**：网关必须代下载或提供网关内代理；否则 `502`。**[待验证]**
10. **b64_json 超大**：设置响应上限（建议 32MB），超限 `502` 并记录。
11. **Anthropic 工具调用参数是流式 JSON 片段**：必须完整拼接，不得截断。
12. **模型返回 `thinking` 块**：透传或安全降级；不得让后续轮次因签名缺失而失败。
13. **客户端断开**：取消上游请求（若可行），释放并发槽；已产生的上游费用照实记账。
14. **网关重启**：虚拟密钥与预算账本必须持久化（PostgreSQL/Redis），重启后限额不重置。
15. **时钟漂移**：自然日边界以网关时钟为准；实例时钟不可信。

---

## 10. 验收要点（M2 联调）

| 编号 | 场景 | 期望 |
|---|---|---|
| G-1 | 用虚拟密钥调用文本 | 成功；响应头带剩余预算 |
| G-2 | 用非白名单模型 | `403 model_not_allowed`；消息含 `[YX:model_not_allowed]` |
| G-3 | 当日预算耗尽 | `402 budget_exhausted`；`details.reset_at` 正确 |
| G-4 | 第 11 张图 | `402 image_quota_exhausted` |
| G-5 | 并发 2 个请求 | 一个执行、一个排队或 `concurrency_limited`；无假进度 |
| G-6 | RPM 超限 | `429 rate_limited` + `Retry-After` |
| G-7 | 生图编辑 multipart 端到端 | 成功出图（需项目方确认费用） |
| G-8 | WebSocket 与 SSE 经代理 | 不缓冲、不截断 |
| G-9 | 网关重启后额度 | 不重置、密钥仍有效 |
| G-10 | 日志 | 不含虚拟密钥、真实密钥、租户 JWT |

---

## 11. 待验证 / 待定

| 编号 | 事项 | 依赖 | 负责人 |
|---|---|---|---|
| GW-1 | LiteLLM 是否原生支持 `/v1/messages`（Anthropic 形态）及工具调用透传 | M2 联调 | Codex |
| GW-2 | `/v1/images/edits` multipart 用 pass-through 还是适配器 | SPIKE-04 后续 + M2 | Codex |
| GW-3 | 自然日预算对齐（LiteLLM 滚动窗口 vs 00:00 重置） | TASK-2.2 | Codex |
| GW-4 | 公平排队实现位置（LiteLLM hook vs 前置服务）与位置语义 | TASK-2.3 | Codex |
| GW-5 | 全局月预算与只读阈值 | TBD-2 | 项目方 |
| GW-6 | 上游返回 URL 时实例的可达性 | M2 | Codex |
| GW-7 | 生图「结果未知」的对账策略 | TASK-2.5 / TASK-5.3 | Codex |

---

## 12. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0.1 | 2026-12-03 | 初稿：虚拟密钥、双文本形态、生图/编辑端点、错误码枚举、排队与计量、边界情况 |
