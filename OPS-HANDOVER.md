# 研学 Agent 云端运维交接文档

> 版本：2026-12-16 · 适用对象：继续在新服务器上修改/部署本项目的开发者或 Agent
> 配套阅读：仓库根目录 `AGENTS.md`（部署实录与事故教训的权威记录，本文只索引不复述）

---

## 0. 一句话现状

研学 Agent 生产栈已经迁移到**新服务器 `106.52.74.173`** 并在正常运行；因为新 IP 的 TLS 握手会被网络路径重置，入口暂时采用**旧服务器做无状态 TCP relay** 的过渡架构。代码主仓库在本地 Mac，服务器上只是 rsync 副本。

## 1. 两台服务器的角色

| | 新服务器（生产本体） | 旧服务器（入口 relay + 遗留资产） |
|---|---|---|
| IP | `106.52.74.173` | `211.159.186.39` |
| 系统 | Ubuntu 24.04 | Rocky Linux |
| SSH | `ssh -i <001DNT.pem> ubuntu@106.52.74.173`，sudo 免密 | `ssh rockylinux`（root 免密，本地 ssh config 已配） |
| 角色 | 全部应用、数据库、数据卷、证书 | 只有 `yx-ingress-relay.service`（socat 转发）+ 未迁移资产 |
| 内存/磁盘 | 30G / 315G（用 8%） | 15G / 178G（**已用 87%，偏高**） |

**流量路径**：

```
用户浏览器 → DNS: app.anxinban.art = 211.159.186.39（旧IP）:9500
  → 旧机 socat relay（纯 TCP 转发，无状态）
  → 新机 :443 → Caddy（TLS 终止）→ spawner / 实例子域
```

- 用户入口：`https://app.anxinban.art:9500`；实例入口：`https://i-<id>.i.anxinban.art:9500`
- **旧机不能关机**：它是生产入口 relay，上面还跑着 `yanxue-pg`、`study-profit-calculator`（用户明确暂不迁移）以及 geoflow、心理平台等一大批其他业务
- relay 副作用：新机看到的客户端 IP 都是旧机 IP；UDP/HTTP3 不走 relay
- 要彻底去掉 relay，需先解决新 IP 的域名备案/腾讯云入口网络策略（带 `anxinban.art` SNI 的 TLS 握手在新 IP 上会被路径重置——这是网络层拦截，不是应用问题）

## 2. 代码与仓库

- **主仓库（开发在这里）**：本地 Mac `/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc`
  - GitHub：`git@github.com:wu2176292786-collab/yanxue-workbench-harness.git`
  - 当前分支：`task/cloud-wave2`（部署基线分支）
- **服务器副本**：`/root/yx-workbench-cloud` —— ⚠️ **不是 git 仓库**，是 rsync 同步的纯文件树。不要在服务器上 `git pull`，也不要指望服务器上有提交历史
- ⚠️ **这棵树不一定是完整/最新的构建源码**（2026-12-15 PR#19 部署实录明确：只能把 `deploy/cloud` 当 compose 配置入口，**不要**用它作为实例镜像的构建源码）。实例/服务镜像的构建源码要用**新鲜 rsync 上去的完整仓库树**，或各 overlay 目录里的 `src/` 快照（它们是各次部署自留的完整构建现场）
- SSH 备用路径：本机直连新机 22 偶尔出现"TCP 可连但 banner 不到"的链路抖动，可经旧机跳转：
  `ssh -J root@211.159.186.39 -i <001DNT.pem> ubuntu@106.52.74.173`
- **同步的生死线**（2026-12-07 事故实证）：
  - **禁止裸 `rsync --delete` 同步仓库根**——云端树里有仓库外数据（`data/inspiration-mirror/` 908 张图 + git 克隆）
  - 正确姿势：`rsync -az --delete --exclude data/ --exclude .env --exclude .git ...`，或干脆不用 `--delete`
  - 灵感镜像若损坏：`scripts/sync-inspiration-mirror.sh` 幂等重建

## 3. 生产 compose 的 overlay 链（本仓库最大的坑）

**生产不是单个 `docker-compose.yml` 启动的**，而是基础文件 + 一串 release overlay 叠加。只用基础文件 `up` 会把服务回退到过时的 wave2 镜像——已经踩过一次。

### 3.1 铁律

