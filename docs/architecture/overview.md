# 研学 Agent 架构说明

本文说明生产上有哪些运行单元、它们的源码在仓库哪里、数据存在哪里。拓扑以当前主干的 `deploy/cloud/docker-compose.yml` 为准。部署操作见 `OPS-HANDOVER.md`。

## 请求怎么走

```mermaid
flowchart TD
  U[用户浏览器] --> R[旧机 socat 转发 :9500]
  R --> C[Caddy，TLS 终止]
  C --> S[spawner]
  S -->|实例子域代理| I[用户的 Harness 实例]
  I -->|模型调用| G[gateway-front]
  G --> L[LiteLLM]
  L --> M[模型上游]
  I -->|/study/api| B[study-backend]
  I -->|搜索、抓取、地图、知识库| W[web-proxy]
  W --> K[yanxue-kb]
  S -->|/__yx/photo-deck| P[photo-deck]
  S -->|/__yx/radar 内部转发| RD[radar]
  B -->|sqlite 队列| X[study-press]
  S -->|DOCKER_HOST tcp://docker-api-proxy:2375| D[docker-api-proxy]
  D -->|docker.sock| H[宿主机 Docker]
```

浏览器的每个请求都先到 spawner。spawner 验证会话后，把实例子域的请求代理给该用户的实例，并对用户在工作台里的写操作附上浏览器操作证明。实例里的插件再去调研学后端、模型网关和联网代理。

spawner 不再挂载 `/var/run/docker.sock`。实例的创建、停止和 LiteLLM 重启都经 `docker-net` 上的 `docker-api-proxy`；代理不可达时连接失败，没有直连回落。

## 三层

**平台层**管账号、实例和钱，不懂研学业务。

**业务后端**保存研学业务数据，是这些数据的唯一写入方。规则在后端强制，界面和 Agent 工具都经过同一套检查。

**Agent 运行时**是每个用户一个的 Harness 实例，跑在 gVisor 里。插件分两半：Client 是浏览器里的界面，Host 是给 Agent 用的工具。

## 网络

生产 compose 声明 6 个分段网络：

| 网络 | 性质 | 成员 |
|---|---|---|
| `tenant-net` | internal | 实例、spawner、gateway-front、study-backend、web-proxy、browser、photo-deck。实例用静态 IP 直连 |
| `egress-net` | bridge | 需要出网或对宿主暴露的服务：caddy、spawner、gateway-front、web-proxy、litellm、redis、mock-upstream、photo-deck |
| `spawner-net` | internal | spawner 与 spawner-pg |
| `litellm-net` | internal | spawner、litellm、litellm-pg |
| `study-net` | internal | study-backend 与 study-pg（`study-pg` 由 profile 门控，默认不启动） |
| `docker-net` | internal | 仅 spawner 与 docker-api-proxy。不发布宿主端口，不接 tenant / egress / litellm |

`study-press`、A5 渲染相关容器使用 `network_mode: none`。

## 运行单元

| 容器 | 层 | 源码 | 说明 |
|---|---|---|---|
| `caddy` | 平台 | `deploy/cloud/caddy` | 公网入口，TLS，落地页静态文件 |
| `spawner` | 平台 | `services/spawner` | 账号与会话、实例生命周期、积分、管理台、实例子域代理、photo-deck 桥；雷达浏览器路径鉴权后转发。Docker 操作经 docker-api-proxy |
| `docker-api-proxy` | 平台 | `services/docker-api-proxy` | 持有 `/var/run/docker.sock`，只挂在 `docker-net`，按正向白名单转发 Docker API |
| `radar` | 平台 | `services/radar` | 商机雷达爬虫、丰富管线与内部 HTTP。只接受 Spawner 的内部令牌与身份头，库表在 schema `radar` |
| `spawner-pg` | 平台 | 无 | 平台库：用户、会话、实例、积分；雷达表在 schema `radar` |
| `gateway-front` | 平台 | `services/gateway-front`、`services/image-quota` | 模型网关前置：并发、错误归一、生图计量 |
| `litellm`、`litellm-pg` | 平台 | `deploy/gateway` | 模型路由、虚拟密钥、用量明细；钩子 `hooks/yanxue_guard.py` 做白名单和积分预留 |
| `redis` | 平台 | 无 | 生图配额计数 |
| `web-proxy` | 平台 | `services/web-proxy` | 实例的搜索、抓取、地图、知识库查询出口；上游密钥只在这里 |
| `browser` | 平台 | `services/browser` | 无头浏览器，供实例浏览网页 |
| `study-backend` | 业务后端 | `study-mock/server` | 项目、策划、企业库、物料、模板、素材、A5 手册、印前处理 |
| `study-pg` | 业务后端 | 无 | 研学后端 PostgreSQL。profile `study-pg` 门控，默认不启动 |
| `study-press` | 业务后端 | `study-mock/server/artwork/press` | 制版工人，无网络，经 sqlite 队列与后端通信 |
| `photo-deck` | 业务后端 | `plugins/study-photo-deck/server`、`deploy/images/photo-deck` | 实景照片 PPT 工作区服务 |
| `a5-renderer` | 业务后端 | `deploy/images/student-a5-renderer` | A5 学生手册渲染。profile `a5-pilot` 门控，默认不启动 |
| `handbook-render` | 业务后端 | `services/handbook-render` | 手册隔离渲染签名。只在可选 overlay `docker-compose.handbook.yml`，默认链不携带 |
| `yx-inst-*` | Agent 运行时 | `deploy/images/harness`、`plugins/*` | 每个用户一个实例，由 spawner 经 docker-api-proxy 创建 |
| `yanxue-kb-*` | 独立系统 | 不在本仓库 | 研学知识库，独立 compose，源码在新机 `/root/yanxue-kb` |

