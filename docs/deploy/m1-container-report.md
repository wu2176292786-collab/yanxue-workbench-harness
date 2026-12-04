# M1 前半：study-lite profile 定稿 + 用户实例镜像

日期：2026-12-03  
任务：TASK-1.1（线上精简 profile）、TASK-1.2（用户实例镜像）  
分支：`task/m1-container`（worktree `m1-container`，基于 `main`）  
范围：不改 `upstream/`；不调用真实付费模型；不生图；未触碰运行中的 3180 / 8896。

## 一、结论

1. **TASK-1.1 通过。** `deploy/profiles/study-lite/` 已定稿：模型与生图基址改由环境变量注入
   （默认值仅用于本机调试）、`apiKeyEnv` 对应网关虚拟密钥、重试上限收紧到 2 次、浅色主题与
   中文默认。用该 profile 在 3191 端口起实例，以本地 Anthropic Messages 网关替身完成
   「新建对话 → 模型发起 `study_list_templates` → 研学后端返回 13 个模板 → 模型文本回复」，
   浏览器 0 console error、0 failed request，截图见 `docs/deploy/m1/profile-3191-chat.png`。
2. **TASK-1.2 通过（linux/arm64）。** `deploy/images/harness/` 多阶段构建成功；容器在
   `--read-only` + tmpfs 下启动，健康检查 `healthy`；运行用户 uid 10001；`/data` 可写、
   `/` 与 `/opt` 不可写；token 由入口脚本写入 `/data/dsh-home/run/launch-token`（0400）并从
   stdout 遮蔽；容器内跑通同一套研学前置流程。
3. **未验证项**：linux/amd64 构建、gVisor（runsc）、真实网关（LiteLLM）与真实生图。
   详见第七节。其中 amd64 构建与 runsc 已于 2026-12-04 云上验证，
   见 `docs/deploy/cloud-validation-report.md` 与 `docs/deploy/spike-03-report.md`。

## 二、交付物

| 路径 | 内容 |
|---|---|
| `deploy/profiles/study-lite/` | 定稿 profile（`cordis.patch.yml`、`package.json`、`README.md` 等） |
| `deploy/images/harness/Dockerfile` | 多阶段镜像（build / export / runtime） |
| `deploy/images/harness/entrypoint.mjs` | 环境校验、配置生成、profile 链接、token 捕获与遮蔽、信号转发 |
| `deploy/images/harness/healthcheck.mjs` | 契约 1 §7 的三层探针（liveness + readiness） |
| `deploy/images/harness/Dockerfile.dockerignore` | 精简构建上下文 |
| `deploy/images/harness/README.md` | 构建、运行、环境变量、目录与 token 约定 |
| `docs/deploy/m1/mock-gateway.mjs` | 本机网关替身（Anthropic Messages，含工具调用） |
| `docs/deploy/m1/mock-study-api.mjs` | 容器验证用研学后端替身（`GET /api/templates`） |
| `docs/deploy/m1/chat-flow.mjs` | Playwright 研学前置流程断言脚本 |
| `docs/deploy/m1/run-container-test.sh` | 容器验收脚本（只读 rootfs、非 root、token、健康、对话） |
| `docs/deploy/spike-01-report.md`、`docs/deploy/spike-01*/` | 从 `task/spike-01` 原样带入，作为本任务的裁剪依据 |

> SPIKE-01 的报告与脚本原本只在 `task/spike-01` 分支；为保证本报告的引用可解析，按原文件
> 原样复制进本分支（内容未改）。两分支合并时是相同内容，不应产生冲突。

## 三、TASK-1.1：study-lite 定稿

### 3.1 相对 SPIKE-01 草案的改动

