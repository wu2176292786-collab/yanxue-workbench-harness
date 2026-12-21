# Gateway front — no build step: Node 24 runs the TypeScript sources directly
# with type stripping. No dependencies, no install.
#
# Build context is the parent `services/` directory because the front embeds
# the image-quota module (D7) at ../../image-quota.
FROM node:24-slim

WORKDIR /app
COPY shared ./shared
COPY image-quota ./image-quota
COPY gateway-front ./gateway-front

WORKDIR /app/gateway-front
ENV NODE_ENV=production
ARG YX_REVISION=
LABEL org.opencontainers.image.revision="${YX_REVISION}"
EXPOSE 4000
USER node
CMD ["node", "src/main.ts"]
