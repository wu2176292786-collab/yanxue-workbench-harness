# SPIKE-04 LiteLLM 网关兼容性验证

日期：2026-12-03（配置/源码级结论）｜2026-12-03 补完容器端到端实测
范围：只验证配置形态、请求路由和本地 mock。**没有调用任何真实付费 API**。

## 结论速览

| # | 验证项 | 配置/源码级（原结论） | 容器实测（新） | 关系 |
|---|---|---|---|---|
| 1 | MiniMax 文本 openai 兼容映射 | 可代理，未过容器 | **通过**：转发到 mock，返回标准 completion | 维持并升级为实测 |
| 2 | `/v1/images/generations` 原生路由 | 可走原生路由 | **通过**：`n=2` 两张图，上游收到 model/n/size | 维持并升级为实测 |
| 3 | `/v1/images/edits` multipart | 建议 pass-through | **修正**：pass-through 在该路径不可用（被原生路由占用）；原生 image-edit 路由可透传 multipart | **结论修正** |
| 4 | 虚拟密钥 max_budget / RPM | 原生支持 | **通过**：RPM 第 3 次请求 429；预算超限返回 **422** `budget_exceeded` | 维持，错误码修正 |
| 5 | 按“生图张数”限额 | 不原生支持，需 hook | 容器实测未覆盖（仍不原生支持） | 维持 |

端到端脚本 **7 项断言全部通过，连续两次运行结果一致**。

---

## 容器实测（补完）

### 实测环境

- LiteLLM **1.112.1**（PyPI 最新版，`litellm[proxy,extra_proxy]`）
- 容器：本地构建镜像 `litellm-spike:local`（Debian bookworm / Python 3.12）
- Postgres 17（`postgres:17-bookworm`），首次启动自动执行 265 条迁移
- 上游：`docs/deploy/mock-openai-upstream.py`，监听宿主机 `127.0.0.1:18899`
- 端口：网关 `127.0.0.1:4001`，Postgres `127.0.0.1:54329`
- 全程无真实 provider 密钥，`MINIMAX_API_KEY` / `IMAGE_API_KEY` 都是本地占位值

### 镜像获取：官方镜像未能拉到，改用 PyPI 同版本构建

按任务要求逐条尝试并如实记录：

| 路径 | 命令 / 方式 | 结果 |
|---|---|---|
| ghcr.io 官方镜像（第一次） | `docker pull ghcr.io/berriai/litellm:main-stable` | 下载 12/29 层后被后台时限终止；解压阶段未完成 |
| ghcr.io 官方镜像（第二次） | 同上，续拉 | `short read: expected 80863705 bytes but got 25411520: unexpected EOF` |
| 国内 ghcr 镜像站（NJU，本机已有使用记录） | `docker pull ghcr.nju.edu.cn/berriai/litellm:main-stable` | `failed to copy: httpReadSeeker: failed open: failed to discard to offset: unexpected EOF` |
| 直连 blob 测速（对比代理） | 对 262 MB 最大层 `curl -L` | 走本机代理与不走代理均为 60 秒约 32 MB（≈540 KB/s），大层无法稳定完成 |
| Docker Hub 基础镜像 | `docker pull python:3.12-slim` | 连 manifest HEAD 都 `EOF` |
| 其他 registry 镜像（dockerproxy / 1ms 等） | `curl` manifest | 401 需鉴权或 TLS 连接失败，不可用 |

结论：不是单个 registry 的问题，而是本机到镜像仓库的大文件链路在当前网络下不稳定（约 540 KB/s 且中途 EOF），官方镜像（约 695 MB 压缩、含 262 MB 单层）无法可靠拉取。

**替代方案**：用本机已有的 `narratoai:latest`（Debian bookworm + Python 3.12）作基础镜像，从阿里云 PyPI 镜像安装与官方镜像同版本的 LiteLLM 1.112.1。过程中补齐了三处官方镜像自带、PyPI 安装缺失的东西：

1. `extra_proxy` extra（Prisma CLI 与迁移工具链）
2. `prisma generate`（LiteLLM 启动时导入生成的 Python client）
3. `prisma.builder` 别名（LiteLLM 代码导入公开名，PyPI 包只提供 `prisma._builder`）
4. 运行时依赖 `libatomic1`（Prisma 下载的 Node 需要）

这不是官方镜像，但跑的是同一个 LiteLLM release 本体。**M2 在能拉官方镜像的环境应优先用官方镜像复核一次。**

### 逐项证据

#### 1. 文本转发（MiniMax 兼容映射）— 通过