| 项 | 草案 | 定稿 |
|---|---|---|
| 模型 `baseURL` | 无（走 pi-ai 目录默认 `https://api.minimaxi.com/anthropic`） | `!!js process.env.YX_GATEWAY_BASE_URL \|\| 'https://api.minimaxi.com/anthropic'`（生产必填） |
| 模型密钥 | `apiKeyEnv: MINIMAX_CN_API_KEY` | 保持不变；由入口脚本把 `YX_GATEWAY_VIRTUAL_KEY` 映射为该变量（契约 1 §4.3） |
| 生图 `openaiCompatBaseURL` | `https://creative.tokenfree.dev`（真实上游） | `!!js process.env.YX_IMAGE_GATEWAY_BASE_URL \|\| 'https://creative.tokenfree.dev'` |
| 重试 | 默认 normal 5 次 | `retryPolicy: normal, maxRetries: 2`，500ms 起、8s 封顶、10% 抖动 |
| 主题 | `light` | 保持 `light` |
| 语言 | 未设置（跟随浏览器） | `locale.preference: zh`（用户仍可在设置里改，写入 home 层） |
| 首启默认工作区 | 上游从 OS 的 Documents 目录派生 | `workspace-controller.documentsDirectory: !!js process.env.YX_WORKSPACE_DIR \|\| $HOME/Documents`：镜像内由 ENV 设为 `/data/workspace`；Linux 容器没有 XDG Documents 时上游会直接抛错、新实例停在「选择工作区」页 |
| 研学后端 | 插件 bundle 写死 `http://127.0.0.1:8896` | profile 覆盖 `studyApiBase: !!js process.env.YX_STUDY_API_BASE \|\| 'http://127.0.0.1:8896'` |
| 手册路径 | 本机绝对路径 | `YX_MANUAL_PYTHON` / `YX_MANUAL_HOST_RUNTIME` / `YX_MANUAL_OUTPUT_DIR`，镜像内默认 `/opt/harness/...` 与 `/data/manual` |
| `link:` 依赖 | 仓库相对路径 | **保留**：镜像按仓库同构布局（`/opt/harness/deploy/profiles/study-lite` + `/opt/harness/plugins`），相对链接在镜像内同样成立 |

裁剪层（54 行）未改动，依据与风险见 SPIKE-01 报告。

### 3.2 本机验证

环境：

| 项 | 值 |
|---|---|
| 运行时 | `@deepseek-ai/dsh 0.2.3-alpha.3`（复用 `harness-poc/runtime`，只读） |
| Node | v24.22.3（`harness-poc/.tools`） |
| DSH_HOME | `/tmp/m1-profile-fresh/dsh-home`（隔离、全新空 home，端口 3191） |
| 首启默认工作区 | 全新 home 下成功创建（`~/Documents/deepseek-harness/default-workspace`），输入框可编辑 |
| 模型 | `docs/deploy/m1/mock-gateway.mjs`，只监听 `127.0.0.1:8899`，实现 `/v1/messages` SSE 与 `study_list_templates` 工具调用 |
| 研学后端 | 已在运行的 `127.0.0.1:8896`（只读调用，未启动/停止它） |
| 浏览器 | Playwright headless Chromium |

启动命令（关键部分）：

```sh
DSH_HOME=/tmp/m1-profile-fresh/dsh-home \
YX_GATEWAY_BASE_URL=http://127.0.0.1:8899 \
MINIMAX_CN_API_KEY=dummy-virtual-key \
YX_IMAGE_GATEWAY_BASE_URL=http://127.0.0.1:8899/v1 \
DSH_IMAGE_GEN_OPENAI_COMPAT_KEY=dummy \
YX_STUDY_API_BASE=http://127.0.0.1:8896 \
  dsh study-lite --host 127.0.0.1 --port 3191 --no-open
```

> 说明：本机用 `harness-poc/plugins` 下已构建的插件产物（同一 `main` commit `421b33e`）；
> 本分支的插件源码没有 `lib/`（构建产物不入库），镜像内会从源码重新构建。

结果：

| 检查 | 结果 |
|---|---|
| 启动 | 成功，`dsh web: http://127.0.0.1:3191/?token=…`，无插件导入失败 |
| 页面加载 | 成功，`document.documentElement.lang = zh-CN` |
| 中文默认 | 把浏览器 locale 设为 `en-US` 后界面仍为中文（证明来自 profile，不是浏览器） |
| 首轮模型调用 | mock 网关收到 `POST /v1/messages`，`stream=true`，工具清单含 `study_list_templates` |
| 工具调用 | `study_list_templates` 真实请求 8896，返回 **13 个模板**（`tpl_seed_ai-lab` 等） |
| 工具结果回传 | 第二轮请求携带 `tool_result`，模型返回文本 |
| console error | 0 |
| failed request | 0 |

Playwright 断言脚本输出（节选）：

```json
{
  "url": "http://127.0.0.1:3191/?token=[redacted]",
  "steps": { "loaded": true, "htmlLang": "zh-CN", "sent": true, "mentionsTemplates": true },
  "consoleErrors": [],
  "failedRequests": [],
  "ok": true
}
```

