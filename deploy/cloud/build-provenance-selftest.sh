#!/usr/bin/env bash
# build-provenance.sh 的离线自测：在临时目录里手工构造 git 仓库，
# 实证三种情形——脏工作树拒绝、未推送提交拒绝、干净已推送通过。
#
#   bash deploy/cloud/build-provenance-selftest.sh
#
# 不碰真实仓库、不需要网络（「远端」用本地裸仓库模拟 origin）。

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SCRIPT="$HERE/build-provenance.sh"
[ -x "$SCRIPT" ] || SCRIPT="$HERE/build-provenance.sh"   # 可执行位在打包/传输中可能丢失
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fail_count=0
note() { echo "ok    $*"; }
bad()  { echo "FAIL  $*" >&2; fail_count=$((fail_count + 1)); }

mkrepo() {
  # $1 = 仓库目录；初始化 main 分支 + 一个已提交文件。
  mkdir -p "$1"
  git -C "$1" init -q -b main
  git -C "$1" config user.email selftest@example.invalid
  git -C "$1" config user.name selftest
  echo baseline > "$1/file.txt"
  git -C "$1" add file.txt
  git -C "$1" commit -qm baseline
}

# 远端模拟：git fetch origin 会连到 origin URL——用本地裸仓库当 origin。
# build-provenance.sh 的 fetch 行为：fetch 成功用最新引用；失败只警告。
# 本地裸仓库 fetch 总是成功，正好模拟「在线」情形。

# ── 情形 1：脏工作树拒绝 ─────────────────────────────────────────────────
mkrepo "$WORK/dirty"
echo unpushed-change >> "$WORK/dirty/file.txt"
if out="$(bash "$SCRIPT" "$WORK/dirty" 2>"$WORK/dirty.err")"; then
  bad "脏工作树居然通过（stdout: $out）"
else
  if grep -q "工作树不干净" "$WORK/dirty.err" && [ -z "$out" ]; then
    note "情形 1：脏工作树被拒绝，stderr 打印原因，stdout 无输出"
  else
    bad "脏工作树拒绝但输出形态不对：stderr=$(cat "$WORK/dirty.err")"
  fi
fi

# ── 情形 2：未跟踪文件也算脏 ──────────────────────────────────────────────
if (cd "$WORK/dirty" && git checkout -q -- file.txt); then
  echo scratch > "$WORK/dirty/untracked.tmp"
  if bash "$SCRIPT" "$WORK/dirty" >/dev/null 2>"$WORK/untracked.err"; then
    bad "只有未跟踪文件的工作树居然通过"
  else
    grep -q "工作树不干净" "$WORK/untracked.err" \
      && note "情形 1b：未跟踪文件同样被拒绝" \
      || bad "未跟踪文件拒绝信息不对：$(cat "$WORK/untracked.err")"
  fi
  rm -f "$WORK/dirty/untracked.tmp"
fi

# ── 情形 3：干净但未推送拒绝 ──────────────────────────────────────────────
# 谱系必须真实相连：先把 base 仓库克隆成裸 origin，再从 origin 克隆工作副本
# （自动带 origin remote），在副本里加一个本地提交——它在 origin 上不存在。
mkrepo "$WORK/base"
git clone -q --bare "$WORK/base" "$WORK/origin.git"
git clone -q "$WORK/origin.git" "$WORK/unpushed"
git -C "$WORK/unpushed" config user.email selftest@example.invalid
git -C "$WORK/unpushed" config user.name selftest
echo local-only >> "$WORK/unpushed/file.txt"
git -C "$WORK/unpushed" commit -qam "local only commit"
git -C "$WORK/unpushed" fetch origin --quiet
if out="$(bash "$SCRIPT" "$WORK/unpushed" 2>"$WORK/unpushed.err")"; then
  bad "未推送提交居然通过（stdout: $out）"
else
  if grep -q "未推送到 origin" "$WORK/unpushed.err" && [ -z "$out" ]; then
    note "情形 2：干净但未推送的提交被拒绝，stderr 打印提交号"
  else
    bad "未推送拒绝但输出形态不对：stderr=$(cat "$WORK/unpushed.err")"
  fi
fi

# ── 情形 4：干净且已推送通过，输出可 eval ─────────────────────────────────
git -C "$WORK/unpushed" push -q origin main:main || { bad "自测环境 push 失败（谱系构造错误）"; exit 1; }
git -C "$WORK/unpushed" fetch origin --quiet
if out="$(bash "$SCRIPT" "$WORK/unpushed" 2>"$WORK/clean.err")"; then
  tag_line="$(echo "$out" | grep '^YX_TAG=' || true)"
  rev_line="$(echo "$out" | grep '^YX_REVISION=' || true)"
  expected_rev="$(git -C "$WORK/unpushed" rev-parse HEAD)"
  eval "$out"
  problems=""
  [ "${YX_REVISION:-}" = "$expected_rev" ] || problems="$problems revision 不匹配"
  echo "${YX_TAG:-}" | grep -qE '^[0-9a-f]{8}-(amd64|arm64)$' || problems="$problems tag 形态不对（${YX_TAG:-}）"
  echo "$out" | grep -qv '^YX_' && problems="$problems stdout 混入其他内容"
  if [ -z "$problems" ]; then
    note "情形 3：干净已推送通过——YX_TAG=${YX_TAG}，YX_REVISION=${YX_REVISION:0:12}…"
  else
    bad "干净已推送的输出有问题：$problems"
  fi
else
  bad "干净已推送居然被拒绝：$(cat "$WORK/clean.err")"
fi

echo
if [ "$fail_count" -gt 0 ]; then
  echo "build-provenance 自测：$fail_count 项失败" >&2
  exit 1
fi
echo "build-provenance 自测：全部通过（3 种情形 + 未跟踪文件变体）"