1. 重建任何服务**之前**，先读这个服务**正在运行的容器**的 label，用它记录的精确文件链：

```bash
docker inspect yx-cloud-spawner-1 \
  --format '{{index .Config.Labels "com.docker.compose.project.config_files"}}' | tr ',' '\n'
```

2. 不同服务的链**不一样**（它们在不同时刻被重建过）。不要拿 spawner 的链去重建 gateway-front。
3. overlay 目录（`/root/yx-*`）里面有 `src/` 源码快照和 `release.yml`，**不要删**——它们是当前运行血统的构建现场。部分 overlay 带 `compose-*.sh` 包装脚本（如 `/root/yx-pr19-04cb7f4/compose-spawner.sh`），存在且与当前 label 链一致时优先用它，比手敲长命令安全。
4. **现状可能没有被文字记录**：`b27c6e0` 这次部署（约 2026-12-16T02:15Z）在 `AGENTS.md` 里没有实录。所以 label 快照永远比任何文档权威——包括本文。

### 3.2 当前实际链（2026-12-16 快照，以 label 为准）

按叠加顺序（`-f` 顺序即合并优先级，后面的覆盖前面的）：

```
1. /root/yx-workbench-cloud/deploy/cloud/docker-compose.yml   ← 基础
2. /root/yx-ppt-canary-888394e/canary.yml
3. /root/yx-a5-release-f70f71fdf24e/a5-pilot.yml
4. /root/yx-dualfix-8fcd739.sf7xpI/release.yml
5. /root/yx-delivery-gate-bf2e5f0/release.yml
6. /root/yx-planning-ui-e2f7814/ui.yml
7. /root/yx-handbook-json-6dbd4d25292a589de2debcd50eb8cf86db968068/pin.yml
8. /root/yx-ppt-disk-policy-5999800/ppt-disk.yml
9. /root/yx-upgrade-9c9d1be-20261215T073000Z/config/spawner.yml / study-backend.yml
10. /root/yx-pr19-04cb7f4/config/spawner.yml                    ← 仅 spawner
11. /root/yx-deploy-b27c6e0-20261216T021646Z/release.yml        ← 最新 tip
```

命令模板（以 study-backend 为例，先按 3.1 核实再执行）：

```bash
cd /root/yx-workbench-cloud/deploy/cloud
docker compose \
  -f docker-compose.yml \
  -f /root/yx-ppt-canary-888394e/canary.yml \
  -f /root/yx-a5-release-f70f71fdf24e/a5-pilot.yml \
  -f /root/yx-dualfix-8fcd739.sf7xpI/release.yml \
  -f /root/yx-delivery-gate-bf2e5f0/release.yml \
  -f /root/yx-planning-ui-e2f7814/ui.yml \
  -f /root/yx-handbook-json-6dbd4d25292a589de2debcd50eb8cf86db968068/pin.yml \
  -f /root/yx-ppt-disk-policy-5999800/ppt-disk.yml \
  -f /root/yx-upgrade-9c9d1be-20261215T073000Z/config/spawner.yml \
  -f /root/yx-upgrade-9c9d1be-20261215T073000Z/config/study-backend.yml \
  -f /root/yx-deploy-b27c6e0-20261216T021646Z/release.yml \
  --env-file .env up -d <service>
```

> 建议：接手后找个低峰窗口把这串 overlay 合并固化成一个文件（或把 tip 配置回写进基础 compose），消除这个认知负担。做之前务必备份并逐个服务核对 label。

### 3.3 其他 compose 陷阱

- `deploy/cloud/docker-compose.yml` 里 spawner 的 `environment` **硬编码**会盖掉代码默认值（`YX_DAILY_BUDGET_CNY` 事故）。改代码默认值前先看 compose 里有没有同名变量
- LiteLLM 的 hooks 是**挂载卷**——改了 `deploy/gateway/hooks/` 后 `compose up` 不会触发重建，**必须单独 `docker compose restart litellm`**
- 最新 overlay 里 spawner/study-backend 要求 `YX_BROWSER_PROOF_KEY`（`:?required`），该值在 `.env` / overlay 的 `proof.env` 里

## 4. 当前运行版本（2026-12-16 快照）

