#!/usr/bin/env bash
# Brújula MVP on Cloudflare: build the app and the API on this Mac, then `wrangler deploy`
# (which builds cloudflare/Dockerfile for linux/amd64 and pushes it). Steps: cloudflare/README.md.
#
#   cloudflare/deploy.sh
#
# The database setup and the secrets are a separate, one-time step: `npm run bootstrap`.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"

die() { echo "✗ $*" >&2; exit 1; }
log() { echo; echo "▸ $*"; }

command -v docker >/dev/null || die "falta docker"
docker info >/dev/null 2>&1 || die "Docker no responde. Arranca colima: colima start"
[ -f "$ROOT/node_modules/expo/tsconfig.base.json" ] || die "faltan las dependencias de la raíz: corre 'npm ci' en $ROOT"
[ -d "$HERE/node_modules/wrangler" ] || (cd "$HERE" && npm ci --no-audit --no-fund)

RELEASE_ID="$(git -C "$ROOT" rev-parse --short HEAD)$(git -C "$ROOT" diff --quiet HEAD -- api web src || echo -dirty)"

log "web (VITE_APP_MODE=full)"
# Vite bakes EXPO_PUBLIC_ODOO_URL into the bundle: a value left in this terminal must never reach a release.
(cd "$ROOT/web" && env -u EXPO_PUBLIC_ODOO_URL VITE_APP_MODE=full npm run build)
[ -f "$ROOT/web/dist/index.html" ] || die "el build de web no dejó web/dist/index.html"

log "api"
(cd "$ROOT/api" && npm run build)
[ -f "$ROOT/api/dist/server.cjs" ] || die "el build de api no dejó api/dist/server.cjs"

log "certificado de la base (fijado por npm run bootstrap)"
mkdir -p "$HERE/build"
[ -f "$HOME/.config/brujula-mvp/db-ca.crt" ] || die "falta ~/.config/brujula-mvp/db-ca.crt: corre primero 'cd cloudflare && npm run bootstrap'"
cp "$HOME/.config/brujula-mvp/db-ca.crt" "$HERE/build/db-ca.crt"

log "la app para el borde de Cloudflare (build/web)"
rm -rf "$HERE/build/web"
cp -R "$ROOT/web/dist" "$HERE/build/web"
# _redirects belongs to the menu on Cloudflare Pages: here the Worker routes /api/*
rm -f "$HERE/build/web/_redirects" "$HERE/build/web/_headers"
cat > "$HERE/build/web/_headers" <<'HEADERS'
/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Content-Security-Policy: default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; script-src 'self' https://challenges.cloudflare.com https://accounts.google.com; style-src 'self' 'unsafe-inline' https://accounts.google.com; img-src 'self' data: blob: https:; font-src 'self' data:; media-src 'self' blob: data:; connect-src 'self' https://challenges.cloudflare.com https://accounts.google.com; frame-src https://challenges.cloudflare.com https://accounts.google.com; worker-src 'self' blob:; manifest-src 'self'
  Permissions-Policy: camera=(self), geolocation=(self), microphone=(), payment=()
  Strict-Transport-Security: max-age=31536000; includeSubDomains
/assets/*
  Cache-Control: public, max-age=31536000, immutable
/menu/*
  Cache-Control: public, max-age=604800, stale-while-revalidate=2592000
/products/*
  Cache-Control: public, max-age=604800, stale-while-revalidate=2592000
/chile/*
  Cache-Control: public, max-age=604800, stale-while-revalidate=2592000
/video/*
  Cache-Control: public, max-age=604800, stale-while-revalidate=2592000
/brand/*
  Cache-Control: public, max-age=86400, stale-while-revalidate=2592000
/fonts/*
  Cache-Control: public, max-age=2592000
HEADERS

log "wrangler deploy (versión $RELEASE_ID)"
cd "$HERE"
npx wrangler deploy --var "RELEASE_ID:$RELEASE_ID"

log "Listo. La primera vez el contenedor tarda unos minutos en aparecer."
