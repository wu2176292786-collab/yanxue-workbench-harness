# 研学 Agent 架构调整计划与多智能体协同方案

- 日期：2026-12-21
- 基线：远端 `main` 的 `50d74d2`；生产现状见 `deploy/cloud/prod-snapshot/2026-12-21/README.md`，架构说明见 `docs/architecture/overview.md`
- 状态：批次一~三已合入；2-4（PR #39/#41）、发布脚本健壮性修复（PR #42）、2-2（PR #40）、2-1（PR #43）已完成并合入 main；0-3 staging 排练收尾完整成功（`4d65998`，prod-sim `release.sh --mock` 终态 success），生产发布被阻塞（OOS-33：生产非 git 树、现有镜像来自未并入 main 的分支、他会话并行部署），待收敛后进生产；批次五暂停（2026-12-22 更新）
- 不在本计划内：新业务功能、研学业务本体上线（排在本计划之后）

## 1　要解决的问题

2026-12-21 对生产和仓库做了两轮核对，问题归为四类。

**部署不可复现**

1. `deploy/cloud/deploy.sh` 用固定标签 `wave2` 构建镜像，并用 `sed -i` 就地修改 compose 文件。镜像对不上提交，服务器上的配置和仓库不一致，都源于这里。
2. compose 有 12 个必填变量，`.env.example` 只有其中 5 个。compose 从未在 CI 里校验过，所以主干里出现过内网地址冲突而没人发现。
3. 生产各服务的 compose 文件链不一致：多数只用基础文件，`a5-renderer` 挂着 9 个旧 overlay，`photo-deck` 另有一个。
4. 没有预发环境，没有部署互斥，发布记录靠手写。

**线上有已知缺陷没有发布**

5. 计费网关 `gateway-front` 生产跑的是 12-15 的旧镜像，缺 A5 付费、PPT 回执等 8 个源文件。主干代码是全的。
6. spawner 有两处缺陷已在主干修复、生产未更新：积分预留接口调用了未定义的函数；停用用户后会话缓存 15 秒内不失效。
7. 主干 CI 是红的：带字检测用例依赖系统字体、`handbook-render` 缺锁文件和 Python 依赖、验收回归用例没跟上印前核对流程。

**数据与权限**

8. 全部租户的业务数据是一个卷里的 JSONL 文件，没有事务。PostgreSQL 驱动和迁移已有，但没有导入工具。
9. 备份脚本只在服务器上，不备份租户卷和密钥目录，没有异地副本，没做过恢复演练。
10. spawner 面向公网，挂着可写的 docker.sock，还只读挂载了整个 `/etc/yx`（含模型上游密钥），而它只用到其中的 `agent-config`。

**结构**

11. 其余结构问题（两层生图补丁、三套 PPT、团单数据不在后端、雷达后台在 spawner 里、目录名与职责不符）见架构说明的「已知的结构问题」一节。

## 2　工作包

每个工作包是一个分支、一个 PR。验收标准写在表里，对应车道的负责人按它审。

### 第 0 阶段：止血

| 编号 | 内容 | 目录 | 验收标准 | 依赖 |
|---|---|---|---|---|
| 0-1 | 主干 CI 转绿：带字检测用例改用仓库字体；`handbook-render` 补锁文件，CI 装它的 Python 依赖；验收回归用例关掉印前核对 | `study-mock/server/test`、`services/handbook-render`、`plugins/study-planning/tests`、`.github` | CI 的 check、browser、spawner-db 全部通过 | — |
| 0-2 | compose 可校验：`handbook-render` 及其变量改为可选；`.env.example` 补齐全部必填变量；CI 增加 compose 校验和内网地址冲突检查 | `deploy/cloud`、`.github`、`scripts` | 用生产同款变量集（不含 handbook 变量）执行 `docker compose config` 通过；人为制造地址冲突时检查失败 | — |
| 0-3 | 从 `main` 重建并发布 spawner 和 gateway-front | 生产 | 冒烟通过；A5 和 PPT 付费请求有计量记录；停用用户后旧会话立即失效 | 0-1，需用户批准窗口 |
| 0-4 | 旧机：两个代理端口加安全组白名单并换密码；删除生产密钥副本、`.env` 备份和数据库导出 | 旧机 | 外网扫不到 9899、8088；旧机上没有生产密钥文件 | 用户执行 |

