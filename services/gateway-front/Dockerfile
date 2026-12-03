# Gateway front — no build step: Node 24 runs the TypeScript sources directly
# with type stripping. No dependencies, no install.
FROM node:24-slim

WORKDIR /app
COPY package.json ./
COPY src ./src

ENV NODE_ENV=production
EXPOSE 4000
USER node
CMD ["node", "src/main.ts"]
