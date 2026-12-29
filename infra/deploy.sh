#!/usr/bin/env bash
# Releases the current commit: build on this Mac, push to ECR, migrate the
# database, move the service, smoke-test. Run by the owner, never by an agent.
#
#   infra/deploy.sh
#
# Order, and why:
#   1. Refuse a dirty tree: the image tag is the commit SHA, so the image must
#      be exactly that commit.
#   2. Build web (VITE_APP_MODE=full) and api on the host, then an arm64 image
#      that only copies the results (api/Dockerfile, context: the repository
#      root, filtered by /.dockerignore). The RDS certificate bundle is added
#      as one more layer. Tags are immutable: a SHA already in ECR is reused,
#      not rebuilt.
#   3. First release only: create the service stack with zero tasks, so the
#      balancer and the task definition exist and nothing can hang.
#   4. Point the migration task definition (stack loyalty-migrate, the same
#      template in Mode=migrate) at the NEW image, run it once with a command
#      override and require container exit code 0.
#   5. Update the service stack to the new image. CloudFormation waits for the
#      new task to be healthy; the ECS circuit breaker turns a release that
#      cannot start into a failed update and an automatic return to the
#      previous image, not into a stack that hangs.
#   6. Smoke-test /api/health/ready and print the rollback command.
#
# Options (environment), all optional:
#   CERTIFICATE_ARN   ACM certificate for APP_HOST. Found automatically once it
#                     is ISSUED. Until then the stack serves HTTP only.
#   BUDGET_EMAIL      address for the budget alert (default: the alarm address)
#   BUDGET_AMOUNT_USD monthly budget, whole account
#   SKIP_BUDGET=1     create no budget (when the deploy user may not use the
#                     Budgets API, which would roll the whole stack back)
#   MIN_CLIENT_VERSION app builds below this number are told to reload (426)
#   AI_MONTHLY_BUDGET_USD schema 6: estimated Claude spend a month before the API
#                     falls back to the rules (default: the stack's, 50; 0 = AI off)
#   ALLOW_HOST_CHANGE=1 accept an APP_HOST different from the one in service
#   DESIRED_COUNT     tasks to run and the floor of the auto scaling (default 2)
#   ENABLE_EXEC       true/false, ECS Exec on the service
#   SKIP_NPM_CI=1     reuse the installed node_modules (faster, less exact)
#   MIGRATE_COMMAND   command of the migration task (default: node --enable-source-maps
#                     dist/migrate.cjs, or dist/migrate.js if the API build made that)
#   DIRTY_IGNORE      untracked paths that never belong to a release
#
# Exit codes:
#   0  released and answering on the public host
#   3  released, but HTTP only or DNS not pointing here yet
#   4  the NEW IMAGE IS LIVE but a check after the rollout failed: decide now
#      between fixing forward and infra/rollback.sh
#   1  not released; the previous image, if any, still serves
set -euo pipefail

# shellcheck source=lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

DOCKERFILE="${DOCKERFILE:-api/Dockerfile}"
DOCKER_CONTEXT="${DOCKER_CONTEXT:-.}"
# Empty means: use whichever of dist/migrate.cjs or dist/migrate.js the API build produced.
MIGRATE_COMMAND="${MIGRATE_COMMAND:-}"
MIGRATE_TIMEOUT="${MIGRATE_TIMEOUT:-900}"
DESIRED_COUNT="${DESIRED_COUNT:-2}"
DIRTY_IGNORE="${DIRTY_IGNORE:-analisis web/print}"
RDS_CA_URL="${RDS_CA_URL:-https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem}"
REQUIRED_SECRET_KEYS="DATABASE_URL,API_DATABASE_URL,SESSION_SECRET,CEDULA_HMAC_KEY,PASSWORD_PEPPER,COUNTER_TOKEN_KEY,WALLET_CARD_CODE_SECRET,BOOTSTRAP_ADMIN_USERNAME,BOOTSTRAP_ADMIN_PASSWORD"
# Schema 6: present in the secret, value may be empty (empty = the API runs without the AI layer).
OPTIONAL_SECRET_KEYS="ANTHROPIC_API_KEY"

