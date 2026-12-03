# LLM Gateway (LiteLLM) — 骨架与验证

SPIKE-04 的产出，作为 M2 TASK-2.1 的输入。**不含任何真实密钥**。

## 文件

| 文件 | 用途 |
|---|---|
| `docker-compose.yml` | 生产骨架：LiteLLM + Postgres；所有凭据从环境变量注入 |
| `litellm-config.example.yaml` | 生产配置骨架：文本 / 生图 / 编辑三条路由 |
| `.env.example` | 需要填写的环境变量清单（复制为 `.env`，不要提交） |
| `docker-compose.spike.yml` | SPIKE-04 实测用：LiteLLM + Postgres + 宿主机 mock 上游，不连真实 provider |
| `litellm-config.spike.yaml` | 实测用配置，指向 mock 上游 |
| `Dockerfile.spike` | 官方镜像拉不动时的替代构建（PyPI 同版本 LiteLLM） |
| `verify-spike04.sh` | 可重复执行的端到端验证脚本 |

## 本地验证（不调真实付费 API）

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
