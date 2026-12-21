#!/usr/bin/env bash
# backup.sh — 研学 Agent 平台生产备份
#
# 备份对象（2026-12-21 生产形态，见 deploy/cloud/prod-snapshot/2026-12-21/）：
#   1. PostgreSQL 两个库：spawner（yx_spawner）与 litellm（密钥账本），
#      pg_dump 自定义格式 + 备份时刻逐表行数清单（供恢复校验核对）。
#   2. 数据卷：compose 声明的全部命名卷（study-data、A5 receipts、
#      web/browser 日志、caddy-data、image-quota-redis 等）+ label
#      yx.spawner.managed=true 的实例卷（yx-tenant-*/yx-prewarm-*）。
#      卷条目可直接给宿主机绝对路径（本机/演示用），或 docker 卷名
#      （经临时 helper 容器只读挂载打包）。
#   3. /etc/yx 密钥目录整体打包。
#
# 产物：<output-root>/<utc 时间戳>/，含 manifest.json + SHA256SUMS。
# 可选异地上传：YX_BACKUP_REMOTE 配置 rsync/scp 形式目标；未配置时
# 如实输出警告并在 manifest 里记录 offsite.status=not_configured，
# 绝不静默跳过。
#
# 安全约定（产物含密钥，按 secops 标准）：
#   - 不打印任何密钥/文件内容，日志只有计数、大小、状态；
#   - umask 077，产物目录 0700、产物文件 0600；
#   - 配置文件权限宽于 0640 时拒绝读取；
#   - 无 insecure fallback：配置只来自显式环境变量或配置文件；
#   - 失败即非零退出，不产出「看起来成功」的半成品。
#   退出码：0 全部成功；1 备份有失败项；2 异地上传失败/参数错误；
#           3 备份成功但未配置异地目标（仅有本机副本——用于定时任务告警）。
#
# 依赖：docker CLI、python3 3.8+、jq、tar、gzip、sha256sum 或 shasum；
#       异地上传另需 rsync。bash 3.2+/4.x 均可（不用关联数组之外的新特性）。
#
# shellcheck shell=bash
set -uo pipefail

PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
umask 077

log() { printf '[yx-backup %s] %s\n' "$(date -u +%H:%M:%S)" "$*"; }
err() { printf '[yx-backup ERROR] %s\n' "$*" >&2; }

# ── 依赖 ────────────────────────────────────────────────────────────────
missing=""
for c in docker python3 jq tar gzip; do
  command -v "$c" >/dev/null 2>&1 || missing="$missing $c"
done
command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 \
  || missing="$missing sha256sum-or-shasum"
[ -n "$missing" ] && { err "缺少依赖命令:$missing"; exit 1; }
docker info >/dev/null 2>&1 || { err "docker 守护进程不可达"; exit 1; }

# ── 配置加载（命令行 > 环境变量 > 配置文件 > 内置默认）──────────────────
usage() {
  cat >&2 <<'EOF'
用法: backup.sh [--config <file>] [--output-root <dir>] [--list] [--prune-keep <N>] [--no-prune]

  --config FILE        备份配置文件（默认 /etc/yx-backup.conf，可选存在）
  --output-root DIR    产物根目录（默认 /root/yx-backups/daily）
  --list               只列出将要备份的卷清单后退出
  --prune-keep N       保留最近 N 份产物，删除更旧的本地副本（默认 8）
  --no-prune           不做本地清理
EOF
}

CONFIG_FILE=${YX_BACKUP_CONFIG:-/etc/yx-backup.conf}
CLI_OUTPUT_ROOT=""
CLI_LIST=0
CLI_PRUNE_KEEP=""
CLI_NO_PRUNE=0
while [ $# -gt 0 ]; do
  case "$1" in
    --config) CONFIG_FILE=$2; shift 2 ;;
    --output-root) CLI_OUTPUT_ROOT=$2; shift 2 ;;
    --list) CLI_LIST=1; shift ;;
    --prune-keep) CLI_PRUNE_KEEP=$2; shift 2 ;;
    --no-prune) CLI_NO_PRUNE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) err "未知参数: $1"; usage; exit 2 ;;
  esac
done

