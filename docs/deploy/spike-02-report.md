# SPIKE-02 Harness 认证方式验证

日期：2026-12-03  
版本：`@deepseek-ai/dsh 0.2.3-alpha.3`  
范围：只使用独立实验目录 `dsh-home-spike02/`、上游端口 `3191`、代理端口 `3190`；没有改动 `3180` 生产实例，也没有改动 `dsh-home/profiles/study`。验证结束后实验进程已停止，实验 home 已清理；按下文命令可重新创建。

## 总结论

1. **launch token 不能在启动时固定指定。**源码没有 env、CLI 或 profile 配置入口；它在每个进程内用 `randomBytes(32)` 随机生成。重启同一个 `DSH_HOME` 后 token 会变化，本轮已实测确认。
2. **浏览器认证不是 Bearer token 模式。**`?token=` 只在登录交换端点被接受；交换成功后，后续 HTTP 和 WebSocket 都认 HMAC 签名的 HttpOnly Cookie。`Authorization: Bearer`、`X-Auth-Token`、普通 `token=` Cookie、`/api?token=` 都不被接受。
3. **反向代理可以代认证，WebSocket 也可通。**代理在浏览器看不到的上游请求里注入 `?token=`，上游返回 `303 ./` 和签名 Cookie；或者 Spawner 在服务端先换得 Cookie，之后所有 HTTP/WS 请求统一注入 `Cookie` 头。两种方式都成立。最小 demo 已验证第一种方式。
4. **多实例不要共用同一个公开 authority 做路径隔离。**Harness Cookie 名只按 authority（HTTP 下为 host:port）派生，`Path=/`，不含路径。同域不同路径放多个实例会互相覆盖 Cookie。生产上优先每实例一个子域名，或至少不同 authority。

## 源码结论

### 1. token 能否固定

不能。证据在 `runtime/node_modules/@deepseek-ai/dsh-host-authentication-token/lib/index.js`：

- `processLaunchToken()` 用 `randomBytes(32)` 生成 token，并只放在进程级 `WeakMap`。
- `authenticatedUrl()` 把这个 token 加到启动 URL 的 `?token=`。
- 插件配置 schema 只有 `cookieMaxAgeDays`，没有 token 字段。
- `dsh web --help` 只有 host、port、public-url、trusted-host、TLS、open 等选项，没有 token 选项。

实测：

| 项 | 结果 |
|---|---|
| 同一 `DSH_HOME` 首次启动 | 打印 43 字符 base64url token |
| 同一 `DSH_HOME` 重启后 | 仍为 43 字符，但值不同 |
| 是否每次随机 | 是 |
| 是否能固定指定 | 未发现支持 |

另一个重要事实：Cookie 签名密钥不是每次随机。`client-connection/browser-session` 的 32 字节 secret 会持久化在 `$DSH_HOME/.credentials.yaml`。因此已签发 Cookie 在 Harness 重启后仍有效；本轮用重启前 Cookie 访问重启后的实例，根页面返回 `200`。

### 2. token 和 Cookie 的传递方式

源码中的浏览器登录流程：

1. `GET /?token=<launch token>` 是唯一的浏览器 launch-token 交换入口。
2. 验证成功后返回 `303`，`location: ./`，并设置：
   - Cookie 名：`dsh-auth-<base64url(sha256(authority))>`
   - 值：`v1.<base64url(JSON payload)>.<base64url(HMAC-SHA256)>`
   - 属性：`Max-Age`、`Path=/`、`HttpOnly`、`SameSite=Strict`；只有 Harness 自己终止 TLS 时才加 `Secure`
3. 之后服务端只验这个签名 Cookie。payload 里的 `authority` 必须等于当前请求的 authority；HTTP 下 authority 是 `host:port`，HTTPS 下是 origin。
4. `/connect?token=...` 是 API client 的交换端点，会签发 version 2 的 API Cookie。浏览器 UI 不需要走这条路径。

实测矩阵：

| 请求 | 结果 |
|---|---|
| `GET /`，无凭据 | `401`（默认 web profile 会返回登录/配对页面） |
| `GET /?token=wrong` | `401` |
| `GET /?token=<valid>` | `303`，`location: ./`，设置签名 Cookie |
| 携带 minted Cookie `GET /` | `200` |
| `Authorization: Bearer <token>` | `401` |
| `X-Auth-Token: <token>` | `401` |
| `Cookie: token=<token>` | `401` |
| `GET /api/nonexistent?token=<valid>` | `401` |
| 同一个 token 重复交换 | 可以，token 在进程生命周期内不是一次性 |

WebSocket：

- 流式连接路径是 `/api/remote.mux`，注册时 `auth: "required"`。
- WebSocket upgrade 不接受 `?token=`；它和普通 `/api` 一样走 Cookie 认证。
- 浏览器 WebSocket 会自动带同源 Cookie，所以只要页面已交换成功，WS 不需要额外把 token 放到 URL。
- Host/Origin fence 会检查 `Origin` 与 `Host` 同 authority。`Origin` 不匹配返回 `403`。

