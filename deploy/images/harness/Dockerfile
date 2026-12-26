# 不使用自定义 syntax 前端（本机对 registry-1.docker.io 间歇性 EOF；
# 构建所需的 BuildKit 特性都是内置的）。
#
# 用户 Harness 实例镜像（TASK-1.2）
#
# 结构：
#   build  —— Node 24 + 编译工具，安装 runtime 依赖、构建 profile 中的研学插件、安装 profile 依赖
#   export —— 只挑运行时需要的文件，扔掉构建期 node_modules/src
#   runtime—— node:24-bookworm-slim，非 root、只读根文件系统可运行、/data 唯一可写目录
#
# 构建（macOS arm64 上显式声明目标平台）：
#   docker buildx build --platform linux/arm64 \
#     -f deploy/images/harness/Dockerfile -t yx-harness:dev --load .
#
# 运行：
#   docker run --rm -p 127.0.0.1:3181:3180 \
#     -e YX_GATEWAY_VIRTUAL_KEY=sk-yx-example-not-a-real-key \
#     -e YX_GATEWAY_BASE_URL=http://gateway:4000 \
#     -e YX_IMAGE_GATEWAY_BASE_URL=http://gateway:4000/v1 \
#     -e YX_STUDY_API_BASE=http://study-backend:8896 \
#     -v yx-instance-data:/data --read-only --tmpfs /tmp:rw,noexec,nosuid,nodev,size=64m \
#     yx-harness:dev

ARG NODE_IMAGE=node:24-bookworm-slim
ARG DSH_VERSION=0.2.3-alpha.3
# npmjs 直连在国内云上只有几十 KB/s；构建期统一切 npmmirror，并把
# package-lock 里写死的 registry.npmjs.org 下载主机也替换掉。
ARG NPM_REGISTRY=https://registry.npmmirror.com

# ───────────────────────────────── build ─────────────────────────────────────
FROM ${NODE_IMAGE} AS build

