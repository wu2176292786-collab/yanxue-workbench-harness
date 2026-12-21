# 仓库目录改名方案

状态：方案，未执行。2026-12-21 的整理只做了不改构建路径的部分（根目录 README、架构说明、遗留目录归档）。本文是会改构建路径的那部分，等并行会话都提交、且有一个不部署的窗口时再做。

## 为什么现在不做

- 目录路径写在 Dockerfile、compose 的构建上下文、CI、检查脚本和评测里。`study-mock` 这个路径在非文档文件里出现在 48 个文件中。
- 主工作区里有另一个会话未提交的 spawner 改动，本机还有约 50 个没有远端的分支。改名会让它们全部产生路径冲突。
- 服务器上的构建目录是按当前路径同步的。改名后第一次部署必须换新的构建目录，不能在旧目录上增量同步。

## 目标结构

```
platform/            平台层
  spawner/           ← services/spawner
  gateway-front/     ← services/gateway-front
  image-quota/       ← services/image-quota
  web-proxy/         ← services/web-proxy
  browser/           ← services/browser
  shared/            ← services/shared
backend/             业务后端
  study/             ← study-mock/server（含 artwork/press）
  photo-deck/        ← plugins/study-photo-deck/server
  handbook-render/   ← services/handbook-render
plugins/             Agent 运行时：只放装进实例的插件
deploy/              部署（不变）
docs/ evals/ scripts/ loadtest/ legacy/ experiments/
```

`plugins/study-photo-deck` 保留界面和 Agent 工具；它和 `backend/photo-deck` 共用的版式代码（`src/layouts.ts`、`treatments.ts` 等）留在插件里，服务按相对路径引用，或抽成两边都依赖的一个包。这一点在第 2 步动手前定。

## 步骤

每一步是一个独立的 PR，合并并部署验证后再做下一步。任何一步出问题都可以单独回退。

### 第 1 步：`study-mock` → `backend/study`

1. `git mv study-mock/server backend/study`，`study-mock/scripts` 并入 `backend/study/scripts`。
2. 改路径引用：
   - `deploy/cloud/docker-compose.yml` 里 study-backend 的 `build.context`
   - `backend/study/Dockerfile`、`artwork/press/Dockerfile` 里的 COPY 路径
   - `deploy/images/harness/Dockerfile` 和 `Dockerfile.dockerignore`（生图能力表 `image-model-capabilities.json` 从这里取）
   - `.github/workflows/check.yml`、`evals.yml`
   - `scripts/check.mjs`、`scripts/sync-studio-core.mjs`、`scripts/telemetry-report.mjs`、两个 `verify-*handbook*` 脚本
   - `evals/harness.mjs`
   - `start-mock.sh`（顺带改名为 `start-backend.sh`）
   - `.gitignore` 里的 `study-mock/data/` 等规则
3. 文档里的路径用一次全局替换更新；历史报告（`docs/reports`、`docs/deploy` 下带日期的记录）不改，它们记录的是当时的路径。
4. 验证：`node scripts/check.mjs --install` 全部通过；在预发环境从新路径构建 `yx-study-backend` 和 `yx-study-press`，跑 `deploy/cloud/smoke.sh`。
5. 部署：在服务器上新建构建目录，从 git 检出，不在旧的 `/root/yx-workbench-cloud` 上同步。

### 第 2 步：photo-deck 服务移出插件目录

1. 先定共用代码的归属（见上）。
2. `git mv plugins/study-photo-deck/server backend/photo-deck`。
3. 改 `deploy/images/photo-deck/Dockerfile` 的 COPY 路径、compose 的构建上下文、插件的 `workspace` 和 `start-workspace.sh` 脚本。
4. `sharp` 从插件的 devDependencies 移到 `backend/photo-deck/package.json` 的 dependencies，镜像不再单独安装。
5. 验证：photo-deck 的 36 个测试通过；预发环境里打开 PPT 工作区、生成一份、导出。

### 第 3 步：`services` → `platform`，handbook-render 归到 `backend`

1. `git mv services platform`，`git mv platform/handbook-render backend/handbook-render`。
2. 改 compose 里五个服务的 `build.context`、各 Dockerfile、CI 和 `scripts/check.mjs` 里的包发现逻辑（现在按 `plugins`、`services` 两个目录扫）。
3. `shared` 被三个服务用相对路径引用，目录一起移动后相对关系不变，仍要跑一遍类型检查确认。
4. 验证同第 1 步。

## 做之前要满足的条件

- 主工作区和其他工作区没有未提交的改动，本机没有远端的分支要么已推送，要么已确认废弃。
- 生产镜像带提交号标签，且能从 git 的某个提交重建出来。否则改名后无法确认新构建和旧构建等价。
- 有预发环境可以先部署验证。

## 不在这份方案里的事

下面这些是架构问题，不是目录问题，改名解决不了，另行决定：

- 研学后端从 JSONL 切到 PostgreSQL
- 商机雷达后台移出 spawner
- 团单数据迁回研学后端
- 三套 PPT 实现的取舍
- 去掉 spawner 代理里的在线补丁