### 3. 反向代理能否代认证

可以，已在本地验证两种关键事实。

#### 方式 A：代理注入根路径 token（demo 使用）

流程：

1. 浏览器访问 `http://127.0.0.1:3190/`，地址栏无 token。
2. 代理发现当前 authority 对应的 `dsh-auth-*` Cookie 不存在，把上游请求改写成 `GET http://127.0.0.1:3191/?token=<secret>`。
3. 代理必须保留浏览器原来的 `Host: 127.0.0.1:3190`，不能改成上游 `127.0.0.1:3191`。
4. Harness 按公开 authority 签发 Cookie，返回 `303 ./`。
5. 浏览器跟随到干净的 `/`，之后 HTTP 和 WS 都带 Cookie。

结果：浏览器地址栏始终是 `http://127.0.0.1:3190/`，看不到 token。

#### 方式 B：Spawner 服务端换 Cookie，再统一注入 Cookie 头（生产更推荐）

流程：

1. Spawner 启动实例并捕获启动输出里的 launch token。
2. Spawner 自己向上游发 `GET /?token=...`，但 `Host` 写公开 authority。
3. Spawner 保存返回的 `dsh-auth-*` Cookie，不让浏览器接触它。
4. 后续所有转发到上游的 HTTP 和 WebSocket upgrade，都由 Spawner 注入这个 `Cookie` 头。
5. 浏览器发来的 `dsh-auth-*` / `dsh-remote-*` Cookie 必须剥离或覆盖，防止用户伪造、串实例或污染认证头。

本轮已用公开 authority 的 Cookie 直接连上游验证：根页面 `200`，WS handshake `101`。这说明方式 B 在协议上成立。它比方式 A 更贴近“Spawner 代用户持有实例认证凭据”的目标；demo 选择方式 A 是因为代码最少。

## 最小代理 demo

文件：

- `docs/deploy/spike-02-demo/proxy.mjs`（71 行，零依赖 Node HTTP/WS 代理）
- `docs/deploy/spike-02-demo/run-demo.sh`

运行方式：

```bash
cd /Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc

# 1. 启动实验实例；不要操作 3180
DSH_HOME=$PWD/dsh-home-spike02 \
PATH="$PWD/.tools/node-v24.22.3-darwin-arm64/bin:$PATH" \
./runtime/node_modules/.bin/dsh web --host 127.0.0.1 --port 3191 --no-open \
  2>&1 | tee logs/spike-02-dsh.log

# 2. 另一个终端启动代理；脚本会从日志提取 token，
#    也可以先 export DSH_TOKEN=<token>
cd docs/deploy/spike-02-demo
./run-demo.sh

# 3. 浏览器访问
open http://127.0.0.1:3190/
```

可覆盖参数：`PROXY_PORT`、`UPSTREAM_HOST`、`UPSTREAM_PORT`、`DSH_TOKEN`、`DSH_LOG`。

demo 的一个细节不能省：浏览器 Cookie 不按端口隔离，而 Harness Cookie 名包含 authority hash。访问 `127.0.0.1:3190` 时，浏览器可能同时送来 `127.0.0.1:3191` 的 `dsh-auth-*` Cookie。demo 会计算当前公开 authority 对应的准确 Cookie 名，只在“当前 authority 的 Cookie 缺失”时注入 token；不能只检查是否存在任意 `dsh-auth-`。

## 验证记录

| 验证 | 结果 |
|---|---|
| 代理 fresh cookie jar 访问 `/` | 1 次 redirect 后 `200`，最终 URL `http://127.0.0.1:3190/`，无 token |
| 代理返回的 Set-Cookie | `dsh-auth-<hash(127.0.0.1:3190)>`，不是上游 `3191` 的 hash |
| 代理 `/api/remote.mux` 无 Cookie | `401` |
| 代理 `/api/remote.mux` + 正确 Cookie | `101 Switching Protocols` |
| 代理 `/api/remote.mux` + 正确 Cookie + `Origin: http://127.0.0.1:3190` | `101 Switching Protocols` |
| 同上但 `Origin: http://evil.example` | `403` |
| headless Chromium 访问代理 | DOM title 为 `DeepSeek Harness`，包含 `New task`，不包含 `Connect to this Host` |
| 只带上游 authority Cookie 访问代理根路径 | 代理仍注入 token，返回 `303`，说明 authority 检测正确 |
| 自签 v1 Cookie（用实验 `$DSH_HOME` 的持久 secret）直连上游 | 根页面 `200`，WS `101` |

## 对 Spawner 设计的建议

### 启动与 token 注入点

推荐启动形态：

```bash
dsh web \
  --host 127.0.0.1 \
  --port <instance-internal-port> \
  --no-open \
  --public-url https://<instance-public-host>/ \
  --trusted-host <instance-public-host>
```

