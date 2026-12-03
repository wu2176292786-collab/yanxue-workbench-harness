# TASK-0.1 报告：初始化 git 仓库

- 状态：完成
- 日期：2026-12-03
- 工作目录：`/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc`
- 首个提交：`f4b35ec chore: 初始化仓库 — gitignore / CONTRIBUTING / 上游获取说明`
- 分支：`main`

## 1. 做了什么

1. `git init -b main` 初始化仓库（此前不是 git 仓库）。
2. 新增 `.gitignore`，排除依赖、运行态数据、生成物、密钥与系统垃圾。
3. 新增 `CONTRIBUTING.md`：`main` + `task/<ID>-<简述>` 分支约定、提交规范、目录所有权、`upstream/` 禁改、密钥禁令、PR 交付标准（DEPLOY-PLAN 第 7 节摘要）。
4. 首个提交共 **185 个文件、约 3.1 MB**（不含被忽略内容）。
5. 用 gitleaks 8.30.1 对暂存区与完整历史各扫描一次，均零发现。
6. 决策：`upstream/` 不入库，改为文档 + 脚本按固定 commit 获取。

## 2. `.gitignore` 决策

| 类别 | 规则 | 理由 |
|---|---|---|
| 依赖 | `node_modules`、`runtime/node_modules`、`runtime-a2/node_modules` | 可重装；`study-mock/server/node_modules` 是指向兄弟仓库的符号链接，绝不能入库 |
| 构建产物 | `plugins/*/lib/`、`dist/`、`coverage/`、`*.tsbuildinfo` | 由 `npm run build` 生成 |
| 本地工具链 | `.tools/` | 下载的 Node 24 与 Python venv，约 263 MB |
| 上游副本 | `upstream/` | 见第 5 节 |
| 运行态 dsh home | `dsh-home/{sessions,cache,logs,attachments,storages,image-gen}/`、`.credentials.yaml`、`.anonymous-user-id`、`profiles/study/{node_modules,.plugin-manager}/` | 会话、缓存、上传物、凭据均为运行数据 |
| 第二个 home | `dsh-home-a2/` | A2 对比实验的完整运行态副本，含自己的 `.credentials.yaml` |
| 运行时数据 | `study-mock/data/`、`study-mock/server/data/`、`config.local.json` | 上传文件与 mock DB，可能含用户资料 |
| 生成物/截图 | `shots/`、`manual-demo/`、`.playwright-cli/` | 截图、演示产物、Playwright 控制台日志 |
| 密钥 | `.env`、`.env.*`（保留 `.env.example`）、`*.pem`、`*.key`、`credentials*.yaml` | 密钥禁令 |
| 日志/临时 | `*.log`、`logs/`、`tmp/`、`*.tmp` | |
| 系统垃圾 | `.DS_Store`、`Thumbs.db`、`.idea/`、`.vscode/`、`*.swp` | |

### dsh-home 入库甄别

**入库（profile 结构，5 个文件）**：

```
dsh-home/profiles/study/cordis.yml
dsh-home/profiles/study/cordis.patch.yml
dsh-home/profiles/study/package.json
dsh-home/profiles/study/pnpm-lock.yaml
dsh-home/profiles/study/pnpm-workspace.yaml
```

`cordis.patch.yml` 只含模型/provider 配置与 `apiKeyEnv: MINIMAX_CN_API_KEY` 这类**环境变量名**，无密钥值。

**不入库**：`.credentials.yaml`（含 `MINIMAX_CN_API_KEY`、`DSH_IMAGE_GEN_OPENAI_COMPAT_KEY` 的真实值与 browser-session secret）、`.anonymous-user-id`、`sessions/`、`cache/`、`logs/`、`attachments/`、`storages/`、`image-gen/`、`profiles/study/node_modules/`、`profiles/study/.plugin-manager/`（pnpm 操作日志）。

> 注意：`dsh-home/profiles/study/package.json` 中的插件依赖是 `link:/Users/wuliang/...` 绝对路径，属于本机开发 profile 的现状；克隆到其他机器后需按本机路径重装。

## 3. 密钥扫描

工具：gitleaks 8.30.1（Homebrew 下载失败，改用 GitHub 官方 release 的 darwin_arm64 二进制，校验可执行后使用）。

```sh
gitleaks git --staged --no-banner --redact   # 提交前：no leaks found
gitleaks git --no-banner --redact            # 完整历史：1 commit scanned，no leaks found
```

辅助手工 grep（`sk-*`、`AKIA*`、`ghp_*`、PEM 私钥、`api_key=` 等）仅命中 `dsh-home/.credentials.yaml`，该文件已被忽略、未入库。

**复核项**：`plugins/study-agui-bridge/cordis.patch.yml` 中有 `bridgeToken` 固定值（低熵、gitleaks 未命中；为避免二次扩散，本报告不复述该值）。判定为**本地 POC 验证用固定 Bearer 令牌**，仅保护 `localhost` 桥接端点，不对应任何外部服务凭据；文件内注释已注明「生产必须换成按租户签发的短期凭据」。因此保留入库并在本报告记录。生产化前（DEPLOY-PLAN M2 之后）应改为按租户签发，并从仓库移除固定值。

## 4. 验收命令与结果

```sh
cd /Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc
git status --short                 # 无输出（干净）
gitleaks git --no-banner --redact  # no leaks found
test -f CONTRIBUTING.md && echo ok # ok
git ls-files | grep -Ei 'credential|\.env$|\.pem$|\.key$'  # 无输出
```

结果：全部通过。

## 5. `upstream/` 决策

**决策：不纳入版本控制（`.gitignore` 忽略），用文档 + 脚本按固定 commit 获取。**

理由：

1. **体积**：三个副本合计约 2.9 GB（`deepseek-harness` 2.8 GB、`ag-ui` 113 MB、`dsh-superagent-prototype` 3.8 MB），入库会让仓库膨胀且拖慢每次克隆。
2. **本身是独立仓库**：三者各带 `.git` 与 `origin` 远程，直接 `git add` 只会得到 gitlink（子模块语义），容易误提交成半成品 submodule。
3. **只读、非本项目代码**：DEPLOY-PLAN 第 4 节明确 `upstream/` 只读、CODEOWNER 无人；复制进主仓库没有协作收益。
4. **可复现**：`docs/deploy/upstream.md` 记录远程与固定 commit，`scripts/fetch-upstream.sh` 一键按 commit 克隆（`--filter=blob:none` 减少体积），任何机器都能还原同一基线。

固定基线：

| 目录 | commit |
|---|---|
| `ag-ui` | `497efca88695fac56df65d99d1330c1c52670196` |
| `deepseek-harness` | `841f76d3c51966375ebed9b25512ebce4ac02079` |
| `dsh-superagent-prototype` | `8c32a9dc5d72c033816c6a8110b37f40cf94fba4` |

## 6. 未完成 / 后续

- 仓库尚未配置远程、未推送（本任务未要求）。
- `runtime/`、`runtime-a2/` 只提交了 `package.json` 与 `package-lock.json`（锁定 `@deepseek-ai/dsh` 版本），`node_modules` 被忽略，克隆后需重新 `npm ci`。
- `plugins/*/lib/` 被忽略，克隆后需在各插件目录执行 `npm run build`。
- `bridgeToken` 的生产化替换列入后续安全任务。