`dsh study-lite --dump-config` 确认三个 `!!js` 表达式按预期出现在组合结果中，
`retryPolicy.maxRetries: 2`、`locale.preference: zh` 均在栈内。

## 四、TASK-1.2：用户实例镜像

### 4.1 镜像结构

`deploy/images/harness/Dockerfile` 三阶段：

| 阶段 | 内容 |
|---|---|
| `build` | `node:24-bookworm-slim` + `python3 make g++`；`npm ci` 安装 `@deepseek-ai/dsh@0.2.3-alpha.3` 依赖；对 4 个研学插件 `npm ci && npm run build`（tsdown）；在 `plugins/` 根安装插件共用的 `@deepseek-ai/dsh-tools` / `@deepseek-ai/dsh-llm`；`pnpm install` 安装 profile 依赖（`dsh-image-gen` + 4 个 `link:` 插件） |
| `export` | 只复制插件的运行时文件（`package.json`、`cordis.patch.yml`、`lib/`、`vendor/`、`references/`、`skills/`），构建期 node_modules 与 src 不进入最终镜像 |
| `runtime` | `node:24-bookworm-slim` + bubblewrap/util-linux + Python venv（`python-docx` 等）；复制 runtime、插件、profile、入口脚本；uid 10001 的 `harness` 用户；`/data` 为唯一可写目录 |

镜像内布局刻意与仓库同构：

```
/opt/harness/runtime/                       # dsh 依赖
/opt/harness/plugins/                       # 4 个研学插件 + 共用 dsh-tools/dsh-llm
/opt/harness/deploy/profiles/study-lite/    # profile（含 node_modules）
/opt/harness/bin/entrypoint.mjs
/opt/harness/bin/healthcheck.mjs
```

这样 profile `package.json` 里的 `link:../../../plugins/*` 相对路径在镜像内仍然成立，
无需改依赖声明；`$DSH_HOME/profiles/study-lite` 只是指向它的符号链接，每次启动重建。

### 4.2 入口脚本

`entrypoint.mjs` 在 `exec dsh` 之前：

1. 校验必填环境变量（缺失只报变量名）；
2. 拒绝真实密钥变量（`MINIMAX_API_KEY`、`LITELLM_MASTER_KEY`、`TENANT_TOKEN_SECRET`、
   云厂商 AK/SK 等）；
3. 把 `YX_GATEWAY_VIRTUAL_KEY` 映射到 `MINIMAX_CN_API_KEY` 与
   `DSH_IMAGE_GEN_OPENAI_COMPAT_KEY`（这两个名字由 provider 与插件固定）；
4. 建目录、把 profile 复制到 `$DSH_HOME/profiles/study-lite`（dsh 要回写 `cordis.yml`，
   目录必须可写）、把 4 个 `link:` 插件改成指向 `/opt` 的绝对链接、首次启动写入
   `$DSH_HOME/cordis.patch.yml`（默认语言）；
5. 若注入 `YX_TENANT_TOKEN`，写 `$DSH_HOME/../tenant/token`（0400），不打印；
6. 从 stdout 逐行捕获 `?token=`，写 `/data/dsh-home/run/launch-token`（0400），
   并把转发到容器日志的 token 替换为 `[redacted]`；
7. 用 token 做一次页面交换，成功后写 `run/ready`；
8. 收到 SIGTERM/SIGINT 转发给子进程，10 秒后 SIGKILL；退出时清理 run/ 下三个文件。

Spawner 读取约定（容器内 / 卷内）：

| 文件 | 权限 | 内容 |
|---|---|---|
| `/data/dsh-home/run/launch-token` | 0400 | 当前进程的 launch token |
| `/data/dsh-home/run/bind-host` | 0600 | 实例监听的具体 IP |
| `/data/dsh-home/run/ready` | 0600 | 就绪时间（ISO 8601） |

这与 SPIKE-02 的结论一致：token 无法固定指定，只能从 stdout 捕获；区别是把 token 的
交付位置从「Spawner 解析日志」改为「入口脚本写 0400 文件 + 日志遮蔽」，避免 token 进入
容器日志。

### 4.3 健康检查

`healthcheck.mjs` 按契约 1 §7 执行三层探测，不触发模型调用：

- `GET /connect`（无 token）→ 401；
- `GET /?token=<launch-token>` → 303 + `Set-Cookie`；
- `GET /` 带页面 Cookie → 200 `text/html`。

