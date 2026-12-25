FROM node:24-bookworm-slim
WORKDIR /app
COPY study-mock/server/package.json study-mock/server/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund --fetch-retries=2
COPY study-mock/server/src ./src
USER node
ENTRYPOINT ["node", "src/exp09-pilot.mjs", "/pilot", "/run/secrets/pilot.json", "--internal-container"]
