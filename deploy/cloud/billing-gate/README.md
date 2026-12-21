# 计费门禁（billing gate）

四条计费路径（文本对话 / 普通生图 / 学生 A5 付费 / PPT 付费）的**预留+结算证据**冒烟：
每条路径各驱动一次真实请求，断言这条请求既留下了**预留**痕迹、也留下了**结算**痕迹。
任何一条路径「请求照常放行但计量静默缺失」——平台替用户白付上游费用——门禁失败。

这是事故级防护，不是功能测试。它存在的理由：裸接线（不配积分流、不配配额开关）是
`loadFrontConfig` 完全放行的合法配置（见 `services/gateway-front/test/billing-evidence.test.mjs`），
配置层没有任何东西阻止计量消失，只能靠「跑一条真请求、回头查账」来抓。

## 运行

```bash
# 需要一个真实 Redis（配额 Lua 脚本与积分流的真实性靠它）和本机 python3
brew install redis && redis-server --daemonize yes   # 或 docker run -d --rm -p 6379:6379 redis:7-alpine

node deploy/cloud/billing-gate/run.mjs               # 全开链路冒烟，退出码 0 = 通过
node deploy/cloud/billing-gate/run.mjs --demo-kill text   # 演示：关掉文本计量 → 门禁必须失败
node deploy/cloud/billing-gate/run.mjs --demo-kill image  # 演示：生图计量裸接线 → 门禁必须失败
node deploy/cloud/billing-gate/run.mjs --demo-kill a5     # 演示：积分流写错名 → 门禁必须失败
node deploy/cloud/billing-gate/run.mjs --demo-kill ppt    # 同上（PPT 与 A5 共用生图计费面）
node deploy/cloud/billing-gate/run.mjs --selftest         # 全开 + 四路关断连跑，全部符合预期才退 0
```

选项：`--redis redis://…`（或 `YX_GATE_REDIS_URL`，默认 `redis://127.0.0.1:6379/15`）、`--json`。

**全程 mock 上游，零费用，不接触任何真实付费模型、不接触生产。**

## 链路装配（harness.mjs）

每个 boot 在 127.0.0.1 上拉起五个进程/服务，全部用临时端口：

| 组件 | 真实性 | 说明 |
| --- | --- | --- |
| `mock-upstream.mjs` | mock | 替代模型上游。返回合法 PNG（crc32/deflate 真实构造）与 usage 体；带「闸门」机制可把响应挂起，让门禁在**预留已发生、结算未发生**的瞬间读计量快照 |
| `litellm-shim.py` | 半真 | LiteLLM 的测试替身：通过 sys.modules 桩加载**真实的** `deploy/gateway/hooks/yanxue_guard.py`，逐字执行其 pre/post/failure 钩子 |
| `mock-budget.mjs` | mock | spawner `/internal/credits/{reserve,settle,release}` 的契约替身，记录完整 journal 供断言 |
| gateway-front | **真实** | `createGatewayFront(loadFrontConfig(env))`——配置解析与校验走生产代码 |
| Redis | **真实** | 配额 Lua、幂等哈希、积分流（`yx:credits:image`）、回执键都在真 Redis 上 |

boot 的 env 按生产 compose 的接线方式拼装。密钥、预算令牌、A5 派发密钥、试点用户、幂等键
全部按 run 随机化（共享 Redis 上可并行/反复跑，互不污染）；收尾按指纹删除本 run 的键。

## 关断演示怎么做的（为什么不是后门）

**没有任何生产开关。**「关断」只是在测试装配层把 env 接线改成事故形态——
生产上同样的事故正是这样发生的：

| 路径 | 事故形态 | 对应的真实事故 |
| --- | --- | --- |
| text | `textKill`：不传 `YX_BUDGET_URL/TOKEN` 给 LiteLLM 侧 | 预算令牌没配上/丢失时钩子 `_budget_enabled()` 为假，整个钩子短路，文本免费通行 |
| image | `imageKill`：裸 env（不配积分流；配额按默认 dailyLimit=10 仍在，但结算变不成积分） | 部署时漏配计量环境变量——validate 放行，生图免费通行 |
| a5 / ppt | `streamTypo`：`YX_CREDITS_IMAGE_STREAM` 写错一个字 | 流名打错/两侧漂移：配额照常在错流里 XADD，spawner 消费的那条流永远是空气 |

