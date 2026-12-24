#!/usr/bin/env bash
# backup.sh — 研学 Agent 平台生产备份
#
# 备份对象（2026-12-21 生产形态，见 deploy/cloud/prod-snapshot/2026-12-21/）：
#   1. PostgreSQL 两个库：spawner（yx_spawner）与 litellm（密钥账本），
#      pg_dump 自定义格式 + 备份时刻逐表行数清单（供恢复校验核对）。
#   2. 数据卷（三层来源合并）：
#      a. YX_BACKUP_VOLUMES 声明的预期卷（默认是生产真实 docker 卷名——
#         compose 项目名 yx-cloud 自动加前缀，见 docker-compose.yml 第 14 行）。
#         声明卷缺失是失败，不是警告——默认安装绝不能静默漏备。
#         条目加 ? 后缀表示可选（pilot/overlay 卷，缺席如实记录但不判失败）。
#      b. label com.docker.compose.project=yx-cloud 的卷自动发现
#         （覆盖一切 compose 声明卷，含未来新增与 pilot overlay 卷）。
#      c. label yx.spawner.managed=true 的实例卷（租户/预热数据卷）。
#      卷条目也可直接给宿主机绝对路径（本机/演示用）。
#   3. /etc/yx 密钥目录整体打包。
#
# 产物：<output-root>/<utc 时间戳>/，含 manifest.json + SHA256SUMS
#（SHA256SUMS 覆盖 manifest.json 本身）。先写 manifest 和校验和再做
# 异地上传——异地副本必须是完整可校验的产物。
# 可选异地上传：YX_BACKUP_REMOTE 配置 rsync 目标（host:/path 经 ssh，
# 或无冒号的本地路径走本地 rsync，用于演练）；未配置时如实输出警告并在
# manifest 里记录 offsite.status=not_configured，绝不静默跳过。
#
# 安全约定（产物含密钥，按 secops 标准）：
#   - 不打印任何密钥/文件内容，日志只有计数、大小、状态；
#   - umask 077，产物目录 0700、产物文件 0600；
#   - 配置文件权限宽于 0640 时拒绝读取；
#   - 无 insecure fallback：配置只来自显式环境变量或配置文件；
#   - 失败即非零退出，不产出「看起来成功」的半成品。
#
# 退出码（systemd/监控按此接线）：
#   0  全部成功（含异地上传）
#   1  备份有失败项（库导出失败/声明卷缺失或打包失败/etc-yx 失败）
#   2  异地上传失败或参数错误
#   3  备份成功但未配置异地目标（仅有本机副本）
#   4  备份不完整（partial_warnings：打包中有文件读取异常/可选卷缺席之外
#      的降级情形）——备份可用但必须有人看
#
# 依赖：docker CLI、python3 3.8+、jq、tar、gzip、sha256sum 或 shasum；
#       异地上传另需 rsync。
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

