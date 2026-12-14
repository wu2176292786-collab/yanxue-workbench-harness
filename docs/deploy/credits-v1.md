# 薄积分层 v1（2026-12-04）

钱包 / 不可变流水 / 兑换码 / 每日免费额度 / 定价双写。范围按
`docs/reports/R4-BILLING-REFS.md` 一期；不含支付收款、订阅、OpenMeter。

## 1. 数据模型（migration `005_credits.sql`）

| 表 | 作用 | 关键约束 |
|---|---|---|
| `credit_wallets` | 每用户钱包（1 user = 1 tenant） | `balance_credits >= 0`、`free_remaining >= 0`、`arrears_credits >= 0` |
| `credit_ledger` | 只增不改的财务流水 | `idempotency_key UNIQUE`；触发器拒绝 `UPDATE`/`DELETE` |
| `credit_daily_grants` | 每日免费额度发放记录 | 主键 `(user_id, day)`，天然每天只发一次 |
| `credit_redemptions` | 兑换码 | 只存 `sha256(code)` 与尾号；CAS 条件更新 |
| `credit_pricing` | 模型成本（¥/M 或 ¥/张）与用户价（积分） | 文本/生图分 `kind`；`credits_overridden` 预留 |
| `credit_settings` | 单行全局参数 + LiteLLM 双写状态 | 1 积分=¥0.1、×1.2、每日 50 积分、汇率 0.139 |
| `credit_ingest_state` | 记账游标 | 文本 `litellm_text`、生图 `image_stream`、预算 `litellm_budget_reset` |

流水 `amount_credits` 只表示**付费余额**的有符号增量；`price_credits` 是本次用户价，
`cost_cny` 是上游成本，`free_credits` / `paid_credits` / `uncovered_credits` 拆分明细。
余额不足不压成负数，差额记 `uncovered_credits`（欠费）。

## 2. 记账链路

```
文本：LiteLLM_SpendLogs（只读 PG）
        └─ api_key → instances.gateway_key_id / user_key_hashes → user_id
        └─ price = 定价表 token 价；缺行时 cost_cny × 1.2 ÷ 0.1
        └─ 幂等键 litellm:<request_id>

生图：gateway-front settle 成功（Redis Stream yx:credits:image）
        └─ sha256(key) → user_key_hashes.key_hash → user_id
        └─ price = 10 积分 × 张数（按 pricing 表可改）
        └─ 幂等键 image:<stream_id>
```

Spawner 内嵌 `CreditsScheduler`，默认每 60 秒一轮：补发当日额度 → 文本增量 →
生图增量 → 每日 LiteLLM `/global/spend/reset`（替代手工 cron）→ 每日对账。
Redis Stream 只保留约 5 万条；长时间停机可能丢事件，对账会暴露差异但不会自动补账。

## 3. 用户侧

- `GET /api/credits/me`：余额、当日免费额度剩余、今日消耗、欠费、重置时间。
- `GET /api/credits/transactions?limit=50`：本人流水（不含成本价）。
- `POST /api/credits/redeem`：兑换码（同源校验）。
- 账号页 `/` 的「我的消耗」卡片：余额/今日消耗/免费额度 + 最近流水 + 兑换表单。

## 4. 管理台「积分与定价」`/admin/credits`

- 全局消耗：今日/累计用户价、成本、欠费、消费笔数；钱包列表按欠费优先。
- 余额调整：正负均可，必须填原因；调整后不能为负；写审计 `credits.adjusted`。
- 兑换码：一次最多 50 个、面额/有效期/备注；明文只在生成响应出现一次；
  可撤销未兑换的码；兑换写审计。
- 定价表：改倍率/每日额度/各模型成本；保存必须勾选「我已了解双写一致性风险」。
  保存时先提交积分库，再按管理员勾选把文本成本写进 LiteLLM `config.yaml`
  （备份 + 临时文件 rename），状态落在 `credit_settings.litellm_sync_status`。
- 「应用并重启网关」：单独确认后通过 Docker API 重启 `yx-cloud-litellm-1`，
  轮询 `/health/liveliness` 45 秒；失败如实显示，需人工确认。
  配置型模型无法走 LiteLLM 管理 API 更新，这是唯一生效路径。

