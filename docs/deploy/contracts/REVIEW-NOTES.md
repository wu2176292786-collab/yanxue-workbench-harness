# 契约评审备稿（v0.2）

> 面向：主控 Devin｜产出：TASK-0.2 契约终稿化｜日期：2026-12-03
> 评审对象：[spawner-instance.md](spawner-instance.md)、[instance-gateway.md](instance-gateway.md)、[instance-backend.md](instance-backend.md)
> 用法：第 1 节是「契约 vs 实测」速查；第 2 节是需要主控拍板的决策；第 3 节是已解决项；第 4 节是仍未验证、不能当成已解决的风险。

---

## 0. 材料与前置条件

### 0.1 本次使用的实测材料

| 材料 | 位置 | 状态 | 本契约用到的部分 |
|---|---|---|---|
| SPIKE-02 Harness 认证 | `docs/deploy/spike-02-report.md` + `spike-02-demo/` | ✅ 已实测（HTTP/WS） | token 不可固定、HMAC Cookie、方式 B、authority 隔离、WS 生命周期 |
| SPIKE-01 精简 profile | `docs/deploy/spike-01-report.md`（分支 `task/spike-01`） | ✅ 已实测（macOS） | study-lite 裁剪清单、内存 129.3/155.0/261.6 MB |
| SPIKE-04 LiteLLM | `docs/deploy/spike-04-report.md`（容器实测版在分支 `task/spike-04b`） | ✅ 容器 7/7 通过；主分支上的报告仍是「配置/源码级」旧版 | 文本/生图路由、edits 路由修正、RPM 429、预算 422、按张数不支持 |
| DEPLOY-RESUME | `DEPLOY-RESUME.md` §2/§3 | ✅ | SPIKE-02/04 的关键结论 |
| SPIKE-03 gVisor | `docs/deploy/spike-03/` | ⚠️ **无结论** | `hostname -i`、Linux/gVisor 内存与进程行为仍未验证 |

### 0.2 评审前必须处理的前置项

| 编号 | 事项 | 影响 |
|---|---|---|
| P1 | 把 `task/spike-01` 的 `docs/deploy/spike-01-report.md`、`task/spike-04b` 的容器实测版 `spike-04-report.md` 合入评审分支 | 否则 v0.2 契约里的实测引用在 main 上指向旧版或不存在，评审无法核证 |
| P2 | SPIKE-03 仍未完成 | 契约里 `--host "$(hostname -i ...)"`、gVisor 内存、`node-pty`/`bwrap` 都还是假设，不能按「已解决」评审 |
| P3 | 真实 MiniMax/生图 provider 未联调（zero-cost 红线） | 模型 ID、计价、`image[]` 兼容性都只能由 M2 首联确认，本稿不把它们写成事实 |

---

## 1. 契约与实测结论对照（速查）

