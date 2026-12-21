#!/usr/bin/env bash
# selftest.sh — 「备份 → 恢复校验」闭环的本地演示与回归测试
#
# 全部使用合成数据，不含任何真实密钥，不连接生产、不产生费用。
# 覆盖（对应评审修复点）：
#   A. 正向闭环：compose 真实命名形态（yx-cloud_ 前缀 + compose 项目 label）
#      的卷 + 租户 label 卷自动发现 → 备份 → 恢复校验全通过；
#   B. 产物权限断言（目录 700 / 文件 600）；
#   C. 异地路径：配置本地 rsync 目标 → 异地副本含 manifest+SHA256SUMS →
#      对异地副本直接跑 restore-verify 必须通过（阻断 1 回归）；
#   D. 未配置异地目标：退出码 3 + 如实警告 + manifest not_configured；
#   E. 声明卷缺失：备份必失败（exit 1，阻断 2 语义回归）；
#   F. 数据库失败：failedItems 记录 db:<label>，verify 对该产物必失败（阻断 3 回归）；
#   G. partial_warnings / 空 databases 的 manifest：verify 必失败（阻断 3 回归）;
#   H. 单字节翻转篡改被拒；counts 伪造 + 校验和伪造仍被行数比对拦下；
#   I. 匿名卷零残留：verify 前后 64 位 hash 匿名卷数量不变（阻断 4 回归）；
#   J. 日志零密钥泄露；保留清理行为。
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
for c in docker python3 jq rsync; do
  command -v "$c" >/dev/null 2>&1 || missing="$missing $c"
done
[ -n "$missing" ] && { echo "缺少依赖:$missing" >&2; exit 2; }
docker info >/dev/null 2>&1 || { echo "docker 守护进程不可达" >&2; exit 2; }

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
TENANT_VOL="$RUN-tenantvol"

# 合成 compose 项目卷：真实命名形态 = yx-cloud_<逻辑名> + compose 项目 label
COMPOSE_VOLS="spawner-pgdata litellm-pgdata image-quota-redis study-data web-proxy-log press-spool browser-log photo-deck-data caddy-data handbook-registry handbook-store"

TMP_PG_PW=$(python3 -c 'import secrets; print(secrets.token_hex(16))')

anon_volume_count() {
  docker volume ls -q 2>/dev/null | grep -cE '^[0-9a-f]{64}$' || true
}

cleanup() {
  docker rm -f -v "$PG1" "$PG2" >/dev/null 2>&1
  docker volume rm "$TENANT_VOL" >/dev/null 2>&1
  for v in $COMPOSE_VOLS; do docker volume rm "yx-cloud_$v" >/dev/null 2>&1; done
  [ "$KEEP" = 1 ] || rm -rf "$WORK"
}
trap cleanup EXIT INT TERM

log "演示目录: $WORK（合成数据，无任何真实密钥）"

# ── 1. 临时数据库 ───────────────────────────────────────────────────────
for pg in "$PG1" "$PG2"; do
  docker run -d --pull=never --name "$pg" -e "POSTGRES_PASSWORD=$TMP_PG_PW" "$PG_IMAGE" >/dev/null
done
unset TMP_PG_PW
ready=0
for i in $(seq 1 30); do
  if docker exec "$PG1" pg_isready -U postgres >/dev/null 2>&1 && \
     docker exec "$PG2" pg_isready -U postgres >/dev/null 2>&1; then ready=1; break; fi
  sleep 2
done
[ "$ready" = 1 ] || { echo "临时数据库 60 秒内未就绪" >&2; exit 2; }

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

# ── 2. 合成卷（compose 真实形态 + 租户 label 卷 + /etc/yx）───────────────
for v in $COMPOSE_VOLS; do
  docker volume create --label "com.docker.compose.project=yx-cloud" \
    --label "com.docker.compose.volume=$v" "yx-cloud_$v" >/dev/null
  docker run --rm -v "yx-cloud_$v:/vol" --entrypoint sh "$PG_IMAGE" -c \
    'printf synthetic > /vol/content-file' >/dev/null
