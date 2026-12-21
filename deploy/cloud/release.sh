#!/usr/bin/env bash
# release.sh —— 发布流程编排（工作包 1-2，docs/plans/2026-12-21-architecture-hardening.md 问题 4）。
#
# 在云服务器的仓库副本里执行：
#
#   cd /root/yx-workbench-cloud/deploy/cloud
#   bash release.sh [--mock] [--quick|--full-smoke|--no-smoke] [deploy.sh 的其他参数]
#
# 它是 deploy.sh 之上的发布收口：deploy.sh 管「怎么构建部署」，本脚本管「什么时候、
# 谁能发、发前留什么底、发完怎么记」。顺序固定：
#
#   1. 部署锁（最先拿，见下文「锁机制」）：同一时刻只允许一个发布，后到的被明确拒绝；
#   2. 前置检查（任何写操作之前，失败零副作用）：
#      - deploy.sh / .env / ops/backup.sh 就位；
#      - 构建种子 verify（sha256 清单）；
#      - build-provenance 门禁（干净 + 已推送；release-log.md / .release-lock 豁免
#        见该脚本头注）；
#      - compose config 渲染（用本批次标签合成临时清单，校验插值/A5 门控能渲染出）；
#   3. 发布前备份：ops/backup.sh（语义论证见下文「发布备份与定时备份」）；
#   4. bash deploy.sh（含其内部的一切构建、迁移、nftables）；
#   5. 冒烟：默认 smoke.sh --quick（栈健康 + 网关链 + 研学后端，mock 上游零费用）；
#   6. 发布日志：docs/ops/release-log.md 追加一条（提交号、镜像标签、操作人、
#      时间、备份与冒烟结果），无论成败都记。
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
# 退出码语义：1/2（失败）→ 发布中止；3（未配置异地目标）→ 如实警告、放行
#（现状与本机环境如此，不因此卡住发布）；4（partial_warnings，活跃卷读取中变更
# 是常态）→ 如实警告、放行并写进发布日志。
#
# ── 安全约定（secops 标准）────────────────────────────────────────────────
#
# - 全程 set +x：即使调用方开了跟踪，密钥也不会经本脚本进日志；
# - 锁文件与发布日志只含 pid/操作人/时间戳/提交号/镜像标签，不含密钥；
# - 操作人取值 YX_OPERATOR > 系统登录用户，sanitize 掉空白与路径分隔防日志注入；
# - 临时清单文件 umask 077 + mktemp，用完即删（trap）；
# - 脚本任何一步失败：锁随进程退出由内核释放（绝不死锁）、日志照记，
#   绝不留「看起来像成功的沉默」。
#
# ── 测试接缝（selftest 用，正常发布不要设）────────────────────────────────
#
# YX_RELEASE_DEPLOY_SCRIPT / YX_RELEASE_BACKUP_SCRIPT / YX_RELEASE_SMOKE_SCRIPT
# 分别覆盖 deploy.sh / ops/backup.sh / smoke.sh 的路径。离线自测见
# deploy/cloud/release-selftest.sh。
#
# 退出码：0 成功；1 前置检查/备份/部署/冒烟失败；2 用法错误；3 锁被占用。

set +x
set -euo pipefail

CLOUD_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$CLOUD_DIR/../.." && pwd)"
cd "$CLOUD_DIR"

fail() { echo "[release] FAIL: $*" >&2; exit 1; }
step() { echo; echo "==[release]== $*"; }
log()  { echo "[release] $*"; }

LOCK_FILE="$CLOUD_DIR/.release-lock"

