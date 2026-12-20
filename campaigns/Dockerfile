ARG NODE_IMAGE=node@sha256:0e0ff40c39bc087845bfb27465a0df4ea419520094bc35842ff83dd8cbe6f9b6
FROM ${NODE_IMAGE} AS build
WORKDIR /workspace/campaigns
COPY campaigns/package*.json ./
RUN npm ci
COPY campaigns/ ./
COPY frontend/src/engine/ /workspace/frontend/src/engine/
COPY frontend/src/campaigns/appearanceCatalog.json /workspace/frontend/src/campaigns/appearanceCatalog.json
RUN npm run build && npm prune --omit=dev

FROM ${NODE_IMAGE}
ENV NODE_ENV=production PORT=8090 CAMPAIGNS_DATA_DIR=/data
WORKDIR /app
COPY --from=build --chown=node:node /workspace/campaigns/package*.json ./
COPY --from=build --chown=node:node /workspace/campaigns/node_modules ./node_modules
COPY --from=build --chown=node:node /workspace/campaigns/dist ./dist
COPY --from=build /workspace/campaigns/scripts/backup.mjs ./backup.mjs
RUN mkdir /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:8090/campaigns-api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/server.mjs"]
