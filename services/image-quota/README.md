# image-quota — 生图张数配额（TASK-2.5 / D7）

按虚拟 key、按 **Asia/Shanghai 自然日** 统计成功出图张数。只处理图片路由；文本请求
继续走 LiteLLM 原生预算/RPM。

## 为什么是模块而不是独立 HTTP 服务

D7 要求「前置 quota service 只代理图片路由」。这里把它内嵌进 `services/gateway-front`
（租户唯一入口），而不是再起一个 HTTP 跳板：图片编辑请求体最大 32 MB，二次上传只会
增加延迟和故障点，配额语义完全一样。`gateway-front` 在认证、白名单之后、并发排队之前
调用本模块，检查顺序符合契约 §7.1。

## 记账语义（契约 §7.3 / D15）

| 阶段 | 动作 |
|---|---|
| 预扣 | `reserve(n)`：Lua 原子地「检查 + INCRBY」；`n > 剩余` 整单拒绝，不做部分生成 |
| 成功 | `settle(data.length)`：按上游实际返回张数结算（可能多于预扣） |
| 明确失败 | `release()`：4xx/5xx 明确错误，退回预扣 |
| 结果未知 | `markUnknown()`：超时/连接中断，**保留预扣**并写入当日对账集合 |
| 空 data | 由 gateway-front 视为上游错误：`release()` 后返回 502（D15） |
| 幂等 | 以 `Idempotency-Key`（缺省用网关请求 id）为键；重复请求不会二次扣张数 |
| 自然日 | Redis key 含日期并带 TTL（到次日 00:00 + 1h），**不需要 cron 清零** |

状态机是单向的：只有 `reserved` 可以 `settle`/`release`/`markUnknown`，重复调用被
忽略，避免客户端重试导致二次结算。

## Redis 键

```text
yx:imgq:{YYYY-MM-DD}:{sha256(虚拟key)}:count              # 当日已用张数
yx:imgq:{YYYY-MM-DD}:{sha256(虚拟key)}:idem:{idem}:{hash}  # 单请求状态 hash
yx:imgq:unknown:{YYYY-MM-DD}                               # 结果未知的对账集合
```

虚拟 key 只以 sha256 形式出现；Redis 里没有明文密钥。

## 测试

```bash
# 真实 Redis Lua（默认 redis://127.0.0.1:6379/15；不可达时跳过并说明）
node --test services/image-quota/test/quota.test.mjs

# 全链路（mock 上游 + LiteLLM + gateway-front，无需真实 provider）
deploy/gateway/verify-quota.sh
```

## 张数上限与积分

云配置的 YX_IMAGE_QUOTA_ENABLED=0 只取消每日上限。有 YX_CREDITS_IMAGE_STREAM 时，仍按请求幂等键预留和结算，保留单次请求上限，不返回剩余张数。计数和积分同库时，Redis 在同一个 Lua 脚本里完成状态迁移和事件追加。禁用上限且没有积分事件配置时，可完全离线运行网关模拟测试。

设置 YX_TEST_REDIS_URL 指向隔离 Redis，执行 node --test services/gateway-front/test/credits-sink.test.mjs 和 services/image-quota/test/quota.test.mjs。测试的图片响应均来自本地模拟服务。