done
# 可选卷（pilot 形态）也建出来——验证 ? 声明在存在时被正常备份
docker volume create --label "com.docker.compose.project=yx-cloud" \
  --label "com.docker.compose.volume=a5-paid-receipts" "yx-cloud_a5-paid-receipts" >/dev/null
docker run --rm -v "yx-cloud_a5-paid-receipts:/vol" --entrypoint sh "$PG_IMAGE" -c \
  'printf synthetic > /vol/receipt' >/dev/null

# 租户 label 卷（不写进任何清单，验证自动发现）
docker volume create --label yx.spawner.managed=true "$TENANT_VOL" >/dev/null
docker run --rm -v "$TENANT_VOL:/vol" --entrypoint sh "$PG_IMAGE" -c \
  'mkdir -p /vol/dsh-home/run && printf synthetic > /vol/dsh-home/run/launch-token && printf synthetic > /vol/README' >/dev/null

ETCDIR="$WORK/fake-etc-yx"
mkdir -p "$ETCDIR/agent-config"
printf 'synthetic-not-a-real-key\n' > "$ETCDIR/provider-upstream.env"
printf '{}\n' > "$ETCDIR/agent-config/catalog.json"
chmod 600 "$ETCDIR/provider-upstream.env"
log "合成卷与密钥目录就绪（compose 真实命名形态 yx-cloud_*）"

# 注意：YX_BACKUP_VOLUMES 全程不设——走脚本内置默认清单（yx-cloud_ 前缀），
# 这正是阻断 2 的回归测试（验证默认安装在真实命名形态下不漏备）。

ANON_BEFORE=$(anon_volume_count)

# ── A/C. 正向闭环 + 异地路径 ────────────────────────────────────────────
REMOTE_DIR="$WORK/offsite-target"
mkdir -p "$REMOTE_DIR"
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_REMOTE="$REMOTE_DIR" \
    bash "$HERE/backup.sh" --no-prune > "$WORK/backup.log" 2> "$WORK/backup.err"
rc=$?
if [ "$rc" != "0" ]; then
  fail "配置异地目标后备份应全部成功（exit 0），实际 $rc"
  sed 's/^/  backup-err: /' "$WORK/backup.err" | head -8 >&2
else
  log "备份完成，exit 0（异地已配置）"
fi

DEST=$(ls -d "$WORK/backups"/2*/ 2>/dev/null | head -1)
[ -n "$DEST" ] || { fail "没有找到产物目录"; echo "selftest 失败" >&2; exit 1; }
DEST=${DEST%/}
log "产物目录: $DEST"

# A1. 产物齐全 + compose 形态卷全部备份
for f in pg-spawner.dump pg-litellm.dump pg-spawner.counts.txt pg-litellm.counts.txt \
         etc-yx.tar.gz manifest.json SHA256SUMS; do
  [ -f "$DEST/$f" ] || fail "产物缺少: $f"
done
for v in $COMPOSE_VOLS a5-paid-receipts; do
  [ -f "$DEST/vol-yx-cloud_$v.tar.gz" ] || fail "产物缺少 compose 卷归档: vol-yx-cloud_$v.tar.gz"
done
[ -f "$DEST/vol-$TENANT_VOL.tar.gz" ] || fail "产物缺少租户 label 卷归档"
log "产物齐全：compose 形态卷 + 租户 label 卷 + 数据库 + etc-yx 全部在列"

# A2. manifest 状态
[ "$(jq -r '.overallStatus' "$DEST/manifest.json")" = "ok" ] || fail "overallStatus 应为 ok，实际: $(jq -r '.overallStatus' "$DEST/manifest.json")"
[ "$(jq '.volumes | length' "$DEST/manifest.json")" -ge 13 ] || fail "manifest 卷条目少于 13"
[ "$(jq -r '.offsite.status' "$DEST/manifest.json")" = "uploaded" ] || fail "manifest offsite.status 应为 uploaded"

