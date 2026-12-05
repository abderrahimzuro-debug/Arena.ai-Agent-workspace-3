FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/package.json
COPY mcp-server/package.json mcp-server/package.json
COPY canva-app/package.json canva-app/package.json
COPY chrome-extension/package.json chrome-extension/package.json
RUN npm ci --no-audit --no-fund
COPY shared shared
COPY mcp-server mcp-server
RUN npm run build:shared && npm run build:mcp && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV NODE_ENV=production BRIDGE_HOST=0.0.0.0 BRIDGE_PORT=8787 TOKEN_STORE_PATH=/data/tokens.json PAYLOAD_STORE_PATH=/data/payloads.json
WORKDIR /app
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/shared ./shared
COPY --from=build --chown=node:node /app/mcp-server ./mcp-server
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8787
CMD ["node", "mcp-server/dist/index.js", "--http"]
