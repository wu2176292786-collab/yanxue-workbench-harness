# M2 网关核心报告（TASK-2.1 / 2.2 / 2.3）

- 日期：2026-12-03
- 分支：`task/m2-gateway`（worktree `m2-gateway`，基于 `main`）
- 范围：LiteLLM 部署配置、虚拟密钥生命周期、每用户并发闸门
- 红线遵守：未调用任何真实付费 API（全部走 `docs/deploy/mock-openai-upstream.py`），
  未改 `upstream/`，未碰 3180/8896，仓库内无真实密钥（只有占位符）
- 总体验收：`deploy/gateway/verify-m2.sh` **15/15 通过**；单测 spawner 17/17、
  gateway-front 15/15

## 0. 结论摘要

1. **D4 已实测，结论是「hook 不够，必须加薄适配器」**。LiteLLM 的 pre-call hook
   能拦模型白名单，但认证/预算/RPM 这三类拒绝根本不会触发失败 hook；即便触发，
   hook 返回的 `ProxyException` 也只能控制 HTTP 状态、消息前缀 `[YX:<code>]`、
   `type` 和响应头，**无法写出契约 §6.1 要求的 `error.code` 枚举、`details`、
   `request_id`**。因此新增了 `services/gateway-front`（Node，无依赖）作为租户唯一
   入口，完整实现 §6 信封。没有默默实现一半，也没有降级契约。
2. **TASK-2.1 完成**：`deploy/gateway/` 可一键拉起（Postgres + LiteLLM + mock 上游 +
   gateway-front）；六个白名单模型；虚拟 key 调用成功；非白名单模型 403；管理面只绑
   本机；重启后 key/spend 保留。
3. **TASK-2.2 完成**：`services/spawner/src/gateway/` 提供创建 / 吊销 / 轮换 /
   查询 / 定价校验 / 每日清零；预算按 D8 汇率由人民币换算；超额返回结构化 422。
4. **TASK-2.3 完成**：每用户默认 1 个在途请求（可配），全局上限 8，FIFO + 跨用户
   轮转；排队暴露 `x-yanxue-queue-wait-ms` / `x-yanxue-queue-position`；20 用户 ×
   2 请求无饿死。
5. **未完成项已列在 §7**：生图张数额度（G-4/TASK-2.5）、真实 provider 联调（G-7）、
   长连接 SSE（G-8）、全局月预算（TBD-2）、LiteLLM 官方镜像在本机的可拉取性。

---

## 1. D4：LiteLLM 失败钩子能力实测（先做）

**问题**：契约 §6.1 要求所有失败响应形如

```json
{
  "error": {
    "code": "budget_exhausted",
    "message": "[YX:budget_exhausted] 今日额度已用完，明日 00:00 重置",
    "type": "yanxue_gateway_error",
    "details": { "scope": "user_daily_budget", "remaining": 0, "reset_at": "..." },
    "request_id": "req_..."
  }
}
```

**实测环境**：LiteLLM 1.112.1（本地镜像 `litellm-spike:local`，由 PyPI 同版本构建），
Postgres 17，hook 挂载在 `deploy/gateway/hooks/yanxue_guard.py`。

| 能力 | 实测结果 | 证据 |
|---|---|---|
| `async_pre_call_hook` 拦截未知模型 | **可以**，返回 403，消息带 `[YX:model_not_allowed]`，可加响应头 | `verify-m2.sh` G-2；单测 `front.test.mjs` |
| pre-call 区分端点/模型类别不匹配 | **可以**，返回 400 `invalid_request` | verify-m2「whitelist category mismatch」 |
| `async_post_call_failure_hook` 处理无效 key / 预算 / RPM | **不会触发**。这三类在调用 provider 之前就被代理层拒绝 | 无效 key 401、预算 422、RPM 429 的响应体仍为 LiteLLM 原生形状（G-3/G-6） |
| 失败 hook 能否写 `error.code` / `details` / `request_id` | **不能**。返回值类型是 `ProxyException`，只携带 message/type/status/headers，JSON 体由 LitellM 固定生成 | 代码签名与实测响应体 |
| `async_post_call_response_headers_hook` 注入预算头 | **未生效**（1.112.1 实测没有出现在响应里） | G-1 的预算头改由 gateway-front 计算 |

**判定（D4）**：hook 单独无法满足 §6.1。选择**薄适配器**而不是降级契约：

- `services/gateway-front` 是租户唯一入口，负责 §5 白名单、§6 信封、§7.1 检查顺序、
  并发闸门和 `[YX:]` 前缀；
