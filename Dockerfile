FROM node:26-alpine AS base
WORKDIR /app
# Prisma 7 Migrate uses OpenSSL. Both ORM versions use the pg driver.
RUN apk upgrade --no-cache \
    && apk add --no-cache openssl ca-certificates \
        'zlib>=1.3.2-r1' 'musl>=1.2.6-r3' 'musl-utils>=1.2.6-r3'
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS deps
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS builder
COPY . .
ENV DATABASE_URL=postgresql://build:build@127.0.0.1:5432/build
RUN npm run build && npm run worker:build && npm run admin:build

FROM deps AS migrate-deps
COPY scripts/container-package.mjs ./scripts/container-package.mjs
RUN node scripts/container-package.mjs \
    && npm prune --omit=dev --ignore-scripts --offline \
    && node -e "for (const dir of ['node_modules/@prisma/client', 'node_modules/.cache']) require('node:fs').rmSync(dir, { recursive: true, force: true })" \
    && npm cache clean --force

# Production commands run with node directly. Do not ship npm/npx (including
# their separate vulnerable dependency tree) or Yarn in either final image.
FROM base AS production-base
RUN rm -rf /usr/local/lib/node_modules/npm /opt/yarn* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg

FROM production-base AS runtime-files
COPY --from=builder /app/.next/standalone ./
COPY --from=builder /app/.next/static ./.next/static
COPY --from=builder /app/public ./public
COPY --from=builder /app/dist/worker.cjs ./dist/worker.cjs
COPY --from=builder /app/dist/prisma-client.cjs ./dist/prisma-client.cjs
COPY scripts/verify-container-runtime.mjs /tmp/verify-container-runtime.mjs
RUN node /tmp/verify-container-runtime.mjs /app

FROM production-base AS migrate
ENV NODE_ENV=production
COPY --from=migrate-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=migrate-deps --chown=node:node /app/package.json ./package.json
COPY --from=runtime-files --chown=node:node /app/node_modules/@prisma/client ./node_modules/@prisma/client
COPY --from=builder --chown=node:node /app/prisma7.config.ts ./prisma7.config.ts
COPY --from=builder --chown=node:node /app/prisma ./prisma
COPY --from=builder --chown=node:node /app/dist/admin ./dist/admin
COPY --from=builder --chown=node:node /app/dist/prisma-client.cjs ./dist/prisma-client.cjs
USER node
CMD ["node", "node_modules/@prisma/prisma7/build/prisma7.js", "migrate", "deploy"]

FROM production-base AS runtime
ENV NODE_ENV=production PORT=3000 HOSTNAME=0.0.0.0
COPY --from=runtime-files --chown=node:node /app ./
USER node
EXPOSE 3000
CMD ["node", "server.js"]