请求 `POST /v1/chat/completions`，`model=minimax-text`，用主密钥：

```json
{"model":"minimax-text","content":"mock-ok","usage":{"completion_tokens":1,"prompt_tokens":3,"total_tokens":4}}
```

mock 上游日志确认收到请求，且模型名被映射为 `MiniMax-Text-01`：

```text
/v1/chat/completions | application/json | {"model": "MiniMax-Text-01", "stream": false}
```

#### 2. `/v1/images/generations` — 通过

请求 `n=2`，返回 2 条 `data`，mock 上游收到：

```text
/v1/images/generations | application/json | {"model": "mock-image-1", "n": 2, "size": "1024x1024", ...}
```

#### 3. `/v1/images/edits` — 结论修正

**pass-through 方案在该路径不可用。** 配置里声明了：

```yaml
general_settings:
  pass_through_endpoints:
    - path: "/v1/images/edits"
      target: "http://host.docker.internal:18899/v1/images/edits"
```

但请求仍被 LiteLLM 原生 `/v1/images/edits` 路由接管，返回：

```json
{"error":{"message":"/images/edits: Invalid model name passed in model=image-edit. Call `/v1/models` to view available models for your key.","type":"invalid_request_error","code":"400"}}
```

原因与源码一致：`SafeRouteAdder.add_api_route_if_not_exists` 只在路径空闲时注册 pass-through 路由，原生 image-edit 路由已占用 `/v1/images/edits`。

**替代方案已验证可行**：在 `model_list` 声明一个 `mode: image_edit` 的模型后，原生路由会把 multipart 转发到 OpenAI 兼容上游：

```yaml
  - model_name: image-edit
    litellm_params:
      model: openai/mock-image-1
      api_base: os.environ/IMAGE_API_BASE
      api_key: os.environ/IMAGE_API_KEY
    model_info:
      mode: image_edit
```

客户端发 `image` 单图，mock 上游实际收到（HTTP 200）：

```text
/v1/images/edits | multipart/form-data | {"multipart_fields": {
  "model": {"size": 12}, "size": {"size": 9}, "prompt": {"size": 12},
  "image[]": {"filename": "image.png", "size": 69}}, "image_part_count": 1}
```

需要写进 M2 注意项的细节：

- LiteLLM 把单图字段 `image` 改写为 `image[]`，并把文件名改成 `image.png`；prompt / model / size 保留。
- 因此真实生图 provider 必须接受 `image[]` 这个字段名。若 provider 只认 `image`，需要适配层或换 provider。
- LiteLLM 会规范化上游响应，mock 的自定义回显字段被剥离；只能从上游请求日志确认透传。

#### 4. 虚拟密钥限额 — 通过（错误码修正）

用 `/key/generate` 创建虚拟密钥后：

| 限制 | 配置 | 实测 | 错误结构 |
|---|---|---|---|
| RPM | `rpm_limit: 2` | 第 3 次请求 `429` | `type: throttling_error`，message 含 `Limit type: requests. Current limit: 2, Remaining: 0` |
| 预算 | `max_budget: 0.000001` | 第 2 次请求 `422` | `type: budget_exceeded`，message 含 `Current cost` / `Max budget` |

预算超限是 **HTTP 422**，不是此前假设的 429。`rpm_limit` 的 429 是原生结构化错误。

模型计价必须显式提供（`input_cost_per_token` / `output_cost_per_token`），否则未知模型按 0 计费，`max_budget` 永远不会触发。

#### 5. 按“生图张数”限额 — 未变

容器实测只覆盖了货币预算、RPM。按张数仍不原生支持，原方案（前置 quota service 或 custom hook）继续有效。

### 与配置/源码级结论的差异

- **维持**：文本可代理；`/v1/images/generations` 可走原生路由；按张数不原生支持。
- **修正 1**：`/v1/images/edits` 不要配 pass-through（路径被原生路由占用，不会生效）。用 `mode: image_edit` 的模型条目走原生路由，multipart 会原样（`image` → `image[]`）转发。
- **修正 2**：预算超限返回 422 + `budget_exceeded`；RPM 超限返回 429 + `throttling_error`。
- **新增注意项**：LiteLLM 改写 multipart 字段名/文件名，真实 provider 兼容性留到 M2 验证。

### 可重复验证

