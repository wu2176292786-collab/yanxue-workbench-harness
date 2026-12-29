# Radar 镜像：商机雷达爬虫 / 丰富管线 / 内部 HTTP。
# 构建上下文必须是 services/。雷达使用独立 schema `radar`，不承载登录或反代。
FROM node:24-bookworm-slim

RUN set -eu; apt-get update; apt-get install -y --no-install-recommends poppler-utils util-linux; \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app/radar
COPY radar/package.json radar/package-lock.json ./
ARG NPM_REGISTRY=https://registry.npmjs.org
RUN npm ci --registry="$NPM_REGISTRY" --replace-registry-host=always --no-audit --no-fund --fetch-retries=4 --fetch-timeout=30000

WORKDIR /app
COPY shared ./shared
COPY image-quota ./image-quota
COPY radar ./radar
COPY spawner/src ./spawner/src
COPY spawner/migrations ./spawner/migrations
# CreditsService lives under spawner/src and imports `pg`; Node resolves
# from that file, not from radar's package directory.
RUN ln -s /app/radar/node_modules /app/spawner/node_modules

WORKDIR /app/radar
ENV NODE_ENV=production
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"
EXPOSE 8091
CMD ["node_modules/.bin/tsx", "src/index.ts"]