if [ -f "$CONFIG_FILE" ]; then
  perms=$(stat -c '%a' "$CONFIG_FILE" 2>/dev/null || stat -f '%Lp' "$CONFIG_FILE" 2>/dev/null || echo "unknown")
  # 配置文件可能含远端信息，拒绝 group/other 可读的权限位
  case "$perms" in
    600|400|640|440) : ;;
    *) err "配置文件 $CONFIG_FILE 权限 $perms 过宽（需 0600/0640 或更严），拒绝读取"; exit 1 ;;
  esac
  # shellcheck disable=SC1090
  . "$CONFIG_FILE"
fi

OUTPUT_ROOT=${CLI_OUTPUT_ROOT:-${YX_BACKUP_OUTPUT_ROOT:-/root/yx-backups/daily}}
if [ -n "${YX_BACKUP_DATABASES:-}" ]; then
  read -r -a DATABASES <<< "$YX_BACKUP_DATABASES"
else
  DATABASES=(
    "spawner:yx-cloud-spawner-pg-1:yx:yx_spawner"
    "litellm:yx-cloud-litellm-pg-1:litellm:litellm"
  )
fi
YX_ETC_DIR=${YX_BACKUP_ETC_YX_DIR:-/etc/yx}
HELPER_IMAGE=${YX_BACKUP_HELPER_IMAGE:-postgres:17-bookworm}
if [ -n "${YX_BACKUP_VOLUMES:-}" ]; then
  read -r -a VOLUME_ENTRIES <<< "$YX_BACKUP_VOLUMES"
else
  VOLUME_ENTRIES=(
    spawner-pgdata litellm-pgdata image-quota-redis study-data web-proxy-log
    press-spool browser-log photo-deck-data caddy-data
    handbook-registry handbook-store a5-receipts
  )
fi
REMOTE=${YX_BACKUP_REMOTE:-}
REMOTE_OPTS=${YX_BACKUP_REMOTE_OPTS:-}
PRUNE_KEEP=${CLI_PRUNE_KEEP:-${YX_BACKUP_PRUNE_KEEP:-8}}
[ "$CLI_NO_PRUNE" = 1 ] && PRUNE_KEEP=0

case "$PRUNE_KEEP" in ''|*[!0-9]*) err "PRUNE_KEEP 必须是非负整数，当前: $PRUNE_KEEP"; exit 2 ;; esac

jq_str() { python3 -c 'import json,sys; print(json.dumps(sys.argv[1], ensure_ascii=False))' "$1"; }

# ── 卷清单收集 ───────────────────────────────────────────────────────────
collect_volumes() {
  local entry vol tmp
  tmp=$(mktemp)
  chmod 600 "$tmp"
  for entry in "${VOLUME_ENTRIES[@]}"; do
    case "$entry" in
      /*) printf '%s\n' "$entry" >> "$tmp" ;;
      *[!a-zA-Z0-9_.-]*|'') rm -f "$tmp"; err "卷名含非法字符，拒绝: $entry"; exit 2 ;;
      *) printf '%s\n' "$entry" >> "$tmp" ;;
    esac
  done
  # label yx.spawner.managed=true 的实例卷（租户/预热数据卷）
  docker volume ls --filter label=yx.spawner.managed=true --format '{{.Name}}' 2>/dev/null >> "$tmp"
  LC_ALL=C sort -u "$tmp"
  rm -f "$tmp"
}

ALL_VOLUMES=$(collect_volumes)

if [ "$CLI_LIST" = 1 ]; then
  printf '%s\n' "$ALL_VOLUMES"
  exit 0
fi

# ── 产物目录 ─────────────────────────────────────────────────────────────
TS=$(date -u +%Y%m%dT%H%M%SZ)
DEST="$OUTPUT_ROOT/$TS"
mkdir -p "$DEST" || { err "无法创建产物目录 $DEST"; exit 1; }
chmod 700 "$OUTPUT_ROOT" "$DEST" 2>/dev/null || true
log "产物目录: $DEST"

# ── 数据库导出 + 备份时刻逐表行数 ─────────────────────────────────────────
# 行数 SQL：精确 count(*)（pg_class.reltuples 是估算，不能用于核对）。
# 动态标识符必须走 PL/pgSQL EXECUTE（SELECT ... FROM format()::regclass
# 不是合法 SQL）；结果经 RAISE NOTICE 输出为 schema.table|count 行。
# SQL 固定不变，经 stdin 传给 psql，不出现在进程命令行。
COUNTS_SQL_FILE=$(mktemp)
chmod 600 "$COUNTS_SQL_FILE"
cat > "$COUNTS_SQL_FILE" <<'SQL'
DO $$
DECLARE r record; cnt bigint;
BEGIN
  FOR r IN
    SELECT n.nspname AS s, c.relname AS t
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind IN ('r','p')
      AND n.nspname NOT IN ('pg_catalog','information_schema')
    ORDER BY 1, 2
  LOOP
    EXECUTE format('SELECT count(*) FROM %I.%I', r.s, r.t) INTO cnt;
    RAISE NOTICE '%.%|%', r.s, r.t, cnt;
  END LOOP;
END $$;
SQL
trap 'rm -f "$COUNTS_SQL_FILE"' EXIT

# 从 psql 输出中提取 NOTICE 行：psql 输出形如 "NOTICE:  schema.table|count"
#（冒号后固定两个空格），剥掉前缀后即为 schema.table|count
extract_counts() {
  grep '^NOTICE:' | sed 's/^NOTICE:  *//' | LC_ALL=C sort
}

