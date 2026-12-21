#!/usr/bin/env bash
# 构建种子校验（工作包 1-1 返修）。deploy.sh 在门禁之后、任何镜像构建之前调用：
#
#   bash "$REPO_ROOT/deploy/cloud/seeds/verify.sh" "$REPO_ROOT"
#
# 这些种子文件被 .gitignore 忽略（git status 看不见），却会被 COPY 进镜像——
# 「提交逐字节一致」管不到它们，所以必须由 sha256 清单单独校验，否则同一提交
# 在不同机器上构建出的镜像内容不同。manifest.txt 是唯一权威；种子内容变化
# 必须改清单并走 PR。
#
# 语义：清单列出的每个文件必须存在且 sha256 一致；任何一个缺失/不匹配即
# exit 1 并打印原因与补救命令（seeds/provision.sh）。文件多余不报错
# （Dockerfile COPY 目录时多余文件也会进镜像，但这些种子的 COPY 目标即
# 目录本体——多余文件同样影响镜像，所以 extra 文件也要列出警告）。
#
# 例外声明（不在清单、不进校验）：services/spawner/docker-cli-binary 由
# deploy.sh 从宿主机复制（客户端版本必须与 daemon 一致），构建后立即删除。
# 它是宿主机依赖输入，不可复现性已在 Dockerfile/deploy.sh 注释声明。

set -euo pipefail

REPO_ROOT="$(cd "${1:-.}" && pwd)"
MANIFEST="$(cd "$(dirname "$0")" && pwd)/manifest.txt"

fails=0
checked=0
while IFS= read -r line; do
  case "$line" in ''|'#'*) continue ;; esac
  hash="${line%%  *}"
  path="${line#*  }"
  checked=$((checked + 1))
  full="$REPO_ROOT/$path"
  if [ ! -f "$full" ]; then
    echo "[seeds] FAIL: 缺失 $path" >&2
    fails=$((fails + 1))
    continue
  fi
  # .gz 条目锚定解压后内容（gzip 容器字节跨 zlib 实现不确定，见 manifest.txt）；
  # 其余文件按字节哈希。gz 解压失败按哈希不符处理（不中断扫描其余条目）。
  if [ "${path##*.}" = "gz" ]; then
    if gunzip -t "$full" 2>/dev/null; then
      actual="$(gunzip -c "$full" | sha256sum | cut -d' ' -f1)"
    else
      actual="INVALID-GZIP"
    fi
  else
    actual="$(sha256sum "$full" | cut -d' ' -f1)"
  fi
  if [ "$actual" != "$hash" ]; then
    echo "[seeds] FAIL: 哈希不符 ${path}（清单 ${hash:0:12}… 实际 ${actual:0:12}…）" >&2
    fails=$((fails + 1))
  fi
done < "$MANIFEST"

# 多余文件警告（seed 目录里清单外的文件——也会随目录 COPY 进镜像，影响一致性）。
extras=""
for dir in study-mock/data study-mock/server/fonts study-mock/server/ocrdata \
           study-mock/server/artwork/wheelhouse/cp311 study-mock/server/artwork/wheelhouse/cp312; do
  [ -d "$REPO_ROOT/$dir" ] || continue
  while IFS= read -r f; do
    rel="${f#"$REPO_ROOT"/}"
    grep -q "  $rel\$" "$MANIFEST" || extras="$extras\n  $rel"
  done < <(find "$REPO_ROOT/$dir" -type f ! -path '*/.tmp-download/*' 2>/dev/null)
done
if [ -n "$extras" ]; then
  echo "[seeds] 警告：种子目录存在清单外文件（会随目录 COPY 进镜像，破坏一致性）：" >&2
  printf '%b\n' "$extras" >&2
  fails=$((fails + 1))
fi

if [ "$fails" -gt 0 ]; then
  echo "[seeds] 校验失败（$fails 项）。补齐/修复：bash deploy/cloud/seeds/provision.sh \"$REPO_ROOT\"（下载后自动复检）" >&2
  exit 1
fi
echo "[seeds] 构建种子校验通过（$checked 个文件 sha256 全符，无清单外文件）"
