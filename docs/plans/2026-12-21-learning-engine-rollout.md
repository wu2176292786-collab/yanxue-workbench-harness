# 学习引擎插件上线计划（研学 Agent 生产环境）

日期：2026-12-21（根据用户澄清的生产事实与主干 main 的 22 个新提交修订）
代码基线：分支 `task/learning-engine`，提交 `2cad21e`（试点 T1～T5 已实施，验收记录见 `docs/reports/learning-engine-enterprise-pilot.md`）

## 〇、生产环境事实（用户拍板，2026-12-21）

- **目标机：`ubuntu@106.52.74.173`（Ubuntu 24.04，腾讯云新机）**。研学 Agent 应用、study-backend（刚部署的 printpipe5）、spawner、**14 个租户实例容器**、press 渲染容器、研究知识库、全部数据库和存储卷都在这台的 docker 里。SSH 用 `~/.ssh/001DNT.pem` 直连。部署仓库目录以 `prod-snapshot/2026-12-21` 为准是 `/root/yx-workbench-cloud/`（ubuntu 用户登录后目录位置与权限需在阶段 0 实测确认，之前快照从 root 视角记录）。
- **旧机 `root@211.159.186.39` 只跑 `yx-ingress-relay.service`**（socat 把公网 `:9500` 转发到新机 `:443`）。DNS（`app.anxinban.art` 等）仍指旧 IP，因为新 IP 对外 TLS 握手会被网络策略间歇性 RST，relay 是用户拍板的临时方案。**旧机上所有 `yx-cloud-*` 应用容器已停止，relay 期间禁止启动——双写风险**。本条是红线，写进每次发布的检查单。
- 冒烟和验收一律走真实入口路径（旧机 relay → 新机 Caddy），不要用新机 IP 直连绕过 relay 得出「可用」结论，relay 本身就是链路的组成部分。

## 〇·五、阶段 0 勘察结果（2026-12-22 实测，修正上文假设）

阶段 0 对生产机做了只读勘察，以下事实**覆盖**本文其余部分基于快照的假设：

1. **实例实际是 6 个运行中**（无停止态遗留），不是口述的 14 个——不影响计划本身，重建范围以「试点成员账号」为准。
2. **生产后端是 printpipe6**（在 printpipe5 上覆盖两个文件的热修复镜像，去除文字模型 max_tokens 上限），原未入库。已在 `dbaf2dd` 移植进 `task/learning-engine`（学习引擎对同文件的扩展保留，复盘显式 maxTokens 不受影响）。
3. **服务端部署链落后主干一代**：`/root/yx-workbench-cloud` 不是 git 仓库、没有 `release.sh`/`ops/`/单文件 compose 链，`deploy.sh` 是 12-15 旧版，`.env` 无 `YX_HANDBOOK_ADMIN_TOKEN` 等新增必填项。服务端 compose 还是旧式多 overlay 形态。生产上 printpipe6、wave3、magazine photo-deck 均为手工热修复式发布。**「走 release.sh」需要先完成基础设施迁移，其本身是一次全栈部署**——路线选择待用户拍板（见第 2.5 节）。
4. **金丝雀机制当前被占用**：`YX_INSTANCE_CANARY_USER_ID` 正钉着一个账号在实例镜像 `338f8401` 上（全部 6 个实例都在该镜像）。阶段 2 使用前必须先确认该固定的用途并记录原值。
5. gateway-front 已是 `wave3`、photo-deck 是 `magazine-20261221-7fdde64c`、study-press 是 `printpipe3`——快照里的 gateway 版本顾虑已消失，但这些镜像与主干批次的对应关系仍需在发布前核对。
6. 备份链在生产可用：`yx-backup.timer` systemd 计时器活跃（每日 03:39），产物在 `/var/backups/yx-cloud`。`ops/` 脚本不在服务端仓库树里，说明备份是独立配置的——发布前需确认其清单覆盖 `study-data` 卷。
7. ubuntu 用户 SSH 直连、docker 免密可用、sudo 免密可用；仓库目录 `/root/yx-workbench-cloud` 属主 501（不是 ubuntu 也不是 root 可写缺省），发布操作需要 sudo 或调整属主。

### 2.5、部署链路线（待用户拍板）

