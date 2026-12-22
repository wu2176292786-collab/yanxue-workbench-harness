# harness-poc — Agent 工作指南

用户的 **dsh（DeepSeek Harness）Agent 工作台**（3180 端口），是后续所有开发的主战场。兄弟项目 `../主体/`（5178 研学实践宝）已停止开发，进入维护态。

## ⚠️ 重大发现（2025-12-03）：腾讯云部署

研学Agent工作台**已部署在腾讯云 root@211.159.186.39**（用户确认：ssh 免密直连）：
- docker 容器 `yx-inst-inst_*` 多个实例暴露 3180/tcp（dsh harness）
- `~/dsh-superagent-prototype/` 含 cordis 配置+DNT研学经营报告
- 机上有 cloudflared——本地 3180 可能是 cloudflare tunnel 到云服务器的映射，本地 harness-poc 是开发副本
- 下会话必查：本地 3180 与云端实例的关系（tunnel? 双活?）、docker compose 位置、云端是否也有 GPU/超分项目

## 部署实录（2026-12-15）：生产迁移到新腾讯云 + 旧 IP 临时入口 relay

**当前生产真实形态已经改变，不要再按“应用跑在 211.159.186.39”理解：**

- 研学 Agent 应用、数据库、租户数据卷、工具链都已迁移到 `ubuntu@106.52.74.173`（Ubuntu 24.04，新机）；旧机 `root@211.159.186.39` 的 `yx-cloud-*` / `yx-inst-*` 容器全部停止。
- 但 DNS（`@`、`www`、`app`、`*.i`）当前仍指向旧 IP `211.159.186.39`。原因：新 IP 对外访问 `anxinban.art` 时，带 SNI 的 TLS ClientHello 会被网络路径间歇性 RST（本机与第三台 VPS 均复现；旧机腾讯云内网访问新机正常）。这是新 IP/账号入口网络策略问题，不是 Caddy/证书/应用问题。
- 用户决定**暂用 relay**：旧机只跑 systemd 服务 `yx-ingress-relay.service`（`/etc/systemd/system/yx-ingress-relay.service`），命令为 `socat TCP-LISTEN:9500,bind=0.0.0.0,fork,reuseaddr TCP:106.52.74.173:443`。用户仍访问 `https://app.anxinban.art:9500`；TLS 在新机终止，真实应用/数据库都在新机。
- relay 限制：只转发 TCP（没有 UDP/HTTP3）；新机看到的远端 IP 主要是旧机 IP，审计/限流的客户端 IP 不保真。不要关停旧机，也不要在 relay 期间启动旧机 `yx-cloud-*` 应用容器，否则会回到双写/旧数据风险。
- 若要彻底去掉 relay，需要先解决 `anxinban.art` 在新腾讯云账号/IP 上的备案或入口网络策略；之后 DNS 直指 `106.52.74.173` 并停用 relay。若改用 443 作为规范入口，还要同步调整 `YX_PUBLIC_BASE_URL`、`YX_INSTANCE_PUBLIC_PORT` 和实例 URL；当前规范入口仍是 `:9500`。

**新机生产 compose 血统（重要，base `docker-compose.yml` 单独看会误导）：**

- 运行镜像必须是：spawner `yx-spawner:9c9d1be-amd64`、gateway-front `yx-ppt-disk-policy:5999800`、study-backend `yx-study-backend:9c9d1be-amd64`、实例基础 `yx-harness:9c9d1be-amd64`。
- `/root/yx-upgrade-9c9d1be-20261215T073000Z/config/yx-cloud-*.json` 保存了旧生产容器的 compose label 链。重建时用它，不要手写裸 `docker compose up`：
  - gateway-front：按 `yx-cloud-gateway-front-1.json` 原样执行；
  - spawner：`yx-cloud-spawner-1.json` 追加 `--env-file /root/yx-upgrade-9c9d1be-20261215T073000Z/config/proof.env -f .../config/spawner.yml`；
  - study-backend：`yx-cloud-study-backend-1.json` 追加 `--env-file .../proof.env -f .../config/study-backend.yml`。
- 不要使用 upgrade 目录里的 maintenance `pilot.yml` / `roll.yml` / rollback overlay 作为正常生产链；它们会把 spawner command 改成维护脚本。
- `rechecked-images.json` 记录的是旧机 image/container ID；新机是本地构建，部分 image ID 不同，不能照搬做严格校验。
- 新机 compose 已额外发布 `443->9500` 以便 relay；9500 也保留映射。生产 URL/实例 authority 仍按 `:9500` 配置。

**迁移数据与备份位置：**

- 最终 PG dump：`/root/yx-backups/migration-final-20261215T123140Z/`（旧机和新机均有副本），包含 `spawner-final.pgdump`、`litellm-final.pgdump`。
- 新机覆盖前测试库备份：`/root/yx-backups/new-pre-final-20261215T123248Z/`。
- 最终业务卷同步使用 `--delete` 精确收口，覆盖 `study-data`、A5 receipts、web/browser logs、caddy-data、image-quota-redis 和 14 个租户卷；`/etc/yx` 也最终同步。
- 迁移专用 SSH key（fingerprint `SHA256:VavbuALaor/z6krvAZ87EuLw0YUTW1YMCaR+Q2jRzPI`）已从两台机器移除；不要再使用它。
- 新机已装 `yx-cert-renew.timer`（每周检查，`/root/yx-workbench-cloud/deploy/cloud/renew-cert-if-needed.sh`；剩余少于 30 天才调用 `issue-cert.sh`）。不要用手动 cron 重复续期。
- `yanxue-pg`（旧原型 PG）和 `study-profit-calculator`（端口 18100）经用户确认**先不迁移**，仍在旧机作为独立资产运行/保留。

**2026-12-15 切流后已验证：** relay 入口 `/healthz` 200 且证书链校验通过；管理员登录 200；实例 ensure ready；实例子域 `/study/api/projects` 200；实例 stop 200。切流后活跃浏览器会自动 ensure，看到 `inst_0cee...` / `inst_ca4...` ready 是生产使用迹象，不要误判为迁移残留。

> 📌 **运维交接文档（2026-12-16）**：`OPS-HANDOVER.md`（仓库根目录；新机已同步到 `/root/yx-workbench-cloud/OPS-HANDOVER.md`）——写给继续在新服务器上改项目的人：relay 架构、完整 overlay 链、密钥布局、实例滚动生死线、改代码→上线全流程。接手先读它。
> ⚠️ 注意：`b27c6e0` 部署（约 2026-12-16T02:15Z，pre-b27c6e0 备份在 `/root/yx-backups/pre-b27c6e0-20261216T021518Z/`）**没有在本文件留下实录**，当前 spawner/study-backend/gateway-front/harness 均为 `b27c6e0-amd64`。现状以运行容器 compose label 为准，必要时补写这段实录。

## 部署实录（2026-12-21）：印刷管线 ncnn 超分换血上云——study-backend/press 双镜像首发

**范围**：`feat/studio-print-pipeline` 分支（37c2c66 引擎换血 + 111cd72 并行收口 + f8e500f/fe28048/e36e7d6/3d14ae5 构建修复链）。双镜像 `yx-study-backend:ncnn-printpipe-amd64`（1.63GB）+ `yx-study-press:ncnn-printpipe-amd64`（773MB），构建源码 `/root/yx-build-ncnn-111cd72/study-mock`（含 wheelhouse/字体种子，均不入 git）。备份 `/root/yx-backups/pre-ncnn-printpipe-20261221T030734Z`。

**compose 变更**（base 文件直接改，proxyfix 先例）：study-backend image→ncnn-printpipe；**mem_limit 512m→1024m**（ncnn 超分峰值 RSS 实测 416MB@12MP 帽沿，基线 137MB，512m 必破）；env 增 `YX_STUDIO_ARTWORK=on`/`YX_UPSCALE_LOCAL=on`/`YX_PRESS_DIR=/press-spool`；新服务 **study-press**（制版工人首部署：network_mode none/read_only/全 drop cap/tmpfs，共享 press-spool named volume sqlite 队列）。

**生产实证**：双容器 healthy；press 工人心跳 sqlite 实测 352ms 龄；生产容器内 ncnn 超分真实海报 2048×3072 精确输出；铸造探针租户 JWT（HS256/scope study:write）打 artwork+press 路由——鉴权/scope/路由注册全通，如实 404 project_not_found；relay 入口 200、全部租户实例 healthy 无损。

**⚠️ 构建网络三重陷阱（腾讯云构建必踩，解法已入库 Dockerfile）**：
1. **deb.debian.org 极慢/EOF**——aliyun APT 镜像 + 重试环（harness 范式）；
2. **bookworm-slim 无 ca-certificates，apt 验证不了 https TLS（鸡生蛋）**——node:tls rootCertificates 落盘作 apt CaInfo；
3. **容器网络对 aliyun CDN 大文件 ~200KB/s 拨号速，宿主同文件 15MB/s**（根因未查明，--network=host 也无效，疑 CDN 按客户端指纹调度）——**wheelhouse 预播种子 + pip --no-index 离线安装**；ncnn 依赖闭包易漏：tqdm/requests/urllib3/idna/charset-normalizer/certifi/portalocker。
4. github release 大文件（字体 zip）curl 超时——fonts/ocrdata 种子 COPY 预播，幂等 fetch 脚本兜底。

**⚠️ press 工人 uid 妥协**：镜像 USER 1000:1000，但 study-backend 以 root+cap_drop ALL 运行，非 root 工人写不了 root 创建的 sqlite（首部署事故：worker crash-loop readonly database）——compose `user: "0:0"` 覆盖上线，其余隔离面（无网络/只读/无 caps）完整。硬化收口（spool 属主规划）留作后续。

**transport 搭车知情**：服务器树从未部署的 `9a16af0` 路线查询随分支整体上舰——端点激活但实例无 UI、未配地图 env 时诚实 503，用户侧零可见变化。服务器树核查零独有内容，无回退丢失。

