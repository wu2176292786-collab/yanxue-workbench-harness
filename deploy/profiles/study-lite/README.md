# study-lite（线上精简研学 profile）

面向「一个用户一个 Harness 实例」部署的精简研学 profile。基于 `dsh-home/profiles/study`
的同一组 bundle，在 profile 自己的 `cordis.patch.yml` 里关闭研学主流程用不到的产品面，
并把模型 / 生图 / 研学后端的地址改为从环境变量注入。

- **状态**：TASK-1.1 定稿（2026-12-03）。已在 3191 端口用本地网关替身跑通研学前置流程。
- **裁剪依据**：`docs/deploy/spike-01-report.md`（内存对比、关闭清单、风险）。
- **上游版本**：`@deepseek-ai/dsh 0.2.3-alpha.3`。
- **镜像**：`deploy/images/harness/`（TASK-1.2）。

## 文件

| 文件 | 说明 |
|---|---|
| `package.json` | bundle 列表与 4 个 `link:` 研学插件、`dsh-image-gen@0.12.5` |
| `cordis.yml` | profile 根，空数组；组合全部来自 bundle + patch |
| `cordis.patch.yml` | 线上配置：网关地址、虚拟密钥变量、重试上限、浅色主题、中文、裁剪层 |
| `pnpm-workspace.yaml` | 与 study profile 一致 |

## 环境变量（由容器入口脚本或本机测试注入）

| 变量 | 必填 | 说明 |
|---|---|---|
| `YX_GATEWAY_BASE_URL` | 是 | 文本模型网关基址，**不要带 `/v1`**（Anthropic Messages SDK 自行追加 `/v1/messages`） |
| `MINIMAX_CN_API_KEY` | 是 | pi-ai `minimax-cn` 路由固定的密钥变量名；值必须是网关签发的**虚拟密钥** |
| `YX_IMAGE_GATEWAY_BASE_URL` | 是 | 生图网关基址，**要带 `/v1`**（插件追加 `images/generations`、`images/edits`） |
| `DSH_IMAGE_GEN_OPENAI_COMPAT_KEY` | 是 | `dsh-image-gen` 硬编码的密钥变量名；值同为虚拟密钥 |
| `YX_STUDY_API_BASE` | 是 | 研学后端基址（契约 1 §4.4）。本机裸跑缺省回退 `http://127.0.0.1:8896` |
| `YX_WORKSPACE_DIR` | 否 | 首启默认工作区的 Documents 基址；镜像内为 `/data/workspace`，本机回退 `$HOME/Documents` |
| `YX_STUDY_STATE_FILE` | 否 | 研学「当前项目」状态文件；缺省为 `$DSH_HOME/study-workspace-state.json`（镜像内 `/data/dsh-home/…`）。不要指到只读的 `/opt`，否则 `/study/api/workspace` 会 500 |
| `YX_MANUAL_PYTHON` | 否 | 手册生成用 Python 绝对路径（镜像内默认 `/opt/harness/.tools/office-venv/bin/python`） |
| `YX_MANUAL_HOST_RUNTIME` | 否 | 含 `@deepseek-ai/libreoffice-kit` 的 runtime 目录（镜像内默认 `/opt/harness/runtime`） |
| `YX_MANUAL_OUTPUT_DIR` | 否 | 手册输出目录（镜像内默认 `/data/manual`） |

真实上游密钥（`MINIMAX_API_KEY`、`LITELLM_MASTER_KEY`、云厂商 AK/SK 等）**不得**进入实例；
容器入口脚本会在启动时检测并拒绝。

## 与 study profile 的差异

1. **模型**：`minimax-cn` 路由的 `baseURL` 改读 `YX_GATEWAY_BASE_URL`（缺省值仅用于本机调试）。
2. **生图**：`openaiCompatBaseURL` 改读 `YX_IMAGE_GATEWAY_BASE_URL`，缺省直接指向
   网关 `http://gateway:4000/v1`；**已删除公网 provider 回退**（TASK-2.5：没有网关
   就明确失败，不能绕过配额走真实付费链路）。每日张数由网关前置 quota service 按
   虚拟 key 统计（默认 10 张/自然日，Asia/Shanghai），第 11 张返回 422
   `image_quota_exhausted`。
3. **重试**：`retryPolicy` 从默认 5 次收紧为 normal 模式 2 次（500ms 起、8s 封顶、10% 抖动）。
4. **界面**：`ui-theme.preference: light` + `locale.preference: zh`。
5. **研学后端**：`dsh-study-material-design.studyApiBase` 改读 `YX_STUDY_API_BASE`。
6. **手册**：`dsh-study-manual` 的三个路径改为镜像内路径 / 环境变量。
7. **首启默认工作区**：显式设置 `workspace-controller.documentsDirectory`。上游在 Linux
   容器里取不到 XDG Documents 会抛错，新实例会停在「选择工作区」页。
8. **裁剪**：关闭 54 行非研学产品面（插件管理、MCP、Schedule、子代理、终端、Office Kit、
   OTel、推荐/反馈、未用设置页、额外预设）。逐项理由见 SPIKE-01 报告。

## 本机运行

```sh
# 1) 准备隔离 DSH_HOME：profiles/study-lite 的 node_modules 可用现有 study profile 副本，
#    并保证 ../../../../plugins 指向本仓库 plugins/（node_modules 里的 link: 是相对链接）。
# 2) 启动（3191，不碰生产 3180）
DSH_HOME=/tmp/m1-test/root/dsh-home \
YX_GATEWAY_BASE_URL=http://127.0.0.1:8899 \
MINIMAX_CN_API_KEY=dummy \
YX_IMAGE_GATEWAY_BASE_URL=http://127.0.0.1:8899/v1 \
DSH_IMAGE_GEN_OPENAI_COMPAT_KEY=dummy \
YX_STUDY_API_BASE=http://127.0.0.1:8896 \
  runtime/node_modules/.bin/dsh study-lite --host 127.0.0.1 --port 3191 --no-open
```

`docs/deploy/m1/mock-gateway.mjs` 是只监听本机的 Anthropic Messages 网关替身，
用于不产生费用的验收（`docs/deploy/m1/chat-flow.mjs` 跑完整对话断言）。

## 已知限制

- **Web 搜索/抓取仍直连公网**（`api.deepseek.com` / 目标站点）。M4 的「出站只允许网关与研学后端」
  白名单会让它失败；M2/M4 需要决定是否经网关转发或加入白名单。本任务未改动该行为。
- 生图只做接线，未调用真实生图（红线）。
- 手册生成依赖镜像内的 Python 与 LibreOffice Kit，本任务的验收流程未走到该步骤。
- 内存数据来自 SPIKE-01（macOS），Linux/gVisor 需 M6 复测。