| 路线 | 内容 | 代价/风险 |
|---|---|---|
| A 最小改动先行 | 沿用服务端现有旧式部署方式，只加学习变量、替换后端与 Spawner 镜像、逐账号切实例 | 学习上线快；但发布基础设施债务继续累积，与服务端树/主干差异更大 |
| B 先迁移发布基础设施 | 先完成 1-1/1-2/1-3 迁移（单文件 compose 链、release.sh、备份进仓库），再用 release.sh 发布学习版 | 多一次全栈部署；之后所有发布（含学习）走规范链 |
| C 两步并成一次 | 基础设施迁移与学习上线同一次发布 | 停机窗口最长、故障定位面最大，不推荐 |

**2026-12-22 用户拍板：路线 A。** 本次沿用服务端现有部署方式（rsync 同步合并树 → 服务端原生构建镜像 → 手工编辑服务端 compose 与 .env → `docker compose up -d` 指定服务），不使用 release.sh。基础设施迁移（1-1/1-2/1-3）另行立项，不在本次范围。因此本文第六节改写为路线 A 的具体步骤；第九节三级回退相应改为「恢复旧镜像标签并 up」的手工方式。

阶段 0 已完成项：主干合并（`1479200`）、回归全绿、printpipe6 入库（`dbaf2dd`）、生产勘察。SHIP_SHA 冻结为 `dbaf2dd`。

## 一、上线对象与风险形态

本次上线的是随实例镜像内置的 `dsh-study-learning` Host 插件及其后端能力。决定上线难度的事实：

- 插件对所有用户休眠。未授权企业的账号拿不到快照、后端拒绝上报，插件不注入提示词、不出现方法技能、不产生复盘。因此**镜像发布本身对学习功能是中性的**，风险集中在构建质量、部署顺序和试点企业的实际开启。
- 真正消耗资源的只有后端复盘 worker（平台密钥调模型）和实例内插件的节拍计数。容量有硬上限（记忆字符上限、方法条数、每日复盘 `YX_LEARNING_DAILY_CAP` 默认 20），不存在无界增长。
- 学习分支的 compose 改动（`YX_LEARNING_ADMIN_KEY` 等四个变量）已在学习分支的 compose 里就位，但合并主干后要重新落进单文件 compose 链，见阶段 0。

## 二、合并主干是本次上线的第零步

主干 `origin/main`（`9c5eb8d`）领先学习分支基点 22 个提交，其中三件直接改变发布方式：

1. **工作包 1-2（PR #31）`release.sh` 发布链**：前置检查（种子校验、build-provenance、compose 渲染）→ 内核 flock 部署锁 → 发布前自动备份（`ops/backup.sh`）→ `deploy.sh` → 冒烟 → `docs/ops/release-log.md` 追加记录。本次上线**必须走 release.sh**，不手工串步骤。并发发布会明确拒绝（rc=3）。
2. **工作包 1-3（PR #29）单文件 compose 链**：overlay 全部并入 base，镜像字段全是 `${YX_*_IMAGE:?}` 必填插值，由服务器本地的 `release-manifest.env`（deploy.sh 生成，不进 git）注入；缺清单连 `config` 都渲染失败。学习的四个环境变量要在合并时落进这份单文件链，并且对照 `required-vars.txt` 同步更新。
3. **工作包 1-1（PR #30）镜像可追溯**：批次标签统一 `$YX_TAG`（`<短SHA8>-<平台>`），`YX_REVISION` build args/labels、build-provenance 门禁。实例镜像标签不再手工起名，回滚不靠编辑清单，而是 checkout 旧提交重跑 deploy.sh。

合并要点：

- 此前已用 `git merge-tree` 预演，合并无冲突；但 compose 在主干已被重构，学习的四处环境变量注入需要人工核对落点（spawner 与 study-backend 各一份 `YX_LEARNING_ADMIN_KEY`，study-backend 另加 `YX_LEARNING_PRICES_JSON` / `YX_LEARNING_AUTO_REVIEW` / `YX_LEARNING_DAILY_CAP`），不能只依赖文本无冲突。
- 合并后在隔离环境重跑核心回归：study-backend 学习套件、spawner 全量、学习 Host、企业空间单测。Harness 真实联调与真实模型评测此前已在 `2cad21e` 完成，合并只涉及 deploy 面，不重跑真实模型；若合并 diff 触及 `plugins/study-learning` 或 `study-mock/server/src/learning` 则必须重跑。
- 合并产物推回 `task/learning-engine` 后再冻结 SHIP_SHA。

