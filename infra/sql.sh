#!/usr/bin/env bash
# Runs SQL against the production database, from this Mac, with no bastion and
# no open port: a one-off Fargate task built on the bootstrap task definition
# (psql, already inside the VPC, already allowed to read the master secret).
# Run by the owner, never by an agent.
#
#   infra/sql.sh "SELECT id, name, pilot, active FROM stores ORDER BY sort_order"
#   infra/sql.sh -f consulta.sql
#   WRITE=1 infra/sql.sh "UPDATE stores SET pilot = true WHERE id = 'calle-93'"
#
# It is the way out when an admin screen that would do the job is not built
# yet (mark the pilot store, publish the first policy, look at a count).
# Prefer the admin API whenever it can do the same thing: it writes the audit
# row, and this does not.
#
# What to know before typing:
#   * READ-ONLY unless WRITE=1. Without it the session runs with
#     default_transaction_read_only = on and PostgreSQL itself refuses a write.
#   * The statements run as the application role (SET ROLE), so the append-only
#     triggers of the ledger, the consents and the audit log still apply.
#   * THE SQL TEXT IS RECORDED in CloudTrail (it travels inside the RunTask
#     call) and THE RESULT IS WRITTEN to CloudWatch Logs (stream bootstrap/),
#     kept 30 days. Never put a cedula, a name, a phone or an email in the
#     statement, and never select them: work with ids and counts.
#     A number that looks like a cedula stops the script (ALLOW_NUMBERS=1 if
#     it really is an amount).
#   * One statement times out after 30 seconds. At most 80 lines of output are
#     shown here; the rest is in the log stream the script names.
set -euo pipefail

# shellcheck source=lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

usage() { die "uso: infra/sql.sh \"<SQL>\"   o   infra/sql.sh -f archivo.sql   (WRITE=1 para modificar datos)"; }

[ $# -ge 1 ] || usage
if [ "$1" = "-f" ]; then
  [ $# -eq 2 ] || usage
  [ -r "$2" ] || die "no se puede leer el archivo $2"
  SQL_TEXT="$(cat "$2")"
else
  [ $# -eq 1 ] || usage
  SQL_TEXT="$1"
fi
[ -n "$SQL_TEXT" ] || die "no hay SQL que correr"
# The whole override travels in one API call with a size limit.
[ "${#SQL_TEXT}" -le 4000 ] || die "el SQL tiene ${#SQL_TEXT} caracteres; el máximo aquí es 4000"

if [ "${ALLOW_NUMBERS:-0}" != "1" ] \
  && printf '%s' "$SQL_TEXT" | grep -Eq '(^|[^0-9a-fA-F-])[0-9]{6,10}([^0-9a-fA-F-]|$)'; then
  die "el SQL lleva un número de 6 a 10 dígitos que parece una cédula. El texto queda en CloudTrail:
       busca al miembro por su id (panel de administración) y usa el id.
       Si es un valor en pesos o un conteo, repite con ALLOW_NUMBERS=1."
fi

need_cmd aws node
log "Identidad"
require_identity
load_foundation
TASKDEF="$(stack_output "$DATA_STACK" BootstrapTaskDefinitionArn)"

if [ "${WRITE:-0}" = "1" ]; then
  READ_ONLY=off
  warn "WRITE=1: este SQL puede MODIFICAR la base de producción."
  info "No queda fila en audit_log. Anota qué corriste y por qué."
  if [ -t 0 ]; then
    printf '    Escribe el nombre del stack de datos (%s) para continuar: ' "$DATA_STACK" >&2
    read -r answer
    [ "$answer" = "$DATA_STACK" ] || die "cancelado: no se corrió nada"
  fi
else
  READ_ONLY=on
  info "solo lectura (WRITE=1 para modificar)"
fi

# The task's entry point is "sh -c". The SQL travels as an environment
# variable and reaches psql as one argument, so the shell never interprets it.
overrides="$(SQL_TEXT="$SQL_TEXT" READ_ONLY="$READ_ONLY" node -e '
  const command =
    "psql -X -v ON_ERROR_STOP=1 -P pager=off -d \"$APP_DB_NAME\"" +
    " -c \"SET ROLE \\\"$APP_DB_ROLE\\\"\"" +
    " -c \"SET statement_timeout = 30000\"" +
    " -c \"SET default_transaction_read_only = $SQL_READ_ONLY\"" +
    " -c \"$SQL_TEXT\"";
  process.stdout.write(JSON.stringify({
    containerOverrides: [{
      name: "bootstrap",
      command: [command],
      environment: [
        { name: "SQL_TEXT", value: process.env.SQL_TEXT },
        { name: "SQL_READ_ONLY", value: process.env.READ_ONLY },
      ],
    }],
  }));
')"

log "Corriendo el SQL en una tarea de un solo uso (1 a 2 minutos)"
if ! run_task_to_completion "$TASKDEF" bootstrap bootstrap "sql-$(date -u +%Y%m%dT%H%M%SZ)" "${SQL_TIMEOUT:-300}" "$overrides"; then
  die "el SQL no terminó bien (lee el mensaje de psql arriba). Nada quedó a medias: cada sentencia corre en su propia transacción."
fi
log "Listo"
info "Salida completa: aws logs tail $LOG_GROUP --since 10m --log-stream-name-prefix bootstrap/"