- `hooks/yanxue_guard.py` 仍保留，作为 LiteLLM 侧的纵深防御（直接打 4011 也会被
  白名单拦下），但它不冒充错误规范化层；
- `error.code` / `details` / `request_id` 由前端补齐；`request_id` 同时回写
  `x-request-id` 响应头。

---

## 2. TASK-2.1 LiteLLM 部署配置

### 2.1 交付物

| 文件 | 作用 |
|---|---|
| `deploy/gateway/docker-compose.mock.yml` | M2 验收栈：Postgres 17 + LiteLLM（本机 4011）+ mock 上游（宿主机 18899）；默认不连真实 provider |
| `deploy/gateway/litellm-config.mock.yaml` | 六个白名单模型，全部指向 mock；显式单价；`num_retries: 0` |
| `deploy/gateway/docker-compose.yml` | 生产骨架：Postgres 不发布端口，LiteLLM 仅 `127.0.0.1:4001`，gateway-front 暴露 4000 |
| `deploy/gateway/litellm-config.example.yaml` | 生产配置骨架，六个模型与真实路由占位 |
| `deploy/gateway/hooks/yanxue_guard.py` | 白名单 + 尽力而为的错误分类 |
| `deploy/gateway/.env.example` | 所有环境变量与占位符（含 D8 汇率、限额） |
| `deploy/gateway/reset-daily-spend.sh` | 每日 00:00 清零 spend（GW-3） |

白名单（契约 §5.1，环境变量驱动，前后端一致）：

- 文本：`MiniMax-M3.1-Flash`、`MiniMax-M3`、`MiniMax-M2.7`、`MiniMax-M2.7-highspeed`
- 生图：`gpt-image-2.6-flare`、`gpt-image-2.6-sunburst`

### 2.2 验收结果（TASK-2.1 验收项）

- **虚拟 key 调用成功**：G-1，HTTP 200，`x-request-id=req_...`。
- **非白名单模型被拒**：G-2，HTTP 403，`error.code=model_not_allowed`，消息以
  `[YX:model_not_allowed]` 开头；端点是文本却传生图模型 → 400 `invalid_request`。
- **PostgreSQL 持久化**：G-9，`docker compose restart litellm` 后原 key 仍可调用，
  spend 从 0 变为 0.0600028（重启前写入的消费已落库）。
- **管理面 host-only**：mock 栈 `127.0.0.1:4011`，生产栈 `127.0.0.1:4001`；
  Postgres 在生产栈不发布端口。
- **日志不泄露密钥**：G-10，master key 与虚拟 key 均未出现在 LiteLLM 日志中。

---

## 3. TASK-2.2 虚拟密钥生命周期

### 3.1 交付物

`services/spawner/`（Node 24 原生 TypeScript，无第三方依赖）：

| 文件 | 作用 |
|---|---|
| `src/gateway/config.ts` | 读环境变量；`dailyBudgetUsd = dailyBudgetCny × usdPerCny`；汇率 >1 直接报错（防止把「人民币/美元」写反） |
| `src/gateway/client.ts` | `createUserKey` / `revokeUserKey` / `rotateUserKey` / `getKeyInfo` / `resetAllDailySpend` / `verifyModelPricing`；错误归一化为 §6.2 枚举 |
| `src/gateway/types.ts` | `IssuedKey`、`KeyInfo`、`GatewayError`、`GatewayConfigError` |
| `test/gateway-client.test.mjs` | 17 个单测（假网关，不发真实请求） |
| `scripts/gateway-smoke.mjs` | 对 mock 栈的真实调用冒烟（6 项） |

生命周期语义：

- **创建**：`POST /key/generate`，`max_budget = ¥5 × 0.139 = 0.695 USD`，同时下发
  `rpm_limit=20`、`tpm_limit=100000`、`max_parallel_requests=1`；明文 key 只在返回值
  出现一次，调用方存 `keyId`（LiteLLM 的哈希 token）即可。
- **吊销**：优先按 `key_alias`（`POST /key/delete {key_aliases}`），不需要明文；
  明文仍可用时也支持。
- **轮换**：先建新 key，再删旧 key；删除失败时返回 `revokedOldKey:false` 和错误，
  不谎报旧 key 已失效。
- **查询**：`GET /key/info?key=<keyId>`，明文不进 URL。
- **定价校验**：`GET /model/info` 检查每个白名单模型是否有可用单价（§9.17）。
- **每日清零**：`POST /global/spend/reset`，配套 `reset-daily-spend.sh`。