A5/PPT/普通生图共用同一个计费面（生图配额 settle 时的积分流），不存在「流级故障只打 A5
不打 PPT」的形态——两条路径的演示用同一个流名事故、各自断言各自路径的证据链断裂。
驱动器仍按各路径的真实协议走（A5 的 HMAC 派发签名、PPT 的 multipart edits + 回执头），
所以**网关层的路径级断裂**（如 A5 回执丢失、PPT 计量头缺失）依然会被各自路径的断言抓到。

## 测试缝合（需要在评审中确认的妥协）

1. **收据根目录重定向**：`loadFrontConfig` 的校验（要求固定路径 `/var/lib/yx-ppt-receipts` /
   `/var/lib/yx-a5-receipts`）真实跑过之后，把 `config.pptRecovery.root` /
   `config.studentA5Recovery.root` 替换到 `mkdtemp` 临时目录。这只改变文件落点，
   不改变计量语义；校验本身仍按生产值执行。门禁不写 `/var/lib`。
   同一处缝合还摘掉 A5 的 `minFreeBytes` 磁盘水位守卫：守卫按临时目录所在文件系统
   判断（生产要求 ≥15.06GiB 空闲），小盘机器/CI runner 会让 A5 派发直接 202 不发上游；
   守卫语义是保护生产共享卷，对临时目录没有意义（PPT 侧本来就有
   `YX_PPT_BATCH_DISABLE_DISK_GUARD` 关掉同一道守卫，A5 无开关属生产侧另一工作包）。
2. **LiteLLM 替身不等于 LiteLLM**：shim 逐字执行真实钩子的三段（pre/post/failure），
   但不模拟 LiteLLM 的密钥签发、模型路由回退、`async_post_call_streaming_hook` 等其余机制。
   文本路径的信任边界是「钩子逻辑正确执行 + 钩子拿到了正确的请求数据」，
   不包含「LiteLLM 一定调用了钩子」——后者由 LiteLLM 框架保证，超出本门禁范围。
3. **预算替身是契约回放**：spawner 的真实 PG 记账逻辑由 spawner 自己的测试覆盖；
   门禁断言的是「网关侧确实发起了正确金额、正确幂等键的 reserve 与 settle」。

## 证据断言（assert-evidence.mjs）

每条路径都要求「预留+结算」两段证据，且预留必须先于结算：

- **text**：预算 journal 中该请求号（`gateway:{reqId}:{model}`）的 reserve（金额 5 积分）
  与同 id 的 settle，reserve 在前。
- **image**：钩子 reserve（12×n）；配额幂等哈希在**上游被挂起期间**已是 `state=reserved`
  （建设性证明：预留发生在上游响应之前）；完成后 `committed` 且 actual=2；
  积分流里有 idem 摘要、count、model、密钥哈希全部对得上的事件。
- **a5**：HTTP 200 + `x-yx-a5-metered: 1` 头 + 钩子 reserve + 配额证据（count 1）+
  回执证据（Redis 回执键为 64 位摘要、`{id}.png` 与 `{id}.claim` 落盘）。
- **ppt**：HTTP 200 + `x-yx-ppt-metered: 1` 头 + 钩子 reserve + 配额证据 + 回执证据。

「上游挂起期间读快照」是关键设计：它把「先预留后放行」从时序推测变成直接证据。

## 配套测试

`services/gateway-front/test/billing-evidence.test.mjs` 钉死配置/接线层的事故形态：
裸接线 validate 放行且 HTTP 200 照常、流名写错时事件照常发出只是落错流、
compose 里 gateway-front 与 spawner 的流名契约一致。需要 Redis 的用例走
`YX_TEST_REDIS_URL` 门控。

## 已知边界（门禁覆盖不到的事）

- LiteLLM 是否真的按配置挂载钩子（框架行为，且生产 LiteLLM 是 python 依赖，
  门禁用替身加载同一份钩子文件，文件内容级保真但框架行为不保真）。
- spawner 消费积分流后的入账逻辑（由 spawner 自己的测试覆盖）。
- 按金额的正确性：门禁断言 reserve/settle 的**存在性与配对性**；金额只在有把握的
  地方钉死（文本 reserve=5、生图/PPT reserve=12×n），A5 的 reserve 金额、四路 settle
  的实际结算金额未逐一断言——定价表本身是否合理更是运营决策，不在门禁范围。
- CI 接入尚未做：依赖 python3 + Redis 服务，接入时参考本 README 的运行段。
