# PPT 工作区服务镜像（plugins/study-photo-deck/server）
#
# 高性能架构版（2026-12-18）：
# - 引入原生 C++/SIMD libvips (sharp) 异步多核图像处理，彻底消除单线程事件循环阻塞
# - 浏览器预览输出 WebP（支持透明特效），导出 PPTX 对不透明照片/边框输出 MozJPEG
# - 剔除不再使用的 27MB 遗留航天演示库存 PNG，减小镜像体积
# - 非 root 运行，/data 为唯一可写状态卷

ARG NODE_IMAGE=node:24-bookworm-slim
ARG NPM_REGISTRY=https://registry.npmmirror.com

# ── 运行时依赖（pptxgenjs + jszip + tsx + sharp 原生图像引擎）──
FROM ${NODE_IMAGE} AS deps
ARG NPM_REGISTRY
WORKDIR /deps
RUN printf '{"name":"yx-photo-deck-runtime","private":true,"type":"module"}\n' > package.json \
  && npm install --registry="$NPM_REGISTRY" --omit=dev --no-fund --no-audit \
     pptxgenjs@4.0.1 jszip@3.10.1 tsx@4.20.6 sharp@0.34.5 \
  && npm cache clean --force

# ── runtime ──
FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    YX_DECK_BIND=0.0.0.0 \
    YX_DECK_WORKSPACE_PORT=4199 \
    YX_DECK_DATA_DIR=/data
WORKDIR /app

COPY --from=deps /deps/node_modules ./node_modules
# 服务代码（server 引 ../src，两级都要）
COPY plugins/study-photo-deck/src ./src
COPY plugins/study-photo-deck/server ./server
# 仅保留轻量的映射清单与空 stock 目录（2026-12-18 起不再混入 27MB 遗留航天库存图）
RUN mkdir -p /app/.photo-cache/stock /data
COPY plugins/study-photo-deck/.photo-cache/key-map.json ./.photo-cache/key-map.json

# 非 root 运行；/data 是唯一可写状态卷（用户 workspace-state/照片/导出）
RUN chown -R node:node /data /app
USER node
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"
EXPOSE 4199
CMD ["node_modules/.bin/tsx", "server/workspace.ts"]
