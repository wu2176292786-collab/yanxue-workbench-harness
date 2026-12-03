# TASK-2.5 生图走网关 + 按张数限额（M2 收尾 A）

- 日期：2026-12-03
- 分支：`task/m2-quota`（worktree `m2-quota`，基于 `main`）
- 范围：前置 quota service（D7）、生图 profile 配置、gateway-front 集成、可重复验收
- 红线：**未调用任何真实付费 API**（全程 `docs/deploy/mock-openai-upstream.py`）；
  未改 `upstream/`；未碰 3180 / 8896；仓库内无真实密钥；未安装 cron
- 结论：`deploy/gateway/verify-quota.sh` **13/13 通过**；新增单测 12/12（真实 Redis
  Lua）；gateway-front HTTP 层配额测试 7/7；原 M2 回归 15/15 不变。

---

## 0. 结论摘要

1. **D7 落地为「只代理图片路由的配额层」，内嵌在 gateway-front**。没有新增第二个
   HTTP 跳板：图片编辑请求体最大 32 MB，二次上传只会增加延迟与故障点。配额逻辑独立
   成包 `services/image-quota`（自有测试、自有 README），gateway-front 在认证与白名单
   之后、并发排队之前调用它，检查顺序符合契约 §7.1。
2. **D15 记账语义全部实现**：成功按响应 `data[]` 实际张数结算；明确的 4xx/5xx 释放；
   超时/连接中断保守保留并写入当日对账集合；空 `data[]` 视为上游错误、返回 502 且
   不扣张数。
3. **自然日窗口不依赖 cron**：日期（Asia/Shanghai）编码在 Redis key 上，TTL 到次日
   00:00 + 1h，跨天自动翻篇。LiteLLM 的**货币预算**仍是滚动窗口，仍需
   `reset-daily-spend.sh` 的 00:00 cron（见 §7，这是与图片配额无关的另一件事）。
4. **第 11 张被真实拒绝**：默认 10 张/天，返回 **422**（D5 预算类统一 422）、
   `error.code=image_quota_exhausted`、消息前缀 `[YX:image_quota_exhausted]`、
   `details` 带 `limit/used/remaining/reset_at/retry_after_seconds`，并设置
   `x-yanxue-error-code` 响应头。
5. **生图 profile 已指向网关**：study / study-lite 的 `openaiCompatBaseURL` 改为网关
   地址，**删除了公网 provider 回退**；密钥仍由 entrypoint 注入的虚拟密钥填充
   （`DSH_IMAGE_GEN_OPENAI_COMPAT_KEY`）。
6. **未做/未验证**：真实 provider 未联调（红线）；没有把 dsh-image-gen 跑在完整
   Harness 里（用其 0.12.5 的真实请求形态驱动网关）；`image[]` 上游兼容性仍是
   G-7/D6 风险，见 §8。

---

## 1. 架构与位置（D7）

```text
dsh-image-gen (openai-compat)
  │  Authorization: Bearer <虚拟密钥>；POST /v1/images/generations|edits
  ▼
gateway-front :4000
  ├─ 认证（401）→ 模型白名单（403/400）
  ├─ §7.1 #5 生图张数：image-quota.reserve(n)   ← Redis Lua 原子预扣
  ├─ §7.1 #6 并发闸门（TASK-2.3）
  ├─ 转发 LiteLLM → 上游 provider
  └─ 响应：成功 settle(data.length) / 明确失败 release / 未知 markUnknown
        │
        ▼
LiteLLM（文本预算、RPM、生图路由）
        │
        ▼
真实 provider（M2 只接 mock）
```

为什么内嵌而不是独立服务：

- 契约只要求「前置配额层只处理图片路由」，没有要求独立进程；
- multipart 编辑体最大 32 MB，独立服务意味着把整个 body 再上传一次；
- 单入口也保住了 D4 的错误信封唯一实现点——配额拒绝和上游错误出自同一层。

模块边界仍然是清晰的：`services/image-quota` 不依赖 gateway-front，
`QuotaStore` 接口让 HTTP 层可以在测试里注入假实现。

---

## 2. quota service 实现（`services/image-quota/`）

| 文件 | 作用 |
|---|---|
| `src/day.ts` | Asia/Shanghai 自然日：`shanghaiDayKey` / `shanghaiNextMidnight` / `secondsUntilShanghaiMidnight` / `shanghaiResetAt` / `quotaTtlSeconds` |
| `src/redis.ts` | 无依赖 RESP 客户端（EVAL/PING/DEL，单连接流水线、命令超时、断线重连） |
| `src/quota.ts` | 4 个 Lua 脚本 + `RedisQuotaStore` + `ImageQuota` 策略层 |
| `test/quota.test.mjs` | 12 组测试，真实 Redis 跑 Lua |
| `README.md` | 记账语义、键结构、测试方式 |