| 组件 | 镜像 |
|---|---|
| spawner | `yx-spawner:b27c6e0-amd64` |
| study-backend | `yx-study-backend:b27c6e0-amd64` |
| gateway-front | `yx-gateway-front:b27c6e0-amd64` |
| 实例镜像（`.env` 的 `YX_INSTANCE_IMAGE`） | `yx-harness:b27c6e0-amd64` |
| browser | `yx-browser:20261205` |
| web-proxy | `yx-web-proxy:search-20261205` |
| a5-renderer | `yx-student-a5-renderer:sc-worker` |
| litellm | `ghcr.io/berriai/litellm:main-stable` |

⚠️ **不要按本文假设现状**——这个表会被后续部署推进。每次动手前 `docker ps --format '{{.Names}}\t{{.Image}}' | grep ^yx-` 核对。（教训：云端血统会被多个会话/多条任务线并行推进，2026-12-13 已踩过。）

## 5. 密钥与配置

### 5.1 文件布局（全部 `0400 root`，永不进 git/日志/聊天）

| 文件 | 内容 | 消费方 |
|---|---|---|
| `/etc/yx/minimax.env` | MiniMax 文本模型密钥（源文件） | deploy.sh 合成用 |
| `/etc/yx/tokenfree.env` | 生图平台密钥（源文件） | deploy.sh 合成用 |
| `/etc/yx/provider-upstream.env` | **合成产物**（MINIMAX_API_KEY / IMAGE_API_KEY 等 8 变量） | litellm 容器 env_file |
| `/etc/yx/search-upstream.env` | 搜索上游 | web-proxy |
| `/etc/yx/litellm-ui.env` | LiteLLM Dashboard 登录 | litellm |
| `/etc/yx/dnspod_token.env` | DNSPod API（证书 DNS-01） | issue-cert.sh |
| `/etc/yx/agent-config/plugins/pp_*.tgz` | 平台插件分发包 | spawner → 实例 |
| `deploy/cloud/.env` | 平台密钥（LITELLM_MASTER_KEY、YX_SESSION_SECRET 等 9 项） | compose |

⚠️ `provider-upstream.env` 是 `deploy.sh` 从 `minimax.env` + `tokenfree.env` **重新合成**的——手改它会在下次 deploy 时被覆盖，要改就改源文件。

### 5.2 当前状态

2026-12-16 已逐项核验：全部密钥文件与旧机 sha256 一致；LiteLLM 容器内 12 个引用变量全部注入；文本模型真实调用 200；生图主/备上游 `/v1/models` 鉴权 200。**密钥链是完整可用的。**

### 5.3 零成本测试链

```bash
cd /root/yx-workbench-cloud/deploy/cloud && bash deploy.sh --mock
```

会把上游切到 `mock-upstream`（零费用），改回真实上游重新跑 `bash deploy.sh`。测试**禁止真实生图**（费用红线）；文本模型验证用 `max_tokens=1`；生图密钥用 `GET /v1/models` 验鉴权（不产生费用）。

## 6. 实例生命周期（另一条生死线）

- **禁止直接 `docker stop` 实例容器**——spawner 在 PG 里追踪状态，绕过它会让行卡在 `ready` 导致 ensure 短路
- 正确流程（滚动实例）：
  1. 构建新实例镜像 → 改 `.env` 的 `YX_INSTANCE_IMAGE`
  2. 按 overlay 链 `up -d spawner`
  3. 用户实例：用该用户的会话调 `POST /api/instances/stop` 再 `POST /api/instances/ensure`（数据卷保留）
  4. 预热池：管理台 `POST /admin/instances/<id>/reclaim`
- 调试会话铸造：`sessions` 表 `token_hash = sha256hex(token)`，`users` 表按 username 查 id
- 实例跑在 **gVisor（runsc）** 里，不要在实例容器里假设有完整宿主能力

## 7. 插件的分发机制

- 大部分研学插件**烘焙在实例镜像**里（`deploy/images/harness/Dockerfile` 的插件循环 + `deploy/profiles/study-lite`）
- **例外：`study-trip-workflow` 走 platform_plugins tgz 分发**（`/etc/yx/agent-config/plugins/pp_*.tgz`），不在镜像里
- macOS 重打 tgz **必须用 python3 tarfile**（防 xattr 污染），不能用系统 tar
- 插件分发目录在实例内落地为 `/data/dsh-home/platform/plugins`