need_cmd aws docker git node npm curl
ROOT="$(git -C "$INFRA_DIR" rev-parse --show-toplevel)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# ------------------------------------------------------------ 1. clean tree
log "1/6 Árbol de git"
pathspec=(.)
for p in $DIRTY_IGNORE; do
  pathspec+=(":(exclude)$p")
done
dirty="$(git -C "$ROOT" status --porcelain --untracked-files=all -- "${pathspec[@]}")"
if [ -n "$dirty" ]; then
  printf '%s\n' "$dirty" | head -n 20 >&2
  die "hay cambios sin commit. La imagen se etiqueta con el SHA del commit, así que primero haz commit.
       (Se ignoran solo estas rutas sin seguimiento: $DIRTY_IGNORE)"
fi
SHA="$(git -C "$ROOT" rev-parse HEAD)"
info "commit: $SHA"

log "Identidad y stacks"
require_identity
load_foundation
APP_SECRET_ARN="$(stack_output "$DATA_STACK" AppSecretArn)"
IMAGE="$REPO_URI:$SHA"
REGISTRY="${REPO_URI%%/*}"
info "imagen: $IMAGE"
refuse_broken_stack "$SERVICE_STACK"
refuse_broken_stack "$MIGRATE_STACK"

# Fail now, with a clear message, rather than when the task cannot start.
secret_problems="$(aws secretsmanager get-secret-value --secret-id "$APP_SECRET_ARN" \
  --query SecretString --output text 2>/dev/null \
  | REQUIRED_KEYS="$REQUIRED_SECRET_KEYS" OPTIONAL_KEYS="$OPTIONAL_SECRET_KEYS" RDS_CA_PATH="$RDS_CA_PATH" node "$INFRA_DIR/tools/check-secret.mjs")" \
  || die "el secreto $APP_SECRET_NAME no está listo: ${secret_problems:-no se pudo leer}
       Corre primero infra/bootstrap-db.sh."
info "el secreto tiene todas las llaves que la tarea necesita"

# ------------------------------------------------------- 2. build and push
log "2/6 Imagen"
if aws ecr describe-images --repository-name "$REPO_NAME" --image-ids "imageTag=$SHA" \
  --query 'imageDetails[0].imageTags[0]' --output text >/dev/null 2>&1; then
  info "ese commit ya está en ECR; no se reconstruye (las etiquetas son inmutables)"
