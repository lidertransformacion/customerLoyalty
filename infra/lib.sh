#!/usr/bin/env bash
# Shared settings and helpers for the infra scripts. Sourced, never executed.
# Written for the bash 3.2 that ships with macOS: no associative arrays,
# no mapfile, no ${var,,}.
#
# No function here prints a secret value. Do not add "set -x" to any script
# that sources this file: it would echo secrets held in variables.

# ---------------------------------------------------------------- settings
# Every setting can be overridden from the environment, the region included:
# an AWS_REGION already exported in the terminal wins over the default below.
# require_identity prints the region in use; read that line.
# us-east-1 (N. Virginia): the closest full region to Bogotá by latency after
# the US east coast itself, and cheaper than São Paulo (28-Dec). Everything,
# including iam/deployer-policy.json, names this region: change both or none.
AWS_REGION="${AWS_REGION:-us-east-1}"
export AWS_REGION
export AWS_DEFAULT_REGION="$AWS_REGION"
# Without this the CLI opens "less" on long answers and the script hangs.
export AWS_PAGER=""

PROJECT="${PROJECT:-loyalty}"
FOUNDATION_STACK="${FOUNDATION_STACK:-$PROJECT-foundation}"
DATA_STACK="${DATA_STACK:-$PROJECT-data}"
SERVICE_STACK="${SERVICE_STACK:-$PROJECT-service}"
# Same template as the service stack, in Mode=migrate: one task definition.
MIGRATE_STACK="${MIGRATE_STACK:-$PROJECT-migrate}"
APP_HOST="${APP_HOST:-brujula.libertariocoffee.com}"
# Name of the container inside the task definition (20-service.yaml).
CONTAINER_NAME="${CONTAINER_NAME:-api}"
# Where the image keeps the RDS certificate bundle. The same path goes into
# DATABASE_URL (bootstrap-db.sh) and into the task definition (deploy.sh).
RDS_CA_PATH="${RDS_CA_PATH:-/app/certs/rds-global-bundle.pem}"
READY_PATH="${READY_PATH:-/api/health/ready}"
LIVE_PATH="${LIVE_PATH:-/api/health/live}"

INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ----------------------------------------------------------------- output
log()  { printf '\n==> %s\n' "$*" >&2; }
info() { printf '    %s\n' "$*" >&2; }
warn() { printf '\n!!  %s\n' "$*" >&2; }
die()  { printf '\nERROR: %s\n' "$*" >&2; exit 1; }

need_cmd() {
  local c
  for c in "$@"; do
    command -v "$c" >/dev/null 2>&1 || die "falta el comando '$c' en este Mac"
  done
}

# Confirms the credentials work and shows which account they belong to.
require_identity() {
  local who
  who="$(aws sts get-caller-identity --query '[Account, Arn]' --output text 2>&1)" \
    || die "las credenciales de AWS no funcionan (revisa AWS_PROFILE): $who"
  who="$(printf '%s' "$who" | tr '\t' ' ')"
  info "cuenta y usuario: $who"
  info "region: $AWS_REGION"
  case "$who" in
    *:root) die "no uses el usuario root de la cuenta para desplegar" ;;
  esac
}

# ---------------------------------------------------------- cloudformation
# Prints the stack status, or NONE when the stack does not exist.
#
# NONE means exactly "CloudFormation said this stack does not exist". Any other
# failure (expired credentials, a throttled call, no network) stops the script:
# deploy.sh treats NONE as "first release" and would then apply the template
# with zero tasks on top of a live service.
stack_status() {
  local out
  if out="$(aws cloudformation describe-stacks --stack-name "$1" \
    --query 'Stacks[0].StackStatus' --output text 2>&1)"; then
    printf '%s\n' "$out"
    return 0
  fi
  case "$out" in
    *"does not exist"*) echo NONE ;;
    *) die "no se pudo consultar el stack '$1' (no se asume que no existe): $out" ;;
  esac
}

