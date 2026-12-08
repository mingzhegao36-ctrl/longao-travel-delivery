FROM node:24-bookworm-slim AS web-build
WORKDIR /build/web
COPY web-admin/package.json web-admin/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web-admin/ ./
RUN npm run build

FROM node:24-bookworm-slim AS api-build
WORKDIR /app
COPY backend/package.json backend/package-lock.json backend/.npmrc ./
COPY backend/apps/api/package.json ./apps/api/package.json
COPY backend/apps/miniprogram/package.json ./apps/miniprogram/package.json
RUN npm ci --workspace=@longao/api --include-workspace-root --no-audit --no-fund
COPY backend/apps/api/ ./apps/api/
RUN npm run build --workspace=@longao/api && npm prune --omit=dev --workspace=@longao/api --include-workspace-root --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=api-build --chown=node:node /app/node_modules ./node_modules
COPY --from=api-build --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=api-build --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --from=web-build --chown=node:node /build/web/dist ./public-web
COPY --chown=node:node backend/deploy/ ./deploy/
USER node
EXPOSE 8080
CMD ["node", "deploy/start.mjs"]