else
  docker info >/dev/null 2>&1 || die "Docker no responde. Arranca colima: colima start"
  [ -f "$ROOT/$DOCKERFILE" ] || die "no existe $DOCKERFILE (la imagen la define la API)"

  # web/ and api/ both compile shared files under src/, which sit below the
  # root tsconfig.json, and that one extends expo/tsconfig.base. The API build
  # no longer needs it (api/build.mjs names its own tsconfig); the web build
  # still does until web/vite.config.ts sets esbuild.tsconfigRaw.
  [ -f "$ROOT/node_modules/expo/tsconfig.base.json" ] \
    || die "faltan las dependencias de la raíz del repo (el build de web las necesita): corre 'npm ci' en $ROOT y repite"

  info "web: npm ci + build con VITE_APP_MODE=full"
  (
    cd "$ROOT/web"
    [ "${SKIP_NPM_CI:-0}" = "1" ] || npm ci --no-audit --no-fund
    # Vite bakes EXPO_PUBLIC_ODOO_URL into the bundle with "define": a value
    # left in this terminal must never reach a release.
    env -u EXPO_PUBLIC_ODOO_URL VITE_APP_MODE=full npm run build
  )
  info "api: npm ci + build"
  (
    cd "$ROOT/api"
    [ "${SKIP_NPM_CI:-0}" = "1" ] || npm ci --no-audit --no-fund
    npm run build
  )
  [ -f "$ROOT/web/dist/index.html" ] || die "el build de web no dejó web/dist/index.html"
  [ -f "$ROOT/api/dist/migrate.cjs" ] || [ -f "$ROOT/api/dist/migrate.js" ] \
    || die "el build de api no dejó api/dist/migrate.cjs ni api/dist/migrate.js (el programa de migraciones)"

  info "docker build para linux/arm64"
  build=(docker build)
  if docker buildx version >/dev/null 2>&1; then
    # Without --provenance=false buildx pushes an image index with an extra
    # attestation manifest; a plain single-arch image is simpler to reason about.
    build=(docker buildx build --load --provenance=false)
  fi
  "${build[@]}" --platform linux/arm64 -f "$ROOT/$DOCKERFILE" -t "$IMAGE" "$ROOT/$DOCKER_CONTEXT"

  # The RDS certificate bundle must be inside the image at RDS_CA_PATH, or the
  # API refuses to start. api/Dockerfile leaves this step to us on purpose (it
  # downloads nothing); the layer is built from its own tiny context.
  if docker run --rm --platform linux/arm64 --entrypoint /bin/sh "$IMAGE" -c "test -s '$RDS_CA_PATH'" >/dev/null 2>&1; then
    info "la imagen ya trae el certificado de RDS en $RDS_CA_PATH"
  else
    info "la imagen no trae el certificado de RDS en $RDS_CA_PATH; se descarga de AWS y se agrega"
    mkdir -p "$WORK/ca"
    curl -fsS --max-time 30 "$RDS_CA_URL" -o "$WORK/ca/rds-ca.pem" || die "no se pudo descargar $RDS_CA_URL"
    grep -q 'BEGIN CERTIFICATE' "$WORK/ca/rds-ca.pem" || die "lo descargado de $RDS_CA_URL no es un certificado"
    chmod 644 "$WORK/ca/rds-ca.pem"
    docker tag "$IMAGE" "$PROJECT-api-base:$SHA"
    printf 'FROM %s\nCOPY rds-ca.pem %s\n' "$PROJECT-api-base:$SHA" "$RDS_CA_PATH" > "$WORK/ca/Dockerfile"
    "${build[@]}" --platform linux/arm64 -f "$WORK/ca/Dockerfile" -t "$IMAGE" "$WORK/ca"
    docker run --rm --platform linux/arm64 --entrypoint /bin/sh "$IMAGE" -c "test -r '$RDS_CA_PATH'" \
      || die "no se pudo agregar el certificado de RDS a la imagen"
  fi

  arch="$(docker image inspect "$IMAGE" --format '{{.Os}}/{{.Architecture}}')"
  [ "$arch" = "linux/arm64" ] || die "la imagen quedó como $arch y Fargate espera linux/arm64 (daría 'exec format error')"

  info "docker push a ECR"
  aws ecr get-login-password | docker login --username AWS --password-stdin "$REGISTRY" >/dev/null
  docker push "$IMAGE"
fi

# ----------------------------------------------- certificate (HTTPS or not)
cert_arn="${CERTIFICATE_ARN:-}"
if [ -z "$cert_arn" ]; then
  cert_arn="$(aws acm list-certificates --certificate-statuses ISSUED \
    --query "CertificateSummaryList[?DomainName=='$APP_HOST'].CertificateArn | [0]" --output text 2>/dev/null)" || cert_arn=""
  [ "$cert_arn" = "None" ] && cert_arn=""
fi
if [ -n "$cert_arn" ]; then
  cert_status="$(aws acm describe-certificate --certificate-arn "$cert_arn" --query 'Certificate.Status' --output text)"
  [ "$cert_status" = "ISSUED" ] || die "el certificado $cert_arn está en $cert_status, no en ISSUED. Falta el registro DNS de validación (infra/dns-records.sh)."
  info "certificado emitido para $APP_HOST: HTTPS activo"
else
  warn "no hay certificado emitido para $APP_HOST: este despliegue queda en HTTP solo (paso temporal). Ver infra/dns-records.sh."
fi

# Parameters this script always sets. Anything not listed keeps the value the
# stack already has (or the template default on creation).
common_params=("ProjectName=$PROJECT" "HostName=$APP_HOST" "RdsCaPath=$RDS_CA_PATH")
[ -n "$cert_arn" ] && common_params+=("CertificateArn=$cert_arn")
[ -n "${BUDGET_AMOUNT_USD:-}" ] && common_params+=("BudgetAmountUsd=$BUDGET_AMOUNT_USD")
if [ "${SKIP_BUDGET:-0}" = "1" ]; then
  # An empty address is the template's switch for "no budget".
  BUDGET_EMAIL=""
  common_params+=("BudgetEmail=")
