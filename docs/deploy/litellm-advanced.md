# LiteLLM 高级能力与运营接入（2026-12-04）

面向运营/运维的说明：原生 Dashboard 入口、路由与 fallback、响应缓存、成本
路由、用量面板生图计数口径。配置以仓库 `deploy/` 为准，云上副本
`/root/yx-workbench-cloud/` 与之同步。

## 0. 总览

| 能力 | 落点 | 开关/位置 |
|---|---|---|
| 原生 Dashboard | `https://litellm.i.anxinban.art:9500` | Caddy `forward_auth` + LiteLLM 登录 |
| 路由与 fallback | `deploy/gateway/litellm-config.yaml` | `router_settings.fallbacks` |
| 响应缓存 | 同一份 Redis（db 1） | `litellm_settings.cache` |
| 成本路由 | `router_settings.routing_strategy` | `cost-based-routing` |
| 生图计数面板 | 管理台 `/admin/usage` | spawner `admin/stats.ts` |

## 1. 原生 Dashboard（管理员专用）

### 访问路径

1. 浏览器打开（或从管理台 用量页 的「打开模型网关 Dashboard ↗」按钮进入）：
   `https://litellm.i.anxinban.art:9500`
2. 第一道门：spawner 管理员会话。未登录/非管理员会直接 401，连 LiteLLM
   登录页都看不到。会话 Cookie 域是 `anxinban.art`，普通管理台登录即可。
3. 第二道门：LiteLLM 自身登录。用运维发放的模型网关账号
   （`/etc/yx/litellm-ui.env`，0400 root）登录；也可用 Master Key
   （`/root/yx-workbench-cloud/deploy/cloud/.env`）登录，但 Master Key
   权限过大，日常给运营用子账号。

入口子域落在 `*.i.anxinban.art` 泛解析与通配证书内，**不需要新增 DNS**
（`litellm.i.anxinban.art` 与实例子域同级）。

### 为什么不是裸奔反代

- LiteLLM 只监听 `127.0.0.1:9511`，公网不可达；
- 公网唯一入口 Caddy 对 `litellm.i.anxinban.art` 的每个请求先
  `forward_auth spawner:8080/admin/litellm-auth`，该端点只在
  「有效会话 + role=admin」时返回 204，否则 401；
- LiteLLM 自己还有登录门。两层门分别挡「非管理员」和「直连 API」。

### SSH 隧道备用路径（云上 Caddy 故障时）

```sh
ssh -L 9511:127.0.0.1:9511 root@211.159.186.39
# 然后浏览器打开 http://127.0.0.1:9511/ui/
```

### 运维命令

```sh
# 改完 Caddyfile 后零停机重载
docker exec yx-cloud-caddy-1 caddy reload --config /etc/caddy/Caddyfile

# 验证门（不带 Cookie 应 401）
curl -sk -o /dev/null -w '%{http_code}\n' https://litellm.i.anxinban.art:9500/
```

## 2. 模型路由与 fallback

`litellm-config.yaml` 的 `router_settings.fallbacks` 为每个用户可见模型配了
备用 deployment（`*-backup` 别名，不在网关白名单里，租户请求不到）：

| 主模型 | 备用 |
|---|---|
| MiniMax-M3.1-Flash / M3 / M2.7 / M2.7-highspeed | 同名 `-backup` |
| gpt-image-2.6-sunburst | `gpt-image-2.6-sunburst-backup` |
| 生图主模型 | 同名 `-backup` |

- 主渠道报错（4xx/5xx/超时）自动切备用，用户侧模型名不变；
- `num_retries: 0` 保持不变：不重试同一渠道（生图重试可能重复计费），
  fallback 只切「另一个 deployment」；
- `allowed_fails: 1`、`cooldown_time: 30`：一次失败即冷却主渠道 30 秒。

备用渠道地址/密钥由 `deploy.sh` 写入 `/etc/yx/provider-upstream.env`：
默认与主渠道同源（保证机制可用）。渠道方提供独立灾备端点时，在
`/etc/yx/minimax.env` / `tokenfree.env` 增加：