**遗留**：①实例插件仍 0.2.3 无印刷 UI——插件滚动链（实例镜像重建+逐台滚动）另立部署单；②测试台 tokenfree 密钥随 /tmp 消灭，真机 E2E 待密钥重建；③本地 Mac 验证产物 `/tmp/sr-bench-local`、服务器 `/tmp/sr-bench` 与 `/tmp/ncnn-build.log`/`/tmp/press-build.log` 留存可查。

## 部署实录（2026-12-17）：发布踢人修复上线（f4ac952）+ 并行雷达 WIP 收口

**背景**：r42/r43/r44 三连发布把使用中的庞超连踢 3 次（root cause：refreshLiveInstances
不检查 activeConnections）。修复分支 `fix/publish-respect-connections` 两个提交：
`954c886`（修复本体）+ `f4ac952`（收口服务器树上并行会话未提交的雷达 WIP——
代理机构库匹配/tj-ccgp/住宅代理出口，全部 radar 域纯增量）。镜像 `yx-spawner:f4ac952-amd64`，
overlay 第 11 层 `/root/yx-deploy-fix-refresh-20261217T104724Z/release.yml`（只覆盖 image）。

**部署序列（备份 `/root/yx-backups/pre-f4ac952-*`）**：migration 015 → 存量 ready 行
诚实补戳 r44（这些容器本就是 r44 重建的）→ label 链 + 新 overlay 重建 spawner。
migration 一次性容器的 env 从运行中 spawner 容器 inspect 提取（compose 构造的
YX_REDIS_URL 等手工凑不齐，此法可靠）。

**生产实证（republish r45，10:53 UTC）**：有活跃 WS 连接的 wuliang 实例被
**deferred**（旧世界会被当场踢断）；无连接的庞超实例 4 秒滚动重建、数据卷保留、
bootRow 自动打戳 r45；发布日志新增「N 台活跃延迟补刷」计数。测试 354/0fail。
注意：republish 紧接 spawner 重建之后，WS 尚未全部恢复，defer 测试条件不算最干净，
但两条路径（有连接→跳过 / 无连接→刷新）都在生产正确走通。

**遗留认知**：①预热实例 config_revision 不收敛（sweep 跳过 user_id 为空的行），
被原地认领时携带预热时配置——既有设计，与本次修复前一致，未变；②活跃用户若长期
不关浏览器，其实例版本收敛会推迟到连接排空——这是修复的既定取舍（宁可晚收敛不可踢人）；
③并行会话应养成 commit 习惯：本次收口前运行容器与任何 commit 哈希都不符。

## 部署实录（2026-12-16）：管理台动态添加 deepseek-v4.1-flash 模型

- 通过平台既有的「全局模型管理台」机制（`POST /admin/models` → LiteLLM `/model/new` → DB + publish）添加，**不改 yaml、不重启任何容器**：`deepseek-v4.1-flash` → 上游 `DeepSeek-Flash` @ `https://api.minimaxi.com/v1`，复用主 MINIMAX key（与 yaml 内置 MiniMax 模型同渠道；若用户的 M Plan 套餐绑在备用 key 账号上，需改key时走管理台编辑）。
- 该模型即 DeepSeek-V4.1-Flash-1214（MiniMax 三方模型线）：1M 上下文、384K 最大输出、思考模式、图像输入。定价按官方高峰价入 2 元/输出 8 元每百万 tokens（空闲时段上游半价，平台侧保守按高峰计）。
- 验证：LiteLLM `/model/info` 落库（db_model）；**21/21 存量虚拟密钥白名单已自动同步**（syncKeyModels），实例无需重启轮换即可用；`/etc/yx/agent-config/catalog.json` 已含该模型；max_tokens=1 真实调用 200。
- 小知识：key 白名单里同时存在 `minimax-H3`——更早已有人用同机制加过模型，yaml 里没有属正常（动态模型不进 yaml）。

## 部署实录（2026-12-16）：研学知识库 yanxue-kb 上云并接入 Agent（study_rag_query 链路切本机）

- 独立 RAG 系统「研学知识库」已部署在新机 `/root/yanxue-kb/`（源码独立，不在 yx-workbench-cloud 树内），容器 `yanxue-kb-frontend`（nginx）+ `yanxue-kb-backend`（FastAPI）均 healthy，网络 `yanxue-kb_default`。27/27 份研学文档索引完整（预建 SQLite 复用）。原始压缩包归档 `/root/yx-zsk-archive/研学知识库.zip`；`backend/Dockerfile` 删过 `--extra-index-url https://pypi.org/simple`（直连 pypi 卡死），备份 `backend/Dockerfile.bak-pypi`。
- 管理入口只绑 `127.0.0.1:18083`（SSH 隧道访问，admin/dnt123456，**弱密码，勿暴露公网**）。LLM 熔断链：自建 `qwen.dntai.online`（Qwen4-35B）→ qwen3.8-flash → deepseek-v4.1-flash；密钥在 `backend/.env`（600）。
- **Agent 接入方式（不走 MCP）**：复用已有 `dsh-study-rag` 插件（实例镜像烘焙，注册 `study_rag_query` 工具，`cordis.patch.yml` 里 `proxyPath: /v1/tools/rag`、timeout 95s）——实例通过 env 注入的 `YX_WEB_PROXY_BASE/TOKEN` 调 web-proxy，web-proxy `handleRag` 再转发到 `${YX_RAG_UPSTREAM_BASE}/api/query`。**不需要新写插件**。
- 本次变更两件：① `/root/yanxue-kb/docker-compose.yml` 给 frontend 加挂 `yx-egress-net`（external，备份 `docker-compose.yml.bak-net`），web-proxy 可按容器名 `yanxue-kb-frontend` 直达；② `/etc/yx/search-upstream.env` 追加 `YX_RAG_UPSTREAM_BASE=http://yanxue-kb-frontend`（备份 `.bak-rag-20261216`），web-proxy 按其 label 链（base+canary+a5-pilot+dualfix+delivery-gate+planning-ui+handbook-json+ppt-disk+spawner.yml+study-backend.yml，三个 env-file：`.env` + `proof.env` + `/root/yx-a5-release-f70f71fdf24e/student-a5.env`）`up -d web-proxy` 重建生效。
- 此前 `YX_RAG_UPSTREAM_BASE` 未设置，默认走 `https://rag.dntai.online`（公司 Mac 经 Cloudflare 隧道的同套 KB，数据同为 27 份）——现已切到本机容器，**知识库不再依赖公司 Mac 在线/隧道存活**。
- 端到端已验证：实例 `inst_0cee9339c411d003` 内按插件同款参数 POST `/v1/tools/rag`（query=军训研学…）返回 850 字结构化答案、命中 3 份文档。
- **互通语义**：RAG 上游是平台级共享资源——所有租户/账号的研学 Agent 实例经同一 web-proxy 查同一个知识库，天然"账号间知识库互通"。无按租户隔离；若未来要多机构隔离，需在 KB 侧分 workspace + proxy 注入租户标识（未实现）。
- ⚠️ 脆弱点（既有架构，非本次引入）：运行中实例 env 的 `YX_WEB_PROXY_BASE` 是**硬编码 IP**（`http://172.32.40.12:8099`）。**已查证缓解事实（2026-12-16 下午复核）**：`172.32.40.12` 在 base compose 里用 `ipv4_address` 静态钉死，web-proxy 正常重建不会换 IP——风险不在"重建"，而在"有人改动/删除钉死配置或换子网"。spawner 默认值 `YX_INSTANCE_WEB_PROXY_BASE` 也硬编码同一 IP（`services/spawner/src/config.ts`），两层必须一致。改动 compose 网络段配置后必须滚动实例。
- ⚠️ compose 验证坑实证：web-proxy 只定义在 base 文件，但 `up -d web-proxy` 会对**整条链**做变量插值校验，缺 `YX_BROWSER_PROOF_KEY`/`YX_A5_*` 直接报错——必须带齐三个 env-file（见上）。

## 地图服务（高德）运维要点（2026-12-16 事故实证）

- 链路：实例插件 `study_map_*` → web-proxy 容器 `/map` → 高德；密钥 `YX_MAP_AMAP_KEY` 只存 `/etc/yx/search-upstream.env`，不进实例。
- **事故**：服务器迁移后高德 Key 的 IP 白名单不含新机出口 IP（106.52.74.173），全部调用返 `INVALID_USER_IP`(10005)、平台侧报 502 `map_upstream_rejected`。换 Key 即恢复。教训：**迁移/换出口 IP 时，第三方按 IP 白名单的密钥全部要同步更新**。
- 排障口径：审计日志在卷 `yx-cloud_web-proxy-log`（宿主机 `/var/lib/docker/volumes/yx-cloud_web-proxy-log/_data/audit.jsonl`），`"op":"map"` 可看每次调用状态。
- 改密钥后**必须重建容器**（env_file 只在创建时读取，`docker restart` 无效）：改 `/etc/yx/search-upstream.env` → `/root/yx-pr19-04cb7f4/compose-spawner.sh up -d --no-deps web-proxy`。备份先行。
- 验证口径：用实例 env 里的 `YX_WEB_PROXY_BASE`/`YX_WEB_PROXY_TOKEN` POST `/map` 端到端测，不要只测容器内 env。

## 部署实录（2026-12-15 夜间）：PR #19 项目菜单同步到新腾讯云

