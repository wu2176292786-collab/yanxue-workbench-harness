#!/usr/bin/env bash
# 构建种子供给（工作包 1-1 返修）：按 sources.txt 取回缺失/损坏的种子文件，
# 完成后自动用 verify.sh 复检（哈希不符即失败，不产出不可信种子）。
#
#   bash deploy/cloud/seeds/provision.sh <仓库根>
#
# 幂等：已通过校验的条目跳过（pip 组逐文件按哈希判定，损坏即整组重下）。
# 需要 curl、unzip、node（gz-from-raw）、python3+pip（wheelhouse）。
# wheelhouse 下载是交叉目标（manylinux x86_64），在任意平台主机上执行均可。
#
# 干净树保证：本脚本绝不改写受版本控制的文件——gen-templates 需要的 tsx
# 在临时目录独立安装（npm 9 会在服务器目录 npm install 时改写
# package-lock.json，provision 后门禁会以「工作树不干净」拒绝部署，PR #30
# 第二轮评审实证自锁）。selftest.sh 对 provision 后 git status 干净有断言。

set -euo pipefail

REPO_ROOT="$(cd "${1:-.}" && pwd)"
HERE="$(cd "$(dirname "$0")" && pwd)"
SOURCES="$HERE/sources.txt"

fail() { echo "[seeds] FAIL: $*" >&2; exit 1; }

# 先跑一遍校验收集失败条目对应的目录——简化实现：逐条按 manifest 判定。
need() {
  # $1 = 相对路径；缺失或哈希不符返回 0（需要补），否则返回 1。
  # 与 verify.sh 同一语义：.gz 条目锚定解压后内容。
  local path="$1" hash actual
  hash="$(grep "  $path\$" "$HERE/manifest.txt" | head -1 | cut -d' ' -f1)"
  [ -n "$hash" ] || return 0
  [ -f "$REPO_ROOT/$path" ] || return 0
  if [ "${path##*.}" = "gz" ]; then
    gunzip -t "$REPO_ROOT/$path" 2>/dev/null || return 0
    actual="$(gunzip -c "$REPO_ROOT/$path" | sha256sum | cut -d' ' -f1)"
  else
    actual="$(sha256sum "$REPO_ROOT/$path" | cut -d' ' -f1)"
  fi
  [ "$actual" = "$hash" ] || return 0
  return 1
}

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

