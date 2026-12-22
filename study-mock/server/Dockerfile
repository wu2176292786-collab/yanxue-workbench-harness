# 研学数据后端（study-mock）云上镜像。
#
# 构建上下文：study-mock/（不是 server/，因为模板种子在 ../data）。
# 运行用 tsx（内测阶段不引入编译步骤）。
# 数据存储：无 DATABASE_URL 时落 JSONL（YX_DATA_DIR，容器内 /data，挂卷）。
# 种子只有模板（templates.jsonl，来自仓库根 study-mock/data 的权威版本）；
# 项目/素材/工作区属于租户数据，不打进镜像，beta 用户使用时自行产生。
# entrypoint 在卷为空时复制种子；已初始化的卷不会被覆盖。

FROM node:24-bookworm-slim AS studio-fonts
WORKDIR /type
# 构建网络可切换的 Debian 镜像（默认阿里云；海外构建可传 --build-arg APT_MIRROR=deb.debian.org）。
# 沿用 harness 镜像实证范式：云上直连 deb.debian.org 间歇性 EOF/极慢。
ARG APT_MIRROR=mirrors.aliyun.com
RUN set -eux; sed -i "s|http://deb.debian.org|https://${APT_MIRROR}|g; s|http://security.debian.org|https://${APT_MIRROR}|g; s|https://deb.debian.org|https://${APT_MIRROR}|g; s|https://security.debian.org|https://${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; node -e 'require("node:fs").writeFileSync("/tmp/yx-apt-ca.pem",require("node:tls").rootCertificates.join("\n")+"\n")'; ok=0; for attempt in 1 2 3 4 5; do if apt-get -o Acquire::Retries=5 -o Acquire::https::CaInfo=/tmp/yx-apt-ca.pem update && apt-get -o Acquire::Retries=5 -o Acquire::https::CaInfo=/tmp/yx-apt-ca.pem install -y --no-install-recommends curl unzip ca-certificates; then ok=1; break; fi; echo "apt attempt $attempt failed; retrying in 3s"; sleep 3; done; [ "$ok" = 1 ]; rm -rf /var/lib/apt/lists/*
COPY server/scripts/fetch-fonts.mjs server/scripts/fetch-ocrdata.mjs ./scripts/
# 字体/OCR 数据预播种子：github release 大文件从腾讯云实测超时（curl exit 28）。
# 构建上下文若已带 fonts/ocrdata（供应链脚本幂等——已就位即跳过），COPY 先行后
# fetch 直接无操作通过；缺种子的全新克隆仍由 fetch 脚本自助下载补齐。
COPY server/fonts/ ./fonts-seed/
COPY server/ocrdata/ ./ocrdata-seed/
RUN cp -n fonts-seed/* fonts/ 2>/dev/null || true; mkdir -p fonts ocrdata; cp -n fonts-seed/* fonts/ 2>/dev/null; cp -n ocrdata-seed/* ocrdata/ 2>/dev/null; node scripts/fetch-fonts.mjs && rm -rf fonts/.tmp-download && node scripts/fetch-ocrdata.mjs

FROM node:24-bookworm-slim

WORKDIR /app

COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund --fetch-retries=8 --fetch-timeout=120000

# CPU-only artwork workers. No model download or provider credentials at runtime.
# 云上直连 pypi.org 实测约 15 KB/s 不可用——沿用 harness 镜像的阿里云镜像范式。
ARG PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple
ARG APT_MIRROR=mirrors.aliyun.com
RUN set -eux; sed -i "s|http://deb.debian.org|https://${APT_MIRROR}|g; s|http://security.debian.org|https://${APT_MIRROR}|g; s|https://deb.debian.org|https://${APT_MIRROR}|g; s|https://security.debian.org|https://${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; node -e 'require("node:fs").writeFileSync("/tmp/yx-apt-ca.pem",require("node:tls").rootCertificates.join("\n")+"\n")'; ok=0; for attempt in 1 2 3 4 5; do if apt-get -o Acquire::Retries=5 -o Acquire::https::CaInfo=/tmp/yx-apt-ca.pem update && apt-get -o Acquire::Retries=5 -o Acquire::https::CaInfo=/tmp/yx-apt-ca.pem install -y --no-install-recommends python3-venv ca-certificates; then ok=1; break; fi; echo "apt attempt $attempt failed; retrying in 3s"; sleep 3; done; [ "$ok" = 1 ]; rm -rf /var/lib/apt/lists/*
COPY server/artwork/requirements.txt ./artwork/
# wheelhouse 预播种子（不入库，构建前用宿主网络预下载——容器网络对 aliyun
# CDN 大文件实测 200KB/s 拨号速，宿主同文件 15MB/s；2026-12-21 实证）。
# --no-index 确定性离线安装：wheel 缺失即构建失败，无静默网络回退。
COPY server/artwork/wheelhouse/cp311/ /tmp/wheelhouse/
RUN python3 -m venv /opt/artwork && /opt/artwork/bin/pip install --no-cache-dir --no-index --find-links=/tmp/wheelhouse -r artwork/requirements.txt && rm -rf /tmp/wheelhouse
ENV PATH="/opt/artwork/bin:${PATH}"
COPY --from=studio-fonts /type/fonts ./fonts
COPY --from=studio-fonts /type/ocrdata ./ocrdata
COPY server/artwork ./artwork
COPY server/src ./src
COPY server/migrations ./migrations
COPY server/tsconfig.json ./tsconfig.json

RUN mkdir -p /seed/data/files
COPY data/templates.jsonl /seed/data/templates.jsonl

COPY server/docker-entrypoint.sh /docker-entrypoint.sh
RUN chmod +x /docker-entrypoint.sh

EXPOSE 8896
ENV NODE_ENV=production \
    YX_DATA_DIR=/data
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"
ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["node_modules/.bin/tsx", "src/index.ts"]
