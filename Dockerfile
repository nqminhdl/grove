# syntax=docker/dockerfile:1

FROM node:22.18.0-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
RUN npm run build

FROM node:22.18.0-slim AS runner
WORKDIR /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=47831 \
    DB_PATH=/data/mindmaps.db

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY src/server ./src/server
COPY src/shared ./src/shared

RUN mkdir -p /data && chown -R node:node /app /data

USER node
VOLUME ["/data"]
EXPOSE 47831

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "const http = require('node:http'); const port = process.env.PORT || 47831; const req = http.get({ host: '127.0.0.1', port, path: '/api/health', headers: { Host: '127.0.0.1:' + port } }, (res) => { process.exit(res.statusCode === 200 ? 0 : 1); }); req.on('error', () => process.exit(1)); req.setTimeout(4000, () => { req.destroy(); process.exit(1); });"

CMD ["node", "--disable-warning=ExperimentalWarning", "./src/server/index.ts"]
