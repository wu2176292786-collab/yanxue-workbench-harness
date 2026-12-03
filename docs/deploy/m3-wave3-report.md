# M3 第三波报告：实例反向代理（TASK-3.4）

> 日期：2026-12-03｜分支：`task/m3-spawner`｜工作目录：`services/spawner/`
> 范围：HTTP + WebSocket 透明代理、服务端代认证、双实例隔离、SSE 流式、断线恢复、D13 长跑。
> 约束遵守：未调用任何真实付费 API（虚拟密钥固定 `mock`，长跑全程无模型请求）；未改 `upstream/`；未占用宿主机 3180/8896。
> 验证：`tsc --noEmit` 通过；含数据库全量测试 77 个（76 通过、1 个真实 Docker 用例默认跳过）；代理集成测试 6/6；D13 见 §5。

---

## 1. 交付清单

| 交付物 | 位置 | 说明 |
|---|---|---|
| 反向代理 | `src/proxy/instance-proxy.ts` | 按公开 authority 找实例并校验归属；HTTP/WS 双向转发；流式不缓冲 |
| 代认证 | `health.ts` `establishApiSession` + `manager.issueApiCookie` | secret 文件读 token → 服务端 `/connect?interactions=answer` 换 Cookie → 注入上游 |
| 公开 authority | `config.ts` `YX_INSTANCE_PUBLIC_PORT`；`manager.publicAuthority` | 非 443 本地端口时 Host/Origin/Cookie 一致；环境变量仍用纯 host |
| 跨子域会话 | `YX_SESSION_COOKIE_DOMAIN`；`cookies.ts` `Domain=` | 生产父域共享登录态；本地默认 host-only |
| 长连接保护 | `manager.beginConnection/endConnection`；`sweepIdle` 跳过 | WS/SSE 存活期间禁止闲置停机 |
| 断线恢复 | 上游 401 重换会话重试；`resolveInstance` 自动 `ensure` | 实例重启后下一次请求自动重建并换新 Cookie |
| 代理装配 | `http/app.ts`、`index.ts` | `server.on("upgrade")` 与请求分发前置；实例域名不进入 Spawner 路由 |
| 测试替身扩展 | `test/helpers/fake-runtime.mjs` | 真实 HTTP + WebSocket + SSE；`/connect` 每次发新 v2 Cookie；Host/Origin 校验 |
| 集成测试 | `test/proxy.test.mjs` | 页面代认证/Cookie 剥离、双实例隔离、SSE 时序、每 WS 独立 Cookie、重启恢复 |
| D13 长跑脚本 | `scripts/d13-longrun.mjs` | 31 分钟真实计时；契约替身 WS+SSE、真实 M1 容器 WS；输出 JSON 证据 |
| 文档 | `.env.example`、`README.md` | 新变量、代理行为、本地泛解析差异、长跑命令 |

---

## 2. 契约落实对照（v0.2）

| 契约要求 | 实现 | 证据 |
|---|---|---|
| 浏览器永不接触 Harness Cookie | 上游请求删除浏览器 `Cookie`，只注入服务端换取的 Cookie；响应删除 `Set-Cookie` | 集成测试断言注入页面 Cookie、响应无 `set-cookie`、Spawner 会话值未进入实例 |
| 页面 Cookie（v1） | 健康检查阶段换取并存内存；HTTP 转发注入 | proxy 测试第 1 条 |
| 每 WS 独立 API Cookie（v2） | 每次升级调用 `/connect?token=…&interactions=answer`；不缓存、不复用 | 两条 WS → 上游 `apiCookies=2`、`/connect` 调用 2 次 |
| 一个 v2 Cookie 一条 Socket | 代理从不复用；断线重连重新 `/connect` | 同上 |
| Host/Origin = 公开 authority | `requestHeaders` 强制 Host；Origin 必须匹配；上游 421/403 路径有测试 | 隔离测试与替身 Host 校验 |
| 仅本人实例 | `resolveInstance` 比较 `instances.user_id` | 用 Alice 会话访问 Bob 域名 → `403` |
| 未登录回登录页 | 实例子域无会话 → `303 /login` | proxy 测试 |
| SSE/chunked 不缓冲 | `flushHeaders` + `pipe`；不压缩、无总时长限制 | 4 事件逐条到达（≈120ms 间隔），非整包 |
| WS 长连接 | 原始 upgrade 转发，双向 pipe；连接计数阻止回收 | D13（§5） |
| token/Cookie 不落日志/DB | 仅 `RuntimeSession` 内存；日志只记实例 ID/路径/错误类型 | 代码审查；测试无 token 断言 |
| 断线重连 | 上游 401 → 重读 secret 文件换会话 → 重试一次；实例停止 → 自动 ensure | proxy 测试「stopped instance restarted」 |
| 地址获取可替换（D12） | 沿用 `EndpointResolver`；代理只消费 `manager` 给出的 endpoint | 未改 D12 接口 |

