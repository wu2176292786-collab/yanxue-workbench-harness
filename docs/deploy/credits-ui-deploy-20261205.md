# 积分 UI 上线报告（2026-12-05）

代码来源：本地 `harness-poc` 分支 `task/cloud-wave2`，提交 `931d5d7`
（feat(credits): 工作台积分胶囊、我的积分面板与真实定价标注）。
实现与本地验证详见 `docs/reports/CREDITS-UI-REPORT.md`；本报告只记录云端部署过程与证据。

## 0. 结论

| 项 | 结果 |
|---|---|
| 主站 `https://app.anxinban.art:9500` | ✅ `/healthz` 200 |
| 三实例（wuliang / ceshi01 / ceshi02） | ✅ 全部 `ready`，容器 `yx-harness:credits-20261205` healthy |
| Spawner 积分桥 | ✅ 三条路径 200，身份取自会话；POST 405、跨源 403、控制面路径不拦截 |
| 实例镜像包含积分 UI | ✅ `study-material-design/lib/client.js` 命中 184 处 `stcr-`、2 处 `__yx/credits` |
| ceshi01 端到端 | ✅ 胶囊 11.82、面板今日/本月 38.18 与账本/流水一致；定价卡 10.0 积分/张 |
| 磁盘 | 根分区 95%（9.3G 可用）→ 85%（26G 可用）；旧 harness 镜像已清理到两代 |
| 付费生图 | 未触发（全程只读验证与页面浏览） |
| `docker rm` 用户实例 | 未使用；三实例均走 `/api/instances/stop` → `/ensure` |

## 1. 同步仓库到服务器

服务器副本 `/root/yx-workbench-cloud` 不是 git 仓库，沿用 rsync + 文件哈希核对：

```sh
rsync -a --exclude '.git' --exclude 'node_modules' --exclude 'server/data' \
  --exclude '.env' --exclude 'dsh-home' --exclude 'dsh-home-a2' \
  --exclude 'dsh-home-spike02' --exclude 'logs' --exclude 'shots' \
  --exclude 'mp-automation' ./ rockylinux:/root/yx-workbench-cloud/
```

`--exclude '.env'` 保住云上密钥；不带 `--delete`，云上 `.env.bak-*` 与证书不受影响。

同步后关键文件 md5（本地 = 服务器）：

| 文件 | md5 |
|---|---|
| `services/spawner/src/proxy/instance-proxy.ts` | `eb653acc543d816fa9f2e02ea0787ac3` |
| `services/spawner/src/credits/service.ts` | `adfefdc108b66b8836839f6016da9da9` |
| `plugins/study-material-design/src/client/credits/api.ts` | `04ba02e350fffca76204f5546575de61` |
| `deploy/images/harness/Dockerfile` | `d12c7a72c71bc23103e2aa47279f409f` |

## 2. 重建并重启 Spawner（积分桥）

磁盘准备：构建前 `docker builder prune -af` 回收 25.63GB 构建缓存（不动任何用户镜像），
根分区 9.3G → 29G 可用。

```sh
cd /root/yx-workbench-cloud/deploy/cloud
docker image inspect yx-spawner:wave2 --format '{{.Id}}'   # 旧：a26d9241d6c7…
cp "$(command -v docker)" ../../services/spawner/docker-cli-binary
docker compose -f docker-compose.yml --env-file .env build spawner
rm -f ../../services/spawner/docker-cli-binary
docker tag yx-spawner:wave2 yx-spawner:credits-20261205
docker compose -f docker-compose.yml --env-file .env up -d --no-deps spawner
```

- 新镜像：`yx-spawner:wave2` = `sha256:446accb5aef6…`（同时打标签
  `yx-spawner:credits-20261205`）；旧镜像 ID `sha256:a26d9241d6c7…` 保留在悬空层，可回滚重建。
- 重启后：`GET /healthz` → `{"status":"ok","database":"up"}`，管理台与实例子域恢复。
- 只重建 spawner；litellm / gateway-front / web-proxy / study-backend / browser / caddy 未重启。

## 3. Spawner 积分桥验证（实例子域）

不登录（无会话 Cookie）：

| 请求 | 结果 |
|---|---|
| `GET /__yx/credits/summary` | **303 → `https://app.anxinban.art:9500/login`**，无 JSON、无实例信息 |
| `GET /__yx/credits/pricing` | 303 → 登录页 |
| `POST /__yx/credits/summary`（无会话） | 303 → 登录页 |

> 任务预期「不带会话应 401/403」。实现采用的是 Spawner 统一语义：未登录的实例
> 子域请求一律 303 回登录页（`InstanceProxy.handleHttp` 在解析实例前判断），
> 不泄露任何数据；带会话后才进入积分桥。已如实记录，未改动线上行为。

带会话（临时会话，验证后删除）：

