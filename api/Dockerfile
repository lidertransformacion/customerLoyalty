# The Brújula image: the API and the built PWA in one container, same origin.
#
# NOTHING IS COMPILED HERE. The image only copies what was built on the host, because the
# colima VM runs out of memory bundling a 60 MB web/dist. Build first, from the repository root:
#
#   (cd web && VITE_APP_MODE=full npm run build)     -> web/dist
#   (cd api && npm run build)                        -> api/dist/server.cjs, api/dist/migrate.cjs
#   docker build -f api/Dockerfile -t loyalty-api:$(git rev-parse --short HEAD) .
#
# The build context is the repository root, filtered by the whitelist in /.dockerignore:
# only api/dist, api/migrations and web/dist are ever sent to the builder.
# No node_modules, no .env, no source, no analisis/.
#
# api/dist is self-contained (esbuild bundles fastify, pg and the rest), so there is no
# `npm install` in the image and no package manager to keep patched.

FROM node:26-bookworm-slim

# ---------------------------------------------------------------------------------------------
# TODO(deploy): THE AMAZON RDS CA BUNDLE IS NOT IN THIS IMAGE YET, ON PURPOSE.
# It is a download from AWS, and nothing is downloaded while building this file. The deploy
# script fulfils this line: after `docker build`, infra/deploy.sh checks for the bundle at
# /app/certs/rds-global-bundle.pem (RDS_CA_PATH in infra/lib.sh) and, when it is missing,
# fetches https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem and adds it as one
# more layer:
#
#   FROM <this image>
#   COPY rds-ca.pem /app/certs/rds-global-bundle.pem
#
# Building by hand instead? Do the same two lines before pushing. The API connects to RDS with
# DATABASE_SSL=verify-full and REFUSES TO START in production when DATABASE_CA_FILE does not
# exist (rds.force_ssl is on, and `pg` does not trust Amazon's CA by default), so an image
# without the bundle fails its first health check instead of talking to the database unverified.
# ---------------------------------------------------------------------------------------------

WORKDIR /app/api

COPY api/dist ./dist
COPY api/migrations ./migrations
# schema 10: the Apple Wallet pass template and images (no secret; the certificates come from Secrets Manager)
COPY api/src/passes/apple-model ./passes/apple-model
COPY api/src/passes/strips ./passes/strips
COPY web/dist /app/web/dist

# Where things are inside the image. Secrets are NOT here: DATABASE_URL, PASSWORD_PEPPER,
# CEDULA_HMAC_KEY, COUNTER_TOKEN_KEY (and BOOTSTRAP_ADMIN_* for the first boot) come from
# Secrets Manager through the ECS task definition. PUBLIC_ORIGIN, RELEASE_ID and
# MIN_CLIENT_VERSION are plain variables of that task definition (infra/cfn/20-service.yaml).
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    TRUST_PROXY=1 \
    WEB_DIST_DIR=/app/web/dist \
    MIGRATIONS_DIR=/app/api/migrations \
    APPLE_PASS_MODEL_DIR=/app/api/passes/apple-model \
    WALLET_STRIPS_DIR=/app/api/passes/strips \
    DATABASE_SSL=verify-full \
    DATABASE_CA_FILE=/app/certs/rds-global-bundle.pem

# The official image ships an unprivileged `node` user (uid 1000). Everything above is owned by
# root and read-only to it: the process can serve the files but cannot change them.
USER node

EXPOSE 8080

# The service:        node --enable-source-maps dist/server.cjs      (this CMD)
# The migration task: node --enable-source-maps dist/migrate.cjs     (command override, run
#                     before the service is updated; the deploy script reads its exit code)
CMD ["node", "--enable-source-maps", "dist/server.cjs"]
