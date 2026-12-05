# TASK-4.2 出站白名单：tenant-net 网络规则

> 日期：2026-12-03 起稿；**2026-12-04 云上实测并修订**
> 目标：实例容器只能访问模型网关与研学后端；不能访问公网、宿主机、其他实例、
> 云元数据（169.254.169.254）。
> 实测环境：Rocky Linux 9.4 / 内核 5.14 / Docker 29.5.2 / nftables（iptables-nft 后端）。

## 1. 两层防线（实测后的最终设计）

### 第一层：Docker 网络（阻断出站）

```yaml
networks:
  tenant-net:
    internal: true      # 无默认路由 → 公网、宿主机、元数据全部不可达
  egress-net:
    driver: bridge

services:
  gateway:              # LiteLLM / gateway-front
    networks: [tenant-net, egress-net]   # 唯一同时具备出站能力的服务
  study-backend:
    networks: [tenant-net]
  spawner:
    networks: [tenant-net, edge-net]     # 需要面向 Caddy
```

`internal: true` 会在容器里移除默认路由，容器无法解析/访问外网。它**不阻止
tenant-net 内的容器互访**——这由第二层处理。

### 第二层：nftables **bridge family** 规则（阻止容器互访）

规则模板：`nftables/tenant-egress.nft.template`
应用脚本：`scripts/apply-tenant-egress.sh`（仅 Linux root）
验证脚本：`scripts/verify-tenant-egress.sh`（云上执行）

> ⚠️ 初版备稿用的是 `table inet … hook forward`。云上实测证明它在本机**无效**：
> 宿主机没有加载 `br_netfilter`（`/proc/sys/net/bridge` 不存在），同网桥容器之间
> 是二层转发，不经过 inet/ip 的 forward 钩子。规则计数器在实例互访后仍为 0，
> 实例之间实际可通。现改为挂在 `bridge` family 的 forward 钩子上，用
> `meta ibrname` 识别租户网桥；实测计数器正常增长、隔离生效。

规则要点（详见模板注释）：

| 流量（租户网桥上的二层帧） | 处理 |
|---|---|
| ARP | 允许（否则邻居解析失败） |
| 实例 ↔ 网关 / 研学后端 | 允许（双向） |
| Spawner → 实例 3180，及实例 3180 回包 | 允许（反向代理必需） |
| 实例 ↔ 实例 | 拒绝 |
| 169.254.0.0/16（云元数据） | 显式拒绝 |
| 其余二层流量 | 拒绝 |

公网/宿主机访问由第一层的 `internal: true` 阻断：routed 流量不经过 bridge 表。
两层缺一不可。

> 规则按 IP 白名单匹配。容器重建后 IP 会变；`apply-tenant-egress.sh` 在每次
> 启停/扩容后重新解析并应用，或把网关/研学后端固定为静态 IP（compose
> `ipv4_address`）。

## 2. 为什么不用 `--icc=false` / 不用 inet forward

- Docker 的 `--icc=false` 只作用于默认 bridge；用户自定义网络（tenant-net）
  里的容器默认可以互访。
- `table inet … hook forward` 只可靠覆盖**路由**转发；同网桥二层转发需要
  `br_netfilter`。生产宿主机没有加载该模块（加载它会影响宿主机上所有网桥的
  转发路径，风险不可接受），因此改用 bridge family，不依赖 br_netfilter。

## 3. 云上实测记录（2026-12-04）

测试拓扑（独立网络，全部 `yx-` 前缀，测完删除）：
`yx-tenant-net`（internal，172.31.242.0/24）+ `yx-gw`（tenant .10 + egress .10）、
`yx-study`（.11）、`yx-spawner`（.2）、`yx-inst-a`（.20，监听 3180）、
`yx-inst-b`（.21，客户端）。服务端用 harness 镜像内的 Node HTTP server。

### 3.1 初版 inet 模板：未生效

| 探测（从 inst-b） | 结果 |
|---|---|
| → 网关 .10:4000 | REACHABLE |
| → 研学后端 .11:8896 | REACHABLE |
| → 另一实例 .20:3180 | **REACHABLE（应拒绝）** |
| nft 计数器 | 互访后仍为 0 packets |

同时发现 `apply-tenant-egress.sh` 的多网卡取址缺陷：`docker inspect` 取
“第一个”地址，把网关在 egress-net 上的 `172.31.243.10` 写进白名单，实例从
tenant-net 访问 `172.31.242.10` 时反而被拒。

