# M1 后半报告：本地 compose + 容器内端到端回归

- **任务**：TASK-1.3（本地 compose dev）、TASK-1.4（容器内 E2E + 重启恢复）
- **分支 / 提交基线**：`task/m1-container`，起点 `ed4a4b5`
- **环境**：macOS arm64（Darwin 25.6.0）、Docker Desktop、`docker compose v5.1.4`
- **日期**：2026-12-03（报告内时间均为本地时间）
- **红线遵守**：未触碰 3180 / 8896；未调用任何真实模型或生图；所有验证只连 compose 内的 mock。

---

## 1. 交付物

| 文件 | 说明 |
|---|---|
| `deploy/compose/docker-compose.dev.yml` | 单实例 + mock 研学后端 + mock-llm 的本地编排 |
| `deploy/compose/README.md` | 启动方式、环境变量、五个只读坑的对照说明 |
| `docs/deploy/m1/mock-llm.mjs` | 新增：Anthropic Messages 替身 + OpenAI 兼容生图替身（本地合成 PNG） |
| `docs/deploy/m1/mock-study-api.mjs` | 扩展：物料目录、模板详情/填充、项目创建/详情/物料行 |
| `loadtest/e2e/run-e2e.sh` | 可重复运行的 E2E 编排（起停、两阶段、日志断言、清理） |
| `loadtest/e2e/flow.mjs` | Playwright 主流程 + 重启恢复流程 |
| `loadtest/e2e/README.md` | 运行方式与验收结果 |
| `loadtest/e2e/screenshots/*.png` | 物料推荐、生图完成、审核交付、重启恢复四张截图 |
| `deploy/profiles/study-lite/cordis.patch.yml` | 修正：`dsh-study-material-design.stateFile` 指到可写目录 |

DEPLOY-PLAN 5.2 验收对照：

- **TASK-1.3**：`docker compose up` 后浏览器可用 ✅（`http://127.0.0.1:3181/?token=…`，首屏中文、可发对话）
- **TASK-1.4**：Playwright 跑通「新建会话 → 方案确认 → 物料确认 → mock 生图 → 审核交付」，
  重启容器后会话恢复 ✅；脚本可重复运行，全部通过 ✅

---

## 2. 编排设计

```
浏览器 ──127.0.0.1:3181──┐
                         ▼
                 ┌───────────────┐
                 │   instance    │  yx-harness:m1（只读 rootfs / uid 10001 / /data 卷）
                 └───┬───────┬───┘
     文本 + 生图      │       │   研学数据
                     ▼       ▼
              mock-llm    mock-study
              :8899       :8896
```

- 实例只通过 compose 服务名访问替身：`YX_GATEWAY_BASE_URL=http://mock-llm:8899`、
  `YX_IMAGE_GATEWAY_BASE_URL=http://mock-llm:8899/v1`、`YX_STUDY_API_BASE=http://mock-study:8896`。
- mock 与实例使用同一镜像的 Node 运行时（`entrypoint: ["node"]`），不额外拉取 node 镜像。
- mock 服务不发布端口；实例只发布到 `127.0.0.1`，默认 3181（E2E 用 3182）。
- 实例沿用镜像的只读约束：`read_only`、`tmpfs /tmp:noexec`、`/data` 命名卷、
  `no-new-privileges`，健康检查仍是镜像里的 `/opt/harness/bin/healthcheck.mjs`。

### 五个已知坑在 compose 形态下的状态

| 坑 | compose 下的保证 | 验证 |
|---|---|---|
| dsh 重写 `<profile>/cordis.yml` | profile 仍由入口脚本复制到 `/data/dsh-home/profiles/study-lite`；`/opt` 只读 | 实例 healthy，重启后 profile 正常 |
| `node_modules` 不能是符号链接 | 镜像内实体复制；入口脚本只把 4 个 `link:` 插件改为绝对链接 | 插件全部加载（7 个已安装插件） |
| `/tmp` noexec | compose 显式 `tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m` + 镜像 `NARB_DISABLE_NATIVE_CACHE=1` | 无 `failed to map segment` |
| pnpm 状态文件 0600 | 构建期 `chmod -R a+rX node_modules` | 非 root uid 10001 正常启动 |
| Linux 无 XDG Documents | profile 的 `documentsDirectory` + `YX_WORKSPACE_DIR=/data/workspace` | 新会话不停在「选择工作区」 |

### 本次新发现并修掉的一个坑

`dsh-study-material-design` 的「当前项目」状态文件默认写在插件安装目录的上一级。
镜像里 `/opt/harness` 只读，导致：

- `GET /study/api/workspace` 返回 500（浏览器反复重试）；
- `study_create_project` 内写状态文件也可能报 EROFS。

修法：在 `study-lite/cordis.patch.yml` 显式设置

```yaml
stateFile: !!js "process.env.YX_STUDY_STATE_FILE || ((process.env.DSH_HOME || ((process.env.HOME || '') + '/.dsh')) + '/study-workspace-state.json')"
```

镜像内即 `/data/dsh-home/study-workspace-state.json`（唯一可写卷）。修复前 E2E 的
`badResponses` 有 25 条 `/study/api/workspace 500`；修复后为 0。

---

## 3. 验证过程与结果

### 3.1 镜像重建

profile 配置变更后重新构建：

```sh
docker buildx build --platform linux/arm64 \
  -f deploy/images/harness/Dockerfile -t yx-harness:m1 --load .
```

