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
  bad "脏工作树居然通过（stdout: ${out}）"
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
  bad "未推送提交居然通过（stdout: ${out}）"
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

# ── 情形 5：deploy.sh 的门禁调用片段（PR #30 评审 P1 返修要求）───────────
# 评审实证了旧的 eval "$(script)" || fail 不能捕获失败、且 stale 环境变量可绕过。
# 这里用 deploy.sh 现在的同款片段（unset + 捕获退出码 + eval）做正负例。
run_gate_fragment() {
  # $1 = 仓库路径；在子 shell 里复刻 deploy.sh:36-44 的调用方式。
  bash -c '
    set -euo pipefail
    fail() { echo "[deploy] FAIL: $*" >&2; exit 1; }
    unset YX_TAG YX_REVISION
    if ! prov="$(bash "'"$SCRIPT"'" "$1")"; then
      fail "构建溯源检查未通过（脏工作树或未推送提交），已停止部署"
    fi
    eval "$prov"
    export YX_TAG YX_REVISION
    echo "GATE_PASSED:$YX_TAG"
  ' _ "$1"
}

# 5a：脏工作树 + stale 环境变量（评审实测能绕过旧实现的组合）
echo stale-marker >> "$WORK/unpushed/file.txt"   # unpushed 此刻干净已推；制造脏
gate_out="$(cd "$WORK/unpushed" && export YX_TAG=stale-tag YX_REVISION=stale-revision0 && run_gate_fragment "$WORK/unpushed" 2>"$WORK/gate5a.err"; echo "rc=$?")"
if echo "$gate_out" | grep -q "GATE_PASSED" || echo "$gate_out" | grep -q "stale"; then
  bad "脏工作树 + stale 环境变量居然穿过门禁：$gate_out"
elif echo "$gate_out" | grep -q "rc=1" && grep -q "已停止部署" "$WORK/gate5a.err"; then
  note "情形 5a：脏工作树 + stale YX_TAG/YX_REVISION 被门禁拦下（rc=1，fail 文案正确，无 stale 泄漏）"
else
  bad "5a 输出形态不对：out=$gate_out err=$(cat "$WORK/gate5a.err")"
fi
git -C "$WORK/unpushed" checkout -q -- file.txt

# 5b：干净已推送 + stale 环境变量（正例：unset 后按提交重算，不是 stale 值）
gate_out="$(cd "$WORK/unpushed" && export YX_TAG=stale-tag YX_REVISION=stale-revision0 && run_gate_fragment "$WORK/unpushed" 2>/dev/null; echo "rc=$?")"
if echo "$gate_out" | grep -q "GATE_PASSED:$(git -C "$WORK/unpushed" rev-parse --short=8 HEAD)" && ! echo "$gate_out" | grep -q stale; then
  note "情形 5b：干净已推送 + stale 环境变量——门禁通过且标签按提交重算（stale 被 unset）"
else
  bad "5b 输出形态不对：$gate_out"
fi

# ── 情形 6：发布日志豁免（工作包 1-2）────────────────────────────────────
# 发布流程每次发布会向 docs/ops/release-log.md 追加审计记录，该路径豁免脏检查。
# 豁免必须极窄：只豁免这一个路径，其他脏文件照旧拒绝。
mkdir -p "$WORK/unpushed/docs/ops"
echo "## 发布记录" >> "$WORK/unpushed/docs/ops/release-log.md"
if bash "$SCRIPT" "$WORK/unpushed" >/dev/null 2>"$WORK/exempt.err"; then
  note "情形 6a：仅 docs/ops/release-log.md 未跟踪/被修改时不判脏（豁免生效）"
else
  bad "发布日志豁免未生效：$(cat "$WORK/exempt.err")"
fi
echo other-dirty >> "$WORK/unpushed/file.txt"
if bash "$SCRIPT" "$WORK/unpushed" >/dev/null 2>"$WORK/exempt6b.err"; then
  bad "发布日志豁免居然放宽到其他脏文件"
else
  if grep -q "工作树不干净" "$WORK/exempt6b.err"; then
    note "情形 6b：发布日志之外的其他脏文件照旧被拒绝"
  else
    bad "6b 拒绝信息不对：$(cat "$WORK/exempt6b.err")"
  fi