## 8. 网络与安全的既定制约

- 三个 Docker 网络：`yx-tenant-net`（internal，172.32.40.0/24）、`yx-egress-net`、`yx-spawner-net`（internal）
- **租户隔离靠宿主机 nftables 规则**（当前 18 条）。如果 Docker network/bridge 重建，必须重检/重套规则，否则租户实例可能获得不该有的出网能力
- `YX_INSTANCE_PUBLIC_PORT=9500` 是**故意的**：实例 authority 校验用它生成/校验 Host。不要"修正"成 443，除非真的改入口架构——否则实例 API 会返回精确的 `403 请求来源不被允许。`（`services/spawner/src/proxy/instance-proxy.ts` 的 `sameOrigin()`）

## 9. 证书与域名

- Let's Encrypt DNS-01 证书，覆盖 `anxinban.art` / `app.anxinban.art` / `*.i.anxinban.art`
- 签发：`deploy/cloud/issue-cert.sh`（依赖 `/etc/yx/dnspod_token.env`）
- 自动续期：`yx-cert-renew.timer` 每周检查，剩余 <30 天才续签（`renew-cert-if-needed.sh`）
- 已知缺口：`www.anxinban.art` **不在证书 SAN**（历史遗留，主入口不受影响；要用 www 需下次签发时加进 SAN）
- DNS 四条 A 记录（`@`/`www`/`app`/`*.i`）当前都指旧 IP，是刻意的 relay 架构，不要"顺手"改回新 IP

## 10. 数据与备份

- 两个 PG 容器：`yx-cloud-spawner-pg-1`（平台库：users/instances/sessions）、`yx-cloud-litellm-pg-1`（积分明细 spendlogs）
- 迁移终态备份（两台机器都有）：`/root/yx-backups/migration-final-20261215T123140Z/`（`litellm-final.pgdump` + `spawner-final.pgdump`）
- 新机上的滚动备份目录：`/root/yx-backups/`（`new-pre-final-*`、`pr19-04cb7f4-*`、`pre-b27c6e0-*` 等，部署前自动留档的惯例——**你部署前也应该照做**）
- 租户数据：14 个 `yx-tenant-*` docker 卷 + `yx-cloud_study-data` 等；实例销毁重建数据卷保留

## 11. 健康检查速查

```bash
# 公网入口（经 relay 的完整链）
curl -s https://app.anxinban.art:9500/healthz        # 期望 {"status":"ok","database":"up"}

# 新机本机
ssh -i <key> ubuntu@106.52.74.173
sudo docker ps --format '{{.Names}}\t{{.Status}}' | grep ^yx-cloud
sudo docker exec yx-cloud-spawner-pg-1 psql -U yx -d yx_spawner \
  -Atc "SELECT status,count(*) FROM instances GROUP BY status"

# relay（旧机）
ssh rockylinux 'systemctl is-active yx-ingress-relay.service'

# 证书续期
sudo systemctl list-timers yx-cert-renew.timer

# 部署自带冒烟
cd /root/yx-workbench-cloud/deploy/cloud && bash smoke.sh
```

## 12. 典型的"改代码→上线"全流程

1. 本地 Mac 仓库改代码，跑测试（各组件 test/typecheck/build 命令见 `AGENTS.md` 与各自 README）
2. push 到 GitHub 对应分支（PR 流程见仓库惯例）
3. rsync 到新机（**遵守第 2 节的 exclude 生死线**）
4. 构建镜像：Dockerfile 在 `services/spawner/Dockerfile`、`deploy/images/harness/Dockerfile` 等处；**构建上下文必须是完整仓库树**（新鲜 rsync 或上一版 overlay 的 `src/` 快照，见第 2 节警告）；镜像标签沿袭 `<sha>-amd64` 风格
5. **新建一个 release overlay 目录**（`/root/yx-<feature>-<sha>/`，含 `release.yml` + 需要的 `src/` 快照 + `proof.env`），不要原地改旧 overlay
6. 部署前备份：`pg_dump` 两个库到 `/root/yx-backups/pre-<sha>-<ts>Z/`
7. 按第 3 节的链 `up -d` 目标服务；litellm hooks 改动记得单独 restart
8. 滚动实例（第 6 节）；观察 `docker logs`、spawner 启动日志里的 `publicBaseUrl`/`instancePort`
9. 用真实链路验证（登录→ensure→实例 API），费用红线见 5.3
10. 把部署实录写进 `AGENTS.md`（这是本项目的协作记忆，下一个会话靠它不重踩坑）