- PR #19 head `04cb7f414f27b7e0753ce2cd87603c71328fd403`（叠在 PR #18 `9c9d1be...` 上）已部署到新机生产。构建源码与 manifest 在 `/root/yx-pr19-04cb7f4/src`；`/root/yx-workbench-cloud` 里的插件源码不是完整 PR #18/19 树，只能把 `deploy/cloud` 当 compose 配置入口，**不要**用它作为实例镜像构建源码。
- 新镜像：默认实例 `yx-harness:04cb7f4-amd64`（`sha256:df05e6b82eb476503c779b71aaeef6874344602d089e0d1e88bec00fcdc26d96`）；PPT/A5 试点实例 `yx-harness:04cb7f4-ppt-amd64`（`sha256:91a75061bfe587a5ce6e4271dc3e82ec160f235921ee1ab91001127a4c1e0927`）；配套 Spawner `yx-spawner:04cb7f4-amd64`（`sha256:81c345520c7db7d437ca8837a945033864b6e56472703e1b4a8620e2e507bd3f`）。study-backend 仍为 `yx-study-backend:9c9d1be-amd64`，gateway-front 仍为 `yx-ppt-disk-policy:5999800`。
- Spawner 正常生产链已换成 `/root/yx-pr19-04cb7f4/compose-spawner.sh`（原迁移 chain + `/root/yx-pr19-04cb7f4/config/spawner.yml`）。`.env` 现在 `YX_INSTANCE_IMAGE=yx-harness:04cb7f4-amd64`；试点 canary 只以最终 overlay 里的 immutable `sha256:91a750...` 为准，不要只读 `student-a5.env` 里的旧 ID。
- 部署前备份在 `/root/yx-backups/pr19-04cb7f4-20261215T153938Z/`（含 `.env`、proof、旧 spawner overlay、compose label JSON、实例行和镜像摘要）。回滚先恢复 `env.before` 与旧 overlay，再按迁移 chain 重建 Spawner；在线实例如需回滚必须仍走用户会话 `stop → ensure`。
- 滚动结果：旧预热实例通过管理员 reclaim 销毁，新预热实例 `inst_e05d1fb4917f206b` 用默认 PR #19 镜像 healthy；`wuliang` 在线实例 `inst_0cee9339c411d003` 经用户批准后走 API `stop → ensure`，数据卷 `yx-tenant-t_c2fee3024ed1ba25-data` 保留，容器现为 immutable PPT 试点镜像 healthy。浏览器实证顶栏菜单出现「新建项目」和每行「删除项目」；未点击删除、未创建/删除项目、未触发付费生成。
- 当夜本机直连新机 22 曾出现“TCP 可连但 sshd banner 不到”的链路问题；从旧机跳转正常：`ssh -J root@211.159.186.39 -i <001DNT.pem> ubuntu@106.52.74.173`。这不是新机 sshd 故障（旧机可读到 banner，数分钟后直连也恢复）；relay `/healthz` 始终保持/恢复 200。

## 部署实录（2026-12-17 晚）：策划文案修复 + transport 未部署的发现

- 「已过期」系列措辞修复（commit f2b3375）：阶段横幅改为「需要重新确认：X已修改。之前的内容都还在，核对一遍没问题，再点一次『确认』就行」；成果需重做/模块需核对重写/审查需重新审查。报价有效期类正确用词未动。
- ⚠️ **服务器树缺少 transport**（git 9a16af0 路线查询）——从未部署。文案修复因此对服务器版文件做精准字符串补丁（17 处）而非整目录 rsync；镜像标签 `copyfix1` 不对应任何 git commit。
- 镜像 `yx-harness:copyfix1-amd64`，overlay `/root/yx-deploy-copyfix1-20261217T202500Z/`，滚动与验证同前录。服务器树 git 化或「从 git 构建」纪律是重要待办，见 OPS-HANDOVER 第 17 章。

## 部署实录（2026-12-17 下午）：工作台三修复 + canary pin 陷阱

- 分支 `fix/publish-respect-connections` commit `c2881db`；实例镜像 `yx-harness:c2881db-amd64`（sha256:5a277098bc70…）。
- 修复：①策划工作台随会话自动打开（openWorkspace 双开 tab，探测注册表）；②会话-项目归属排他化+读取不占位+recorded 优先（刷新不再翻错项目，存量污染自愈）；③「采用」按钮终审证清白——原失败是②的下游症状。
- ⚠️ **canary pin 陷阱**：每个 release overlay 硬编码 `YX_INSTANCE_CANARY_IMAGE_ID` 把 wuliang 钉在当次镜像 sha 上，pin 优先于 .env 的 YX_INSTANCE_IMAGE——只改 .env 滚动对 wuliang 无效。正确姿势：新建 overlay（本次 `/root/yx-deploy-c2881db-20261217T152000Z/release.yml`）写新镜像完整 sha 入链尾。
- 滚动路径：`.env` 改镜像 → 新 overlay pin → 权威链 `up -d spawner`（env 链：`.env` + `proof.env`(yx-deploy-b27c6e0) + `student-a5.env`(yx-a5-release)）→ 用户会话 stop+ensure → admin reclaim 滚 prewarm（池子自动按新镜像补充）。
- 验证：新会话 tabs=[项目数据,策划工作台] 激活策划；切换项目 state 排他；刷新不翻；采用点击后端落账 revision 11。细节见 OPS-HANDOVER 第 16 章。
- 残留：插件加载偶发失败为框架级 boot 竞态（就绪探针只看端口不看插件清单），未修；canary pin 机制存废待用户决策。

## 关键事实

- Magic Patterns MCP 已接入 Devin CLI 全局（`~/.config/devin/mcp_config.json`，key 存 `~/.config/devin/magicpatterns.key` 600 权限）——编程类 Agent 会话可直接生成/读取 UI 设计稿（MagicOS 项目），适合原型设计、界面重制；生成设计消耗 Magic Patterns 积分
- 研学领域知识统一维护在 `plugins/study-manual/references/domain/`。改动后同时重建镜像和团单发布包，后者运行 `cd plugins/study-trip-workflow && npm run release`。
- 研学相关插件在 `plugins/`：study-material-design（物料）、study-manual（手册 DOCX/PDF）、study-agui-bridge、study-execution-canvas；改完插件要 `npm run build` + 重启 3180
- profile 配置：`dsh-home/profiles/study/cordis.patch.yml`（⚠️ 内含 web 搜索/抓取的 pin 配置注释，不要改错）
- 完整项目状态与待办队列：`../主体/AGENT-V2.md`（战略转向记录在最顶部）

## 待办（按优先级）

-2. **用 obscura 排查图片上传链**（用户需求 2025-12-03）：调查生成的图片是否上传到云服务器（腾讯云 211.159.186.39）、是否进入了模板仓库的「官方模板」。要查清：①生成图的存储路径（本地?云端?对象存储?）；②模板中心的官方模板图片来源和同步机制；③云端 docker 实例里的存储卷映射。工具：obscura（用户指定）

-1. **大图超分能力（条幅/易拉宝场景，用户需求 2025-12-03）**：生成图原生分辨率（gpt-image 约 1024-2048px）不够印刷级大尺寸（易拉宝 80×200cm@150dpi≈4700×11800px，条幅更长）。需要超分管线达到 8K+。⚠️用户明确：在云服务器上跑，不在本地 Mac；用户怀疑云服务器上已下载过开源超分项目（2025-12-03 已核实：ssh config 里 `vps`=67.216.194.47 可连但机器空且无 GPU；107.149.65.89:63352 可连但是代理服务器（wireguard/xui），也没有超分项目和 GPU；known_hosts 其余 IP（211.159/43.139/207.57）root 默认端口均拒。结论：已核实腾讯云 root@211.159.186.39 可连（用户确认的腾讯云服务器，机器上有大量项目：CowAgent/hermes-agent/metabot/dsh-superagent-prototype 等），但 home 顶层无 Real-ESRGAN/超分类项目、无 GPU 痕迹（nvidia-smi 无响应）——项目可能在子目录深处或其他用户目录。下会话深入排查：`ssh root@211.159.186.39` 后 `find / -maxdepth 4 -iname "*esrgan*" -o -iname "*swinir*" 2>/dev/null` 全盘扫一遍，并 `ls /home/` 看其他用户。若无果则走新购 GPU 实例或云 API 路线。开场先与用户确认：是否有其他服务器/或需要新购 GPU 云主机（Real-ESRGAN 必须 GPU 才实用，CPU 单张 8K 要数分钟））。方案调研要点：①Real-ESRGAN 本地开源免费（4x 放大，可多次串联，macOS 可跑，是首选基线）；②商用 API（Magnific/Clarity 类，效果好但按张计费——费用红线需审批）；③可分块放大避免显存/内存爆掉；④印刷场景注意：文字类物料超分会糊，最好矢量重排文字层。参考代码：主体/server/src/upscale/（已废弃但有 engine/resize/png 模块可参考）。落点：做成 harness 插件或接入 study-material-design 流程

0. **侧栏积分余额显示**（用户最新需求 2025-12-03）：在产品侧栏底部「插件（基于Harness）已安装插件」卡片下方显示积分余额。需先调研：①余额数据源——image-gen 走 creative.tokenfree.dev（openai-compat），查该平台有无余额 API，或 harness/dsh 是否有统一积分体系；②侧栏 UI 在哪个插件/客户端渲染（dsh-client-ui-sidebar 或 study 系插件）；③余额不足时的提示态。参考截图：侧栏含 工作台/研学Agent/研学项目/模板中心/素材中心/团队协作/企业空间/设置

1. **知识对齐+手册质量门**——详见 `../主体/AGENT-V2.md` 待办段（五维度质量门 + 12模块vs十章分工 + 排版欠账）
2. 已完成知识迁移。三份规范与注册信息见 study-manual/references/domain。


## 三视图切换器已删除（2026-12-09 用户决策）

- 「对话协同/任务计划/工具与资源」切换器**整体删除**：对话即产品本体，单选项的切换器无意义
- 连带删除：PlanPage/ToolsPage/PageTabs/TABS、工作台「更多工具」快捷入口（art.tsx/QuickActions.tsx 的 'more'）
- 定价卡 CreditsPricingCard **没有删**，挪到设置页「积分与费用」区——它是平台真实定价的诚实展示，符合铁律
- 改动在 plugins/study-material-design（shell.tsx/index.tsx/workspace/），测试 42/42、typecheck+build 过——**仅本地，未部署云端**
- 界面原型在 Magic Patterns 同步改版：https://www.magicpatterns.com/os/sgxZoTMMbvEbjptJ82QukW


## 额度熔断与质量门循环修复（2026-12-09，仅本地未部署）

