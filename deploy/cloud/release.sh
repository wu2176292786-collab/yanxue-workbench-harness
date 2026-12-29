#!/usr/bin/env bash
# release.sh —— 发布流程编排（工作包 1-2，docs/plans/2026-12-21-architecture-hardening.md 问题 4）。
#
# 在云服务器的仓库副本里执行（从仓库根用相对路径调用也可以，脚本内部会规范化）：
#
#   cd /root/yx-workbench-cloud/deploy/cloud
#   YX_OPERATOR=<你的名字> bash release.sh [--quick|--full-smoke|--no-smoke] [--llm-chain] [deploy.sh 的其他参数]
#
# 它是 deploy.sh 之上的发布收口：deploy.sh 管「怎么构建部署」，本脚本管「什么时候、
# 谁能发、发前留什么底、发完怎么记」。顺序固定：
#
#   1. 部署锁（最先拿，见下文「锁机制」）：同一时刻只允许一个发布，后到的被明确拒绝；
#   2. 前置检查（任何写操作之前，失败零副作用）：
#      - deploy.sh / .env / ops/backup.sh / smoke.sh 就位；
#      - 运行环境：Linux + root + docker 可达 + runsc 已注册（与 deploy.sh 硬失败面一致，
#        提前到备份之前拦下——backup 是重副作用，不该为「必败的部署」先跑一遍）；
#      - 构建种子 verify（sha256 清单）；
#      - build-provenance 门禁（干净 + 已推送；release-log.md / .release-lock 豁免
#        见该脚本头注）；
#      - A5 派生校验（write-release-manifest.sh --validate-only：开关真值/COMPOSE_PROFILES
#        一致性/密钥目录/镜像钉存在性——不写文件纯校验）；
#      - compose config 渲染（用本批次标签合成临时清单，校验插值/A5 门控能渲染出）；
#      - 备份盘空间底线（YX_RELEASE_BACKUP_MIN_FREE_KB，默认 2GiB——2026-12-08 根分区
#        写满导致 PG checkpoint 失败、平台中断的事故教训）；
#   3. 发布前备份：ops/backup.sh（语义论证见下文「发布备份与定时备份」）；
#      产物必须真实存在且含 manifest.json+SHA256SUMS，否则按备份失败中止；
#   4. bash deploy.sh（含其内部的一切构建、迁移、nftables）；
#   5. 冒烟：默认 smoke.sh --quick（栈健康 + 网关零费用接线验证 + 研学后端）；
#   6. 发布日志：docs/ops/release-log.md（提交号、镜像标签、操作人、时间、备份与
#      冒烟结果）——语义见下文「发布日志的诚实语义」。
#
# ── 冒烟的费用语义（PR #31 评审 P1 返修）──────────────────────────────────
#
# 默认冒烟零模型调用、零费用：网关链只做 key 签发/吊销/模型清单的接线验证
# （写 LiteLLM 数据库、不触上游）。「预留+结算计量证据」验证是 billing-gate
# 的职责（mock 装配零费用）——按设计独立运行，不在发布链里。
# --llm-chain 把真实上游探针（一次文本 + 一次 1024×1024 生图）追加进冒烟：
# 生产配置下这是真实计费调用，与仓库「测试不生图」红线直接相关，只能由
# 运维显式加这个开关，绝不默认。探针运行前 smoke.sh 会静态断言计量接线在场：
# 容器内经 python3 输出 JSON 结构化取值（不靠 echo 拼接/分隔符切分——帧错位
# 与 dash echo 转义在结构上不存在），严格单帧协议（stdout 必须恰好一行
# METERJSON: 帧，noise/多帧/伪造全部失败关闭）+ 8 秒取值看门狗超时；
# 宿主校验 URL 是 scheme http(s)+非空 host+端口可解析+无 query/fragment
# 且只含 ASCII 可见字符、token 非空且同字符集——比真实钩子的 strip 判定更强，
# Unicode 空白/零宽字符/夹心空白/尾随换行全部拒绝；断言不过立即非零退出，
# 付费请求零发出（release-selftest 场景 19 用本地观测端点做运行期零到达
# 断言，注入矩阵含 ASCII/Unicode 空白、帧错位分隔符、stdout 污染、挂起
# 与 locale 变体，不是文本检查）。
#
# ── 锁机制（内核级 flock，不靠文件存在、不怕崩溃）──────────────────────────
#
# 最初版本用 mkdir 目录锁 + 租约 TTL + 回收逻辑，selftest 实证两个无解缺陷：
#   1. rm holder + rmdir + mkdir 回收序列不是原子的——两个并发回收者可以先后
#      「rmdir 掉对方刚创建还没来得及写 holder 的空锁目录」，双双持锁
#      （release-selftest 场景 10 实证：两个发布竟然同时成功）；
#   2. TTL 回收本身是个权衡：租约过期但真实部署还没完成时，锁会被偷走。
# 纯 shell 无法消除这类竞态——只有内核原语可以。所以锁改用 flock：
#
#   - deploy/cloud/.release-lock 是一个持久锁文件（不是目录）；本脚本启动时
#     经 python3 fcntl.flock(LOCK_EX|LOCK_NB) 抢锁，拿到后 exec 重入自身，
#     锁 fd 随 exec 继承（os.set_inheritable），持有期 = 进程生命期；
#   - 崩溃恢复是内核语义：进程死亡（含 kill -9）→ fd 关闭 → 锁自动释放。
#     没有 TTL、没有 stale 回收、没有 PID 复用问题——这些概念在内核锁下都不存在；
#   - 锁文件内容（pid/操作人/开始时间）只是给人看的持有者信息，供拒绝消息
#     展示和人工排障，不参与持锁判定；
#   - 子进程（deploy.sh、docker build）继承同一 fd：主进程被杀但部署子进程
#     还活着时锁保持持有——这是想要的语义（工作确实还没完）；
#   - 发布 hung 住（进程活着但卡住）会无限期挡住后续发布——这是正确的互斥，
#     运维核实后 kill 掉 hung 进程即可，锁随进程死亡自动释放。
#
# 为什么用 python3 而不是 flock(1) 命令：flock 二进制是 util-linux，macOS 没有
#（selftest 要在本机跑）；python3 是部署链既有硬依赖（prepare-proof-env/
# backup/verify 都要它），fcntl.flock 在 macOS 与 Linux 语义一致。
#
# 锁文件与发布日志一样属运行时状态：build-provenance.sh 对这两条路径豁免
# 脏检查（见该脚本头注），否则「发布一次/崩溃一次 → 树脏 → 永远拒发」死锁。
# 锁文件内容只有 pid/操作人/时间戳，绝不含密钥。
#
# ── 发布日志的诚实语义（PR #31 评审 P2/P3 返修）───────────────────────────
#
# 前置检查通过后先落一条「结果 in_progress」记录，发布结束时把这同一条
# 改写为终态（success/failed/aborted）——一次正常发布在日志里仍然恰好一条，
# 但被 SIGKILL 的发布会留下永恒的 in_progress 行：这是唯一的真实证据，
# 比「什么都不记」诚实。in_progress 行的两个运维含义：
#   - 行龄很短 = 发布正在跑，正常；
#   - 行龄很长且对应进程已死 = 发布被杀死了。注意内核锁此时可能被孤儿
#     deploy 子进程继续持有（工作没做完锁不放），也可能已经释放；
#     部署本身可能半完成且无人冒烟——栈状态必须人工核实。
# 能被 shell 捕获的中断（ERR/EXIT/信号 trap 可达的路径）记 aborted；
# SIGKILL 不可捕获，in_progress 就是它的墓碑。
#
# ── 操作人审计（PR #31 评审 P2-6 返修）────────────────────────────────────
#
# 操作人取值 YX_OPERATOR > SUDO_USER > 系统登录用户，sanitize 掉空白、路径
# 分隔与竖线（| 是日志字段分隔符——不剥掉就能伪造字段，评审实测注入）。
# 锁文件与日志用的是同一个净化后的值（一致可对照）。
# 生产服务器是共享 root 登录：若最终操作人是 root/unknown，发布被拒绝
# （退出码 2）——「操作人 root」的审计记录等于没有审计。每次发布前显式
# YX_OPERATOR=<名字>，这是发布纪律的一部分。
#
# ── 发布备份与定时备份的语义关系 ────────────────────────────────────────────
#
# 发布前备份调用的就是 1-6 的 ops/backup.sh，语义相同（暖备份，含 PG dump、
# 全部数据卷、/etc/yx 密钥目录、manifest + SHA256SUMS）。它不替代每日定时备份，
# 理由：①定时备份抓的是「平时」的灾难恢复点，发布前备份抓的是「变更前一刻」
# 的回滚点——两者时间点语义不同，互为补充；②ops/README 一致性口径里写明
# 「要真正一致的冻结窗口需要先停写——这是发布流程（1-2）决策事项」：本脚本的
# 决策是不停写。实例在发布期间继续运行（deploy.sh 的重建只针对平台服务，租户
# 容器不动），暖备份的「截至读取时刻」语义对发布场景可接受——回滚到发布前
# 备份最多丢失发布窗口内的少量用户写入，这与定时备份的恢复粒度相同。
# 备份产物在 /root/yx-backups/release/（YX_RELEASE_BACKUP_OUTPUT_ROOT 可改），
# 与每日备份目录分开，互不挤占保留名额。
# 输出根经 --output-root 命令行参数传入（优先级最高，/etc/yx-backup.conf 无法
# 改道——评审 P2-2 实证：走环境变量会被配置文件覆盖，发布安全链被静默改道）。
# 退出码语义：1/2（失败）→ 发布中止；3（未配置异地目标）→ 如实警告、放行
#（现状与本机环境如此，不因此卡住发布）；4（partial_warnings，活跃卷读取中变更
# 是常态）→ 如实警告、放行并写进发布日志。
# 保留策略：默认保留最近 8 份（YX_RELEASE_BACKUP_PRUNE_KEEP 可改）——备份产物
# 在根分区，无限累积有写满磁盘的事故先例，「发布备份永不清理」不是可选项。
#
# ── 安全约定（secops 标准）────────────────────────────────────────────────
#
# - 全程 set +x：即使调用方开了跟踪，密钥也不会经本脚本进日志；
# - 锁文件与发布日志只含 pid/操作人/时间戳/提交号/镜像标签，不含密钥；
# - 临时清单文件 umask 077 + mktemp，用完即删（trap）；
# - 脚本任何一步失败：锁随进程退出由内核释放（绝不死锁）、日志照记，
#   绝不留「看起来像成功的沉默」。
#
# ── 测试接缝（selftest 用，正常发布不要设）────────────────────────────────
#
# YX_RELEASE_DEPLOY_SCRIPT / YX_RELEASE_BACKUP_SCRIPT / YX_RELEASE_SMOKE_SCRIPT
# 分别覆盖 deploy.sh / ops/backup.sh / smoke.sh 的路径。
# YX_RELEASE_SKIP_ENV_CHECK=1 跳过 Linux/root/runsc 运行环境检查——selftest 在
# macOS 非 root 环境跑编排逻辑时需要；生产绝不能设（绕过它的人本来就能直接
# 跑 deploy.sh，不构成提权，但别让它出现在生产习惯里）。
# YX_RELEASE_FLOCKED 是锁重入标记，不是开关——永远不要手工设它。
# 离线自测见 deploy/cloud/release-selftest.sh。
#
# 退出码：0 成功；1 前置检查/备份/部署/冒烟失败；2 用法错误（含操作人缺失）；3 锁被占用。

