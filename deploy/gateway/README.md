# LLM Gateway (LiteLLM) — 骨架与验证

SPIKE-04 的产出，M2 在此之上补齐了模型白名单、PostgreSQL 持久化、契约错误封装
和并发闸门。**不含任何真实密钥**。

> M2 的实测结论、未覆盖项和运维约定见 `docs/deploy/m2-gateway-report.md`。
> 一句话：LiteLLM 的 hook 只能改写错误消息/状态码，无法生成契约 §6 的完整
> `error.code` / `details` / `request_id`，所以租户流量必须经过
> `services/gateway-front` 这层薄适配器；LiteLLM 的 4011 只绑本机。

## 文件

| 文件 | 用途 |
|---|---|
| `docker-compose.yml` | 生产骨架：LiteLLM + Postgres；所有凭据从环境变量注入 |
| `litellm-config.example.yaml` | 生产配置骨架：文本 / 生图 / 编辑三条路由 |
| `.env.example` | 需要填写的环境变量清单（复制为 `.env`，不要提交） |
| `docker-compose.spike.yml` | SPIKE-04 实测用：LiteLLM + Postgres + 宿主机 mock 上游，不连真实 provider |
| `litellm-config.spike.yaml` | 实测用配置，指向 mock 上游 |
| `Dockerfile.spike` | 官方镜像拉不动时的替代构建（PyPI 同版本 LiteLLM） |
| `verify-spike04.sh` | SPIKE-04 的端到端验证脚本 |
| `docker-compose.mock.yml` | M2 验收栈：LiteLLM + Postgres + mock 上游 + gateway-front |
| `litellm-config.mock.yaml` | M2 验收配置，六个白名单模型全部指向 mock |
| `hooks/yanxue_guard.py` | 模型白名单 + 错误归一化 hook（尽力而为，见 D4） |
| `verify-m2.sh` | M2 验收脚本（G-1..G-11 可测部分 + spawner 实调） |
| `reset-daily-spend.sh` | 每日 00:00（Asia/Shanghai）清零所有 key 的 spend，把滚动窗口变成自然日 |

## M2 验收（不调真实付费 API）

```bash
cd deploy/gateway
./verify-m2.sh              # 拉起 mock 上游 + compose + 前端，跑完整断言后清理
KEEP_UP=1 ./verify-m2.sh    # 保留容器便于排查
```

端口：LiteLLM 管理面 `127.0.0.1:4011`（仅本机），gateway-front `4010`，
mock 上游 `18899`，Postgres 只在 compose 网络内。生产栈用
`docker-compose.yml`（gateway-front 暴露 4000，LiteLLM 绑 `127.0.0.1:4001`）。

## 生图张数配额（TASK-2.5）

`gateway-front` 内嵌 `services/image-quota`（D7：只代理图片路由）。每个虚拟 key
每个 Asia/Shanghai 自然日成功出图 10 张；第 11 张返回 **422**
`image_quota_exhausted`（D5，消息带 `[YX:]` 前缀，`details` 含 `limit/used/
remaining/reset_at`）。计数在 Redis 用 Lua 原子预扣，成功按响应 `data[]` 实际张数
结算，明确的 4xx/5xx 释放，超时/连接中断保守保留并记入对账集合；空 `data[]` 视为
上游错误、不扣张数（D15）。自然日编码在 Redis key 上并带 TTL，**图片配额不需要
cron**。文本请求不经过配额。

```bash
cd deploy/gateway
./verify-quota.sh              # 独立起 mock 上游 + 临时 Redis + 网关，跑 13 组断言
KEEP_UP=1 ./verify-quota.sh    # 保留现场
```

调度说明：LiteLLM 的**货币预算**仍是滚动窗口，自然日清零依赖
`reset-daily-spend.sh` 在每天 00:00（Asia/Shanghai）执行（见 DEPLOY-PLAN 运维项）；
图片张数配额与它无关，由 key 上的日期与 TTL 自动翻篇。

## 本地验证（SPIKE-04，保留）

```bash
cd deploy/gateway
docker build -f Dockerfile.spike -t litellm-spike:local .   # 官方镜像可拉则不需要
./verify-spike04.sh          # 自动拉起 mock 上游 + compose，跑 7 组断言，结束清理
KEEP_UP=1 ./verify-spike04.sh  # 保留容器便于排查
```

脚本会验证：

1. 网关启动与健康检查
2. `minimax-text` 文本转发（`/v1/chat/completions`）
3. `/v1/images/generations` 原生路由
4. `/v1/images/edits` 原生 image-edit 路由的 multipart 透传（mock 端确认收到 image part）
5. 虚拟 key `rpm_limit` 触发 429 `throttling_error`
6. 虚拟 key `max_budget` 触发 422 `budget_exceeded`
7. mock 上游同时观察到两条图片路由

结果与原始响应写到 `/tmp/spike04/results/`，mock 收到的请求记录在
`/tmp/spike04/mock-upstream.jsonl`。

## 生产注意事项

- `image-generation` / `image-edit` 的 `model` 名（`REPLACE_IMAGE_MODEL`）必须换成
  M2 确认的 provider 模型 id。
- 不要在 `/v1/images/edits` 配 pass-through：该路径由 LiteLLM 原生路由占用，
  pass-through 路由只在路径空闲时注册。用 `model_info: {mode: image_edit}` 的模型
  条目即可透传 multipart。
- LiteLLM 会把单图字段 `image` 改写为 `image[]`，M2 首联时要确认上游接受该字段名。
- 按“生图张数”限额不是 LiteLLM 原生能力，需要前置换算服务或 custom hook，
  方案见 `docs/deploy/spike-04-report.md`。
