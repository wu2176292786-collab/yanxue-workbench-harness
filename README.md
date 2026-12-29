# 研学 Agent（研学实践宝）

面向研学机构运营人员的 Agent 工作台。每个用户一个隔离的 Harness 实例，实例里装研学插件；平台层负责账号、实例、模型网关和计费；研学数据后端保存项目、策划、企业库和物料。

- 给 Agent 的工作规则：[AGENTS.md](AGENTS.md)
- 分支、提交、检查约定：[CONTRIBUTING.md](CONTRIBUTING.md)
- 生产环境怎么运维：[OPS-HANDOVER.md](OPS-HANDOVER.md)
- 架构说明：[docs/architecture/overview.md](docs/architecture/overview.md)

## 目录与架构的对应

| 层 | 目录 | 生产上是什么 |
|---|---|---|
| 平台层 | `services/spawner` | 账号、会话、实例调度、积分、管理台；公网入口经 Caddy 到它，雷达请求由它鉴权后转给 radar |
| 平台层 | `services/radar` | 商机雷达爬虫、丰富管线与内部 HTTP；独立进程，库表在 PostgreSQL schema `radar` |
| 平台层 | `services/gateway-front`、`services/image-quota`、`deploy/gateway` | 模型网关前置、生图配额、LiteLLM 配置与钩子 |
| 平台层 | `services/web-proxy`、`services/browser` | 实例的联网搜索、抓取、地图和浏览代理 |
| 平台层 | `services/shared` | 上面几个服务共用的纯函数 |
| 业务后端 | `backend/study` | 研学数据后端（容器 `study-backend`）和制版工人（`study-press`） |
| 业务后端 | `backend/photo-deck` | PPT 工作区服务（容器 `photo-deck`）；界面和 Agent 工具仍在 `plugins/study-photo-deck` |
| 业务后端 | `services/handbook-render`、`deploy/images/handbook-render` | 手册隔离渲染签名服务，已进主干，未部署 |
| 业务后端 | `deploy/images/student-a5-renderer` | A5 学生手册渲染（容器 `a5-renderer`） |
| Agent 运行时 | `plugins/*` | 装进实例的研学插件：界面（Client）和 Agent 工具（Host） |
| Agent 运行时 | `deploy/images/harness`、`deploy/profiles/study-lite`、`runtime` | 实例镜像、镜像里烘焙的插件清单、Harness 运行时依赖 |
| 部署 | `deploy/cloud` | 生产 compose、Caddy、证书、冒烟脚本 |
| 质量 | `scripts`、`evals`、`loadtest`、`.github` | 全仓库检查、Agent 评测、压测、CI |
| 本机开发 | `dsh-home`、`start-harness.sh`、`start-backend.sh` | 本机 profile 和启动脚本 |
| 资料 | `template-refs`、`SOURCES.md` | 模板参考图及其来源 |
| 文档 | `docs` | 架构、计划、部署契约与记录、一次性报告 |
| 历史 | `experiments` | PPT 视觉实验快照，不参与生产构建 |

研学知识库（`yanxue-kb`）是独立部署的系统，代码不在本仓库，位置见架构说明。

## 插件

| 插件 | 作用 |
|---|---|
| `study-material-design` | 外壳：导航、项目空间、模板与素材页面、图像工作台里的物料库，以及到研学后端的代理 |
| `study-planning` | 策划工作台：六阶段策划界面和策划工具 |
| `study-context-hub` | 企业空间：供应商库、方案参考库、经营档案 |
| `study-manual` | 研学手册生成（DOCX、PDF） |
| `study-deck-studio` | 方案 PPT 的逐元素精修 |
| `study-photo-deck` | 实景照片 PPT 工作区（界面是 iframe，服务独立运行） |
| `study-execution-canvas` | 右侧执行画布 |
| `study-radar` | 商机雷达界面 |
| `study-rag` | 研学知识库查询工具 |
| `study-trip-workflow` | 团单工作流；不烘焙进镜像，走平台插件分发 |
| `study-agent-guard` | Agent 行为守卫 |
| `study-agui-bridge` | AG-UI 事件桥（验证用） |
| `platform-hello` | 插件分发验收用 |

## 常用命令

```sh
node scripts/check.mjs --install            # 全仓库 test / typecheck / build 和跨包检查
node scripts/check.mjs --changed origin/main   # 只跑有改动的包
gitleaks git --staged --no-banner --redact  # 提交前扫密钥
```

本机启动见 [CONTRIBUTING.md](CONTRIBUTING.md) 第 5 节。