| # | 主题 | v0.1 写法 | 实测结论 | v0.2 处理 | 出处 |
|---|---|---|---|---|---|
| 1 | launch token 能否固定 | 「SPIKE-02 未定」 | **不能**：无 env/CLI/profile 入口，每进程 `randomBytes(32)`；同一 `DSH_HOME` 重启值不同 | 改为确定结论；只能捕获 | SPIKE-02 §1 |
| 2 | 认证方式 | 已知是 Cookie，但未说明 Bearer 无效 | `?token=` 只在交换端点有效；之后 HTTP+WS 都只认 HMAC 签名 Cookie；Bearer/`X-Auth-Token` 均 401 | §8.1 表补实测行 | SPIKE-02 §2 |
| 3 | 代理代认证 | 设计为「改写 Host 为容器 IP」 | 实测走通的是「保留公开 authority + 服务端注入 Cookie」（方式 B） | 默认方案改为方式 B；Host 改写降为未实测替代方案 | SPIKE-02 §3 |
| 4 | 多实例隔离 | 未明确 | Cookie 名只按 authority 派生、`Path=/`；路径前缀剥离被否决 | 新增硬约束：每实例一个子域名 | SPIKE-02 总结论 4 |
| 5 | 健康检查 | liveness `GET /connect` 401 + `text/plain` + 固定 body | `GET /` 无凭据 401，返回登录/配对页，body/content-type 不固定 | 改用 `GET /`，不要求 body/type | SPIKE-02 验证矩阵 |
| 6 | 实例重启后的 Cookie | 「旧页面 Cookie 可能可用，但不要依赖」 | 签名密钥持久化在 `.credentials.yaml`，重启后旧 Cookie 实测仍 200 | 改为「确实可复用，但统一重新交换」 | SPIKE-02 §1 |
| 7 | WS 重连 | 源码推断 | Socket 关闭撤销 v2 凭据；launch token 进程内持续有效 | 确认，每次重连重新 `/connect` | SPIKE-02 §2 |
| 8 | `/v1/images/edits` 路由 | 「pass-through 或适配器」 | **pass-through 不可用**（路径被原生路由占用）；`mode: image_edit` 原生路由可透传 multipart | 改写 §3.4 与 GW-2 | SPIKE-04 逐项证据 3 |
| 9 | 生图编辑字段 | 要求上游接受 `image`/`image[]` | LiteLLM 把单图 `image` **改写为 `image[]`**，文件改名 `image.png` | 标为上游兼容风险，M2 首联必测 | SPIKE-04 逐项证据 3 |
| 10 | 预算超限状态码 | `402` | 原生 **422** + `budget_exceeded` | 改为 422 | SPIKE-04 逐项证据 4 |
| 11 | RPM 超限 | `429` | 原生 429 + `throttling_error` | 维持 429，补原生形状 | SPIKE-04 逐项证据 4 |
| 12 | 按张数限额 | 「不原生支持，需 hook」 | 容器实测仍未覆盖；结论维持 | 维持，补「不得用 RPM 代替」 | SPIKE-04 逐项证据 5 |
| 13 | 模型计价 | 未强调 | 未显式配 `input/output_cost_per_token` 时 spend 按 0，`max_budget` 永不触发 | §2 新增硬要求 | SPIKE-04 逐项证据 4 |
| 14 | 实例内存 | 188MB 闲置 / 351MB 峰值（DEPLOY-PLAN） | study-lite 稳态 155.0MB、峰值 261.6MB（macOS footprint） | 写入 §1.1，768MB/40–50 标为待验证容量假设 | SPIKE-01 §3 |
| 15 | 租户 JWT | JWT HS256 | spike 未涉及；SPIKE-02 的 HMAC Cookie 是 Harness 内部认证 | 方案不变，补「两套凭据不得混用」 | SPIKE-02 + 核对 |

---

## 2. 需要主控拍板的决策项

### D1. 实例公开 authority：保留公开 Host，还是改写为容器 IP？

- **契约现在怎么写**：[spawner-instance.md](spawner-instance.md) §3、§8.3、§10 默认采用「保留公开 authority（SPIKE-02 方式 B）」；「Host/Origin 改写为容器 IP」保留为替代方案，明确标注未实测。
- **依据**：SPIKE-02 只端到端验证了公开 authority 路径（HTTP 200、WS 101）；Host 改写仅源码可通（围栏接受监听绑定地址）。
- **需要拍板/质疑**：
  1. 是否接受默认方案带来的运维成本：每实例一个可解析子域名、`--trusted-host` 精确配置、Caddy 需按子域名转发。
  2. 是否要求 M3 同时补测 Host 改写变体，作为降级路径。
- **建议（非结论）**：接受方式 B 为默认；Host 改写不进入 M3 主线，只作为故障备选。

### D2. 每实例一个子域名：DNS 与证书怎么做？

- **契约现在怎么写**：[spawner-instance.md](spawner-instance.md) §3 硬性约束 4、§8.3 要求每实例独立 authority，禁止共享域名 + 路径隔离。
- **依据**：SPIKE-02 明确 Cookie 名只按 authority 派生、`Path=/`，路径隔离会互相覆盖；路径前缀剥离被否决。
- **需要拍板/质疑**：
  1. 泛解析 `*.i.<domain>` 是否可用；Caddy 用通配证书还是 on-demand TLS。
  2. 实例域名是否要可预测（`i-<tenant>`）还是随机（`i-<random>`）。契约只要求唯一，不规定形态。
- **建议（非结论）**：随机子域名 + 泛解析；具体证书方案由 M7 基础设施定，但 M1 联调前必须有一个可用形态。