# ── 0. 部署锁（先于一切：拿锁失败时零副作用退出）──────────────────────────
# 第一遍运行（未持锁）：经 python3 fcntl 抢锁后 exec 重入自身；
# 重入后（YX_RELEASE_FLOCKED=1）跳过本段，锁 fd 已在进程里。
if [ "${YX_RELEASE_FLOCKED:-}" != "1" ]; then
  command -v python3 >/dev/null 2>&1 || {
    echo "[release] FAIL: python3 不存在——部署链（prepare-proof-env/backup）本来就硬依赖它" >&2
    exit 2
  }
  lock_rc=0
  python3 - "$LOCK_FILE" "$0" "$@" <<'PYEOF' || lock_rc=$?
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
# exec 重入后 pid 不变（execvp 保 pid），写的就是最终持锁进程的 pid。
op = os.environ.get("YX_OPERATOR") or os.environ.get("USER") or "unknown"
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
    echo "[release] 等对方完成；若确认对方进程已死但锁未释放（内核锁随进程死亡自动释放，理论上不可能），人工核实" >&2
    exit 3
  fi
  # lock_rc=0：重入的发布流程成功结束（外层只是壳，跟着退出 0）；
  # 其余：重入的发布流程自身的失败码（1 前置/备份/部署/冒烟失败）——原样透传，
  # 外层不做任何额外处理（锁已随内层进程死亡释放，日志内层已写）。
  exit "$lock_rc"
fi

log "锁已持有（内核 flock，pid=$$）"

OPERATOR_RAW="${YX_OPERATOR:-$(id -un 2>/dev/null || echo unknown)}"
# 操作人只用于日志展示：剥掉一切空白与路径分隔，防日志注入/格式破坏
OPERATOR="$(printf '%s' "$OPERATOR_RAW" | tr -d '[:space:]/' | cut -c1-64)"
[ -n "$OPERATOR" ] || OPERATOR=unknown
HOST_SHORT="$(hostname -s 2>/dev/null || hostname 2>/dev/null || echo unknown)"
HOST_SHORT="$(printf '%s' "$HOST_SHORT" | tr -d '[:space:]/')"

DEPLOY_SCRIPT="${YX_RELEASE_DEPLOY_SCRIPT:-$CLOUD_DIR/deploy.sh}"
BACKUP_SCRIPT="${YX_RELEASE_BACKUP_SCRIPT:-$CLOUD_DIR/ops/backup.sh}"
SMOKE_SCRIPT="${YX_RELEASE_SMOKE_SCRIPT:-$CLOUD_DIR/smoke.sh}"
BACKUP_OUTPUT_ROOT="${YX_RELEASE_BACKUP_OUTPUT_ROOT:-/root/yx-backups/release}"
LOG_FILE="$REPO_ROOT/docs/ops/release-log.md"

# smoke 模式：--quick（默认）/ --full-smoke / --no-smoke；其余参数原样转发 deploy.sh
SMOKE_MODE="quick"
DEPLOY_ARGS=()
while [ $# -gt 0 ]; do
  case "$1" in
    --full-smoke) SMOKE_MODE="full"; shift ;;
    --quick)      SMOKE_MODE="quick"; shift ;;
    --no-smoke)   SMOKE_MODE="off"; shift ;;
    *)            DEPLOY_ARGS+=("$1"); shift ;;
  esac
done

NOW_UTC() { date -u +%Y-%m-%dT%H:%M:%SZ; }

# ── 发布日志（append-only；成败都记）─────────────────────────────────────
LOG_OUTCOME="in_progress"
LOG_BACKUP="not_run"
LOG_SMOKE="not_run"
LOG_NOTE=""
LOG_FINALIZED=0
# 日志义务只从前置检查通过开始：前置失败 / 锁被拒的执行不是一次发布，
# 零副作用退出——不写日志（场景 11 实证：前置失败却写一条 aborted 噪音）。
LOG_ENABLED=0