elif [ -n "${BUDGET_EMAIL:-}" ]; then
  common_params+=("BudgetEmail=$BUDGET_EMAIL")
fi
[ -n "${ENABLE_EXEC:-}" ] && common_params+=("EnableExec=$ENABLE_EXEC")
if [ -n "${MIN_CLIENT_VERSION:-}" ]; then
  case "$MIN_CLIENT_VERSION" in
    *[!0-9]*) die "MIN_CLIENT_VERSION debe ser un número entero (el número de build de la app)" ;;
  esac
  common_params+=("MinClientVersion=$MIN_CLIENT_VERSION")
fi
if [ -n "${AI_MONTHLY_BUDGET_USD:-}" ]; then
  case "$AI_MONTHLY_BUDGET_USD" in
    *[!0-9]*) die "AI_MONTHLY_BUDGET_USD debe ser un número entero de dólares" ;;
  esac
  common_params+=("AiMonthlyBudgetUsd=$AI_MONTHLY_BUDGET_USD")
fi

# apply_stack <stack name> <Key=Value>...: the service template, with the common parameters.
apply_stack() {
  local name="$1"
  shift
  aws cloudformation deploy \
    --stack-name "$name" \
    --template-file "$INFRA_DIR/cfn/20-service.yaml" \
    --capabilities CAPABILITY_NAMED_IAM \
    --no-fail-on-empty-changeset \
    --tags "project=$PROJECT" \
    --parameter-overrides "${common_params[@]}" "$@"
}
apply_service_stack() { apply_stack "$SERVICE_STACK" "Mode=service" "$@"; }

# Says why a release did not become healthy.
diagnose_service() {
  local task
  print_stack_failures "$SERVICE_STACK"
  task="$(aws ecs list-tasks --cluster "$CLUSTER" --family "$PROJECT-api" --desired-status STOPPED \
    --query 'taskArns[0]' --output text 2>/dev/null)" || task="None"
  if [ -n "$task" ] && [ "$task" != "None" ]; then
    warn "última tarea detenida:"
    aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$task" \
      --query "tasks[0].[stoppedReason, containers[0].reason, containers[0].exitCode]" --output text >&2 || true
    print_task_logs api "$CONTAINER_NAME" "$task"
  fi
  info "logs en vivo: aws logs tail $LOG_GROUP --since 15m --follow"
  info "salud del destino: aws elbv2 describe-target-health --target-group-arn <TargetGroupArn del stack>"
}

# ------------------------------------------------ 3. first release: the stack
previous_tag=""
status="$(stack_status "$SERVICE_STACK")"
if [ "$status" = "NONE" ]; then
  log "3/6 Primer despliegue: se crea el stack $SERVICE_STACK con cero tareas (4 a 7 minutos, sobre todo el balanceador)"
  if [ "${SKIP_BUDGET:-0}" = "1" ]; then
    info "SKIP_BUDGET=1: no se crea la alerta de presupuesto"
  elif [ -z "${BUDGET_EMAIL:-}" ]; then
    BUDGET_EMAIL="$(stack_param "$FOUNDATION_STACK" AlarmEmail)"
    [ -n "$BUDGET_EMAIL" ] && common_params+=("BudgetEmail=$BUDGET_EMAIL")
  fi
  if ! apply_service_stack "ImageTag=$SHA" "DesiredCount=0" "ReleaseId=initial"; then
    print_stack_failures "$SERVICE_STACK"
    die "no se pudo crear el stack $SERVICE_STACK. Como falló al crearse, hay que borrarlo antes de repetir:
       aws cloudformation delete-stack --stack-name $SERVICE_STACK && aws cloudformation wait stack-delete-complete --stack-name $SERVICE_STACK
       Si el recurso que falló es MonthlyBudget (permiso de Budgets), repite con SKIP_BUDGET=1.
       Si es un AccessDenied de otro recurso, repite este paso con tu perfil de administrador (no root)."
  fi
