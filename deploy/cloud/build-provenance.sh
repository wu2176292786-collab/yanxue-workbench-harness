#!/usr/bin/env bash
# 构建溯源检查（镜像可追溯性，docs/plans/2026-12-21-architecture-hardening.md 问题 1）。
#
# 由 deploy.sh 在任何构建/编排动作之前调用。正确调用形态（先 unset 防环境残留、
# 退出码单独捕获——绝不能写 eval "$(script)" || fail：命令替换失败时 eval "" 返回 0，
# || 分支永不执行，且调用方残留的旧 YX_TAG/YX_REVISION 会让门禁 FAIL 后带 stale 标签继续）：
#
#   unset YX_TAG YX_REVISION
#   if ! prov="$("$REPO_ROOT/deploy/cloud/build-provenance.sh" "$REPO_ROOT")"; then
#     fail "构建溯源检查未通过"
#   fi
#   eval "$prov"
#
# 检查通过时向 stdout 打印两行赋值（YX_TAG / YX_REVISION），调用方 eval 后导出；
# 检查失败时把原因写进 stderr 并 exit 1，stdout 不输出任何内容。
#
# 拒绝规则（设计取舍，不是技术限制）：
#   1. 工作树必须干净（含未跟踪文件）——部署内容必须与提交逐字节一致；
#   2. HEAD 必须已在任意 origin/* 远端分支上——部署内容必须对其他开发者可见、
#      可评审、可回滚到同一提交。
#   两者都是在「部署」这个动作上把「镜像对不上提交」变成不可能，而不是检查
#   「有没有未保存的草稿」。
#
# 「已推送」的语义（2026-12-21 PR #30 评审明确要求写明的宽松语义）：
#   宽语义 = HEAD 出现在任意 origin/* 分支即可，不要求 origin/main。
#   理由：部署往往发生在合并之前——把分支构建到服务器做验收、试点、灰度是
#   本项目的常态（AGENTS.md 历次部署实录都在未合并的分支提交上进行）；
#   合并后部署时 HEAD 自然在 origin/main 上，宽语义同样满足。真正的防线是
#   「提交对所有人可见、可评审、可回滚到同一字节」，而不是「必须已合并」。
#   收紧到 origin/main 意味着预合并部署被禁止，需要先改部署工作流，不在本脚本决定。
#
# fetch 注意：尝试 git fetch origin（带超时）刷新远端引用；失败（离线/凭证）
# 只警告，仍按本地已知的远端引用判定。fetch 失败不会让已推送的提交被拒绝，
# 但会让「刚刚推上去」的提交在本机还没刷新时被拒绝——此时重试或先手动 fetch。
#
# 构建输入种子（fonts/ocrdata/wheelhouse/docker-cli-binary，ignored 不在本检查
# 的逐字节范围）由 deploy.sh 随后调用的 seeds/verify.sh 单独校验，见该文件头注。

set -euo pipefail

REPO_ROOT="$(cd "${1:-.}" && pwd)"

echoerr() { echo "$*" >&2; }