```bash
cd /Users/wuliang/orca/workspaces/yanxue-workbench/spike04-litellm/deploy/gateway

# 1. 构建本地镜像（官方镜像拉不动时的替代；能拉官方镜像可跳过）
docker build -f Dockerfile.spike -t litellm-spike:local .

# 2. 一键端到端验证（自动起 mock 上游 + LiteLLM + Postgres，结束清理）
./verify-spike04.sh

# 期望输出：
# ================ SPIKE-04 RESULT: 7 passed, 0 failed ================

# 3. 如需排查，保留容器
KEEP_UP=1 ./verify-spike04.sh
docker compose -f docker-compose.spike.yml logs -f litellm
docker compose -f docker-compose.spike.yml down -v
```

脚本断言：网关启动、文本转发、原生生图、原生编辑 multipart、RPM 429、预算 422、上游日志双路由。原始响应在 `/tmp/spike04/results/`，上游请求记录在 `/tmp/spike04/mock-upstream.jsonl`。

### 遗留项

1. **真实 provider 未验证**：全部走 mock，符合零付费约束。M2 需在项目方确认后跑一次真实 MiniMax 文本 + 真实生图/编辑。
2. **官方镜像未实测**：本机网络拉不动，用同版本 PyPI 构建替代；有海外/云环境时用 `ghcr.io/berriai/litellm:main-stable` 复核。
3. **上游字段兼容性**：真实生图 provider 是否接受 `image[]` 需在 M2 首联时确认。
4. **按张数配额**：仍需前置 quota service 或 custom hook，未在容器内实现。
5. 测试镜像基于本机 `narratoai:latest`，仅用于验证，不应进生产。

---

## 原结论（配置/源码级，保留）

### 1. MiniMax 文本接口

结论是 **可以代理**。MiniMax 文档给出的 OpenAI SDK 形态是 `base_url=https://api.minimax.chat/v1`，调用 `chat.completions.create`，HTTP 端点为 `/v1/text/chatcompletion_v2`。LiteLLM 的 `minimax/` provider 和 `custom_openai/` provider 都覆盖 OpenAI 兼容入口，因此网关侧可把模型映射为 `openai/MiniMax-Text-01`，将 `api_base` 指向 MiniMax 的 `/v1` 基址。

本地 mock 上游返回标准 `chat.completion` 和 `usage`；容器实测已确认该映射经 LiteLLM 转发成功（见上）。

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

LiteLLM 文档列出 `/v1/images/generations` 作为支持的 proxy endpoint，并支持 image provider。容器实测确认生图路由可用；编辑接口经原生 image-edit 路由透传 multipart（见上，pass-through 结论已修正）。

证据：

- [LiteLLM 支持的 endpoints](https://docs.litellm.ai/docs/supported_endpoints)
- [LiteLLM pass-through endpoints](https://docs.litellm.ai/docs/proxy/pass_through)
- 本地源码：`dsh-home/profiles/study/node_modules/dsh-image-gen/lib/index.js`（生成端点约 11450 行，编辑约 10895 行）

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

文件为 [`deploy/gateway/litellm-config.example.yaml`](../../deploy/gateway/litellm-config.example.yaml)；配套 [`docker-compose.yml`](../../deploy/gateway/docker-compose.yml) 与 [`.env.example`](../../deploy/gateway/.env.example)。密钥全部通过环境变量注入。

文本、生图、编辑三条路由的关键配置：

```yaml
model_list:
  - model_name: minimax-text
    litellm_params:
      model: openai/MiniMax-Text-01
      api_base: os.environ/MINIMAX_API_BASE
      api_key: os.environ/MINIMAX_API_KEY
  - model_name: image-generation
    litellm_params:
      model: openai/REPLACE_IMAGE_MODEL
      api_base: os.environ/IMAGE_API_BASE
      api_key: os.environ/IMAGE_API_KEY
  - model_name: image-edit
    litellm_params:
      model: openai/REPLACE_IMAGE_MODEL
      api_base: os.environ/IMAGE_API_BASE
      api_key: os.environ/IMAGE_API_KEY
    model_info:
      mode: image_edit
```

每用户虚拟 key 示例：

```json
{"models":["minimax-text","image-generation","image-edit"],"max_budget":5,
 "budget_duration":"24h","rpm_limit":30,"tpm_limit":100000}
```

按张数计数 hook 不能由这份静态 YAML 独立实现，方案见上文第 3 节。

## 验证记录与遗留项

- 容器实测 7/7 通过（连续两次），覆盖文本、原生生图、原生编辑 multipart、RPM 429、预算 422。
- 官方镜像 `ghcr.io/berriai/litellm:main-stable` 因网络大文件 EOF 未能拉取；已记录全部尝试路径，并用同版本 PyPI 构建完成验证。
- 未调用任何真实付费 API，未提交任何真实密钥。
- 没有残留容器：脚本默认 `down -v` 清理。