fi
git -C "$WORK/unpushed" checkout -q -- file.txt
rm -rf "$WORK/unpushed/docs"

# ── 情形 6c：运行时部署锁豁免（工作包 1-2）───────────────────────────────
# .release-lock 是 release.sh 的运行时锁文件（内核 flock 的载体），发布被
# kill -9 后必然残留在树上——不豁免则「上一次发布崩溃 → 永远无法再发布」。
mkdir -p "$WORK/unpushed/deploy/cloud"
printf 'pid=1\nop=ghost\nstart=1\n' > "$WORK/unpushed/deploy/cloud/.release-lock"
if bash "$SCRIPT" "$WORK/unpushed" >/dev/null 2>"$WORK/exempt6c.err"; then
  note "情形 6c：deploy/cloud/.release-lock 残留不判脏（运行时锁豁免生效）"
else
  bad "锁文件豁免未生效：$(cat "$WORK/exempt6c.err")"
fi
# 锁目录里的其他文件不豁免——豁免语义只覆盖锁文件本身
echo not-a-lock > "$WORK/unpushed/deploy/cloud/other-file"
if bash "$SCRIPT" "$WORK/unpushed" >/dev/null 2>/dev/null; then
  bad "锁豁免居然放宽到同目录其他文件"
else
  note "情形 6d：锁文件之外的 deploy/cloud 改动照旧被拒绝"
fi
rm -rf "$WORK/unpushed/deploy"

# ── 情形 6e：豁免是精确路径等值，相似路径不得蹭豁免（PR #31 评审 P2-5）───
# 子串豁免的实测漏洞：docs/ops/release-log.md.bak / release-log.md~ /
# deploy/cloud/.release-lock-notes 全部曾被放行——豁免面被静默扩大。
# 精确等值后这些路径必须照旧判脏。
mkdir -p "$WORK/unpushed/docs/ops"
echo backup-copy > "$WORK/unpushed/docs/ops/release-log.md.bak"
if bash "$SCRIPT" "$WORK/unpushed" >/dev/null 2>/dev/null; then
  bad "精确豁免失守：release-log.md.bak 被放行（子串豁免回潮）"
else
  note "情形 6e：docs/ops/release-log.md.bak 不豁免（精确等值）"
fi
echo tilde-copy > "$WORK/unpushed/docs/ops/release-log.md~"
if bash "$SCRIPT" "$WORK/unpushed" >/dev/null 2>/dev/null; then
  bad "精确豁免失守：release-log.md~ 被放行"
else
  note "情形 6f：docs/ops/release-log.md~ 不豁免（精确等值）"
fi
rm -rf "$WORK/unpushed/docs"
mkdir -p "$WORK/unpushed/deploy/cloud"
echo notes > "$WORK/unpushed/deploy/cloud/.release-lock-notes"
if bash "$SCRIPT" "$WORK/unpushed" >/dev/null 2>/dev/null; then
  bad "精确豁免失守：.release-lock-notes 被放行"
else
  note "情形 6g：deploy/cloud/.release-lock-notes 不豁免（精确等值）"
fi
# 正例保底：精确豁免收紧后合法豁免路径仍然生效（防「一刀切全拒」过矫正）
rm -f "$WORK/unpushed/deploy/cloud/.release-lock-notes"
printf 'pid=1\nop=ghost\nstart=1\n' > "$WORK/unpushed/deploy/cloud/.release-lock"
mkdir -p "$WORK/unpushed/docs/ops"
echo "## 发布记录" >> "$WORK/unpushed/docs/ops/release-log.md"
if bash "$SCRIPT" "$WORK/unpushed" >/dev/null 2>/dev/null; then
  note "情形 6h：两个合法豁免路径（锁+日志）同时存在时仍判干净"
else
  bad "精确豁免过矫正：合法豁免路径被拒"
fi
rm -rf "$WORK/unpushed/deploy" "$WORK/unpushed/docs"

echo
if [ "$fail_count" -gt 0 ]; then
  echo "build-provenance 自测：$fail_count 项失败" >&2
  exit 1
fi
echo "build-provenance 自测：全部通过（3 种情形 + 未跟踪文件变体 + deploy.sh 调用片段正负例 + 豁免正反例 8 项）"