`HEALTHCHECK --interval=30s --timeout=8s --start-period=60s --retries=3`。

### 4.4 只读根文件系统与非 root

- `--read-only` + `--tmpfs /tmp`；`/data` 命名卷是唯一持久可写目录；
- `USER harness`（uid 10001）；
- profile 原件与 runtime 在 `/opt`，只读；entrypoint 不向 `/opt` 写入。profile 的工作副本
  在 `/data/dsh-home/profiles/study-lite`（dsh 会重写其中的 `cordis.yml`），
  `node_modules` 也随副本落在卷内（原因见 §5.3）。

### 4.5 构建与运行结果

构建环境：macOS arm64（Darwin 25.6）、Docker Desktop、buildx，目标平台 `linux/arm64`。

| 项 | 结果 |
|---|---|
| `docker buildx build --platform linux/arm64 …` | 成功（`BUILD_EXIT=0`） |
| 镜像 | `yx-harness:m1`，**1.71 GB**，`arm64/linux` |
| 构建耗时 | 首次完整构建约 8 分钟（apt 40s + runtime `npm ci` 80–160s + 4 个插件构建 + profile 安装）；后续增量重建 1–2 分钟 |
| 基础镜像 | `node:24-bookworm-slim`（Node 24.23.0） |
| 入口 / 用户 | `node /opt/harness/bin/entrypoint.mjs` / `harness`（uid 10001） |

运行验收（`docs/deploy/m1/run-container-test.sh`，最新一次输出
`/tmp/m1-test/container-run9.log`；脚本退出码 0，末行 `ALL CHECKS PASSED`）：

| 检查 | 结果 |
|---|---|
| 只读 rootfs + `--tmpfs /tmp:noexec` | 容器启动成功 |
| `HEALTHCHECK` | `healthy`（约 8–10s 内；上限 120s） |
| 运行用户 | `id -u` = 10001（非 root） |
| `/opt`、`/` 写入 | 均失败（只读校验通过） |
| `/data` 写入 | 成功 |
| `run/launch-token` | `400 harness`（0400，owner 为运行用户） |
| `run/ready` | `2026-12-03T17:48:29Z` |
| stdout token 遮蔽 | 无明文 token（正则校验） |
| 插件导入 | 无 `failed to import`，无 “did not activate” |
| 页面 | 加载成功，`htmlLang = zh-CN` |
| 对话链路 | 发送成功；`study_list_templates` 工具调用经 `/study/api/*` 代理到研学后端替身；工具结果回传模型；模型文本回复上屏 |
| 网关替身记录 | 请求 1：17 个工具、`-> tool_use study_list_templates`；请求 3：`toolResult=true` → 文本 |
| console error / failed request / 4xx-5xx | **0 / 0 / 0** |
| 截图 | `docs/deploy/m1/container-chat.png` |

容器内实际执行的关键命令与产物：

```text
uid=10001
400 harness                     # launch-token 权限与属主
2026-12-03T17:48:29.462Z        # run/ready
ALL CHECKS PASSED
```

验收脚本会清理容器、命名卷与两个本地替身；不会触碰 3180 / 8896。

## 五、未完成事项与风险

### 5.1 本任务明确未做

| 项 | 原因 | 建议 |
|---|---|---|
| 真实 LiteLLM 网关联调 | SPIKE-04 已记录本机拉取 LiteLLM 镜像失败；本机验收用 Anthropic Messages 协议替身 | TASK-2.1 部署网关后，把 `YX_GATEWAY_BASE_URL` 指过去，重跑 `run-profile-test.sh` 即可回归 |
| 真实生图 | 任务红线（不真付费） | TASK-2.5 / SPIKE-04 后续，用极小成本验收 |
| linux/amd64 构建 | 本机是 arm64；QEMU 下 npm 原生模块与 700MB 依赖构建成本高 | ✅ 2026-12-04 已在云上 amd64 原生构建并验收，见 `cloud-validation-report.md` |
| gVisor（runsc） | 属 M4 / SPIKE-03 | ✅ 2026-12-04 已云上复测 bubblewrap、node-pty、只读 rootfs，见 `spike-03-report.md` |
| 手册生成（DOCX/PDF） | 验收流程停在生图前，未触发 | 镜像已装 python-docx 与 libreoffice-kit；TASK-1.4 端到端时验证 |
| 长会话/多会话内存 | 属 M6 | 压测补样本 |

### 5.2 跨任务风险

