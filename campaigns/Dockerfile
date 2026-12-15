FROM node:24.21.0-bookworm-slim AS build
WORKDIR /workspace/campaigns
COPY campaigns/package*.json ./
RUN npm ci
COPY campaigns/ ./
COPY frontend/src/engine/ /workspace/frontend/src/engine/
COPY frontend/src/campaigns/appearanceCatalog.json /workspace/frontend/src/campaigns/appearanceCatalog.json
RUN npm run build && npm prune --omit=dev

FROM node:24.21.0-bookworm-slim
ENV NODE_ENV=production PORT=8090 CAMPAIGNS_DATA_DIR=/data
WORKDIR /app
COPY --from=build --chown=node:node /workspace/campaigns/package*.json ./
COPY --from=build --chown=node:node /workspace/campaigns/node_modules ./node_modules
COPY --from=build --chown=node:node /workspace/campaigns/dist ./dist
RUN mkdir /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8090/campaigns-api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.mjs"]