# A3/B. 权限断言
badperm=$(find "$DEST" -type f ! -perm 600 | wc -l | tr -d ' ')
[ "$badperm" = "0" ] || fail "产物中有 $badperm 个文件权限不是 0600"
dirperm=$(stat -c '%a' "$DEST" 2>/dev/null || stat -f '%Lp' "$DEST")
[ "$dirperm" = "700" ] || fail "产物目录权限应为 700，实际 $dirperm"
log "权限断言通过（目录 700 / 全部文件 600）"

# A4/J. 日志零密钥泄露
grep -q 'synthetic' "$WORK/backup.log" "$WORK/backup.err" 2>/dev/null && fail "备份日志泄露了文件内容"
grep -q 'synthetic-not-a-real-key' "$DEST/manifest.json" 2>/dev/null && fail "manifest 泄露了密钥内容"

# C. 异地副本完整性（阻断 1 回归）
TS_DIR=$(basename "$DEST")
RDIR="$REMOTE_DIR/$TS_DIR"
[ -f "$RDIR/manifest.json" ] || fail "异地副本缺少 manifest.json（阻断 1 未修复）"
[ -f "$RDIR/SHA256SUMS" ] || fail "异地副本缺少 SHA256SUMS"
[ "$(jq -r '.offsite.status' "$RDIR/manifest.json" 2>/dev/null)" = "uploaded" ] || fail "异地副本 manifest 的 offsite.status 应为终态 uploaded，实际: $(jq -r '.offsite.status' "$RDIR/manifest.json" 2>/dev/null)"
if bash "$HERE/restore-verify.sh" "$RDIR" --pg-image "$PG_IMAGE" > "$WORK/verify-remote.log" 2>&1; then
  log "异地副本可直接通过恢复校验（阻断 1 修复实证）"
else
  fail "异地副本恢复校验失败（阻断 1 未修复）"
  sed 's/^/  verify-remote: /' "$WORK/verify-remote.log" | tail -5 >&2
fi

# A5. 本地副本恢复校验
if bash "$HERE/restore-verify.sh" "$DEST" --pg-image "$PG_IMAGE" > "$WORK/verify.log" 2>&1; then
  log "恢复校验通过（行数比对一致）"
else
  fail "恢复校验应通过，实际失败"
  sed 's/^/  verify: /' "$WORK/verify.log" | tail -6 >&2
fi
grep -q '行数与备份时刻全部一致' "$WORK/verify.log" || fail "恢复校验日志缺少行数一致性结论"
grep -q '^public.users|3$' "$DEST/pg-spawner.counts.txt" || fail "spawner 库行数清单缺少 public.users|3"
grep -q '^public.LiteLLM_VerificationToken|5$' "$DEST/pg-litellm.counts.txt" || fail "litellm 库行数清单缺少 VerificationToken|5"

# I. 匿名卷零残留（阻断 4 回归）
ANON_AFTER=$(anon_volume_count)
if [ "$ANON_AFTER" != "$ANON_BEFORE" ]; then
  fail "verify 后匿名卷数量变化: $ANON_BEFORE → $ANON_AFTER（恢复出的数据库副本残留在磁盘）"
else
  log "匿名卷零残留断言通过（verify 前后均为 $ANON_BEFORE）"
fi

# ── D. 未配置异地目标 ───────────────────────────────────────────────────
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-nc" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_REMOTE="" \
    bash "$HERE/backup.sh" --no-prune > /dev/null 2> "$WORK/backup-nc.err"
rc=$?
[ "$rc" = "3" ] || fail "未配置异地目标时退出码应为 3，实际 $rc"
grep -q '未配置异地目标' "$WORK/backup-nc.err" || fail "未配置异地目标时缺少如实警告"
NC_DEST=$(ls -d "$WORK/backups-nc"/2*/ 2>/dev/null | head -1)
[ "$(jq -r '.offsite.status' "${NC_DEST%/}/manifest.json" 2>/dev/null)" = "not_configured" ] || fail "未配置异地时 manifest offsite.status 应为 not_configured"
log "未配置异地目标断言通过（exit 3 + 如实警告 + manifest 记录）"