# 环境变量快照（PR #31 评审 P2-2 返修）：文档化优先级是「命令行 > 环境变量 >
# 配置文件 > 内置默认」，但 source 是无条件赋值——配置文件会把调用方传入的
# 环境变量整体覆盖，优先级反了（实证：release.sh 经环境变量传入的发布专用
# 备份根会被 /etc/yx-backup.conf 静默改道）。修法：source 前快照环境里的值，
# source 后逐键恢复——环境变量重新压过配置文件；命令行参数最后解析不受影响。
# 不用 eval 间接展开：这个脚本离密钥最近，逐键显式代码是可审计性的代价。
SNAP_OUTPUT_ROOT_SET=0;   [ "${YX_BACKUP_OUTPUT_ROOT+x}" = x ]           && { SNAP_OUTPUT_ROOT=$YX_BACKUP_OUTPUT_ROOT; SNAP_OUTPUT_ROOT_SET=1; }
SNAP_DATABASES_SET=0;     [ "${YX_BACKUP_DATABASES+x}" = x ]             && { SNAP_DATABASES=$YX_BACKUP_DATABASES; SNAP_DATABASES_SET=1; }
SNAP_ETC_YX_DIR_SET=0;    [ "${YX_BACKUP_ETC_YX_DIR+x}" = x ]            && { SNAP_ETC_YX_DIR=$YX_BACKUP_ETC_YX_DIR; SNAP_ETC_YX_DIR_SET=1; }
SNAP_HELPER_IMAGE_SET=0;  [ "${YX_BACKUP_HELPER_IMAGE+x}" = x ]          && { SNAP_HELPER_IMAGE=$YX_BACKUP_HELPER_IMAGE; SNAP_HELPER_IMAGE_SET=1; }
SNAP_COMPOSE_PRJ_SET=0;   [ "${YX_BACKUP_COMPOSE_PROJECT+x}" = x ]       && { SNAP_COMPOSE_PRJ=$YX_BACKUP_COMPOSE_PROJECT; SNAP_COMPOSE_PRJ_SET=1; }
SNAP_VOLUMES_SET=0;       [ "${YX_BACKUP_VOLUMES+x}" = x ]               && { SNAP_VOLUMES=$YX_BACKUP_VOLUMES; SNAP_VOLUMES_SET=1; }
SNAP_REMOTE_SET=0;        [ "${YX_BACKUP_REMOTE+x}" = x ]                && { SNAP_REMOTE=$YX_BACKUP_REMOTE; SNAP_REMOTE_SET=1; }
SNAP_REMOTE_OPTS_SET=0;   [ "${YX_BACKUP_REMOTE_OPTS+x}" = x ]           && { SNAP_REMOTE_OPTS=$YX_BACKUP_REMOTE_OPTS; SNAP_REMOTE_OPTS_SET=1; }
SNAP_PRUNE_KEEP_SET=0;    [ "${YX_BACKUP_PRUNE_KEEP+x}" = x ]            && { SNAP_PRUNE_KEEP=$YX_BACKUP_PRUNE_KEEP; SNAP_PRUNE_KEEP_SET=1; }
SNAP_ALLOW_MISSING_SET=0; [ "${YX_BACKUP_ALLOW_MISSING_ETC_YX+x}" = x ]  && { SNAP_ALLOW_MISSING=$YX_BACKUP_ALLOW_MISSING_ETC_YX; SNAP_ALLOW_MISSING_SET=1; }
if [ -f "$CONFIG_FILE" ]; then
  perms=$(stat -c '%a' "$CONFIG_FILE" 2>/dev/null || stat -f '%Lp' "$CONFIG_FILE" 2>/dev/null || echo "unknown")
  # 配置文件可能含远端信息，拒绝 group/other 可读的权限位
  case "$perms" in
    600|400|640|440) : ;;
    *) err "配置文件 $CONFIG_FILE 权限 $perms 过宽（需 0600/0640 或更严），拒绝读取"; exit 1 ;;
  esac
  # shellcheck disable=SC1090
  . "$CONFIG_FILE"
  # 恢复环境变量优先级：环境里设过的键压回配置文件之上
  [ "$SNAP_OUTPUT_ROOT_SET" = 1 ]   && YX_BACKUP_OUTPUT_ROOT=$SNAP_OUTPUT_ROOT
  [ "$SNAP_DATABASES_SET" = 1 ]     && YX_BACKUP_DATABASES=$SNAP_DATABASES
  [ "$SNAP_ETC_YX_DIR_SET" = 1 ]    && YX_BACKUP_ETC_YX_DIR=$SNAP_ETC_YX_DIR
  [ "$SNAP_HELPER_IMAGE_SET" = 1 ]  && YX_BACKUP_HELPER_IMAGE=$SNAP_HELPER_IMAGE
  [ "$SNAP_COMPOSE_PRJ_SET" = 1 ]   && YX_BACKUP_COMPOSE_PROJECT=$SNAP_COMPOSE_PRJ
  [ "$SNAP_VOLUMES_SET" = 1 ]       && YX_BACKUP_VOLUMES=$SNAP_VOLUMES
  [ "$SNAP_REMOTE_SET" = 1 ]        && YX_BACKUP_REMOTE=$SNAP_REMOTE
  [ "$SNAP_REMOTE_OPTS_SET" = 1 ]   && YX_BACKUP_REMOTE_OPTS=$SNAP_REMOTE_OPTS
  [ "$SNAP_PRUNE_KEEP_SET" = 1 ]    && YX_BACKUP_PRUNE_KEEP=$SNAP_PRUNE_KEEP
  [ "$SNAP_ALLOW_MISSING_SET" = 1 ] && YX_BACKUP_ALLOW_MISSING_ETC_YX=$SNAP_ALLOW_MISSING
fi
unset SNAP_OUTPUT_ROOT SNAP_OUTPUT_ROOT_SET SNAP_DATABASES SNAP_DATABASES_SET \
      SNAP_ETC_YX_DIR SNAP_ETC_YX_DIR_SET SNAP_HELPER_IMAGE SNAP_HELPER_IMAGE_SET \
      SNAP_COMPOSE_PRJ SNAP_COMPOSE_PRJ_SET SNAP_VOLUMES SNAP_VOLUMES_SET \
      SNAP_REMOTE SNAP_REMOTE_SET SNAP_REMOTE_OPTS SNAP_REMOTE_OPTS_SET \
      SNAP_PRUNE_KEEP SNAP_PRUNE_KEEP_SET SNAP_ALLOW_MISSING SNAP_ALLOW_MISSING_SET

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
COMPOSE_PROJECT=${YX_BACKUP_COMPOSE_PROJECT:-yx-cloud}
# 默认声明卷：生产真实 docker 卷名（compose 项目名 yx-cloud 前缀）。
# 语义两分：
#   required（无 ? 后缀）= 核心卷——缺失按失败处理。清单对齐
#     prod-snapshot/2026-12-21 的生产原样 compose（9 个卷）；handbook-registry/
#     store 虽在主干 base compose 里，但对应服务从未部署，不属于核心卷。
#   optional（? 后缀）= 可选服务卷（pilot/overlay/未部署服务）——缺席是
#     「不适用」不是缺失，如实记录不判失败；一旦部署，compose 标签发现
#     机制会自动覆盖归档。
if [ -n "${YX_BACKUP_VOLUMES:-}" ]; then
  read -r -a VOLUME_ENTRIES <<< "$YX_BACKUP_VOLUMES"
