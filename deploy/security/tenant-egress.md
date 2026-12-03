# TASK-4.2 出站白名单：tenant-net 网络规则

> 日期：2026-12-03｜状态：**配置备稿，未在 macOS 验证**（nftables 是 Linux 专属）
> 目标：实例容器只能访问模型网关与研学后端；不能访问公网、宿主机、其他实例、
> 云元数据（169.254.169.254）。

## 1. 两层防线

### 第一层：Docker 网络（必需，云上可用）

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

`internal: true` 会在容器里移除默认路由，容器无法解析/访问外网。
但它**不阻止 tenant-net 内的容器互访**——这由第二层处理。

### 第二层：nftables 规则（阻止容器互访 + 显式白名单）

规则模板：`nftables/tenant-egress.nft.template`
应用脚本：`scripts/apply-tenant-egress.sh`（仅 Linux root）
验证脚本：`scripts/verify-tenant-egress.sh`（云上执行）

规则要点：

| 流量 | 处理 |
|---|---|
| tenant → tenant，Spawner → 实例 3180 | 允许（反向代理必需） |
| tenant → tenant，其他 | 拒绝（实例之间互不可达） |
| tenant → gateway:4000 / study-backend:8896 | 允许 |
| tenant → 其他任何地址 | 拒绝（含公网、宿主机、其他容器） |
| tenant → 169.254.0.0/16（云元数据） | 显式拒绝 |
| 外部 → tenant（回包） | conntrack established/related 放行 |

> 规则按 IP 白名单匹配。容器重建后 IP 会变；`apply-tenant-egress.sh` 在每次
> 启停/扩容后重新解析并应用，或把网关/研学后端固定为静态 IP（compose
> `ipv4_address`）。

## 2. 为什么不用 `--icc=false`

Docker 的 `--icc=false` 只作用于默认 bridge；用户自定义网络（tenant-net）
里的容器默认可以互访。因此必须用 nftables（或每个实例独立网络，成本更高）。

## 3. 待云上验证清单

- [ ] `docker run` 在 tenant-net 内 `curl https://1.1.1.1` 失败（超时/拒绝）
- [ ] `curl http://169.254.169.254/latest/meta-data/` 失败
- [ ] `curl http://<宿主机内网 IP>:<端口>` 失败
- [ ] 实例 A `curl http://<实例B IP>:3180` 失败
- [ ] 实例 `curl http://gateway:4000/health` 成功
- [ ] 实例 `curl http://study-backend:8896/api/health` 成功
- [ ] WebSocket / SSE 经 Spawner 代理不受影响（D13 复测）

## 4. Harness web 搜索工具的处置（M3 遗留问题 4.2）

出站白名单后，Harness 直连目标站点的 web 搜索工具将不可用。三选一：

1. 从 study-lite profile 移除该工具（最安全，推荐先做）；
2. 通过网关提供受控搜索代理（需要新增上游与配额）；
3. 单独给搜索容器开口子（不推荐，扩大攻击面）。

M4 阶段不实现搜索代理；线上 profile 若含浏览器/搜索类插件，应在
`deploy/profiles/study-lite` 中显式关闭。