dump_one_db() {
  local label=$1 container=$2 user=$3 db=$4
  local dump="$DEST/pg-$label.dump"
  local counts="$DEST/pg-$label.counts.txt"
  docker inspect "$container" >/dev/null 2>&1 || { err "数据库容器不存在: $container ($label)"; return 1; }
  [ "$(docker inspect -f '{{.State.Running}}' "$container" 2>/dev/null)" = "true" ] || { err "数据库容器未运行: $container ($label)"; return 1; }
  # pg_dump 自定义格式。docker exec 以容器内身份直接执行，数据库口令
  # 不出现在命令行/环境/日志。
  if ! docker exec "$container" pg_dump -U "$user" -d "$db" -Fc > "$dump" 2>"$DEST/pg-$label.dump.stderr"; then
    err "pg_dump 失败: $label ($db @ $container)；stderr 保留在产物目录供排查"
    return 1
  fi
  rm -f "$DEST/pg-$label.dump.stderr"
  [ -s "$dump" ] || { err "pg_dump 产物为空: $label"; return 1; }
  chmod 600 "$dump"
  # 产物可解析性自检（pg_restore -l 只读目录，代价低）
  if ! docker run --rm -v "$DEST:/b:ro" "$HELPER_IMAGE" pg_restore -l "/b/pg-$label.dump" >/dev/null 2>&1; then
    err "pg_dump 产物无法解析（可能截断）: $label"
    return 1
  fi
  # 备份时刻逐表行数，恢复校验的核对基准。
  # psql 把 RAISE NOTICE 写到 stderr（不是 stdout）——必须合并输出流再提取。
  # ON_ERROR_STOP 让任何 SQL 错误以非零退出（psql 默认对错误也返回 0）。
  # 备份与校验两侧同一 SQL 文件同一路径提取，输出口径必然一致。
  if ! docker exec -i "$container" psql -U "$user" -d "$db" --set ON_ERROR_STOP=1 \
       < "$COUNTS_SQL_FILE" 2>&1 | extract_counts > "$counts"; then
    err "行数清单查询失败: $label"
    return 1
  fi
  if [ ! -s "$counts" ]; then
    err "行数清单为空（库无用户表，或提取失败）: $label"
    return 1
  fi
  chmod 600 "$counts"
  local tables
  tables=$(wc -l < "$counts" | tr -d ' ')
  log "数据库 $label: 导出完成，$tables 张表"
  return 0
}

DB_OK=""
DB_FAILED=0
for spec in "${DATABASES[@]}"; do
  IFS=':' read -r label container user db <<< "$spec"
  if [ -z "$label" ] || [ -z "$container" ] || [ -z "$user" ] || [ -z "$db" ]; then
    err "数据库规格格式错误（应为 label:container:user:db）: $spec"
    DB_FAILED=1
    continue
  fi
  if dump_one_db "$label" "$container" "$user" "$db"; then
    DB_OK="$DB_OK$spec"$'\n'
  else
    DB_FAILED=1
  fi