# ── 1. 工作树必须干净 ─────────────────────────────────────────────────────
# 豁免 docs/ops/release-log.md（工作包 1-2）：发布流程每次发布都向它追加一条
# 审计记录（该文件在服务器上是本地 append-only 产物，不进任何镜像构建上下文），
# 不豁免则「发布一次后树变脏 → 下次发布被本门禁拒绝」形成死锁。豁免语义极窄：
# 只豁免这一个路径的改动/未跟踪状态，其他一切脏文件照旧拒绝；该文件不参与
# 镜像内容（Docker COPY 不含 docs/ops），豁免不影响「镜像可追溯到提交」。
# -uall 让未跟踪文件逐个列出而不是折叠成目录级条目（否则 `?? docs/` 形态的
# 目录条目无法做文件级豁免匹配，豁免等于失效——selftest 情形 6 实证）。
# 豁免 deploy/cloud/.release-lock/（工作包 1-2 的运行时部署锁）：锁是进程
# 运行时状态不是构建输入；发布被 kill -9 中断会留下残留锁目录，不豁免则
# 「上一次发布崩溃 → 锁残留 → 本门禁拒绝 → 永远无法再发布」形成死锁
#（release-selftest 场景 8 实证）。锁内容只有 pid/操作人/时间戳，不进镜像。
# 豁免匹配必须是精确路径等值（PR #31 评审 P2-5）：最初的子串 grep -v 会把
# docs/ops/release-log.md.bak、deploy/cloud/.release-lock-notes 之类路径也
# 放行——豁免面被静默扩大。porcelain 每行格式「XY <path>」，剥掉前 3 字符
# 前缀后逐字节比对白名单；带空格/引号的路径 porcelain 会加引号或转义，
# 与豁免路径不逐字节一致，自然不豁免（保守方向正确）；rename 条目
# 「R old -> new」前缀剥掉后含「 -> 」也不会误豁免。
status_out="$(git -C "$REPO_ROOT" status --porcelain -uall | while IFS= read -r line; do
  p="${line:3}"
  [ "$p" = "docs/ops/release-log.md" ] && continue
  [ "$p" = "deploy/cloud/.release-lock" ] && continue
  printf '%s\n' "$line"
done)"
if [ -n "$status_out" ]; then
  echoerr "[build-provenance] FAIL: 工作树不干净——镜像标签来自提交号，未提交/未跟踪的改动不会进入镜像，部署内容无法复现。请先提交并推送（或清理）："
  echo "$status_out" | sed -e 's/^/    /' | head -30 >&2
  n="$(echo "$status_out" | wc -l | tr -d ' ')"
  [ "$n" -gt 30 ] && echoerr "    …共 $n 项"
  exit 1
fi

# ── 2. HEAD 必须已推送（出现在任意 origin/* 远端分支上）───────────────────
head_sha="$(git -C "$REPO_ROOT" rev-parse HEAD)"
# fetch 带超时：云上网络异常时不能无限挂住（PR #30 评审 P3）。timeout 是
# GNU coreutils，deploy.sh 本来就只允许 Linux；本机 macOS 自测无 timeout 时
# 退化为不带超时的 fetch（macOS git 默认有自己的传输超时）。
if command -v timeout >/dev/null 2>&1; then
  fetch_out="$(timeout 30 git -C "$REPO_ROOT" fetch origin --quiet 2>&1)" && fetch_rc=0 || fetch_rc=$?
else
  fetch_out="$(git -C "$REPO_ROOT" fetch origin --quiet 2>&1)" && fetch_rc=0 || fetch_rc=$?
fi
if [ "$fetch_rc" -ne 0 ]; then
  echoerr "[build-provenance] 警告：git fetch origin 失败或超时（离线或凭证不可用），按本地已知的远端引用判定"
fi
pushed=0
for ref in $(git -C "$REPO_ROOT" for-each-ref --format='%(objectname)' refs/remotes/origin/ 2>/dev/null); do
  [ "$ref" = "$head_sha" ] && pushed=1 && break
  if git -C "$REPO_ROOT" merge-base --is-ancestor "$head_sha" "$ref" 2>/dev/null; then
    pushed=1
    break
  fi
done
if [ "$pushed" != "1" ]; then
  echoerr "[build-provenance] FAIL: HEAD（${head_sha:0:7}）未推送到 origin——部署的镜像必须能追溯到对所有开发者可见的提交。请先 git push。"
  exit 1
fi

# ── 3. 批次标签：同一构建批次内所有一方镜像使用同一个标签 ─────────────────
arch="$(uname -m)"
case "$arch" in
  arm64|aarch64) plat="arm64" ;;
  x86_64|amd64)  plat="amd64" ;;
  *)             plat="$arch" ;;
esac
printf 'YX_TAG=%s-%s\nYX_REVISION=%s\n' "$(git -C "$REPO_ROOT" rev-parse --short=8 HEAD)" "$plat" "$head_sha"