# stack_output <stack> <key>: prints the value, dies when it is missing.
stack_output() {
  local value
  value="$(aws cloudformation describe-stacks --stack-name "$1" \
    --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue | [0]" --output text 2>/dev/null)" || value=""
  if [ -z "$value" ] || [ "$value" = "None" ]; then
    die "el stack '$1' no tiene la salida '$2' (¿ya se creó ese stack?)"
  fi
  printf '%s' "$value"
}

# stack_param <stack> <key>: prints the current parameter value, or nothing.
stack_param() {
  local value
  value="$(aws cloudformation describe-stacks --stack-name "$1" \
    --query "Stacks[0].Parameters[?ParameterKey=='$2'].ParameterValue | [0]" --output text 2>/dev/null)" || value=""
  [ "$value" = "None" ] && value=""
  printf '%s' "$value"
}

# Shows why the last operation on a stack failed.
print_stack_failures() {
  warn "eventos fallidos del stack $1 (los más recientes primero):"
  aws cloudformation describe-stack-events --stack-name "$1" --max-items 60 \
    --query "StackEvents[?contains(ResourceStatus, 'FAILED')].[LogicalResourceId, ResourceStatusReason]" \
    --output text 2>/dev/null | head -n 8 >&2 || true
}

# A stack that failed while being created must be deleted before a retry.
refuse_broken_stack() {
  local status
  status="$(stack_status "$1")"
  case "$status" in
    ROLLBACK_COMPLETE|ROLLBACK_FAILED|CREATE_FAILED)
      die "el stack '$1' quedó en $status tras un intento fallido de creación. Bórralo y repite:
       aws cloudformation delete-stack --stack-name $1 && aws cloudformation wait stack-delete-complete --stack-name $1
       (Si es el stack de datos y el borrado falla, la instancia tiene protección contra borrado: README, sección 2.)" ;;
    *_IN_PROGRESS)
      die "el stack '$1' está en $status: hay otra operación en curso. Espera a que termine." ;;
    UPDATE_ROLLBACK_FAILED)
      die "el stack '$1' está en UPDATE_ROLLBACK_FAILED. Revisa la consola de CloudFormation: 'Continue update rollback'." ;;
  esac
}

# ------------------------------------------------------------------- ecs
# Loads the names every one-off task needs from the foundation stack.
load_foundation() {
  CLUSTER="$(stack_output "$FOUNDATION_STACK" ClusterName)"
  SUBNET_A="$(stack_output "$FOUNDATION_STACK" PublicSubnetA)"
  SUBNET_B="$(stack_output "$FOUNDATION_STACK" PublicSubnetB)"
  TASK_SG="$(stack_output "$FOUNDATION_STACK" TaskSecurityGroupId)"
  LOG_GROUP="$(stack_output "$FOUNDATION_STACK" LogGroupName)"
  REPO_NAME="$(stack_output "$FOUNDATION_STACK" EcrRepositoryName)"
  REPO_URI="$(stack_output "$FOUNDATION_STACK" EcrRepositoryUri)"
  APP_SECRET_NAME="$(stack_output "$FOUNDATION_STACK" AppSecretName)"
}

# print_task_logs <stream-prefix> <container> <task-arn>
print_task_logs() {
  local task_id="${3##*/}"
  info "salida de la tarea (log $LOG_GROUP, flujo $1/$2/$task_id):"
  aws logs get-log-events --log-group-name "$LOG_GROUP" \
    --log-stream-name "$1/$2/$task_id" --limit 80 --no-start-from-head \
    --query 'events[].message' --output text 2>/dev/null | tr '\t' '\n' | sed 's/^/      | /' >&2 \
    || info "(todavía no hay líneas en el log)"
}