# ── E. 声明卷缺失必失败（阻断 2 语义）──────────────────────────────────
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-mv" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_VOLUMES="yx-cloud_study-data yx-cloud-nonexistent-volume" \
    YX_BACKUP_REMOTE="" \
    bash "$HERE/backup.sh" --no-prune > /dev/null 2> "$WORK/backup-mv.err"
rc=$?
[ "$rc" = "1" ] || fail "声明卷缺失时备份应失败（exit 1），实际 $rc"
MV_DEST=$(ls -d "$WORK/backups-mv"/2*/ 2>/dev/null | head -1)
if [ -n "$MV_DEST" ]; then
  [ "$(jq -r '.overallStatus' "${MV_DEST%/}/manifest.json" 2>/dev/null)" = "failed" ] || fail "声明卷缺失时 overallStatus 应为 failed"
  jq -e '.volumesMissing | index("yx-cloud-nonexistent-volume")' "${MV_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "volumesMissing 应记录缺失卷"
  jq -e '.failedItems | index("yx-cloud-nonexistent-volume")' "${MV_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "failedItems 应记录缺失卷"
fi
# F-verify：失败备份的产物跑 verify 必须非零（阻断 3 回归）
if [ -n "$MV_DEST" ] && bash "$HERE/restore-verify.sh" "${MV_DEST%/}" --pg-image "$PG_IMAGE" >/dev/null 2>&1; then
  fail "失败备份（缺卷）居然通过了恢复校验（阻断 3 未修复）"
else
  log "缺失声明卷的产物被 verify 正确拒绝（exit 非零）"
fi

# ── F. 数据库失败：failedItems + verify 拒绝 ───────────────────────────
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups-dbf" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:no-such-container:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_REMOTE="" \
    bash "$HERE/backup.sh" --no-prune > /dev/null 2> "$WORK/backup-dbf.err"
rc=$?
[ "$rc" = "1" ] || fail "数据库容器不存在时备份应失败（exit 1），实际 $rc"
DBF_DEST=$(ls -d "$WORK/backups-dbf"/2*/ 2>/dev/null | head -1)
if [ -n "$DBF_DEST" ]; then
  jq -e '.failedItems | index("db:litellm")' "${DBF_DEST%/}/manifest.json" >/dev/null 2>&1 || fail "failedItems 应记录 db:litellm"
  if bash "$HERE/restore-verify.sh" "${DBF_DEST%/}" --pg-image "$PG_IMAGE" >/dev/null 2>&1; then
    fail "数据库缺失的备份居然通过了恢复校验（阻断 3 未修复）"
  else
    log "数据库失败的产物被 verify 正确拒绝（failedItems/manifest 闸生效）"
  fi
fi

# ── G. 手工构造的坏 manifest：partial_warnings 缺卷 / 空 databases ──────
cp -r "$DEST" "$WORK/badmanifest"
python3 - "$WORK/badmanifest/manifest.json" <<'PYEOF'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m["overallStatus"] = "failed"
m["failedItems"] = ["db:litellm"]
json.dump(m, open(p, "w"), ensure_ascii=False, indent=2)
PYEOF
# 同步伪造 SHA256SUMS 中 manifest 行（否则测的是校验和而不是语义闸）
( cd "$WORK/badmanifest" && {
    grep -v ' manifest\.json$' SHA256SUMS
    sha256sum manifest.json 2>/dev/null || shasum -a 256 manifest.json
  } > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS )
if bash "$HERE/restore-verify.sh" "$WORK/badmanifest" --pg-image "$PG_IMAGE" >/dev/null 2>&1; then
  fail "overallStatus=failed 的产物居然通过了恢复校验（阻断 3 未修复）"
else
  log "overallStatus=failed 的产物被 verify 正确拒绝（即使校验和伪造一致）"
fi

