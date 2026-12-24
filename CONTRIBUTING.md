# CONTRIBUTING

本仓库是「研学实践宝」多用户云端部署 POC 的工作仓库。规划见 [DEPLOY-PLAN.md](DEPLOY-PLAN.md)，任务卡见 [docs/deploy/taskspecs/](docs/deploy/taskspecs/)。

## 1. 分支约定

- 主干是 `main`，它等于生产应当运行的代码。2026-12-21 之前主干是 `task/cloud-wave2`，该分支保留作过渡，不再接收新的 PR。禁止直接向 `main` 推送，所有改动走 PR。
- 服务器上不改代码。线上需要的改动先进分支、过 PR，再从 git 构建部署；发现服务器上有仓库里没有的改动，先收进仓库再继续。
- `task/<ID>-<简述>`：每个任务一个分支，例如 `task/0.1-git-init`、`task/3.3-instance-lifecycle`。
- 一个任务 = 一个 worktree = 一个分支。任务完成后提 PR，合并前由评审智能体交叉评审。

新任务按[任务登记与交付](docs/agents/issue-tracker.md)选择基准、创建工作树并记录验收结果。

## 2. 提交规范

提交信息用 `type(scope): 摘要`，例如：

```
feat(deploy): 新增 harness 用户实例镜像
fix(study-mock): 修正模板分页越界
docs(deploy): 补充 SPIKE-03 结论
```

常用 type：`feat` / `fix` / `docs` / `refactor` / `test` / `chore`。

## 3. 目录所有权（DEPLOY-PLAN 第 7 节摘要）

- 一个任务只改第 4 节分配给它的目录。需要改别人的目录时，先在 `docs/deploy/contracts/` 提接口契约变更，由该目录负责人实现。
- **禁止修改**：`upstream/`（上游只读副本）、他人正在进行中的分支、`dsh-home/sessions/` 等运行数据。
- 目录规划（每个目录对应哪一层、生产上是什么，见 [README.md](README.md)）：

```
upstream/                     # 只读，不修改，不入库（获取方式见 docs/deploy/upstream.md）
plugins/                      # 研学插件（装进实例的界面和 Agent 工具）
dsh-home/profiles/study/      # 本机开发 profile（只提交配置结构）
deploy/                       # 部署：镜像 / profile / gateway / caddy / compose / security
services/                     # 平台层服务：spawner / gateway-front / web-proxy / browser 等
study-mock/                   # 研学数据后端（生产服务，目录名是历史遗留）
evals/                        # Agent 评测
loadtest/                     # k6 场景脚本与报告
docs/                         # 架构、计划、部署契约与记录、一次性报告
legacy/ experiments/          # 早期验证代码和实验快照，不参与生产构建
```

## 4. 密钥禁令（强制）

1. 任何智能体都不得把真实密钥写入代码、配置、日志或提交。
2. 密钥只放 `.env`（已被 `.gitignore` 忽略）或本机 `dsh-home/.credentials.yaml`（已忽略）。需要示例时提交 `.env.example`。
3. 提交前必须扫描：

   ```sh
   gitleaks git --staged --no-banner --redact
   # 或对整个历史：
   gitleaks git --no-banner --redact
   ```

   零发现才允许提交。若误提交，用 `git filter-repo` 移出历史并立即轮换该密钥。
4. `dsh-home/sessions/`、`dsh-home/cache/`、`dsh-home/logs/`、`dsh-home/storages/`、`dsh-home/attachments/`、`dsh-home/.credentials.yaml` 均为运行态数据，**绝不入库**。只提交 `dsh-home/profiles/study/` 下的 profile 结构（`cordis.yml`、`cordis.patch.yml`、`package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`）。

## 5. 本地开发

```sh
# 1) 拉取上游只读副本（不入库）
sh scripts/fetch-upstream.sh

# 2) 启动隔离的研学 Harness（DSH_HOME=dsh-home，端口 3180）
./start-harness.sh

# 3) 启动研学数据后端（端口 8896）
./start-mock.sh
```