Redis 键（虚拟 key 只以 sha256 出现）：

```text
yx:imgq:{YYYY-MM-DD}:{sha256(key)}:count              已用张数
yx:imgq:{YYYY-MM-DD}:{sha256(key)}:idem:{idem}:{hash} 单请求状态（reserved/committed/released/unknown）
yx:imgq:unknown:{YYYY-MM-DD}                          结果未知的对账集合
```

Lua 语义：

- **reserve**：同一脚本内 `HGET` 幂等状态 → `GET` 计数 → 判断 `used + n > limit` →
  `INCRBY` + `EXPIRE` + 写幂等 hash。并发下只有一个请求能抢到最后一张。
- **settle**：仅当状态为 `reserved` 才把计数从 `used - reserved + actual` 重写；
  重复结算返回 `applied=false`，不会二次扣。
- **release**：仅当 `reserved` 时退回预扣；对已结算/已释放的记录是 no-op。
- **markUnknown**：状态置 `unknown`，计数**不变**，并写入当日对账集合，供后续
  TASK-5.3/对账任务处理。

并发正确性用真实 Redis 验证：20 个并发 `reserve(1)`、限额 10 → 恰好 10 个成功、
10 个 `exhausted`。

---

## 3. gateway-front 集成

改动点（`services/gateway-front/src/app.ts`）：

1. 图片路由在**白名单之后、排队之前**预扣：
   - `/v1/images/generations` 读请求体 `n`（缺省 1，必须是 ≥1 的整数，且 ≤
     `YX_IMAGE_MAX_PER_REQUEST`，否则 400 `invalid_request`，`details.scope=image_count`）；
   - `/v1/images/edits` 每次预扣 1（契约 §7.3 #3）。
2. 排队失败（`queue_full`/`queue_timeout`/客户端断开）**释放预扣**，避免占着额度不做事。
3. 图片响应单独处理：
   - 明确的 4xx/5xx → `release`，错误按 §6 信封返回；
   - 504/超时 → `markUnknown`（保留预扣），返回 `upstream_timeout` 且
     `details.outcome=unknown`，并**不**下发 `Retry-After`（生图结果未知时不可自动重试）；
   - 200：缓冲响应体（上限 `YX_IMAGE_SETTLE_MAX_BYTES`，默认 32 MiB）解析 `data`：
     - `data.length >= 1` → `settle(actual)`，响应头 `x-yanxue-image-remaining`；
     - `data.length === 0` → `release` + 502 `upstream_error`
       （`details.reason=empty_image_data`，D15）；
     - 无法解析 → `markUnknown`，原样透传响应体；
     - 超过缓冲上限 → 按预扣张数结算并流式转发（只会多算、不会少算，见 §8）。
4. Redis 不可用时**失败关闭**：返回 500 `internal_error`（`details.scope=image_quota`），
   不会让图片绕过配额。文本路由完全不经过配额。
5. 管理面用的 `LITELLM_MASTER_KEY` 不计数（与并发闸门一致：它不是租户凭据，
   也不会下发给实例）；所有租户流量使用虚拟密钥，正常计入配额。

错误示例（实测）：

```json
{
  "error": {
    "message": "[YX:image_quota_exhausted] 今日生图张数已用完，明日 00:00 重置",
    "type": "yanxue_gateway_error",
    "code": "image_quota_exhausted",
    "param": null,
    "request_id": "req_WTA2K5YJLHHAPBA4GXC776DD59",
    "details": {
      "scope": "user_daily_image_quota",
      "limit": 10,
      "used": 10,
      "remaining": 0,
      "requested": 1,
      "reset_at": "2026-12-04T16:00:00.000Z",
      "retry_after_seconds": 75520
    }
  }
}
```

HTTP 422 + `x-yanxue-error-code: image_quota_exhausted` 同时成立（D5）。

---

## 4. 生图走网关的 profile 配置

| 文件 | 改动 |
|---|---|
| `dsh-home/profiles/study/cordis.patch.yml` | `openaiCompatBaseURL: http://gateway:4000/v1`；`showProviderPill: false`；注释说明虚拟密钥变量与配额 |
| `deploy/profiles/study-lite/cordis.patch.yml` | `openaiCompatBaseURL` 缺省改为 `http://gateway:4000/v1`，**删除公网 provider 回退**；`showProviderPill: false` |
| `deploy/profiles/study-lite/README.md` | 说明删除回退、配额语义 |