第一次尝试遇到 Docker Hub `registry-1.docker.io … EOF`（本机已知的网络间歇问题）；
重试后成功，镜像 `yx-harness:m1`，大小 1.71 GB（linux/arm64）。
容器内确认新配置已进入镜像：

```
123:    stateFile: !!js "process.env.YX_STUDY_STATE_FILE || … '/study-workspace-state.json'"
```

### 3.2 compose 启动

```sh
docker compose -f deploy/compose/docker-compose.dev.yml up -d --wait --wait-timeout 240
```

三个服务 healthy；实例日志：

```
dsh web: http://172.28.0.4:3180/?token=[redacted]
[entrypoint] instance ready
```

浏览器打开 `http://127.0.0.1:3181/?token=<launch-token>` 可用，界面为中文。

### 3.3 端到端回归

```sh
bash loadtest/e2e/run-e2e.sh
```

退出码 **0**，末尾输出 `ALL E2E CHECKS PASSED`。

主流程（`--phase main`）：

```json
{
  "loaded": true, "htmlLang": "zh-CN", "newSession": true,
  "recommended": true, "imageGenerated": true,
  "reviewClick": { "clicked": true },
  "delivered": true, "hasProject": true, "ok": true
}
```

恢复流程（重启后 `--phase recover`）：

```json
{
  "recentEntryFound": true, "sessionRestored": true,
  "deliveredStillVisible": true, "projectStillVisible": true,
  "reviewStillRecorded": true, "ok": true
}
```

两个阶段：

- `consoleErrors`、`failedRequests`、`badResponses` 均为 **0**；
- mock-llm 日志可见完整链路：
  `study_list_materials → study_create_project → study_list_templates →
  study_fill_template → generate_image → POST /v1/images/generations → 文本交付`；
- 实例日志没有 EROFS / Internal Server Error / failed to import。

截图（`loadtest/e2e/screenshots/`）：

| 文件 | 内容 |
|---|---|
| `01-material-recommendation.png` | 物料推荐与「请回复我确认了策划方案和物料清单」 |
| `02-image-generated.png` | 生图完成、右侧执行图与「等待人工审核」 |
| `03-delivered.png` | 「审核通过」已点击、对话里出现交付文案、成果标记「已审核」 |
| `04-after-restart.png` | 容器重启后从「最近对话」打开，交付内容与项目仍在 |

### 3.4 可重复性

- `run-e2e.sh` 每次先 `down -v`，数据卷从空开始；本次连续多次运行结果一致。
- 恢复阶段使用重启后新生成的 launch token（每进程随机），不依赖旧 Cookie。
- 主流程、恢复流程各输出一份 JSON（`screenshots/main.json`、`recover.json`）供追溯。

---

## 4. macOS arm64 可移植性结论

- 本次验证全部在 macOS arm64 + Docker Desktop 上完成，镜像与容器均为 `linux/arm64`。
- compose 未写死平台；在 amd64 构建机上可直接构建 amd64 镜像（Dockerfile 基于
  `node:24-bookworm-slim`）。**linux/amd64 仍未在本机实测**，与 TASK-1.2 的结论一致。
- 构建期唯一的不稳定因素是 Docker Hub / apt 网络（本次仍出现一次 registry EOF，
  重试成功）；与代码和编排无关。
- compose 的 `build:` 使用宿主机默认平台。在 Apple Silicon 上首次 `up` 会自动构建
  arm64 镜像；CI/服务器上需按目标平台显式 `--platform` 构建。
- gVisor（runsc）下的行为未在 M1 复测，仍按 SPIKE-03 的结论留给 M4。

---

## 5. 遗留与注意

1. **生图比例与上游尺寸表**：profile 未配置 `openaiCompatSizes`，`dsh-image-gen`
   使用内置表（只列 1:1、3:2、2:3）。请求 3:4 时会被钳到 2:3，画布质量检查会提示
   「画面比例与要求不符」。E2E 为让链路干净，选用 2:3 的海报模板；真实部署若要支持
   3:4 / 4:3 等比例，应在网关或 profile 的 `openaiCompatSizes` 里补尺寸。
2. **mock 生图是合成 PNG**：只验证接线、附件落盘、画布读取与比例检查，不代表真实
   出图质量；真实 provider 的 `images/edits` 多格式分支未覆盖。
3. **compose dev 复用 `yx-harness:m1`**：profile 或插件改动后需要重新构建镜像，
   compose 不会因为源码变化自动重建（未做 bind mount，避免破坏镜像内的
   `node_modules` 实体复制）。
4. **重启恢复范围**：验证的是同一数据卷、同一实例的重启；跨机迁移、卷损坏恢复不在 M1。
5. **测试资源已清理**：dev 与 e2e 两套 compose 均已 `down -v`，3181/3182 无监听，
   3180 / 8896 未被触碰。

---

## 6. 复现命令

```sh
# 1) 构建镜像（profile/插件改动后）
docker buildx build --platform linux/arm64 \
  -f deploy/images/harness/Dockerfile -t yx-harness:m1 --load .

# 2) 本地开发编排
docker compose -f deploy/compose/docker-compose.dev.yml up -d --wait
docker compose -f deploy/compose/docker-compose.dev.yml \
  exec -T instance cat /data/dsh-home/run/launch-token

# 3) 一键端到端回归（含重启恢复）
bash loadtest/e2e/run-e2e.sh
```