三个关联问题的修复（起因：用户积分充足却被「今日额度已用完」拦截 + 手册提交五轮循环烧穿日预算）：

1. **双闸门拆分**：网关在积分预检（reserve）失败时原来也报 budget_exhausted，误导用户「等明天」。拆出新错误码 `credits_insufficient`（HTTP 402，与雷达解锁惯例一致），文案「积分余额不足，请充值」+ action=recharge；真·成本帽 budget_exhausted 文案改为明示「与积分余额无关」。改动：`deploy/gateway/hooks/yanxue_guard.py` + `services/gateway-front/src/errors.ts` + `services/spawner/src/gateway/client.ts`（三处文案必须同步，有注释要求）
2. **日预算默认 ¥5→¥50**（`services/spawner/src/gateway/config.ts` YX_DAILY_BUDGET_CNY）：¥5 原是免费额度成本帽（50免费积分≈¥4.2成本），付费时代它变成纯粹失控熔断。密钥在实例重启轮换时自动用新值签发，无需批量更新脚本
3. **质量门收敛**（`plugins/study-trip-workflow/src/trips.js`）：同一文档连续打回≥2次，错误文案强制 Agent 停止重试、逐条转告用户并给出四个选项，等用户定夺。计数存 trip.gateFailures，通过即清除
4. **手册包装认知**（`plugins/study-manual/src/manual-schema.ts`）：ManualValidationError 现在携带结构纠偏警告——Agent 曾误以为存在「参数少剥一层」bug 主动双层包装，实际校验器本就能幂等解包 3 层，它的「 workaround」才是病根

验证：trip-workflow 26/26、guard python 13/13、gateway-client 17/17、gateway-front 38/38、study-manual typecheck+build、spawner tsc 全绿。**部署需要**：实例镜像重建（两个插件）+ spawner 重启（config）+ 网关重启（hook+front）+ 滚动实例（触发密钥轮换）

## 部署实录（2026-12-10）：取消网关日预算+三连修复上云

- 镜像 `yx-harness:nobudget-20261209`；spawner/gateway-front 重建、litellm 重启（钩子是挂载卷，compose up 不触发重建，**必须单独 restart**）。
- ⚠️ **compose 陷阱**：`deploy/cloud/docker-compose.yml` 的 spawner environment 硬编码 `YX_DAILY_BUDGET_CNY`，会盖掉代码默认值——已改 "0"（0=不封顶，client.ts 不下发 max_budget）。
- study-trip-workflow **不在镜像里**：走 `platform_plugins` tgz 分发（`/etc/yx/agent-config/plugins/pp_*.tgz`），macOS 打包必须用 python3 tarfile（防 xattr）。本次已重打替换。
- 滚动：stop→ensure（wuliang）+ admin `POST /admin/instances/<id>/reclaim`（prewarm 池）。验证：新密钥 max_budget=NULL ✅，旧密钥 0.695 作废。
- 残留：git 未提交（本地改动含 tab 删除+三修复+compose）；http8899.log 1.9G+构建缓存 7.1G 清理提议用户未回复。

## 部署实录（2026-12-13）：框架工作区选择器隐藏上云

- 镜像 `yx-harness:hideenv-20261213`；仅含一个改动：FRAMEWORK_LEAK_CSS 用 `aria-label="选择工作区"` 语义钩子 CSS 隐藏框架工作区/环境选择器（运营黑话），uiWorkspace 服务保留（外壳会话依赖）。
- 手术方式：云端树该两文件与 cloud-wave2 基线逐字节一致，直接 scp 覆盖；commit `16cc5a4`（task/cloud-wave2 已推送）。
- 滚动：stop→ensure（wuliang 实例 inst_0cee9339）+ admin reclaim 预热池；新预热实例 inst_37d5e784 已用新镜像。QA 测试实例（qa_dual 等）未动。
- ⚠️ 教训：云端镜像血统已被多会话推进（canvas-stage/a5-spawner-prod），部署前必须 `docker ps`+查 spawner-pg 核对现状，不能按记忆假设基线。

## 铁律

- 诚实优先：失败如实报告，不伪造状态
- 用户是研学机构运营人员：最终交付物面向学校/家长，排版和内容标准按中文印刷惯例
- 费用红线：image-gen 连真实付费 provider，测试不生图

## 商机雷达（Study Radar，2026-12-07 上线）

- 设计包：`~/Downloads/Study-Radar-完整设计包/Study-Radar.md`（含 UI 图）。名称定为「商机雷达」。
- 后台在 Spawner：`services/spawner/src/radar/`（spec 匹配 / engine 调度+版本+Outbox / service / bridge），迁移 `008_radar.sql`，管理台 `/admin/radar`。浏览器经实例子域同源桥 `/__yx/radar/*` 访问（同积分桥，身份只认平台会话）。
- 插件：`plugins/study-radar`（只有 Client；Host 为空），已烘进实例镜像 `yx-harness:radar-20261207`；左侧导航入口在 study-material-design 的 `NAV`（`requires: 'dsh-study-radar'`，未安装时不显示）。
- 数据源：`YX_RADAR_PROVIDER=none`（生产默认，执行会以「数据源未配置」跳过，不产生费用、不造数据）；`fixture` 只允许非生产。真实聚合 API 接入时在 `radar/provider.ts` 加 Adapter。额度变量 `YX_RADAR_*` 见 `config.ts`。
- 测试：`YX_TEST_DATABASE_URL=... node --test test/radar-*.test.mjs`（本机 PG：`COMPOSE_PROJECT_NAME=yx-radar-test YX_SPAWNER_PG_PORT=55433 docker compose up -d`）。spawner 全量测试有 9 个与本功能无关的既有失败（管理页文案断言过期，HEAD 上同样失败）。

## 云端滚动实例的正确姿势（2026-12-07 实证）

- **禁止直接 `docker stop` 实例容器**——管理器在 DB 里追踪状态，绕过它会让行卡在 ready 导致 ensure 短路。正确流程：重建镜像 → 改 .env 的 YX_INSTANCE_IMAGE → `docker compose up -d spawner` → 用用户会话调 `POST /api/instances/stop` 再 `POST /api/instances/ensure`（bootRow 会用当前镜像重建容器，数据卷保留）
- 会话铸造（调试用）：sessions 表存 `token_hash`=sha256hex(token)，users 表按 username 查 id

## rsync 部署的生死线（2026-12-07 事故实证）

- **禁止裸 `rsync --delete` 同步仓库根到云端**——云端树里有仓库外数据：
  `data/inspiration-mirror/`（908 张灵感案例图+两个 git 克隆）。本次事故中
  --delete 删光镜像文件，靠 `.git` 被 exclude 保护才捡回来。
- 正确姿势：`rsync -az --delete --exclude data/ --exclude .env --exclude .git ...`，
  或不用 --delete。
- 灵感镜像重建：`scripts/sync-inspiration-mirror.sh`（已入库，幂等）。
  关键事实：awesome/handraw 目录是公开仓库的 git 克隆，工作树可删、
  `.git` 在就能 `git checkout -- .` 全量恢复。

## 研学策划工作台（Study Planning Studio，2026-12-08）

- 设计包：`~/Downloads/Study-Planning-Studio/`（产品与技术设计、研发任务书、UI 参考图）。
- 位置：研学 Agent **右侧栏**的独立标签页「策划工作台」（`sidebarRightTabs.register` + `sidebar.right.pane.tab` 槽，和灵感库同一套扩展点）；不是一级导航。
- 数据在研学数据后端：`study-mock/server/src/planning/`（model 契约与校验 / budget 整数分预算 / dependency 变更传播 / quality 确定性质量门 / service 写入规则 / store 双驱动 / routes），路由 `/api/projects/:id/planning/*`，JSONL 文件 `planning.jsonl`，PG 迁移 `014_project_planning.sql`。浏览器经 study-material-design 已有的 `/study/api/projects/*` 代理访问，没有新通道。
- 插件：`plugins/study-planning`（Client 六阶段界面；Host 四个工具 `study_planning_get` / `study_planning_update` / `study_planning_record_review` / `study_planning_record_artifact` + 技能 `yanxue-planning-studio`）。依赖 study-material-design（外壳、代理、当前项目）。
- 规则都在后端强制：写入必须带 `expectedRevision`（对不上 409）；金额用整数分 + BigInt；没有单价是「未核算」不是 0；Agent（`x-yx-actor: agent`，只是标记不是凭据）不能确认阶段、不能改已确认的值、不能把档期/价格标成已核实。
- 第二批（参考同事的 YanxueAgent，已获授权）：方案正文按现行 12 模块存在策划数据里（`proposal`，模块 m01–m12，各有依赖键，精准过期；用户改过的模块 Agent 覆盖要审批）；G2 审查由 Agent 做、用 `study_planning_record_review` 记录，只是建议，不参与硬门槛；导出 `export.ts`：方案 Word/Markdown、预算 Excel（JSZip 手写 SpreadsheetML，不用 xlsx 库）、ZIP。后端新增依赖 `docx@8.5.0`、`jszip@3.10.1`；插件新增 `marked`（预览时丢弃原始 HTML 和图片）。
- 没有照搬的：他的浮点金额、质检打分与保底分、模型不可用时的套话回退、11 章结构。
- 回写项目资料（单向）：策划里**已确认**的学校、年级、学生人数、日期、目的地、主题在保存后同步到项目记录（`projectWriteBack`）；待确认和清空的值不回写；项目资料那边之后的修改不会反向进策划，且下次策划保存会按已确认值再写回。
- 还没做的：PPT 导出、富文本编辑（现在是 Markdown + 预览）、手册正文入库（仍是对话里生成后登记）、供应商名录（他的名单是本公司合作单位，平台是多租户，不能做成全平台共享，需要先定归属）。
- 测试：`cd study-mock/server && node --test --test-concurrency=1 test/planning.test.mjs test/planning-proposal.test.mjs`（32 个，不连库）；`cd plugins/study-planning && npm test && npm run typecheck && npm run build`。
- 部署要点：研学后端要重建重启（`yx-study-backend`），实例镜像要重建（Dockerfile 的插件循环和 `deploy/profiles/study-lite` 已加入 study-planning）。