## 三、printpipe5 对齐（避免回退线上后端）

生产 study-backend 刚部署了 printpipe5，它**不包含**学习代码。本次新版后端必须同时含 printpipe5 与学习代码：

1. 在部署机上用镜像内标签（工作包 1-1 的 `YX_REVISION` label）读出 printpipe5 的构建提交：`docker image inspect <printpipe5镜像> --format '{{ index .Config.Labels "yx.revision" }}'`（label 名以 1-1 实际定义为准）。
2. 若 printpipe5 对应提交已在主干 `9c5eb8d` 内（大概率，`e6f02ea` 已把 printpipe 源码收口进主干），则合并后的学习分支自然包含它，无额外动作。
3. 若 printpipe5 来自主干之外的提交或本地补丁，先把该提交并入学习分支，**禁止用落后于线上后端的镜像替换 printpipe5**——那会回退印刷管线。
4. 合并后构建前，对照 `prod-snapshot` 文件清单抽查 `study-mock` 与 `artwork/press` 关键文件，确认印刷管线源码在合并树里完整。

## 四、分阶段总览

| 阶段 | 内容 | 出口条件 |
|---|---|---|
| 0 | 合并主干、printpipe5 对齐、密钥价格就位、备份验证 | 全部检查项留证 |
| 1 | 发布新版后端 + Spawner（实例镜像同批构建但暂不切换实例）。**2026-12-22 已完成后端部分**（实录见 6.0）：study-backend 替换上线、迁移入库、学习功能全局休眠；Spawner 替换待 school-radar 合并 | 服务健康，6 个现有实例与未邀请用户行为零变化 |
| 2 | 金丝雀账号验证（合成企业 Shadow 全流程） | 现场验收通过，日报 token/费用正确 |
| 3 | 首家企业 Shadow 试点，观察 7 天 | 日报无异常，无一级/二级回退触发 |
| 4 | 按评估扩大试点 | 每次扩大重走阶段 3 的出口检查 |

每个阶段未达出口条件就停止。任何阶段触发回退条件按第七节执行，不边修边试。

## 五、阶段 0：上线前冻结与核对

### 5.1 代码冻结

1. 完成第二节的合并与重测，把合并提交推上 `task/learning-engine`，记为 `SHIP_SHA`。
2. 在部署机 `/root/yx-workbench-cloud/` 同步 `SHIP_SHA`（ubuntu 用户的 sudo/目录权限先实测）。禁止混用工作区未提交改动；build-provenance 会拒发脏树，`docs/ops/release-log.md` 与 `.release-lock` 是既定豁免。
3. 记录回滚锚点：**逐服务**记录当前镜像 ID 与标签（spawner `proxyfix-20261220` 或更新、study-backend printpipe5、gateway-front `wave2`），**逐实例**记录 14 个实例容器 `docker inspect --format '{{.Image}}'` 的实际值（快照已发现 1 个实例跑在无标签镜像上，不能只记 `.env`）。回滚按 1-1 的机制走 checkout 旧提交重跑，锚点用于核对是否真正回到原样。

### 5.2 密钥与配置

1. 生成 `YX_LEARNING_ADMIN_KEY`：`openssl rand -hex 32`，写入部署机 `.env`，权限 0600。不得与其他密钥复用，不进入实例、前端和日志。
2. 复盘模型链路复用 `STUDIO_LLM_*`（内网网关 MiniMax-M3.1-Flash，平台承担费用）。**保持 `YX_LEARNING_AUTO_REVIEW` 默认 off**，阶段 3 按需打开。
3. 填写 `YX_LEARNING_PRICES_JSON`（生效时间、模型、单价版本、币种、输入输出价格、单位），上线当天配齐，否则日报只能显示未定价。
4. `.env` 双侧一致性用哈希核对，渲染结果和密钥值不留终端记录。合并后跑一次 `node scripts/check-compose.mjs` 与 `docker compose config` 完整渲染验证。
5. 主干单文件链下 `YX_HANDBOOK_ADMIN_TOKEN` 等必填项以合并后的 `required-vars.txt` 为准逐项核对，不用旧快照的偏差清单推断。

### 5.3 数据与备份前置

