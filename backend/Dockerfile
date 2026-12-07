FROM node:24-bookworm-slim AS longao
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json ./apps/api/package.json
COPY apps/miniprogram/package.json ./apps/miniprogram/package.json
RUN npm ci --workspace=@longao/api --include-workspace-root --no-audit
COPY apps/api ./apps/api
RUN npm run build --workspace=@longao/api
RUN npm prune --omit=dev --workspace=@longao/api --include-workspace-root --no-audit

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY --from=longao --chown=node:node /app/node_modules ./node_modules
COPY --from=longao --chown=node:node /app/apps/api/package.json ./apps/api/package.json
COPY --from=longao --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --chown=node:node public-web ./public-web
COPY --chown=node:node deploy ./deploy
USER node
EXPOSE 8080
CMD ["node", "deploy/start.mjs"]