## 图像工作台里的研学物料库（2026-12-08，第一批）

- 需求文档：`~/Desktop/未命名文件夹/研学实践宝-研学物料设计与印刷交付规范.md`（第 6 节界面；第 2–4 节规格与提示词）。
- 生图插件 `dsh-image-gen` 是第三方包，不 fork。`deploy/images/harness/patch-image-gen.mjs` 第 5 段只开三个口子（左侧位置、生成面板顶部位置、`generate(prompt, ratio)`），组件通过 `window.__yxStudioSlots = { Left, Right }` 注册；没注册时工作台和原来一样。
- 物料库和表单是正常源码：`plugins/study-material-design/src/client/studio/`（`materials.ts` 15 种规格、`prompts.ts` 字段与提示词、`StudioSlots.tsx` 两个组件）。测试 `npm test`（`tests/studio-materials.test.ts`）。
- 生成走插件自己的 `submit()`，模型 / 积分 / 画布落图都是原路径。提示词由程序确定性拼装，不调用模型改写；精确信息（二维码、印章、姓名、联系方式）只让模型留位置。
- 本地改完补丁要对 `dsh-home/profiles/study/node_modules/dsh-image-gen/lib/client.js` 重新跑一次补丁脚本（幂等）。
- 已知限制：当前生图模型只有 1:1 / 3:2 / 2:3 这类比例，条幅、易拉宝等会按最接近的比例生成，提示词要求把成品画面居中留白（界面有说明）。
- 还没做：画布上的成品比例边界和出血/安全线、底部「同类模板推荐」、统一的 3D 物料图标（现在用 emoji 占位）、名单导入与批量套版、高清输出与印前检查（第 5 节，第二批）。未部署云端。

## 图像工作台交互重构（2026-12-09，本地完成，未部署）

- 主线：选物料 → 填内容 → 生成 → 挑一张 → 导出。物料模式用的是 dsh-image-gen 自带的「预览」画布（有生成中状态、结果操作条、缩放），不是无限画布；无限画布仍可从工具栏切过去，用户切过去后下次打开会记住。
- 补丁升到 `yx-material-studio-v2`：多一个画布空状态的挂载点（`Canvas`），接口增加 `showPreview / openPanel / expandRecent / cancel / model(s) / quality(ies) / selected / startNew`。
- 宽度 < 900px（右侧栏默认宽度）不摆三栏：物料库变成顶部选择框 + 「设置 / 画布 / 历史」页签。布局状态写在工作台网格的 `data-yx-narrow / data-yx-view / data-yx-mode` 上，样式据此显示对应的一块。
- 状态在 `studio/store.ts`，存浏览器本地（`yx-ms:state:v1`、`yx-ms:history:v1`）：各物料各自记住内容；每次生成记下「提示词 → 填写内容」，历史里点开那张图可以载回。
- 本地要重打补丁时，先取一份未打补丁的 `client.js`（`npm pack dsh-image-gen@0.12.5`，解包后的 `package/lib/client.js`）覆盖回去，再跑补丁脚本；补丁脚本按标记判断幂等，旧版标记不会自动升级。
- 极简化（同日第二轮，用户要求「只留功能标签和输入框」）：设置面板只有 尺寸下拉 / 该物料的输入框 / 风格选项（一个词，背后是调好的描述，见 `STYLE_CHOICES`）/ 更多设置（模型、画质、补充要求、查看提示词）/ 底部「改一下」输入框和「生成 / 换一版」按钮。说明文字、字数统计、活动类型、PPI 等都去掉了；必填没填时点生成只把输入框标红并聚焦。项目资料在第一次进入某种物料时自动带入。物料模式默认画质 high。
- 布局三档：≥900 三栏；560–900（右侧栏默认宽度）上面选择框、下面「设置 | 画布」两栏；<560 才用页签。
- 补丁 `yx-material-studio-v3`：`refine(说明)` 以当前图为底图按一句话修改（走插件自己的垫图 + 图生图）。只验证了发出的请求（mode=edit、带 1 张参考图），**真实改图效果没有验证**。
- 没做 / 只做了一部分：工具栏的「清空画布」没有移进「更多」（原插件已有带说明的二次确认）；图片上的悬停操作条没做（用的是原插件图片下方的操作条）；今日剩余张数拿不到（浏览器侧没有这个接口），只显示每张消耗和积分余额；统一的物料图标仍是 emoji。

## 云端部署的教训（2026-12-08 事故）

- **磁盘**：服务器根分区 178G，当天攒了 30 多个 1.9GB 的工作台镜像加 26GB 构建缓存，磁盘写满，Spawner 的 PostgreSQL 无法完成检查点而起不来，平台中断约 2 分钟。部署前先 `df -h /`；可用空间低于 15GB 先 `docker builder prune -a -f`，并删掉自己构建的、已被取代的镜像。
- **只替换部分文件的镜像**：`entrypoint.mjs` 会 import 同目录的其他脚本。另一个会话给它加了新依赖（`plugin-controls.mjs`）但还没上线时，把服务器源码里的 `entrypoint.mjs` 拷进线上镜像会让实例启动即崩。要改启动脚本，从**线上镜像里**取出它自己的那份再改；替换后用 `node` 实际检查它的本地 import 都存在，`node --check` 只查语法不够。
- **卡在 booting 的实例**：容器退出、Spawner 又在启动过程中被重启时，实例行会永远停在 `booting`，回收和进入工作台都返回「仍在准备中」。平台没有自动恢复。处理办法是把该行从 `booting` 改成 `failed`（合法迁移），再请求一次 `/api/instances/ensure`；数据卷不受影响。手工操作记在服务器 `/root/yx-backups/manual-ops.log`。
- **生图每日张数**：每个用户每天 10 张（`YX_IMAGE_DAILY_LIMIT`），计数在 Redis `yx:imgq:<日期>:<用户密钥哈希>:count`。做真实生图测试前先算好张数。
- 生图比例配置实际生效的位置是实例里的 `/data/dsh-home/platform/bundle/cordis.patch.yml`（每次启动由 `entrypoint.mjs` 重写）；同目录的 `models.patch.yml` 是旧机制的残留文件，不生效。

## 企业业务上下文中心（Study Context Hub，2026-12-08，V1.0 P0，已部署云端）

- 需求文档：`~/Downloads/Study-Context-Hub.md`；前后端契约：`docs/context-hub/CONTRACT.md`（改接口先改它）。
- 范围：供应商资源库（供应商 / 服务商品 / 报价版本分离）、Excel·CSV 导入（模板 → 映射 → 预览校验 → 确认 → 失败行 CSV）、研学方案参考库（上传 + 全文检索带出处）、企业经营档案；策划工作台资源计调可从企业库选服务并保存报价快照。
- 后端：`study-mock/server/src/context/`（model / store 双驱动 / import / xlsx / references / planning-link / routes），迁移 `015_context_hub.sql`，路由 `/api/context/*`；planning 侧 `src/planning/hub.ts` + `hub-select` / `hub-status` / `hub-refresh`。
- 插件：`plugins/study-context-hub`（Client 企业空间页面 `study-context`；Host 12 个工具 + 技能 `yanxue-context-hub`）。`study-material-design` 代理前缀加了 `context`，项目空间有三张入口卡片（`ContextHubCards.tsx`），「企业空间」导航在本插件已安装时打开 `study-context`。
- 规则在后端强制：作用域只由服务端定（租户凭据 → `user:<id>` → `local`），跨作用域一律 404；`x-yx-actor: agent` 写企业库一律 403，Agent 读到的供应商没有电话和地址；报价追加新版本不改旧版本；项目里的快照不会被企业库更新覆盖，只有用户点「采用新报价」才更新，已确认的项锁定。
- 已知坑：multipart 字段值在 `src/multipart.ts` 里已按 UTF-8 解码，**不要再做一次 latin1→utf8**（只有文件名是 latin1）；参考库出处可能是「第 1–3 段」这种区间；导入预览里有错误的行，后端默认 decision 仍是 `create`，界面用 `effectiveDecision` 统一成「跳过」。
- 测试：`cd study-mock/server && node --test --test-concurrency=1 test/planning.test.mjs test/planning-proposal.test.mjs test/context-*.test.mjs`（59 个）；全量 `test/*.test.mjs` 174 个（165 通过、9 跳过）。插件：`plugins/study-context-hub` `npm test && npm run typecheck && npm run build`（26 个）；`study-planning`（14 个）、`study-material-design`（20 个）同样三条命令。
- 部署（2026-12-08 23:48 上云）：实例镜像 `yx-harness:contexthub-20261208`（在云端仓库根目录 `docker build -f deploy/images/harness/Dockerfile -t … .`）；数据后端重建为 `yx-study-backend:wave2`。云端没有 `DATABASE_URL`，上下文数据落 JSONL（`/data/context.jsonl`），迁移 015 不执行。切换：`cp -p .env .env.bak-<名字>` → 改 `YX_INSTANCE_IMAGE` → `docker compose up -d spawner` → 用用户会话调 `POST /api/instances/stop` 再调 `/api/instances/ensure`。只同步了上下文中心相关路径（`plugins/study-context-hub`、`plugins/study-material-design`、`plugins/study-planning`、`study-mock/server`、`docs/context-hub`、`deploy/images/harness/Dockerfile`、`deploy/profiles/study-lite/package.json`），`services/` 没动（别的会话提交的 spawner 代理修复 b144a65 仍未上云）。
- 部署时踩到的坑：rsync 传多个源路径必须加 `-R`，否则只取基本名直接落到云端仓库根目录；`.tools/` 是本机符号链接，必须排除；`plugins/*/.workspace-state.json` 是本机状态，也要排除。云端验证：实例里用 `node:http` 带 `Host: <实例域名>:9500` 请求 `/?token=<launch-token>`（`/data/dsh-home/run/launch-token`）换页面 Cookie，再访问 `/study/api/context/*`。页面实测需要浏览器登录用户账号（ego 浏览器禁止读写 Cookie）。
- 导入（2026-12-08 改）：第一行认不出「供应商名称」时不再 400，保留原表（`batch.sheet`）；导入窗口给「让 Agent 分析这份表格」（只把请求填进新对话的输入框，用户发送）和「自己指定表头行」两个出口。Agent 用 `study_import_sheet` 看脱敏预览（数字/编号/长文本隐去；Agent 读批次拿不到原表和原始单元格），用 `study_import_propose_mapping` 提交「表头行 + 列字母→字段」建议，后端校验后重算整批预览；Agent 仍不能提交导入（403）。`POST /api/context/imports/:batchId/proposal` 是 Agent 唯一能写的 `/api/context/*` 接口。
- 还没做：语义检索、报价变更的影响报告页（只有 `quotes/:id/impact` 接口和界面里的单条提示）、供应商评价与比价、历史方案回写企业库、Agent 实际对话调工具的联调（会调用模型，导入分析这条链路也还没用真实模型跑过；后端和工具已用真实表格文件走通到「建议填回」这一步）；`deploy/*/README.md` 里「4 个插件」的说法已过时。

