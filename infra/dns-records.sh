#!/usr/bin/env bash
# Prints the two DNS records to request for the public host name, ready to
# forward to whoever controls the zone. Requests the ACM certificate the first
# time (asking for a certificate is free and changes nothing until DNS exists).
#
#   infra/dns-records.sh
set -euo pipefail

# shellcheck source=lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

need_cmd aws
require_identity

# Certificates of any status for this exact name; the newest request wins.
cert_arn="${CERTIFICATE_ARN:-}"
if [ -z "$cert_arn" ]; then
  cert_arn="$(aws acm list-certificates \
    --certificate-statuses PENDING_VALIDATION ISSUED \
    --query "CertificateSummaryList[?DomainName=='$APP_HOST'].CertificateArn | [0]" --output text)"
fi
if [ -z "$cert_arn" ] || [ "$cert_arn" = "None" ]; then
  log "No hay certificado para $APP_HOST: se solicita uno a ACM (validación por DNS)"
  cert_arn="$(aws acm request-certificate --domain-name "$APP_HOST" --validation-method DNS \
    --key-algorithm RSA_2048 --query CertificateArn --output text)"
fi

# ACM takes a few seconds to publish the validation record of a new request.
name="None"
for _ in 1 2 3 4 5 6 7 8 9 10; do
  name="$(aws acm describe-certificate --certificate-arn "$cert_arn" \
    --query 'Certificate.DomainValidationOptions[0].ResourceRecord.Name' --output text)"
  [ "$name" != "None" ] && break
  sleep 3
done
[ "$name" != "None" ] || die "ACM todavía no publica el registro de validación; repite en un minuto"
value="$(aws acm describe-certificate --certificate-arn "$cert_arn" \
  --query 'Certificate.DomainValidationOptions[0].ResourceRecord.Value' --output text)"
status="$(aws acm describe-certificate --certificate-arn "$cert_arn" --query 'Certificate.Status' --output text)"

if [ "$(stack_status "$SERVICE_STACK")" != "NONE" ]; then
  alb="$(stack_output "$SERVICE_STACK" LoadBalancerDnsName)."
else
  alb="(PENDIENTE: aparece después del primer infra/deploy.sh)"
fi

cat <<EOF

Certificado: $cert_arn
Estado:      $status   (ISSUED = listo; PENDING_VALIDATION = falta el registro 1)

------ Texto para quien administra el DNS de ${APP_HOST#*.} ------

Necesitamos dos registros CNAME para publicar https://$APP_HOST

Registro 1: valida el certificado de seguridad (no cambia nada visible)
  Tipo:   CNAME
  Nombre: $name
  Valor:  $value
  TTL:    300

Registro 2: apunta el subdominio al balanceador de AWS
  Tipo:   CNAME
  Nombre: $APP_HOST.
  Valor:  $alb
  TTL:    300

Notas:
  - Los dos son CNAME. No se toca ningún otro registro ni el dominio raíz.
  - Si el DNS está en Cloudflare: ambos en "DNS only" (nube gris), sin proxy.
  - Si el dominio tiene registros CAA, debe existir uno que permita "amazon.com";
    sin eso Amazon no puede emitir el certificado.
  - El registro 1 se deja para siempre: Amazon lo usa para renovar el certificado.
-----------------------------------------------------------------

Para comprobar:
  dig +short CNAME $name
  dig +short $APP_HOST
EOF