1. **Web 搜索/抓取与出站白名单冲突。** study-lite 仍保留 web 工具，搜索直连
   `api.deepseek.com`、抓取直连目标站点；M4 的「出站只允许网关与研学后端」会让它们失败。
   需要在 M2/M4 决定：经网关转发、加入白名单，或从 preset 移除 web 工具。
2. **`dsh-study-agui-bridge` 仍带静态 `bridgeToken`。** 插件 bundle 的 `cordis.patch.yml`
   里是验证用固定令牌，镜像会原样带入，所有实例共享。TASK-5.2 必须换成按租户签发的短期凭据，
   否则租户隔离不完整。本任务未改动该行为（超出 TASK-1.1/1.2 范围）。
3. **生图按张数限额未实现。** 本任务只把生图 baseURL 指向网关；SPIKE-04 建议的
   quota service / hook 属 TASK-2.5。
4. **网关自然日窗口。** LiteLLM `budget_duration` 是滚动窗口，TBD-1 要求 Asia/Shanghai
   自然日；属 TASK-2.2。
5. **Profile 在只读根文件系统下的设置写入。** 语言/模型等设置由 Host settings 服务持久化；
   按 `dsh-client-locale` 文档写入 `$DSH_HOME/cordis.patch.yml`（可写），但未在容器里逐项
   验证所有设置页的写入路径。若某项写 profile 层会失败，需要在 entrypoint 里把该路径指向
   `/data`。
6. **镜像依赖层不含 pnpm lockfile。** study-lite 草案没有 `pnpm-lock.yaml`，镜像内
   `pnpm install` 会解析 `dsh-image-gen@0.12.5` 的传递依赖最新兼容版本。若需完全可复现，
   应在仓库补一份 lockfile。
7. **镜像 1.71 GB，每次启动复制约 40 MB profile。** 主要体积是 dsh 运行时依赖与 Python
   venv；启动实测 8–10 秒内 healthy。M6 若按容器密度计成本，可考虑把 runtime 依赖拆成
   共享层（只读镜像本身已可共享）或压缩 venv；profile 复制若成为瓶颈，可加版本标记只在
   镜像版本变化时复制。

### 5.3 构建与运行坑（如实记录）

**构建网络。** 本机 Docker 出网经代理，`deb.debian.org:80` 出现间歇性 `unexpected EOF`
（SPIKE-04 的 registry EOF 同类问题；`registry-1.docker.io` 的 metadata 请求也偶发 EOF，
重试即可）。处理：

- 移除 `# syntax=` 前端指令（避免拉取 `docker/dockerfile` 元数据失败）；
- apt 改用 `mirrors.aliyun.com`（可用 `--build-arg APT_MIRROR=deb.debian.org` 切回）；
- apt 整轮重试 20 次 + `Acquire::Retries=5`；
- npm 增加 `--fetch-retries=10`（pnpm 12 不支持该参数）。

这些是环境适配，不改变镜像语义。

**运行期问题（只读 rootfs 下逐个暴露，均已修复）。**

1. **dsh 每次启动都重写 `<profile>/cordis.yml`。** 最初把 `$DSH_HOME/profiles/study-lite`
   做成指向只读 `/opt` 的符号链接，启动即 `EROFS: read-only file system`。改为每次启动把
   profile 复制到 `/data`（约 40 MB，见下一条）。
2. **只复制顶层、把 `node_modules` 留成符号链接仍然不行。** dsh 的模块路由以「真实路径是否
   在 profile 目录内」判定 profile 作用域；`node_modules` 指向 `/opt` 后，`dsh-image-gen` 的
   真实路径落在作用域外，它导入 `@deepseek-ai/cordis` 不会被重定向到运行时副本，报
   `ERR_MODULE_NOT_FOUND`。最终把整个 profile（含 `node_modules`）实体复制进 `/data`，
   只把 4 个 `link:` 插件改成指向 `/opt/harness/plugins/*` 的绝对链接。
3. **`/tmp` 是 `noexec`。** `node-addon-native-custom-loader` 默认把 `.node` 复制到 `$TMPDIR`
   再 `dlopen`，报 `failed to map segment from shared object`。镜像设
   `NARB_DISABLE_NATIVE_CACHE=1`，直接从只读 `/opt` 加载。
4. **pnpm 写的 `.pnpm-workspace-state-v1.json` 是 0600（root）。** 非 root 入口脚本复制
   `node_modules` 时 `EACCES`。构建期 `chmod -R a+rX node_modules`。
