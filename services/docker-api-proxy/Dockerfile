# docker-api-proxy 镜像（工作包 2-2）：spawner 降权的最小 Docker API 代理。
#
# 零依赖（只用 node 标准库），构建上下文就是本目录——有意不共享 services/
# 上下文：这个高权限组件的构建面越小越好。Node 24 原生跑 TS（类型剥离），
# 无构建步骤、无 npm install、无第三方包——供应链面为零。
#
# 注意 USER：Docker socket 属主组在容器内不可预知（与 spawner Dockerfile
# 头注同一妥协）。容器以 root 运行但 cap_drop ALL + no-new-privileges +
# 只读 rootfs（compose 层强制）——权限面就是「这个 socket 本身」。

ARG NODE_IMAGE=node:24-bookworm-slim
FROM ${NODE_IMAGE}

WORKDIR /app
COPY src ./src
COPY package.json ./

ENV NODE_ENV=production
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"

EXPOSE 2375
CMD ["node", "src/index.ts"]