1. release.sh 发布前会自动备份，但**首次上线前一天**先手工跑一次 `ops/backup.sh` 并通过 `restore-verify.sh` 校验，确认备份链在新机可用（备份链是新收口的能力，生产实证记录有限）。
2. 生产 study-backend 是单进程 JSONL 存储。**禁止为该服务起第二个副本或第二个写进程**。
3. 上线前离线盘点学习库基线（只读）：

   ```sh
   docker exec <study-backend容器> node scripts/learning-maintenance.mjs inventory --jsonl /data/context.jsonl
   ```

4. 确认迁移 `016_learning_account_tasks.sql` 随 Spawner 新版应用。缺失时账号删除会被拒绝（有意的保护），不要绕过。

### 5.4 生产参数预估

| 项 | 值/依据 |
|---|---|
| 复盘 token 量级 | 实测单次约输入 700 + 输出 300 tokens；按每账号每日上限 20 次、试点 3 人估算，单日峰值约 4.2 万输入 tokens，平台承担 |
| 复盘时延 | 实测中位 3.3 秒、P95 11.9 秒，后台异步，不占用户对话时延 |
| 实例内开销 | 插件只做计数与快照注入，快照按会话冻结，5 分钟轮询一次设置 |
| study-backend 内存 | printpipe5 基线 + ncnn 峰值已按 1024m 限额运行；学习读写为纯 JSON/JSONL 操作，增量很小，试点期纳入监控 |
| 数据库负载 | 鉴权实时查库，Spawner 每次请求多一次 SQL，试点规模可忽略，纳入监控 |
| 实例存量 | **14 个租户实例在跑**。本次不触发非试点实例重建；预热池重建节奏见阶段 1 |

## 六、阶段 1：生产发布（release.sh 一条链）

### 6.0、阶段 1 执行实录（2026-12-22 12:22～12:30 完成，路线 A 变体）

**本次实际范围：只上线 study-backend，Spawner 未动**——用户拍板「先把不依赖 Spawner 的部分上线」，因为生产 Spawner 被同事的 school-radar 发布（`school-radar-20261222-b72`）占用，合并工作见第六节附注。执行过程与结果：

1. 同事在 12:06 完成 b72 发布，compose 相对 11:21 基线的唯一差异是 spawner 镜像标签。在其之上做最小编辑：仅替换 `study-backend` 镜像为 `yx-study-backend:learning-0c54954-amd64`，注入 4 个学习变量（`YX_LEARNING_ADMIN_KEY`/`PRICES_JSON` 为 `:?` 必填，`.env` 已就位；`AUTO_REVIEW:-off`/`DAILY_CAP:-20` 用 `:-` 缺省）。diff 逐项核对、服务端 `docker compose config` 渲染通过后落盘，旧 compose 备份为 `docker-compose.yml.bak-pre-learning-20261222`。
2. 部署前手动执行 `yx-backup.sh`，产物 `/var/backups/yx-cloud/20261222-122229`（302M，含 study-data）。
3. `docker compose up -d study-backend` 只重建后端一个容器，其余容器零影响。升级期间实例连接无中断投诉级影响（重建窗口约 10 秒）。
4. 验证结果（全部通过）：
   - 健康检查 healthy，日志干净，零重启。
   - 安全边界：无租户凭据访问 `/api/learning/snapshot` 返回 401；无管理 key 访问 `/internal/learning/admin` 返回 403。
   - 管理通道端到端：持真实管理 key 做只读 `status` 探测返回 200，`policy:null、enrolled:false、reasonCodes:["not_enrolled","auto_review_off"]`——休眠态与设计一致。
   - 租户视角休眠行为：用合法签发的测试租户凭据访问 snapshot/settings 返回 200 且 `enabled:false、effectiveMode:"off"`——未入学企业行为中性。
   - 非学习路由抽查：`/api/press/jobs`、`/api/template-refs/list` 正常返回 401 鉴权墙（路由存活、未受破坏）；实例 `inst_0cee9339c411d003` 内网直连后端健康检查 200。
   - relay 真实入口冒烟：`https://app.anxinban.art:9500/` HTTP 200；服务器本地 `smoke.sh --quick` PASS=3 FAIL=0（spawner healthz、网关接线、物料目录 materials=25）。