## 图像工作台物料层后端化（2026-12-14，分支 task/studio-1-material-core，仅本地未部署）

- 物料规格和提示词拼装的权威版本在 `study-mock/server/src/studio/`（`materials.ts`、`prompts.ts`、`service.ts`、`routes.ts`）。接口：`GET /api/studio/materials`、`POST /api/studio/prompt`（带 `projectId` 时带入项目资料和项目视觉规范）。
- 浏览器里 `plugins/study-material-design/src/client/studio/{materials,prompts}.ts` 是镜像，必须和权威版本逐字相同。只改权威那份，然后 `node scripts/sync-studio-core.mjs`；不一致时两边测试都失败。后端镜像的构建上下文只有 `study-mock/`，所以不能改成跨目录 import。
- Agent 工具 `study_studio_materials` / `study_studio_prompt`（`plugins/study-material-design/src/studio-tools.ts`）走同一个接口。物料只有一套编号（2026-12-14 统一）：图像工作台的物料用的就是项目物料清单那张表（`study-mock/server/src/materials.ts`）的 id，`GET /api/materials` 的每一项带 `workbench` 标明工作台做不做得了；Agent 只有一个查物料的工具 `study_list_materials`。浏览器里按旧编号（handheld / tentcard / taskcard / socialposter）存的草稿由 `store.ts` 的 `RENAMED` 兼容。
- 界面点「生成」时向后端要最终提示词（`client/studio/core-api.ts` → `POST /study/api/studio/prompt`，同源代理前缀加了 `studio`）；拿不到就不生成。表单和「查看提示词」仍用镜像即时渲染，后端测试保证两者逐字一致。界面请求带 `fillFromProject: false`，用户清空的字段不会被后端重新带入。
- 默认尺寸用 `defaultSize`（序号），`sizes` 顺序只增不改，因为浏览器里保存的选择按序号记。2026-12-14 校准：条幅默认 800 × 70 cm、易拉宝默认 80 × 200 cm、队旗标号数、海报加四开对开、朋友圈海报加公众号头图、胸牌预留带队老师电话、风格加「红底正式」。
- 物料任务单（分支 `task/studio-3-material-sheet`）：就是项目物料清单的那批行，工作台内容放在行的 `specs.studio`，规则在 `study-mock/server/src/studio/sheet.ts`。接口 `/api/projects/:id/studio/sheet*`；归档仍走 `/materials/:rowId/complete`。Agent 加的行待确认、只有用户能确认；用户亲手填的字段 Agent 改不了；每行有版本号（`specs.studio.rev`，JSONL 存储的 `updatedAt` 不会随修改变化，不能用它）；状态是算出来的。项目页整份替换 `specs` 时后端会保留 `specs.studio`。
- 界面：`client/studio/SheetBlock.tsx`（左栏清单）、`sheet-store.ts`、`sheet-api.ts`；表单对应清单上的一行时，生成前先把表单写回这一行再按这一行拼提示词。Agent 工具 `study_sheet_get / add / update / prompt`，请求带 `x-yx-actor: agent`。
- 本地试验台：`plugins/study-material-design/dev/studio-bench/`（真实组件 + 真实后端 + 假生图），用法见其 README；`agent-check.ts` 用 Agent 的真实工具代码走清单，不经过模型。别占用 8896，那是本机日常开发用的后端。
- 还没做：自动检查。已知缺口：版本检查在 PostgreSQL 上不是原子的；Agent 仍可以通过 `study_register_asset` 把一行归档；Agent 改了清单后界面要等窗口重新获得焦点或收到 `study:sheet-changed` 事件才重读（宿主还没派发这个事件）。Agent 这条路没有用真实模型验证过，真实 Harness 里也没点过。
- 测试：`cd study-mock/server && node --test --test-concurrency=1 test/studio.test.mjs`；`cd plugins/study-material-design && npm test && npm run typecheck && npm run build`。

## 质量机制（2026-12-14）

- 全仓库检查：`node scripts/check.mjs --install`（每个包的 test / typecheck / build + 跨包检查）；CI 是 `.github/workflows/check.yml`，跑同一个脚本。暂时修不了的失败记进 `scripts/check-baseline.json`，不要删测试。
- Agent 评测：`evals/`。`node evals/run.mjs --self-test` 不调模型，已进全仓库检查；`node evals/run.mjs --live --runs 3` 用无界面 Harness + 真实模型跑，密钥只从环境变量读（默认 `MINIMAX_CN_API_KEY`），会产生文字模型费用，不生图。改工具描述、技能文档、后端规则后都应该跑一遍 `--live` 对比。
- 使用埋点：`study-mock/server/src/telemetry/`。统一钩子按路由表记录策划和物料清单的操作（谁、什么操作、成了还是被哪条规则拦了），只记元数据不记内容；落在数据目录的 `telemetry.jsonl`，`YX_TELEMETRY=off` 关闭。界面事件经 `POST /api/telemetry/ui`（事件名和字段都是白名单）。汇总：`GET /api/telemetry/summary?days=7`（按租户）或 `node scripts/telemetry-report.mjs <telemetry.jsonl>`。新增要记的操作时改 `ROUTES` 表；新增界面事件时改 `UI_EVENTS` 白名单和两个插件里的 `UiEvent` 类型。

## 策划工作台的阶段闸门（2026-12-14）

- 规则在后端（`study-mock/server/src/planning/service.ts` 的 `stageGate`）：前一个阶段（需求采集→课程规划→资源计调→研学方案→研学手册）没有经用户确认或确认已过期时，Agent 写后一个阶段的内容会被拒绝（409 `stage_not_confirmed`）。登记成果按成果所属阶段过同一道闸门。用户自己在界面上改不受限制。
- 例外：用户在策划工作台顶部把「助手的节奏」改成「连续做到某个阶段」（`POST /planning/ahead`，只有用户能调）。Agent 没有任何参数能打开它；超出用户选的阶段照样拒绝。这份允许到用户下一次确认、撤回或恢复历史版本为止。
- 内容校验（400）和越权（403）先于闸门报错。
- A5 学生手册和 PPT 的写入本来就只认用户（浏览器操作证明），不经过闸门。

## 谁是用户：浏览器操作证明（2026-12-14）

- 后端不再靠 `x-yx-actor` 判断用户。`study-mock/server/src/browser-proof.ts` 的 `actorOf`：带了实例代理（Spawner）签名的请求才是用户，其余一律按 Agent 处理。签名绑定租户、实例、方法、路径、正文，75 秒有效，用一次作废。
- 代理签名的路径：`/study/api/context/*`、`/study/api/projects/:id/(planning|studio|materials)/*`（`services/spawner/src/proxy/browser-proof.ts` 的 `proofPath`）。新增「只有用户能做」的接口时要确认路径在这里面。
- **部署必须**给 Spawner 和研学后端配同一个 `YX_BROWSER_PROOF_KEY`（64–128 位小写十六进制，不传进实例）。没配时用户在工作台里的写入会被拒绝。实例插件要同步升级。
- 本机和测试没有代理：`NODE_ENV=development TENANT_AUTH_MODE=off YX_LOCAL_TRUST_BROWSER=1`（`start-mock.sh` 已带），测试文件里设 `NODE_ENV=test` 和 `YX_LOCAL_TRUST_BROWSER=1`。线上不能设。
- Agent 没有「用户同意」类的参数了：改已确认的需求、覆盖用户改过的方案模块、越过未确认的阶段，都只能由用户在工作台里做。用户要改已确认的值时，Agent 用 `study_planning_suggest` 提建议，用户采纳。

## 物料清单上的两条内容规则（2026-12-14）

- Agent 填的文字要有出处（`studio/sheet.ts` 的 `requireEvidence`）：要么是项目资料，要么逐字出现在 `evidence` 给出的用户原话里；有固定选项的字段除外。没有出处整次拒绝（`value_without_evidence`）。
- Agent 不能拿一种物料顶替用户点名要的另一种（`requestedAsOf`）：`requestedAs` 是用户原话里的叫法，和物料对不上就拒绝（`material_mismatch`）。叫法表是 `ALIASES`，加新物料时要补。
- 批量出稿后由用户点「归档到清单」，不自动归档。

## 本地起一个真实 Harness 点界面

- 不要动 3180 / 8896。另起一套：`DSH_HOME` 指向临时目录，`profiles/study/package.json` 里的插件 `link:` 到本仓库的 `plugins/*`；`dsh-image-gen` 用未打补丁的 0.12.5 的 `lib/client.js` 跑一遍 `deploy/images/harness/patch-image-gen.mjs`，并在它的 `node_modules` 里放 `undici`。
- 后端用上面三个本机变量起在别的端口，`cordis.patch.yml` 末尾加 `dsh-study-material-design` 的 `studyApiBase`，策划插件读环境变量 `YX_STUDY_API_BASE`。模型密钥用环境变量 `MINIMAX_CN_API_KEY`。
- 本机没有网关和积分桥：批量窗口会显示「积分服务暂时不可用」并禁用提交，出不了图也扣不了费。
- 浏览器回归：`cd plugins/study-planning && npm run test:e2e`（真实 Chromium 经 Spawner 代理和插件代理到后端）。