### ⚠️ 发布的用户可见代价（2026-12-17 实证）

**管理台每发布一次（加/删模型、发插件），所有在线实例都会被硬重启**（`refreshLiveInstances`：stopRow→bootRow，无视活跃连接——`activeConnections` 计数只保护闲置回收，不保护发布路径）。用户视角 = 使用中突然断连；数据卷保留、会话可恢复，但进行中的 Agent 任务会断。实证：2026-12-17 09:50-09:56 三次发布（r42/r43/r44），在线用户每次都被踢断。**操作纪律：发布要选低峰、能合并就合并一次发完、有条件先通知用户；根治需在代码层让 refresh 尊重活跃连接或延迟执行。**

## 13. 明确的遗留事项（不是缺陷，是待决策）

**✅ 已上线（2026-12-17）**：发布踢人修复（activeConnections 感知 + config_revision
收敛）随 `yx-spawner:f4ac952-amd64` 部署完毕，并行雷达 WIP 已收口进 git 分支
`fix/publish-respect-connections`（`954c886`+`f4ac952`）。生产实证：发布 r45 时活跃实例
deferred、无连接实例 4 秒滚动。完整实录见 `AGENTS.md` 同日期章节。

## 15. 研学知识库（yanxue-kb，2026-12-16 上线）

独立 RAG 系统，与研学主栈松耦合，但已被研学 Agent 作为内置工具调用。

**部署形态**

- 运行目录 `/root/yanxue-kb/`（独立源码树，不属于 yx-workbench-cloud，独立 `docker compose` 管理）
- 容器：`yanxue-kb-frontend`（nginx :80）+ `yanxue-kb-backend`（FastAPI），均 healthy；数据在目录内 `docs/`（27 份研学资料）、`data/kb.sqlite3`（预建索引）
- 管理入口只绑 `127.0.0.1:18083`，经 SSH 隧道访问：`ssh -fN -i <001DNT.pem> -L 18083:127.0.0.1:18083 ubuntu@106.52.74.173`，登录 `admin/dnt123456`（弱密码，**不要暴露公网**；若要公网域名先改密码再评估）
- LLM 熔断链：自建 `qwen.dntai.online`（Qwen4-35B）→ qwen3.8-flash → deepseek-v4.1-flash；密钥在 `backend/.env`
- 归档原件：`/root/yx-zsk-archive/研学知识库.zip`

**Agent 调用链（账号间知识库互通的实现方式）**

```
实例内 study_rag_query 工具（dsh-study-rag 插件，镜像烘焙）
  → POST $YX_WEB_PROXY_BASE/rag（实例 env 注入，tenant-net 硬编码 IP）
  → web-proxy handleRag（90s 超时）
  → $YX_RAG_UPSTREAM_BASE/api/query = http://yanxue-kb-frontend/api/query
  → KB 检索 27 份资料 + LLM 生成带引用答案
```

- `YX_RAG_UPSTREAM_BASE` 配置在 `/etc/yx/search-upstream.env`（不在 git 里）；未设时默认 `https://rag.dntai.online`（公司 Mac 隧道备份路径）
- KB frontend 同时挂 `yanxue-kb_default` 和 `yx-egress-net`（external）两张网——web-proxy 按容器名可达
- **平台级共享**：所有租户/账号共用同一知识库，无按租户隔离；多机构隔离是未实现的扩展点
- 内容运营：在 KB web 界面上传新资料 → 自动索引 → 所有 Agent 立即可查，无需重启任何服务

**运维要点**

- 改动 KB 后用 `cd /root/yanxue-kb && docker compose up -d`（它是独立 compose，没有 overlay 链，不受主链纪律约束）
- web-proxy 的 tenant-net IP `172.32.40.12` 是 base compose `ipv4_address` 静态钉死的，正常重建不变；但若有人改动/删除钉死配置或换子网，全部运行中实例的 rag/search/browse 会断（实例 env 硬编码该 IP，spawner `config.ts` 默认值同款），必须滚动实例
- Dockerfile 不要恢复 `--extra-index-url https://pypi.org/simple`（服务器直连 pypi.org 会卡死，备份在 `backend/Dockerfile.bak-pypi`）
- KB 系统本身无 MCP 功能，纯 REST/JSON（`/api/query`、`/api/documents`、`/api/upload` 等，FastAPI 自带 `/docs`）
- 检索质量评测与租户隔离/IP 加固方案：`docs/reports/KB-RAG-EVALUATION.md`（2026-12-16，含 6 组实测数据）