done

# ── 数据卷打包 ───────────────────────────────────────────────────────────
VOLUMES_JSON=""
VOL_MISSING=""
VOL_FAILED=""

archive_volume() {
  local entry=$1
  local safe out files dirs
  safe=$(printf '%s' "$entry" | sed 's#[^a-zA-Z0-9_.-]#_#g')
  out="$DEST/vol-$safe.tar.gz"
  if [ -d "$entry" ]; then
    # 宿主机路径（本机/演示用）
    if ! { tar -C "$entry" -cf - . 2>"$out.stderr" | gzip -1 > "$out"; }; then
      err "卷打包失败: $entry"
      rm -f "$out" "$out.stderr"
      return 1
    fi
    # tar 对备份中途变更的文件返回非零但产物仍可用；如实记录
    if [ -s "$out.stderr" ]; then
      err "警告: $entry 打包中有文件读取异常（卷在写入中？），产物可能不完整"
      printf '%s\n' "$entry" >> "$DEST/.tar-warnings"
    fi
    rm -f "$out.stderr"
    files=$(find "$entry" -type f 2>/dev/null | wc -l | tr -d ' ')
    dirs=$(find "$entry" -type d 2>/dev/null | wc -l | tr -d ' ')
  else
    docker volume inspect "$entry" >/dev/null 2>&1 || return 2
    # docker 卷：临时 helper 容器只读挂载打包，产物目录可写挂载；
    # helper 以执行者 uid/gid 运行，产物归执行者所有。
    rm -f "$out" 2>/dev/null || true
    if ! docker run --rm \
        --user "$(id -u):$(id -g)" \
        -v "$entry:/vol:ro" \
        -v "$DEST:/out" \
        "$HELPER_IMAGE" \
        sh -c "tar -C /vol -cf - . 2>/tmp/tarerr | gzip -1 > '/out/$(basename "$out")'; rc=\$?; [ -s /tmp/tarerr ] && cat /tmp/tarerr >&2; exit \$rc" \
        > /dev/null 2>"$out.stderr"; then
      err "卷打包失败: $entry"
      rm -f "$out.stderr" "$out"
      return 1
    fi
    if grep -qi 'file changed\|Cannot stat\|removed before' "$out.stderr" 2>/dev/null; then
      err "警告: $entry 打包中有文件读取异常（卷在写入中？），产物可能不完整"
      printf '%s\n' "$entry" >> "$DEST/.tar-warnings"
    fi
    rm -f "$out.stderr"
    [ -s "$out" ] || { err "卷打包产物为空: $entry"; return 1; }
    # 文件/目录计数（只读挂载，只输出计数不输出任何路径）
    files=$(docker run --rm -v "$entry:/vol:ro" --entrypoint sh "$HELPER_IMAGE" \
      -c 'find /vol -type f 2>/dev/null | wc -l' 2>/dev/null | tr -d ' \r')
    dirs=$(docker run --rm -v "$entry:/vol:ro" --entrypoint sh "$HELPER_IMAGE" \
      -c 'find /vol -type d 2>/dev/null | wc -l' 2>/dev/null | tr -d ' \r')
    case "$files" in ''|*[!0-9]*) files=0 ;; esac
    case "$dirs" in ''|*[!0-9]*) dirs=0 ;; esac
  fi
  chmod 600 "$out" 2>/dev/null || true
  entry_json=$(printf '{"entry":%s,"file":%s,"files":%s,"dirs":%s}' \
    "$(jq_str "$entry")" "$(jq_str "$(basename "$out")")" "${files:-0}" "${dirs:-0}")
  VOLUMES_JSON="$VOLUMES_JSON$entry_json"$'\n'
  log "卷 $entry: 打包完成（文件 ${files:-?} / 目录 ${dirs:-?}）"
  return 0
}

while IFS= read -r entry; do
  [ -z "$entry" ] && continue
  archive_volume "$entry"
  rc=$?
  case $rc in
    0) : ;;
    2) VOL_MISSING="$VOL_MISSING$entry"$'\n'; err "卷不存在（跳过，如实记录）: $entry" ;;
    *) VOL_FAILED="$VOL_FAILED$entry"$'\n' ;;
  esac