| 检查 | 结果 |
|---|---|
| `GET summary` | 200，`availableCredits=11.821872`、`todayConsumedCredits=38.178128`、`monthConsumedCredits=38.178128`、`links.accountUrl` |
| `GET pricing` | 200，生图 `creditsPerImage=10`；仅售价，无 `cost_cny` |
| `GET transactions?limit=1000` | 200，返回条数 **100**（上限钳制生效） |
| `POST summary`（带会话） | **405** |
| `GET /api/credits/me` | **404**（未被积分桥接住，仍按实例流量处理） |
| 带 `Origin: https://evil.example` | **403** `{"error":"forbidden"}` |
| `summary?userId=u_other` | 与本人一致（`11.821872`），查询参数不能换用户 |
| 响应头 | `cache-control: no-store`、`x-content-type-options: nosniff` |

浏览器内同源 `fetch('/__yx/credits/summary')`：200 且数值同上；`fetch(..., {method:'POST'})`：405。

本地单测补充：`cd services/spawner && node --test test/credits-bridge.test.mjs` → **10/10 pass**。

## 4. 重建 harness 镜像（含积分 UI 插件）

```sh
cd /root/yx-workbench-cloud
docker build -f deploy/images/harness/Dockerfile -t yx-harness:credits-20261205 .
```

- 结果：`yx-harness:credits-20261205` = `sha256:c8b76331c633…`，1.9GB。
- 构建日志：`/tmp/build-harness-credits.log`，结束 `naming to docker.io/library/yx-harness:credits-20261205 done`。
- 镜像内校验（`docker run --rm --entrypoint sh`）：
  - `/opt/harness/plugins` 含四个插件目录；
  - `study-material-design/lib/client.js`：`stcr-` × **184**、`__yx/credits` × **2**、含「我的积分」；
  - `fc-match 宋体` → `NotoSerifCJK-Regular.ttc`（P0-2 字体能力保留）。

## 5. 切换实例镜像 + 滚动重启（安全路径）

```sh
cd /root/yx-workbench-cloud/deploy/cloud
cp .env .env.bak-credits-20261205-<HHMMSS>
sed -i 's|^YX_INSTANCE_IMAGE=.*|YX_INSTANCE_IMAGE=yx-harness:credits-20261205|' .env
docker compose -f docker-compose.yml --env-file .env up -d --no-deps spawner
docker exec yx-cloud-spawner-1 printenv YX_INSTANCE_IMAGE   # yx-harness:credits-20261205
```

滚动方式与此前一致：为 wuliang / ceshi01 / ceshi02 各插入一条临时 `sessions`
（`user_agent='credits-deploy-roll'`，3 小时过期），`Cookie: yx_session=…` 调平台接口：

| 用户 | stop | ensure | 结果 |
|---|---|---|---|
| wuliang | 200 `stopped` | 200 `created` | `inst_0cee9339c411d003` ready |
| ceshi01 | 200 `stopped` | 200 `created` | `inst_0756b77c90ca3a2c` ready |
| ceshi02 | 200 `stopped` | 200 `created` | `inst_04ec8cdc98f7a2a4` ready |

首次轮询即三者 `ready`。最终容器（`docker ps`）：

```text
yx-inst-inst_04ec8cdc98f7a2a4 | yx-harness:credits-20261205 | Up (healthy)
yx-inst-inst_0756b77c90ca3a2c | yx-harness:credits-20261205 | Up (healthy)
yx-inst-inst_0cee9339c411d003 | yx-harness:credits-20261205 | Up (healthy)
```

每容器内 `grep -c stcr- …/client.js` 均为 **184**；部署前旧容器为 **0**。
全程只调 API，未执行 `docker rm`；其它账号实例处于 `stopped`，未触碰。

临时会话清理：

```sql
delete from sessions where user_agent in ('credits-deploy-verify','credits-deploy-roll');
-- DELETE 4；残留 count = 0
```

## 6. 端到端验证（ceshi01）

### 6.1 页面证据

截图目录 `docs/deploy/credits-ui-deploy-shots/`（ego lite，真实云环境、真实账号 ceshi01）：

| 文件 | 内容 |
|---|---|
| `credits-deploy-workspace.png` | 工作台顶栏胶囊「💎 11.82 充值」+ 输入框底栏「今日已用 38.18 积分」 |
| `credits-deploy-panel.png` | 「我的积分」面板：11.82 / 今日 38.18 / 本月 38.18 / 免费额度 50 |
| `credits-deploy-ledger.png` | 积分明细：MiniMax-M3.1-Flash 文本流水（token 数、免费/付费拆分） |
| `credits-deploy-pricing.png` | 工具与资源页定价卡：AI 物料生成 **10.0 积分/张**（gpt-image-2.6-flare），文档/内容按 token |
| `credits-deploy-home.png` | 工作台首页页头完整胶囊形态 |

### 6.2 数值对账（UI = 接口 = 数据库）

