# 范围外问题登记（架构硬化批次）

各工作包执行中发现的、明确不属于该包范围的问题。规则：实现者只记录不修复；集成负责人统一登记在此，后续批次或独立增补包处理。每条注明来源 PR、首次发现日期、当前状态。

状态图例：📥 已登记 / 🔧 已派工 / ✅ 已解决 / ⏸ 暂缓 / ⛔ 阻塞 / ❌ 决定不修（需注明理由）

## 测试与 CI 基础设施

| # | 问题 | 来源 | 状态 |
|---|---|---|---|
| OOS-1 | `services/spawner` platform.test.mjs 三用例在 macOS 稳定失败（bsdtar/GNU tar 清单格式解析不兼容） | PR #32、PR #33 二审 | ✅ PR #35（2026-12-22） |
| OOS-2 | `scripts/check.mjs` 的 tail 过滤器漏小写 `error:` 行，CI 日志看不到断言详情 | PR #32 | 📥 |
| OOS-3 | spawner 测试对 services/shared、image-quota、deploy/profiles、plugins 目录布局有隐含依赖，移植性差 | PR #32 | 📥 |
| OOS-4 | release-selftest 未接入 scripts/check.mjs/CI——发布脚本回归只能靠手工跑 | PR #31 各轮评审 | 📥 建议批次四收尾时接入 |
| OOS-5 | secrets CI 存在悬空 before-commit 缺陷（1-2 实现者自查发现属实，细节见 PR #31 讨论） | PR #31 | 📥 |

## 部署与运行时

| # | 问题 | 来源 | 状态 |
|---|---|---|---|
| OOS-6 | docker-runtime 超时只发 SIGTERM 不升级 SIGKILL，顽固容器可能不死 | PR #32 评审 P3 | 📥 |
| OOS-7 | nftables 表名全局唯一（deploy/security），预发不能配二层白名单——需要表名/链名按项目参数化 | PR #33 | 📥 与批次四 2-2 协同考虑 |
| OOS-8 | 实例命名池跨项目共享（services/spawner），staging-down 按网络归属+managed 标签规避 | PR #33 | 📥 2-2 代理落地后重估 |
| OOS-9 | 卷生命周期：owner 标签只写不读、对账不回收孤儿卷、removeVolume 无 owner 校验、存量卷不补标签 | PR #33 二审 P2 | 🔧 随 PR #33 第二轮返修处理中 |
| OOS-10 | 备份为暖备份、产物明文未加密、监控告警未接（1-6 交付时如实声明的边界） | PR #27 | 📥 异地目标用户安排后一并考虑加密 |
| OOS-11 | python mock 本体 URL 形态偏差（docs/deploy/mock-openai-upstream.py，compose 栈已不用它，独立脚本仍消费） | PR #33 | 📥 低优先 |
| OOS-14 | `staging-up.sh:299` 全角右括号紧贴 `$PROJECT` 变量，macOS Bash 3.2 解析失败（`PROJECT\xef: unbound variable`）——父提交既有问题；Linux 部署目标不受影响，但 Mac 上跑 --build/up 会在起栈前退出 | PR #33 五审 P2 | 📥 小修：`${PROJECT}` 花括号 |
| OOS-15 | `detect_corruption` SQ/DQ 正则要求闭合引号后 `\s+#`——无空白注释形态（`'val'#comment`）与转义撇号字符串漏修；数字旋钮同形态会被 fail-closed 拒绝，字符串无安全后果但配置值错 | PR #33 五审 P3-1 | 📥 |
| OOS-16 | dotenv 双引号 `\$VAR` 形态被**接受后静默改写**（反斜杠残留+变量仍展开）而非拒绝——文档不得写成「过严拒绝侧」；单引号内转义撇号确为过严拒绝 | PR #33 五审裁决 | 📥 建议统一 Compose 兼容点值解析器或 fail-closed 禁两形态 |
| OOS-17 | PR #33 body 尾部残留旧轮测试计数（自相矛盾）——合并时未清理的文档债 | PR #33 五审 P3-3 | 📥 低优先 |
| OOS-18 | tar 扫描异常目录 mode 0644 时 finally rmSync 抛原始 ENOTEMPTY/EACCES 并遗留临时目录（非 PR #35 引入） | PR #35 三审 P3 | 📥 |

