#!/usr/bin/env bash
# lib-certs.sh —— 自签通配证书生成的唯一事实源（deploy.sh 与 staging-up.sh 共用）。
#
# 用法：source 本文件后调用 yx_selfsign_wildcard_cert <证书目录>：
#   目录内 wildcard.crt / wildcard.key 任一缺失时按统一配方自签补齐；
#   已存在则跳过（不覆盖）。stdout 打印 "created" 或 "present"；失败非零返回。
#
# 为什么提取成库（2026-12-22 Lima staging 排练发现 #1）：生产 deploy.sh 原来
# 内联这段配方，预发 staging-up.sh 没有——全新机器「先预发后生产」时
# caddy/certs/wildcard.{crt,key} 不存在，caddy 永远 Restarting、smoke 全 FAIL
# （排练时靠手工 openssl 绕过）。配方只有一个事实源，两处调用。

yx_selfsign_wildcard_cert() {
  local dir="$1"
  mkdir -p "$dir" || return 1
  if [ ! -s "$dir/wildcard.crt" ] || [ ! -s "$dir/wildcard.key" ]; then
    openssl req -x509 -newkey rsa:2048 -nodes \
      -keyout "$dir/wildcard.key" -out "$dir/wildcard.crt" \
      -days 825 -subj "/CN=anxinban.art" \
      -addext "subjectAltName=DNS:anxinban.art,DNS:*.anxinban.art" 2>/dev/null \
      || return 1
    chmod 0644 "$dir/wildcard.crt"
    chmod 0600 "$dir/wildcard.key"
    printf 'created\n'
  else
    printf 'present\n'
  fi
}