### 3.2 修订后（bridge family + 按网络取址）：6/6 通过

从验证容器（tenant-net 内）逐项探测：

```
PASS  internet 1.1.1.1:443        期望不可连通，实际不可连通
PASS  cloud-metadata 169.254.169.254:80  期望不可连通，实际不可连通
PASS  gateway 172.31.242.10:4000  期望可连通，实际可连通
PASS  study 172.31.242.11:8896    期望可连通，实际可连通
PASS  other-instance 172.31.242.20:3180  期望不可连通，实际不可连通
PASS  host 10.1.0.15:22           期望不可连通，实际不可连通
```

补充探测：

| 探测 | 结果 |
|---|---|
| Spawner → 实例 A:3180 | REACHABLE（放行） |
| 实例 B → Spawner:22 | UNREACHABLE（只放行 3180 回包方向） |
| 实例 B → 实例 A:3180 | UNREACHABLE（隔离） |
| 网关 → 公网 1.1.1.1:80 | REACHABLE（网关保留出站能力） |
| 网关 → 云元数据 | UNREACHABLE |
| 其他网桥上的普通容器出网 | REACHABLE（`meta ibrname` 限定，不影响生产） |

应用/验证命令：

```sh
sudo deploy/security/scripts/apply-tenant-egress.sh \
  --network tenant-net --spawner spawner --gateway gateway --study study-backend
IMAGE=yx-harness:cloud-amd64 deploy/security/scripts/verify-tenant-egress.sh \
  --network tenant-net --gateway gateway --study study-backend \
  --other-instance <实例IP> --host-ip <宿主机内网IP>
```

`apply-tenant-egress.sh` 现在可重复执行（先删旧表，并顺带清理初版遗留的
`table inet yx_tenant`）。

## 4. Harness web 搜索工具的处置（M3 遗留问题 4.2）

出站白名单后，Harness 直连目标站点的 web 搜索工具不可用。三选一：

1. 从 study-lite profile 移除该工具（最安全）；
2. 通过网关提供受控搜索代理（需要新增上游与配额）；
3. 单独给搜索容器开口子（不推荐，扩大攻击面）。

**2026-12-05 采用方案 2 并已上线**：新增 `yx-cloud-web-proxy-1`
（tenant-net `172.32.40.12:8099` + egress-net），实例的搜索/抓取插件
只访问该代理，代理持有 `DEEPSEEK_API_KEY` 并出公网。nftables 在
`bridge yx_tenant` 白名单里新增 `$SEARCH_IP` 双向放行；实例仍然没有
默认路由，直连公网、元数据地址、实例互访照旧被拒（见第 3 节矩阵）。
代理的鉴权、审计、SSRF 与协议细节见 `docs/deploy/web-search-proxy.md`。

### 4.1 JS 渲染页：内网浏览器（2026-12-05 上线）

新增 `yx-cloud-browser-1`（tenant-net `172.32.40.13:8097`，**不接**
egress-net）。nftables 在 `bridge yx_tenant` 白名单里增加：

```
浏览器 ↔ web-proxy          放行（/browse 调用 + 8098 CONNECT 代理）
实例 → 浏览器 8097           放行（令牌保护；正常路径仍走 web-proxy）
浏览器 → 实例 8097 回包      放行
浏览器 → 其余 tenant 流量    拒绝
```

浏览器容器没有默认路由，Chromium 只通过 web-proxy 的 CONNECT 代理出网；
页面 JS 无法直连公网、宿主、云元数据、网关、研学后端或其他实例。实测：

- 浏览器容器内 `https://1.1.1.1/`、`169.254.169.254` → `ENETUNREACH`；
- 浏览器容器内 `172.32.40.10:4000`、`172.32.40.11:8896`、
  `172.32.40.4:3180` → 超时（nftables 丢弃）；
- CONNECT 代理无认证 → 407，有认证访问私网 → 403，非白名单端口 → 403。

设计与回滚见 `docs/deploy/web-browser-proxy.md`；验证脚本：

```sh
sudo IMAGE=yx-harness:search2-20261205 ./verify-tenant-egress.sh \
  --network yx-tenant-net --gateway yx-cloud-gateway-front-1 \
  --study yx-cloud-study-backend-1 --search yx-cloud-web-proxy-1 \
  --browser yx-cloud-browser-1
```