### 第 1 阶段：部署可复现

| 编号 | 内容 | 目录 | 验收标准 | 依赖 |
|---|---|---|---|---|
| 1-1 | 镜像可追溯：构建脚本只接受干净且已推送的提交，标签用提交号，镜像写入 `org.opencontainers.image.revision`；`deploy.sh` 去掉 `wave2` 和 `sed -i` | `deploy/cloud`、各 `Dockerfile` | 脏工作树或未推送提交时脚本拒绝执行；`docker inspect` 能读出提交号 | — |
| 1-2 | 发布脚本：前置检查、部署锁、自动备份、冒烟、追加发布日志 | `deploy/cloud`、`docs/ops` | 两个发布同时执行时后一个被拒绝；发布后日志多一条含提交号、镜像、操作人的记录 | 1-1 |
| 1-3 | 一份 compose：把 `a5-renderer` 和 `photo-deck` 的 overlay 并回基础文件；镜像标签从一个发布清单文件读取 | `deploy/cloud` | 只用基础文件加发布清单能启动全部服务；每个容器的 compose 文件链只有一个文件 | 0-2 |
| 1-4 | 计费门禁：冒烟用 mock 上游验证文本、生图、A5、PPT 四条路径都有预留和结算，任一条没有计量就失败 | `deploy/cloud`、`services/gateway-front/test` | 关掉任一条路径的计量后冒烟失败；全部开启时通过；全程不调用真实模型 | — |
| 1-5 | 预发环境：同机另一个 compose 项目，独立数据卷，mock 上游 | `deploy/cloud` | 预发与生产同时运行互不影响；预发里跑完整冒烟通过 | 1-3 |
| 1-6 | 备份入库：脚本和定时器进仓库；加租户卷和 `/etc/yx`；可选异地上传；恢复校验脚本 | `deploy/cloud/ops` | 备份产物含租户卷；恢复校验脚本能把数据库导出恢复到临时容器并核对行数；没配异地目标时如实提示而不是静默跳过 | — |

### 第 2 阶段：架构收敛

| 编号 | 内容 | 目录 | 验收标准 | 依赖 |
|---|---|---|---|---|
| 2-1 | 研学后端切 PostgreSQL：写 JSONL 导入工具（可重复执行、结果稳定）；预发对比读；切换 | `study-mock/server` | 同一份 JSONL 导入两次，行数和内容不变；导入后逐接口对比 JSONL 与 PG 的读取结果一致；金额字段无精度损失 | 1-5，切换需用户批准 |
| 2-2 | spawner 降权：docker.sock 前加只放行固定操作的代理；只挂载 `/etc/yx/agent-config` | `deploy/cloud`、`services/spawner` | spawner 容器内读不到模型上游密钥；实例创建、停止、凭据注入仍正常；越权的 Docker 接口被代理拒绝 | 1-5 |
| 2-3 | 商机雷达后台移出 spawner | `services` | 需先定去向 | 用户决定 |
| 2-4 | 生图插件固定版本收进仓库，补丁只在构建时打一次；删除 spawner 代理里的在线补丁 | `plugins`、`deploy/images/harness`、`services/spawner` | 图像工作台功能回归通过；spawner 不再改写插件响应 | 1-5 |
| 2-5 | 团单数据迁回研学后端 | `plugins/study-trip-workflow`、`study-mock/server` | 团单与项目关联；实例卷里不再有业务数据 | 2-1 |
| 2-6 | PPT 三套实现留一套 | `plugins` | 需先定留哪套 | 用户决定 |
| 2-7 | 目录改名 | 全仓库 | 见 `docs/architecture/repo-restructure-plan.md` | 其余全部完成 |
| 2-8 | 去掉旧机转发 | DNS、旧机 | DNS 直指新机；旧机转发服务停用 | 备案 |

## 3　批次与依赖

| 批次 | 并行的工作包 | 前提 |
|---|---|---|
| 一 | 0-1、0-2、1-4、1-6、2-1（只做导入工具） | 本计划获批 |
| 二 | 1-1、1-3 | 0-2 合并 |
| 三 | 0-3（发布）、1-2、1-5 | 0-1、1-1、1-3 合并；发布窗口获批 |
| 四 | 2-1（切换）、2-2、2-4 | 1-5 合并 |
| 五 | 2-3、2-5、2-6、2-7、2-8 | 对应决定已做 |