### D3. token 获取落点：stdout 捕获，还是 entrypoint secret 文件？

- **契约现在怎么写**：[spawner-instance.md](spawner-instance.md) §8.2 基线是捕获 stdout 入口 URL；§8.4 S2-2 把「entrypoint 写 secret 文件/fd 并遮罩 stdout」列为推荐实现，尚未定选型。
- **依据**：SPIKE-02 实测 token 不可固定，只能从启动输出获得；`$DSH_HOME/logs/` 启动报告的格式与权限未验证。
- **需要拍板/质疑**：
  1. 当前实现选 stdout 捕获（简单、但 token 会经过容器日志管道）还是 secret 文件（更安全、需要 entrypoint 与 Spawner 约定路径/权限）。
  2. 是否向上游 dsh 提需求（`--auth-token` 或机器可读 token 输出）；若提，排期是否阻塞 M1。
- **建议（非结论）**：M1 先用 stdout 捕获打通，同时把 secret 文件作为 TASK-1.2 的必做项；上游需求独立推进，不阻塞。

### D4. 网关错误是否强制规范化为 `[YX:<code>]` 信封？

- **契约现在怎么写**：[instance-gateway.md](instance-gateway.md) §6.1 要求所有非 2xx 返回 `yanxue_gateway_error` + `[YX:<code>]`；§6.4 记录 LiteLLM 原生形状（422 `budget_exceeded`、429 `throttling_error`、400 invalid model），并注明需要一层规范化，具体钩子能力未实测。
- **依据**：SPIKE-04 容器实测的原生错误不带 `[YX:]`，也不使用本契约外壳；`dsh-image-gen` 只把响应体拼进 `Error.message`。
- **需要拍板/质疑**：
  1. 是否值得为错误信封增加一层自定义服务/钩子（工作量、故障面、升级兼容）。
  2. 若不做规范化，前端是否接受同时兼容 LiteLLM 原生 `type`（`budget_exceeded`/`throttling_error`）与契约 code，并把 402 的旧映射删掉。
  3. LiteLLM 是否提供稳定的失败钩子（`async_post_call_failure_hook` 等）——**未实测，需 M2 先验证能力再定实现**。
- **建议（非结论）**：保留 `[YX:]` 作为对外契约；实现上优先验证 LiteLLM 失败钩子，钩子不够再加薄适配器。若两条路都不可行，再把契约降级为「原生形状 + 前端兼容」，不要默默实现一半。

### D5. 预算与配额的 HTTP 状态码

- **契约现在怎么写**：[instance-gateway.md](instance-gateway.md) §6.2：`budget_exhausted` = **422**、`global_budget_exhausted` = **422**、`rate_limited` = **429**、`image_quota_exhausted` = **402**（自定义）。
- **依据**：SPIKE-04 实测预算 422、RPM 429；生图张数是自定义前置配额，没有原生状态码可对齐。
- **需要拍板/质疑**：
  1. `image_quota_exhausted` 是否也统一为 422，还是保留 402（语义更接近「需要付费/配额」）。
  2. 前端按状态码兜底时，422 同时可能是 `content_policy` 与 `budget_exhausted`；是否接受「422 必须读 code」的约束。
- **建议（非结论）**：预算类统一 422；生图张数也建议 422，减少前端分支；若产品更希望 402，则必须在文案与监控上单独标注。

### D6. 生图编辑的上游字段 `image[]` 与 provider 选择

- **契约现在怎么写**：[instance-gateway.md](instance-gateway.md) §3.4：必须用 `mode: image_edit` 原生路由；上游必须接受 `image[]`；若只认 `image`，需适配层或换 provider。**[待验证]**
- **依据**：SPIKE-04 实测 LiteLLM 改写字段名与文件名；真实 provider（合同白名单里的 `gpt-image-2.6-*`）未联调。
- **需要拍板/质疑**：
  1. M2 首联用哪个真实生图 provider；是否先做一次只读/最小费用验证。
  2. 若 provider 不接受 `image[]`，适配层放在网关内还是 LiteLLM 与 provider 之间；谁负责。
- **建议（非结论）**：把「provider 接受 `image[]`」列为 M2 的准入条件；不接受就换 provider，不在网关里做字段名 hack。