---

## 14. 求助索引

- 部署事故与教训的权威记录：仓库 `AGENTS.md`（每次部署后必须更新）
- 云平台内部设计：`DEPLOY-PLAN.md`、`DEPLOY-RESUME.md`、`docs/`
- 网关预算/积分错误码三处文案必须同步：`deploy/gateway/hooks/yanxue_guard.py` + `services/gateway-front/src/errors.ts` + `services/spawner/src/gateway/client.ts`（文件内有注释）
- 费用红线：**image-gen 连真实付费 provider，测试不生图**

## 16. 部署实录（2026-12-17 下午）：工作台三修复 + canary pin 陷阱

### 修复内容（commit c2881db，分支 fix/publish-respect-connections）

1. **策划工作台自动打开**：进入会话时 `openWorkspace` 同时打开「项目数据」和「策划工作台」两个 tab（后者探测注册表、未安装时不报错），落在最前。用户不再需要在分栏开始页里翻三张卡。
2. **会话-项目归属排他化**：`linkSession` 原子化（内存-磁盘同一 critical section）+ 关联时把会话从其他项目的 links 里剔除。`study_get_project` 等**读取路径不再产生归属**（latch 到当前工作区项目）。`project-sessions` API 拆出 recorded/merged 两视图，客户端 recorded 优先、并列时偏向当前项目、**任何解析结果都不会把错的项目写进 state**。存量污染在第一次写/切换时自愈。
3. **审查闭环**：插件加载偶发失败（"Failed to load plugins"）归因为框架级 boot 竞态（实例 listening 先于插件初始化），非本次范围，见下。

### ⚠️ canary pin 陷阱（本次新发现，重要）

- **每个 release overlay 都硬编码 `YX_INSTANCE_CANARY_IMAGE_ID` 字面值**，把 wuliang（`u_Ia0cpxZOEZUV`）钉在当次镜像的 sha256 上。链尾的 overlay 赢。
- 后果：**只改 `.env` 的 `YX_INSTANCE_IMAGE` 对 wuliang 无效**——pin 优先于 env（`bootRow`：`pinnedImage ?? this.instances.image`）。本次滚动实例后发现还跑旧镜像，根因即此。
- 正确姿势：**每次发布实例镜像更新时，新建 overlay（如 `/root/yx-deploy-<tag>-<ts>/release.yml`）写入新镜像的完整 sha256 作 pin，加入 compose -f 链尾再 up spawner**。本次的 overlay：`/root/yx-deploy-c2881db-20261217T152000Z/release.yml`。
- 待决策：这个 pin 机制原本是 A5 试点的冻结设施，但实操上每次发布都在重钉——它到底还应该存在吗？如果 wuliang 不再需要在不可变镜像上验证 A5，建议从 a5-pilot.yml 移除 pin 段让他回归普通用户通道。

### 本次部署的验证证据

- 镜像 `yx-harness:c2881db-amd64`（sha256:5a277098bc70…）实例内 `grep linkExclusive/findOwner` 命中。
- 全新会话右侧栏 tabs=[项目数据， 策划工作台]、激活态=策划工作台（无持久化布局干扰的干净验证）。
- 切换项目后 state 文件排他（会话只在天津小学 links）；刷新后工作室项目不再翻错。
- 「采用」按钮真实点击终审：mealPref 落表 confirmed/user、suggestions 清空、事件落账——问题4 最终确认是问题3 的下游症状，功能本身健康。
- prewarm 池：admin reclaim 销毁旧镜像实例后，池子自动以新镜像补充（inst_67645c65d185e3dc）。

### 残留事项