else
  VOLUME_ENTRIES=(
    yx-cloud_spawner-pgdata yx-cloud_litellm-pgdata yx-cloud_image-quota-redis
    yx-cloud_study-data yx-cloud_web-proxy-log yx-cloud_press-spool
    yx-cloud_browser-log yx-cloud_photo-deck-data yx-cloud_caddy-data
    "yx-cloud_handbook-registry?" "yx-cloud_handbook-store?" "yx-cloud_study-pgdata?"
    "yx-cloud_a5-paid-receipts?" "yx-cloud_handbook-keys?"
  )
fi
REMOTE=${YX_BACKUP_REMOTE:-}
REMOTE_OPTS=${YX_BACKUP_REMOTE_OPTS:-}
PRUNE_KEEP=${CLI_PRUNE_KEEP:-${YX_BACKUP_PRUNE_KEEP:-8}}
[ "$CLI_NO_PRUNE" = 1 ] && PRUNE_KEEP=0

case "$PRUNE_KEEP" in ''|*[!0-9]*) err "PRUNE_KEEP 必须是非负整数，当前: $PRUNE_KEEP"; exit 2 ;; esac

jq_str() { python3 -c 'import json,sys; print(json.dumps(sys.argv[1], ensure_ascii=False))' "$1"; }

# ── 卷清单收集 ───────────────────────────────────────────────────────────
# 输出两列格式 "entry<TAB>required|optional|discovered"；声明卷是预期
# （required 缺失=失败），discovered 是事实（存在才会被发现，无缺失概念）。
collect_volumes() {
  local entry vol tmp base
  tmp=$(mktemp)
  chmod 600 "$tmp"
  for entry in "${VOLUME_ENTRIES[@]}"; do
    case "$entry" in
      *\?) base=${entry%?}; printf '%s\toptional\n' "$base" >> "$tmp" ;;
      /*)  printf '%s\trequired\n' "$entry" >> "$tmp" ;;
      *[!a-zA-Z0-9_.-]*|'') rm -f "$tmp"; err "卷名含非法字符，拒绝: $entry"; exit 2 ;;
      *)   printf '%s\trequired\n' "$entry" >> "$tmp" ;;
    esac
  done
  # compose 项目卷自动发现（声明卷若在列，会被后面的去重合并；
  # 发现的卷一律视为存在，required 语义以声明为准）
  docker volume ls --filter "label=com.docker.compose.project=$COMPOSE_PROJECT" \
    --format '{{.Name}}' 2>/dev/null | while IFS= read -r vol; do
      [ -n "$vol" ] && printf '%s\tdiscovered\n' "$vol" >> "$tmp"
    done
  # label yx.spawner.managed=true 的实例卷（租户/预热数据卷）
  docker volume ls --filter label=yx.spawner.managed=true \
    --format '{{.Name}}' 2>/dev/null | while IFS= read -r vol; do
      [ -n "$vol" ] && printf '%s\tdiscovered\n' "$vol" >> "$tmp"
    done
  # 合并：同一卷出现多次时 required 优先于 optional 优先于 discovered
  LC_ALL=C sort "$tmp" | awk -F'\t' '
    { if (!(($1 in seen))) { seen[$1]=$2; order[++n]=$1 }
      else if (seen[$1] != "required" && $2 == "required") seen[$1]="required"
      else if (seen[$1] == "discovered" && $2 == "optional") seen[$1]="optional" }
    END { for (i=1;i<=n;i++) printf "%s\t%s\n", order[i], seen[order[i]] }' | LC_ALL=C sort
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
if [ -e "$DEST" ]; then
  # 秒级时间戳碰撞（并发/连跑）：加随机后缀，绝不共用目录
  TS="$TS-$(python3 -c 'import secrets; print(secrets.token_hex(2))')"
  DEST="$OUTPUT_ROOT/$TS"
fi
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
# set -u 下必须显式初始化：无失败时该变量不存在，展开会直接终止脚本
DB_FAILED_ITEMS=""
for spec in "${DATABASES[@]}"; do
  IFS=':' read -r label container user db <<< "$spec"
  if [ -z "$label" ] || [ -z "$container" ] || [ -z "$user" ] || [ -z "$db" ]; then
    err "数据库规格格式错误（应为 label:container:user:db）: $spec"
    DB_FAILED=1
    DB_FAILED_ITEMS="$DB_FAILED_ITEMS db:malformed-spec"
    continue
  fi
  if dump_one_db "$label" "$container" "$user" "$db"; then
    DB_OK="$DB_OK$spec"$'\n'
  else
    DB_FAILED=1
    DB_FAILED_ITEMS="$DB_FAILED_ITEMS db:$label"
  fi
done

# ── 数据卷打包 ───────────────────────────────────────────────────────────
VOLUMES_JSON=""
VOL_MISSING_REQUIRED=""
VOL_MISSING_OPTIONAL=""
VOL_FAILED=""
TAR_WARN_ENTRIES=""

# tar 告警分类（GNU tar，大小写不敏感——1.34/1.35 实测 `File removed before
# we read it` 大写 F 而 `file changed` 小写，逐版本措辞不一，统一小写化再匹配）：
#   file changed/removed/unchanged、socket ignored、directory is new/renamed
#   是活跃卷的常态——归档仍可用（内容截至读取时刻），归警告路径
#   （volumesReadWarnings → partial_warnings → exit 4），不阻断备份也不阻断上传。
#   退出码语义：exit 2+ 是 fatal 永远硬失败；exit 1 必须有 stderr 佐证
#   「读取中变更」类消息——空 stderr 的 rc 1（SIGPIPE 等路径）不可信，按硬失败；
#   任何不匹配良性模式的行都否决 benign（宁可响亮失败不可静默放行）。
tar_stderr_is_benign() {
  # $1=tar stderr 文件；$2=tar 退出码。返回 0 表示 benign（纯警告路径）。
  local f=$1 rc=$2 line lower benign=1
  if [ "$rc" != "0" ] && [ "$rc" != "1" ]; then
    return 1
  fi
  if [ "$rc" = "1" ] && [ ! -s "$f" ]; then
    # 空 stderr 的非零 tar：不知道发生了什么，绝不能当良性
    return 1
  fi
  [ -s "$f" ] || return 0
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    lower=$(printf '%s' "$line" | tr 'A-Z' 'a-z')
    case "$lower" in
      *"file changed as we read it"*) : ;;
      *"file removed before we read it"*) : ;;
      *"file is unchanged; not dumped"*) : ;;
      *"socket ignored"*) : ;;
      *"directory is new"*) : ;;
      *"directory has been renamed"*) : ;;
      *) benign=0 ;;
    esac
  done < "$f"
  [ "$benign" = 1 ]
}

# find 计数五分类：文件/目录/符号链接/其他可归档条目（fifo、块/字符设备）/
# socket。GNU tar 行为实证（1.35）：fifo 归档为成员、socket 只发
# 「socket ignored」不产成员——socket 必须单列，计入成员会让 verify 恒失败。
count_fs_entries() {
  # $1=路径；输出 "files dirs links others sockets"
  local p=$1 f d l o s
  f=$(find "$p" -type f 2>/dev/null | wc -l | tr -d ' ')
  d=$(find "$p" -type d 2>/dev/null | wc -l | tr -d ' ')
  l=$(find "$p" -type l 2>/dev/null | wc -l | tr -d ' ')
  s=$(find "$p" -type s 2>/dev/null | wc -l | tr -d ' ')
  o=$(find "$p" ! -type f ! -type d ! -type l ! -type s 2>/dev/null | wc -l | tr -d ' ')
  printf '%s %s %s %s %s' "${f:-0}" "${d:-0}" "${l:-0}" "${o:-0}" "${s:-0}"
}

# tar|gzip 管道的统一判卷（两条打包分支共用）：
#   gzip 非零退出或有错误输出 → 硬失败（截断/磁盘满/写错误的坏归档绝不进入
#     ok/上传路径；评审实证：空 tar stderr + gzip 截断曾假绿灯 exit 0 上传）。
#   gzip rc=0 但产物 gzip -t 不过 → 硬失败（完整性自验，宁严勿宽）。
#   产物为空 → 硬失败。
#   tar 按 tar_stderr_is_benign 分类：benign 且有 stderr → 警告路径；
#   否则硬失败。失败产物一律删除——半成品 tar.gz 没有恢复价值，留着只会
#   被误当完整归档。
settle_archive() {
  # $1=entry $2=tar_rc $3=gzip_rc $4=tar_err文件 $5=gz_err文件 $6=产物文件
  # 返回 0=成功（可能带警告）/ 1=硬失败（产物已删）
  local entry=$1 tar_rc=$2 gzip_rc=$3 tar_err=$4 gz_err=$5 out=$6
  if [ "$gzip_rc" != "0" ]; then
    err "卷打包失败: $entry（gzip 压缩/写入失败 rc=$gzip_rc——疑似磁盘满或文件大小限制，产物不完整已删除）"
    rm -f "$out" "$tar_err" "$gz_err"
    return 1
  fi
  if [ -s "$gz_err" ]; then
    err "卷打包失败: $entry（gzip 有错误输出，产物不可信已删除）"
    rm -f "$out" "$tar_err" "$gz_err"
    return 1
  fi
  if [ ! -s "$out" ]; then
    err "卷打包失败: $entry（产物为空）"
    rm -f "$out" "$tar_err" "$gz_err"
    return 1
  fi
  if ! gzip -t "$out" 2>/dev/null; then
    err "卷打包失败: $entry（gzip -t 完整性自验失败，产物已损坏，已删除）"
    rm -f "$out" "$tar_err" "$gz_err"
    return 1
  fi
  if tar_stderr_is_benign "$tar_err" "$tar_rc"; then
    if [ -s "$tar_err" ]; then
      err "警告: $entry 打包中有文件读取异常（卷在写入中/含特殊文件），产物截至读取时刻可用，已记入 volumesReadWarnings"
      TAR_WARN_ENTRIES="$TAR_WARN_ENTRIES$entry"$'\n'
    fi
    rm -f "$tar_err" "$gz_err"
    return 0
  fi
  err "卷打包失败: $entry（tar 退出码 $tar_rc 且 stderr 非「读取中变更」类，按硬失败处理）"
  rm -f "$out" "$tar_err" "$gz_err"
  return 1
}

archive_volume() {
  local entry=$1
  local safe out files dirs links others sockets tar_rc gzip_rc count_out
  safe=$(printf '%s' "$entry" | sed 's#[^a-zA-Z0-9_.-]#_#g')
  out="$DEST/vol-$safe.tar.gz"
  rm -f "$out" 2>/dev/null || true
  if [ -d "$entry" ]; then
    # 宿主机路径（本机/演示用）。PIPESTATUS 分别捕获 tar 与 gzip 的退出码——
    # 整条管道的 pipefail 退出码分不清是谁失败，而 gzip 被截断时 tar 常常
    # 正常退出 stderr 为空，混在一起判会把坏归档当好（评审实证 ulimit -f）。
    tar -C "$entry" -cf - . 2>"$out.tarerr" | gzip -1 2>"$out.gzerr" > "$out"
    # 必须一行多赋值：单独执行第一条赋值命令本身就会重置 PIPESTATUS
    tar_rc=${PIPESTATUS[0]} gzip_rc=${PIPESTATUS[1]}
    settle_archive "$entry" "$tar_rc" "$gzip_rc" "$out.tarerr" "$out.gzerr" "$out" || return 1
    read -r files dirs links others sockets < <(count_fs_entries "$entry")
  else
    docker volume inspect "$entry" >/dev/null 2>&1 || return 2
    # docker 卷：临时 helper 容器只读挂载产出未压缩 tar 流，gzip 在宿主机
    # 侧完成——容器内 sh 无 pipefail，tar 的退出码不能被 gzip 吞掉。
    docker run --rm \
        --user "$(id -u):$(id -g)" \
        -v "$entry:/vol:ro" \
        --entrypoint tar \
        "$HELPER_IMAGE" \
        -C /vol -cf - . 2>"$out.tarerr" | gzip -1 2>"$out.gzerr" > "$out"
    # 必须一行多赋值：单独执行第一条赋值命令本身就会重置 PIPESTATUS
    tar_rc=${PIPESTATUS[0]} gzip_rc=${PIPESTATUS[1]}
    settle_archive "$entry" "$tar_rc" "$gzip_rc" "$out.tarerr" "$out.gzerr" "$out" || return 1
    # 文件/目录/链接/其他/socket 计数（只读挂载，只输出计数不输出任何路径）。
    # 容器内 /bin/sh 是 dash：不支持 ${var//pattern/} 替换（Bad substitution
    # 会静默杀死整条命令，实证 2026-12-21）——计数输出保持朴素 echo，净化在
    # 宿主机侧做。输出先收进变量再经 heredoc 喂给 read（read 对无换行结尾的
    # 输入返回非零，直接 process substitution 会误触 fallback 把真计数清零）。
    count_out=$(docker run --rm -v "$entry:/vol:ro" --entrypoint sh "$HELPER_IMAGE" \
      -c 'f=$(find /vol -type f 2>/dev/null | wc -l); d=$(find /vol -type d 2>/dev/null | wc -l); l=$(find /vol -type l 2>/dev/null | wc -l); s=$(find /vol -type s 2>/dev/null | wc -l); o=$(find /vol ! -type f ! -type d ! -type l ! -type s 2>/dev/null | wc -l); echo "$f $d $l $o $s"' 2>/dev/null)
    files=0; dirs=0; links=0; others=0; sockets=0
    read -r files dirs links others sockets <<EOF
$count_out
EOF
    case "$files" in ''|*[!0-9]*) files=0 ;; esac
    case "$dirs" in ''|*[!0-9]*) dirs=0 ;; esac
    case "$links" in ''|*[!0-9]*) links=0 ;; esac
    case "$others" in ''|*[!0-9]*) others=0 ;; esac
    case "$sockets" in ''|*[!0-9]*) sockets=0 ;; esac
  fi
  chmod 600 "$out" 2>/dev/null || true
  entry_json=$(printf '{"entry":%s,"file":%s,"files":%s,"dirs":%s,"links":%s,"others":%s,"sockets":%s}' \
    "$(jq_str "$entry")" "$(jq_str "$(basename "$out")")" "${files:-0}" "${dirs:-0}" "${links:-0}" "${others:-0}" "${sockets:-0}")
  VOLUMES_JSON="$VOLUMES_JSON$entry_json"$'\n'
  log "卷 $entry: 打包完成（文件 ${files:-?} / 目录 ${dirs:-?} / 链接 ${links:-0} / socket ${sockets:-0}）"
  return 0
}

while IFS=$'\t' read -r entry volkind; do
  [ -z "$entry" ] && continue
  archive_volume "$entry"
  rc=$?
  case $rc in
    0) : ;;
    2)
      if [ "$volkind" = "required" ]; then
        VOL_MISSING_REQUIRED="$VOL_MISSING_REQUIRED$entry"$'\n'
        err "声明的预期卷不存在（按失败处理）: $entry"
      elif [ "$volkind" = "discovered" ]; then
        # discovered 是当时存在的事实不是声明可选卷：扫描后被删除是竞态
        # 异常（实例滚动正好命中），记警告不算「不适用」缺席
        err "警告: 卷在扫描后被删除/重建，本次未备份（实例滚动竞态，下轮备份会覆盖）: $entry"
        TAR_WARN_ENTRIES="$TAR_WARN_ENTRIES$entry(vanished)"$'\n'
      else
        VOL_MISSING_OPTIONAL="$VOL_MISSING_OPTIONAL$entry"$'\n'
        log "可选卷不存在（如实记录，不判失败）: $entry"
      fi
      ;;
    *) VOL_FAILED="$VOL_FAILED$entry"$'\n' ;;
  esac
done <<EOF
$ALL_VOLUMES
EOF

# ── /etc/yx 密钥目录 ────────────────────────────────────────────────────
# /etc/yx 是灾后重建的根（浏览器证明密钥、上游密钥、签发密钥全在里面）。
# 缺失或打包失败按硬失败处理——除非显式 YX_BACKUP_ALLOW_MISSING_ETC_YX=1
# （明确选择不要密钥备份的环境，走 partial_warnings 警告路径）。
ETC_YX_STATUS="absent"
ETC_YX_FILES=0
ETC_YX_DIRS=0
ETC_YX_LINKS=0
ETC_YX_OTHERS=0
ETC_YX_SOCKETS=0
ETC_ABSENT_ALLOWED=0
ALLOW_MISSING_ETC=${YX_BACKUP_ALLOW_MISSING_ETC_YX:-0}
if [ -d "$YX_ETC_DIR" ]; then
  # pipefail 下 tar 或 gzip 任一失败整条管道非零——/etc/yx 是静态目录，
  # file changed 在这里本身就是异常，不需要卷那样的警告分类。
  if tar -C "$YX_ETC_DIR" -cf - . 2>/dev/null | gzip -1 > "$DEST/etc-yx.tar.gz" \
     && [ -s "$DEST/etc-yx.tar.gz" ] && gzip -t "$DEST/etc-yx.tar.gz" 2>/dev/null; then
    read -r ETC_YX_FILES ETC_YX_DIRS ETC_YX_LINKS ETC_YX_OTHERS ETC_YX_SOCKETS < <(count_fs_entries "$YX_ETC_DIR")
    chmod 600 "$DEST/etc-yx.tar.gz" 2>/dev/null || true
    ETC_YX_STATUS="archived"
    log "$YX_ETC_DIR: 打包完成（$ETC_YX_FILES 个文件，内容不打印）"
  else
    err "$YX_ETC_DIR 打包失败（含压缩/完整性自验）"
    rm -f "$DEST/etc-yx.tar.gz"
    VOL_FAILED="$VOL_FAILED$YX_ETC_DIR"$'\n'
  fi
else
  if [ "$ALLOW_MISSING_ETC" = "1" ]; then
    err "警告: 密钥目录 $YX_ETC_DIR 不存在（YX_BACKUP_ALLOW_MISSING_ETC_YX=1 显式允许），本次产物不含密钥目录"
    ETC_ABSENT_ALLOWED=1
  else
    err "密钥目录 $YX_ETC_DIR 不存在——/etc/yx 是灾后重建的根，按硬失败处理（确需允许请显式设 YX_BACKUP_ALLOW_MISSING_ETC_YX=1）"
    VOL_FAILED="$VOL_FAILED$YX_ETC_DIR(absent)"$'\n'
  fi
fi

# ── 清单 JSON 片段组装 ──────────────────────────────────────────────────
DB_JSON=$(printf '%s' "$DB_OK" | grep -v '^$' | while IFS= read -r spec; do
  IFS=':' read -r label container user db <<< "$spec"
  printf '{"label":%s,"container":%s,"user":%s,"db":%s,"dumpFile":"pg-%s.dump","countsFile":"pg-%s.counts.txt"}' \
    "$(jq_str "$label")" "$(jq_str "$container")" "$(jq_str "$user")" "$(jq_str "$db")" "$label" "$label"
  printf '\n'
done | jq -s '.')
VOL_JSON=$(printf '%s' "$VOLUMES_JSON" | grep -v '^$' | jq -s '.')
MISSING_REQ_JSON=$(printf '%s' "$VOL_MISSING_REQUIRED" | grep -v '^$' | jq -R . | jq -s '.')
MISSING_OPT_JSON=$(printf '%s' "$VOL_MISSING_OPTIONAL" | grep -v '^$' | jq -R . | jq -s '.')
TAR_WARN_JSON=$(printf '%s' "$TAR_WARN_ENTRIES" | grep -v '^$' | jq -R . | jq -s '.')
# failedItems：打包失败的卷 + etc-yx 失败 + 缺失的声明卷 + 失败的数据库
FAILED_LIST_FILE=$(mktemp)
chmod 600 "$FAILED_LIST_FILE"
{
  printf '%s' "$VOL_FAILED" | grep -v '^$'
  printf '%s' "$VOL_MISSING_REQUIRED" | grep -v '^$'
  for item in $DB_FAILED_ITEMS; do printf '%s\n' "$item"; done
} > "$FAILED_LIST_FILE" 2>/dev/null
FAILED_JSON=$(grep -v '^$' "$FAILED_LIST_FILE" 2>/dev/null | jq -R . | jq -s '.')
rm -f "$FAILED_LIST_FILE"

VOL_DONE_COUNT=$(printf '%s' "$VOL_JSON" | jq 'length')

if [ -n "$(printf '%s' "$VOL_FAILED" | grep -v '^$')" ] || [ "$DB_FAILED" = 1 ] \
   || [ -n "$(printf '%s' "$VOL_MISSING_REQUIRED" | grep -v '^$')" ]; then
  OVERALL="failed"
elif [ -n "$(printf '%s' "$TAR_WARN_ENTRIES" | grep -v '^$')" ] || [ "$ETC_ABSENT_ALLOWED" = "1" ]; then
  OVERALL="partial_warnings"
else
  OVERALL="ok"
fi

# ── manifest（先于异地上传——异地副本必须是完整可校验的产物）─────────────
# 配置了异地目标时，上传前 manifest 的 offsite.status 记为 pending；
# 上传完成后本地改写为终态并补传，使异地副本的 manifest 也是终态、
# 异地副本可直接通过 restore-verify。
if [ "$OVERALL" = "failed" ]; then
  OFFSITE_STATUS="skipped"
  OFFSITE_DETAIL="本地备份存在失败项，不触发异地上传（避免传播半成品）"
elif [ -z "$REMOTE" ]; then
  OFFSITE_STATUS="not_configured"
  OFFSITE_DETAIL="未配置 YX_BACKUP_REMOTE —— 备份只有本机副本，整机丢失即不可恢复"
  err "警告: 未配置异地目标（YX_BACKUP_REMOTE）——本次备份只有本机副本，无异地副本"
else
  OFFSITE_STATUS="pending"
  OFFSITE_DETAIL="上传进行中（上传完成后本地与异地都会被改写为终态）"
fi

python3 - "$DEST" "$TS" "$OVERALL" "$DB_JSON" "$VOL_JSON" "$MISSING_REQ_JSON" "$MISSING_OPT_JSON" "$TAR_WARN_JSON" "$FAILED_JSON" "$ETC_YX_STATUS" "$ETC_YX_FILES" "$ETC_YX_DIRS" "$ETC_YX_LINKS" "$ETC_YX_OTHERS" "$ETC_YX_SOCKETS" "$OFFSITE_STATUS" "$OFFSITE_DETAIL" "$REMOTE" "$ETC_ABSENT_ALLOWED" <<'PYEOF'
import json, sys, os, socket
(dest, ts, overall, db_json, vol_json, missing_req_json, missing_opt_json,
 tar_warn_json, failed_json, etc_status, etc_files, etc_dirs, etc_links, etc_others,
 etc_sockets, offsite_status, offsite_detail, remote, etc_absent_allowed) = sys.argv[1:20]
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
    "volumesMissing": json.loads(missing_req_json) if missing_req_json else [],
    "volumesOptionalAbsent": json.loads(missing_opt_json) if missing_opt_json else [],
    "volumesReadWarnings": json.loads(tar_warn_json) if tar_warn_json else [],
    "failedItems": json.loads(failed_json) if failed_json else [],
    "etcYx": {"status": etc_status, "files": int(etc_files), "dirs": int(etc_dirs),
              "links": int(etc_links), "others": int(etc_others),
              "sockets": int(etc_sockets),
              "file": "etc-yx.tar.gz" if etc_status == "archived" else None},
    "offsite": {"status": offsite_status, "detail": offsite_detail,
                "target": remote or None},
    "artifactBytes": sizes,
    "warnings": [],
}
missing_req = json.loads(missing_req_json) if missing_req_json else []
tar_warn = json.loads(tar_warn_json) if tar_warn_json else []
if missing_req:
    manifest["warnings"].append("声明的预期卷缺失（按失败处理）: " + ", ".join(missing_req))
if tar_warn:
    manifest["warnings"].append("打包中有文件读取异常的卷: " + ", ".join(tar_warn))
if etc_absent_allowed == "1":
    # 显式允许缺密钥目录走独立 warnings 文案，不混进 volumesReadWarnings——
    # 它不是卷，污染按卷读取该字段的消费者
    manifest["warnings"].append("密钥目录缺席（YX_BACKUP_ALLOW_MISSING_ETC_YX=1 显式允许）：产物不含 /etc/yx")
if overall == "failed":
    manifest["warnings"].append("备份存在失败项，见 failedItems")
if offsite_status == "not_configured":
    manifest["warnings"].append("未配置异地目标：备份只有本机副本")
with open(os.path.join(dest, "manifest.json"), "w") as fh:
    json.dump(manifest, fh, ensure_ascii=False, indent=2)
    fh.write("\n")
os.chmod(os.path.join(dest, "manifest.json"), 0o600)
PYEOF
[ -s "$DEST/manifest.json" ] || { err "manifest.json 写入失败"; exit 1; }

# ── 校验和（覆盖全部产物含 manifest.json 自身；sha256sum 优先，shasum 兜底）
(
  cd "$DEST" || exit 1
  for f in $(ls *.dump *.tar.gz *.counts.txt manifest.json 2>/dev/null | LC_ALL=C sort); do
    if command -v sha256sum >/dev/null 2>&1; then
      sha256sum "$f"
    else
      shasum -a 256 "$f"
    fi
  done > SHA256SUMS
)
if [ ! -s "$DEST/SHA256SUMS" ]; then
  err "SHA256SUMS 生成失败"
  exit 1
fi
chmod 600 "$DEST/SHA256SUMS" 2>/dev/null || true

# ── 异地上传（manifest 与校验和已就绪，异地副本是完整产物）──────────────
if [ "$OFFSITE_STATUS" = "pending" ]; then
  if ! command -v rsync >/dev/null 2>&1; then
    OFFSITE_STATUS="failed"
    OFFSITE_DETAIL="已配置异地目标但本机没有 rsync"
    err "异地上传失败: 缺少 rsync"
  else
    # REMOTE 形如 host:/path（经 ssh）或无冒号的本地路径（本地 rsync，用于演练）。
    # 目标描述会写进 manifest；凭据不在其中（走 ssh 密钥/agent）。
    case "$REMOTE" in
      *:*) RSYNC_E="-e ssh" ;;
      *)   RSYNC_E="" ;;
    esac
    # shellcheck disable=SC2086
    if rsync -a --chmod=D700,F600 $RSYNC_E $REMOTE_OPTS "$DEST/" "$REMOTE/$TS/"; then
      OFFSITE_STATUS="uploaded"
      OFFSITE_DETAIL="rsync 完成"
      log "异地上传完成: $REMOTE/$TS/"
    else
      OFFSITE_STATUS="failed"
      OFFSITE_DETAIL="rsync 执行失败"
      err "异地上传失败: rsync 到 $REMOTE 未成功"
    fi
    # 上传结果写回本地 manifest（pending → 终态），重算校验和行；
    # 成功上传时把终态 manifest + SHA256SUMS 补传到异地——异地副本
    # 因此是完整可校验的产物（restore-verify 可直接对异地副本运行）。
    python3 - "$DEST/manifest.json" "$OFFSITE_STATUS" "$OFFSITE_DETAIL" <<'PYEOF'
import json, sys, os
path, status, detail = sys.argv[1:4]
with open(path) as fh:
    m = json.load(fh)
m["offsite"]["status"] = status
m["offsite"]["detail"] = detail
m["warnings"] = [w for w in m["warnings"] if w != "未配置异地目标：备份只有本机副本"]
if status != "uploaded":
    m["warnings"].append("异地上传未完成：备份只有本机副本")
with open(path, "w") as fh:
    json.dump(m, fh, ensure_ascii=False, indent=2)
    fh.write("\n")
os.chmod(path, 0o600)
PYEOF
    ( cd "$DEST" && {
        grep -v ' manifest\.json$' SHA256SUMS 2>/dev/null
        if command -v sha256sum >/dev/null 2>&1; then sha256sum manifest.json; else shasum -a 256 manifest.json; fi
      } > SHA256SUMS.new && mv SHA256SUMS.new SHA256SUMS )
    chmod 600 "$DEST/SHA256SUMS" 2>/dev/null || true
    if [ "$OFFSITE_STATUS" = "uploaded" ]; then
      # 终态 manifest 补传：必须用 --checksum——首次上传与 python 重写可能落在
      # 同一秒且文件大小相同，rsync 默认的 mtime+size 快速检查会误判"没变"而跳过
      # shellcheck disable=SC2086
      rsync -a --checksum --chmod=D700,F600 $RSYNC_E $REMOTE_OPTS "$DEST/manifest.json" "$DEST/SHA256SUMS" "$REMOTE/$TS/" 2>/dev/null \
        || err "警告: 终态 manifest 补传失败（异地副本 manifest 停留在 pending 状态，数据产物完整）"
    fi
  fi
fi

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
MISSING_REQ_COUNT=$(printf '%s' "$MISSING_REQ_JSON" | jq 'length')
if [ "$OVERALL" = "failed" ]; then
  err "备份未完整完成（失败项见 manifest.json 的 failedItems），产物保留于 $DEST 供排查"
  exit 1
fi
if [ "$OFFSITE_STATUS" = "failed" ]; then
  err "备份完成但异地上传失败（本机副本保留于 $DEST，${TOTAL_BYTES}K）"
  exit 2
fi
log "备份完成: $DEST（约 ${TOTAL_BYTES}K，数据库 $(printf '%s' "$DB_JSON" | jq 'length') 个，卷 ${VOL_DONE_COUNT} 个，etc-yx=$ETC_YX_STATUS，异地=$OFFSITE_STATUS，缺失声明卷=${MISSING_REQ_COUNT}）"
if [ "$OVERALL" = "partial_warnings" ]; then
  err "警告: 备份不完整（partial_warnings，详见 manifest warnings）——需要人工核对"
  exit 4
fi
[ "$OFFSITE_STATUS" = "not_configured" ] && exit 3
exit 0
