# SPIKE-04 LiteLLM 网关兼容性验证

日期：2026-12-03  
范围：只验证配置形态、请求路由和本地 mock。没有调用任何真实付费 API。

## 结论

### 1. MiniMax 文本接口

结论是 **可以代理**。MiniMax 文档给出的 OpenAI SDK 形态是 `base_url=https://api.minimax.chat/v1`，调用 `chat.completions.create`，HTTP 端点为 `/v1/text/chatcompletion_v2`。LiteLLM 的 `minimax/` provider 和 `custom_openai/` provider 都覆盖 OpenAI 兼容入口，因此网关侧可把模型映射为 `openai/MiniMax-Text-01`，将 `api_base` 指向 MiniMax 的 `/v1` 基址。

本地验证准备了几十行 mock OpenAI 上游，监听 `127.0.0.1:8899/v1/chat/completions`，返回标准 `chat.completion` 和 `usage`。直接请求已验证请求体和响应形态正确。LiteLLM Docker 镜像拉取在本机多次因 registry/CloudFront `EOF` 失败，因此本轮没有把 mock 接到真实 LiteLLM 容器，Docker 转发结果属于未完成项，不能把本地直连结果表述成 LiteLLM 实测通过。

证据：

- [MiniMax 对话文档](https://platform.minimaxi.com/document/%E5%AF%B9%E8%AF%9D?key=36954880539f4e2ab8b13067)
- [LiteLLM 支持的 providers](https://docs.litellm.ai/docs/providers/)

### 2. dsh-image-gen 生图和编辑接口

读取本地 `dsh-image-gen@0.12.5/lib/index.js` 与类型声明后的调用形态如下。

| 能力 | 方法和端点 | 请求形态 |
|---|---|---|
| 文生图 | `POST {baseURL}/images/generations` | JSON，含 `model`、`prompt`、`n`、`size`、`response_format`，可附加质量和 provider 字段 |
| 图生图默认 | `POST {baseURL}/images/edits` | `multipart/form-data`，单图字段 `image`，多图字段 `image[]`，另有 `prompt`、`model`、`size`、`quality`、`response_format` |
| 图生图 JSON 变体 | `POST {baseURL}/images/edits` | 可配置 `jsonImageUrlArray`、`formReferenceImages`、`siliconflowJson`、`xaiJson`、`qwenJson`、`modelscopeAsync` |

LiteLLM 文档明确列出 `/v1/images/generations` 作为支持的 proxy endpoint，并支持 image provider。对一个 OpenAI-compatible 上游，文生图可以按同一 `/v1/images/generations` 路由配置验证。编辑接口的 multipart body 需要逐字段透传，LiteLLM 的通用 provider 路由不应假设能把任意上游的 multipart 编辑协议自动翻译。部署时建议先使用 LiteLLM pass-through endpoint 将 `/v1/images/edits` 原样转发到上游，或者为具体生图 provider 写适配器，再做真实调用验收。该结论是配置和源码证据级别，按成本约束没有发真实生图请求。

证据：

- [LiteLLM 支持的 endpoints](https://docs.litellm.ai/docs/supported_endpoints)
- [LiteLLM pass-through endpoints](https://docs.litellm.ai/docs/proxy/pass_through)
- 本地源码：`dsh-home/profiles/study/node_modules/dsh-image-gen/lib/index.js`，编辑请求约在 `10895` 行，生成端点约在 `11450` 行

### 3. 虚拟密钥限额与按张数限额

LiteLLM 虚拟密钥原生提供：

- `max_budget` + `budget_duration`，按货币 spend 做预算窗口
- `rpm_limit`，按请求数限速
- `tpm_limit`，按 token 数限速
- `max_parallel_requests`，并发限制

原生维度没有“成功生成图片张数”这一计量单位。直接把 `rpm_limit` 当张数会把编辑、失败重试、轮询和文本请求混在一起，不能满足按张数配额。

建议在 LiteLLM 前增加一个 quota service，或使用 LiteLLM custom auth/pre-request hook。流程如下。

1. 从虚拟 key 解析租户，并只允许 `minimax-text`、`image-generation`、`image-edit` 三类模型路由。
2. 对 `/v1/images/generations` 读取请求体的 `n`。编辑请求按一次输出计 1 张，除非上游协议明确返回多张。
3. 在 Redis 用 `quota:{key}:{UTC-date}` 做原子预扣，预扣数量为 `n` 或 1，超过日限额返回 429。
4. 请求成功后按响应 `data` 实际数量结算。上游失败则释放预扣，避免失败请求消耗张数。
5. 记录 `request_id`、虚拟 key 哈希、route、reserved、committed、released、model 和 timestamp 到 PostgreSQL/结构化日志。
6. 对并发请求使用 Redis Lua 脚本完成检查和递增，避免两个请求同时穿透日限额。重试必须携带幂等键，避免重复计数。

LiteLLM hook 的返回契约可以采用文档中的 `{decision: true}` 放行和 `{decision: false, message: ...}` 拒绝。若部署版本的 hook 不能可靠读取 multipart 或响应体，则把计数放到 LiteLLM 前置 quota service，并让它只代理图片路由，文本仍走 LiteLLM 原生预算和 RPM/TPM。

证据：[LiteLLM virtual keys](https://docs.litellm.ai/docs/proxy/virtual_keys)、[LiteLLM budgets and rate limits](https://docs.litellm.ai/docs/proxy/users)、[LiteLLM custom auth permissions](https://docs.litellm.ai/docs/proxy/access_management/custom_auth_permissions)

## 最小配置样例

文件为 [`deploy/gateway/litellm-config.example.yaml`](../../deploy/gateway/litellm-config.example.yaml)。它使用环境变量注入真实 MiniMax 凭据，并通过 `/key/generate` 创建每用户虚拟 key。示例预算字段如下。

```json
{"models":["minimax-text"],"max_budget":5,"budget_duration":"24h","rpm_limit":30,"tpm_limit":100000}
```

图片路由应在 M2 根据实际上游确认使用 LiteLLM 原生 image provider，或改成 pass-through。按张数计数 hook 不能由这份静态 YAML 独立实现。

## 验证记录与遗留项

- 已创建并运行本地 mock 上游，`POST /v1/chat/completions` 返回标准 OpenAI completion，未使用外部密钥。
- 已尝试拉取 `ghcr.io/berriai/litellm:main-latest` 和 `docker.io/litellm/litellm:main-latest`，均因远端 blob 下载 `EOF` 未完成。没有残留 LiteLLM 容器需要清理。
- 生图请求只完成源码和官方文档审查，未调用真实图片接口。M2 需要项目方确认后再做真实生图和 multipart 端到端验收。
