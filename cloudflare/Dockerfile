# Brújula MVP image for Cloudflare Containers. Same content as api/Dockerfile (the AWS image),
# with one difference: the database is Railway Postgres, whose TCP proxy presents a certificate
# made for `localhost`. The API checks the chain against the CA pinned by `npm run bootstrap`
# (cloudflare/build/db-ca.crt) and not the name: DATABASE_SSL=verify-ca.
#
# COPY only, nothing runs: it builds for linux/amd64 on an arm64 Mac without emulation.
# Build context: the repository root, filtered by /.dockerignore. Build with cloudflare/deploy.sh.

FROM node:26-bookworm-slim

WORKDIR /app/api

COPY api/dist ./dist
COPY api/migrations ./migrations
COPY api/src/passes/apple-model ./passes/apple-model
COPY api/src/passes/strips ./passes/strips
COPY web/dist /app/web/dist
COPY cloudflare/build/db-ca.crt /app/certs/db-ca.crt

# Secrets are NOT here: the Worker passes them from `wrangler secret put` (cloudflare/src/index.ts).
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    TRUST_PROXY=1 \
    WEB_DIST_DIR=/app/web/dist \
    MIGRATIONS_DIR=/app/api/migrations \
    APPLE_PASS_MODEL_DIR=/app/api/passes/apple-model \
    WALLET_STRIPS_DIR=/app/api/passes/strips \
    DATABASE_SSL=verify-ca \
    DATABASE_CA_FILE=/app/certs/db-ca.crt

USER node

EXPOSE 8080

CMD ["node", "--enable-source-maps", "dist/server.cjs"]
