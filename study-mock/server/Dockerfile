# 研学数据后端（study-mock）云上镜像。
#
# 构建上下文：study-mock/（不是 server/，因为模板种子在 ../data）。
# 运行用 tsx（内测阶段不引入编译步骤）。
# 数据存储：无 DATABASE_URL 时落 JSONL（YX_DATA_DIR，容器内 /data，挂卷）。
# 种子只有模板（templates.jsonl，来自仓库根 study-mock/data 的权威版本）；
# 项目/素材/工作区属于租户数据，不打进镜像，beta 用户使用时自行产生。
# entrypoint 在卷为空时复制种子；已初始化的卷不会被覆盖。

FROM node:24-bookworm-slim

WORKDIR /app

COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund --fetch-retries=8 --fetch-timeout=120000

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
ENTRYPOINT ["/docker-entrypoint.sh"]
CMD ["node_modules/.bin/tsx", "src/index.ts"]