---

## 3. 双实例隔离矩阵（实测）

同一 PostgreSQL、同一 Spawner 进程、两个真实注册用户；Host 与 Cookie 交叉组合：

| 请求方会话 | 请求 Host | 结果 | 说明 |
|---|---|---|---|
| Alice | Alice 的 `i-*.instances.localhost:<port>` | `200` + Alice 实例页 | 正常 |
| Bob | Bob 的 authority | `200` + Bob 实例页 | 正常 |
| Alice | Bob 的 authority | `403` | 归属校验拒绝，响应不含 Bob 实例 ID |
| Alice 的会话 | Bob 的 authority，WebSocket 升级 | `403` | WS 路径同样做归属校验，不复用他人实例 |
| 无会话 | Alice 的 authority | `303 /login` | 不泄露实例信息 |
| 无会话 | Bob 的 authority | `303 /login` | 同上 |

Cookie 侧：Alice 请求中只出现服务端注入的 Harness 页面 Cookie；Alice 的
`yx_session` 值未出现在上游请求头；上游 `Set-Cookie` 未回传给浏览器。
同一实例先后建立的两条 WebSocket 分别拿到不同 v2 Cookie，上游计数为 2
（每条连接单独 `/connect`，不复用旧槽位）。

---

## 4. 本地泛解析与生产差异（如实记录）

- 本机（macOS 25.6）系统 resolver 把任意 `*.localhost` 解析到 `::1` 和
  `127.0.0.1`。实测（2026-12-03）：

  ```text
  $ dscacheutil -q host -a name i-abc123.instances.localhost
  name: localhost / ipv6_address: ::1 / ip_address: 127.0.0.1
  $ node -e "dns.lookup('i-abc123.instances.localhost',{all:true},…)"
  [{"address":"::1","family":6},{"address":"127.0.0.1","family":4}]
  $ grep -c instances.localhost /etc/hosts
  0
  ```

  因此本地直接用 `YX_INSTANCE_DOMAIN=instances.localhost`，**没有改 `/etc/hosts`**。
- `/etc/hosts` 不支持 `*` 通配；若换到不支持 `*.localhost` 的系统，需要
  逐条写 hosts（不可扩展）或使用 nip.io 类方案。nip.io 需要真实 DNS 查询，
  与外网可用性耦合，本波未采用。
- 生产差异：
  1. 生产用真实泛解析 DNS（如 `*.instances.example.com`）+ Caddy 终止 TLS；
     本机没有 TLS，`YX_COOKIE_SECURE=false`，且 authority 带端口。
  2. 生产 Spawner 在 443 后面，`YX_INSTANCE_PUBLIC_PORT` 留空；
     本地必须显式设为 Spawner 端口，否则 Host 无端口而 Cookie 名/Origin 期望有端口。
  3. 生产用 `YX_SESSION_COOKIE_DOMAIN=example.com` 让浏览器把登录态带到子域；
     本地未设置父域时是 host-only Cookie，集成测试通过手工携带 `yx_session`
     验证代理逻辑。**浏览器零配置 E2E 未在本地完成**（见 §6）。
  4. Caddy 还需转发 `Upgrade`/`Connection` 并关闭响应缓冲；本波代理自身已验证
     不缓冲，Caddy 配置不在本仓库范围内。

---

## 5. D13 硬验收：31 分钟 WS + SSE

脚本：`scripts/d13-longrun.mjs`，默认 `D13_DURATION_SECONDS=1860`（31 分钟），
真实计时，不用 sleep 伪造。三条连接同时进行：

1. **契约替身 WS**：经代理升级，每 10 秒客户端 ping，替身每 2 秒文本心跳；
2. **契约替身 SSE**：经代理 `GET /events?interval=1000`，记录每个事件的到达毫秒；
3. **真实 M1 容器 WS**：真实 Docker `yx-harness:m1`，经代理 `/connect` 换 v2
   Cookie 后升级 `/api/remote.mux`，每 15 秒 ping，并自动回 dsh 的服务端 ping
   （dsh 默认约 2 秒心跳，连续丢失会 terminate；首轮冒烟在 6 秒被断开，补上
   pong 后稳定——这条差异本身就是真实容器测试的价值）。

证据文件：`services/spawner/docs/deploy/evidence/d13-<timestamp>.json`。

