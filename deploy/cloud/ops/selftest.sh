#!/usr/bin/env bash
# selftest.sh — 「备份 → 恢复校验」闭环的本地演示
#
# 全部使用合成数据，不含任何真实密钥，不连接生产、不产生费用。
# 流程：
#   1. 起两个临时 PostgreSQL 容器（模拟 spawner-pg / litellm-pg），灌入合成表；
#   2. 造一个 docker 卷（模拟租户卷）+ 两个宿主机目录（模拟命名卷 / /etc/yx）；
#   3. 跑 backup.sh，断言产物齐全（导出、卷归档、etc-yx 归档、manifest、SHA256SUMS）；
#   4. 跑 restore-verify.sh，断言通过；
#   5. 负例：未配置异地目标时脚本必须如实提示且退出码为 3；
#   6. 负例：篡改一个产物文件后 restore-verify.sh 必须失败；
#   7. 清理全部临时容器/卷/目录。
#
# 用法: bash selftest.sh [--keep]     # --keep 保留演示目录供人工查看
#
# shellcheck shell=bash
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
KEEP=0
[ "${1:-}" = "--keep" ] && KEEP=1

log() { printf '[selftest] %s\n' "$*"; }
fail() { printf '[selftest FAIL] %s\n' "$*" >&2; FAILURES=$((FAILURES + 1)); }
FAILURES=0

missing=""
for c in docker python3 jq; do
  command -v "$c" >/dev/null 2>&1 || missing="$missing $c"
done
[ -n "$missing" ] && { echo "缺少依赖:$missing" >&2; exit 2; }
docker info >/dev/null 2>&1 || { echo "docker 守护进程不可达" >&2; exit 2; }

# postgres 镜像（与生产同系列）。本地没有时尝试拉取，拉不到就如实失败。
PG_IMAGE=${YX_SELFTEST_PG_IMAGE:-postgres:17-bookworm}
if ! docker image inspect "$PG_IMAGE" >/dev/null 2>&1; then
  log "本地没有 $PG_IMAGE，尝试拉取..."
  docker pull "$PG_IMAGE" >/dev/null 2>&1 || { echo "无法拉取 $PG_IMAGE" >&2; exit 2; }
fi

WORK=$(mktemp -d /tmp/yx-backup-selftest.XXXXXX)
chmod 700 "$WORK"
RUN="yx-bksf-$(python3 -c 'import secrets; print(secrets.token_hex(3))')"
PG1="$RUN-pg1"
PG2="$RUN-pg2"
DVOL="$RUN-tenantvol"

# 临时容器的合成口令：仅存在于本进程内存与短命容器内，容器销毁即失效。
# 值每次运行随机生成，不写死。
TMP_PG_PW=$(python3 -c 'import secrets; print(secrets.token_hex(16))')

cleanup() {
  docker rm -f "$PG1" "$PG2" >/dev/null 2>&1
  docker volume rm "$DVOL" >/dev/null 2>&1
  [ "$KEEP" = 1 ] || rm -rf "$WORK"
}
trap cleanup EXIT

log "演示目录: $WORK（合成数据，无任何真实密钥）"

# ── 1. 临时数据库 ───────────────────────────────────────────────────────
for pg in "$PG1" "$PG2"; do
  docker run -d --name "$pg" -e "POSTGRES_PASSWORD=$TMP_PG_PW" "$PG_IMAGE" >/dev/null
done
unset TMP_PG_PW
ready=0
for i in $(seq 1 30); do
  if docker exec "$PG1" pg_isready -U postgres >/dev/null 2>&1 && \
     docker exec "$PG2" pg_isready -U postgres >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
[ "$ready" = 1 ] || { echo "临时数据库 60 秒内未就绪" >&2; exit 2; }

# 合成数据：spawner 侧 3 行用户；litellm 侧 5 行账本
docker exec -i "$PG1" psql -U postgres >/dev/null <<'SQL'
CREATE TABLE users (id serial primary key, username text);
INSERT INTO users (username) VALUES ('synthetic-alice'), ('synthetic-bob'), ('synthetic-carol');
CREATE TABLE invites (code text);
INSERT INTO invites VALUES ('SYNTH-0001');
SQL
docker exec -i "$PG2" psql -U postgres >/dev/null <<'SQL'
CREATE TABLE "LiteLLM_VerificationToken" (token text, spend numeric);
INSERT INTO "LiteLLM_VerificationToken" SELECT 'synthetic-key-' || g, 0 FROM generate_series(1,5) g;
CREATE TABLE "LiteLLM_SpendLogs" (id serial primary key);
INSERT INTO "LiteLLM_SpendLogs" DEFAULT VALUES;
SQL
log "临时数据库就绪（合成数据）"

# ── 2. 合成卷与密钥目录 ─────────────────────────────────────────────────
docker volume create "$DVOL" >/dev/null
docker run --rm -v "$DVOL:/vol" --entrypoint sh "$PG_IMAGE" -c \
  'mkdir -p /vol/dsh-home/run && printf synthetic > /vol/dsh-home/run/launch-token && printf synthetic > /vol/README' >/dev/null

VOLDIR="$WORK/fake-volume-study-data"
mkdir -p "$VOLDIR/projects"
printf 'synthetic-jsonl-row\n' > "$VOLDIR/projects/planning.jsonl"

ETCDIR="$WORK/fake-etc-yx"
mkdir -p "$ETCDIR/agent-config"
printf 'synthetic-not-a-real-key\n' > "$ETCDIR/provider-upstream.env"
printf '{}\n' > "$ETCDIR/agent-config/catalog.json"
chmod 600 "$ETCDIR/provider-upstream.env"
log "合成卷与密钥目录就绪"

