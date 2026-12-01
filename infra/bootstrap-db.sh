#!/usr/bin/env bash
# One-time database bootstrap, run by the owner after the data stack exists.
# Safe to run again: it never replaces a key or a password that already exists.
#
# What it does:
#   1. Fills the application secret with the keys that are missing: the four
#      random application keys, DB_APP_PASSWORD, DATABASE_URL and the first
#      admin (BOOTSTRAP_ADMIN_USERNAME, default "admin", and its password).
#   2. Starts a one-off Fargate task (psql, as the RDS master user) that
#      creates the role loyalty_app with that password, makes it the owner of
#      the database, creates the group loyalty_service and the service login
#      loyalty_api in it (DB_API_PASSWORD, API_DATABASE_URL: schema 3), and
#      signs in as both to prove they work.
#
# The master password never reaches this Mac: ECS hands it to the task from
# the secret RDS manages. The application keys are generated here, in memory,
# and go straight to Secrets Manager; nothing secret is printed or left on disk.
#
#   infra/bootstrap-db.sh
#
# Options (environment):
#   SKIP_SQL=1                 only write the secret, do not start the task
#   DB_HOST=<endpoint>         with REWRITE_DATABASE_URL=1, point DATABASE_URL at
#   REWRITE_DATABASE_URL=1     another instance (after a point-in-time restore)
set -euo pipefail
umask 077

# shellcheck source=lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

need_cmd aws node
log "Identidad"
require_identity

log "Leyendo los stacks $FOUNDATION_STACK y $DATA_STACK"
load_foundation
DB_HOST="${DB_HOST:-$(stack_output "$DATA_STACK" DbEndpoint)}"
DB_PORT="${DB_PORT:-$(stack_output "$DATA_STACK" DbPort)}"
DB_NAME="$(stack_output "$DATA_STACK" DbName)"
DB_ROLE="$(stack_output "$DATA_STACK" DbAppRole)"
# schema 3: the service's own login (a member of loyalty_service). A data stack
# deployed before it has no such output: the default name, as in the template.
DB_API_ROLE="$(stack_output "$DATA_STACK" DbServiceRole 2>/dev/null || true)"
DB_API_ROLE="${DB_API_ROLE:-loyalty_api}"
BOOTSTRAP_TASKDEF="$(stack_output "$DATA_STACK" BootstrapTaskDefinitionArn)"
info "base de datos: $DB_HOST:$DB_PORT/$DB_NAME, rol de la aplicación: $DB_ROLE"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# ------------------------------------------------------------ 1. the secret
log "Secreto $APP_SECRET_NAME: se crean solo las llaves que falten"

# An empty secret (just created by CloudFormation) has no version at all.
# Anything else must be readable, or we stop: guessing "empty" here would
# generate new keys on top of real ones and lock every member out.
stages="$(aws secretsmanager describe-secret --secret-id "$APP_SECRET_NAME" \
  --query 'VersionIdsToStages' --output json)" \
  || die "no se pudo consultar el secreto $APP_SECRET_NAME"
case "$stages" in
  *AWSCURRENT*)
    current="$(aws secretsmanager get-secret-value --secret-id "$APP_SECRET_NAME" \
      --query SecretString --output text)" \
      || die "el secreto existe pero no se pudo leer; no se toca nada"
    [ -n "$current" ] && [ "$current" != "None" ] || die "el secreto no tiene texto (¿es binario?); no se toca nada"
    ;;
  *)
    info "el secreto está vacío (primera vez)"
    current='{}'
    ;;
esac

result="$(printf '%s' "$current" | DB_HOST="$DB_HOST" DB_PORT="$DB_PORT" DB_NAME="$DB_NAME" DB_ROLE="$DB_ROLE" DB_API_ROLE="$DB_API_ROLE" \
  RDS_CA_PATH="$RDS_CA_PATH" REWRITE_DATABASE_URL="${REWRITE_DATABASE_URL:-0}" \
  node "$INFRA_DIR/tools/merge-secret.mjs" "$WORK/secret.json")" \
  || die "no se pudo preparar el secreto; no se cambió nada"
unset current

if [ "$result" = "changed" ]; then
  aws secretsmanager put-secret-value --secret-id "$APP_SECRET_NAME" \
    --secret-string "file://$WORK/secret.json" --query VersionId --output text >/dev/null
  rm -f "$WORK/secret.json"
  info "secreto actualizado. La versión anterior queda como AWSPREVIOUS."
else
  info "el secreto ya estaba completo; no se escribió nada"
fi

# -------------------------------------------------------- 2. the database role
if [ "${SKIP_SQL:-0}" = "1" ]; then
  log "SKIP_SQL=1: no se lanza la tarea de base de datos"
else
  log "Creando el rol $DB_ROLE en la base (tarea de un solo uso, 1 a 3 minutos)"
  if ! run_task_to_completion "$BOOTSTRAP_TASKDEF" bootstrap bootstrap "bootstrap-db" "${BOOTSTRAP_TIMEOUT:-600}"; then
    die "la tarea de bootstrap falló. Lee el motivo arriba y repite: este script se puede correr de nuevo sin riesgo.
       Causas típicas: sin IP pública o sin ruta a internet (CannotPullContainerError), grupo de seguridad de la base
       (timeout en 5432), o el rol de ejecución sin permiso sobre un secreto (ResourceInitializationError)."
  fi
fi

log "Listo"
info "Siguiente paso obligatorio: copia las llaves a tu gestor de contraseñas (README, «Copia de llaves»)."
info "Si las tareas ya estaban corriendo y cambiaste el secreto, vuelve a correr infra/deploy.sh para que lo lean."