done <<EOF
$ALL_VOLUMES
EOF

# ── /etc/yx 密钥目录 ────────────────────────────────────────────────────
ETC_YX_STATUS="absent"
ETC_YX_FILES=0
if [ -d "$YX_ETC_DIR" ]; then
  if tar -C "$YX_ETC_DIR" -cf - . 2>/dev/null | gzip -1 > "$DEST/etc-yx.tar.gz"; then
    ETC_YX_FILES=$(find "$YX_ETC_DIR" -type f 2>/dev/null | wc -l | tr -d ' ')
    chmod 600 "$DEST/etc-yx.tar.gz" 2>/dev/null || true
    ETC_YX_STATUS="archived"
    log "$YX_ETC_DIR: 打包完成（$ETC_YX_FILES 个文件，内容不打印）"
  else
    err "$YX_ETC_DIR 打包失败"
    VOL_FAILED="$VOL_FAILED$YX_ETC_DIR"$'\n'
  fi
else
  err "警告: 密钥目录 $YX_ETC_DIR 不存在，本次产物不含密钥目录"
fi

# ── 校验和（sha256sum 优先，shasum 兜底）────────────────────────────────
(
  cd "$DEST" || exit 1
  for f in $(ls *.dump *.tar.gz *.counts.txt 2>/dev/null | LC_ALL=C sort); do
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum "$f"
    else
      shasum -a 256 "$f"
    fi
  done > SHA256SUMS
)
chmod 600 "$DEST/SHA256SUMS" 2>/dev/null || true

# ── 清单 JSON 片段组装 ──────────────────────────────────────────────────
DB_JSON=$(printf '%s' "$DB_OK" | grep -v '^$' | while IFS= read -r spec; do
  IFS=':' read -r label container user db <<< "$spec"
  printf '{"label":%s,"container":%s,"user":%s,"db":%s,"dumpFile":"pg-%s.dump","countsFile":"pg-%s.counts.txt"}' \
    "$(jq_str "$label")" "$(jq_str "$container")" "$(jq_str "$user")" "$(jq_str "$db")" "$label" "$label"
  printf '\n'
done | jq -s '.')
VOL_JSON=$(printf '%s' "$VOLUMES_JSON" | grep -v '^$' | jq -s '.')
MISSING_JSON=$(printf '%s' "$VOL_MISSING" | grep -v '^$' | jq -R . | jq -s '.')
FAILED_JSON=$(printf '%s' "$VOL_FAILED" | grep -v '^$' | jq -R . | jq -s '.')

VOL_DONE_COUNT=$(printf '%s' "$VOL_JSON" | jq 'length')

if [ -n "$(printf '%s' "$VOL_FAILED" | grep -v '^$')" ] || [ "$DB_FAILED" = 1 ]; then
  OVERALL="failed"
elif [ -s "$DEST/.tar-warnings" ] || [ -n "$(printf '%s' "$VOL_MISSING" | grep -v '^$')" ]; then
  OVERALL="partial_warnings"
else
  OVERALL="ok"
fi

# ── 异地上传（在 manifest 定稿前执行，结果写入清单）──────────────────────
OFFSITE_STATUS="not_configured"
OFFSITE_DETAIL="未配置 YX_BACKUP_REMOTE —— 备份只有本机副本，整机丢失即不可恢复"
if [ "$OVERALL" = "failed" ]; then
  OFFSITE_STATUS="skipped"
  OFFSITE_DETAIL="本地备份存在失败项，不触发异地上传（避免传播半成品）"
elif [ -z "$REMOTE" ]; then
  err "警告: 未配置异地目标（YX_BACKUP_REMOTE）——本次备份只有本机副本，无异地副本"