| 指标 | UI | `__yx/credits/summary` | 数据库 |
|---|---|---|---|
| 可用积分 | 11.82 | 11.821872 | 钱包 `free_remaining=11.821872`、`balance_credits=0` |
| 今日已用 | 38.18 | 38.178128 | `credit_ledger` 当日 119 行、`sum(price_credits)=38.178128` |
| 本月已用 | 38.18 | 38.178128 | 同上（当日即本月） |
| 生图单价 | 10.0 积分/张 | `creditsPerImage=10` | `credit_pricing` 当前 seed 值 |

`50.0 − 38.178128 = 11.821872`，三者完全一致；面板未显示任何假数据。

全程未点「生成」、未触发生图；仅浏览器只读访问，无新增付费费用。

## 7. 磁盘清理

### 7.1 清理前后

| 时点 | 根分区 |
|---|---|
| 部署前 | 178G，已用 161G，可用 **9.3G（95%）** |
| 构建缓存回收后 | 已用 142G，可用 **29G（84%）** |
| 两轮构建 + 三实例重建后 | 已用 147G，可用 **24G（87%）** |
| 旧镜像清理后（终态） | 已用 145G，可用 **26G（85%）** |

### 7.2 镜像清理

保留 `yx-harness:integrate-20261205`（`2f7e82306dbf`）与
`yx-harness:credits-20261205`（`c8b76331c633`）两代；删除：

```text
fonts-20261205  refs-20261205  proxyfix-20261205  search2-20261205
search-20261205 pill3-20261205 pill2-20261205     pill-20261205
0.1.0（untag）  canvasfix-20261205  rollback-20261205  以及旧 0.2.x 标签
```

- 11 个旧标签实际只回收约 **2GB**：这些标签大多是同一 base 的迭代层（多标签共享
  层，`docker system df` 显示镜像总大小从 82.1GB 降到 79.97GB）。真正的空间大头是
  构建缓存，已在构建前回收 **25.63GB**。
- 无旧实例容器引用被删镜像（`docker ps -a` 中只有三个 `credits-20261205` 实例容器），
  删除未影响任何容器。

## 8. 服务器文件一致性

报告与截图落盘后再次 rsync 同步，随后核对关键文件 sha256（本地 = 服务器）：

| 文件 | sha256（本地 = 服务器） |
|---|---|
| `services/spawner/src/proxy/instance-proxy.ts` | `54b690baec0903f0e6c4929539bb5c8f9b8743b7bef22493376ddb5606e3aa9b` |
| `plugins/study-material-design/src/client/credits/CreditsPill.tsx` | `53b598e58713a80400e7483ee7fcb86c3b936ddfceafe4b08558942957a16eb3` |
| `docs/deploy/credits-ui-deploy-shots/credits-deploy-panel.png` | `02fc8c195a10990b4d84ceed1b365351ba232ce57c71281fc02afb451bbee4b2` |

本报告自身在最终 rsync 后与服务器副本内容一致（服务器副本仍不是 git 仓库；
最终一致以提交后的再次 rsync 为准）。

## 9. 回滚

- **Spawner**：`docker tag <旧镜像或重建> yx-spawner:wave2` 后
  `docker compose up -d --no-deps spawner`。旧代码不含积分桥，积分 UI 会诚实显示
  「积分服务暂不可用」，不会造假。
- **实例镜像**：`deploy/cloud/.env` 改回 `YX_INSTANCE_IMAGE=yx-harness:integrate-20261205`
  （备份 `.env.bak-credits-20261205-*`），重启 spawner；存量容器闲置回收或走
  stop→ensure 才会换镜像，数据卷保留。
- 积分桥本身无数据库迁移，回滚不涉及 schema。
- 旧 harness 镜像已删到两代；回滚只支持 `integrate-20261205` 与
  `credits-20261205`，更早版本需重新构建。

## 10. 偏差与遗留

1. **未登录返回 303 而非 401/403**：Spawner 统一行为（回登录页），无数据泄露；
   与任务描述不同，按实际记录。若要 401/403 需改 `InstanceProxy.handleHttp`，
   会影响所有实例子域，未在本次部署中改。
2. **旧镜像清理只回收 ~2GB**：多轮迭代标签共享层；空间主要靠构建缓存回收。
3. **构建上下文 1.8GB**：服务器副本含文档/历史资产，`docker build` 全量发送；
   后续可加 `.dockerignore` 或用构建快照（`/root/yx-fonts-build` 做法）提速。
4. **Spawner 标签**：本次沿用 compose 的 `yx-spawner:wave2`，另打
   `credits-20261205` 便于识别；旧 ID `a26d9241d6c7…` 已记录可回滚。
5. 设计稿中「执行节点积分标签 / 每条活动消耗 / 确认卡预计消耗」仍未实现
   （无轮次归因，见 `docs/reports/CREDITS-UI-REPORT.md` §2），本次未伪造数据。
6. 浏览器验证时 Ego Lite 提示有新版本（当前 0.6.4.28）；未升级，留给用户决定。
