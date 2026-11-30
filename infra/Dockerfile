# syntax=docker/dockerfile:1.7
# Multi-stage build for the Kin web app, worker and one-shot tools (migrate, seed).
# Pin the base by digest for deployments: docker buildx imagetools inspect node:24-bookworm-slim
ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS base
ENV CI=1 NEXT_TELEMETRY_DISABLED=1 COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

# ---- dependencies (frozen lockfile) ------------------------------------------
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY apps/voice-gateway/package.json apps/voice-gateway/
COPY packages/contracts/package.json packages/contracts/
COPY packages/domain/package.json packages/domain/
COPY packages/fixtures/package.json packages/fixtures/
COPY packages/intent/package.json packages/intent/
COPY packages/providers/package.json packages/providers/
COPY packages/voice/package.json packages/voice/
COPY packages/db/package.json packages/db/
COPY packages/service/package.json packages/service/
RUN pnpm install --frozen-lockfile

# ---- build: worker bundle and Next.js standalone ------------------------------
FROM deps AS build
# Clerk's publishable key is public and is inlined into the browser bundle at build time.
ARG NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=""
ENV NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=${NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY}
COPY . .
RUN pnpm --filter @kin/worker build \
 && pnpm --filter @kin/voice-gateway build \
 && pnpm --filter @kin/web build \
 && pnpm deploy --legacy --filter=@kin/worker --prod /out/worker \
 && pnpm deploy --legacy --filter=@kin/voice-gateway --prod /out/voice

# ---- open-source Piper voices (sherpa-onnx packaging) -------------------------
FROM ${NODE_IMAGE} AS voices
RUN apt-get update && apt-get install -y --no-install-recommends curl bzip2 ca-certificates && rm -rf /var/lib/apt/lists/*
COPY infra/download-voices.sh /tmp/download-voices.sh
RUN VOICES_DIR=/voices bash /tmp/download-voices.sh

# ---- web: Next.js standalone server, non-root ---------------------------------
FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 VOICES_DIR=/app/voices
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
COPY --from=voices --chown=node:node /voices ./voices
USER node
EXPOSE 3000
WORKDIR /app/apps/web
CMD ["node", "server.js"]

# ---- worker: compiled JavaScript, production dependencies only ----------------
FROM ${NODE_IMAGE} AS worker
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/worker/node_modules ./node_modules
COPY --from=build --chown=node:node /out/worker/package.json ./package.json
COPY --from=build --chown=node:node /repo/apps/worker/dist ./dist
USER node
STOPSIGNAL SIGTERM
CMD ["node", "dist/main.js"]

# ---- voice: Plivo media gateway (WebSocket), compiled JavaScript ---------------
FROM ${NODE_IMAGE} AS voice
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/voice/node_modules ./node_modules
COPY --from=build --chown=node:node /out/voice/package.json ./package.json
COPY --from=build --chown=node:node /repo/apps/voice-gateway/dist ./dist
USER node
EXPOSE 8080
STOPSIGNAL SIGTERM
CMD ["node", "dist/main.js"]

# ---- tools: migrations and the idempotent demo seed ---------------------------
FROM worker AS tools
ENV MIGRATIONS_DIR=/app/migrations
COPY --from=build --chown=node:node /repo/packages/db/migrations ./migrations
CMD ["node", "dist/migrate.js"]