```
MINIMAX_CN_BACKUP_BASE_URL=...   MINIMAX_CN_BACKUP_API_KEY=...
TOKENFREE_BACKUP_BASE_URL=...    TOKENFREE_BACKUP_API_KEY=...
```

重跑 `deploy.sh` 即生效。

### 故障演练（错误密钥模拟）

```sh
# 1) 只把主渠道密钥改错（备份仍是好钥），重建 litellm
sed -i 's/^MINIMAX_API_KEY=.*/MINIMAX_API_KEY=sk-invalid-drill/' /etc/yx/provider-upstream.env
cd /root/yx-workbench-cloud/deploy/cloud && docker compose -f docker-compose.yml --env-file .env up -d litellm
# 2) 通过实例网关发一次文本请求：应正常返回（fallback 命中）
# 3) 恢复
```

演练期间只重建 litellm 容器（10-20 秒），spawner/caddy/实例不动。

## 3. 响应缓存

- Redis 复用 `yx-cloud-redis-1` 的 **db 1**（db 0 是生图张数配额）；
- 只缓存文本补全（`supported_call_types: [completion, acompletion]`），
  TTL 1 小时；生图不缓存（按张计费、结果有随机性，且会绕过每日张数语义）；
- 相同模型 + 相同 messages 的第二次请求直接命中缓存，不产生上游费用。

### 观察命中率

```sh
# 缓存键数量（litellm 的键前缀随版本略有差异，按前缀扫）
docker exec yx-cloud-redis-1 redis-cli -n 1 --scan --pattern '*litellm*' | head
docker exec yx-cloud-redis-1 redis-cli -n 1 dbsize

# 请求耗时对比：同一 prompt 连发两次，第二次应降到毫秒级
```

LiteLLM 响应头 `x-litellm-cache-hit: True` 表示命中（经 gateway-front 时
可能被信封层过滤，可直接对 `127.0.0.1:9511` 用 Master Key 验证）。

## 4. 成本路由

`router_settings.routing_strategy: cost-based-routing`：同一个 `model_name`
下有多个 deployment 时，路由选「单位 token 价格最低」的成员。

- 当前用户可见的每个模型组只有 1 个 deployment，线上行为不变；
- 内部验证组 `yx-text-auto` 同时挂了 M3.1-Flash（¥1/M）与 M3（¥2.1/M），
  可在 Dashboard 或响应 `model` 字段观察实际选中的是便宜的那个；
- 需要按业务成本分流时，把候选模型加进同一个 `model_name` 组即可，无需
  改代码。组名不在 `YX_TEXT_MODEL_IDS` 里，租户无法直接请求。

## 5. 用量面板生图计数

修复前：生图张数只按 `user_key_hashes` 归属。存量实例（控制台 v1 之前
创建）没有这行记录，网关明明在 Redis 记了张数，面板却显示「不可用」。

修复后：指纹来源取两者并集——

1. `user_key_hashes.key_hash`（v1 后签发密钥时登记）；
2. `instances.gateway_key_id` / `user_key_hashes.key_id`（LiteLLM key token）。

生产网关里 LiteLLM 的 token 就是 `sha256(明文虚拟密钥)`，与 gateway-front
写 Redis 的指纹算法一致，所以存量实例的计数也能归属。另外，数据源读取
失败时不再先把列清零：查询成功才把「无记录」显示为 0，失败保持
「不可用」，不把故障伪装成 0。

验证：让任一带实例的账号真实生图 1 张，刷新 `/admin/usage`，该用户
「今日生图 / 累计生图」应 +1（北京时间自然日切分，跨日从 0 开始）。
Redis 侧对应键：
`yx:imgq:<YYYY-MM-DD>:<sha256(key)>:count` 与 `yx:imgq:total:<sha256(key)>`。

## 6. 运维备注

- 改 `litellm-config.yaml` 后：`docker compose ... up -d litellm`（重建
  容器，10-20 秒网关不可用；spawner/caddy/实例不动）。
- 改 `Caddyfile` 后：`caddy reload`，零停机。
- 改 spawner 代码后：重建 `yx-spawner:wave2` 并 `up -d spawner`（数秒）。
- 所有密钥只在 `/etc/yx/*.env`（0400 root），不进 git、不进日志、不进报告。
