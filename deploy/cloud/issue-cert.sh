#!/usr/bin/env bash
# Wave2 内测证书签发（DNS-01，DNSPod API）。
#
#   ./issue-cert.sh            生产证书（Let's Encrypt，被浏览器信任）
#   ./issue-cert.sh --staging  测试链路用 LE staging（不受信，仅验证流程）
#
# 原理：acme.sh 官方容器，DNSPod Token 从 /etc/yx/dnspod_token.env（0400 root）
# 读入容器环境，绝不进命令行/日志。签发结果写 caddy/certs/（覆盖内测自签），
# 然后重启 caddy 容器加载。
#
# DNS-01 不依赖 A 记录是否生效——只要域名 NS 在 DNSPod 即可签。
# 续期：证书 90 天。手动再跑本脚本即可（幂等）；或 deploy.sh --install-cron
# 装的每周 cron 会自动跑。

set -euo pipefail
cd "$(dirname "$0")"

fail() { echo "[issue-cert] FAIL: $*" >&2; exit 1; }

[ -f /etc/yx/dnspod_token.env ] || fail "/etc/yx/dnspod_token.env 不存在（DNSPod Token 未部署，格式：DP_Id='...' / DP_Key='...'）"
[ "$(id -u)" -eq 0 ] || fail "需要 root（读取 0400 token 文件）"

STAGING=""
if [ "${1:-}" = "--staging" ]; then
  STAGING="--staging"
  echo "[issue-cert] STAGING 模式：证书不受浏览器信任，只验证流程"
fi

mkdir -p caddy/certs acme-home

# 域名集合：apex + app 入口 + 实例通配（YX_INSTANCE_DOMAIN=i.anxinban.art，
# 实例主机名 = i-<hex>.i.anxinban.art 两层，通配 *.i.anxinban.art 正好覆盖）。
DOMAINS=(-d anxinban.art -d app.anxinban.art -d "*.i.anxinban.art")

# token 只进容器环境变量；文件本身不挂载进容器（减少落地面）。
set -a; . /etc/yx/dnspod_token.env; set +a
[ -n "${DP_Id:-}" ] && [ -n "${DP_Key:-}" ] || fail "token 文件缺少 DP_Id/DP_Key"

echo "[issue-cert] 签发中（DNS-01/DNSPod，约 1-2 分钟）…"
# shellcheck disable=SC2068
docker run --rm \
  -e DP_Id -e DP_Key \
  -v "$PWD/acme-home:/acme.sh" \
  neilpang/acme.sh:latest \
  --issue --dns dns_dp ${DOMAINS[@]} $STAGING \
  --server letsencrypt \
  --keylength 2048 2>&1 | grep -viE "token|key" | tail -8

# acme-home 目录名：staging 与生产分开；生产目录不带 _ecc 后缀取决于版本，
# 用 find 定位证书目录而不是猜名字。
CERT_DIR=$(find acme-home -maxdepth 1 -type d -name "anxinban.art*" | head -1)
[ -n "$CERT_DIR" ] || fail "签完找不到证书目录（acme-home/anxinban.art*）"
[ -s "$CERT_DIR/fullchain.cer" ] || fail "fullchain.cer 未生成"

install -m 0644 "$CERT_DIR/fullchain.cer" caddy/certs/wildcard.crt
install -m 0600 "$CERT_DIR/anxinban.art.key" caddy/certs/wildcard.key
echo "[issue-cert] 证书已写入 caddy/certs/（覆盖自签）"

# capture-first（2026-12-22 SIGPIPE 面统一收口，见 lib-runsc.sh 头注）：
# docker ps | grep -q 命中即退关管道，docker（Go 程序）尚未写完会吃 SIGPIPE
# 退出 141——pipefail 下误判「caddy 未运行」。先捕获再判定。
caddy_ps="$(docker ps --format '{{.Names}}' 2>/dev/null || true)"
if grep -q '^yx-cloud-caddy-1$' <<<"$caddy_ps"; then
  docker restart yx-cloud-caddy-1 >/dev/null
  echo "[issue-cert] caddy 已重启加载新证书"
else
  echo "[issue-cert] caddy 未运行；下次 compose up 自动加载"
fi

# 验证书内容（只打印域名和有效期，不涉及私钥）
openssl x509 -in caddy/certs/wildcard.crt -noout -subject -ext subjectAltName -dates 2>/dev/null | grep -E "subject=|DNS:|notAfter" | head -5
echo "[issue-cert] done"