同一批次内的工作包目录互不重叠。0-2 和 1-6 都在 `deploy/cloud` 下，但 1-6 只新增 `deploy/cloud/ops/`，不改已有文件。

## 4　多智能体协同方案

### 4.1　角色、智能体与模型

智能体人格取自 `/Applications/Agency Agents.app`（0.3.0）自带的人格库，路径前缀为 `/Applications/Agency Agents.app/Contents/Resources/resources/corpus-baseline/`。运行载体是本机 Orca 里已安装的智能体，模型 ID 取自 `orca agent models` 的输出。

分工原则（用户 2026-12-21 决定）：**代码一律由 Claude Code 接 SWE-2.1 写；Codex 不写代码，分别担任前端负责人和后端负责人，负责这两条线的方案把关和 PR 评审。**

| 角色 | 人格文件 | Orca 智能体 | 模型 ID | 模型 | 负责 |
|---|---|---|---|---|---|
| 集成负责人 | `specialized/agents-orchestrator.md`、`engineering/engineering-git-workflow-master.md` | `devin`（当前会话） | — | Claude Fable 5.2（High） | 写任务卡、派工、合并、发布。不写代码 |
| 实现者·修复 | `engineering/engineering-minimal-change-engineer.md` | `claude` | `devin/swe-2-1` | SWE-2.1 | 0-1 |
| 实现者·部署 | `engineering/engineering-devops-automator.md` | `claude` | `devin/swe-2-1` | SWE-2.1 | 0-2、1-1、1-2、1-3、1-5 |
| 实现者·可靠性 | `engineering/engineering-sre.md` | `claude` | `devin/swe-2-1` | SWE-2.1 | 1-6 |
| 实现者·后端 | `engineering/engineering-backend-architect.md`、`engineering/engineering-database-optimizer.md` | `claude` | `devin/swe-2-1` | SWE-2.1 | 1-4、2-1、2-3、2-5 |
| 实现者·安全 | `security/security-appsec-engineer.md` | `claude` | `devin/swe-2-1` | SWE-2.1 | 2-2 |
| 实现者·前端 | `engineering/engineering-frontend-developer.md` | `claude` | `devin/swe-2-1` | SWE-2.1 | 2-4、2-6 |
| 后端负责人 | `engineering/engineering-backend-architect.md`、`engineering/engineering-code-reviewer.md`、`testing/testing-reality-checker.md` | `codex` | `gpt-6.3-astra` | GPT-6.3 Astra | 后端、平台、部署三条车道的方案把关和 PR 评审 |
| 前端负责人 | `engineering/engineering-frontend-developer.md`、`engineering/engineering-code-reviewer.md`、`testing/testing-reality-checker.md` | `codex` | `gpt-6.3-astra` | GPT-6.3 Astra | 插件车道的方案把关和 PR 评审 |
| 文档维护 | `engineering/engineering-technical-writer.md` | `claude` | `minimax-code/DeepSeek-Flash` | DeepSeek Flash | 发布日志、`AGENTS.md` 瘦身（不是代码） |

说明：

- 实现者每个工作包启动一个，用完即止。两位负责人各是一个长期的 Codex 工作者，后续 PR 用 `orca orchestration send` 继续发给同一个，不重复启动。
- `claude` 智能体在本机的默认模型是 `minimax-code/DeepSeek-Flash`。派实现者时必须显式带 `--model devin/swe-2-1`。
- 写和审是不同厂商的模型：SWE-2.1 写，GPT-6.3 Astra 审。这符合 `docs/deploy/contracts/README.md` 里已有的规则。
- 部署车道没有单独的负责人，暂由后端负责人评审。涉及部署脚本、密钥、权限的工作包（0-2、1-2、1-6、2-2），评审时加读 `security/security-senior-secops.md`。
- 方案把关只针对有设计取舍的工作包（2-1 到 2-6）：集成负责人写好任务卡后，先发给对应负责人确认技术路线和验收标准，再派给实现者。其余工作包直接派。
- 负责人只读代码、跑验证、给结论，不改代码。评审意见由集成负责人转回原实现者修改。
- 要换模型时改这张表，派工命令照表执行。

