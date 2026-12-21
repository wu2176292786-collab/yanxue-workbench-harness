#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
CERT=caddy/certs/wildcard.crt
if [ ! -s "$CERT" ]; then
  echo "[cert-renew] missing $CERT; running issuer"
  exec ./issue-cert.sh
fi
if openssl x509 -checkend $((30*24*3600)) -noout -in "$CERT"; then
  echo "[cert-renew] certificate valid for at least 30 days; skip"
  exit 0
fi
echo "[cert-renew] certificate expires within 30 days; renewing"
exec ./issue-cert.sh
