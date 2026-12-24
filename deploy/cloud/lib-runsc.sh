#!/usr/bin/env bash
# lib-runsc.sh —— docker info 的 runsc 注册检查（capture-first，无 SIGPIPE 竞态）。
#
# 用法：source 本文件后调用 check_runsc_registered；返回码：
#   0 = runsc 已注册到 Docker
#   1 = docker info 自身失败（daemon 不可达 / CLI 异常）——诊断已打印到 stderr
#   2 = docker info 成功但输出不含 runsc
#
# 为什么不用 `docker info 2>/dev/null | grep -q runsc`（2026-12-22 Lima staging
# 排练发现 #10，真实生产 bug）：
#   ① grep -q 命中即退并关闭管道；docker info（Go 程序，stdout 写遇 EPIPE/
#      SIGPIPE 终止）若尚未写完，退出码 141 → 调用方 set -o pipefail 下整条
#      管道失败 → 发布在无任何状态变更前误报「runsc 未注册」。docker info
#      输出分多次写，胜负取决于进程调度（VM 实测约 1/60 命中率；生产 amd64
#      同样存在）。
#   ② `2>/dev/null` 把 daemon 不可达等真实错误吞掉，与「输出里没有 runsc」
#      无法区分——两类失败的处置完全不同。
# 修法：先捕获完整输出（无管道即无 SIGPIPE），再分两步判定；daemon 失败时
# 保留 stderr 诊断。
#
# 本文件只定义函数，不执行任何检查；deploy.sh 与 release.sh source 使用。

check_runsc_registered() {
  local out err rc
  err="$(mktemp -t yx-docker-info-err.XXXXXX 2>/dev/null)" || err=""
  if [ -n "$err" ]; then
    if out="$(docker info 2>"$err")"; then rc=0; else rc=$?; fi
  else
    # mktemp 都失败时退化为无诊断版——检查语义不变
    if out="$(docker info 2>/dev/null)"; then rc=0; else rc=$?; fi
  fi
  if [ "$rc" != "0" ]; then
    echo "[runsc] docker info 自身失败（退出码 ${rc}）——docker 守护进程不可达或 CLI 异常：" >&2
    if [ -n "$err" ] && [ -s "$err" ]; then
      sed -e 's/^/    /' "$err" 2>/dev/null | head -5 >&2
    fi
    [ -n "$err" ] && rm -f "$err"
    return 1
  fi
  [ -n "$err" ] && rm -f "$err"
  # 子串匹配与原 grep -q runsc 语义相同，但用 shell 内建 case——零子进程、
  # 零管道，SIGPIPE 竞态在结构上不存在。
  case "$out" in
    *runsc*) return 0 ;;
    *)       return 2 ;;
  esac
}