5. **Linux 容器没有 XDG Documents 目录。** 上游 `defaultWorkspaceDirectory` 取不到时抛
   “system Documents directory is unavailable”，新实例停在「选择工作区」页、输入框不可编辑。
   study-lite 显式设置 `workspace-controller.documentsDirectory`。

> 说明：第 1、2、3、5 条都不是镜像脚本写错，而是只读/无 XDG 环境下上游假设不成立；
> 它们对任何“每用户一个容器”的部署都成立，值得回写给上游（理想是 profile 可写目录与
> 文档目录都可配置，或 native 二进制不从 tmpdir 加载）。

另有一个构建正确性坑：`ARG DSH_VERSION` 原本只声明在第一个 `FROM` 之前。Docker 的
`ARG` 在 `FROM` 之后默认不可见（实测 `RUN echo "[$XV]"` 为空），于是
`@deepseek-ai/dsh-tools@${DSH_VERSION}` 会退化成 `@deepseek-ai/dsh-tools@`，npm 按
`latest` 安装了 `0.0.1-rc.1`，与 runtime 的 `0.2.3-alpha.3` 不匹配。已在
`build` 阶段内重新声明该 ARG，并加了一步版本断言（不一致直接构建失败）。

还有一个参数兼容问题：pnpm 12.14.0 不接受 `--fetch-retries`（它只认 `--fetch-warn-timeout-ms`），
第一次构建在 profile 安装层直接 exit 2；去掉该参数后通过（pnpm 自身有重试）。

## 六、复现

### 6.1 profile（TASK-1.1）

```sh
# 需要 harness-poc 的 runtime 与已构建插件、Playwright、8896 mock 后端
bash docs/deploy/m1/run-profile-test.sh
```

脚本会建隔离 DSH_HOME、起本地网关替身、在 3191 起实例、跑 Playwright 断言，退出时清理。

### 6.2 镜像（TASK-1.2）

```sh
docker buildx build --platform linux/arm64 \
  -f deploy/images/harness/Dockerfile -t yx-harness:m1 --load .
bash docs/deploy/m1/run-container-test.sh
```

`run-container-test.sh` 会：起本地网关/研学后端替身（8901/8902）→ 以只读 rootfs 起容器
（发布到 127.0.0.1:3181）→ 等健康检查 → 验证非 root / 只读 / token 文件 / 日志遮蔽 →
跑同一套对话断言 → 清理容器、卷与替身。

单条手工检查：

```sh
docker exec <name> id -u
docker exec <name> sh -c 'touch /opt/x'          # 应失败
docker exec <name> cat /data/dsh-home/run/launch-token
docker inspect --format '{{.State.Health.Status}}' <name>
```

### 6.3 端口与隔离

本任务所有测试实例使用 3191（profile）/ 3181（容器发布）/ 8899、8901、8902（本地替身）；
未启动、停止或配置 3180 与 8896。

## 七、遗留与待办

1. **TASK-1.4**：容器内完整端到端（方案确认 → 物料确认 → mock 生图 → 审核交付）与重启恢复；
   本任务只覆盖到「模板检索/对话」前置步骤。
2. **TASK-2.1 之后**：用真实 LiteLLM 网关替换 `mock-gateway.mjs` 回归 profile；验证
   `retryPolicy` 在真实 429/5xx 下的行为。
3. **M4**：只读 rootfs + 出站白名单 + runsc 下复测；决定 web 搜索的处置。
   （2026-12-04 已完成云上复测，见 `cloud-validation-report.md`；遗留产品决策：
   gVisor 下是否启用 `DSH_PERMISSION_MODE=danger-full-access`。）
4. **TASK-5.2**：插件租户凭据，替换 `study-agui-bridge` 的静态 token。
5. **构建**：在 amd64 机器上复跑镜像构建与验收（2026-12-04 已通过，见
   `cloud-validation-report.md`）；补 `pnpm-lock.yaml` 以固定传递依赖。
6. **上游反馈**：§5.3 的运行期假设（profile 目录可写、Linux Documents、native 缓存依赖
   tmpdir、模块路由按真实路径判作用域）都适合回写给 Harness；镜像侧的绕行方案可作为
   上游修复前的临时解。
7. **文档**：`DEPLOY-PLAN.md` 的 TASK-1.1/1.2 状态可由协调方更新；本报告不修改计划文档。