# run_task_to_completion <task-definition> <container> <stream-prefix> <label> <timeout-seconds> [overrides-json]
#
# Starts one Fargate task in the public subnets, waits until it stops and
# returns 0 only if the container itself exited with code 0. "The task
# stopped" is not success: a task also stops when the image cannot be pulled,
# a secret cannot be read, or the command fails.
run_task_to_completion() {
  local taskdef="$1" container="$2" prefix="$3" label="$4" timeout="$5" overrides="${6:-}"
  local out task_arn failure waited status exit_code stop_reason container_reason

  local args=(ecs run-task --cluster "$CLUSTER" --task-definition "$taskdef"
    --launch-type FARGATE --count 1 --started-by "$label"
    --network-configuration "awsvpcConfiguration={subnets=[$SUBNET_A,$SUBNET_B],securityGroups=[$TASK_SG],assignPublicIp=ENABLED}")
  if [ -n "$overrides" ]; then
    args+=(--overrides "$overrides")
  fi

  out="$(aws "${args[@]}" --query '[tasks[0].taskArn, failures[0].reason]' --output text)" \
    || { warn "no se pudo lanzar la tarea $taskdef"; return 1; }
  task_arn="$(printf '%s' "$out" | cut -f1)"
  failure="$(printf '%s' "$out" | cut -f2-)"
  if [ -z "$task_arn" ] || [ "$task_arn" = "None" ]; then
    warn "ECS no lanzó la tarea: $failure"
    return 1
  fi
  info "tarea lanzada: ${task_arn##*/}"

  waited=0
  while :; do
    status="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$task_arn" \
      --query 'tasks[0].lastStatus' --output text 2>/dev/null)" || status="UNKNOWN"
    [ "$status" = "STOPPED" ] && break
    if [ "$waited" -ge "$timeout" ]; then
      warn "la tarea no terminó en ${timeout}s; se detiene"
      aws ecs stop-task --cluster "$CLUSTER" --task "$task_arn" --reason "timeout from $label" >/dev/null 2>&1 || true
      print_task_logs "$prefix" "$container" "$task_arn"
      return 1
    fi
    sleep "${POLL_SECONDS:-6}"
    waited=$((waited + ${POLL_SECONDS:-6}))
    if [ $((waited % 30)) -eq 0 ]; then info "esperando… estado $status (${waited}s)"; fi
  done

  # The exit code of the container is the verdict. "None" means the container
  # never ran, and the reasons below say why.
  exit_code="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$task_arn" \
    --query "tasks[0].containers[?name=='$container'] | [0].exitCode" --output text)"
  stop_reason="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$task_arn" \
    --query 'tasks[0].stoppedReason' --output text)"
  container_reason="$(aws ecs describe-tasks --cluster "$CLUSTER" --tasks "$task_arn" \
    --query "tasks[0].containers[?name=='$container'] | [0].reason" --output text)"

  print_task_logs "$prefix" "$container" "$task_arn"

  if [ "$exit_code" = "0" ]; then
    info "la tarea terminó con código 0"
    return 0
  fi
  warn "la tarea falló. Código de salida del contenedor: $exit_code"
  info "motivo de parada: $stop_reason"
  [ "$container_reason" != "None" ] && info "motivo del contenedor: $container_reason"
  return 1
}

# ------------------------------------------------------------------ http
# http_code <curl args...>: prints the status code, 000 when the request failed.
http_code() {
  local code
  code="$(curl -sS -o /dev/null -w '%{http_code}' --max-time 10 "$@" 2>/dev/null)" || code="000"
  printf '%s' "${code:-000}"
}

# wait_for_200 <label> <tries> <curl args...>
wait_for_200() {
  local label="$1" tries="$2" i=1 code="000"
  shift 2
  while [ "$i" -le "$tries" ]; do
    code="$(http_code "$@")"
    if [ "$code" = "200" ]; then
      info "$label -> 200"
      return 0
    fi
    sleep "${POLL_SECONDS:-6}"
    i=$((i + 1))
  done
  warn "$label -> $code (se esperaba 200)"
  return 1
}
