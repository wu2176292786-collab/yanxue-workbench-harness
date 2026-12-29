FROM node:24-bookworm-slim
WORKDIR /app
COPY backend/study/package.json backend/study/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --fetch-retries=2
COPY backend/study/src ./src
USER node
ENTRYPOINT ["node", "src/exp09-pilot.mjs", "/pilot", "/run/secrets/pilot.json", "--internal-container"]