密钥链路本来就是通的，本次确认而非重造：容器 entrypoint 把
`YX_GATEWAY_VIRTUAL_KEY` 同时写入 `MINIMAX_CN_API_KEY` 与
`DSH_IMAGE_GEN_OPENAI_COMPAT_KEY`（`deploy/images/harness/entrypoint.mjs`），
`dsh-image-gen@0.12.5` 的 `openaiCompatActiveChannel=default` 正好读后者。

插件侧确认（读 `dsh-image-gen@0.12.5/lib/index.js`）：

- 端点 = `new URL("images/generations", baseURL + "/")`，因此 baseURL 必须带 `/v1`；
- **不发送 `n`**（每次 1 张），网关仍兼容手工/未来客户端的 `n`；
- **不发送幂等键**，网关按每个请求自动生成的 `x-request-id` 记账；插件重试是新请求，
  会按新请求计数（这是正确语义：确实又出了一张图）。
- 错误传播：插件把上游错误体拼成 `Error.message`，`[YX:]` 前缀保证 code 不丢。

---

## 5. 验收（可重复）

```bash
# 全链路（13 组断言；自动起 mock 上游 + 临时 Redis + LiteLLM + gateway-front）
cd deploy/gateway
./verify-quota.sh
KEEP_UP=1 ./verify-quota.sh    # 保留现场

# 单测
node --test services/image-quota/test/quota.test.mjs        # 12
node --test services/gateway-front/test/*.test.mjs          # 15 + 7
node --test services/spawner/test/gateway-client.test.mjs   # 17

# 回归：原 M2 验收
cd deploy/gateway && ./verify-m2.sh                         # 15/15
```

`verify-quota.sh` 最终一轮：**13 passed, 0 failed**。

| # | 断言 | 实测 |
|---|---|---|
| 1 | 临时 Redis | ok（6389，独立容器，不碰本机 Redis） |
| 2 | 网关启动 | ok |
| 3 | gateway-front（配额开启，10/天） | ok |
| 4 | 6 个互相隔离的虚拟 key | ok |
| 5 | G-4 前 10 张 | 全部 200，`x-yanxue-image-remaining` 依次 9→0 |
| 6 | G-4 第 11 张 | 422 `image_quota_exhausted`，`[YX:]`、remaining=0、`reset_at` |
| 7 | 按实际张数结算（n=2+2+6） | remaining 8→6→0，再请求 422 |
| 8 | 失败释放预扣 | 上游 500→网关 502；随后 10 张全部成功 |
| 9 | 空 data 不扣（D15） | 502 `upstream_error/reason=empty_image_data`；下一张 remaining=9 |
| 10 | 编辑计 1 张 | multipart 200，`data.length=1`，remaining=9 |
| 11 | 幂等键 | 重试 429 `concurrency_limited`、`details.state=committed`，不二次扣 |
| 12 | 自然日 key | 键含当日上海日期，TTL 79120s（到次日 00:00 + 1h） |
| 13 | 文本不占图片配额 | 已耗尽 key 的文本请求 200，无图片配额头 |

产物：`/tmp/m2quota/results/`（各步响应与头），`/tmp/m2quota/mock-upstream.jsonl`
（mock 收到的请求）。连续运行结果一致。

单测覆盖：日窗口 UTC 边界翻篇、键结构、11 张拒绝、`n > 剩余` 整单拒绝、20 并发
原子性、按实际结算、重复结算 no-op、多图扣差、失败释放后可重试、重复幂等键、
未知保留 + 对账集合、自然日翻篇。**12/12**。

浏览器/前端未改动：本任务只到网关契约层；TASK-2.4 消费 `error.code` 展示文案。

---

## 6. 与既有实现的关系

- `services/gateway-front/src/errors.ts`：`image_quota_exhausted` 的 `contractStatus`
  由 402 改为 **422**（D5）；删除 402 状态兜底；`retry_after_seconds: null` 可显式
  抑制 `Retry-After`（生图未知结果）。
- `services/spawner/src/gateway/client.ts`：删除 402→`image_quota_exhausted` 的旧状态
  映射（D5「删除 402 旧映射」）；错误码仍从响应体读取。
- `docs/deploy/contracts/instance-gateway.md`：402→422 回填，GW-9 关闭，新增 v0.3
  变更记录。
- `deploy/gateway/docker-compose.yml`：新增 `redis` 服务（不发布端口）与
  gateway-front 的配额环境变量；gateway-front 构建上下文改为 `services/`（同时拷贝
  `image-quota`）。