else
  log "3/6 El stack $SERVICE_STACK ya existe ($status)"
  # PUBLIC_ORIGIN comes from HostName. A deploy from a terminal where APP_HOST
  # was not exported would quietly move it back to the default host, and every
  # state-changing request would then fail the CSRF origin check.
  live_host="$(stack_param "$SERVICE_STACK" HostName)"
  if [ -n "$live_host" ] && [ "$live_host" != "$APP_HOST" ] && [ "${ALLOW_HOST_CHANGE:-0}" != "1" ]; then
    die "el servicio está publicado como '$live_host' y este despliegue usaría '$APP_HOST'.
       Si usas el dominio del plan B:    APP_HOST=$live_host infra/deploy.sh
       Si de verdad cambias de dominio:  ALLOW_HOST_CHANGE=1 APP_HOST=$APP_HOST infra/deploy.sh"
  fi
  if [ "$(stack_param "$SERVICE_STACK" DesiredCount)" != "0" ]; then
    previous_tag="$(stack_param "$SERVICE_STACK" ImageTag)"
    info "imagen en servicio antes de este despliegue: ${previous_tag:-desconocida}"
  fi
fi

# ----------------------------------------------------------- 4. migrations
if [ -z "$MIGRATE_COMMAND" ]; then
  # The path is relative to the image's working directory, where the
  # Dockerfile copies api/dist.
  if [ -f "$ROOT/api/dist/migrate.js" ] && [ ! -f "$ROOT/api/dist/migrate.cjs" ]; then
    MIGRATE_COMMAND="node --enable-source-maps dist/migrate.js"
  else
    MIGRATE_COMMAND="node --enable-source-maps dist/migrate.cjs"
  fi
fi
log "4/6 Migraciones con la imagen nueva (${MIGRATE_COMMAND})"
# ecs:RunTask cannot override the image, so the migration has its own task
# definition: this template again, in Mode=migrate, which CloudFormation
# renders with the new image and the new variable list. The running service
# is not involved. Under a minute.
if ! apply_stack "$MIGRATE_STACK" "Mode=migrate" "ImageTag=$SHA" >&2; then
  print_stack_failures "$MIGRATE_STACK"
  die "no se pudo preparar la definición de la tarea de migración (stack $MIGRATE_STACK). El servicio NO se tocó."
fi
migrate_taskdef="$(stack_output "$MIGRATE_STACK" TaskDefinitionArn)"
info "definición de la tarea de migración: ${migrate_taskdef##*/}"

# "node dist/migrate.cjs" -> ["node","dist/migrate.cjs"]
overrides="$(CONTAINER_NAME="$CONTAINER_NAME" MIGRATE_COMMAND="$MIGRATE_COMMAND" node -e '
  const command = process.env.MIGRATE_COMMAND.trim().split(/\s+/);
  process.stdout.write(JSON.stringify({ containerOverrides: [{ name: process.env.CONTAINER_NAME, command }] }));
')"

run_task_to_completion "$migrate_taskdef" "$CONTAINER_NAME" migrate "migrate-${SHA:0:12}" "$MIGRATE_TIMEOUT" "$overrides" \
  || die "las migraciones fallaron: el servicio NO se tocó y sigue en la imagen anterior."

# -------------------------------------------------------------- 5. service
log "5/6 Servicio: imagen $SHA con $DESIRED_COUNT tarea(s) (3 a 6 minutos; hasta 15 si la tarea no arranca y ECS revierte)"
release_id="$(date -u +%Y%m%dT%H%M%SZ)"
if ! apply_service_stack "ImageTag=$SHA" "DesiredCount=$DESIRED_COUNT" "ReleaseId=$release_id"; then
  diagnose_service
  die "el servicio no quedó sano con la imagen nueva. CloudFormation dejó el stack como estaba antes
       (la imagen anterior sigue en servicio; en el primer despliegue, cero tareas).
       Las migraciones SÍ se aplicaron: solo avanzan, y la imagen anterior debe tolerarlas."
fi