- 插件加载偶发失败（框架级）：实例 boot 时 listening 先于插件初始化完成，冷启动小概率撞到 "Failed to load plugins"，刷新即愈。根治要 harness 框架的就绪探针改为「插件清单端点 200」而非纯端口监听——工作量大，暂未排期。
- 服务器树与 git 的持久偏差：本次部署直接把 plugins/study-material-design 源码落进服务器树（与 origin/fix 分支 c2881db 一致），但**服务器树不是 git 仓库**，并行会话在 radar 目录的持续改动只在树上。任何时候重建镜像前，先 diff 确认树里没有别人的未捕获工作。

## 17. 部署实录（2026-12-17 晚）：文案修复 + transport 未部署的发现

### 文案修复（commit f2b3375，外科手术式落树）

策划工作台依赖传播的「已过期」改为用户能懂的措辞：阶段横幅「需要重新确认：X已修改。之前的内容都还在，核对一遍没问题，再点一次『确认』就行」；成果「需重做」、模块「需核对重写」、审查「需重新审查」。报价有效期类的「已过期」是正确用词未动。镜像 `yx-harness:copyfix1-amd64`（sha256:5d949819…），overlay `/root/yx-deploy-copyfix1-20261217T202500Z/`。

### ⚠️ 重大发现：服务器树与 git 的偏离已经在吃功能

- **transport 路线查询（git 9a16af0，策划工作台接入真实路线查询）从未部署过**。服务器树的 study-planning 停留在 pre-transport 状态，两台实例镜像（旧的和我新构建的）里都没有它。
- 原因：服务器树不是 git 仓库，靠各会话 rsync 累积；parallel 会话把 transport 提交进了 git 但从未同步到树上。本次文案修复因此**不能**整目录 rsync（会把未验证的 transport 偷渡进生产），改为对服务器版文件做精准字符串补丁（17 处）。
- 后果：镜像内容与任何 git commit 都不完全一致——这就是标签用 `copyfix1` 而非 commit 哈希的原因。
- **待办（重要）**：要么把服务器树 git 化（推荐：树上 `git init` + 对齐 origin 血统 + 把树上独有改动逐个收口），要么建立「部署必须从 git checkout 构建」的纪律。在此之前，每次部署都要做本章 16 节同款 diff 排雷。

## 18. 手册核验隔离渲染签名服务：WP0–WP4 实现（2026-12-18）

> 计划：`docs/plans/2026-12-18-handbook-verification-service.md`（已锁定，附录 A 为验收记录）。

- **2026-12-18 会话（lead，Codeium/DeepSeek）**：完成 WP1（`services/handbook-render` 新服务 + Dockerfile + 16/16 测试）、WP2（spawner config/env 注入/FORBIDDEN/销毁吊销钩子 + compose 三卷 + .env.example，spawner 368 pass）、WP3（study-manual 远程/离线显式分叉 + deck-studio PPTX 出口提示 + stored-handbook.md 更新，插件测试 58/58 + 90/90）、WP4（`scripts/verify-study-handbook-local.mjs` 修阶段闸门后 6 份文件通过；新增 `scripts/verify-handbook-render-e2e.mjs` 四份文件全链 + 负例矩阵 + 并发 ×4 + 连续 ×10 全通过）。
- **未执行 WP5/WP6 生产部署**（需低峰窗口；部署前必须按 §16/§17 教训 diff 服务器树、读运行容器 label 的 overlay 链）。
- 契约补注两处（已写回计划）：§5.1 请求体补 `expectedRevision`；§5.5 deck-studio PPTX 不在本期远程链路。
- 接手时工作区处于 `pull --rebase --autostash` 半冲突状态：已按已提交的对应版本（`c2881db` workspace-links、`954c886` deferred-refresh）解决，`docs/deploy/simtest-20261210.md` 与未跟踪截图保留。本计划改动建议单独 `[handbook-verify]` 提交。

## 19. 策划工作台白板事故修复（2026-12-18 傍晚）

**事故**：用户在需求采集点「确认需求，进入课程规划」后策划工作台变一片白板。遥测还原：确认成功→9 秒白屏→两次手动刷新→慌乱翻遍各阶段→撤回重确认。机制链：①骨架屏近乎纯白；②快照为空时轮询 `if (!current) return` 直接放弃，永远不再重试；③首载断网静默标离线不出错页；④GET 无超时，DPI 干扰网络（TCP 通数据不出）让 fetch 永远悬挂；⑤落点是空课程页，用户误以为数据丢失。

