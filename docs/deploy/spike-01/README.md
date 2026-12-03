# SPIKE-01 测量脚本

本目录是 `docs/deploy/spike-01-report.md` 的可复现实验材料。所有脚本只在本机跑，
不调用真实付费模型、不生图、不碰 `3180`。

| 文件 | 作用 |
|---|---|
| `mock-llm.mjs` | 本地 OpenAI-compatible mock（默认 `127.0.0.1:8899`）。带 `tools` 的请求返回 `study_list_templates` 工具调用；工具结果回来后返回文本；标题生成请求返回文本 |
| `mock-llm.patch.yml` | `--patch` overlay：把 `llm-pi-ai` 指向 mock，`agent-default-model` 指向 `mock-model` |
| `chat-tool.mjs` | Playwright 驱动：打开带 token 的 URL → 新建对话 → 发送「请帮我查看有哪些研学模板可用」→ 截图 |
| `measure.sh` | 依次测基线/精简：启动 → 等 125s → 记 footprint/peak/RSS → 跑一次对话 → 等 125s → 再记 → kill |

## 前置

1. 独立 `DSH_HOME`（例如 `/tmp/spike01/dsh-home`），`profiles/study` 与 `profiles/study-lite` 各自有 `node_modules`；
2. 研学 mock 后端 `8896` 已在运行（只读调用 `study_list_templates`）；
3. `3190` 空闲；`3180` 生产实例不要动；
4. Playwright 可用（脚本里写的是本机 `/Users/wuliang/node_modules/playwright`，换机器需改路径）。

## 运行

```sh
node mock-llm.mjs &                       # 8899
DSH_HOME=/tmp/spike01/dsh-home \
  runtime/node_modules/.bin/dsh study \
  --patch mock-llm.patch.yml --port 3190 --no-open
# 打开日志里的 ?token=...，或直接跑 chat-tool.mjs
```

`measure.sh` 里的路径按本机写死，迁移时改 `Dsh`、`NODE_BIN`、`DSH_HOME` 三个变量。
