#!/usr/bin/env bash
# lib-certs.sh —— 自签通配证书生成的唯一事实源（deploy.sh 与 staging-up.sh 共用）。
#
# 用法：source 本文件后调用 yx_selfsign_wildcard_cert <证书目录>：
#   stdout 打印三态之一：
#     created     两份（wildcard.crt + wildcard.key）都不存在/为空 → 按统一配方自签生成；
#     present     两份都在且非空 → 不碰任何文件；
#     incomplete  半残留（只缺一份）→ 不生成、不覆盖任何文件，并在 stderr 点名缺哪份。
#   调用方对 incomplete 必须失败并给可操作提示——绝不能静默重签：预发与生产
#   共享 caddy/certs，若生产真证书只剩一半，重签会把尚存那份也换成自签
#  （评审 P2-1）。
#
# 为什么提取成库（2026-12-22 Lima staging 排练发现 #1）：生产 deploy.sh 原来
# 内联这段配方，预发 staging-up.sh 没有——全新机器「先预发后生产」时
# caddy/certs/wildcard.{crt,key} 不存在，caddy 永远 Restarting、smoke 全 FAIL
# （排练时靠手工 openssl 绕过）。配方只有一个事实源，两处调用。

yx_selfsign_wildcard_cert() {
  local dir="$1"
  mkdir -p "$dir" || return 1
  local has_crt=0 has_key=0
  [ -s "$dir/wildcard.crt" ] && has_crt=1
  [ -s "$dir/wildcard.key" ] && has_key=1
  if [ "$has_crt" = 1 ] && [ "$has_key" = 1 ]; then
    printf 'present\n'
    return 0
  fi
  if [ "$has_crt" = 1 ] || [ "$has_key" = 1 ]; then
    # 半残留：点名缺哪份，不覆盖任何文件
    if [ "$has_crt" = 1 ]; then
      echo "lib-certs: 半残留状态——$dir/wildcard.crt 在、wildcard.key 缺失或为空；已拒绝覆盖。" >&2
    else
      echo "lib-certs: 半残留状态——$dir/wildcard.key 在、wildcard.crt 缺失或为空；已拒绝覆盖。" >&2
    fi
    printf 'incomplete\n'
    return 0
  fi
  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout "$dir/wildcard.key" -out "$dir/wildcard.crt" \
    -days 825 -subj "/CN=anxinban.art" \
    -addext "subjectAltName=DNS:anxinban.art,DNS:*.anxinban.art" 2>/dev/null \
    || return 1
  chmod 0644 "$dir/wildcard.crt"
  chmod 0600 "$dir/wildcard.key"
  printf 'created\n'
}
