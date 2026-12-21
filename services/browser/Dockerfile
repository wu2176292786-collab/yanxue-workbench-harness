# 内网浏览器服务（2026-12-05）。
#
# 构建上下文是 services/（与 gateway-front / web-proxy 一致）。
# 使用 Debian 官方 Chromium + puppeteer-core，不下载第二份 Chromium：
# 云上到 GHCR/Docker Hub 的 blob 拉取不稳定，browserless 官方镜像多次超时，
# 因此用同一套会话模型（令牌/并发/超时/每请求独立实例）自建等价服务。
#
# 运行时容器只接 tenant-net（internal），没有默认路由；Chromium 的
# --proxy-server 指向 web-proxy 的 CONNECT 代理，出网与 SSRF 都由代理负责。
FROM node:24-bookworm-slim

ARG APT_MIRROR=mirrors.aliyun.com
ENV DEBIAN_FRONTEND=noninteractive

RUN set -eux; \
    if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i "s|deb.debian.org|${APT_MIRROR}|g; s|security.debian.org|${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi; \
    apt_ok=0; \
    for attempt in $(seq 1 15); do \
      if apt-get -o Acquire::Retries=5 -o Acquire::http::Timeout=60 update \
         && apt-get -o Acquire::Retries=5 -o Acquire::http::Timeout=60 install -y --no-install-recommends \
              chromium ca-certificates fonts-liberation fonts-noto-cjk; then apt_ok=1; break; fi; \
      echo "apt attempt $attempt failed; retrying in 3s"; sleep 3; \
    done; \
    [ "$apt_ok" = "1" ]; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY browser/package.json browser/package-lock.json ./browser/
RUN cd browser && npm ci --omit=dev --no-audit --no-fund --fetch-retries=10 --fetch-timeout=120000

COPY shared ./shared
COPY browser ./browser

RUN mkdir -p /var/log/yx-browser && chown -R node:node /var/log/yx-browser

WORKDIR /app/browser
ENV NODE_ENV=production
ENV HOME=/tmp
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"
EXPOSE 8097
USER node
CMD ["node", "src/main.ts"]
