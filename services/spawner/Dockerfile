# Spawner 镜像（Wave2 云上部署）。
#
# 需要 Docker CLI 在容器里创建/管理实例容器（经专用 Docker API 代理）。
# 构建上下文必须是 services/ 目录：spawner 依赖 ../shared/log-redact.ts。
#
# 构建前必须先把宿主机的 docker CLI 二进制复制到 services/spawner/docker-cli-binary
# （deploy/cloud/deploy.sh 的 build 步骤自动做这件事）：
#   cp "$(command -v docker)" services/spawner/docker-cli-binary
#   docker build -f services/spawner/Dockerfile -t yx-spawner:wave2 services/
# 复制宿主机二进制的原因：客户端版本与宿主机 daemon 完全一致；云上访问
# download.docker.com 不稳定。
#
# 运行依赖（环境注入，镜像内不含任何密钥）：详见 deploy/cloud/.env.example。
# 启动前必须先迁移：
#   docker run --rm --network <spawner-net> --env-file .env yx-spawner:wave2 \
#     node_modules/.bin/tsx src/migrate-cli.ts

ARG HARNESS_IMAGE=yx-harness:cloud-amd64
ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${HARNESS_IMAGE} AS harness
FROM ${NODE_IMAGE} AS spawner

COPY spawner/docker-cli-binary /usr/local/bin/docker
RUN chmod +x /usr/local/bin/docker && docker --version

WORKDIR /app/spawner

# 依赖层单独复制以命中缓存。
COPY spawner/package.json spawner/package-lock.json ./
ARG NPM_REGISTRY=https://registry.npmjs.org
RUN npm ci --registry="$NPM_REGISTRY" --replace-registry-host=always --no-audit --no-fund --fetch-retries=4 --fetch-timeout=30000

# 共享模块（../shared 相对 import）与生图配额模块（admin 用量面板读 Redis
# 复用其 RESP 客户端与自然日口径；导入路径 ../../image-quota）。
WORKDIR /app
COPY shared ./shared
COPY image-quota ./image-quota
COPY radar ./radar
COPY spawner ./spawner
# Radar shims re-export ../radar/src; Node resolves `pg` from the importing
# file, so radar sources need a node_modules directory of their own.
RUN ln -s /app/spawner/node_modules /app/radar/node_modules
COPY --from=harness /opt/harness/builtin-plugin-inventory.json /app/spawner/src/platform/builtin-plugin-inventory.json
ENV YX_BAKED_INVENTORY=1

# 二进制不入库也不该留在镜像层以外的上下文里；构建完成后由 deploy.sh 删除。
RUN rm -f /app/spawner/docker-cli-binary

WORKDIR /app/spawner
ENV NODE_ENV=production
# 镜像溯源（docs/plans/2026-12-21-architecture-hardening.md 工作包 1-1）：
# deploy.sh 以构建时的完整提交号填充；docker inspect 可读出镜像来源提交。
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"
EXPOSE 8080
CMD ["node_modules/.bin/tsx", "src/index.ts"]

# Only the opt-in production target needs the sandboxed public-radar reader.
FROM ${NODE_IMAGE} AS radar-pdf
RUN set -eu; apt-get update; apt-get install -y --no-install-recommends poppler-utils; \
    mkdir -p /pdf; \
    ldd /usr/bin/pdftotext | awk '/=> \// {print $3} /^[[:space:]]*\// {print $1}' > /deps; \
    cp -L --parents /usr/bin/pdftotext $(cat /deps) /pdf; \
    chmod -R a-w /pdf; \
    chroot --userspec=65534:65534 --groups=65534 /pdf /usr/bin/pdftotext -v

FROM spawner AS study-production
COPY --from=radar-pdf /pdf /opt/radar-pdf
RUN test -x /usr/bin/prlimit && test -x /usr/sbin/chroot

FROM spawner AS default