## 数据与迁移

| # | 问题 | 来源 | 状态 |
|---|---|---|---|
| OOS-12 | 升级前已存在的 staging legacy 实例（无 owner 标签）会被升级后 yx-cloud spawner 收养并回收——部署操作注记：升级前 staging 实例视为可丢弃 | PR #33 返修披露 | 📥 写进 0-3 手册注意事项，非代码问题 |
| OOS-13 | 逐接口对比读工具不存在（批次一明确排除）——2-1 PG 切换的前置依赖 | 2-1 手册骨架分析 | ✅ 已随 PR #43（merge `4d65998`，2026-12-22）合入 main 交付双端对拍工具 `study-mock/server/scripts/pgparity/`（PG 切换开关默认关闭，工具与 study-pg 服务已入库） |

## staging 排练发现（2026-12-22）

2026-12-22 在 arm64 Lima VM 按 0-3 发布手册做 staging 排练时发现（发现 #1~#10），另附 PR #41 / PR #40 评审残余 P3 登记。多数已修复；此处登记保留追溯。

| # | 问题 | 来源 | 状态 |
|---|---|---|---|
| OOS-19 | 冷启动缺口：`staging-up.sh --init/--build` 假设 `caddy/certs/wildcard.{crt,key}` 已存在（deploy.sh 生成）；全新机器「先预发后生产」流程 caddy 永远 Restarting、smoke 注册全 FAIL；排练靠手工 openssl 绕过 | 排练发现 #1 | ✅ 已修复 PR #42（merge `123425e`，2026-12-22）：staging-up 按 `lib-certs.sh` 与 deploy.sh 同一配方自签补齐；已存在不覆盖，半残留（incomplete）拒绝覆盖 |
| OOS-20 | `staging-up.sh --init` 在 `release-manifest.staging.env` 尚不存在时报「两者都不存在」且 rc=1，文案像崩溃；属首次预期 | 排练发现 #2 | ✅ 已修复 PR #42：文案改为「全新机器首次走预发时这是预期状态，不是损坏：先 bash staging-up.sh --build」 |
| OOS-21 | `release-manifest.staging.env` 未被 gitignore，staging 构建后工作树变脏、构建溯源门禁拒绝下一次构建 | 排练发现 #3 | ✅ 已修复 PR #37（2026-12-22，merge `fee562c`）：`deploy/cloud/.gitignore` 补入 |
| OOS-22 | spawner 首轮启动报「数据库表结构尚未初始化」后自愈——启动期迁移竞态 | 排练发现 #4 | 📥 知情观察项：PR #42 在 README 说明由 smoke 有界就绪等待自然覆盖（迁移完成前 spawner 重启循环表现为未就绪）；根因未声称消除 |
| OOS-23 | 环境边界：gVisor runsc 不做架构模拟——arm64 验证机上实例层（实例创建/bwrap/L2）永远不可验证，只能验证 quick 层；README「跨架构验证机」期望需写实 | 排练发现 #5 | ✅ 已文档化 PR #42（README「混合架构验证机」节）；属环境边界说明，非缺陷修复 |
| OOS-24 | smoke 紧随镜像重建/重启撞 spawner 启动窗口：spawner /healthz 空响应 FAIL，release.sh 据此判「冒烟未通过」并写发布日志 failed；约 1 分钟后手工重跑同命令 PASS=3。真实生产缺陷（任何重建 spawner 镜像的正式发布都会命中） | 排练发现 #6 | ✅ 已修复 PR #42（F2）：smoke 有界就绪等待，默认 90s（`YX_SMOKE_SPAWNER_READY_TIMEOUT`），超时仍 FAIL |
| OOS-25 | release.sh 前置 compose 渲染校验与 deploy.sh 自动生成令牌（`YX_PLATFORM_CONFIG_TOKEN`/`YX_BROWSER_TOKEN`/`YX_BROWSER_PROXY_TOKEN`/`YX_BROWSER_PROOF_KEY`）顺序缺口：全新机器首次走 release.sh 必在前置失败。生产 .env 已齐不影响 0-3；挡住新机/灾备路径 | 排练发现 #7 | ✅ 已修复 PR #42（F3）：自动生成令牌缺失时临时占位补位渲染校验（占位值不写入 .env，零副作用），真实值仍由 deploy.sh 部署时生成 |
| OOS-26 | release.sh 备份前置要求预期卷存在，零卷冷环境必然拒绝——「没有备份底牌不部署」的正确失败方向；意味着首部署=deploy.sh、release.sh 适用已部署环境的再发布 | 排练发现 #8 | ✅ 已文档化 PR #42：README 写明适用范围（「已部署环境的再发布」，全新机器/灾备首次部署走 deploy.sh）；属设计边界文档化，非缺陷 |
| OOS-27 | deploy.sh 缺 `YX_DOCKER_CLI_BINARY` 跨架构开关（staging-up.sh 有；deploy.sh 无条件 cp 宿主机 docker 二进制）——跨架构验证机上 deploy.sh 构建 spawner 必败；生产 amd64 无影响 | 排练发现 #9 | ✅ 已修复 PR #42（F4）：deploy.sh 支持 `YX_DOCKER_CLI_BINARY` 显式指定目标架构静态 docker CLI |
| OOS-28 | deploy.sh 与 release.sh 的 `docker info 2>/dev/null \| grep -q runsc` 在 `set -euo pipefail` 下 SIGPIPE 竞态（grep -q 早退 → docker info 写 stdout 触发 SIGPIPE 141 → 管道失败）+ `2>/dev/null` 吞真实错误 → 发布在零状态变更前假失败「runsc 未注册」（VM 实测约 1/60，生产 amd64 同样存在） | 排练发现 #10 | ✅ 已修复 PR #42（F1）：`lib-runsc.sh` capture-first（先捕获完整输出再判定，无管道即无 SIGPIPE）+ rc 0/1/2 语义分离（daemon 失败与输出无 runsc 区分）+ 同类管道收口 |
| OOS-29 | `deploy/profiles/study-lite/README.md` 许可证段落称「当前镜像分发的是未修改的发布包」，与 `deploy/images/harness/Dockerfile` 在构建期对 `dsh-image-gen` bundle 打补丁（patch-image-gen.mjs/patch-image-host.mjs）的事实矛盾——镜像实际分发的是修改过的 bundle | PR #41 评审残余 P3 | 📥 文档事实错误，待小修 |
| OOS-30 | `scripts/check-supply-chain.mjs` 函数头注释与实现不符（注释称「同一次运行里两份独立安装逐字节一致」，实际一次安装+对照表比对）；`known-good-sha256.json` 缺失/缺键时自愈放行（首次生成即 pass、缺键不参与比对）的弱路径 | PR #41 评审残余 P3 | 📥 硬化建议，待小修 |
| OOS-31 | PR #40 合并后残余 P3 集合：① `deploy/cloud/staging-up.sh`（约 118 行）注释旧数字「91 键 = base compose 89 个插值」未同步（PR #40 引入 docker-api-proxy 后归类表实为 99 键，见 staging-env-write.py/README）；② `deploy/cloud/README.md`（约 507 行）「只允许 8 个镜像行」未含 docker-api-proxy（实际白名单 9 个镜像行，`YX_DOCKER_PROXY_IMAGE` 在列）；③ `services/docker-api-proxy/test/server.test.mjs` 新增 3 例的 `px.close()`/`combo.close()` 未放 finally（断言失败时句柄泄漏可致 node --test 挂起）；④ 可选：`deploy/cloud/test-write-release-manifest.sh` 接入 `scripts/check.mjs` EXTRA | PR #40 r3 复核评审残余 P3 | 📥 均不阻断，待小修（登记时已核对 main：四处现状均与描述一致） |
| OOS-32 | PR #43 r2 复核评审残余 P2/P3 集合（均非阻断）。P2：① `study-mock/server/scripts/pgparity/harness.mjs`（约 :212）仍无条件 `rmSync(workDir,{recursive:true,force:true})`——默认 `--work-dir` 为 `/tmp/pgparity-<ts>` 正常用法安全，但误传既有目录有递归删除风险，README 无 `--work-dir` 清空警告（r1 P2-5 只修了一半：DROP SCHEMA public 已改随机隔离 schema，public 标记行两次基线后存活）；建议限定 tmpdir 前缀/自建 mkdtemp 或要求显式开关；② references `search-limited` 探针注释称三篇种子文档均含「研学」不实（实际仅 1 篇命中，`q=研学&limit=1` 未发生截断，护栏在该场景恒真；评审独立用 `q=参考` 实测两侧 3→1 截断正常），建议探针改 `q=参考&limit=1` 并同步注释；③ PR 正文「跨租户 401/403」措辞不实：三条实为无效签名 401、垃圾 JWT 401、只读 scope 写 403（探针本身真实有效），跨租户隔离探针是 404（`err-cross-tenant-project` 等），应改述为「鉴权失败 401 / scope 越权 403 + 跨租户 404」。P3：PR 正文一处「31 个 :? 变量」应为 32（笔误）；`pgparity/README.md` 仍有「会被 DROP SCHEMA 清空」旧措辞与现状矛盾；`probes.mjs` 个别旧注释（`context-references` 仍写空集合形态）与 `context-reference-detail-seeded` 可补必须 200/non-empty 护栏；同库并发对拍无锁/无存活检测（README 已建议串行但未显式警告）；`--database-url` 仍出现在迁移/导入子进程 argv（主进程已支持 `PGPARITY_DATABASE_URL`，测试库合成口令风险低）；`catalog.mjs` 文件头 auth 类别列 `agent` 与统计类别不一致（注释装饰） | PR #43 r2 复核评审残余 P2/P3 | 📥 非阻断，待小修 |
| OOS-33 | 0-3 生产发布阻塞：生产实际位于新机 106.52.74.173（ubuntu），`/root/yx-workbench-cloud` 为 rsync 非 git 文件树（release.sh 的 build-provenance 前置要求 git 干净树+已推送提交，照搬会在前置被正确拒绝）；且生产当前镜像领先 main（spawner revision `4855ae4`=`fix/learning-page-proxy` 未并入 main；study-backend `learning-daily-4f94fac-amd64` 基于未并入 main 的 `task/learning-daily-report` +11 提交；gateway-front:wave3、study-press:ncnn-printpipe3、photo-deck:borders-20261222、web-proxy/browser:sec-20261219 均非 main 产物）；其他会话 2026-12-22 仍在生产并行部署（`/root/yx-releases` school-radar-*、radar-coverage-*）。旧机 211.159.186.39 仅 socat TCP relay，`/root/yx-workbench-cloud` 在旧机是旧副本，绝不能在旧机启动（双写风险） | 集成负责人 0-3 发布前只读盘点（2026-12-22） | ⛔ 阻塞：需先收敛生产领先分支进入 main（或另定发布基线）、确定生产 git 化构建方式并约定生产冻结窗口；本次零生产写操作，staging 排练成功不受影响 |

## 已解决销账

| # | 问题 | 解决 |
|---|---|---|
| ~~flaky replaceTenantToken~~ | stdin EPIPE 竞态 | ✅ PR #32 |
| ~~smoke 默认付费/计量闸各层缺陷~~ | 六轮评审修复 | ✅ PR #31 |
| ~~`--llm-chain` 孤儿 virtual key~~ | finally 吊销 | ✅ PR #31 返修 |

---
维护说明：每条解决后移入「已解决销账」保留追溯；决定不修的注明理由后关闭。本文件随批次四开工时提交入库。