# From here on the new image is live. A failure is not "nothing happened":
# it exits 4 and says how to go back.
die_live() {
  printf '\nERROR: %s\n' "$*" >&2
  warn "LA IMAGEN NUEVA ($SHA) ESTÁ EN SERVICIO. El despliegue no se deshizo solo."
  if [ -n "$previous_tag" ] && [ "$previous_tag" != "$SHA" ]; then
    info "Para volver a la anterior:  infra/rollback.sh $previous_tag"
  else
    info "No hay imagen anterior registrada. Parada de emergencia:"
    info "  aws ecs update-service --cluster $CLUSTER --service $PROJECT-api --desired-count 0"
  fi
  exit 4
}

aws ecs wait services-stable --cluster "$CLUSTER" --services "$PROJECT-api" \
  || die_live "el servicio no llegó a estable después de actualizar el stack"
live_taskdef="$(aws ecs describe-services --cluster "$CLUSTER" --services "$PROJECT-api" \
  --query "services[0].deployments[?status=='PRIMARY'] | [0].taskDefinition" --output text)"
live_image="$(aws ecs describe-task-definition --task-definition "$live_taskdef" \
  --query "taskDefinition.containerDefinitions[?name=='$CONTAINER_NAME'] | [0].image" --output text)"
running="$(aws ecs describe-services --cluster "$CLUSTER" --services "$PROJECT-api" \
  --query 'services[0].runningCount' --output text)"
[ "$live_image" = "$IMAGE" ] || die_live "el servicio quedó en $live_image y no en $IMAGE"
[ "$running" -ge "$DESIRED_COUNT" ] || die_live "hay $running tarea(s) corriendo y se esperaban $DESIRED_COUNT.
       Si antes hiciste una parada de emergencia:  aws ecs update-service --cluster $CLUSTER --service $PROJECT-api --desired-count $DESIRED_COUNT"
info "servicio estable: $running tarea(s) con la imagen nueva"

# ----------------------------------------------------------- 6. smoke test
log "6/6 Prueba de humo"
ALB_DNS="$(stack_output "$SERVICE_STACK" LoadBalancerDnsName)"
smoke_failed=0
if [ "$DESIRED_COUNT" = "0" ]; then
  warn "DESIRED_COUNT=0: no hay tareas, no se prueba nada"
elif [ -n "$(stack_param "$SERVICE_STACK" CertificateArn)" ]; then
  # First through the balancer with the real host name (checks the task and
  # the certificate without depending on DNS), then through public DNS.
  wait_for_200 "balanceador, https://$APP_HOST$READY_PATH" 20 \
    --connect-to "$APP_HOST:443:$ALB_DNS:443" "https://$APP_HOST$READY_PATH" \
    || die_live "la aplicación no responde 200 en $READY_PATH detrás del balanceador. Revisa los logs: aws logs tail $LOG_GROUP --since 15m"
  if ! wait_for_200 "público, https://$APP_HOST$READY_PATH" 5 "https://$APP_HOST$READY_PATH"; then
    smoke_failed=1
    warn "el servicio está sano detrás del balanceador, pero https://$APP_HOST no llega a él.
    Falta (o no ha propagado) el registro DNS:  $APP_HOST  CNAME  $ALB_DNS"
  fi
else
  wait_for_200 "balanceador, http://$ALB_DNS$READY_PATH" 20 "http://$ALB_DNS$READY_PATH" \
    || die_live "la aplicación no responde 200 en $READY_PATH. Revisa los logs: aws logs tail $LOG_GROUP --since 15m"
  smoke_failed=1
  warn "desplegado SOLO en HTTP: sirve para comprobar que todo arranca, no para usuarios (las cookies de sesión exigen HTTPS).
    Pide los registros DNS con infra/dns-records.sh y, cuando el certificado esté emitido, corre de nuevo infra/deploy.sh."
fi

log "Desplegado: $SHA"
if [ -n "$previous_tag" ] && [ "$previous_tag" != "$SHA" ]; then
  info "Para volver a la imagen anterior:  infra/rollback.sh $previous_tag"
else
  info "Para volver a una imagen anterior:  infra/rollback.sh <sha>   (lista: aws ecr describe-images --repository-name $REPO_NAME --query 'imageDetails[].imageTags[0]')"
fi
info "La base de datos no retrocede con un rollback: las migraciones solo avanzan."
[ "$smoke_failed" = "0" ] || exit 3