**运行记录**：2026-12-03T19:46:21Z → 20:17:23Z，实际 1861.6 秒（31 分 1.6 秒），
三条连接均全程在线，`verdict.d13Passed = true`。

| 连接 | 结果 | 关键数字 |
|---|---|---|
| 契约替身 WS（经代理） | 通过 | 在线 1861.5s；186 次客户端 ping / 186 次 pong；替身文本心跳 930 帧；无 close/error |
| 契约替身 SSE（经代理） | 通过 | 1859 个事件；覆盖 1860.3s；间隔 min 994ms / p50 1001ms / p95 1003ms / p99 1006ms / max 1015ms；`bufferedBurst=0` |
| 真实 M1 容器 WS（经代理） | 通过 | 在线 1860.0s；123 次客户端 ping / 123 次 pong；回应 dsh 服务端 ping 927 次（约 2s 一次）；无 close/error |

判据：

- SSE 未缓冲：`p99` 间隔 1006ms，与 1000ms 发送周期一致；不存在「整段攒完再发」
  的突发（`bufferedBurst=0`），且流持续到第 31 分钟。
- WS 稳定：两条 WS 都跑满 31 分钟且无关闭；客户端 ping 全部得到 pong；
  真实 dsh 的 927 次服务端 ping 全部被回应，未触发失联 terminate。
- 真实容器段不是替身：`yx-harness:m1` 由 DockerRuntime 真实创建，经代理完成
  `/connect` 换 v2 Cookie 与 `/api/remote.mux` 升级。

**首轮冒烟的失败与修正（如实记录）**：45 秒试跑时真实 dsh 在 101 后约 6 秒
断开。原因是 dsh 约每 2 秒发送 WebSocket ping，连续丢失会 terminate；最初的
原始客户端只处理 text/pong，没有回 pong。补上「收到 ping 立即回 pong」后，
45 秒与 31 分钟均稳定。这不是代理的问题，但说明自研客户端接入 dsh 必须实现
传输层 pong。

---

## 6. 真实 / mock 边界与未覆盖项

| 部分 | 验证方式 | 真实性 |
|---|---|---|
| 代理 HTTP/WS/SSE 传输、Cookie 注入与剥离、隔离、恢复 | 真实 PostgreSQL + 真实 Spawner HTTP 服务 + 契约替身 | 传输真实；实例为替身 |
| 真实 Harness 页面/API Cookie 交换、`/api/remote.mux` 升级与 31 分钟保活 | 真实 `yx-harness:m1` 容器 + 真实 Docker | **真实** |
| 真实 Harness 的 SSE 端点 | 未找到稳定、无需触发模型调用的 SSE 路径，SSE 用替身验证 | **替身**（代理逻辑相同） |
| 浏览器端完整 E2E（真实浏览器登录→子域→WS UI） | 未做 | **未覆盖**；需要父域 Cookie 或本地 hosts 逐条映射 |
| HTTPS / Caddy / 生产泛解析 | 未做 | **未覆盖**，方案见 §4 |
| 真实付费模型调用 | 全程未触发；虚拟密钥为 mock | **未发生** |

---

## 7. 已知限制与后续建议

1. 本地浏览器若要从 `127.0.0.1:<port>` 登录后自动带会话到
   `i-*.instances.localhost:<port>`，需要 `YX_SESSION_COOKIE_DOMAIN=localhost`
   （浏览器对 `localhost` 的 Domain 语义各版本不一致）或逐条 hosts；本波用
   手工 Cookie 验证代理，不把本地浏览器行为当成生产结论。
2. `YX_INSTANCE_PUBLIC_PORT` 与 Spawner 监听端口必须一致；换端口要同时改。
3. 代理未实现请求体大小上限与速率限制，依赖 Spawner/Caddy 层；后续管理页波次可补。
4. WS 上游返回非 101 时按状态码透传；若上游 409（Cookie 复用）出现，说明
   代理缓存了 v2 Cookie——当前实现不会发生，测试覆盖了每次 `/connect`。
5. dsh 的 WS 心跳要求客户端回 pong；真实浏览器/ws 客户端会自动回，自研客户端需显式处理。

---

## 8. 验证命令与结果

```text
$ cd services/spawner && npx tsc -p tsconfig.json --noEmit
（无输出，退出码 0）

$ YX_TEST_DATABASE_URL='postgres://…/yx_spawner' npm test
tests 77｜pass 76｜fail 0｜skipped 1（真实 Docker opt-in）
其中 test/proxy.test.mjs：6/6 通过（含双实例隔离、SSE 时序、每 WS 独立 Cookie、重启后 WS 重连）

$ D13_DURATION_SECONDS=1860 … node scripts/d13-longrun.mjs
（结果见 §5 与证据 JSON）
```