while IFS= read -r line; do
  case "$line" in ''|'#'*) continue ;; esac
  kind="${line%%|*}"
  rest="${line#*|}"
  if [ "$kind" = "pip" ]; then
    pyver="${rest%%|*}"
    reqs="${rest#*|}"
    target_dir="study-mock/server/artwork/wheelhouse/$pyver"
    # 逐文件按 manifest 校验存在+哈希（第二轮评审 P2：只查存在会让损坏的 wheel
    # 永远修不好——verify 检出哈希不符，provision 却因「文件齐全」跳过，死循环）。
    # 全部通过才跳过；任一缺失/不符/多余则整组清空重下（pip download 不清理
    # 多余文件，不整组重下无法收敛到清单状态）。
    intact=1
    while IFS= read -r mline; do
      case "$mline" in ''|'#'*) continue ;; esac
      mhash="${mline%%  *}"
      mp="${mline#*  }"
      case "$mp" in "$target_dir/"*)
        if [ ! -f "$REPO_ROOT/$mp" ]; then intact=0; break; fi
        if [ "$(sha256sum "$REPO_ROOT/$mp" | cut -d' ' -f1)" != "$mhash" ]; then intact=0; break; fi
        ;;
      esac
    done < "$HERE/manifest.txt"
    if [ "$intact" = "1" ]; then
      # 组目录里也不允许有清单外文件（wheelhouse 整目录随 COPY server/artwork 进镜像）。
      extras_in_group="$(find "$REPO_ROOT/$target_dir" -mindepth 1 \( -type f -o -type l \) 2>/dev/null | while IFS= read -r f; do
        rel="${f#"$REPO_ROOT"/}"
        grep -q "  $rel\$" "$HERE/manifest.txt" || echo "$rel"
      done | head -1)"
      [ -z "$extras_in_group" ] || intact=0
    fi
    if [ "$intact" = "1" ]; then
      echo "[seeds] wheelhouse $pyver 全部哈希符且无多余文件，跳过"
      continue
    fi
    echo "[seeds] wheelhouse ${pyver} 缺失/损坏/有多余文件，清空整组重下（manylinux x86_64，含传递依赖）…"
    rm -rf "$REPO_ROOT/$target_dir"
    mkdir -p "$REPO_ROOT/$target_dir"
    echo "$reqs" | tr ' ' '\n' > "$TMP/req-$pyver.txt"
    python3 -m pip download -q --only-binary=:all: \
      --platform manylinux2014_x86_64 --platform manylinux_2_17_x86_64 \
      --platform manylinux_2_24_x86_64 --platform manylinux_2_27_x86_64 --platform manylinux_2_28_x86_64 \
      --python-version "3.${pyver#cp3}" --implementation cp --abi "$pyver" --abi abi3 \
      -r "$TMP/req-$pyver.txt" -d "$REPO_ROOT/$target_dir" \
      || fail "pip download $pyver 失败"
    continue
  fi

  # 文件类条目：raw / zip-member / gz-from-raw
  target="${rest%%|*}"
  url_member="${rest#*|}"
  url="${url_member%%|*}"
  member=""
  case "$url_member" in *'|'*) member="${url_member#*|}" ;; esac

  need "$target" || { echo "[seeds] $target 已就位（哈希符），跳过"; continue; }
  echo "[seeds] 取回 $target …"
  mkdir -p "$REPO_ROOT/$(dirname "$target")"
  case "$kind" in
    raw)
      curl -sfL --max-time 600 -o "$REPO_ROOT/$target" "$url" || fail "下载失败 $url"
      ;;
    zip-member)
      [ -n "$member" ] || fail "zip-member 条目缺成员名：$line"
      # 归档大小上限 512MB（评审安全面建议）：压缩炸弹/超大归档在校验前耗尽磁盘。
      curl -sfL --max-time 600 --max-filesize 536870912 -o "$TMP/pkg.zip" "$url" || fail "下载失败或归档超 512MB 上限 $url"
      rm -rf "$TMP/zx" && mkdir -p "$TMP/zx"
      # 只解出需要的成员而非整包：unzip 逐个匹配，不展开其余条目——压缩炸弹的
      # 无关条目不会被写入磁盘。在临时目录内操作（评审实证 macOS/Linux unzip 均
      # 剥离绝对路径、拒绝跟随符号链接目录，无穿越落地），find 仅作兜底定位。
      unzip -o -q "$TMP/pkg.zip" "*$member" -d "$TMP/zx" || fail "解压失败 $url"
      found="$(find "$TMP/zx" -name "$member" -type f | head -1)"
      [ -n "$found" ] || fail "zip 内找不到 $member"
      cp "$found" "$REPO_ROOT/$target"
      ;;
    gz-from-raw)
      curl -sfL --max-time 600 -o "$TMP/raw.bin" "$url" || fail "下载失败 $url"
      # 注意 node -e 的 argv 布局：没有脚本占位，业务参数从 argv[1] 开始。
      node -e '
        const fs = require("node:fs");
        const { gzipSync } = require("node:zlib");
        const [, src, dst] = process.argv;
        fs.writeFileSync(dst, gzipSync(fs.readFileSync(src), 6));
      ' "$TMP/raw.bin" "$REPO_ROOT/$target" || fail "gzip 生成失败 $target"
      ;;
    gen-templates)
      # 生成器 import 服务器真实种子模块（tsx 运行时）。⚠️ 绝不能在被版本控制的
      # 服务器目录里 npm install：npm 9 会改写 package-lock.json（删 libc 字段，
      # PR #30 第二轮评审实证），provision 之后门禁立即以「工作树不干净」拒绝——
      # 运维按 README 顺序执行必然自锁。生成器的 import 链只有 node 内建模块与
      # 服务器 .ts 源码（已核查 seed/model/errors/materials/image-capabilities），
      # 所以优先用服务器已装的 tsx；没有时在临时目录装一个独立 tsx（不碰仓库）。
      TSX="$REPO_ROOT/study-mock/server/node_modules/.bin/tsx"
      if [ ! -x "$TSX" ]; then
        if [ ! -x "$TMP/tsxenv/node_modules/.bin/tsx" ]; then
          echo "[seeds] 服务器未装依赖，在临时目录安装独立 tsx（不触碰仓库文件）…" >&2
          mkdir -p "$TMP/tsxenv"
          (cd "$TMP/tsxenv" && npm install --no-audit --no-fund --no-save tsx@4) \
            || fail "临时目录 tsx 安装失败"
        fi
        TSX="$TMP/tsxenv/node_modules/.bin/tsx"
      fi
      [ -x "$TSX" ] || fail "tsx 不可用：$TSX"
      "$TSX" "$REPO_ROOT/$url" "$REPO_ROOT/$target" || fail "模板种子生成失败"
      # 确定性自检：再生成一次比对字节，不一致说明上游种子模块引入非确定性。
      "$TSX" "$REPO_ROOT/$url" "$TMP/tpl-again.jsonl" || fail "模板种子复核生成失败"
      if ! cmp -s "$REPO_ROOT/$target" "$TMP/tpl-again.jsonl"; then
        fail "模板种子生成不确定——两次生成字节不同（检查 seed.ts 时间戳/顺序）"
      fi
      ;;
    *) fail "未知条目类型 $kind" ;;
  esac
done < "$SOURCES"

echo
echo "[seeds] 取回完成，复检："
bash "$HERE/verify.sh" "$REPO_ROOT"