### 4.2　车道

| 车道 | 目录 | 工作包 | 评审 |
|---|---|---|---|
| 部署 | `deploy/cloud`、`scripts`、`.github` | 0-2、1-1、1-2、1-3、1-5、1-6 | 后端负责人 |
| 平台 | `services/*`、`deploy/gateway` | 1-4、2-2、2-3 | 后端负责人 |
| 业务后端 | `study-mock/server` | 2-1、2-5 | 后端负责人 |
| 插件 | `plugins/*`、`deploy/images/harness` | 2-4、2-6 | 前端负责人 |
| 文档 | `docs`、`AGENTS.md` | 发布日志、规则瘦身 | 集成负责人 |

0-1 跨后端测试和插件测试两处，两位负责人各审自己车道的文件。

一个工作包只改自己车道的目录。需要改别的车道的文件时，在任务卡里写明改哪个文件、为什么，由集成负责人确认后再改。

### 4.3　硬规则

1. 服务器上不改代码，不接受从工作区同步文件。只有集成负责人通过发布脚本写服务器。
2. 每个工作包从 `origin/main` 新建工作区，不在 `harness-poc` 主工作区里干活，那里有别的会话未提交的改动。
3. 工作者结束前必须提交并推送分支，开 PR，然后才报告完成。
4. PR 合并条件：CI 通过，对应车道的负责人给出通过结论，结论里逐条对照验收标准并附证据。0-1 合并后给 `main` 开分支保护。
5. 同一时间只有一个发布。
6. 测试不生图，不调用收费模型，不连生产。需要连生产只读核对时向集成负责人提问，由集成负责人执行。
7. 真实生图、生产写入、带红合并、删除类操作，由集成负责人问用户。
8. 工作者遇到范围外的问题只记录在 PR 说明里，不顺手修。

### 4.4　派工方式

集成负责人为每个工作包写一份任务卡，用 Orca 启动工作者：

```text
orca orchestration worker-start --environment local \
  --worktree new-top-level \
  --repo id:303b1e79-cd74-48dc-9ec8-a53a7fa33165 \
  --base-branch origin/main \
  --name <工作包分支简称> \
  --agent <智能体> --model <模型 ID> \
  --task-title '<编号 标题>' \
  --spec-file <任务卡路径>
```

实现者固定用 `--agent claude --model devin/swe-2-1`，负责人固定用 `--agent codex --model gpt-6.3-astra`。

一次最多同时 4 个工作者（含两位负责人），其余等前面的返回后再启动。实现者完成后 Orca 唤醒集成负责人，集成负责人把 PR 发给对应车道的负责人评审。评审不通过时，把意见用 `orca orchestration send` 发回原实现者，不另起新工作者。

### 4.5　任务卡模板

```markdown
# <编号> <标题>

## 你的角色
先读人格文件：<人格文件绝对路径>，按它的工作方式执行。

## 背景
<两三句：现状、为什么要改，指向计划文档对应条目>

## 要做的
<具体改动>

## 只能改这些目录
<目录清单>。范围外的问题记在 PR 说明里，不要修。

## 验收标准
<从计划表里照抄，逐条可验证>

## 约定
- 读 CONTRIBUTING.md 和 AGENTS.md
- 分支名 task/<编号>-<简称>，从 origin/main 开
- 提交前跑 gitleaks git --staged --no-banner --redact
- 提 PR 前跑 node scripts/check.mjs --changed origin/main，结果贴进 PR 说明
- 不连生产，不生图，不调用收费模型
- PR 目标分支 main，开好 PR 后再报告完成

## 完成时报告
PR 链接；每条验收标准的证据；没做的和发现的范围外问题
```

发给负责人的评审任务把「要做的」换成：检出该 PR，逐条核对验收标准，自己跑一遍验证命令，给出通过或不通过，以及每条的证据。负责人不改代码。

### 4.6　交接与记录

- 交接写在 PR 说明里：改了什么、怎么验证的、什么没做。
- 每次发布由发布脚本追加一条到 `docs/ops/release-log.md`（1-2 交付）。在那之前由集成负责人手写。
- 跨会话要记住的事实进记忆系统；`AGENTS.md` 只留稳定的规则。现有 `AGENTS.md` 里的部署实录由文档维护者移到发布日志，移动不删内容。
- 工作包的认领和状态以 Orca 的任务列表为准，本文件第 5 节由集成负责人每批次更新一次。