## Agentic 升级（2026-12-14，方案见 docs/plans/2026-12-14-agentic-upgrade.md）

每条业务线按五个部件对齐：计划、授权范围、执行记录、自检、人工关口。

- **生成批次（图像工作台的授权范围 + 执行记录）**：用户在物料清单里勾选行、点「交给助手生成」（`POST /studio/sheet/runs`，只有用户能调）。批准记在行上（`specs.studio.run`）。助手调 `study_sheet_prompt` 时后端检查：不在批次里 409 `not_approved`；批准后内容改过 409 `approval_outdated`；同一行再来只返回提示词并带 `alreadyRequested: true`，不再记一次。用户自己在界面点生成不受这个限制。
- **出稿自检**（`study-mock/server/src/studio/check.ts`）：归档时核对像素、和请求比例是否一致、和成品比例的差、按成品尺寸折算的 dpi（长边 1 米以上 50 起，其余 150 起）。**图上的文字没有自动核对**，结果里如实标 unknown 并列出要核对的文字。要接文字识别时在这里加。
- **清单同步**：界面每 5 秒静默重读（`sheet-store.ts` 的 `refresh`），内容没变不重绘。
- **真实模型评测进 CI**：`.github/workflows/evals.yml`（每晚、手动、PR 改到提示词相关路径）。判定在 `evals/gate.mjs`：任务里标 `'must'` 的检查每次都要过，其余不低于 `evals/baseline.json`。需要仓库 secret `MINIMAX_CN_API_KEY`，没配时作业跳过。改提示词后要更新基线见 `evals/README.md`。
- 还没做：助手自检不过自动重做（要先在真实出图上确认自检可靠）；图上文字的自动核对；替换生图插件的补丁依赖。

## 方案和手册：事实由程序生成，叙述由模型写（2026-12-15）

- `study-mock/server/src/planning/facts.ts`：方案模块和手册章节里查得到、算得出的内容由程序从策划数据现算，读取和导出时排在正文前面。
  - 方案有事实块的模块：m02 实施对象、m03 课程主题、m04 课程地点、m06 课程安排（含行程表）、m09 活动准备（资源、分类费用）、m10 安全。其余模块只有叙述。
  - 手册：学生版 intro、schedule；教师版 staffing、schedule、emergency。手册排版按行分段、不认表格，所以事实是一行一条；学生版逐行过隐私检查。
  - 只对带 `programFacts` 标记的模块 / 章节生效：助手写的、从头写的都带；改造前写的正文自带表格，不叠加。
  - Word / Markdown 导出和手册的 `/render` 视图会拼上事实块。方案 PPT（deck-studio）自己有数据页，不拼。
- 过期规则（`dependency.ts`）：带标记的模块，改的只是校名和联系人、人数、日期，而且旧值没出现在叙述里时，不标过期（`impact.refreshedSections`）。主题、学段、目的地、行程、资源、费用的改动照旧过期。阶段确认和已出的文件照旧失效。
- 助手在 m06 正文里再抄一张行程表会被拒绝（400 `duplicate_facts`）。
- 质量门新增（`quality.ts`）：师生比（`standards.ts`，小学 1:15、其余 1:20，环境变量 `YX_RATIO_PRIMARY` / `YX_RATIO_SECONDARY` 可改，沿用同事 YanxueAgent 的取值）；周一去博物馆类场馆；天数和住宿对不上；换地点却首尾相接没留路上的时间；正文里的学生人数、带队教师人数、天数和数据对不上（`factMismatches`，只报有把握的）。
- 没做：地图实测车程（要高德 Web 服务密钥）；人员调度（分组、分车、每个时段谁负责）的数据结构。

## 批次批准是唯一硬成本闸（2026-12-15 审查修复轮，未提交未部署）

- **派单语义**（`POST /studio/sheet/items/:rowId/dispatch`）：服务端按当前事实重算最终提示词和 `generationKey`，与批准时原子写入的指纹比对，一致才消费批准（`claimedAt` 写入即作废）。同一行只能派发一次；内容、视觉规范、主视觉在批准后变化都使批准作废（409 `approval_outdated`）。助手预览 `POST .../prompt` 是只读的，不派发不扣费。UI 批准窗口（`HandoverDialog.tsx`）必须带 `model`/`ratios`/`useHero`/`heroAssetId`/`visualSpecRevision`，缺了后端 `invalid_sheet` 拒绝。
- **比例收窄**：批准的比例集合先按后端能力表过滤，再收窄到宿主生图工具 schema 枚举（`capabilities.ts` 的 `ratiosForApproval`）——枚举里没有的比例（7:1、2:1 等）若进入批准，生图工具 schema 拒绝会白烧这份批准。
- **2026-12-15 用户决策：解除创意生图限制**。宿主层许可拦截（`image-paid-guard.mjs`、image-broker 许可机制、插件 tools.guard）已整体移除；与项目无关的创意生图直接可用，成本由网关积分/配额体系承担。项目物料仍走批次派单：服务端 dispatch 的原子消费（claimedAt 条件写入）与 generationKey 比对是防重复扣费的真实保证，这些不依赖宿主拦截。`patch-image-host.mjs` 现在只保留实测尺寸回执补丁。
- **生图失败不自动重试**：宿主 schema 拒绝、上游失败都不重试；要重做必须请用户重新批准。

## 租户凭据契约与续期硬化（2026-12-15 审查修复轮）

- **凭据路径是固定契约**：`/data/tenant/token`，不可配置。实例环境变量 `YX_TENANT_TOKEN_FILE` 收到任何其他路径时 entrypoint 拒绝启动（容器内续签脚本固定替换这个路径）。
- **原地 restart/start 不是受支持的运维路径**，但排障时最容易被用到：entrypoint 现在比较卷内凭据和容器首签的 JWT `exp`，卷内更新鲜（在线续签的结果）就保留、不回滚。滚动实例仍必须走 stop→ensure 流程。
- **续期**（`services/spawner/src/instances/manager.ts`）：首轮续期后台化（不阻塞 start）；失败按实例指数退避 1/2/4/8/16/32 轮（30 秒一轮，最多约 16 分钟），成功清零；扫描上限对齐 `max(1000, maxInstances + prewarmSize + 100)`。`docker stats` 探测日志已确认：凭据内容不进日志。
- **预热实例不分配凭据**：`__prewarm__` 不是租户，三个插件（study-material-design 的 tenant-headers、study-planning 的 host、study-deck-studio 的 planning-client）对预热实例跳过凭据要求。注意：当前 prewarm 实例没有被认领导出给用户的路径（ensure/insertRequested 不消费 prewarmed 行），预热池只起容量占位作用——这是已知的未决项，不属于本轮修复范围。
- **禁传实例的密钥**（entrypoint FORBIDDEN 黑名单）新增 `YX_TENANT_TOKEN_SECRET`、`YX_A5_BROWSER_PROOF_KEY`、`YX_A5_DISPATCH_SECRET`、`YX_STUDENT_A5_DISPATCH_SECRET`。这些键即使出现在实例环境变量里也会在启动时被剥离。

## 预热池原地认领与实例作用域密钥（2026-12-15 第二轮，用户要求修复）

- **调查结论**：原设计（prewarmed 行分配给租户时「挂载租户卷、重新注入凭据并重启/重配」）在 Docker 上不可能——容器创建后 env、label、挂载全部不可变。预热池此前只起容量占位作用，是纯成本。
- **实现**：虚拟密钥改为**实例作用域**（签发主体 `inst-<instanceId>`，别名 `yx-user-inst-<id>`）。预热实例创建时就是真实密钥，首次使用的用户（没有任何实例行）**原地认领**预热实例：容器、卷、密钥原样继承，docker exec 注入租户凭据，用量归属按密钥指纹登记到真实用户。回访用户重启自己的行，不消耗预热池。认领失败整体销毁预热实例并回落冷启动。实例重建/销毁时同时吊销实例别名和 2026-12-15 之前的用户别名，防旧钥残留。
- **妥协（已写进契约文档）**：被认领实例 env 的 `YX_TENANT_ID` 恒为 `__prewarm__`（仅展示用途）；卷名保留 `yx-prewarm-<id>-data`；跨 Spawner 重启认领时密钥明文不在内存，归属面板显示未映射；预热命中只加速首次使用（回访用户的热启动本来就不慢）。
- 预热实例被回收（驱逐/销毁）时吊销其实例密钥；测试 `instances-manager.test.mjs` 的认领/回访/失败回落/驱逐/续期五组用例覆盖。

## 其他审查修复要点（2026-12-15，细节见 API.md 与各测试）

- **A5 浏览器证明按原始字节**：digest 在 raw-body 层计算（`rawBodyDigest`），紧凑与 pretty JSON 语义相同但字节不同，各自需要自己的证明——不再有重序列化导致的证明失效。
- **pptMeterOnly**：图像模型请求（非 PPT 标记、非 A5）在该模式下 403 `pilot_image_meter_only`，master key 也不豁免（模式限制）；文本模型不受影响。拒绝发生在任何上游调用前。
- **CI live eval**：缺 `MINIMAX_CN_API_KEY` 时作业失败（exit 1）并在 summary 写明「配置缺失≠评测退步」——GitHub Actions 无法实现 neutral 结论（exit 78 失效、运行中不能 PATCH 结论、job if 跳过显示 Success），workflow 注释里有说明；防回归静态约束在 `evals/workflow.test.mjs`。
- **统一计量（2026-12-15 用户决策，第二轮修订）**：pptMeterOnly 试点模式下普通生图曾整体绕过配额与积分（生产上等于免费出图）。修复方向从「拒绝」改为「统一计量」：所有非 master key 的生图走同一条预订-结算-记账管线，PPT/A5 试点的回执恢复通道（pptMarker/isA5 各自独立）不受影响。master key 不计量。生产热修 5999800（PPT 磁盘守卫开关）已合并进本分支——该提交此前只存在于本机 hotfix 分支和生产镜像里，本次从镜像提取源比对合并，gateway-front 不再是冻结区。
- **evals 适配派单语义**：`harness.mjs` 的 `approveRun` 带完整批准上下文；合成 `study_generate_approved_image` 镜像真实工具流程（预检→dispatch，预检失败按语义错误码记录）。「同一行不发起第二次」的判定是 `already_dispatched` 拒绝计数 + 成功数 ≤1。