### D7. 按张数配额与每日自然日窗口放在哪

- **契约现在怎么写**：[instance-gateway.md](instance-gateway.md) §7.3 要求 Redis Lua 原子预扣/结算、失败释放、结果未知保守保留；§7.1 要求固定检查顺序；但实现位置（LiteLLM custom hook vs 前置 quota service）未定。
- **依据**：SPIKE-04 确认 LiteLLM 没有「成功生成图片张数」维度；`budget_duration` 是滚动窗口，TBD-1 要求 Asia/Shanghai 自然日。
- **需要拍板/质疑**：
  1. 配额与自然日窗口是否合并到一个前置 quota service（可以同时解决两件事），还是分别用 hook。
  2. 该服务是否需要代理全部图片流量（影响延迟与单点）；文本是否继续直连 LiteLLM。
  3. 「结果未知」的预扣保留与对账由谁执行（TASK-2.5 / TASK-5.3）。
- **建议（非结论）**：优先「前置 quota service 只代理图片路由」：可同时做张数、自然日、幂等，且不碰 LiteLLM 内部实现；文本继续走 LiteLLM 原生预算/RPM。

### D8. 预算币种与汇率

- **契约现在怎么写**：[instance-gateway.md](instance-gateway.md) §2 默认日预算「¥5/自然日，按网关成本价计」；LiteLLM 的 `max_budget` 与 `input/output_cost_per_token` 按美元成本口径累计（LiteLLM 计价字段惯例，容器实测未涉及币种）。
- **依据**：TBD-1 是人民币口径；SPIKE-04 只验证了 `max_budget` 能触发，没有涉及币种换算。契约没有定义汇率来源与刷新频率。
- **需要拍板/质疑**：
  1. 用固定汇率（写死配置）还是定期拉取；汇率变动时已用额度如何重算。
  2. 生图按张计价与按 token 计价如何合并到同一预算账本；失败/编辑如何计。
- **建议（非结论）**：先固定一个运营确认的汇率并写进配置，日预算由「¥5 × 汇率」换算；把「汇率变更」作为配置项而非代码。**这是契约当前的真实缺口，不能假设 LiteLLM 会自动按人民币扣。**

### D9. 生产 LiteLLM 镜像策略

- **契约现在怎么写**：契约未规定镜像来源；SPIKE-04 记录官方 `ghcr.io/berriai/litellm:main-stable` 在本机多次 EOF，验证用 PyPI 同版本 1.112.1 自建镜像完成。
- **依据**：SPIKE-04 镜像获取记录；自建镜像补齐了 `extra_proxy`、`prisma generate`、`libatomic1` 等，**不是官方镜像**。
- **需要拍板/质疑**：
  1. 生产用官方镜像（需海外/云上构建环境）还是维护自建 Dockerfile。
  2. 若自建，谁维护、如何跟版本、如何做漏洞扫描。
- **建议（非结论）**：生产优先官方镜像，在能拉取的环境构建后推到私有 registry；自建镜像只作为离线兜底，不直接上生产。

### D10. 内存上限 768MB 与 40–50 常驻是否维持为初始假设

- **契约现在怎么写**：[spawner-instance.md](spawner-instance.md) §1.1、§9.3：768MB 上限、40–50 常驻标注为容量假设，M6 实测后调整。
- **依据**：SPIKE-01 macOS 实测 study-lite 稳态 155.0MB、峰值 261.6MB；Linux/gVisor 额外开销、长会话增长未测；40–50 依赖内存超卖。
- **需要拍板/质疑**：
  1. 是否接受 768MB 作为初始 limit（相对峰值 262MB 有约 3 倍余量，但长会话未知）。
  2. 40–50 是否作为 M6 的目标而不是承诺；若 M6 只能到 20–30，产品是否接受。
- **建议（非结论）**：维持 768MB 作为安全上限；对外容量承诺等 M6，不把 40–50 写进 SLA。

### D11. study-lite 裁剪掉的产品面是否可接受