set +x
set -euo pipefail

# $0 规范化成绝对路径（PR #31 评审 P3-8）：python execvpe 重入时用原样 $0，
# 而那时 cwd 已经 cd 到 CLOUD_DIR——「bash deploy/cloud/release.sh」相对调用
# 会 exec 一个从此 cwd 看不存在的位置（rc 127）。先按调用时的 cwd 解析。
case "$0" in
  /*) SELF_PATH="$0" ;;
  *)  SELF_PATH="$(pwd)/$0" ;;
esac

CLOUD_DIR="$(cd "$(dirname "$SELF_PATH")" && pwd)"
REPO_ROOT="$(cd "$CLOUD_DIR/../.." && pwd)"
cd "$CLOUD_DIR"

fail() { echo "[release] FAIL: $*" >&2; exit 1; }
usage_fail() { echo "[release] FAIL: $*" >&2; exit 2; }
step() { echo; echo "==[release]== $*"; }
log()  { echo "[release] $*"; }

# ── 操作人解析（在拿锁之前：审计身份不合格就不算一次发布）──────────────────
OPERATOR_RAW="${YX_OPERATOR:-${SUDO_USER:-$(id -un 2>/dev/null || echo unknown)}}"
# sanitize：剥掉一切空白、路径分隔与竖线（竖线是日志字段分隔符——不剥就能
# 伪造字段，评审实测注入成功）；长度截 64。控制字符归在 [:space:] 覆盖不到时
# 由 [:cntrl:] 兜底。
OPERATOR="$(printf '%s' "$OPERATOR_RAW" | tr -d '[:space:]/|[:cntrl:]' | cut -c1-64)"
[ -n "$OPERATOR" ] || OPERATOR=unknown
HOST_SHORT="$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo unknown)"
HOST_SHORT="$(printf '%s' "$HOST_SHORT" | tr -d '[:space:]/|[:cntrl:]')"
# 共享 root 登录的生产机上「操作人 root」等于没有审计——拒绝发布，要求显式身份。
case "$OPERATOR" in
  root|unknown)
    usage_fail "操作人身份不可审计（解析结果 '$OPERATOR'）。生产是共享 root 登录：请显式 YX_OPERATOR=<你的名字> bash release.sh ——发布日志的意义就是能追到人"
    ;;
esac

LOCK_FILE="$CLOUD_DIR/.release-lock"
export YX_RELEASE_OPERATOR="$OPERATOR"

# ── 0. 部署锁（先于一切：拿锁失败时零副作用退出）──────────────────────────
# 第一遍运行（未持锁）：经 python3 fcntl 抢锁后 exec 重入自身；
# 重入后（YX_RELEASE_FLOCKED=1）跳过本段，锁 fd 已在进程里。
if [ "${YX_RELEASE_FLOCKED:-}" != "1" ]; then
  command -v python3 >/dev/null 2>&1 || {
    echo "[release] FAIL: python3 不存在——部署链（prepare-proof-env/backup）本来就硬依赖它" >&2
    exit 2
  }
  lock_rc=0
  python3 - "$LOCK_FILE" "$SELF_PATH" "$@" <<'PYEOF' || lock_rc=$?
import fcntl
import os
import sys
import time

lock_path, script = sys.argv[1], sys.argv[2]
args = sys.argv[3:]
# 持久锁文件（append 创建，永不删除——删除重建会引入 mkdir/rmdir 同类竞态）
fd = os.open(lock_path, os.O_RDWR | os.O_CREAT, 0o600)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except OSError:
    sys.exit(3)  # 锁被占用——调用方按退出码 3 打印持有者信息并拒绝
# 持有者信息（纯展示用途，不参与持锁判定）：写 pid/op/开始时间。
# op 用 bash 侧已净化并审计过的同一值（YX_RELEASE_OPERATOR）——锁文件与
# 发布日志的操作人一致可对照，且不含原始输入里的分隔符。
# exec 重入后 pid 不变（execvp 保 pid），写的就是最终持锁进程的 pid。
op = os.environ.get("YX_RELEASE_OPERATOR") or "unknown"
os.ftruncate(fd, 0)
os.write(fd, ("pid=%d\nop=%s\nstart=%d\n" % (os.getpid(), op, int(time.time()))).encode())
# PEP 446：python3.4+ 的 fd 默认不可继承，必须显式放开——否则 exec 后 fd 关闭、
# 锁在 exec 瞬间释放，整个机制失效。
os.set_inheritable(fd, True)
env = dict(os.environ)
env["YX_RELEASE_FLOCKED"] = "1"
os.execvpe("bash", ["bash", script] + args, env)
PYEOF
  # 注意（selftest 实证两个坑）：① python 抢锁失败 sys.exit(3) 时 set -e 会在
  # 到达任何后续处理之前就杀死本脚本——heredoc 行的 || lock_rc=$? 抑制 errexit；
  # ② 这里不能再写 lock_rc=$? ——「cmd || capture」整个列表恒成功，$? 永远是 0，
  # 会把捕获到的真实退出码重置掉（场景 4/5/6 全部 rc=0 的病根）。
  if [ "$lock_rc" = "3" ]; then
    holder_info="$(cat "$LOCK_FILE" 2>/dev/null | tr '\n' ' ' || echo '（读不到持有者信息）')"
    echo "[release] FAIL: 另一个发布正在进行——${holder_info}" >&2
    echo "[release] 持有者信息是锁文件的展示内容（可能是抢占瞬间的旧值），不是持锁判定。" >&2
    echo "[release] 排查：锁的实际持有者可能是上个发布遗留的孤儿部署子进程（deploy.sh/docker build 继承锁 fd）——" >&2
    echo "[release]   lsof $LOCK_FILE 或 fuser $LOCK_FILE 查真正持有 fd 的进程。" >&2
    echo "[release] 若对方是 hung 住的发布，核实后 kill 它：内核锁随最后一个持 fd 进程死亡自动释放。" >&2
    echo "[release] 若日志里有一行永不结束的 in_progress，那就是它的墓碑——栈状态需人工核实。" >&2
    exit 3
  fi
  # lock_rc=0：重入的发布流程成功结束（外层只是壳，跟着退出 0）；
  # 其余：重入的发布流程自身的失败码（1 前置/备份/部署/冒烟失败）——原样透传，
  # 外层不做任何额外处理（锁已随内层进程死亡释放，日志内层已写）。
  exit "$lock_rc"
fi

log "锁已持有（内核 flock，pid=$$）"

DEPLOY_SCRIPT="${YX_RELEASE_DEPLOY_SCRIPT:-$CLOUD_DIR/deploy.sh}"
BACKUP_SCRIPT="${YX_RELEASE_BACKUP_SCRIPT:-$CLOUD_DIR/ops/backup.sh}"
SMOKE_SCRIPT="${YX_RELEASE_SMOKE_SCRIPT:-$CLOUD_DIR/smoke.sh}"
BACKUP_OUTPUT_ROOT="${YX_RELEASE_BACKUP_OUTPUT_ROOT:-/root/yx-backups/release}"
BACKUP_PRUNE_KEEP="${YX_RELEASE_BACKUP_PRUNE_KEEP:-8}"
BACKUP_MIN_FREE_KB="${YX_RELEASE_BACKUP_MIN_FREE_KB:-2097152}"
LOG_FILE="$REPO_ROOT/docs/ops/release-log.md"

# smoke 模式：--quick（默认）/ --full-smoke / --no-smoke；--llm-chain 追加真实
# 上游探针（真实计费，见头注费用语义）；其余参数原样转发 deploy.sh
SMOKE_MODE="quick"
LLM_CHAIN=0
DEPLOY_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --full-smoke) SMOKE_MODE="full"; shift ;;
    --quick)      SMOKE_MODE="quick"; shift ;;
    --no-smoke)   SMOKE_MODE="off"; shift ;;
    --llm-chain)  LLM_CHAIN=1; shift ;;
    *)            DEPLOY_ARGS+=("$1"); shift ;;
  esac
done

NOW_UTC() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# ── 发布日志（前置通过后先落 in_progress，收尾改写为终态）─────────────────
LOG_OUTCOME="in_progress"
LOG_BACKUP="not_run"
LOG_SMOKE="not_run"
LOG_NOTE=""
LOG_FINALIZED=0
# 日志义务只从前置检查通过开始：前置失败 / 锁被拒的执行不是一次发布，
# 零副作用退出——不写日志（场景 11 实证：前置失败却写一条 aborted 噪音）。
LOG_ENABLED=0
PENDING_LINE=""

log_entry_line() {
  printf -- '- %s | 操作人 %s@%s | 提交 %s | 镜像 yx-*:%s | 备份 %s | 冒烟 %s | 结果 %s%s' \
    "$(NOW_UTC)" "$OPERATOR" "$HOST_SHORT" "${YX_REVISION:-unknown}" "${YX_TAG:-unknown}" \
    "$LOG_BACKUP" "$LOG_SMOKE" "$LOG_OUTCOME" "${LOG_NOTE:+ | 备注 $LOG_NOTE}"
}

write_log_replace_pending() {
  # 把 PENDING_LINE 原位改写为当前终态行；找不到（文件被人工动过）则追加。
  # 原子替换：tmp + mv 同目录。只写一次（trap 与正常路径不双写）。
  # 匹配完全交给 python 逐行精确比对——shell 侧的 grep -x 在 BSD grep 上对
  # 含全角字符的模式行有实测不匹配问题（selftest 场景 1b 双倍行病根），
  #  shell 预检形同虚设还误导分支，不保留。
  [ "$LOG_FINALIZED" = 1 ] && return 0
  LOG_FINALIZED=1
  local final_line tmp_log
  final_line="$(log_entry_line)"
  tmp_log="$(mktemp "$(dirname "$LOG_FILE")/.release-log.XXXXXX")"
  chmod 600 "$tmp_log"
  python3 - "$LOG_FILE" "$tmp_log" "$PENDING_LINE" "$final_line" <<'PYEOF'
import sys
src, dst, old, new = sys.argv[1:5]
try:
    with open(src, encoding="utf-8") as fh:
        lines = fh.readlines()
except OSError:
    lines = []
replaced = False
with open(dst, "w", encoding="utf-8") as out:
    for line in lines:
        if not replaced and line.rstrip("\n") == old:
            out.write(new + "\n")
            replaced = True
        else:
            out.write(line)
    if not replaced:
        out.write(new + "\n")
PYEOF
  mv -f "$tmp_log" "$LOG_FILE"
  chmod 644 "$LOG_FILE" 2>/dev/null || true
  log "发布日志已记录终态：${LOG_OUTCOME}（docs/ops/release-log.md）"
}

write_log_in_progress() {
  # 前置检查通过后立刻落「结果 in_progress」记录（语义见头注）。原子写。
  # 行尾带 pid 备注：①给运维 lsof/fuser 对照的线索；②让两次发布的 in_progress
  # 行必然逐字节不同——否则同一秒、同操作人、同提交的两行完全相同时，终态
  # 原位替换可能命中前一次被杀发布留下的墓碑（selftest 设计评审发现）。
  mkdir -p "$(dirname "$LOG_FILE")"
  [ -f "$LOG_FILE" ] || printf '# 发布日志\n\n由 deploy/cloud/release.sh 追加（工作包 1-2）。每行是一次发布执行：UTC 时间、操作人、提交号、批次镜像标签、备份与冒烟结果、成败。不成功的原因在「备注」。in_progress 行龄过长且进程已死 = 发布被杀死（SIGKILL 墓碑），栈状态需人工核实。格式说明见 deploy/cloud/README.md「发布流程」。\n\n' > "$LOG_FILE"
  LOG_NOTE="进行中（pid=$$）"
  PENDING_LINE="$(log_entry_line)"
  LOG_NOTE=""
  local tmp_log
  tmp_log="$(mktemp "$(dirname "$LOG_FILE")/.release-log.XXXXXX")"
  chmod 600 "$tmp_log"
  cat "$LOG_FILE" > "$tmp_log" 2>/dev/null || true
  printf '%s\n' "$PENDING_LINE" >> "$tmp_log"
  mv -f "$tmp_log" "$LOG_FILE"
  chmod 644 "$LOG_FILE" 2>/dev/null || true
}

on_exit() {
  # 任何退出路径：前置过了就记终态。锁不归 trap 管——内核 flock 随进程死亡
  # 自动释放，没有「忘放锁」这个失败模式。SIGKILL 到不了这里——in_progress
  # 行就是它的墓碑（设计如此，见头注）。
  rm -f "${TMP_MANIFEST:-}" 2>/dev/null || true
  rm -f "${TMP_ENV:-}" 2>/dev/null || true
  # 私有前置目录整体清理（P3-1）：占位 env/临时清单/渲染 stderr 都在里面。
  # 防御：只在变量非空、是目录、且 basename 带本脚本前缀时才 rm -rf
  #（rm -rf 变量注入是经典事故源；macOS 的 TMPDIR 在 /var/folders 下，
  #  不能靠 /tmp 前缀判断）。
  if [ -n "${TMP_PRIVATE_DIR:-}" ] && [ -d "$TMP_PRIVATE_DIR" ]; then
    case "$(basename "$TMP_PRIVATE_DIR")" in
      yx-release-precheck.*) rm -rf "$TMP_PRIVATE_DIR" 2>/dev/null || true ;;
    esac
  fi
  [ "$LOG_ENABLED" = 1 ] || return 0
  if [ "$LOG_OUTCOME" = "in_progress" ]; then
    LOG_OUTCOME="aborted"
    LOG_NOTE="${LOG_NOTE:-脚本中断（异常退出或信号）}"
  fi
  write_log_replace_pending || echo "[release] 警告：发布日志写入失败" >&2
}
trap on_exit EXIT
# 可捕获信号转成正常退出路径——TERM/INT/HUP 直接命中时 bash 默认不跑 EXIT
# trap，会把一次「可以记 aborted 的中断」变成「看起来像 SIGKILL 的无墓碑」。
# SIGKILL 无法捕获，它留下的 in_progress 才是墓碑语义的本意。
trap 'exit 1' TERM INT HUP

# ── 1. 前置检查（在任何写操作之前：失败零副作用）──────────────────────────
step "1/6 前置检查"

[ -f .env ] || fail ".env 不存在——先按 README 创建并填写部署配置"
[ -f "${DEPLOY_SCRIPT}" ] || fail "deploy.sh 不存在（${DEPLOY_SCRIPT}）"
[ -f "${BACKUP_SCRIPT}" ] || fail "备份脚本 ops/backup.sh 不存在（1-6 前置条件不满足）"
# 备份脚本不是空壳：真实调用前的静态确认
grep -q 'pg_dump' "${BACKUP_SCRIPT}" || fail "备份脚本内容异常（不含 pg_dump 逻辑），疑似错位文件"
[ -f "${SMOKE_SCRIPT}" ] || fail "冒烟脚本不存在（${SMOKE_SCRIPT}）——部署完才发现冒烟缺失是半发布，提前在这里拦下"
[ -f "$CLOUD_DIR/write-release-manifest.sh" ] || fail "write-release-manifest.sh 不存在"
log "deploy.sh / .env / ops/backup.sh / smoke.sh 就位"

# 运行环境（与 deploy.sh 硬失败面对齐，提前到备份之前）：
# Linux + root 是 deploy.sh 的第一道硬门槛；runsc 缺失会让 deploy 在已写
# /etc/yx、生成令牌之后失败（非零副作用）——全部提前到这里拦下。
if [ "${YX_RELEASE_SKIP_ENV_CHECK:-}" != "1" ]; then
  [ "$(uname -s)" = "Linux" ] || fail "发布只能在云服务器（Linux）上执行（deploy.sh 同口径）"
  [ "$(id -u)" -eq 0 ] || fail "发布需要 root（seccomp 安装 / nftables / 备份读取 docker 卷）"
  # capture-first 无 SIGPIPE 竞态；docker info 失败与「没有 runsc」分开报错
  #（2026-12-22 staging 排练发现 #10，见 lib-runsc.sh 头注）。
  # shellcheck source=deploy/cloud/lib-runsc.sh
  . "$CLOUD_DIR/lib-runsc.sh"
  check_runsc_registered || {
    rc=$?
    [ "$rc" = 1 ] && fail "docker 守护进程不可达（诊断见上方）"
    fail "runsc 未注册到 Docker（见 docs/deploy/spike-03-report.md）"
  }
  log "运行环境检查通过（Linux + root + docker + runsc）"
else
  log "注意：YX_RELEASE_SKIP_ENV_CHECK=1——跳过运行环境检查（仅限 selftest）"
fi

bash "$CLOUD_DIR/seeds/verify.sh" "$REPO_ROOT" >/dev/null \
  || fail "构建种子校验未通过（缺失或哈希不符），详见 seeds/verify.sh；已停止发布"
log "构建种子校验通过"

# build-provenance：与 deploy.sh 相同的调用形态（unset 防 stale、退出码单独捕获）。
# 这里先跑一遍做 fail-fast：compose 渲染是只读校验，但备份/部署都在其后，
# 门禁失败必须零副作用退出。deploy.sh 内部还会再跑一遍（单一事实源在它）。
unset YX_TAG YX_REVISION
if ! prov="$("$CLOUD_DIR/build-provenance.sh" "$REPO_ROOT")"; then
  fail "构建溯源检查未通过（脏工作树或未推送提交），已停止发布"
fi
eval "$prov"
log "构建溯源通过：${YX_REVISION}（批次标签 yx-*:${YX_TAG}）"

# A5 派生校验（validate-only 纯校验不写文件）：开关真值/COMPOSE_PROFILES 一致性/
# 密钥目录/镜像钉存在性。不在这里拦，非法配置会在备份完成后的 deploy.sh 里
# 才爆——「备份做完部署必败」是最浪费的失败形态（评审 P2-4）。
bash "$CLOUD_DIR/write-release-manifest.sh" --validate-only "$CLOUD_DIR" >/dev/null \
  || fail "A5 派生校验未通过（write-release-manifest.sh --validate-only，原因见上方 FAIL 行）；已停止发布"
log "A5 派生校验通过（开关/一致性/密钥目录/镜像钉）"

# 手工必填键静态扫描（2026-12-22 staging 排练发现 #7）：compose 变量分五类：
#   ① deploy.sh 会自动生成的令牌（见 AUTOGEN_VARS）——前置校验期用临时占位
#      env 文件补位（不触碰 .env，保持「前置检查零副作用」），deploy.sh 部署时
#      才会真实生成并追加；
#   ② 发布清单镜像变量（release-manifest.env，由 deploy.sh 每次部署重写）——
#      本批次的临时清单在下方合成；
#   ③ 窝在条件门内的变量（A5 门 A5_GATED_VARS、study-pg 门 STUDY_PG_GATED_VARS）——
#      总开关关闭时插值不触发，不是手工必填；激活态漏值由渲染兜底拦；
#   ④ 其余 :? 必填变量是手工运维配置（MANUAL_REQUIRED_VARS）——缺失时在这里
#      明确失败并给出可操作提示，而不是等 compose 渲染抛一串插值错误让运维自己猜。
# 全新机器首次部署走 deploy.sh（见 README「首次部署步骤」）；release.sh 的适用
# 范围是已部署环境的再发布（备份前置本就要求预期卷存在，见 README「发布流程」）。
# 名单归类之外仍漏网的变量由下面的 compose config 渲染兜底报错。
AUTOGEN_VARS="YX_PLATFORM_CONFIG_TOKEN YX_RADAR_INTERNAL_TOKEN YX_BROWSER_TOKEN YX_BROWSER_PROXY_TOKEN YX_BROWSER_PROOF_KEY"
# 名单允许前向兼容：YX_DOCKER_PROXY_IMAGE 由 PR #40（docker-api-proxy）引入，
# 本分支 compose 尚无该 :?，但合并后它必须归类为清单变量（否则存量生产 .env
# 不含镜像变量、前置扫描会误拦所有再发布）。
MANIFEST_VARS="YX_LITELLM_IMAGE YX_SPAWNER_IMAGE YX_RADAR_IMAGE YX_GATEWAY_FRONT_IMAGE YX_WEB_PROXY_IMAGE YX_BROWSER_IMAGE YX_STUDY_BACKEND_IMAGE YX_STUDY_PRESS_IMAGE YX_PHOTO_DECK_IMAGE YX_DOCKER_PROXY_IMAGE YX_A5_KEYDIR_BIND_SOURCE"
# A5 试点变量的 :? 全部窝在 ${YX_A5_PILOT_ON:+…} 条件门内（总开关默认不设，
# compose 插值不触发），不是 .env 手工必填。validate-only 覆盖的是开关真值/
# COMPOSE_PROFILES 一致性/密钥目录/镜像钉存在性，并不逐一查每个 A5 :? 变量
# 的取值——激活态漏值由下方真实 compose config 渲染兜底（失败关闭）。
# COMPOSE_PROFILES 同理（profile 门控的内部齿轮，.env 可不设）。
A5_GATED_VARS="COMPOSE_PROFILES YX_A5_BROWSER_PROOF_KEY YX_A5_DISPATCH_SECRET YX_A5_HOST_VIRTUAL_KEY_DIR YX_A5_INSTANCE_IMAGE_ID YX_A5_PILOT_INSTANCE_ID YX_A5_PILOT_TENANT_ID YX_A5_RENDERER_IMAGE YX_STUDENT_A5_BROWSER_PROOF_KEY YX_STUDENT_A5_PILOT_USER_ID"
# study-pg 变量的 :? 全部窝在 ${YX_STUDY_PG_ON:+…} 条件门内（总开关留空=关闭，
# 关闭时 compose 插值不触发），不是 .env 手工必填——与 A5 门同理但语义独立
# （工作包 2-1 PG 切换），单独成名单。激活态漏值由下方真实 compose config
# 渲染兜底（失败关闭）。
STUDY_PG_GATED_VARS="YX_STUDY_PG_PASSWORD"
# 显式手工必填名单（评审 P2-2）：五类名单互斥、并集覆盖 compose 全部 :? 变量，
# 由 scripts/check-release-env-contract.mjs 契约检查强制（进 CI）。下面扫描循环
# 本身的失败关闭语义不变——未归类的变量照样拦；这张名单让「拦的是该拦的」可测试。
MANUAL_REQUIRED_VARS="LITELLM_MASTER_KEY YX_DECK_INTERNAL_SECRET YX_LITELLM_PG_PASSWORD YX_REDIS_PASSWORD YX_SESSION_SECRET YX_SPAWNER_PG_PASSWORD YX_TENANT_TOKEN_SECRET"
missing_manual=""
placeholder_vars=""
for var in $(grep -oE '\$\{[A-Z0-9_]+:\?' docker-compose.yml 2>/dev/null | sed -E 's/^\$\{//; s/:\?$//' | sort -u); do
  if grep -q "^${var}=" .env 2>/dev/null; then
    continue
  fi
  case " $AUTOGEN_VARS " in *" $var "*) placeholder_vars="$placeholder_vars $var"; continue ;; esac
  case " $MANIFEST_VARS " in *" $var "*) continue ;; esac
  case " $A5_GATED_VARS " in *" $var "*) continue ;; esac
  case " $STUDY_PG_GATED_VARS " in *" $var "*) continue ;; esac
  missing_manual="$missing_manual $var"
done
if [ -n "$missing_manual" ]; then
  echo "[release] FAIL: .env 缺少手工必填配置（compose :? 必填，deploy.sh 不会自动生成）：" >&2
  for var in $missing_manual; do
    echo "    缺 ${var}——在 deploy/cloud/.env 里填写（对照 .env.example 同名项注释；生成随机密钥：openssl rand -hex 32）" >&2
  done
  fail ".env 手工必填项缺失（见上方逐条提示）——已停止发布"
fi

# compose config 渲染：用本批次标签合成临时清单做插值校验——不等 deploy.sh
# 构建半小时后才发现 .env 缺变量或 A5 半接线。临时清单的镜像行与 deploy.sh
# 写入的逐字相同（同一 YX_TAG/YX_LITELLM_IMAGE 取值域），bind 源用关闭态占位
#（激活态 bind 源校验已由上面的 validate-only 覆盖）。
# 自动生成令牌缺失时用临时占位 env 补位（私有 mktemp 目录 0700 + 文件显式
# chmod 600 + trap 即删，.env 本体零改动）：校验的是插值结构，占位值逐字节
# 无关；真实令牌由 deploy.sh 部署时生成追加。私有目录是纵深防御（评审 P3-1
# 低成本缓解）：即使文件权限被意外放宽，/tmp 其他用户也进不了 0700 父目录。
TMP_PRIVATE_DIR="$(mktemp -d -t yx-release-precheck.XXXXXX)"
chmod 700 "$TMP_PRIVATE_DIR"
TMP_ENV=""
if [ -n "$placeholder_vars" ]; then
  TMP_ENV="$TMP_PRIVATE_DIR/placeholder-env"
  touch "$TMP_ENV"
  chmod 600 "$TMP_ENV"
  # .env 可能不以换行结尾——先补一个换行再追加占位，防占位串进末行键值
  cat .env > "$TMP_ENV"
  printf '\n' >> "$TMP_ENV"
  for var in $placeholder_vars; do
    printf '%s=%s\n' "$var" "deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef" >> "$TMP_ENV"
  done
  log "  自动生成令牌缺失（${placeholder_vars# }）——临时占位补位渲染校验，真实值由 deploy.sh 部署时生成"
fi
ENV_FILE_FOR_RENDER="${TMP_ENV:-.env}"
TMP_MANIFEST="$TMP_PRIVATE_DIR/manifest"
touch "$TMP_MANIFEST"
chmod 600 "$TMP_MANIFEST"
cat > "$TMP_MANIFEST" <<EOF_MANIFEST
YX_LITELLM_IMAGE=${YX_LITELLM_IMAGE:-ghcr.io/berriai/litellm:main-stable}
YX_SPAWNER_IMAGE=yx-spawner:${YX_TAG}
YX_RADAR_IMAGE=yx-radar:${YX_TAG}
YX_GATEWAY_FRONT_IMAGE=yx-gateway-front:${YX_TAG}
YX_WEB_PROXY_IMAGE=yx-web-proxy:${YX_TAG}
YX_BROWSER_IMAGE=yx-browser:${YX_TAG}
YX_STUDY_BACKEND_IMAGE=yx-study-backend:${YX_TAG}
YX_STUDY_PRESS_IMAGE=yx-study-press:${YX_TAG}
YX_PHOTO_DECK_IMAGE=yx-photo-deck:${YX_TAG}
# 工作包 2-2：docker-api-proxy 是第九个构建镜像；缺这行 compose config
# 在存量生产 .env（不含该变量）上因 :? 必败（前置白做）。
YX_DOCKER_PROXY_IMAGE=yx-docker-api-proxy:${YX_TAG}
YX_A5_KEYDIR_BIND_SOURCE=./a5-vkey-placeholder
EOF_MANIFEST
compose_err="$TMP_PRIVATE_DIR/compose-err"
touch "$compose_err"
chmod 600 "$compose_err"
if docker compose -f docker-compose.yml --env-file "$ENV_FILE_FOR_RENDER" --env-file "$TMP_MANIFEST" \
     config -q 2>"$compose_err"; then
  log "compose config 渲染通过（单文件链 + 本批次镜像标签）"
else
  sed -e 's/^/    /' "$compose_err" | head -15 >&2 || true
  rm -f "$compose_err"
  echo "[release] 提示：若是缺少变量报错，对照 .env.example 在 deploy/cloud/.env 补齐；四个自动生成令牌与发布清单镜像变量不在此列（见上方日志）" >&2
  fail "compose config 渲染失败（见上方）；已停止发布"
fi
rm -f "$compose_err"
rm -f "${TMP_ENV:-}" 2>/dev/null || true
TMP_ENV=""

# 备份盘空间底线（评审二轮 P3-4 返修：失败关闭 + 零副作用前置）。
# 备份产物在根分区，2026-12-08 有写满 178G 根分区导致 PG checkpoint 失败、
# 平台中断的事故先例。底线默认 2GiB（YX_RELEASE_BACKUP_MIN_FREE_KB 可改）——
# 启发式兜底不是精确预算（真实产物大小取决于卷数据量），宁可早拦不可写满。
# 语义两条：①不在这里 mkdir 输出根——前置检查声明零副作用，创建目录是副作用，
# 输出根的创建本来就归 backup.sh（mkdir -p 产物目录时连带）；②空间读不到
# 按失败关闭——「读不到就放行」等于底线可被环境故障静默拆除。
# 测量路径用输出根的最近已存在祖先（输出根本身此时通常还不存在）。
df_probe="$BACKUP_OUTPUT_ROOT"
while [ ! -d "$df_probe" ] && [ "$df_probe" != "/" ]; do
  df_probe="$(dirname "$df_probe")"
done
if [ ! -d "$df_probe" ]; then
  fail "备份盘空间底线不可判定（${BACKUP_OUTPUT_ROOT} 没有任何已存在祖先目录）——失败关闭，不拿根分区赌"
fi
# || true 兜底（评审三轮 P3）：set -euo pipefail 下 df 自身非零退出会让赋值
# 直接 errexit——后果安全（失败关闭、零副作用）但没有任何 FAIL 诊断、日志
# 无记录，运维只能看到前置输出戛然而止。捕获后统一走下面的明确失败分支。
free_kb="$(df -Pk "$df_probe" 2>/dev/null | awk 'NR==2 {print $4}' || true)"
case "$free_kb" in
  ''|*[!0-9]*)
    fail "备份盘剩余空间读不到（df 对 ${df_probe} 无有效输出）——底线不可判定按失败关闭，不拿根分区赌"
    ;;
  *)
    if [ "$free_kb" -lt "$BACKUP_MIN_FREE_KB" ]; then
      fail "备份盘剩余空间不足底线（${free_kb}KB < ${BACKUP_MIN_FREE_KB}KB，测量于 ${df_probe}）——根分区写满有平台中断事故先例，先清理或调整 YX_BACKUP_OUTPUT_ROOT"
    fi
    log "备份盘空间底线通过（剩 $((free_kb / 1024))MB，底线 $((BACKUP_MIN_FREE_KB / 1024))MB，测量于 ${df_probe}）"
    ;;
esac

# 前置检查全部通过——从这一刻起这是一次发布执行：先落 in_progress 记录
#（被 SIGKILL 时的唯一墓碑，语义见头注），成败终态在退出时原位改写。
LOG_ENABLED=1
write_log_in_progress || echo "[release] 警告：in_progress 日志写入失败（继续发布，但被杀死后将无墓碑）" >&2

# ── 2. 发布前备份 ─────────────────────────────────────────────────────────
step "2/6 发布前备份（ops/backup.sh → ${BACKUP_OUTPUT_ROOT}，保留最近 ${BACKUP_PRUNE_KEEP} 份）"

backup_before=""
[ -d "$BACKUP_OUTPUT_ROOT" ] && backup_before="$(ls -1 "$BACKUP_OUTPUT_ROOT" 2>/dev/null | LC_ALL=C sort)"

# --output-root 走命令行（优先级最高，/etc/yx-backup.conf 无法改道，评审 P2-2）；
# --prune-keep 有界保留（评审 P2-3：--no-prune 无限累积有写满根分区风险）。
backup_rc=0
bash "$BACKUP_SCRIPT" --output-root "$BACKUP_OUTPUT_ROOT" --prune-keep "$BACKUP_PRUNE_KEEP" || backup_rc=$?
# || true 兜底（评审三轮 P3）：backup rc=0 却连输出根都没创建时 ls 非零，
# set -e 会把脚本直接杀死在 errexit 里——产物核验失败分支走不到，日志被
# EXIT trap 记成通用的 aborted/not_run 而不是如实的 invalid/failed。
# 捕获后空结果正常落入下面的产物核验失败分支。
backup_after="$(ls -1 "$BACKUP_OUTPUT_ROOT" 2>/dev/null | LC_ALL=C sort || true)"
BACKUP_DIR=""
for d in $backup_after; do
  found=0
  for b in $backup_before; do [ "$b" = "$d" ] && found=1; done
  [ "$found" = 0 ] && BACKUP_DIR="$d"
done

# 产物真实性核验（评审 P2-2 + 二轮 P3-5）：rc 0/3/4 只是脚本自述，发布链
# 要求新产物目录真实存在、manifest.json+SHA256SUMS 非空、且 manifest 是
# 可解析 JSON 并带必要字段（formatVersion/overallStatus/databases/volumes）
# ——空内容以外损坏的假产物同样按备份失败中止，日志「备份」字段如实写
# invalid 而不是先记 ok 再改 failed（二轮评审实证该字段误导）。
backup_artifact_ok=0
if [ -n "$BACKUP_DIR" ] \
   && [ -s "$BACKUP_OUTPUT_ROOT/$BACKUP_DIR/manifest.json" ] \
   && [ -s "$BACKUP_OUTPUT_ROOT/$BACKUP_DIR/SHA256SUMS" ] \
   && python3 - "$BACKUP_OUTPUT_ROOT/$BACKUP_DIR/manifest.json" >/dev/null 2>&1 <<'PYEOF'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as fh:
    m = json.load(fh)
# 顶层必须是对象（评审三轮 P3）：不做 isinstance 前置时，JSON 字符串靠子串、
# JSON 数组靠元素匹配都能蒙混通过「必要字段齐全」——它们根本不是 manifest。
if not isinstance(m, dict):
    sys.exit(1)
for key in ("formatVersion", "overallStatus", "databases", "volumes"):
    if key not in m:
        sys.exit(1)
sys.exit(0)
PYEOF
then
  backup_artifact_ok=1
  log "  备份产物核验通过：${BACKUP_OUTPUT_ROOT}/${BACKUP_DIR}（manifest 可解析且必要字段齐全）"
fi

case "$backup_rc" in
  0)
    LOG_BACKUP="ok${BACKUP_DIR:+($BACKUP_DIR)}"
    log "备份完成（含异地上传）"
    ;;
  3)
    LOG_BACKUP="ok-no-offsite${BACKUP_DIR:+($BACKUP_DIR)}"
    log "警告：备份完成但未配置异地目标（只有本机副本）——放行，发布日志如实记录"
    ;;
  4)
    LOG_BACKUP="partial-warnings${BACKUP_DIR:+($BACKUP_DIR)}"
    log "警告：备份不完整（partial_warnings，活跃卷读取中变更是常态）——放行，需人工核对产物"
    ;;
  *)
    LOG_OUTCOME="failed"
    LOG_NOTE="发布前备份失败（backup.sh 退出码 ${backup_rc}）"
    echo "[release] FAIL: 发布前备份失败（退出码 ${backup_rc}）——没有备份底牌不部署" >&2
    exit 1
    ;;
esac
if [ "$backup_artifact_ok" != "1" ]; then
  LOG_BACKUP="invalid"
  LOG_OUTCOME="failed"
  LOG_NOTE="备份产物核验失败（backup.sh rc=${backup_rc} 但新产物缺失或 manifest 不可解析/字段不齐）"
  echo "[release] FAIL: 备份产物核验失败——backup.sh 返回 rc=${backup_rc} 但 ${BACKUP_OUTPUT_ROOT} 里没有合格的新产物（目录/manifest 可解析/SHA256SUMS），按没有底牌处理，不部署" >&2
  exit 1
fi

# ── 3. 部署（deploy.sh 本体）──────────────────────────────────────────────
step "3/6 部署（bash deploy.sh ${DEPLOY_ARGS[*]:-}）"
# macOS bash 3.2 下 set -u 把空数组的 "${arr[@]}" 当 unbound——自测实证。
# ${arr[@]+...} 条件展开是兼容形态：空数组展开为零个参数，非空原样传递。
if bash "$DEPLOY_SCRIPT" ${DEPLOY_ARGS[@]+"${DEPLOY_ARGS[@]}"}; then
  log "deploy.sh 完成"
else
  deploy_rc=$?
  LOG_OUTCOME="failed"
  LOG_SMOKE="skipped(deploy-failed)"
  LOG_NOTE="deploy.sh 失败（退出码 ${deploy_rc}）"
  echo "[release] FAIL: deploy.sh 失败（退出码 ${deploy_rc}）——回滚路径：checkout 旧提交重跑 release.sh（README「按提交号回滚」），数据底牌在 ${BACKUP_OUTPUT_ROOT}/${BACKUP_DIR}" >&2
  exit 1
fi

# ── 4. 冒烟 ───────────────────────────────────────────────────────────────
step "4/6 冒烟"
smoke_rc=0
smoke_args=()
[ "$LLM_CHAIN" = "1" ] && smoke_args+=("--llm-chain")
case "$SMOKE_MODE" in
  off)
    LOG_SMOKE="skipped(--no-smoke)"
    log "  --no-smoke：跳过冒烟（操作人显式选择，发布日志如实记录）"
    ;;
  quick)
    if [ "$LLM_CHAIN" = "1" ]; then
      log "  smoke.sh --quick --llm-chain（含真实上游探针——真实计费，操作人显式选择）"
    else
      log "  smoke.sh --quick（栈健康 + 网关零费用接线验证 + 研学后端，零模型调用）"
    fi
    bash "$SMOKE_SCRIPT" --quick ${smoke_args[@]+"${smoke_args[@]}"} || smoke_rc=$?
    ;;
  full)
    if [ "$LLM_CHAIN" = "1" ]; then
      log "  smoke.sh 完整冒烟 + --llm-chain（注册→登录→实例→代理→隔离矩阵 + 真实上游探针）"
    else
      log "  smoke.sh 完整冒烟（注册→登录→实例→代理→隔离矩阵，零模型调用）"
    fi
    bash "$SMOKE_SCRIPT" ${smoke_args[@]+"${smoke_args[@]}"} || smoke_rc=$?
    ;;
esac

if [ "$SMOKE_MODE" != "off" ]; then
  smoke_desc="$SMOKE_MODE"
  [ "$LLM_CHAIN" = "1" ] && smoke_desc="${SMOKE_MODE}+llm-chain"
  if [ "$smoke_rc" = 0 ]; then
    LOG_SMOKE="pass(${smoke_desc})"
  else
    LOG_SMOKE="FAIL(${smoke_desc})"
    LOG_OUTCOME="failed"
    LOG_NOTE="部署完成但冒烟失败——栈状态需人工核实（回滚或修栈），备份在 ${BACKUP_OUTPUT_ROOT}/${BACKUP_DIR:-?}"
    echo "[release] FAIL: 冒烟未通过——发布不算成功，备份与日志已留底" >&2
    exit 1
  fi
fi

# ── 5. 收尾 ───────────────────────────────────────────────────────────────
step "5/6 收尾"
LOG_OUTCOME="success"
write_log_replace_pending

step "6/6 完成"
log "发布成功：提交 ${YX_REVISION} 镜像 yx-*:${YX_TAG} 操作人 ${OPERATOR}"
log "发布日志：docs/ops/release-log.md（服务器本地 append-only；不进构建、豁免脏检查）"
exit 0
