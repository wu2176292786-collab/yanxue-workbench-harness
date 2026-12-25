# 用户 Harness 实例镜像（TASK-1.2）

一个用户一个容器：Node 24 + `@deepseek-ai/dsh@0.2.3-alpha.3` + `study-lite` profile。
根文件系统只读，`/data` 是持久化可写目录，进程以非 root（uid 10001）运行。

## 构建

本机是 macOS arm64，构建 Linux 镜像时必须显式声明平台；构建上下文是仓库根：

```sh
docker buildx build --platform linux/arm64 \
  -f deploy/images/harness/Dockerfile -t yx-harness:m1 --load .
```

`Dockerfile.dockerignore` 会把 app/、miniprogram/、upstream/、dsh-home/ 等排除出上下文。
多阶段构建：

| 阶段 | 作用 |
|---|---|
| `build` | `npm ci` 安装 runtime 依赖；对 study-lite 列出的研学插件 `npm ci && npm run build`；`pnpm install` 安装 profile 依赖；在 `plugins/` 根安装插件共用的 `@deepseek-ai/dsh-tools` / `dsh-llm` |
| `export` | 只保留插件运行时文件（`lib/`、`vendor/`、`references/`、`skills/`、`cordis.patch.yml`、`package.json`），丢弃构建期依赖，源码仅供管理台的只读快照使用 |
| `runtime` | `node:24-bookworm-slim` + bubblewrap/util-linux + Python venv（python-docx 等）；复制 runtime、插件、profile、入口脚本、平台参考图（`template-refs/` → `/opt/harness/template-refs`）；建非 root 用户与 `/data` |

### 多租户生产版

用 `--build-arg STUDY_PROFILE=study-production` 构建生产候选。默认仍构建 `study-lite`。生产版与 `study-experts` 共用插件清单、依赖锁及消息接收和模型请求补丁。只有 EXP-09 镜像应用 wuliang 专用补丁。生产版沿用原卷，读取目录中仍可用的个人模型选择，禁止试点凭据、试题绑定与自定义专家目录。

生产启动要求调度器设置 `YX_STUDY_PRODUCTION=1` 并提供正式项目服务、实例编号和专用只读目录令牌。目录必须返回 `studyProfile=study-production`、可用文字模型以及空的停用列表。工作台仅接受调度器已核对的团单、实景 PPT、业务本体和企业资料插件。在复制工作台配置前，验证同源下载路径与 SHA-256。解包后核验包名和版本。配置、鉴权、下载或安装异常均终止启动。调度器应将用户切回上一批已验证的镜像与目录配置，保留原卷。

普通启动校验首签与原卷内凭据的租户和实例归属，使用更新的凭据请求正式项目服务核验签名。预热启动要求 `YX_TENANT_ID=__prewarm__`，无首签且卷内无租户凭据，由调度器认领时补签。工作台和健康检查均须验证七位专家。生产目录令牌只在开启物料后台任务后由工作台继续读取价格。

## 运行

```sh
docker run --rm -p 127.0.0.1:3181:3180 \
  --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
  -v yx-instance-data:/data \
  -e YX_GATEWAY_VIRTUAL_KEY=local-test-virtual-key \
  -e YX_GATEWAY_BASE_URL=http://gateway:4000 \
  -e YX_IMAGE_GATEWAY_BASE_URL=http://gateway:4000/v1 \
  -e YX_STUDY_API_BASE=http://study-backend:8896 \
  yx-harness:m1
```

生产环境不 publish 端口（`-p` 仅本机验证用），实例只在 `tenant-net` 内由 Spawner 访问。

### 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `YX_GATEWAY_VIRTUAL_KEY` | 是 | 网关签发的每用户虚拟密钥；入口脚本同时写入 `MINIMAX_CN_API_KEY` 与 `DSH_IMAGE_GEN_OPENAI_COMPAT_KEY` |
| `YX_GATEWAY_BASE_URL` | 是 | 文本模型网关基址，不带 `/v1` |
| `YX_IMAGE_GATEWAY_BASE_URL` | 是 | 生图网关基址，带 `/v1` |
| `YX_STUDY_API_BASE` | 是 | 研学后端基址 |
| `YX_TENANT_TOKEN` / `YX_TENANT_TOKEN_FILE` | 否 | 普通实例使用首签，业务进程读取 0400 文件，续签无需重启 |
| `YX_EXPERT_PILOT_TOKEN` | 仅试点 | 试点独立首签，禁止同时传入普通首签。调度器在启动前验证镜像自带的 `yx.study-profile=study-experts` 标签。旧试点镜像需重建 |
| `YX_DEFAULT_LOCALE` | 否 | 首次启动写入的界面语言，默认 `zh` |
| `YX_WORKSPACE_DIR` | 否 | 首启默认工作区的 Documents 基址；镜像内默认 `/data/workspace`（上游在 Linux 上取不到 XDG Documents 会直接报错，必须显式给） |

入口脚本会拒绝 `MINIMAX_API_KEY`、`LITELLM_MASTER_KEY`、`TENANT_TOKEN_SECRET`、`YX_BROWSER_PROOF_KEY`、`YX_STUDENT_A5_BROWSER_PROOF_KEY`、
云厂商 AK/SK 等真实密钥（只报变量名，不打印值）。