5. 数据库迁移用一次性容器执行（不触碰运行中的 b72 spawner）：`015_radar_enrichment.sql` 与 `016_learning_account_tasks.sql` 已应用进 `schema_migrations`。enrich 迁移为 `IF NOT EXISTS` 幂等（表在 12-17 前次部署时已建，只是当时未登记）。**注意：同事 b72 镜像的 migrations 目录止于 014，它自己不会碰这两张表，共存无冲突。**
6. 发现的代码瑕疵（不阻塞、待修）：`migrate-cli.ts` 头注释声称「只读取 YX_DATABASE_URL」，实际 `loadConfig()` 走完整生产校验，需要补 8 个占位环境变量才能跑迁移。迁移本身只用数据库连接。建议后续把迁移配置与运行时配置解耦。
7. **当前状态：学习引擎全部能力已在后端就位但全局休眠**——没有任何入学企业，实例插件还是旧镜像（无学习代码）。对现有用户完全中性。下一步见第六节附注的 Spawner 合并。

**⚠️ 勘误（2026-12-23，PR #45 评审 W1 返修）：** 本节及阶段 1 验收里「未入学企业 enabled:false、effectiveMode:off、行为中性」的测量结论，只对**未声明 pilot-v1 的旧客户端**成立——那个 off 是新旧 Host 协商的兼容兜底硬编码，不是真实策略。现代客户端（声明 `x-yx-learning-client: pilot-v1`）在当时的构建上看到的未入学租户实际是 `enabled:true、effectiveMode:"manual"`：`resolvePolicy` 对无平台策略行的 maxMode 缺省值为 manual，Agent 可以直接写记忆/方法、快照注入学习提示词。即「镜像发布对学习功能中性」在当时并不成立。**修复（用户拍板的全局休眠口径）**：未入校租户的 maxMode 缺省改为 off——settings 返回 `enabled:false, effectiveMode:"off"`、Agent 写入 403 `learning_disabled`、快照为空不注入；已入校未同意维持 409 拦截；已入校企业的三层模式取最小值语义不变。修复后本文 §一的休眠论断和阶段 1 验收结论才对全部客户端如实成立。

### 6.1、原 release.sh 链路步骤（基础设施迁移后适用，本次未走）

1. 在部署机 `deploy/cloud` 下执行 `release.sh`（它串起前置检查 → 锁 → 备份 → deploy.sh 构建并启动 → 冒烟 → 写发布日志）。发布窗口选用户低峰，14 个实例在线期间 Spawner 重建会短暂断开代理连接。
2. deploy.sh 按批次标签 `$YX_TAG` 构建全部服务镜像（含实例镜像），但**实例容器不会因为镜像更新而自动重建**——14 个现有实例继续跑旧版（插件休眠、新旧兼容已验证）。预热池实例在下次重建时自然带出新版，等于免费的面级浸泡。
3. 发布后按序验证：
   - study-backend 健康，用管理密钥做一次只读 `POST /internal/learning/admin`（`status`）确认鉴权链通；
   - Spawner 健康，`/api/admin/learning/tasks` 可访问、队列为空，迁移 016 在 `schema_migrations` 中；
   - 冒烟走真实入口（relay 路径），不用新机 IP 直连下结论；
   - 未邀请账号抽查：对话正常、后端无该账号 learning 写入；
   - 积分预留接口抽查一次（生产旧镜像的 `yxTimingSafeEqual` 缺陷应随新版消除）。
4. gateway-front 本次**不主动升级**（生产的 `wave2` 比仓库旧 8 个文件，是否故意回退无记录）。但 release.sh 单文件链会按批次构建全部镜像，部署前需明确决断：接受 gateway 随批次升级（推荐，主干包含 A5 付费与 showcase 修复，但属于额外变更面），或在发布记录中写明保留 `wave2` 的理由。**不允许不做决定模糊带过**。复盘模型链路经过 gateway，金丝雀阶段必须实测走通。

## 七、阶段 2：金丝雀账号验证

### 7.0、金丝雀实录（2026-12-22 12:30～13:05 完成，wuliang 实例内测）

用户拍板「学习引擎全部后端能力就位在 wuliang 实例上进行内测」。巧合的是生产 canary 本来就钉在 wuliang 账号上（前次发布遗留，pin 值为 attcap 镜像 digest，无实际分流作用），本次直接复用该通道：

