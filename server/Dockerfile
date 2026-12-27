# ============================================================
# Stage 1 — Builder (compiles TypeScript for @krikbuzz/server)
# Build from repo root: docker build -f server/Dockerfile .
# ============================================================
FROM node:22-alpine AS builder

WORKDIR /app

# Copy workspace manifests first for optimal Docker layer caching
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/

# Install server + workspace devDependencies needed for tsc compilation
RUN npm ci --workspace @krikbuzz/server --include-workspace-root=false

# Copy server source, TS configs, and Drizzle SQL migrations
COPY server/tsconfig.json server/tsconfig.build.json ./server/
COPY server/src ./server/src
COPY server/drizzle ./server/drizzle

# Compile TypeScript -> /app/server/dist
RUN npm --workspace @krikbuzz/server run build

# ============================================================
# Stage 2 — Production Runner (non-root, prod deps only)
# ============================================================
FROM node:22-alpine AS runner

ENV NODE_ENV=production
ENV PORT=4000

WORKDIR /app

# Copy manifests and install ONLY production dependencies for @krikbuzz/server
COPY package.json package-lock.json ./
COPY server/package.json ./server/
COPY client/package.json ./client/

RUN npm ci --omit=dev --workspace @krikbuzz/server --include-workspace-root=false \
    && npm cache clean --force

# Copy compiled server bundle and Drizzle migrations from Stage 1
COPY --from=builder /app/server/dist ./server/dist
COPY --from=builder /app/server/drizzle ./server/drizzle

# Hand ownership to non-root node user
RUN chown -R node:node /app

WORKDIR /app/server
USER node

EXPOSE 4000

HEALTHCHECK --interval=15s --timeout=5s --start-period=25s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Race-free startup: bootstrap.js acquires a Postgres advisory lock, applies
# idempotent Drizzle migrations + idempotent seed, then execs node dist/index.js.
CMD ["sh", "-c", "node dist/db/bootstrap.js && exec node dist/index.js"]