## 5. 攻击面与验证

`services/spawner/test/credits-attack.test.mjs`（真实 PostgreSQL，独立测试库）：

| 用例 | 断言 |
|---|---|
| 20 并发 × 10 积分，余额 100 | 实付合计 100、欠费 100、余额 0，绝不出现负数 |
| 同一幂等键 10 并发 | 恰好 1 次 applied、9 次 duplicate、只 1 行流水 |
| 同一兑换码 10 用户并发 | 恰好 1 人成功，其余拒绝；重放同码也拒绝 |
| 管理员扣减越过 0 | 拒绝并保持原余额；扣到 0 允许 |
| 零余额消费 | 记欠费，`amount_credits = 0`，钱包非负 |
| 直接 UPDATE/DELETE 流水 | 数据库触发器报 `append-only` |

`credits-core.test.mjs` 覆盖定价公式（1 积分=¥0.1、×1.2 → 12/48 积分/M）、
YAML 行级补丁、生图 Stream 解析；`gateway-front/test/credits-sink.test.mjs`
验证只有 settle 成功才发事件，失败/重放不发。

## 6. 部署（只重建 spawner + gateway-front）

**2026-12-04 15:13 UTC 已按本清单部署并实测通过**：只重建 `spawner` 与
`gateway-front`（`--no-deps`），litellm / caddy / study-backend 均未重启
（uptime 保持）。`schema_migrations` 追加 `005_credits.sql`；spawner 启动日志
`credits=on schema=005_credits.sql`，`RestartCount=0`。真实链路证据见 §6.2。

15:35 UTC 又把分支 rebase 到 main@f157fef（含管理台的三个修复）后重建了
`spawner`：key 轮换顺序、catalog 目录权限、迁移前停 spawner 的修复与积分层
同时在线上生效；重建后账本行数/游标/对账结果均未变化，`RestartCount=0`。

> 不要跑 `deploy.sh`：它会重建并重启 litellm/caddy/study-backend，超出本任务的
> 变更面。以下清单是串行部署窗口内的逐条命令。

```bash
# ── 0) 前置检查（只读）────────────────────────────────────────────
ssh root@211.159.186.39
docker ps --format '{{.Names}}\t{{.Status}}' | grep yx-cloud
docker exec yx-cloud-spawner-pg-1 psql -U yx -d yx_spawner \
  -Atc "select version from schema_migrations order by version;"   # 部署前止于 004；本次已到 005
docker image inspect yx-spawner:wave2 --format '{{.Id}}'            # 记下旧镜像 ID（回滚用）
docker image inspect yx-gateway-front:wave2 --format '{{.Id}}'
ps aux | grep -E 'docker (build|compose)|rsync' | grep -v grep      # 必须为空，确认窗口独占

# ── 1) 同步代码（本机执行；不带 --delete，保住云上 .env/certs）────────
rsync -a --exclude '.git' --exclude 'node_modules' --exclude 'server/data' \
  /Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc/ \
  root@211.159.186.39:/root/yx-workbench-cloud/

# ── 2) 构建 + 只重建两个服务 ───────────────────────────────────────
cd /root/yx-workbench-cloud/deploy/cloud
# spawner 镜像需要宿主机 docker CLI（Dockerfile 会 COPY 并执行 docker --version）；
# deploy.sh 平时会自动做，这里手动补上，构建后立即删除。
cp "$(command -v docker)" /root/yx-workbench-cloud/services/spawner/docker-cli-binary
docker compose -f docker-compose.yml --env-file .env build gateway-front spawner
rm -f /root/yx-workbench-cloud/services/spawner/docker-cli-binary
docker compose -f docker-compose.yml --env-file .env up -d --no-deps gateway-front spawner

# ── 3) 迁移（幂等）────────────────────────────────────────────────
docker exec yx-cloud-spawner-1 node_modules/.bin/tsx src/migrate-cli.ts
# 期望：只新增 005_credits.sql；重复执行 applied=0
docker exec yx-cloud-spawner-pg-1 psql -U yx -d yx_spawner \
  -Atc "select version from schema_migrations order by version;"

# ── 4) 冒烟（不触发付费生图）──────────────────────────────────────
curl -s -o /dev/null -w '%{http_code}\n' https://app.anxinban.art:9500/       # 200/303
curl -s -o /dev/null -w '%{http_code}\n' https://app.anxinban.art:9500/api/credits/me  # 401
docker logs --since 5m yx-cloud-spawner-1 2>&1 | grep -E '\[credits\]|listening'
docker exec yx-cloud-spawner-pg-1 psql -U yx -d yx_spawner -c \
  "select count(*) as grants from credit_daily_grants; select count(*) as wallets from credit_wallets;"
# 管理员登录后打开 /admin/credits，确认导航出现「积分与定价」且页面可渲染

# ── 回滚（迁移是纯新增，旧 spawner 可继续跑）────────────────────────
docker tag <旧 spawner 镜像 ID> yx-spawner:wave2
docker tag <旧 gateway-front 镜像 ID> yx-gateway-front:wave2
docker compose -f docker-compose.yml --env-file .env up -d --no-deps gateway-front spawner
```