**修复**（git `30ee238`+`9a1684c`，task/cloud-wave2）：轮询自愈重试 / 首载断网出带重试按钮的错误页 / GET 15s 超时（写不设防重复提交）/ 课程页空态分流（需求已确认时明示「需求已确认存好」）。e2e 故障注入回归测试在 `tests/studio.e2e.mjs` 尾部。

**部署新通道——插件中心免镜像重建**：`dsh-study-planning` 首次以替代包形式发布（platform_plugins 0.1.1, replaces_builtin=dsh-study-planning）。方法：python3 tarfile 打包（package/ 布局，防 macOS xattr）→ 铸 admin 会话（sessions 表 INSERT,sha256 hex）→ `curl -F package=@x.tgz -F replacesBuiltin=dsh-study-planning http://<spawner-ip>:8080/admin/plugins`（无 Origin 头绕过同源检查；303=成功）→ addPlugin 内部自动 publish 滚动实例。验证：实例内 `/data/dsh-home/platform/plugins/dsh-study-planning/lib/client.js` md5 与本地构建一致。

**注意**：yx-inst-inst_2959f8055d5c7020 是不在 instances 表的孤儿容器（滚动时未被重启，插件是旧版）；transport 路线查询（9a16af0）至今不在 task/cloud-wave2 分支，只在侧分支——部署本分支无此污染风险，但分支拓扑混乱待收拾。copyfix（f2b3375）已 cherry-pick 进主分支（3c232c3），git 与生产语义对齐。

## 20. 多会话分叉收口（2026-12-18 晚，merge d26a1e5）

**事件**：planning 插件生产版 0.1.1（白板修复，主干构建）被 0.1.2（transport，侧分支构建）
覆盖——两边功能互斥，谁都不全。用户下令：云端版本同步本地、全部进 git。

**已完成的收口**（分支 task/cloud-wave2，merge 提交 + 同步提交）：
- `fix/publish-respect-connections` 5 提交合并进主干（transport 路线查询 / 发布不踢断活跃连接 /
  radar 代理机构收口 / 项目归属排他化 / 措辞修复），与白板三修 union。冲突三处均双侧并集。
- `study-photo-deck` 0.2.3 从服务器树整体搬入仓库（此前 git 零痕迹），已注册进
  `deploy/profiles/study-lite` 烘焙清单。**服务器树源码比 git 新的插件今后一律先收口再改**。
- `study-material-design` → 0.2.4（PPT工作台导航 + deck 图标）；`study-planning` → 0.1.3（union）。
- manual/radar/deck-studio 核对后**保持合并版**：服务器树反而落后（缺手册核验与 radar 丰富管线）。
- 验证：planning 80/80、material-design 159/159、photo-deck 29/29、typecheck×3 全绿。

**⚠️ 主 worktree（harness-poc）状态警示**：并行会话有**未提交**的 spawner 模型健康/路由分组
代码（services/spawner 7 文件，12-18 早晨），跑在 127.0.0.1:18082 开发 spawner 上。合并进主干时
`platform/service.ts` 与 `package.json` 与本次集成分支冲突，需人工收口。该会话完成提交前，
不要动那些文件。主 worktree plugins/ 里 planning/material-design 的 **lib/ 构建产物是合并版**
（union），但**跟踪源码还是旧版**——这是刻意的零干扰同步手法；下次 git 合并后自然对齐。
`plugins/study-photo-deck/` 在主 worktree 是未跟踪完整副本（内容=仓库版）。

**本地 3180 现状**：重启后运行 union 版本——planning 白板修复+transport 兼备（生产实证
client.js 双签名）、material-design 带 PPT工作台导航+deck 图标、photo-deck 已加载（plugins
API 可见 0.2.3）。**photo-deck 工作区服务在 127.0.0.1:4199**（`npx tsx server/workspace.ts`，
本地 iframe 直连它；生图密钥 `~/yx-work/keys/photo-deck.env` 不存在，AI 生图不可用但其余功能在）。

**遗留 half-wire-up #5**：transport 的**后端**（backend/study 的 map-client/transport.ts）从未
部署生产——生产 0.1.2 的路线查询 UI 必然 503/404。本地 8896 同样未更新（tsx 直跑主 worktree
源码，受上面警示约束）。正经修复=后端部署任务，两端一起。