## 部署实录（2026-12-13 第二轮）：隐藏宿主会话面板

- 起因：第一轮隐藏工作区选择器后，用户发现还有一张「环境 / 工作目录」卡片。根因不是工作区选择器，而是宿主 Session Panel 的环境区段（`dsh-client-ui-session-panel` 注册，受 localStorage `dsh.sessionPanel.pinned` 控制，true=docked 常驻）。
- 修复：生产线（cloud-wave2，`198b799`）在 shell.tsx 启动时强制 `pinned=false`；开发线（four-rounds，`f185d4d`）用独立 `session-panel.ts` 模块实现同一语义。**两条线的 shell.tsx 已分叉，cherry-pick 整文件会污染生产线——手工手术，勿整文件覆盖。**
- 镜像 `yx-harness:hideenv2-20261213`；wuliang 实例与预热池均已滚动到该镜像（预热池重建后实例 id 会变，回收脚本里的实例 id 不能硬抄上一轮）。
- 教训：①云端 compose 项目的 `.env` 在 `deploy/cloud/.env`（不在仓库根），且容器 env 只在 recreate 时刷新；②验证编译产物里的字符串要注意压缩/引号间距，用宽松匹配。

## 实景照片 PPT 工作区（photo-deck，2026-12-18 并行会话引入）

- 服务：docker `yx-cloud-photo-deck-1`（image `yx-photo-deck:photodeck-20261218`），compose 链**只有** base `deploy/cloud/docker-compose.yml`；源码在服务器树 `plugins/study-photo-deck/{src,server}`（**不在 git 仓库**，服务器树是唯一真相源）；运行时 tsx 直跑 `server/workspace.ts`，无构建步骤
- 分发：实例侧只是 iframe 壳插件 `dsh-study-photo-deck`（tgz 走 platform_plugins），指向实例子域桥 `/__yx/photo-deck/`；服务按 `x-yx-user` 头分用户隔离工作区（`/data/users/<uid>/`）
- 2026-12-18 UI 改造（本会话）：右侧栏/顶栏全面接入 lucide 风格内联 SVG 图标（`ic()` helper）；编辑器配图网格改用服务端缩略图（`img-key/<key>?thumb=1`，360px 双线性 + mtime 磁盘缓存，2.4MB→247KB）——**原图经实例桥加载极慢是"只见文字不见图"的根因**；index.html 补 `cache-control: no-cache`（此前浏览器可能长期拿旧版）
- 重建纪律：`cd /root/yx-workbench-cloud/deploy/cloud && sudo docker compose --env-file .env --env-file /root/yx-deploy-b27c6e0-20261216T021646Z/proof.env --env-file /root/yx-a5-release-f70f71fdf24e/student-a5.env build photo-deck && ... up -d photo-deck`（env 链缺了会插值报错）；**插入代码注意：`const server = createServer(` 是赋值表达式，helper 必须插在整句之前**（本次踩坑：插在等号与调用之间会让 server 变成函数）
- 压测实证（2026-12-18）：22 次快速翻页/30 并发读/10 并发写/三连导出（4.1s/次）/双并行导出（7.7s 各自，单线程 CPU 排队）全绿；导出文件名带标题；copy-lint 质量门会拦超长标题；越界页 404、路径穿越 403、XSS 存储原样但渲染侧 textContent+escapeHtml 双重防护不执行。**注意：服务是平台级单容器多用户共享，并发导出会互相排队**
- 观察项：①畸形 JSON body 返回 `{"ok":true}`（body 解析失败静默变空 patch，应 400）；②编辑器保存是全字段 patch——多标签同时编辑会互相覆盖（单用户场景低风险）；③`/data/users/hacker/` 空目录疑为并行会话安全测试痕迹，服务本身不暴露公网

## 本地生图测试台运维要点（2026-12-19 实证）

- **harness 重启必须带 `DSH_IMAGE_GEN_OPENAI_COMPAT_KEY`**（tokenfree 密钥）——2026-12-19 同步重启时漏带，`.credentials.yaml` 里 provider 记录丢失，图像工作台生成按钮禁用（`api.configured=false`），界面无任何错误提示。密钥本机留存于 `/tmp/textbench/generate.py`（硬编码）；用 `/v1/models` 免费端点可验活。
- **本地没有 spawner，`/__yx/credits/*` 404 是预期**——批量对话框核价闸因此失败（「积分服务暂时不可用」），这是成本闸诚实设计不是故障。解开方法：`YX_PREVIEW_UPSTREAM_PORT=3321 YX_PREVIEW_PORT=3322 node scripts/credits-preview-proxy.mjs`，浏览器走 3322（演示数值，仅解核价闸，真实扣费仍在 tokenfree）。
- **前台批量生成必须有项目主视觉**：`!visual.hero && !background` 时 setup 抛错，确认按钮静默无效。无头 dev 环境后台执行器按设计不启动（NODE_ENV≠production），后台执行链路只能靠 `studio-background-e2e.mjs` 离线验证。
- 物料清单在图像工作台「工作台」标签的物料选择器展开区（`.yx-ms-sheet`），窄布局三栏收起时也在那里；图库标签只是画布插件的图库，不是物料清单。
- **2026-12-19 UI 端到端实证链**（项目 p_2a1ff014e6fa4eadaabc）：主视觉生成（1536×1024）→ 设为项目主视觉 → 批量 2 项前台串行出图 → 核对印刷稿（原尺寸/高清双版对比、PPI 不足警告、OCR 底图含字反检、条幅「已裁切核对四边」）→ 逐字核对勾选 → 保存选用稿 → 验收物料 → 归档；两行 state=done，printRecipe 随资产（条幅 6928×606 cropped=true，海报 2048×3072 cropped=false，baseScan=residue）。

## 研学 Agent 学习引擎（2026-12-21，分支 task/learning-engine，未部署）

- 计划和实施记录：`docs/plans/2026-12-21-learning-engine-graft.md`（第 12 节）；依据的审计：`docs/plans/2026-12-21-hermes-learning-audit.md`。只翻译 Hermes v1.0.8（`a6a7059`）用得到的组件，不运行 Hermes，每个译文件头部写明出处和 MIT 声明（`study-mock/server/src/learning/LICENSE-hermes.txt`）。
- **节拍（用户定）**：用户回合累计 12 次 → 记忆沉淀 + 方法更新；带工具调用的模型请求累计 10 次 → 方法复盘，复盘后清零。只在有回复、未打断时上报。数值在 `plugins/study-learning/cordis.patch.yml`，逻辑在 `src/cadence.ts`。
- 后端 `study-mock/server/src/learning/`，路由 `/api/learning/*`，存企业库泛型表（`learning_memory / method / ledger / review / settings`，队列指针在系统作用域 `system:learning`），按租户隔离。撤销、置顶、锁定、开关只有用户（浏览器证明）能做；Spawner 证明路径和插件透传前缀都已加 `learning`。
- 偏好、经验、方法默认不审批，学到即生效、进台账、可回滚；价格、容量、师生比后端确定性拦截（`threats.ts`），档期只靠提示词。事实和规则仍走企业空间 / 本体的确认流程。
- **自动复盘默认关**（`YX_LEARNING_AUTO_REVIEW=off`）：真实模型评测 `cd study-mock/server && node evals/learning-review.mjs --live --runs 3` 过线（严格三类零写入、正例 ≥ 8/10）后才打开。每日上限 `YX_LEARNING_DAILY_CAP`（暂定 20）。复盘模型复用 `STUDIO_LLM_*`（平台密钥），可用 `YX_LEARNING_LLM_*` 单独指定。
- 测试：`cd study-mock/server && node --test --test-concurrency=1 test/learning.test.mjs test/learning-eval.test.mjs`；`cd plugins/study-learning && npm test && npm run typecheck`。企业空间「学到的内容」页在 `plugins/study-context-hub/src/client/LearningTab.tsx`。
- G0 三项（surface 读取、运行时技能可见、插话方式）只核对了类型和文档，**还没在真实实例上实测**；本机没有模型密钥，真实评测也没跑。

### 学习引擎本地复测补记（2026-12-21）

- 更新上面的旧状态。G0 已用真实本机 Harness 0.2.3-alpha.4 验证，网关 MiniMax-M3.1-Flash 三轮回归均通过严格线。生产仍默认关闭。变更历史见 docs/plans/2026-12-21-learning-engine-graft.md §12.5，接口、工具限制和材料格式见 study-mock/server/API.md §8.2。
- 检索走 study_method_search，材料用 study_method_import 生成只读原文索引。已增加档期等内容检查。测试学习插件需同时覆盖普通业务、资料学习和只读复用回合。

### 企业学习试点（task/learning-engine，尚未部署）

- 入口和验证见 docs/reports/learning-engine-enterprise-pilot.md、study-mock/server/API.md §8.3。Spawner 的迁移 016 先于账号退出流程。企业策略保存在 Study Backend 的 ContextStore。平台管理密钥不得传入实例或浏览器。
- 未入选账号只保留主动手动能力。试点 Agent 写入要经候选确认。只有企业、个人均明确授权且平台允许时才可后台复盘。Shadow 的候选不进入正式台账、记忆、技能目录或下一轮提示。不要用旧 enabled 代替 canSubmitReview。
- 维护工具位于 study-mock/server/scripts/learning-maintenance.mjs。JSONL 使用单进程，离线操作前停止写入。旧备份开放前需要重放独立保管的清除回执，并核对当前成员、停用状态与授权。测试只用隔离数据和端口。