- `deploy/gateway/verify-m2.sh`：显式 `YX_IMAGE_QUOTA_ENABLED=0`，保持原 15 组基线
  与 Redis 解耦；配额验收由 `verify-quota.sh` 负责。
- `docs/deploy/mock-openai-upstream.py`：新增 `FAIL500` / `EMPTYDATA` 提示词钩子，
  只用于免付费验收，不影响原有路由。

---

## 7. 部署说明（含 cron 依赖，如实记录）

1. **Redis 是新的运行时依赖**。生产 compose 内置 `redis:7-alpine`，只对
   gateway-front 可见；若改用外部 Redis，设置 `YX_REDIS_URL`。Redis 丢数据会让当日
   计数归零（配额短暂放宽），不会造成越权；多副本 gateway-front 共用同一 Redis 时
   计数仍然全局正确。
2. **图片张数配额不需要 cron**：日期在 key 上，跨天自动翻篇。
3. **LiteLLM 货币预算仍需要 cron**：`budget_duration` 是滚动窗口，
   `deploy/gateway/reset-daily-spend.sh` 仍需运维在每天 **00:00 Asia/Shanghai**
   执行（例如 `0 0 * * * TZ=Asia/Shanghai /path/reset-daily-spend.sh`）。本任务
   **没有安装 cron**，只在此记录依赖；未安装时「¥5/自然日」会退化为滚动 24 小时。
4. **失败关闭**：Redis 不可用时图片请求返回 500，不会绕过配额；文本不受影响。
5. **容量**：配额对每个图片请求增加约 2 次 Redis 往返（预扣 + 结算），本地
   sub-millisecond；HTTP 层会缓冲图片成功响应以数 `data[]`（默认上限 32 MiB）。
6. **对账**：`yx:imgq:unknown:{day}` 集合保存结果未知的请求（成员含幂等键、预扣数、
   原因）。当前没有自动对账任务；按契约由后续 TASK-5.3/运维处理，这些预扣**保守保留**。

---

## 8. 未完成 / 已知缺口

| 项 | 状态 | 说明 |
|---|---|---|
| 真实生图 provider 联调 | **未做** | 红线禁止真实付费；`image[]` 兼容性、真实 usage 字段仍属 G-7/D6 |
| dsh-image-gen 完整 Harness 运行 | **未做** | 验收用其 0.12.5 的真实请求形态（无 `n`、无幂等键、`response_format`）驱动网关；插件本体未在容器内跑生图 |
| 响应体 > 32 MiB | 降级 | 无法缓冲数 `data[]`，按预扣张数结算并流式转发（只多算、不少算）；可用 `YX_IMAGE_SETTLE_MAX_BYTES` 调整 |
| 无法解析的 200 响应体 | 保守 | 记 `unknown`、保留预扣、原样透传；不伪造成功 |
| 重复幂等键且已完成 | 429 | 返回 `concurrency_limited` + `details.state=committed`；网关无法重放图片，客户端应视为“该请求已完成” |
| 前端文案（TASK-2.4） | 未改 | 只保证 422 + `error.code` + `[YX:]` 可供其识别 |
| 自动对账 | 未做 | 对账集合已落 Redis，处理流程留给 TASK-5.3 |

---

## 9. 文件清单

新增：

```
services/image-quota/{package.json,tsconfig.json,README.md}
services/image-quota/src/{day.ts,redis.ts,quota.ts,index.ts}
services/image-quota/test/quota.test.mjs
services/gateway-front/test/quota-front.test.mjs
deploy/gateway/verify-quota.sh
docs/deploy/m2-quota-report.md
```

修改：

```
services/gateway-front/src/{app.ts,config.ts,errors.ts}
services/gateway-front/Dockerfile                  # 构建上下文改为 services/，同时拷贝 image-quota
services/gateway-front/tsconfig.json               # allowImportingTsExtensions + noEmit，纳入 image-quota 源
services/spawner/src/gateway/client.ts             # 删除 402 旧映射
deploy/gateway/{docker-compose.yml,.env.example,README.md,verify-m2.sh}
deploy/profiles/study-lite/{cordis.patch.yml,README.md}
dsh-home/profiles/study/cordis.patch.yml
docs/deploy/contracts/instance-gateway.md          # 402→422 回填 + v0.3
docs/deploy/mock-openai-upstream.py                # FAIL500 / EMPTYDATA 验收钩子
docs/deploy/m2-gateway-report.md                   # G-4 指向本报告（状态注记）
```
