# 手册隔离渲染签名服务镜像（2026-12-18，计划 WP1）。
#
# 唯一的持钥者：自己拉后端已核对章节 → python-docx 生成 DOCX → LibreOffice
# 转 PDF（中文字体核验）→ Ed25519 签名 → 上传 + 回读比对。私钥只在本容器卷
# /data/keys（0700）里，实例容器里的 Agent 够不着。
#
# 构建（上下文 = 仓库根）：
#   docker build -f deploy/images/handbook-render/Dockerfile -t yx-handbook-render:wave2 .
#
# 运行：监听 8081，仅 tenant-net 内网，无公网端口映射。卷：
#   handbook-keys      → /data/keys       （rw，仅本服务）
#   handbook-registry  → /data/registry   （rw，后端只读挂载同一卷）
#
# 配方来源：deploy/images/harness/Dockerfile 的 office-venv 段（python3 + venv +
# fonts-noto-cjk + fonts.conf 字体别名），LibreOffice 用 Writer 组件
# （libreoffice-writer-nogui，手册 DOCX→PDF 需要的是 Writer 不是 Impress）。

ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}

ARG APT_MIRROR=mirrors.tencent.com
ARG PIP_INDEX_URL=https://mirrors.tencent.com/pypi/simple
ENV DEBIAN_FRONTEND=noninteractive

# 镜像源可切换（默认腾讯云；海外构建可 --build-arg APT_MIRROR=deb.debian.org）。
# 腾讯云镜像站同时提供 debian 与 pypi，国内云上直连 deb.debian.org/pypi.org 很慢。
RUN set -eux; \
    printf '%s\n' "${APT_MIRROR}" | grep -Eq '^[a-z0-9][a-z0-9.-]*[a-z0-9]$'; \
    node -e 'require("node:fs").writeFileSync("/tmp/yx-apt-ca.pem",require("node:tls").rootCertificates.join("\n")+"\n")'; \
    if [ -f /etc/apt/sources.list.d/debian.sources ]; then \
      sed -i "s|http://deb.debian.org|https://${APT_MIRROR}|g; s|http://security.debian.org|https://${APT_MIRROR}|g; s|https://deb.debian.org|https://${APT_MIRROR}|g; s|https://security.debian.org|https://${APT_MIRROR}|g" /etc/apt/sources.list.d/debian.sources; \
    fi; \
    apt_ok=0; \
    for attempt in $(seq 1 20); do \
      if apt-get -o Acquire::Retries=5 -o Acquire::https::Timeout=60 -o Acquire::https::CaInfo=/tmp/yx-apt-ca.pem update \
         && apt-get -o Acquire::Retries=5 -o Acquire::https::Timeout=60 -o Acquire::https::CaInfo=/tmp/yx-apt-ca.pem install -y --no-install-recommends \
              python3 python3-venv ca-certificates \
              libreoffice-writer-nogui \
              fontconfig fonts-noto-cjk fonts-liberation; then apt_ok=1; break; fi; \
      echo "apt attempt $attempt failed; retrying in 3s"; sleep 3; \
    done; \
    [ "$apt_ok" = "1" ]; \
    rm -rf /var/lib/apt/lists/*; rm -f /tmp/yx-apt-ca.pem

# 宋体→Noto Serif CJK SC、黑体→Noto Sans CJK SC、Times New Roman→Liberation Serif。
# 与 harness 镜像同一份 fonts.conf；PDF 字体核验门（inspect_pdf_fonts）仍会兜底。
COPY deploy/images/harness/fonts.conf /etc/fonts/conf.d/99-yx-cjk.conf
RUN fc-cache -f && fc-match '宋体' && fc-match '黑体' && fc-match 'Times New Roman'

WORKDIR /app/handbook-render

# 纯 Python 依赖（python-docx / pypdf 等，与 study-manual 的 vendor 同源）。
COPY services/handbook-render/vendor/python/requirements.txt /tmp/requirements.txt
RUN python3 -m venv /opt/handbook/.tools/office-venv \
  && /opt/handbook/.tools/office-venv/bin/pip install --index-url "${PIP_INDEX_URL}" \
       --no-cache-dir --disable-pip-version-check -r /tmp/requirements.txt \
  && rm -f /tmp/requirements.txt

# 服务源码（Node 24 直接运行 TypeScript，无构建步骤）+ 渲染用 vendored Python。
COPY services/handbook-render/package.json ./package.json
COPY services/handbook-render/tsconfig.json ./tsconfig.json
COPY services/handbook-render/src ./src
COPY services/handbook-render/vendor ./vendor

# 非 root 运行；/data 是唯一可写目录（keys 卷 / registry 卷挂载点）。
RUN mkdir -p /data/keys /data/registry \
  && useradd --uid 10001 --user-group --create-home --home-dir /data/home --shell /usr/sbin/nologin handbook \
  && chown -R handbook:handbook /data \
  && chmod 0700 /data /data/keys \
  && chmod 0755 /data/registry

ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    YX_HANDBOOK_RENDER_PORT=8081 \
    YX_HANDBOOK_KEYS_DIR=/data/keys \
    YX_HANDBOOK_REGISTRY_FILE=/data/registry/handbook-public-keys.json \
    DSH_OFFICE_PYTHON=/opt/handbook/.tools/office-venv/bin/python \
    YX_HANDBOOK_SOFFICE_BIN=soffice

USER handbook
WORKDIR /app/handbook-render
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"
EXPOSE 8081

CMD ["node", "src/main.ts"]