依赖安装：各 `plugins/*`、`services/*`、`study-mock/server` 均为独立 npm 工程，进入目录执行 `npm ci`（或 `pnpm install`）。`plugins/*/lib/` 是构建产物，克隆后需 `npm run build`。

## 6. PR 交付标准（DEPLOY-PLAN 第 7 节第 7 条）

本机使用 Node 24。全新工作树的 Python 依赖与 CI 共用锁定版本，建议使用 Python 3.12。脚本会优先使用工作树内的图像环境，手册测试可通过 `DSH_OFFICE_PYTHON` 指定解释器。

```sh
python3.12 -m venv .tools/office-venv
.tools/office-venv/bin/python -m pip install -r services/handbook-render/vendor/python/requirements.txt
python3.12 -m venv .tools/artwork-venv
.tools/artwork-venv/bin/python -m pip install Pillow==12.2.0 -r study-mock/server/artwork/press/requirements.txt
node study-mock/server/scripts/fetch-fonts.mjs
node study-mock/server/scripts/fetch-ocrdata.mjs
```

`--install` 只安装缺少依赖目录的包。已有目录但依赖不全时，在当前独立工作树的对应包运行 `npm ci`，避免在共享依赖的符号链接上重装。

提 PR 前在仓库根目录跑一遍全仓库检查，结果贴进 PR 说明：

```sh
node scripts/check.mjs --install          # 全部包的 test / typecheck / build + 跨包检查
node scripts/review-scope.mjs <基准>      # 审查分支和本地变动，提示未跟踪文件
node scripts/check.mjs --changed <基准>   # 含未提交文件，插件变动会检查所有插件
```

GitHub 上每个 PR 会自动跑同一个脚本（`.github/workflows/check.yml`），另外用 gitleaks 扫这次改动里的密钥。
检查不生图、不调用模型。CI 里另有三个任务：`spawner-db`（带 PostgreSQL 跑 Spawner 连数据库的用例；本地用 `YX_TEST_DATABASE_URL=... node scripts/check.mjs --only services/spawner`）、`manual-layout`（手册排版的 Python 测试）、`secrets`（gitleaks）。
只有 `deploy/images/student-a5-renderer/layout/tests` 没有纳入：其中 3 个用例要 LibreOffice，只能在排版镜像里跑，改到相关代码时要手动跑。

lint 用 Biome（`biome.json`，工具装在 `scripts/lint/`），只开了一小组「肯定是错」的规则，不管代码风格。

某一步确实有暂时修不了的失败时，记进 `scripts/check-baseline.json`（`{ "<包>:<步骤>": { "maxFail": 数量, "why": "原因" } }`）。
基线不是豁免：结果表每次都会列出来，失败数超过基线就算新增失败。基线文件仅记录允许的失败数，实际结果以本次运行报告为准。

PR 说明必须包含：

1. 改了什么；
2. 怎么验证（可重复运行的命令）；
3. 验证结果；
4. 未完成事项。

## 7. 付费操作

涉及真实生图或大量模型调用的验证，先向项目方确认；压测一律使用 `services/mock-llm`。

## 8. 合并顺序与评审

契约 → 被依赖模块 → 依赖方。评审方的底层模型必须与实现方不同（DeepSeek 组 / GPT 组 / Devin 三组交叉评审，组内不互评）。


## 插件交付检查

- 内置插件以 `deploy/profiles/study-lite/package.json` 为准。实例镜像导出后生成管理清单，Spawner 构建时复制该清单。按[镜像说明](deploy/images/harness/README.md)核对两侧文件摘要。
- 团单走独立分发。在 `plugins/study-trip-workflow` 下运行 `npm run release`，归档和校验文件写入仓库根目录的 `dist/trip/`。该命令会在临时目录解包并运行测试。修改 `plugins/study-manual/references/domain/` 后需同时重建两类交付物。
- [演示数据](plugins/study-material-design/dev/README.md)和[实验快照](experiments/ppt-visual-spike/README.md)按需加载，不提交本机生成的包、字体或渲染输出。