### 3.2 D8 / D14 处理

- **D8**：汇率是配置项 `YX_USD_PER_CNY`，默认 `0.1390`。预算换算集中在
  `loadGatewayConfig`，不散落在调用点。汇率写反（>1）会在启动时报错，避免悄悄
  把 ¥5 变成 $0.70 以下或 $35 以上。
- **D14**：真实模型 ID 与单价尚待项目方确认。mock 与生产骨架都显式写了占位单价；
  `verifyModelPricing()` 会在单价缺失时返回模型名，**不允许白名单模型无价上线**
  （否则 spend 永远为 0，预算永不触发）。

### 3.3 验收结果（TASK-2.2 验收项）

- 单测：`node --test services/spawner/test/gateway-client.test.mjs` → **17/17**
- 真实调用（mock 栈）：
  `YX_GATEWAY_BASE_URL=http://127.0.0.1:4010 ... node scripts/gateway-smoke.mjs`
  → **6/6**：
  1. 六个白名单模型都有价格；
  2. 创建 key 返回可用明文 + `keyId` + 正确 USD 预算；
  3. 虚拟 key 调用成功；
  4. `/key/info` 能看到 spend 与预算；
  5. 预算小于单次调用成本时，第二次调用返回 **422 `budget_exhausted`**，
     `[YX:]` 前缀、`error.type=yanxue_gateway_error`、`details.reset_at`、
     `x-yanxue-error-code` 响应头齐全；
  6. 吊销后的 key 返回 **401 `invalid_api_key`**。

---

## 4. TASK-2.3 每用户并发闸门

实现位置：`services/gateway-front/src/queue.ts`，在转发前按虚拟 key 准入。

- 每用户默认 **1 个在途请求**（`YX_MAX_CONCURRENT`），全局上限 8
  （`YX_GLOBAL_CONCURRENCY`），超出即排队；
- 排队策略：每用户 FIFO，用户之间轮转（round-robin），避免大用户饿死小用户；
- 队列容量 200（`YX_QUEUE_CAPACITY`），最长等待 30s（`YX_QUEUE_MAX_WAIT_MS`）；
- 满员 → 429 `queue_full`（带 `details.queue_position`）；
  超时 → 503 `queue_timeout`（带 `details.queue_position`）；
- 成功响应带 `x-yanxue-queue-wait-ms`；排队过的请求额外带
  `x-yanxue-queue-position`。

测试（`services/gateway-front/test/front.test.mjs`，**15/15**）：

- 同一用户第二个请求等待前一个完成后成功；
- 排队超时返回 503 `queue_timeout` 且位置正确（不是把等待者自己算进去）；
- 20 个用户 × 2 个请求全部完成，无饿死。

集成侧：G-5 用 `max_parallel_requests=1` 的 key 并发 4 个请求，全部 200，无死锁。

**边界**：队列是进程内状态，只适用于单实例 gateway-front。多副本部署需要共享限流
（Redis 等），本任务未实现。

---

## 5. 验证命令（可重复）

```bash
# 全量验收：拉起 mock 上游 + compose + 前端，跑 15 组断言后清理
cd deploy/gateway
./verify-m2.sh

# 保留现场排查
KEEP_UP=1 ./verify-m2.sh

# 单元测试
node --test services/spawner/test/gateway-client.test.mjs     # 17
node --test services/gateway-front/test/front.test.mjs        # 15
```

最终一轮 `verify-m2.sh` 结果：**15 passed, 0 failed**。检查项：

| # | 检查 | 结果 |
|---|---|---|
| 1 | gateway start（LiteLLM + Postgres） | ok |
| 2 | gateway front 启动 | ok |
| 3 | 六个白名单模型均有价格（§9.17） | ok |
| 4 | 创建虚拟 key | ok |
| 5 | G-1 虚拟 key 文本调用 200 + 请求头 | ok |
| 6 | G-2 非白名单模型 403 `model_not_allowed` | ok |
| 7 | 端点/模型类别不匹配 400 `invalid_request` | ok |
| 8 | 无效 key 401 `invalid_api_key` | ok |
| 9 | G-3 日预算 422 `budget_exhausted` + `reset_at` | ok |
| 10 | G-6/G-11 RPM 429 `rate_limited` + `Retry-After` | ok |
| 11 | G-5 同用户并发 4 请求全部 200 | ok |
| 12 | 生图 `n=2` + multipart 编辑 200 | ok |
| 13 | G-9 重启后 key/spend 保留 | ok |
| 14 | G-10 网关日志无密钥 | ok |
| 15 | TASK-2.2 spawner 实调 6 项 | ok |