## 数据存在哪里

| 存放处 | 内容 | 谁写 |
|---|---|---|
| `spawner-pg` | 用户、会话、实例、积分账；雷达表在 schema `radar` | spawner、radar |
| `litellm-pg` | 虚拟密钥、用量明细 | LiteLLM |
| `redis` | 每日生图计数 | gateway-front |
| 卷 `study-data`（JSONL 文件） | 项目、策划、企业库、素材索引、模板、埋点 | study-backend |
| 卷 `study-pgdata` | 研学后端 PostgreSQL（仅在打开 `YX_STUDY_PG_ON` 后使用） | study-backend |
| 卷 `press-spool`（sqlite） | 制版队列 | study-backend、study-press |
| 卷 `photo-deck-data` | 每个用户的 PPT 工作区 | photo-deck |
| 租户卷 `yx-tenant-*` | Harness 会话、团单文件（`study-trip-workflow`） | 实例 |
| `yanxue-kb` 的 sqlite | 知识库索引 | yanxue-kb |
| 浏览器本地存储 | 图像工作台各物料的填写内容与历史 | 界面 |

研学后端的代码同时支持 PostgreSQL（迁移在 `study-mock/server/migrations`）。默认链不设置 `DATABASE_URL`，此时用 JSONL；打开 `YX_STUDY_PG_ON` 后切到 `study-pg`，连不上库就失败，不回落 JSONL。

## 身份与隔离

- 租户身份来自 spawner 签发的租户凭据，后端只认它，不认请求里自报的租户号。
- 「是不是用户本人操作」由浏览器操作证明决定：spawner 代理对用户的写请求签名，后端验签；没有签名的一律按 Agent 处理。
- 实例跑在 gVisor 里，实例之间不能互访，出网只能经 web-proxy 和 browser。这靠宿主机的 nftables 规则，Docker 网络重建后要重套。
- 模型密钥是实例作用域的虚拟密钥，上游真实密钥只在 LiteLLM 和 web-proxy。
- Docker 控制面与业务网隔离：只有 `docker-api-proxy` 挂载真实 socket，且只和本栈 spawner 同在 `docker-net`。

## 界面由哪些部分组成

界面没有单一的前端工程：

- spawner 自己渲染登录页和管理台；落地页是 Caddy 直接发的静态文件（`deploy/cloud/landing`）。
- 实例里是 Harness 自带的外壳，加上各插件的 Client。`study-material-design` 提供导航和项目空间，其他插件往它的位置上注册页面和标签。
- 图像工作台是第三方插件 `dsh-image-gen`。镜像构建时用 `deploy/images/harness/patch-image-gen.mjs` 打补丁开出物料库的位置。分栏拖拽性能修复（GPU 合成移动 + 钳制 + 引导线）也是镜像构建期补丁 `deploy/images/harness/patch-smooth-drag.mjs`（spawner 代理的在线补丁已于 2026-12-22 删除，滚动前置条件见 `deploy/cloud/README.md` 的运行态兼容门槛）。
- PPT 工作区是 photo-deck 服务输出的页面，以 iframe 嵌进实例。

## 已知的结构问题

这些是核对时确认的事实，处理方案见 [repo-restructure-plan.md](repo-restructure-plan.md) 和 `OPS-HANDOVER.md`。

1. 生产业务后端的目录叫 `study-mock`，镜像叫 `yx-study-backend`。
2. photo-deck 是独立服务，源码却在插件目录里。
3. 对第三方生图插件在镜像构建时打补丁（历史遗留：spawner 代理的在线补丁层已删除）。
4. PPT 有三套实现：`study-deck-studio`、gateway-front 里的 showcase 通道、`study-photo-deck`。
5. 团单数据在实例的租户卷里，和研学后端的项目不连。
6. spawner 除了平台职责，还承担 photo-deck 桥，并把雷达浏览器路径鉴权后转给独立的 radar 服务。
7. 默认链上所有租户的业务数据仍是同一个卷里的 JSONL 文件，没有事务；PostgreSQL 切换由 `YX_STUDY_PG_ON` 门控，默认关闭。
8. 默认编排已收成单文件 `deploy/cloud/docker-compose.yml`。A5 试点用 profile 门控，手册渲染留在可选 overlay。
9. 发布镜像带提交号标签，并写入 `org.opencontainers.image.revision`。