- **契约现在怎么写**：[spawner-instance.md](spawner-instance.md) §1.1 引用 SPIKE-01；契约本身不重复 54 行清单，但安全前提依赖「无 shell/终端/文件工具」。
- **依据**：SPIKE-01 关闭了插件管理、MCP、Schedule、子代理/Workflow、终端、Office Kit、OTel、推荐/反馈、额外预设；保留研学 4 插件、生图、模型路由、会话、web 工具。
- **需要拍板/质疑**：
  1. 用户实例里「不能自助装插件/看插件页」是否产品可接受。
  2. 关闭 `office-kit` 后，右侧文档预览是否仍满足手册场景；SPIKE-01 建议 TASK-1.1 用 DOCX/PDF 实测，未做。
  3. 关闭 OTel 后，运维指标怎么补（契约说另接，但没有方案）。
- **建议（非结论）**：接受裁剪作为 M1 基线；把「Office 预览回归」列为 TASK-1.1 的验收项；运维指标独立排期。

### D12. SPIKE-03 未完成，M1 是否可以先开工

- **契约现在怎么写**：[spawner-instance.md](spawner-instance.md) §3 用 `hostname -i` 取容器 IP；§13 S1-1 仍待 SPIKE-03；§1.1 的 Linux/gVisor 内存也未测。
- **依据**：SPIKE-03 无结论（worker 在搭 VM 时被暂停）。
- **需要拍板/质疑**：
  1. 接受「M1 先在普通 Docker 上跑通，gVisor 加固与 `hostname -i` 验证延后到云服务器」吗。
  2. 若 gVisor 下 `hostname -i` 不可用，是否有备选（注入 `YX_INSTANCE_IP`、读容器网络配置）。
- **建议（非结论）**：M1 先按普通 Docker 联调，但 entrypoint 必须把「IP 获取」做成可替换函数；SPIKE-03 改为云上实测，不作为 M1 阻塞项。

### D13. 30 分钟长连接与 SSE 未实测，是否接受作为 M3 验收门

- **契约现在怎么写**：[spawner-instance.md](spawner-instance.md) §10.1 要求 WS 保持 30 分钟以上稳定；§8.4 S2-4/S2-5 标注未测。
- **依据**：SPIKE-02 只验证了握手 101，未做长连接与 SSE。
- **需要拍板/质疑**：是否允许 M3 上线前只做短连接验证；若不允许，需要谁提供测试环境与时长。
- **建议（非结论）**：把「30 分钟 WS + SSE 不缓冲」列为 M3 退出条件，不能只凭握手通过。

### D14. 模型白名单与真实模型 ID/计价

- **契约现在怎么写**：[instance-gateway.md](instance-gateway.md) §5.1 列出 `MiniMax-M3.1-Flash` / `M3` / `M2.7` / `M2.7-highspeed`；SPIKE-04 的 `MiniMax-Text-01` 只是样例。
- **依据**：这些 ID 来自 profile 配置，不是上游实测；计价也未确认。若 ID 配错，网关白名单与预算都会失效。
- **需要拍板/质疑**：
  1. M2 前由谁向项目方/上游确认可用模型 ID 与单价。
  2. 生图模型 `gpt-image-2.6-flare` / `sunburst` 的实际上游名与计价。
- **建议（非结论）**：把「模型 ID + 单价表」作为 M2 的输入清单，由项目方确认；契约不擅自改 ID。

### D15. 生图张数的失败语义与部分成功结算（与 D5/D7 关联）

- **契约现在怎么写**：[instance-gateway.md](instance-gateway.md) §7.3：预扣、按 `data.length` 结算、明确失败释放、结果未知保守保留、不自动重试。
- **依据**：SPIKE-04 没有覆盖失败/超时/部分成功的计费；按张数本身是自定义实现。
- **需要拍板/质疑**：上游「200 但返回空 data」算成功还是失败；部分成功（n=2 只回 1 张）如何结算；这些直接决定用户投诉时的口径。
- **建议（非结论）**：契约先按「实际返回张数结算、空 data 视为上游错误不扣张数、结果未知保留」执行，M2 用真实 provider 验证后再定稿。

---

## 3. 已由实测解决、评审时只需确认的项