## 5　进度

| 工作包 | 状态 | 说明 |
|---|---|---|
| 0-1 | ✅ 已合并（PR #24，2026-12-21） | 双车道评审通过；main 分支保护已开（strict、六个必检 job） |
| 0-2 | ✅ 已合并（PR #23，2026-12-21） | 一轮返修：静态 IP 冲突检测、默认链关闭手册调用、变量清单合同化 |
| 1-4 | ✅ 已合并（PR #26，2026-12-21） | 评审通过+M1-M3 合并前修复；变异测试证明预留/结算断言真实 |
| 2-1（导入工具） | ✅ 已合并（PR #25 + 边缘补丁 PR #28） | 一轮返修 8 条（schema 覆盖/假回滚/金额舍入/坏记录静默）；N1-N5 边缘修复合并 |
| 1-6 | ✅ 已合并（PR #27，2026-12-21） | 四轮评审：异地 manifest、卷名前缀、verify 假绿、gzip 截断假绿等逐一修复 |
| 1-1 | ✅ 已合并（PR #30，2026-12-21） | 三轮评审：溯源闸 eval 绕过、干净构建回归（seeds 供应链）、npm9 锁文件污染 |
| 1-3 | ✅ 已合并（PR #29，2026-12-21） | 三轮评审：首部署死锁、付费路径五层穿透、镜像钉被覆盖、profile 激活合同 |
| 1-2 | ✅ 已合并（PR #31，2026-12-22） | 六轮评审逐层深入（付费默认→不阻断→Unicode→帧错位→stdout 污染/超时）全部修复确认；严格单帧+8s 超时+完美伪帧残余风险裁决可接受；残余 2 条 P3（URL 边角/披露持久化）记后续 |
| 1-5 | ✅ 已合并（PR #33，2026-12-22） | 五轮评审：P0 对账 owner 边界、强制密钥隔离范式、dotenv 引号/注释解析重写、manifest 白名单门、单引号损坏值自愈、keydir 值锁、预发独立清单逐轮修复确认；残余非阻断项登记 OOS-14~17；真实 `--build` 端到端未跑列为 staging 排练前置步骤 |
| bsdtar 增补包 | ✅ 已合并（PR #35，2026-12-22） | 三轮评审：GNU.sparse 拒绝/pax 白名单/base256 溢出/连续 x 状态机拒绝/未决零块拦截/details 1MiB 截断逐一修复实证；122KB P1 构件 GNU 实测解出 120MiB+隐藏条目确认分歧真实；合法 tar（bsdtar xattr/GNU posix/npm pack）无误拒实证；变异三处转红；残余 P3（ENOTEMPTY 清理）登记 OOS-18 |
| flaky 增补包 | ✅ 已合并（PR #32，2026-12-21） | stdin EPIPE 竞态一行修复；评审独立复验：旧码 200 轮挂 4 次、修复后 100/100+全量 229×25 零失败；残余 P3（超时只 SIGTERM 不升级、PR 说明对 CI 日志描述不准）记入后续 |
| 0-3 | 🔧 staging 排练收尾完整成功；生产发布被阻塞（OOS-33） | 2026-12-22 staging 排练发现 #1~#10 已登记 OOS-19~28；PR #42（merge `123425e`）、PR #40（merge `29aac32`）、PR #43（merge `4d65998`）均已合入 main。阶段一 staging 排练收尾（VM 同步 main `4d65998`）完整成功：`staging-up.sh --build` rc=0（新批次镜像 `4d659986-arm64`，14 容器全 healthy 含 docker-api-proxy）；`staging-smoke.sh --quick` PASS=3 FAIL=0；prod-sim `release.sh --mock` rc=0（前置全过、备份 spawner 35 表/litellm 125 表/17 卷、冒烟 quick PASS=3——spawner 首次 502 等待 2s 就绪，F2 有界等待实证生效、发布日志恰好追加 1 条、终态 success）。**生产发布被阻塞（OOS-33）**：实际生产在新机 106.52.74.173 且 `/root/yx-workbench-cloud` 非 git 树（release.sh 的 build-provenance 前置要求 git 干净树+已推送提交）；生产现有镜像来自 main 未并入分支（spawner `fix/learning-page-proxy`、study-backend `task/learning-daily-report` +11 提交、wave3/ncnn-printpipe3/borders/sec 系列均非 main 产物）；其他会话当日仍在生产并行部署。集成负责人只读盘点后按红线中止，未对生产做任何写操作。待生产领先变更收敛进 main、确定生产 git 化构建方式并约定生产冻结窗口后再按手册执行。连锁依赖已落地：main 上 release.sh 契约检查现覆盖五张名单、32 个 `:?` 变量 |
| 2-4 | ✅ 已完成并合并（PR #39 merge `eb4c7be`；评审返修 PR #41 merge `aa4145d`，2026-12-22） | 首轮评审通过（无 P0/P1；4 P2 + 3 P3 已在 PR #41 闭环：供应链检查去假绿变异矩阵、协议回归基线双跑旧实现 3pass/4fail 新实现 7/7、s7 E2E 门禁加固、盘点口径入册、patcher realpath、overview 文档、许可证表述）；残余 P3 文档/注释 nit 记 OOS-29/30。含运行态兼容门槛：先滚实例镜像（新 harness 镜像自带构建期 smooth-drag 补丁）再重建 spawner 撤在线分支；生产快照 3 实例 `yx-harness:smooth-drag-amd64` + 1 实例无标签 `sha256:e5426c4b4c38` 需 stop→ensure 滚动（保留卷）；盘点须 canary pin + 预热池 + container_id→docker inspect digest |
| 发布脚本健壮性修复（staging 排练发现 #1/#2/#5/#6/#7/#9/#10） | ✅ 已合并 PR #42（分支 task/release-hardening，merge `123425e`，2026-12-22T14:38:58Z） | 两轮独立评审：r1 不通过（P1：合并树上 release.sh 的 MANIFEST_VARS 漏了 PR #40 新增的 `YX_DOCKER_PROXY_IMAGE`）→ 返修 `7ef8dbc`（MANIFEST_VARS 补该变量；新增 `scripts/check-release-env-contract.mjs` 进 CI 强制名单互斥且覆盖 compose 全部 `:?` 变量；lib-certs.sh 半残留三态 `incomplete` 拒绝覆盖；若干 P3）→ r2 通过（无 P0/P1）。CI push run 51079725817 与 pull_request run 51079757373 在 head `7ef8dbc` 上 6/6 全绿。自测：lib-selftest 15/15、release-selftest 47/47、smoke-wait 5/5、staging-env-guard 17/17。已知残留 P3：SIGKILL 私有临时目录残留、契约检查对 heredoc 文本的静态耦合、release-selftest 22b 仅扫日志文件未扫 stdout、`--compose/--release` 缺参数回退默认路径等（r2 报告第 3 节） |
| 2-2 | ✅ 已完成并合并 PR #40（分支 task/2-2-socket-proxy，merge `29aac32`，2026-12-22T16:00:08Z） | 交付：独立 `docker-api-proxy` 容器（正向白名单、仅 internal 网络、只挂真实 docker.sock、read_only/cap_drop/内存限额）+ spawner 移除 docker.sock 与 /etc/yx 父挂载、改走 `YX_DOCKER_PROXY_URL`；litellm 重启走代理；release 清单/部署/预发链适配第九镜像 `YX_DOCKER_PROXY_IMAGE`。三轮评审：r1 → 返修 `bc3f6a5`（夹具补代理 URL、release.sh TMP_MANIFEST 补第九镜像行）；r2 不通过（P1-1 exec hijack 非 101 升级裸透传可夹带任意 Docker 请求绕过白名单达宿主 root，评审 VM 实证；P2×5/P3×4）→ 返修 `1551fba`（101 闸门：先判 daemon 响应严格 `HTTP/1.x 101` 才裸透传，非 101 回传后双侧销毁、缓冲字节永不到 daemon、grant 先消费；validate 收紧 P2×3；P2-4/P2-5/P3×4）、`c02f782`（真 daemon E2E D8）、`3c85d2f`（lint）、`85735a3`（测试退出修复）、`5d1eb57`（merge main `123425e`）→ r3 通过（无 P0/P1）：评审独立复现旧版走私 exploit 成功而修复版拦截；单测 151/151、VM E2E 91/91、变异 M1–M4 均转红、`test-write-release-manifest.sh` 35/35、合并树契约检查 31 个 `:?` 变量通过、双 run CI（51098157488 / 51098175509）12/12 全绿。残余 P3 记 OOS-31。合并后 main push CI run 51103217237 success |
| 2-1 | ✅ 已完成并合并 PR #43（分支 task/2-1-pg-switch-infra，merge `4d65998`，2026-12-22T16:32:43Z） | 交付：study-pg 服务（`postgres:17.7-alpine3.23`、独立卷、只挂 internal study-net、零宿主端口、profiles 门控+哨兵）+ 惰性开关 `YX_STUDY_PG_ON`（唯一关闭=未设/空串；`0`/`false`/空格都算开）+ 后端 DATABASE_URL 条件接线 + 双端对拍工具 `study-mock/server/scripts/pgparity/` + staging 分类链/README/backup。两轮评审：r1 不通过（无 P0；P1×3：覆盖声明与实测不符、store/import 验收缺失、write 路由理由缺失+陈旧计数；P2×5/P3）→ 返修链 `dd3830c`→`9c236e4`→`79801f9`（94 条 write 逐条非空理由 + catalog-probe 强制对账 + 计数订正 138 字面+18 动态=156 + 新增第五张条件门名单 STUDY_PG_GATED_VARS）→ `4cc7bf2`→`1b95667`（随机隔离 schema 替代 DROP public）→ `62aa5bf`/`a1f9cbf`/`234d00c`→`1f9ac80`（merge main `29aac32`，4 文件冲突保留双方语义，101 键 = 99 插值 + handbook 2）→ r2 复核**通过（无 P0/P1 阻断）**：评审独立以代码审阅 + VM 真 PG 实跑 + 自做阴性对照确认 r1 三项 P1 关闭——真实覆盖（proposal.docx/md 真 200 且 zip 归一化/逐字节比较真实生效、references 非空分页/截断实跑、401/403/legacy Bearer 探针真实）；PG workspaces 往返、七域写后重启读回且 JSONL hash/mtime 不变无新增、导入器幂等 18/18；94 条 write 逐条非空理由 + catalog-probe 剥理由负控 FAIL。合并树集成复核成立：契约检查 32 个 `:?` 变量通过、新增第五名单 STUDY_PG_GATED_VARS 负控有效、check-compose 28/28、guard-selftest 18/18、manifest 35/35、CI 双 run（push 51105147956 / pull_request 51105161631）12/12 绿、gitleaks 无泄漏。合并；残余非阻断 P2/P3 记 OOS-32 |
| 批次五 | ⏸ 暂停 | 用户决定（2026-12-21） |