else
  if ! command -v rsync >/dev/null 2>&1; then
    OFFSITE_STATUS="failed"
    OFFSITE_DETAIL="已配置异地目标但本机没有 rsync"
    err "异地上传失败: 缺少 rsync"
  else
    # REMOTE 形如 host:/path 或 user@host:/path（rsync/scp 语法），经 ssh。
    # 目标描述会写进 manifest；凭据不在其中（走 ssh 密钥/agent）。
    # shellcheck disable=SC2086
    if rsync -a --chmod=D700,F600 -e ssh $REMOTE_OPTS "$DEST/" "$REMOTE/$TS/"; then
      OFFSITE_STATUS="uploaded"
      OFFSITE_DETAIL="rsync 完成"
      log "异地上传完成: $REMOTE/$TS/"
    else
      OFFSITE_STATUS="failed"
      OFFSITE_DETAIL="rsync 执行失败"
      err "异地上传失败: rsync 到 $REMOTE 未成功"
    fi
  fi
fi

python3 - "$DEST" "$TS" "$OVERALL" "$DB_JSON" "$VOL_JSON" "$MISSING_JSON" "$FAILED_JSON" "$ETC_YX_STATUS" "$ETC_YX_FILES" "$OFFSITE_STATUS" "$OFFSITE_DETAIL" "$REMOTE" <<'PYEOF'
import json, sys, os, socket
(dest, ts, overall, db_json, vol_json, missing_json, failed_json,
 etc_status, etc_files, offsite_status, offsite_detail, remote) = sys.argv[1:13]
sizes = {}
for f in sorted(os.listdir(dest)):
    p = os.path.join(dest, f)
    if os.path.isfile(p) and not f.startswith('.'):
        sizes[f] = os.path.getsize(p)
manifest = {
    "formatVersion": 1,
    "createdUtc": ts,
    "hostname": socket.gethostname(),
    "overallStatus": overall,
    "databases": json.loads(db_json) if db_json else [],
    "volumes": json.loads(vol_json) if vol_json else [],
    "volumesMissing": json.loads(missing_json) if missing_json else [],
    "failedItems": json.loads(failed_json) if failed_json else [],
    "etcYx": {"status": etc_status, "files": int(etc_files),
              "file": "etc-yx.tar.gz" if etc_status == "archived" else None},
    "offsite": {"status": offsite_status, "detail": offsite_detail,
                "target": remote or None},
    "artifactBytes": sizes,
    "warnings": [],
}
if overall == "partial_warnings":
    manifest["warnings"].append("存在跳过或读取异常的卷，见 volumesMissing / 备份日志")
if offsite_status == "not_configured":
    manifest["warnings"].append("未配置异地目标：备份只有本机副本")
with open(os.path.join(dest, "manifest.json"), "w") as fh:
    json.dump(manifest, fh, ensure_ascii=False, indent=2)
    fh.write("\n")
os.chmod(os.path.join(dest, "manifest.json"), 0o600)
PYEOF
rm -f "$DEST/.tar-warnings"

# ── 本地保留清理 ─────────────────────────────────────────────────────────
if [ "$PRUNE_KEEP" -gt 0 ] && [ "$OVERALL" != "failed" ]; then
  # 只删形如 UTC 时间戳的目录（20xx...），保留最近 N 份
  while IFS= read -r old; do
    [ -z "$old" ] && continue
    rm -rf "${OUTPUT_ROOT:?}/${old%/}"
    log "清理旧本地副本: ${old%/}"
  done <<EOF
$(cd "$OUTPUT_ROOT" 2>/dev/null && ls -d 2*/ 2>/dev/null | LC_ALL=C sort -r | tail -n +$((PRUNE_KEEP + 1)))
EOF
fi

# ── 总结 ────────────────────────────────────────────────────────────────
TOTAL_BYTES=$(du -sk "$DEST" 2>/dev/null | awk '{print $1}')
if [ "$OFFSITE_STATUS" = "failed" ]; then
  err "备份完成但异地上传失败（本机副本保留于 $DEST，${TOTAL_BYTES}K）"
  exit 2
fi
if [ "$OVERALL" = "failed" ]; then
  err "备份未完整完成（失败项见 manifest.json），产物保留于 $DEST 供排查"
  exit 1
fi
log "备份完成: $DEST（约 ${TOTAL_BYTES}K，数据库 $(printf '%s' "$DB_JSON" | jq 'length') 个，卷 ${VOL_DONE_COUNT} 个，etc-yx=$ETC_YX_STATUS，异地=$OFFSITE_STATUS）"
[ "$OFFSITE_STATUS" = "not_configured" ] && exit 3
exit 0