| 编号 | 结论 | 评审动作 |
|---|---|---|
| R1 | launch token 不可固定，只能捕获；每次重启变化 | 确认 §8.2 步骤 1 的实现约束 |
| R2 | 交换后 HTTP/WS 只认 HMAC Cookie；Bearer 无效 | 确认 §8.1 表与 §10 代理规则 |
| R3 | 方式 B（服务端换 Cookie 注入）已实测 | 确认 §8.3 默认方案 |
| R4 | 多实例必须独立 authority | 确认 §3 硬约束 4 |
| R5 | WS 关闭撤销 API 凭据；launch token 仍有效 | 确认 §8.2 第 5 步 |
| R6 | 签名密钥持久化，旧 Cookie 重启后仍有效 | 确认 §5、§8.2 第 6 步的「不依赖但可用」表述 |
| R7 | 健康检查用 `GET /` 401，body/type 不固定 | 确认 §7.1 |
| R8 | `/v1/images/edits` 不能用 pass-through，改用 `mode: image_edit` | 确认 §3.4 与 GW-2 |
| R9 | 预算 422、RPM 429 的原生形状 | 确认 §6.2/§6.4 |
| R10 | 按张数限额非原生支持 | 确认 §7.3 的 quota service 方案 |
| R11 | study-lite 内存稳态 155MB / 峰值 262MB | 确认 §1.1 的容量假设表述 |

---

## 4. 仍未验证的风险（不得当成已解决）

| 编号 | 风险 | 影响 | 验证点 |
|---|---|---|---|
| V1 | SSE / 分块代理未实测 | 长回答可能被缓冲或截断 | M3 联调（TASK-3.4） |
| V2 | WS 30 分钟稳定性未测 | 长会话断线 | M3 退出条件 |
| V3 | Linux/gVisor 内存、`hostname -i`、`node-pty`/`bwrap` 未测 | 容器启动参数与容量可能失效 | SPIKE-03（建议云上） |
| V4 | 真实 provider 是否接受 `image[]` | 生图编辑可能全失败 | M2 首联 |
| V5 | LiteLLM 官方镜像不可得 | 生产镜像供应链未定 | M2/M7 |
| V6 | 自然日窗口与人民币预算未实现 | 限额口径与 TBD-1 不一致 | TASK-2.2 / 前置 quota service |
| V7 | 模型 ID/单价未确认 | 白名单与预算可能空转 | M2 输入清单 |
| V8 | study-lite 关闭 office-kit 后文档预览未回归 | 手册场景可能降级 | TASK-1.1 |
| V9 | 长会话/多会话内存增长未测 | 768MB 上限可能不够 | M6 |
| V10 | 错误规范化层是否可行未验证 | §6.1 契约可能落不了地 | M2 先验证 LiteLLM 失败钩子 |

---

## 5. 三份契约的改动摘要

| 契约 | v0.1 → v0.2 主要改动 |
|---|---|
| [spawner-instance.md](spawner-instance.md) | 新增 §1.1 内存实测；启动参数改为每实例子域名 + `--public-url`/`--trusted-host`；健康检查改 `GET /`；token 章节按 SPIKE-02 实测重写；默认代理方案改为保留公开 authority；新增 authority 硬约束；更新待验证表 |
| [instance-gateway.md](instance-gateway.md) | 预算 402→422、RPM 429 对齐原生；新增 §6.4 原生错误映射；edits 路由改为 `mode: image_edit` 并标注 `image[]` 风险；补模型计价、响应规范化、按张数非原生支持；更新验收点 |
| [instance-backend.md](instance-backend.md) | 仅补「Harness Cookie 与租户 JWT 不得混用」的边界说明；方案与端点清单经核对无变化 |

---

## 6. 建议的评审顺序与通过条件

1. 先看第 1 节对照表，确认没有「实测结论被写反」的条目。
2. 逐条处理 D1–D15；其中 **D4（错误规范化）、D7（配额位置）、D8（币种）** 是当前契约最可能落不了地的三处，建议优先拍板。
3. 确认第 4 节的 V1–V10 都被分配了里程碑与负责人；没有验证点的风险不接受为「已解决」。
4. 通过条件建议：三份契约 v0.2 无阻塞性反对意见 + D1–D15 每项有明确结论（含「接受风险」）+ P1 的 spike 材料已合入评审分支。

> 本文件只列决策与依据，不代替契约正文；任何拍板结果应回写对应契约的「变更记录」，再进入实现。
