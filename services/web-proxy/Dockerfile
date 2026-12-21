# 内网 web 代理 — 无构建步骤：Node 24 直接运行 TypeScript 源码。
# 构建上下文是 services/（与 gateway-front 一致）。
FROM node:24-slim

WORKDIR /app
COPY shared ./shared
COPY web-proxy ./web-proxy

RUN mkdir -p /var/log/yx-web-proxy && chown -R node:node /var/log/yx-web-proxy

WORKDIR /app/web-proxy
ENV NODE_ENV=production
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"
EXPOSE 8099
USER node
CMD ["node", "src/main.ts"]