1. `.env` canary 镜像改为学习镜像 digest（`eb447c16`，原值备份 `.env.bak-pre-canary-20261222`），spawner 重建加载（约 10 秒代理中断）；wuliang 实例 stop→ensure 重建进学习镜像，数据卷完整保留。
2. 企业管理 API 开设 shadow 授权（30 天窗口）；两级同意（org+personal）经浏览器证明链 API 驱动完成。
3. `YX_LEARNING_AUTO_REVIEW=on` 写入 .env 并重建后端——shadow 模式需要自动复盘链才完整。AUTO_REVIEW 对未入学租户无影响（后端策略门）。
4. 端到端验证全部通过（详细记录见 `docs/reports/2026-12-22-wuliang-instance-internal-test.md`）：复盘流水线一次成功（720+1763 tokens、¥0.0078、费用入账正确）、产出 2 条高质量候选、前台写入正确转候选、采纳后记忆进快照提示词、拒绝原因记录、台账回滚正确、监控指标分项齐全。
5. **发现并修复 P0**：`study-backend-studio` 平台 key 的 LiteLLM max_budget（$0.695/天）耗尽导致复盘 3 次调用全被拒——同一把 key 还服务图像工作台文字模型，超限期间该功能同样不可用。已提额到 $20/天。该预算只存在于 litellm 数据库，无变更管理通道，建议纳入运营手册。
6. 当前 wuliang 企业为 shadow 观察态：复盘照跑、候选人工核实后才生效。12 回合节拍的自然触发与界面链路（企业空间「学到的内容」页）未在本次验证范围。

### 7.1、原金丝雀步骤（供后续企业复用）

复用金丝雀机制（`YX_INSTANCE_CANARY_USER_ID` + `YX_INSTANCE_CANARY_IMAGE_ID`；单文件链下还有 A5 嵌套回退语义，按 README 核对取值优先级）：

1. 选一个内部测试账号固定到新实例镜像，`stop` + `ensure` 重建，核对实际 `.Image`。
2. 建合成企业，Shadow 模式、明确到期日，完成企业授权与个人授权。
3. 现场验收（沿用验收记录「如何开第一家企业」第 6 步清单）：
   - 凑够 12 个用户回合触发复盘，**不改生产节拍配置**；
   - 候选只进待核实，正式库与方法目录采纳前不变；
   - 采纳一条，新会话提示词只注入该条；
   - 共享提出、跨成员可见性、撤销、暂停、日报各验一项；
   - 日报 token 计数与价格计算正确（已配价应出具体金额）；
   - **实测复盘模型调用经 gateway 走通**（对应第六节第 4 项的风险）。
4. 金丝雀通过才进入阶段 3。

## 八、阶段 3：首家企业 Shadow 试点（7 天）

1. 选 1 家企业、2～3 个真实账号。所有者账号设 Shadow 模式、类型范围、到期日、理由；成员逐一关联角色。
2. 成员实例逐账号滚动重建（每次一个，健康后再下一个）。**其余 11+ 个非试点实例不主动重建**，沿用旧镜像自然更替；插件休眠保证它们行为不变。
3. 引导企业成员完成企业授权与个人授权（平台只演示，不代点）。
4. 试点期建议全部停留待核实，由人采纳。明确告知企业：对外通知类内容（时间、地点、人数、费用）必须人工复核后使用——验收已发现模型会自行补充「7:50 前到达」这类未给出的条件，这是已知风险。
5. 每日例行检查（10 分钟内）：
   - `GET /api/admin/learning/tasks` 无积压、无持续重试；
   - 日报复盘次数、token、费用曲线无跳变（单日费用突增 3 倍以上要查因）；
   - 候选拒绝率与纠错率无异常爬升；
   - study-backend 内存、Spawner 数据库连接数正常；
   - 无越权投诉或异常快照注入；
   - relay 与新机 TLS 路径无新增间歇性失败（relay 是已知临时方案，学习流量同样经过它）。
6. 出口条件：7 天无一级/二级回退事件，费用在预估量级内，企业反馈可用。转 Auto 前须确认全体成员知晓含义并重新确认类型范围。

## 九、回退预案（三级）