### 目录

| 路径 | 权限 | 说明 |
|---|---|---|
| `/data` | rw（命名卷） | 持久化可写目录 |
| `/data/dsh-home` | rw | `DSH_HOME`：会话、凭据、缓存、日志 |
| `/data/workspace` | rw | 进程 cwd |
| `/data/home` | rw | `HOME` |
| `/data/manual` | rw | 手册输出 |
| `/data/tenant/token` | 0400 | 普通实例租户 JWT（若注入），保留有效期更长的在线续签 |
| `/tmp/yx-pilot-tenant/token` | 0400 | 仅试点。首签和续签写入容器私有的 tmpfs，目录权限 0700。停机后由调度器重建并重新签发 |
| `/data/dsh-home/profiles/study-lite` | rw | profile 副本（约 40 MB）；dsh 每次启动都会重写其中的 `cordis.yml`，所以不能指向只读 `/opt` |
| `/opt/harness` | ro | runtime、插件、profile 原件、入口脚本 |

## Token 约定（SPIKE-02 结论）

上游 0.2.3-alpha.3 无法固定 launch token，只能从 stdout 捕获；token 每进程随机。
入口脚本因此：

1. 逐行读取 `dsh` 的 stdout/stderr；
2. 匹配 `?token=...`，把 token 写入 `/data/dsh-home/run/launch-token`（0400）；
3. 在转发到容器日志前把 token 替换为 `[redacted]`；
4. 同时写 `run/bind-host`；就绪后写 `run/ready`（ISO 时间）；
5. 进程退出时删除这三个文件。

Spawner 应读取 `/data/dsh-home/run/launch-token`（同容器内或挂载卷），**不要**从日志抓 token。

## 健康检查

`HEALTHCHECK` 调用 `/opt/harness/bin/healthcheck.mjs`，按契约 1 §7 执行：

- `GET /connect`（无 token）→ 期望 `401`；
- `GET /?token=<launch-token>` → 期望 `303` + `Set-Cookie`；
- `GET /` 携带页面 Cookie → 期望 `200 text/html`。

不触发任何模型调用。

## 启动参数

入口脚本固定执行：

```sh
node /opt/harness/runtime/node_modules/.bin/dsh study-lite \
  --host <容器主网卡 IPv4> --port 3180 --no-open \
  [--trusted-host <YX_INSTANCE_HOST>]
```

`--host` 必须是具体 IP（`dsh-host-webserver` 拒绝 `0.0.0.0`/`::`）。
Spawner 注入 `YX_INSTANCE_HOST`（每实例随机子域名）时，入口脚本把它声明为
`--trusted-host`：否则 dsh 的 Host/Origin 栅栏会对反向代理带来的 Host 返回
403，契约 v0.2 的 `GET /` 无凭据 401 健康检查无法通过（TASK-3.3 实测发现）。
未启用 TLS——TLS 在 Caddy/Spawner 终止。

## 只读根文件系统下的两个约束

1. **profile 必须可写。** dsh 的 Loader 每次启动都会把空的 `cordis.yml` 写回
   `<profile>/`。入口脚本因此把整个 profile（含约 40 MB 的 `node_modules`）复制到
   `/data/dsh-home/profiles/study-lite`，再把 所有 `link:` 插件改成指向
   `/opt/harness/plugins/*` 的绝对链接。注意：dsh 的模块路由用「真实路径是否在
   profile 目录内」判定作用域，所以 `node_modules` 也不能只是符号链接。
2. **`/tmp` 是 `noexec`。** `node-addon-native-custom-loader` 默认把
   `node-addon-require-builtin` 的 `.node` 复制到 `$TMPDIR` 再 `dlopen`，在 noexec
   挂载上会报 “failed to map segment from shared object”。镜像设置
   `NARB_DISABLE_NATIVE_CACHE=1`，直接从只读的 `/opt` 加载。

## 平台与可移植性

- 镜像基于 `node:24-bookworm-slim`（Debian glibc），支持 linux/amd64 与 linux/arm64。
- 本机只验证了 `linux/arm64`（macOS arm64 原生运行）；`linux/amd64` 需要在 amd64 构建机
  或 QEMU 下复测，见 `docs/deploy/m1-container-report.md`。
- 生产若用 gVisor（runsc），bubblewrap 的可用性需按 SPIKE-03 结论复测。

## 插件清单和管理台镜像

所选镜像配置的 package.json 中的 dsh-study-* bundles 决定构建与导出顺序。构建时核对 link 依赖、插件名和导出的入口文件。源码与实际导出的文件摘要一起写入镜像内仅 root 可读的 /opt/harness/builtin-plugin-inventory.json。Spawner 使用 HARNESS_IMAGE 构建参数从该镜像复制清单。两个镜像应使用同一批次的不可变标签，回滚时也要成对回滚。开发环境直接读取源码，不依赖上次的 lib 目录。

从仓库根目录执行 sh deploy/images/harness/verify-inventory.sh 实例镜像标签 管理台镜像标签，逐一对比运行文件和管理台快照。该校验不启动应用。deploy/cloud/deploy.sh 已在启动服务前执行。动态上传的团单插件仍走单独的发布包，不计入镜像内置清单。
