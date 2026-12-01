#!/usr/bin/env bash
# Read-only checks to run before the first deployment. It creates nothing.
# Each line is OK, AVISO (worth a look) or FALLA (fix before continuing).
# Every check is guarded, so one failing command never stops the others.
#
#   infra/preflight.sh
set -euo pipefail

# shellcheck source=lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

fails=0
ok()   { printf 'OK     %s\n' "$*"; }
avis() { printf 'AVISO  %s\n' "$*"; }
bad()  { printf 'FALLA  %s\n' "$*"; fails=$((fails + 1)); }

# ------------------------------------------------------------ local tools
for c in aws docker git node npm curl; do
  if command -v "$c" >/dev/null 2>&1; then ok "comando $c"; else bad "falta el comando $c"; fi
done
command -v aws >/dev/null 2>&1 || { echo; echo "Instala la CLI de AWS v2 y repite."; exit 1; }

case "$(aws --version 2>&1)" in
  aws-cli/2.*) ok "AWS CLI v2" ;;
  *) bad "se necesita AWS CLI v2 (hay: $(aws --version 2>&1 | cut -d' ' -f1))" ;;
esac
if command -v session-manager-plugin >/dev/null 2>&1; then
  ok "session-manager-plugin"
else
  avis "falta session-manager-plugin (solo hace falta para entrar a un contenedor con ECS Exec)"
fi
if docker info >/dev/null 2>&1; then
  arch="$(docker info --format '{{.Architecture}}' 2>/dev/null)" || arch="desconocida"
  case "$arch" in
    aarch64|arm64) ok "Docker responde y construye arm64 de forma nativa" ;;
    *) avis "Docker responde pero es $arch: la imagen arm64 se construirá emulada (lenta)" ;;
  esac
else
  bad "Docker no responde (colima start)"
fi
node_major="$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
if [ "$node_major" -ge 26 ]; then ok "Node $node_major"; else avis "Node $node_major; la API pide Node 26"; fi

# ---------------------------------------------------------------- account
if ! who="$(aws sts get-caller-identity --query '[Account, Arn]' --output text 2>&1)"; then
  bad "las credenciales no funcionan: $who"
  echo; echo "Configura el perfil (aws configure --profile loyalty; export AWS_PROFILE=loyalty) y repite."
  exit 1
fi
ok "identidad: $who"
case "$who" in *:root) bad "estás usando el usuario root; crea el usuario de despliegue" ;; esac
ok "región: $AWS_REGION"

plan="$(aws freetier get-account-plan-state --region us-east-1 --query accountPlanType --output text 2>/dev/null)" || plan=""
case "$plan" in
  PAID) ok "plan de la cuenta: pago" ;;
  FREE) bad "la cuenta está en el plan gratuito: pásala a plan pago antes de crear nada (Billing > Account plan)" ;;
  *) avis "no se pudo consultar el plan de la cuenta; confírmalo en la consola: Billing and Cost Management > Account plan" ;;
esac

# -------------------------------------------------------------- templates
for t in 00-foundation 10-data 20-service; do
  if out="$(aws cloudformation validate-template --template-body "file://$INFRA_DIR/cfn/$t.yaml" --query Description --output text 2>&1)"; then
    ok "CloudFormation acepta $t.yaml"
  else
    bad "CloudFormation rechaza $t.yaml: $out"
  fi
done
if aws cloudformation describe-type --type RESOURCE --type-name AWS::Budgets::Budget --query TypeName --output text >/dev/null 2>&1; then
  ok "el tipo AWS::Budgets::Budget existe en $AWS_REGION"
else
  avis "no se pudo confirmar AWS::Budgets::Budget en $AWS_REGION; si el stack de servicio lo rechaza ('Unrecognized resource types'), quita el bloque MonthlyBudget de cfn/20-service.yaml y crea el presupuesto en la consola"
fi

# --------------------------------------------------------------- database
version="$(aws rds describe-db-engine-versions --engine postgres --db-parameter-group-family postgres17 \
  --default-only --query 'DBEngineVersions[0].EngineVersion' --output text 2>/dev/null)" || version=""
if [ -n "$version" ] && [ "$version" != "None" ]; then
  ok "PostgreSQL 17 disponible; versión menor por defecto: $version"
  db_azs="$(aws rds describe-orderable-db-instance-options --engine postgres --engine-version "$version" \
    --db-instance-class db.t4g.micro --query 'OrderableDBInstanceOptions[0].AvailabilityZones[].Name' --output text 2>/dev/null)" || db_azs=""
  # The foundation stack takes the first two zones the account sees.
  stack_azs="$(aws ec2 describe-availability-zones --filters Name=state,Values=available \
    --query 'sort_by(AvailabilityZones,&ZoneName)[0:2].ZoneName' --output text 2>/dev/null)" || stack_azs=""
  if [ -z "$db_azs" ] || [ "$db_azs" = "None" ]; then
    bad "db.t4g.micro con PostgreSQL $version no aparece en $AWS_REGION"
  else
    ok "db.t4g.micro disponible en: $db_azs"
    for az in $stack_azs; do
      case " $(echo "$db_azs" | tr '\t' ' ') " in
        *" $az "*) ok "la zona $az (la usa la VPC) admite db.t4g.micro" ;;
        *) avis "la zona $az (la usa la VPC) no lista db.t4g.micro; RDS usará la otra zona del grupo de subredes" ;;
      esac
    done
  fi
  if aws rds describe-certificates --certificate-identifier rds-ca-rsa2048-g1 --query 'Certificates[0].CertificateIdentifier' --output text >/dev/null 2>&1; then
    ok "autoridad de certificados rds-ca-rsa2048-g1 disponible"
  else
    avis "no se pudo confirmar la autoridad rds-ca-rsa2048-g1"
  fi
else
  bad "no se encontró PostgreSQL 17 en RDS para $AWS_REGION"
fi

# ------------------------------------------------------------ certificate
cert="$(aws acm list-certificates --certificate-statuses PENDING_VALIDATION ISSUED \
  --query "CertificateSummaryList[?DomainName=='$APP_HOST'].Status | [0]" --output text 2>/dev/null)" || cert=""
case "$cert" in
  ISSUED) ok "certificado emitido para $APP_HOST" ;;
  PENDING_VALIDATION) avis "certificado solicitado para $APP_HOST, falta el registro DNS de validación (infra/dns-records.sh)" ;;
  *) avis "aún no hay certificado para $APP_HOST (infra/dns-records.sh lo solicita)" ;;
esac

# ----------------------------------------------------------------- stacks
for s in "$FOUNDATION_STACK" "$DATA_STACK" "$MIGRATE_STACK" "$SERVICE_STACK"; do
  printf 'INFO   stack %s: %s\n' "$s" "$(stack_status "$s")"
done

echo
if [ "$fails" -gt 0 ]; then
  echo "$fails cosa(s) por arreglar antes de seguir."
  exit 1
fi
echo "Todo lo que se puede revisar desde aquí está bien."