| 级别 | 触发条件 | 动作 | 恢复时间目标 |
|---|---|---|---|
| 一级（功能级） | 单家企业数据异常、候选质量失控、成员投诉 | 管理台暂停该企业；范围不明时暂停全部试点。已生效内容按版本逐条撤销 | 分钟级，不动部署 |
| 二级（开关级） | 复盘 worker 异常消耗、费用失控、任务积压无法消化 | `.env` 设 `YX_LEARNING_AUTO_REVIEW=off` 并重建 study-backend。worker 在进程内，须确认重载。已在途模型请求无法收回 | 十分钟级 |
| 三级（版本级） | 新版后端/Spawner/镜像存在影响普通用户的缺陷 | 按 1-1 机制 checkout 旧提交重跑 deploy.sh（清单随提交自然重新生成），对照阶段 0 记录的逐服务、逐实例锚点核对回到原样。学习数据保留在 `study-data` 卷，不做删除 | 三十分钟级 |

三级回退后学习功能整体休眠，数据用清除/重放流程处理，不靠回滚抹除。

补充：Spawner 停用/删除账号主动断开的是本进程连接。当前单副本不受影响；**未来扩多副本前必须先接跨实例撤销通知**，写进扩容前置条件。

## 十、监控与告警

- 每日导出学习日报 JSON 留存；
- 每周核对 `restore-verify.sh` 结果，确认 `study-data` 卷可恢复；
- 清除回执导出到业务库之外的受限位置保管；
- Spawner `learning.sync` 审计与任务队列作为账号生命周期的事后核对依据；
- `docs/ops/release-log.md` 保留每次发布的完整记录，回退操作同样写日志。

## 十一、明确不做的事项

- 不动旧机 relay 拓扑、不启动旧机任何 `yx-cloud-*` 容器（双写红线）；
- 不主动升级 gateway-front 而不做明确决断记录（见第六节第 4 项）；
- 不上多副本 study-backend、不迁移 PostgreSQL 学习库；
- 不改生产复盘节拍和每日上限默认值；
- 不开全局 Auto，不为任何企业默认开启复盘；
- 不做 T6～T10，按试点反馈另行立项；
- 不重建非试点账号的 11+ 个实例，不触碰团单插件、生图链路等无关模块。

## 十二、上线检查单（执行时逐项打勾留证）

```
阶段 0
[x] main 已合并进 task/learning-engine（1479200），compose 学习变量落点人工核对
[x] 合并后核心回归通过（后端 164/164、Spawner 389/389、Host 45/45、企业空间 43/43）
[x] printpipe6（线上实为 printpipe6 非 5）热修复已移植入库（dbaf2dd）+ 生产未入库修复收编（0c54954）
[x] SHIP_SHA 推送并记录（0c54954），部署机 rsync 同步完成
[x] 逐服务回滚锚点已记录（compose 备份 .bak-pre-learning-20261222；实例 6 个实际运行非 14）
[x] docker compose config 渲染验证通过（服务端 sudo 渲染，YX_LEARNING 四变量插值正确）
[x] YX_LEARNING_ADMIN_KEY 生成并写入 .env
[x] YX_LEARNING_PRICES_JSON 就位（MiniMax-M3.1-Flash 输入¥1/输出¥4 per million）
[x] 手工备份通过（/var/backups/yx-cloud/20261222-122229，302M）
[ ] 学习库离线盘点基线留存（学习库为空库，无盘点对象——记为 N/A）

阶段 1
[x] study-backend 替换为 learning-0c54954-amd64（2026-12-22 12:22，路线 A 变体：release.sh 未走，本次只有后端单服务重建）
[x] gateway 保持 wave3 不动（决断：不在本次范围，复盘模型链路验证推迟到金丝雀阶段）
[x] study-backend 健康 + admin 接口连通（status 探测 200，休眠态正确）
[x] 迁移 015_radar_enrichment + 016_learning_account_tasks 确认入 schema_migrations（Spawner 本体未替换——school-radar 合并后另行）
[x] 冒烟走 relay 真实入口通过（app.anxinban.art:9500 HTTP 200；smoke.sh --quick PASS=3 FAIL=0）
[x] 未邀请用户行为零变化（学习 API 全休眠：enabled:false、effectiveMode:off）
[ ] 积分预留接口抽查通过（留待 Spawner 合并后一并验）

阶段 2
[ ] 金丝雀账号镜像固定正确
[ ] 合成企业 Shadow 全流程现场验收通过
[ ] 复盘调用经 gateway 实测走通
[ ] 日报 token/费用计数正确

阶段 3
[ ] 首家企业授权链路完成（企业 + 成员个人）
[ ] 试点成员实例逐账号滚动重建完成，非试点实例未动
[ ] 每日检查执行 7 天，记录留存
[ ] 无回退事件，试点评估成文
```