# ── 3. 备份 ─────────────────────────────────────────────────────────────
OUTROOT="$WORK/backups"
YX_BACKUP_OUTPUT_ROOT="$OUTROOT" \
YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
YX_BACKUP_VOLUMES="$DVOL $VOLDIR" \
YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
YX_BACKUP_REMOTE="" \
YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
bash "$HERE/backup.sh" --no-prune > "$WORK/backup.log" 2> "$WORK/backup.err"
rc=$?

# 未配置异地目标必须退出码 3，且错误输出里有如实警告
if [ "$rc" != "3" ]; then
  fail "未配置异地目标时退出码应为 3，实际 $rc（备份日志: $WORK/backup.log / backup.err）"
else
  log "备份完成，退出码 3（未配置异地目标的如实提示码）——符合预期"
fi
if ! grep -q '未配置异地目标' "$WORK/backup.err"; then
  fail "备份未如实输出「未配置异地目标」警告"
else
  log "警告输出检查通过：未配置异地目标时已如实提示"
fi

DEST=$(ls -d "$OUTROOT"/2*/ 2>/dev/null | head -1)
[ -n "$DEST" ] || { fail "没有找到产物目录"; echo "selftest 失败" >&2; exit 1; }
DEST=${DEST%/}
log "产物目录: $DEST"

for f in pg-spawner.dump pg-litellm.dump pg-spawner.counts.txt pg-litellm.counts.txt \
         "vol-$DVOL.tar.gz" etc-yx.tar.gz manifest.json SHA256SUMS; do
  [ -f "$DEST/$f" ] || fail "产物缺少: $f"
done
# 租户卷归档（宿主机路径形式）
safe=$(printf '%s' "$VOLDIR" | sed 's#[^a-zA-Z0-9_.-]#_#g')
[ -f "$DEST/vol-$safe.tar.gz" ] || fail "产物缺少宿主机路径卷归档: vol-$safe.tar.gz"

# manifest 必须记录 offsite not_configured
offsite=$(jq -r '.offsite.status' "$DEST/manifest.json" 2>/dev/null)
[ "$offsite" = "not_configured" ] || fail "manifest offsite.status 应为 not_configured，实际: $offsite"
[ "$(jq '.volumes | length' "$DEST/manifest.json")" -ge 2 ] || fail "manifest 卷条目少于 2"
grep -q 'synthetic' "$WORK/backup.log" "$WORK/backup.err" 2>/dev/null && fail "备份日志泄露了文件内容（synthetic 字样出现在日志中）"

# ── 4. 恢复校验 ─────────────────────────────────────────────────────────
bash "$HERE/restore-verify.sh" "$DEST" --pg-image "$PG_IMAGE" > "$WORK/verify.log" 2> "$WORK/verify.err"
rc=$?
if [ "$rc" != "0" ]; then
  fail "恢复校验应通过，实际退出码 $rc"
  sed 's/^/  verify: /' "$WORK/verify.err" | head -10 >&2
else
  log "恢复校验通过（行数比对一致）"
fi
grep -q '行数与备份时刻全部一致' "$WORK/verify.log" || fail "恢复校验日志缺少行数一致性结论"

# 数据库内容抽查：spawner 库应有 users=3（经 counts 文件核对，不打印内容；
# 行数清单里标识符不带引号）
grep -q '^public.users|3$' "$DEST/pg-spawner.counts.txt" || fail "spawner 库行数清单缺少 public.users|3"
grep -q '^public.LiteLLM_VerificationToken|5$' "$DEST/pg-litellm.counts.txt" || fail "litellm 库行数清单缺少 VerificationToken|5"

# ── 5. 负例：篡改检测 ───────────────────────────────────────────────────
cp -r "$DEST" "$WORK/tampered"
printf 'tampered-byte' >> "$WORK/tampered/pg-spawner.dump"
# SHA256SUMS 不含自身/manifest，篡改 dump 必然被校验和发现
if bash "$HERE/restore-verify.sh" "$WORK/tampered" --pg-image "$PG_IMAGE" > /dev/null 2>&1; then
  fail "篡改后的产物居然通过了恢复校验"
else
  log "篡改检测通过：损坏的导出文件被拒绝"
fi

# ── 6. prune 行为（快速冒烟）────────────────────────────────────────────
for n in 01 02 03 04 05; do mkdir -p "$OUTROOT/2026010${n}T000000Z"; done
YX_BACKUP_OUTPUT_ROOT="$OUTROOT" \
YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
YX_BACKUP_VOLUMES="$DVOL $VOLDIR" \
YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
YX_BACKUP_PRUNE_KEEP=2 \
bash "$HERE/backup.sh" >/dev/null 2>&1
left=$(ls -d "$OUTROOT"/2*/ 2>/dev/null | wc -l | tr -d ' ')
[ "$left" -le 2 ] || fail "prune-keep=2 后仍剩 $left 份本地副本"
log "本地保留清理行为正确（保留最近 2 份，剩 $left 份）"

# ── 总结 ────────────────────────────────────────────────────────────────
if [ "$FAILURES" -gt 0 ]; then
  echo "[selftest] 失败 $FAILURES 项；演示目录保留在 $WORK" >&2
  KEEP=1
  exit 1
fi
log "全部断言通过"
[ "$KEEP" = 1 ] && log "--keep：演示目录保留在 $WORK"
exit 0