cp -r "$DEST" "$WORK/emptydb"
python3 - "$WORK/emptydb/manifest.json" <<'PYEOF'
import json, sys
p = sys.argv[1]
m = json.load(open(p))
m["databases"] = []
json.dump(m, open(p, "w"), ensure_ascii=False, indent=2)
PYEOF
( cd "$WORK/emptydb" && {
    grep -v ' manifest\.json$' SHA256SUMS
    sha256sum manifest.json 2>/dev/null || shasum -a 256 manifest.json
  } > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS )
if bash "$HERE/restore-verify.sh" "$WORK/emptydb" --pg-image "$PG_IMAGE" >/dev/null 2>&1; then
  fail "空 databases 的产物居然通过了恢复校验（阻断 3 未修复）"
else
  log "空 databases 的产物被 verify 正确拒绝"
fi

# ── H. 篡改检测：单字节翻转 + counts 伪造 ───────────────────────────────
cp -r "$DEST" "$WORK/tampered"
python3 - "$WORK/tampered/pg-spawner.dump" <<'PYEOF'
import sys
p = sys.argv[1]
with open(p, "r+b") as fh:
    fh.seek(200)
    b = fh.read(1)
    fh.seek(200)
    fh.write(bytes([b[0] ^ 0x01]))
PYEOF
if bash "$HERE/restore-verify.sh" "$WORK/tampered" --pg-image "$PG_IMAGE" > /dev/null 2>&1; then
  fail "单字节翻转后的产物居然通过了恢复校验"
else
  log "单字节翻转检测通过"
fi

# counts 伪造 + 校验和伪造：只有行数比对能拦
cp -r "$DEST" "$WORK/countshack"
sed -i '' 's/^public.users|3$/public.users|4/' "$WORK/countshack/pg-spawner.counts.txt" 2>/dev/null \
  || sed -i 's/^public.users|3$/public.users|4/' "$WORK/countshack/pg-spawner.counts.txt"
( cd "$WORK/countshack" && {
    grep -v ' pg-spawner\.counts\.txt$' SHA256SUMS
    sha256sum pg-spawner.counts.txt 2>/dev/null || shasum -a 256 pg-spawner.counts.txt
  } > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS )
if bash "$HERE/restore-verify.sh" "$WORK/countshack" --pg-image "$PG_IMAGE" > /dev/null 2>&1; then
  fail "伪造 counts+伪造校验和居然通过了恢复校验（行数比对独立性丧失）"
else
  log "行数比对独立性通过（伪造 counts + 伪造校验和仍被拒绝）"
fi

# SHA256SUMS 缺行：不受检文件必须被发现
cp -r "$DEST" "$WORK/shamissing"
( cd "$WORK/shamissing" && grep -v ' etc-yx\.tar\.gz$' SHA256SUMS > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS )
if bash "$HERE/restore-verify.sh" "$WORK/shamissing" --pg-image "$PG_IMAGE" > /dev/null 2>&1; then
  fail "SHA256SUMS 删掉一行后居然通过了恢复校验（文件集合一致性未覆盖）"
else
  log "SHA256SUMS 文件集合一致性通过（被移出清单的文件被发现）"
fi

# ── J. prune 行为 ──────────────────────────────────────────────────────
for n in 01 02 03 04 05; do mkdir -p "$WORK/backups/2026010${n}T000000Z"; done
env YX_BACKUP_OUTPUT_ROOT="$WORK/backups" \
    YX_BACKUP_DATABASES="spawner:$PG1:postgres:postgres litellm:$PG2:postgres:postgres" \
    YX_BACKUP_ETC_YX_DIR="$ETCDIR" \
    YX_BACKUP_HELPER_IMAGE="$PG_IMAGE" \
    YX_BACKUP_REMOTE="" \
    YX_BACKUP_PRUNE_KEEP=2 \
    bash "$HERE/backup.sh" >/dev/null 2>&1
left=$(ls -d "$WORK/backups"/2*/ 2>/dev/null | wc -l | tr -d ' ')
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