`YX_CREDITS_ENABLED` 默认在配置了 LiteLLM 用量库时开启；关闭后仍可看历史流水，
但不再记账/发放/兑换。

### 005 迁移幂等性（已在本地真实 PG 验证）

迁移执行器以 `schema_migrations(version, checksum)` 记录，每个文件单独事务，
并持有 advisory lock：

```
pre-005 applied: 001,002,003,004_platform_config
full    applied: 005_credits (skipped 4)
repeat  applied: 0          (skipped 001–005)
```

即：重复部署/重复执行 `migrate-cli.ts` 不会重复建表；005 中途失败会整体回滚且
不写版本号，下次重跑从干净状态开始。云上同样验证：首次 `applied 005`，重复执行
`applied 0`。

### 6.2 部署后端到端实测（2026-12-04）

| 环节 | 证据 |
|---|---|
| 文本记账 | 真实请求 203 输入 + 1 输出 token → 账本 `text_token` 0.002484 积分 / 成本 ¥0.000207 / 幂等键 `litellm:07620c11…` |
| 历史回填 | 部署前 27 笔 SpendLogs 一次补齐（2.5306 积分 / ¥0.2109），未重复计费 |
| 生图记账 | 2 张 → 2 行 `image_count`，各 10 积分 / ¥0.0589，幂等键 `image:1796396714504-0`、`image:1796397347319-0` |
| 游标 | `litellm_text=2026-12-04 15:15:30.511`、`image_stream=1796397347319-0`、`litellm_budget_reset=2026-12-04` |
| 对账 | 两个钱包 `balance_credits = Σ流水 = 0`；`free_remaining` 与「应发 − 已用」一致（47.469356 / 29.997516），无欠费 |
| 管理台 | 未登录 `GET /admin/credits` → `303 /login`（路由存在、鉴权生效） |

实测中修掉两个只在云端暴露的 bug，均已补回归测试：

1. **Redis `XRANGE` 开区间**：`(-` 与 `(id)` 都是非法 stream id，正确写法是
   `(id`（左括号开头、无右括号）。首轮仍用 `-`。
2. **文本游标冻结**：原窗口是 `startTime > cursor - 1 hour`，没有新事件时同一批
   记录每分钟被重扫、游标永不前进；改为严格 `startTime > cursor`，幂等命中计入
   `skipped`。

本次新增真实花费：生图 2 张 ≈ $0.0164 + 文本 ≈ $0.00003；历史回填的 $0.0293
是部署前已发生的上游消费，不是本次新增。

## 7. 已知边界

- 文本定价按 LiteLLM 的单一 input/output 价：缓存命中会多记，M3 >512K 会少记。
- 生图成本按实测 `$0.00819/张 ÷ 0.139 ≈ ¥0.0589/张` 估算，渠道实际单价仍 TBD；
  用户价固定 10 积分/张，与成本脱钩。
- 双写不是原子的：积分库先提交、文件后写；任何失败都留在同步状态里，不静默。
- 兑换码明文不入库；管理员丢失明文只能重新生成。