运行产物在 `/tmp/m2gw/`（mock 请求记录、各步响应、前端与 compose 日志），可复跑。

---

## 6. 实测发现（会影响后续设计）

1. **spend 落库有 20–25 秒延迟**。刚调用完 `/key/info` 读到的 spend 仍是 0，
   实测约 25 秒后才出现。**预算拦截是同步的**（连续第二次调用立即 422），只有
   账本读取滞后。因此：
   - 冒烟测试改为最多轮询 45 秒，不伪造正数；
   - 前端预算头在调用前读取，显示的是「调用前剩余」，不能当实时账本；
   - 若产品需要「秒级余额」，要另做本地计数，不能依赖 `/key/info`。
2. **生图花费必须靠 token 单价**。只配 `output_cost_per_image` 时，实测 spend 为 0，
   预算永不触发；给生图模型补 `input_cost_per_token` / `output_cost_per_token` 后，
   第二次调用正常 422。真实 provider 是否在图片响应里返回 `usage` 需在 G-7 联调时
   确认，否则预算对生图仍然空转。
3. **LiteLLM 会把 image-edit 的 `image` 字段改写为 `image[]`**（SPIKE-04 已记录），
   真实 provider 是否接受未验证，列为 G-7 风险。
4. **官方镜像在本机拉不动**。验收使用 `Dockerfile.spike` 从 PyPI 构建的同版本
   `litellm-spike:local`；生产 compose 仍写 `ghcr.io/berriai/litellm:main-stable`，
   上线前需确认 registry 可达或固定 digest。
5. **hook 的响应头注入在该版本不生效**。预算头实际由 gateway-front 依据
   `/key/info` 计算，已计入一次额外的管理面请求（有 60s 缓存才划算，当前未加缓存）。

---

## 7. 未完成 / 已知缺口

| 项 | 状态 | 说明 |
|---|---|---|
| G-4 生图张数额度（10 张/天，TASK-2.5） | **已完成**（2026-12-03） | 前置 quota service 内嵌 gateway-front，Redis Lua 原子预扣/结算；第 11 张 422 `image_quota_exhausted`。见 `docs/deploy/m2-quota-report.md` 与 `deploy/gateway/verify-quota.sh` |
| G-7 真实 provider 联调 | **未做** | 本任务禁止调用真实付费 API；模型 ID、单价、`usage` 字段、`image[]` 兼容性都待联调 |
| G-8 长连接 SSE | **未验证** | mock 响应很短；前端是流式透传，但未压测长流、断连与超时 |
| TBD-2 全局月预算 | 未定 | 契约要求，参数未确认 |
| 自然日窗口（GW-3） | 已提供脚本，**未安装 cron** | 需运维在 00:00 Asia/Shanghai 执行 `reset-daily-spend.sh` |
| 多副本并发闸门 | 未实现 | 进程内队列，仅单实例 |
| D14 真实单价 | 未确认 | 当前为占位价；`verifyModelPricing` 会拦截缺价模型 |

---

## 8. 安全与密钥

- 仓库内没有真实密钥：`.env.example`、compose、配置、测试、文档全部是占位符；
- 明文虚拟 key 只在创建返回值中出现一次；客户端只持久化 `keyId`（哈希）；
- 错误消息不透传上游原文，避免泄露上游 key 别名或 provider 内部信息；
- G-10 验证 master key 与虚拟 key 均未进入 LiteLLM 日志。

## 9. 文件清单

新增：

```
deploy/gateway/docker-compose.mock.yml
deploy/gateway/litellm-config.mock.yaml
deploy/gateway/hooks/yanxue_guard.py
deploy/gateway/reset-daily-spend.sh
deploy/gateway/verify-m2.sh
services/gateway-front/{Dockerfile,package.json,tsconfig.json,src/*,test/*}
services/spawner/{package.json,tsconfig.json,src/gateway/*,test/*,scripts/*}
docs/deploy/m2-gateway-report.md
```

修改：

```
deploy/gateway/.env.example            # M2 白名单 / D8 / 限额 / 队列参数
deploy/gateway/docker-compose.yml      # YX 环境变量、hooks 挂载、host-only 管理面、gateway-front
deploy/gateway/litellm-config.example.yaml  # 六模型 + 显式单价 + hook
deploy/gateway/README.md               # M2 验收入口
docs/deploy/mock-openai-upstream.py    # 生图响应补 usage（用于预算测试）
```