注明：PR #38（模型路由组，其他线并入 main，含 spawner 迁移 `016_route_groups.sql`）随 0-3 批次镜像一起上线（不属本计划工作包）。

## 6　需要用户决定（2026-12-21 已全部决定）

1. ~~是否启动第一批派工~~ —— 已启动。
2. ~~0-3 的发布窗口~~ —— **已批**：现在可动生产，一次一个发布，生产写操作由集成负责人执行。
3. ~~1-6 异地备份去向~~ —— 用户稍后安排；exit-3 告警为预期行为。
4. ~~2-3 雷达后台去向~~ —— **并入研学后端**（业务意图：雷达抓招投标信息 → 研学 agent 写标书）。
5. ~~2-6 PPT 三套留哪套~~ —— 批次五整体暂停，随批次五一起再议。
6. ~~2-1 PG 切换窗口~~ —— **已批**：批次四可直接执行。
7. 批次五（2-3/2-5/2-6/2-7/2-8）整体**暂停**。
8. 预发 docker.sock 共享残余风险（PR #33 评审 P1-1，2026-12-22）——**用户签收**：接受 2-2 socket 代理落地前的窗口期风险（预计几天，staging 只在发布验证时短期起栈）；文档必须诚实声明 staging 不是安全隔离边界；**批次四 2-2 的代理设计必须同时覆盖生产和预发两个 spawner**（这是签收的条件）。