append_release_log() {
  # 只写一次（trap 与正常路径不双写）。原子替换：tmp + mv 同目录。
  [ "$LOG_FINALIZED" = 1 ] && return 0
  LOG_FINALIZED=1
  mkdir -p "$(dirname "$LOG_FILE")"
  [ -f "$LOG_FILE" ] || printf '# 发布日志\n\n由 deploy/cloud/release.sh 追加（工作包 1-2）。每行是一次发布执行：UTC 时间、操作人、提交号、批次镜像标签、备份与冒烟结果、成败。不成功的原因在「备注」。格式说明见 deploy/cloud/README.md「发布流程」。\n\n' > "$LOG_FILE"
  local entry
  entry="- $(NOW_UTC) | 操作人 ${OPERATOR}@${HOST_SHORT} | 提交 ${YX_REVISION:-unknown} | 镜像 yx-*:${YX_TAG:-unknown} | 备份 ${LOG_BACKUP} | 冒烟 ${LOG_SMOKE} | 结果 ${LOG_OUTCOME}${LOG_NOTE:+ | 备注 ${LOG_NOTE}}"
  local tmp_log
  tmp_log="$(mktemp "$(dirname "$LOG_FILE")/.release-log.XXXXXX")"
  chmod 600 "$tmp_log"
  cat "$LOG_FILE" > "$tmp_log" 2>/dev/null || true
  printf '%s\n' "$entry" >> "$tmp_log"
  mv -f "$tmp_log" "$LOG_FILE"
  chmod 644 "$LOG_FILE" 2>/dev/null || true
  log "发布日志已追加：${LOG_OUTCOME}（docs/ops/release-log.md）"
}

on_exit() {
  # 任何退出路径：前置过了就记日志。锁不归 trap 管——内核 flock 随进程死亡
  # 自动释放，没有「忘放锁」这个失败模式。
  rm -f "${TMP_MANIFEST:-}" 2>/dev/null || true
  [ "$LOG_ENABLED" = 1 ] || return 0
  if [ "$LOG_OUTCOME" = "in_progress" ]; then
    LOG_OUTCOME="aborted"
    LOG_NOTE="${LOG_NOTE:-脚本中断（异常退出或信号）}"
  fi
  append_release_log || echo "[release] 警告：发布日志写入失败" >&2
}
trap on_exit EXIT

# ── 1. 前置检查（在任何写操作之前：失败零副作用）──────────────────────────
step "1/6 前置检查"

[ -f .env ] || fail ".env 不存在——先按 README 创建并填写部署配置"
[ -f "${DEPLOY_SCRIPT}" ] || fail "deploy.sh 不存在（${DEPLOY_SCRIPT}）"
[ -f "${BACKUP_SCRIPT}" ] || fail "备份脚本 ops/backup.sh 不存在（1-6 前置条件不满足）"
# 备份脚本不是空壳：真实调用前的静态确认
grep -q 'pg_dump' "${BACKUP_SCRIPT}" || fail "备份脚本内容异常（不含 pg_dump 逻辑），疑似错位文件"
log "deploy.sh / .env / ops/backup.sh 就位"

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

# compose config 渲染：用本批次标签合成临时清单做插值校验——不等 deploy.sh
# 构建半小时后才发现 .env 缺变量或 A5 半接线。临时清单的镜像行与 deploy.sh
# 写入的逐字相同（同一 YX_TAG/YX_LITELLM_IMAGE 取值域），bind 源用关闭态占位
# （激活态的 bind 源校验由 write-release-manifest.sh 在 deploy.sh 内做）。
TMP_MANIFEST="$(mktemp -t yx-release-manifest.XXXXXX)"
chmod 600 "$TMP_MANIFEST"
cat > "$TMP_MANIFEST" <<EOF_MANIFEST
YX_LITELLM_IMAGE=${YX_LITELLM_IMAGE:-ghcr.io/berriai/litellm:main-stable}
YX_SPAWNER_IMAGE=yx-spawner:${YX_TAG}
YX_GATEWAY_FRONT_IMAGE=yx-gateway-front:${YX_TAG}
YX_WEB_PROXY_IMAGE=yx-web-proxy:${YX_TAG}
YX_BROWSER_IMAGE=yx-browser:${YX_TAG}
YX_STUDY_BACKEND_IMAGE=yx-study-backend:${YX_TAG}
YX_STUDY_PRESS_IMAGE=yx-study-press:${YX_TAG}
YX_PHOTO_DECK_IMAGE=yx-photo-deck:${YX_TAG}
YX_A5_KEYDIR_BIND_SOURCE=./a5-vkey-placeholder
EOF_MANIFEST
compose_err="$(mktemp -t yx-release-compose.XXXXXX)"
chmod 600 "$compose_err"
if docker compose -f docker-compose.yml --env-file .env --env-file "$TMP_MANIFEST" \
     config -q 2>"$compose_err"; then
  log "compose config 渲染通过（单文件链 + 本批次镜像标签）"