容器内如果只绑定容器网络，`--host` 需要按容器网络调整；不要让实例直接暴露到公网。非 loopback 的公开域名必须进入 `--trusted-host`，否则 `/api` 和 WS 会被 Host/Origin fence 拒绝。`trustedHosts` 不支持通配符语义，实例子域名要在启动参数里精确传入。

token 获取建议：

1. Spawner 启动进程/容器时捕获 stdout 中的 `dsh web: ...?token=...`。
2. 把 token 只放内存或 secrets manager；不要写普通日志、审计日志、浏览器 URL、错误消息。
3. 实例每次重启都必须重新捕获；不能假设旧 token 仍有效。
4. 更稳的工程做法是让 entrypoint 把 token 写入仅 Spawner 可读的 secret 文件或 fd，并遮罩原始 stdout。长期最好向 Harness 上游提需求：支持 `--auth-token`、机器可读 token 输出，或显式身份认证 hook。

### 生产代理模式

优先采用“方式 B”：

1. Spawner 服务端用 launch token 交换公开 authority 的 Harness Cookie。
2. Spawner 保存 Cookie，转发 HTTP/WS 时注入 `Cookie`。
3. 不把这个 Cookie 下发给浏览器。
4. 遇到 `401` 时用当前 launch token 重新交换；实例重启后先重新捕获 token。
5. 用户浏览器自己的 `dsh-auth-*` 和 `dsh-remote-*` Cookie 不转发，避免越权或串实例。

方式 A 可作为简化实现或 fallback，但它会把 Harness Cookie 写进用户浏览器。由于上游在内网不可达，这不等于直接泄密；不过方式 B 的边界更清晰。

### WebSocket 注意项

- 代理必须支持 HTTP upgrade 并双向转发 TCP 流。
- 不要把 token 拼到 `/api/remote.mux`；这样做无效。
- `Host` 必须保持公开 authority，`Origin` 也必须与它一致；否则认证或 Host/Origin fence 会失败。
- nginx 类代理需要显式传 `Upgrade` / `Connection` 头；Caddy 的 `reverse_proxy` 通常自动处理 WebSocket，但仍要确认没有改写 Host。
- Harness WS 默认心跳约 2 秒，代理空闲超时不应小于这个量级；生产仍建议把 read/idle timeout 调到分钟级并做断线重连测试。

### 多实例 authority 隔离

不要把所有实例挂在同一个域名下仅靠 `/u/<id>/` 区分。原因：

- Cookie 名只由 authority 派生，不含路径。
- Cookie 属性固定 `Path=/`。
- 同一 authority 下多个实例会争用同一个 `dsh-auth-<hash>` 名称。
- 如果不同实例的签名 secret 不同，会互相导致 401；如果为了规避而共用 secret，又会扩大跨实例凭据影响面。

建议每个实例一个子域名，例如 `i-<random>.harness.example.com`。子域名还有利于 Cookie 隔离、日志归因和按实例停用。退而求其次是不同公开端口，但这不适合正式产品。

### HTTPS 与 Cookie 属性

如果公网是 HTTPS、上游是 HTTP，Harness 在内部 HTTP listener 上不会主动给 Cookie 加 `Secure`。代理可以在转发给浏览器前补上 `Secure`；不要给 Cookie 加 `Domain`，保留 host-only 形态。采用方式 B 时浏览器不接收 Harness Cookie，这个问题自然消失。

## 备选方案

launch token 不能固定，但代认证已验证可行，所以首选仍是“捕获随机 token + 服务端注入”。如果未来 stdout 捕获不可用，可按优先级考虑：

1. **服务端换 Cookie**：只要能拿到一次 launch token，就换长期 Cookie 并注入；这是最小改动。
2. **读取实例私有签名 secret 自签 Cookie**：本轮已验证自签 v1 Cookie 可让 HTTP/WS 通过，但 Cookie 格式和 `.credentials.yaml` 都是 Harness 内部实现，不是稳定公开契约；只能 pinning 版本使用，并且每实例 secret 必须唯一。
3. **一次性登录链接 / 配对登录**：默认 web profile 已有登录页、token 表单和 pairing 机制，可作为人工恢复路径；但它需要先有已认证操作者或有效票据，不适合作为 Spawner 的自动启动主路径。
4. **推动上游增加固定 token 配置**：最理想的长期方案是官方支持启动参数/env 指定 launch token，或提供专为 reverse proxy 设计的 machine credential。

## 遗留事项

- demo 是根路径挂载，没有实现路径前缀剥离；如果最终仍选择路径路由，需要另做 `--public-url`、前缀 stripping 和 Cookie 冲突验证，但本报告建议不要走这个方向。
- demo 采用方式 A；TASK-3.4 生产代理建议在此基础上改成方式 B，并补充用户会话到实例的授权校验、长连接 30 分钟稳定性测试。
- 未测试 TLS 终结在 Harness 自身的形态；生产更可能在 Caddy/Spawner 终止 TLS，上游走内网 HTTP。