# 构建网络可切换的 Debian 镜像（默认阿里云；海外构建可传 --build-arg APT_MIRROR=deb.debian.org）
ARG APT_MIRROR=mirrors.aliyun.com
ENV DEBIAN_FRONTEND=noninteractive
# 本机 Docker 出网经代理，对 deb.debian.org 有间歇性 EOF（SPIKE-04 同类问题）。
# 换阿里云镜像并做整轮重试，避免单次 InRelease 失败就让构建挂掉。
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
              python3 make g++ patch ca-certificates; then apt_ok=1; break; fi; \
      echo "apt attempt $attempt failed; retrying in 3s"; sleep 3; \
    done; \
    [ "$apt_ok" = "1" ]; \
    rm -rf /var/lib/apt/lists/*; rm -f /tmp/yx-apt-ca.pem

ARG NPM_REGISTRY=https://registry.npmmirror.com
ENV NPM_CONFIG_REGISTRY=${NPM_REGISTRY} \
    NPM_CONFIG_REPLACE_REGISTRY_HOST=always

# pnpm 用于安装 profile 的 link: 依赖（与仓库本机版本一致）。
RUN npm install -g pnpm@12.14.0 --no-audit --no-fund --fetch-retries=10 --fetch-timeout=120000

WORKDIR /src

# 1) Harness 运行时依赖（最大的层，单独复制以便命中缓存）。
COPY runtime/package.json runtime/package-lock.json ./runtime/
RUN cd runtime && npm ci --omit=dev --no-audit --no-fund --fetch-retries=10 --fetch-timeout=120000

# Filter MiniMax tool markup at the assistant chat renderer (live and replay).
COPY deploy/images/harness/patch-chat-text.mjs /tmp/patch-chat-text.mjs
RUN node /tmp/patch-chat-text.mjs /src/runtime/node_modules/@deepseek-ai/dsh-client-ui-chat/lib/client.js \
    /src/runtime/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js

COPY deploy/images/harness/patch-composer-guard.mjs /tmp/patch-composer-guard.mjs
RUN node /tmp/patch-composer-guard.mjs /src/runtime/node_modules/@deepseek-ai/dsh-client-ui-conversation/lib/client.js

# Session open failure self-heals: bounded backoff retry instead of a dead
# 'error' state that locked the composer forever (stress7 W2).
COPY deploy/images/harness/patch-session-reopen.mjs /tmp/patch-session-reopen.mjs
RUN node /tmp/patch-session-reopen.mjs /src/runtime/node_modules/@deepseek-ai/dsh-api-session-controller/lib/client.js

COPY deploy/images/harness/patch-experts.mjs /tmp/patch-experts.mjs
ARG STUDY_PROFILE=study-lite
RUN case "$STUDY_PROFILE" in study-lite) : ;; study-experts|study-production) node /tmp/patch-experts.mjs /src/runtime/node_modules/@deepseek-ai ;; *) exit 1 ;; esac

# 分栏拖拽 120fps 零重排修复（原 spawner 在线补丁的 canonical 构建期归属）：
# 上游 dsh-client-ui-layout 各发布版本都没有等价修复，按锚点改 runtime 里的
# 客户端 bundle；锚点漂移即构建失败。详见 deploy/images/harness/patch-smooth-drag.mjs。
COPY deploy/images/harness/patch-smooth-drag.mjs /tmp/patch-smooth-drag.mjs
RUN node /tmp/patch-smooth-drag.mjs /src/runtime/node_modules/@deepseek-ai/dsh-client-ui-layout/lib/client.js

# 2) 研学插件：构建 lib/（tsdown）。package-lock 保证可复现。
COPY deploy/profiles/study-lite ./deploy/profiles/study-lite
COPY deploy/profiles/study-experts /tmp/experts-profile
RUN if [ "$STUDY_PROFILE" != study-lite ]; then cp /tmp/experts-profile/package.json /tmp/experts-profile/pnpm-lock.yaml ./deploy/profiles/study-lite/; fi
COPY services/spawner/scripts/study-plugins.mjs ./services/spawner/scripts/
RUN node services/spawner/scripts/study-plugins.mjs > /tmp/study-plugins
COPY plugins ./plugins
COPY deploy/images/harness/patch-tool-output.mjs deploy/images/harness/patch-tool-web.mjs deploy/images/harness/plain-gateway-error.mjs ./deploy/images/harness/
RUN node deploy/images/harness/patch-tool-output.mjs runtime/node_modules/@deepseek-ai/dsh-client-ui-tool/lib/client.js
RUN set -eux; \
    for p in $(cat /tmp/study-plugins); do \
      cd "/src/plugins/$p"; \
      npm ci --no-audit --no-fund --fetch-retries=10 --fetch-timeout=120000; \
      npm run build; \
    done

# 3) 插件 lib 在运行时 import 的两个宿主包。放在 plugins/ 根，
#    让 研学插件共用一份，避免把各自的 dev node_modules 带进镜像。
# 前置 FROM 的 ARG 在 RUN 里不可见，必须在阶段内重新声明（否则版本为空 → 装到 latest）。
ARG DSH_VERSION=0.2.3-alpha.3
RUN mkdir -p /export/plugins \
  && printf '{"name":"harness-plugin-host-deps","private":true}\n' > /export/plugins/package.json \
  && test -n "${DSH_VERSION}" \
  && npm install --prefix /export/plugins --no-save --no-audit --no-fund \
       "@deepseek-ai/dsh-tools@${DSH_VERSION}" "@deepseek-ai/dsh-llm@${DSH_VERSION}" \
  && node -e "for (const p of ['dsh-tools','dsh-llm']) { const v = require('/export/plugins/node_modules/@deepseek-ai/' + p + '/package.json').version; if (v !== process.env.DSH_VERSION) { console.error(p + ' 版本不符：' + v + ' != ' + process.env.DSH_VERSION); process.exit(1) } }"

# 4) profile 依赖（dsh-image-gen + 各 link: 插件）。
# 供应链固定（2026-12-22，工作包 2-4）：pnpm-lock.yaml 进仓库，--frozen-lockfile
# 安装——dsh-image-gen 与其唯一运行时依赖 undici 的版本与 integrity 哈希全部固定，
# 上游重发同名版本或锁文件与 package.json 漂移时构建失败，不再每次重新解析。
# pnpm 写的 .pnpm-workspace-state 是 0600；入口脚本要以非 root 复制整个
# profile 到 /data，必须让运行用户可读。
# npmjs 直连在国内云上仅约 50KB/s（31MB 的 dsh-image-gen 要 10 分钟以上）；
# npmmirror CDN 实测 15MB/s。registry 全覆盖不影响固定性：锁文件里的 integrity
# 哈希对 tarball 内容校验，与镜像站无关。
RUN cd /src/deploy/profiles/study-lite && pnpm install --prod --frozen-lockfile --registry="${NPM_REGISTRY}" \
  && chmod -R a+rX node_modules

# 4.1) dsh-image-gen 构建期补丁：
#      a. 模型选择持久化（localStorage，候选列表内恢复）；
#      b. 无限画布补落（无画布时也入队、卸载不丢待落项）；
#      c. StudioView 挂载期间 tldraw 常驻（预览界面隐藏但不卸载），
#         生成完成即落地，不依赖手动切一次「无限画布」；
#      d. 主输入栏生图胶囊中文标签改为「生图」（原「OpenAI 兼容」）。
#      详见 docs/deploy/canvas-landing-report.md。
COPY deploy/images/harness/patch-image-gen.mjs deploy/images/harness/patch-image-host.mjs deploy/images/harness/image-file-size.mjs /tmp/
RUN node /tmp/patch-image-gen.mjs \
      /src/deploy/profiles/study-lite/node_modules/dsh-image-gen/lib/client.js \
  && node /tmp/patch-image-host.mjs /src/deploy/profiles/study-lite/node_modules/dsh-image-gen/lib/index.js

# ───────────────────────────────── export ────────────────────────────────────
# 只带走运行时需要的文件；构建期的 node_modules/src 留在被丢弃的层里。
FROM build AS export

RUN set -eux; \
    for p in $(cat /tmp/study-plugins); do \
      mkdir -p "/export/plugins/$p"; \
      cd "/src/plugins/$p"; \
      cp -a package.json cordis.patch.yml lib /export/plugins/$p/; \
      if [ "$p" = study-experts ]; then cp -a packs inspect.mjs "/export/plugins/$p/"; fi; \
      for extra in vendor references skills; do \
        if [ -d "$extra" ]; then cp -a "$extra" "/export/plugins/$p/"; fi; \
      done; \
    done; \
    mkdir -p /export/plugins/study-material-design/scripts; \
    cp -a /src/plugins/study-material-design/scripts/crop-to-ratio.py /export/plugins/study-material-design/scripts/

# ───────────────────────────────── runtime ───────────────────────────────────
COPY services/spawner/scripts/generate-builtin-plugin-inventory.mjs ./services/spawner/scripts/
RUN node services/spawner/scripts/generate-builtin-plugin-inventory.mjs /export/plugins /export/builtin-plugin-inventory.json

COPY deploy/images/harness/entrypoint.mjs deploy/images/harness/user-layer.mjs ./deploy/images/harness/
COPY docs/ops/exp-09-wuliang-compat.patch /tmp/wuliang.patch
RUN if [ "$STUDY_PROFILE" = study-experts ]; then patch -p1 -F0 < /tmp/wuliang.patch; fi
FROM ${NODE_IMAGE} AS runtime
LABEL yx.tenant-token-file="1"

ARG APT_MIRROR=mirrors.aliyun.com
# 云上直连 pypi.org 实测约 15 KB/s，20 秒的 wheel 要下载几分钟，
# 构建经常卡死在 pip 这一步。与 apt 同理切到阿里云镜像。
ARG PIP_INDEX_URL=https://mirrors.aliyun.com/pypi/simple
ENV DEBIAN_FRONTEND=noninteractive
# bubblewrap/util-linux：Harness 沙箱在容器内的降级路径（SPIKE-03）；
# python3-venv + 纯 Python 依赖：study-manual 的 DOCX 生成。
# fontconfig + fonts-noto-cjk + fonts-liberation（2026-12-05，P0-2）：
#   study-manual 的 DOCX 固定写宋体/黑体/Times New Roman，镜像缺字体时
#   LibreOffice 回退 OpenSymbol（无 CJK 字形），PDF 变成白纸。这里装可自由
#   分发的等价字体，默认家族名即 Noto Serif/Sans CJK SC 与 Liberation。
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
              bubblewrap util-linux python3 python3-venv ca-certificates \
              fontconfig fonts-noto-cjk fonts-liberation; then apt_ok=1; break; fi; \
      echo "apt attempt $attempt failed; retrying in 3s"; sleep 3; \
    done; \
    [ "$apt_ok" = "1" ]; \
    rm -rf /var/lib/apt/lists/*; rm -f /tmp/yx-apt-ca.pem

# 宋体→Noto Serif CJK SC、黑体→Noto Sans CJK SC、Times New Roman→Liberation Serif。
# 系统层兜底（libreoffice-kit 自身还有 fontkit fallback，两层互补）。
COPY deploy/images/harness/fonts.conf /etc/fonts/conf.d/99-yx-cjk.conf
RUN fc-cache -f && fc-match '宋体' && fc-match '黑体' && fc-match 'Times New Roman'

COPY --from=export /src/plugins/study-manual/vendor/python/requirements.txt /tmp/requirements.txt
RUN python3 -m venv /opt/harness/.tools/office-venv \
  && /opt/harness/.tools/office-venv/bin/pip install --index-url "${PIP_INDEX_URL}" \
       --no-cache-dir --disable-pip-version-check -r /tmp/requirements.txt \
  && rm -f /tmp/requirements.txt

COPY --from=export /src/runtime /opt/harness/runtime
# dsh-tool-web 的工具名 web_search/web_fetch 与 LiteLLM 的 hosted web tools
# 重名：两者同时出现时上游收到重复工具名并 400。构建期改成 yx_ 前缀，
# 工具执行链路不变（详见 docs/deploy/web-search-proxy.md §2.1）。
COPY deploy/images/harness/patch-tool-web.mjs /tmp/patch-tool-web.mjs
RUN node /tmp/patch-tool-web.mjs \
      /opt/harness/runtime/node_modules/@deepseek-ai/dsh-tool-web/lib/index.js \
  && rm -f /tmp/patch-tool-web.mjs
COPY --from=export /export/plugins /opt/harness/plugins
COPY --from=export --chmod=0400 /export/builtin-plugin-inventory.json /opt/harness/builtin-plugin-inventory.json
COPY --from=export /src/deploy/profiles/study-lite /opt/harness/deploy/profiles/study-lite
# 平台级模板参考图（44 张，只读）：插件静态路由优先读 /opt/harness/template-refs。
# 云上共享后端也通过 /api/template-refs/* 提供同一份内容（便于不重建镜像地更新）；
# 镜像内副本保证实例与后端短暂断连时模板卡片仍能渲染。
COPY template-refs /opt/harness/template-refs
COPY --from=export /src/deploy/images/harness/entrypoint.mjs /src/deploy/images/harness/user-layer.mjs /opt/harness/bin/
COPY deploy/images/harness/plugin-controls.mjs deploy/images/harness/production.mjs deploy/images/harness/healthcheck.mjs /opt/harness/bin/
# 生图能力表：全仓库唯一的一份（研学后端与模板中心读的是同一个文件），入口脚本
# 从同目录读它来生成 openaiCompatSizes。漏了这一行实例仍能启动，但不会下发比例表。
COPY study-mock/server/src/image-model-capabilities.json /opt/harness/bin/image-model-capabilities.json
COPY deploy/images/harness/image-capabilities.mjs /opt/harness/bin/image-capabilities.mjs

# 非 root 运行用户；/data 是唯一可写目录（命名卷首次挂载会继承此处的属主）。
RUN mkdir -p /data \
  && useradd --uid 10001 --user-group --create-home --home-dir /data/home --shell /usr/sbin/nologin harness \
  && mkdir -p /data/dsh-home /data/workspace /data/manual /data/tenant \
  && chown -R harness:harness /data \
  && chmod 0700 /data /data/dsh-home /data/workspace /data/manual /data/tenant \
  && chmod 0755 /opt/harness/bin/*.mjs

# COPY 和 cp -a 会保留私有检出的 0600/0700。仅给 harness 组补齐运行资源的
# 读取和遍历权限。find 默认不跟随符号链接，排除 /data 和 root 专用的插件清单。
RUN find /opt/harness/runtime /opt/harness/deploy/profiles/study-lite \
         /opt/harness/plugins /opt/harness/template-refs /opt/harness/bin/image-model-capabilities.json \
      \( -type d ! -perm -0005 -o -type f ! -perm -0004 \) \
      -exec chgrp harness {} + -exec chmod g=rX {} +

# /tmp 是 noexec 的 tmpfs；loader 默认把 .node 复制到 $TMPDIR 再 dlopen，
# 会报 “failed to map segment”。禁止缓存，直接从只读的 /opt 加载。
ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TMPDIR=/tmp \
    PATH=/usr/local/bin:/usr/bin:/bin \
    NODE_OPTIONS=--max-old-space-size=512 \
    NARB_DISABLE_NATIVE_CACHE=1 \
    DSH_HOME=/data/dsh-home \
    HOME=/data/home \
    YX_WORKSPACE_DIR=/data/workspace \
    YX_MANUAL_PYTHON=/opt/harness/.tools/office-venv/bin/python \
    YX_MANUAL_HOST_RUNTIME=/opt/harness/runtime \
    YX_MANUAL_OUTPUT_DIR=/data/manual

ARG STUDY_PROFILE=study-lite
RUN printf '%s\n' "$STUDY_PROFILE" > /opt/harness/bin/study-profile
ENV YX_EXPERT_PROFILE=${STUDY_PROFILE}
LABEL yx.study-profile="${STUDY_PROFILE}"
USER harness
WORKDIR /data/workspace

# 镜像溯源：deploy.sh 以构建时的完整提交号填充（docker inspect 可读）。
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"

# 实例端口只在 tenant-net 内可达，不 publish 到宿主机（生产）。
EXPOSE 3180

VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=8s --start-period=60s --retries=3 \
  CMD ["node", "/opt/harness/bin/healthcheck.mjs"]

ENTRYPOINT ["node", "/opt/harness/bin/entrypoint.mjs"]