else
  sed -e 's/^/    /' "$compose_err" | head -15 >&2 || true
  rm -f "$compose_err"
  fail "compose config 渲染失败（见上方）；已停止发布"
fi
rm -f "$compose_err"
# 前置检查全部通过——从这一刻起这是一次发布执行，成败都要进发布日志。
LOG_ENABLED=1

# ── 2. 发布前备份 ─────────────────────────────────────────────────────────
step "2/6 发布前备份（ops/backup.sh → ${BACKUP_OUTPUT_ROOT}）"

backup_before=""
[ -d "$BACKUP_OUTPUT_ROOT" ] && backup_before="$(ls -1 "$BACKUP_OUTPUT_ROOT" 2>/dev/null | LC_ALL=C sort)"
mkdir -p "$BACKUP_OUTPUT_ROOT" 2>/dev/null || true
chmod 700 "$BACKUP_OUTPUT_ROOT" 2>/dev/null || true

backup_rc=0
YX_BACKUP_OUTPUT_ROOT="$BACKUP_OUTPUT_ROOT" bash "$BACKUP_SCRIPT" --no-prune || backup_rc=$?
backup_after="$(ls -1 "$BACKUP_OUTPUT_ROOT" 2>/dev/null | LC_ALL=C sort)"
BACKUP_DIR=""
for d in $backup_after; do
  found=0
  for b in $backup_before; do [ "$b" = "$d" ] && found=1; done
  [ "$found" = 0 ] && BACKUP_DIR="$d"
done
if [ -n "$BACKUP_DIR" ]; then
  log "  备份产物：${BACKUP_OUTPUT_ROOT}/${BACKUP_DIR}"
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
case "$SMOKE_MODE" in
  off)
    LOG_SMOKE="skipped(--no-smoke)"
    log "  --no-smoke：跳过冒烟（操作人显式选择，发布日志如实记录）"
    ;;
  quick)
    log "  smoke.sh --quick（栈健康 + 网关链 + 研学后端；mock 上游零费用）"
    bash "$SMOKE_SCRIPT" --quick || smoke_rc=$?
    ;;
  full)
    log "  smoke.sh 完整冒烟（注册→登录→实例→代理→隔离矩阵）"
    bash "$SMOKE_SCRIPT" || smoke_rc=$?
    ;;
esac

if [ "$SMOKE_MODE" != "off" ]; then
  if [ "$smoke_rc" = 0 ]; then
    LOG_SMOKE="pass(${SMOKE_MODE})"
  else
    LOG_SMOKE="FAIL(${SMOKE_MODE})"
    LOG_OUTCOME="failed"
    LOG_NOTE="部署完成但冒烟失败——栈状态需人工核实（回滚或修栈），备份在 ${BACKUP_OUTPUT_ROOT}/${BACKUP_DIR:-?}"
    echo "[release] FAIL: 冒烟未通过——发布不算成功，备份与日志已留底" >&2
    exit 1
  fi
fi

# ── 5. 收尾 ───────────────────────────────────────────────────────────────
step "5/6 收尾"
LOG_OUTCOME="success"
append_release_log

step "6/6 完成"
log "发布成功：提交 ${YX_REVISION} 镜像 yx-*:${YX_TAG} 操作人 ${OPERATOR}"
log "发布日志：docs/ops/release-log.md（服务器本地 append-only；不进构建、豁免脏检查）"
exit 0
