#!/usr/bin/env bash
# Puts the service back on an image that is already in ECR.
#
#   infra/rollback.sh <git sha>
#
# Only the image changes: the template and every other parameter stay exactly
# as they are in the stack. The database is NOT rolled back; migrations only
# move forward, so the older image must tolerate the current schema. If the
# data itself is wrong, that is a point-in-time restore (see README).
set -euo pipefail

# shellcheck source=lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

[ $# -eq 1 ] || die "uso: infra/rollback.sh <sha del commit>"
need_cmd aws git curl

# Accept a short SHA when this checkout knows the commit.
TARGET="$(git -C "$INFRA_DIR" rev-parse --verify --quiet "$1^{commit}" 2>/dev/null)" || TARGET="$1"

log "Identidad y stacks"
require_identity
load_foundation
refuse_broken_stack "$SERVICE_STACK"
# An assignment, not a test: a failed lookup must stop the script here.
service_status="$(stack_status "$SERVICE_STACK")"
[ "$service_status" != "NONE" ] || die "el stack $SERVICE_STACK no existe: no hay nada que revertir"

aws ecr describe-images --repository-name "$REPO_NAME" --image-ids "imageTag=$TARGET" \
  --query 'imageDetails[0].imagePushedAt' --output text >/dev/null 2>&1 \
  || die "la imagen $TARGET no está en ECR (pudo expirar: el repositorio guarda las más recientes).
       Lista: aws ecr describe-images --repository-name $REPO_NAME --query 'sort_by(imageDetails,&imagePushedAt)[].[imagePushedAt,imageTags[0]]' --output text"

CURRENT="$(stack_param "$SERVICE_STACK" ImageTag)"
info "imagen actual:   $CURRENT"
info "imagen destino:  $TARGET"
[ "$CURRENT" != "$TARGET" ] || die "el servicio ya está en $TARGET"

# Same template, same parameters, except the image tag and a fresh release id.
params=()
for key in $(aws cloudformation describe-stacks --stack-name "$SERVICE_STACK" \
  --query 'Stacks[0].Parameters[].ParameterKey' --output text); do
  case "$key" in
    ImageTag)  params+=("ParameterKey=ImageTag,ParameterValue=$TARGET") ;;
    ReleaseId) params+=("ParameterKey=ReleaseId,ParameterValue=rollback-$(date -u +%Y%m%dT%H%M%SZ)") ;;
    *)         params+=("ParameterKey=$key,UsePreviousValue=true") ;;
  esac
done

log "Volviendo el servicio a $TARGET (3 a 6 minutos)"
aws cloudformation update-stack --stack-name "$SERVICE_STACK" --use-previous-template \
  --capabilities CAPABILITY_NAMED_IAM --parameters "${params[@]}" --query StackId --output text >/dev/null
if ! aws cloudformation wait stack-update-complete --stack-name "$SERVICE_STACK"; then
  print_stack_failures "$SERVICE_STACK"
  die "la reversión no terminó bien. El stack quedó en $(stack_status "$SERVICE_STACK"); el servicio sigue en $(stack_param "$SERVICE_STACK" ImageTag)."
fi
aws ecs wait services-stable --cluster "$CLUSTER" --services "$PROJECT-api"

log "Prueba de humo"
ALB_DNS="$(stack_output "$SERVICE_STACK" LoadBalancerDnsName)"
if [ -n "$(stack_param "$SERVICE_STACK" CertificateArn)" ]; then
  wait_for_200 "balanceador, https://$APP_HOST$READY_PATH" 20 \
    --connect-to "$APP_HOST:443:$ALB_DNS:443" "https://$APP_HOST$READY_PATH" \
    || die "la imagen $TARGET está en servicio pero no responde 200 en $READY_PATH. Logs: aws logs tail $LOG_GROUP --since 15m"
else
  wait_for_200 "balanceador, http://$ALB_DNS$READY_PATH" 20 "http://$ALB_DNS$READY_PATH" \
    || die "la imagen $TARGET está en servicio pero no responde 200 en $READY_PATH. Logs: aws logs tail $LOG_GROUP --since 15m"
fi

log "Servicio en $TARGET"
info "Para deshacer esta reversión:  infra/rollback.sh $CURRENT"
