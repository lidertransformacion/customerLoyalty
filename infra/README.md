# Brújula en AWS: guía de operación

Todo lo de esta carpeta lo corres tú. Ningún agente despliega ni toca la cuenta.

**Todos los comandos se corren desde la raíz del repositorio** (`infra/deploy.sh`, no `./deploy.sh`), con `export AWS_PROFILE=loyalty` en la terminal.

**Conexión a la base: un solo esquema, `DATABASE_URL`.** La escribe `bootstrap-db.sh` dentro del secreto `loyalty/prod/app` con esta forma:
`postgres://loyalty_app:<clave>@<endpoint RDS>:5432/loyalty?sslmode=verify-full&sslrootcert=/app/certs/rds-global-bundle.pem`.
No se usan `PGHOST`, `PGUSER`, `PGPASSWORD` ni `PGDATABASE`.
La API quita los parámetros `ssl*` de esa URL antes de conectarse y verifica el certificado con `DATABASE_SSL=verify-full` y `DATABASE_CA_FILE`; si la URL dijera un `sslmode` distinto de `verify-full`, la API no arranca y lo dice.

| Nombre acordado con la API | Valor |
|---|---|
| Puerto del contenedor | `PORT=8080`, escuchando en `0.0.0.0` |
| Salud (balanceador) | `/api/health/live` (no toca la base) |
| Prueba de humo | `/api/health/ready` |
| Migraciones | `node --enable-source-maps dist/migrate.cjs`, desde `/app/api` (también se acepta `dist/migrate.js`) |
| Llaves del secreto | `DATABASE_URL`, `API_DATABASE_URL`, `SESSION_SECRET`, `CEDULA_HMAC_KEY`, `PASSWORD_PEPPER`, `COUNTER_TOKEN_KEY`, `WALLET_CARD_CODE_SECRET`, `BOOTSTRAP_ADMIN_USERNAME`, `BOOTSTRAP_ADMIN_PASSWORD`, `ANTHROPIC_API_KEY` (puede ir vacía) |
| Llaves opcionales | Cualquier otra llave del secreto llega a la API tal cual, por `APP_SECRETS_JSON` (el secreto completo en una variable). Ver «Llaves opcionales» abajo |
| Variables simples | `NODE_ENV=production`, `HOST`, `TRUST_PROXY=1`, `APP_ORIGIN` y `PUBLIC_ORIGIN` (el mismo origen), `DATABASE_SSL=verify-full`, `DATABASE_CA_FILE` y `PGSSLROOTCERT` (la misma ruta), `RELEASE_ID` y `APP_VERSION` (la API los muestra en su primera línea de log y en `/api/health/ready`), `MIN_CLIENT_VERSION` |

Dónde hay dos nombres para lo mismo es porque el acordado y el que lee `api/src/env.ts` no coinciden; se envían ambos. La API **no lee** `APP_ORIGIN`, `PGSSLROOTCERT` ni `SESSION_SECRET`; aun así `SESSION_SECRET` debe seguir en el secreto, porque la tarea no arranca si falta una llave que la plantilla nombra.

## Qué hay aquí

| Archivo | Para qué |
|---|---|
| `cfn/00-foundation.yaml` | VPC nueva sin NAT, grupos de seguridad, ECR, logs, clúster, roles, tema de alarmas |
| `cfn/10-data.yaml` | RDS PostgreSQL 17, el secreto de la aplicación, la tarea que crea el rol `loyalty_app` |
| `cfn/20-service.yaml` | Balanceador, servicio Fargate, dos alarmas, presupuesto. Solo lo aplican `deploy.sh` y `rollback.sh`. De esta plantilla salen dos stacks: `loyalty-service` (todo) y `loyalty-migrate` (solo la definición de la tarea de migraciones) |
| `preflight.sh` | Revisa todo lo que se puede revisar antes de crear nada. No crea nada |
| `bootstrap-db.sh` | Una vez: llena el secreto y crea el rol de la base |
| `dns-records.sh` | Pide el certificado e imprime los dos registros DNS |
| `deploy.sh` | Publica el commit actual |
| `rollback.sh <sha>` | Vuelve a una imagen anterior |
| `sql.sh "<SQL>"` | Corre SQL en la base de producción (solo lectura salvo `WRITE=1`). Sección 12 |
| `iam/deployer-policy.json` | Permisos del usuario de despliegue |
| `tools/check-templates.mjs` | Revisión local de las plantillas: `node infra/tools/check-templates.mjs` |

## 1. Requisitos (una vez)

1. **Plan pago.** Consola → Billing and Cost Management → *Account plan*. Si dice *Free*, pásalo a pago antes de crear nada: el plan gratuito restringe servicios.
2. **Herramientas en el Mac:**
   ```bash
   brew install awscli
   brew install --cask session-manager-plugin   # solo para ECS Exec (entrar a un contenedor)
   colima start                                  # Docker
   ```
3. **Usuario de despliegue** (con tu usuario administrador, nunca con root):
   - IAM → Policies → Create policy → pestaña JSON → pega `infra/iam/deployer-policy.json` → nombre `loyalty-deployer`.
   - IAM → Users → Create user `loyalty-deployer`, sin acceso a consola → adjunta esa política.
   - En el usuario: Security credentials → Create access key → *Command Line Interface*.
   ```bash
   aws configure --profile loyalty     # llave, secreto, región us-east-1, formato json
   export AWS_PROFILE=loyalty          # en cada terminal nueva
   ```
   La política es amplia por servicio dentro de `us-east-1` (ECS, RDS, balanceador, ECR, logs) y estrecha donde importa: en EC2 solo red (no puede crear ni borrar servidores), en IAM solo roles `loyalty-*`, en secretos solo `loyalty/*`. Aun así puede crear roles: trátala como una llave de la casa.
4. **Región:** siempre `us-east-1` (Virginia: la más cercana a Bogotá por latencia y más barata que São Paulo; decidido el 28-dic). Los scripts la usan por defecto, pero **respetan un `AWS_REGION` que ya esté exportado en la terminal**: revisa la línea `region:` que imprimen al empezar. Los comandos escritos a mano de esta guía llevan `--region us-east-1`.
   **Si CloudFormation dice `AccessDenied`** en los eventos de un stack: la política del usuario de despliegue no se ha probado contra la cuenta real. No la depures el sábado: repite ese paso con tu perfil de administrador (`AWS_PROFILE=<admin>`, nunca root) y anota qué permiso faltó.
5. **Revisión previa** (1 min): `infra/preflight.sh`. Debe terminar sin ninguna `FALLA`.

## 2. Primer despliegue, en orden

Cada paso se puede repetir sin daño. Los tiempos son estimados.

| # | Comando | Qué esperar | Tarda |
|---|---|---|---|
| 1 | `infra/dns-records.sh` | Pide el certificado y muestra el registro 1. Envíalo ya (sección 3) | 1 min |
| 2 | Stack de base (abajo) | `Successfully created/updated stack`. Llega un correo de AWS: **haz clic en "Confirm subscription"** o no recibirás alarmas | 3–5 min |
| 3 | Stack de datos (abajo) | Igual. Casi todo el tiempo es RDS creándose | 12–20 min |
| 4 | `infra/bootstrap-db.sh` | Diez líneas `creada …` (entre ellas `DB_API_PASSWORD` y `API_DATABASE_URL`), luego `bootstrap: ok, the owner role can sign in and create tables`, `bootstrap: ok, the service role can sign in and cannot create tables` y `la tarea terminó con código 0` | 2–3 min |
| 5 | Copia de llaves (sección 9) | El JSON del secreto guardado en tu gestor de contraseñas | 2 min |
| 6 | Commit de lo pendiente | `deploy.sh` se niega con cambios sin commit (ignora `analisis/` y `web/print/`) | — |
| 7 | `infra/deploy.sh` | Seis pasos; crea los stacks `loyalty-service` y `loyalty-migrate`. Termina con `desplegado SOLO en HTTP` y **código de salida 3**: es lo esperado hasta que exista el certificado. Llega un correo de alarma `loyalty-no-healthy-task` mientras no hay tarea; luego llega el `OK` | 12–20 min |
| 8 | `infra/dns-records.sh` | Ahora muestra los dos registros. Envía el 2 | 1 min |
| 9 | `infra/dns-records.sh` otra vez | Repite hasta ver `Estado: ISSUED` (minutos después de que exista el registro 1) | — |
| 10 | `infra/deploy.sh` | Detecta el certificado, enciende HTTPS y la redirección de 80 a 443. Termina con `público, https://brujula… -> 200` y código 0 | 6–10 min |

```bash
# Paso 2
aws cloudformation deploy --region us-east-1 --stack-name loyalty-foundation \
  --template-file infra/cfn/00-foundation.yaml \
  --capabilities CAPABILITY_NAMED_IAM --tags project=loyalty \
  --parameter-overrides AlarmEmail=TU_CORREO

# Paso 3
aws cloudformation deploy --region us-east-1 --stack-name loyalty-data \
  --template-file infra/cfn/10-data.yaml \
  --capabilities CAPABILITY_NAMED_IAM --tags project=loyalty

# Después del paso 3: nadie borra estos stacks por accidente
aws cloudformation update-termination-protection --region us-east-1 --enable-termination-protection --stack-name loyalty-foundation
aws cloudformation update-termination-protection --region us-east-1 --enable-termination-protection --stack-name loyalty-data
```

Si un stack falla **al crearse** queda en `ROLLBACK_COMPLETE` y hay que borrarlo antes de repetir. El motivo sale con:
```bash
aws cloudformation describe-stack-events --region us-east-1 --stack-name NOMBRE \
  --query "StackEvents[?contains(ResourceStatus,'FAILED')].[LogicalResourceId,ResourceStatusReason]" --output text
aws cloudformation delete-stack --region us-east-1 --stack-name NOMBRE && aws cloudformation wait stack-delete-complete --region us-east-1 --stack-name NOMBRE
```

**Si el que falla al crearse es `loyalty-data`** (paso 3), lo más probable es que quede en `ROLLBACK_FAILED` y no en `ROLLBACK_COMPLETE`: la instancia se crea con protección contra borrado, así que CloudFormation no puede deshacerla, y el `delete-stack` de arriba falla por lo mismo. (Sin verificar contra la cuenta; es lo que hace esa combinación.) Para salir:
```bash
# 1. Quita la protección de la instancia que quedó a medias (no tiene datos todavía)
aws rds modify-db-instance --region us-east-1 --db-instance-identifier loyalty-pg --no-deletion-protection --apply-immediately
aws rds wait db-instance-available --region us-east-1 --db-instance-identifier loyalty-pg
# 2. Ahora sí se puede borrar el stack (tarda: borra la instancia y deja una copia final)
aws cloudformation delete-stack --region us-east-1 --stack-name loyalty-data
aws cloudformation wait stack-delete-complete --region us-east-1 --stack-name loyalty-data
# 3. Borra la copia final que dejó, o el nombre estorba y cuesta
aws rds describe-db-snapshots --region us-east-1 --db-instance-identifier loyalty-pg --query 'DBSnapshots[].DBSnapshotIdentifier' --output text
aws rds delete-db-snapshot --region us-east-1 --db-snapshot-identifier NOMBRE_DE_LA_COPIA
```
Esto solo vale **antes** de que la base tenga datos. Con el piloto andando, esa instancia no se borra: se restaura (sección 8).

**Alerta de presupuesto.** `deploy.sh` la crea en el primer despliegue. Si el usuario de despliegue no puede usar la API de Budgets, todo el stack de servicio (balanceador incluido) se deshace. Compruébalo antes (2 min, con el perfil de despliegue): `aws budgets describe-budgets --account-id $(aws sts get-caller-identity --query Account --output text)`. Si responde `AccessDenied`: o activas «IAM user and role access to Billing information» en la cuenta (como root; sin verificar que ese ajuste baste para la API), o despliegas con `SKIP_BUDGET=1 infra/deploy.sh` y creas la alerta a mano en la consola.

**Primer administrador.** Usuario `admin`; la clave es `BOOTSTRAP_ADMIN_PASSWORD` dentro del secreto (la ves en la copia de llaves). La API lo crea al arrancar solo si no existe ningún admin, y exige cambiar la clave al entrar. Para otro nombre: `BOOTSTRAP_ADMIN_USERNAME=tunombre infra/bootstrap-db.sh` la primera vez. Las dos llaves se quedan en el secreto aunque ya no sirvan: la tarea no arranca si falta una llave que la plantilla nombra.

**Código de salida de `deploy.sh`:**
- `0`: publicado y respondiendo por el dominio.
- `3`: publicado, pero aún sin HTTPS o sin DNS.
- `4`: **la imagen nueva quedó en servicio**, pero una comprobación posterior falló (no llegó a estable, o `/api/health/ready` no da 200). No se deshizo sola: el script imprime el `infra/rollback.sh <sha>` exacto. Decide en el momento entre arreglar hacia adelante y revertir.
- `1`: no se publicó; la imagen anterior, si la había, sigue sirviendo (lee el mensaje).

## 3. DNS de brujula.libertariocoffee.com

`infra/dns-records.sh` imprime el texto listo para reenviar. Son dos registros CNAME:

| # | Nombre | Valor | Para qué |
|---|---|---|---|
| 1 | `_xxxx.brujula.libertariocoffee.com` | `_yyyy.acm-validations.aws` | Valida el certificado. Se deja para siempre (renovación) |
| 2 | `brujula.libertariocoffee.com` | `loyalty-alb-….us-east-1.elb.amazonaws.com` | Apunta el subdominio al balanceador |

Los valores reales salen del script; el 2 existe después del paso 7. Para quien administra el DNS: si es Cloudflare, ambos en *DNS only* (nube gris); si el dominio tiene registros CAA, debe haber uno que permita `amazon.com`.

Comprobar: `dig +short brujula.libertariocoffee.com` debe devolver el balanceador.

### Si se usa el dominio del plan B

Si el DNS de la empresa no llega y compras un dominio propio, **todo es igual cambiando una variable**, que debe estar exportada en cada terminal desde la que corras algo:
```bash
export APP_HOST=tudominio.com        # antes de dns-records.sh, deploy.sh y rollback.sh
```
- `dns-records.sh` pide el certificado para ese nombre e imprime los dos registros; si el dominio está en Route 53 de la misma cuenta los creas tú en la consola.
- `deploy.sh` publica con `PUBLIC_ORIGIN=https://$APP_HOST`. Ese origen es el que la API acepta en cada petición que cambia algo: si después corres `deploy.sh` en una terminal **sin** el `export`, se negará («el servicio está publicado como…») en vez de cambiar el origen por debajo, que es lo que dejaría a todo el mundo con `csrf_failed`.
- La mudanza al subdominio de la empresa, cuando exista: `dns-records.sh` y `deploy.sh` con el `APP_HOST` nuevo y `ALLOW_HOST_CHANGE=1`. Las sesiones abiertas no sobreviven (la cookie es del dominio anterior) y la app instalada hay que instalarla de nuevo.

## 3b. Llaves opcionales (Twilio, Wompi, Wallet, push)

La tarea recibe el secreto completo en `APP_SECRETS_JSON` y la API lee cada llave de ahí como si fuera una variable de entorno (`api/src/env.ts`, `withSecretsJson`); las URL y claves de la base nunca se toman de ahí. Por eso una función nueva **no exige tocar CloudFormation**: se agrega la llave al secreto y se corre `infra/deploy.sh`.

| Función | Llaves (todas en `api/.env.example`) |
|---|---|
| La puerta del cliente: código al celular con Twilio Verify (obligatoria: sin ella nadie entra) | `LOGIN_CODE_PROVIDER=twilio`, `TWILIO_VERIFY_SERVICE_SID`, `TWILIO_API_KEY_SID` + `TWILIO_API_KEY_SECRET` (nunca el auth token); opcionales `LOGIN_CODE_CHANNEL`, `OTP_ALLOWED_COUNTRIES`, `OTP_DAILY_LIMIT`, `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` |
| Pagos con tarjeta (recargas y pedidos) | `PAYMENTS_PROVIDER=wompi`, `WOMPI_ENV=production`, `WOMPI_PUBLIC_KEY`, `WOMPI_PRIVATE_KEY`, `WOMPI_EVENTS_SECRET`, `WOMPI_INTEGRITY_SECRET` |
| Tarjeta en Apple Wallet / Google Wallet | `APPLE_TEAM_ID`, `APPLE_PASS_TYPE_ID`, `APPLE_PASS_CERT_PEM`, `APPLE_PASS_KEY_PEM`, `APPLE_WWDR_PEM`, `GOOGLE_WALLET_ISSUER_ID`, `GOOGLE_WALLET_SA_KEY_JSON` |
| Push a la app nativa | `PUSH_PROVIDER=expo`, `EXPO_ACCESS_TOKEN` |

Cómo agregarlas sin que pasen por un chat ni por el historial de la terminal: consola → Secrets Manager → `loyalty/prod/app` → *Retrieve secret value* → *Edit* → agregar cada llave y su valor → *Save*. Luego `infra/deploy.sh` (reinicia la tarea) y copia de llaves (sección 9). La API revisa la forma de cada llave al arrancar: si una está mal, la tarea no arranca y el log dice cuál (por nombre, nunca el valor).

## 4. Despliegues siguientes

```bash
git status            # limpio
infra/deploy.sh       # 8–12 min
```
Al final imprime el comando exacto de rollback. No despliegues en horario de tienda: las apps abiertas se recargan.

`deploy.sh` corre `npm ci` en `web/` y en `api/`, que borra y reinstala `node_modules`. Los otros árboles de trabajo (`menuChile`, `menuColombia`, `sura`) enlazan el `node_modules` de `web/`: sus servidores de desarrollo se caen un minuto. Si no cambiaron las dependencias, `SKIP_NPM_CI=1 infra/deploy.sh` lo evita. También exige las dependencias de la raíz (`npm ci` en la raíz, una vez): el build de `web/` las necesita.

Para obligar a las apps viejas a recargarse tras un cambio que no pueden leer: `MIN_CLIENT_VERSION=<número de build> infra/deploy.sh`. El valor se queda hasta que pases otro.

Para que las tareas lean un valor cambiado del secreto basta correr `infra/deploy.sh` de nuevo: cada corrida reinicia la tarea.

## 5. Trampas conocidas y cómo revisarlas

Primero mira por qué paró la última tarea:
```bash
T=$(aws ecs list-tasks --cluster loyalty --desired-status STOPPED --query 'taskArns[0]' --output text)
aws ecs describe-tasks --cluster loyalty --tasks "$T" \
  --query 'tasks[0].[stoppedReason, containers[0].reason, containers[0].exitCode]'
```

| Síntoma | Causa | Revisión |
|---|---|---|
| `ResourceInitializationError … unable to pull secrets` o `AccessDeniedException` | El rol de ejecución no puede leer el secreto | `aws iam get-role-policy --role-name loyalty-api-exec-role --policy-name start-task` debe nombrar `secret:loyalty/prod/app-??????` |
| `… did not contain json key X` | Falta una llave en el secreto | `infra/bootstrap-db.sh` (crea solo las que falten) |
| En logs: `DATABASE_CA_FILE does not exist`, `unable to verify the first certificate` o `self-signed certificate in certificate chain` | La imagen no trae el certificado de RDS | `docker run --rm --entrypoint ls IMAGEN -l /app/certs/rds-global-bundle.pem`. `api/Dockerfile` no lo descarga: lo agrega `deploy.sh` como una capa más |
| En logs: `no pg_hba.conf entry … no encryption` | La app se conecta sin TLS | `DATABASE_URL` debe llevar `sslmode=verify-full` (lo revisa `deploy.sh`) |
| En logs: `ETIMEDOUT` o `timeout` hacia el puerto 5432 | Grupo de seguridad de la base | La entrada 5432 de `loyalty-db` debe tener como origen el grupo `loyalty-task`: `aws ec2 describe-security-groups --filters Name=group-name,Values=loyalty-foundation-DbSecurityGroup* --query 'SecurityGroups[0].IpPermissions'` |
| `CannotPullContainerError` | La tarea no sale a internet | Debe correr en subred pública con IP pública (los scripts lo hacen) |
| `exec format error` | Imagen amd64 en Fargate arm64 | `deploy.sh` lo impide; no subas imágenes a mano |
| El navegador da 502/503/504 | La tarea no pasa la salud | Comandos de abajo |
| Llega la alarma `loyalty-alb-5xx` con el servicio sano | El balanceador cuenta por familia: un `501` de una ruta que todavía es un borrador cuenta como 5xx | `aws logs tail /ecs/loyalty-api --since 30m --filter-pattern '"not_implemented"'` dice qué ruta llama la app; `--filter-pattern '"request failed"'` muestra los errores de verdad |
| Todo lo que cambia algo responde `403 csrf_failed` | `PUBLIC_ORIGIN` no es el dominio por el que entra la gente | `aws cloudformation describe-stacks --stack-name loyalty-service --query "Stacks[0].Parameters[?ParameterKey=='HostName']"`; ver «dominio del plan B» en la sección 3 |
| `http://<balanceador>/` responde 503 con un JSON | Es lo esperado sin certificado: por HTTP solo se atienden `/api/health/live` y `/api/health/ready` | Termina los pasos 8 a 10 |
| El stack lleva más de 20 min en `UPDATE_IN_PROGRESS` | La tarea nueva no arranca y ECS aún reintenta | Espera a que revierta solo, o `aws cloudformation cancel-update-stack --stack-name loyalty-service` |

Salud del destino (dice el motivo exacto: `Target.Timeout`, `Target.ResponseCodeMismatch`…):
```bash
TG=$(aws cloudformation describe-stacks --stack-name loyalty-service \
  --query "Stacks[0].Outputs[?OutputKey=='TargetGroupArn'].OutputValue" --output text)
aws elbv2 describe-target-health --target-group-arn "$TG" --query 'TargetHealthDescriptions[].TargetHealth'
```
- `Target.Timeout`: la app escucha en `127.0.0.1` y no en `0.0.0.0`, o no en el puerto 8080.
- `Target.ResponseCodeMismatch`: `/api/health/live` no devuelve 200.
- Esa ruta siempre responde por HTTP directo en el balanceador, sin depender de DNS ni del certificado: `curl -i http://NOMBRE-DEL-BALANCEADOR/api/health/live`. Si eso da 200 y el dominio no, el problema es DNS o certificado, no la app.

**El secreto maestro de RDS.** La app no lo usa: se conecta como `loyalty_app` con una clave que no rota. Para confirmarlo: consola → Secrets Manager → secreto `rds!db-…` → pestaña *Rotation* (verás la rotación automática), y en `loyalty/prod/app` no debe haber rotación configurada.

## 6. Logs

```bash
aws logs tail /ecs/loyalty-api --since 30m --follow                          # todo, en vivo
aws logs tail /ecs/loyalty-api --since 2h --log-stream-name-prefix api/      # solo la aplicación
aws logs tail /ecs/loyalty-api --since 2h --log-stream-name-prefix migrate/  # migraciones
aws logs tail /ecs/loyalty-api --since 2h --log-stream-name-prefix bootstrap/
```
Se guardan 30 días. Para entrar al contenedor (apagado por defecto): `ENABLE_EXEC=true infra/deploy.sh` y luego
`aws ecs execute-command --cluster loyalty --task ID --container api --interactive --command /bin/sh`.
**Apágalo al terminar:** el valor se conserva entre despliegues, así que queda encendido hasta que corras `ENABLE_EXEC=false infra/deploy.sh`. La imagen no trae `psql`: para consultar la base es la sección 12, no ECS Exec.

## 7. Rollback

```bash
infra/rollback.sh <sha>     # 4–8 min; el sha lo imprime deploy.sh al terminar
```
Solo cambia la imagen. **La base no retrocede**: las migraciones solo avanzan, así que cada migración debe ser compatible con la imagen anterior (primero agregar, después quitar). Si lo que está mal son los datos, es la sección 8.

Parada de emergencia, inmediata: `aws ecs update-service --cluster loyalty --service loyalty-api --desired-count 0` (el balanceador responde 503). El siguiente `infra/deploy.sh` lo vuelve a levantar. Es el único cambio a mano permitido sobre el servicio.

## 8. Restaurar la base a un punto en el tiempo

RDS guarda 14 días. La restauración crea **otra** instancia; la original no se toca.

```bash
# Hasta qué momento se puede restaurar
aws rds describe-db-instances --db-instance-identifier loyalty-pg --query 'DBInstances[0].LatestRestorableTime'

out() { aws cloudformation describe-stacks --stack-name "$1" --query "Stacks[0].Outputs[?OutputKey=='$2'].OutputValue" --output text; }
aws rds restore-db-instance-to-point-in-time \
  --source-db-instance-identifier loyalty-pg \
  --target-db-instance-identifier loyalty-pg-r1 \
  --restore-time 2026-12-01T20:30:00Z \
  --db-instance-class db.t4g.micro --no-multi-az --no-publicly-accessible \
  --db-subnet-group-name "$(out loyalty-data DbSubnetGroupName)" \
  --db-parameter-group-name "$(out loyalty-data DbParameterGroupName)" \
  --vpc-security-group-ids "$(out loyalty-foundation DbSecurityGroupId)" \
  --deletion-protection
aws rds wait db-instance-available --db-instance-identifier loyalty-pg-r1     # 10–25 min
```
La hora va en UTC: hora de Bogotá más 5. Para "lo más reciente posible" cambia `--restore-time …` por `--use-latest-restorable-time`.

Apuntar la app a la instancia restaurada (el rol `loyalty_app` y su clave viajan dentro de la base, no hay que recrearlos):
```bash
DB_HOST=$(aws rds describe-db-instances --db-instance-identifier loyalty-pg-r1 --query 'DBInstances[0].Endpoint.Address' --output text) \
  REWRITE_DATABASE_URL=1 SKIP_SQL=1 infra/bootstrap-db.sh
infra/deploy.sh
```
Desde ahí `bootstrap-db.sh` sin `REWRITE_DATABASE_URL=1` deja la URL como está. La instancia restaurada queda fuera de CloudFormation: anótalo.

**Ensayo del domingo:** corre la restauración con `--use-latest-restorable-time` y sin `--deletion-protection`, espera a `available` y bórrala: `aws rds delete-db-instance --db-instance-identifier loyalty-pg-r1 --skip-final-snapshot`.

## 9. Copia de llaves (obligatoria)

`CEDULA_HMAC_KEY` y `PASSWORD_PEPPER` solo existen en Secrets Manager. Si se pierden, nadie puede volver a entrar y no hay forma de recuperarlas.

```bash
aws secretsmanager get-secret-value --secret-id loyalty/prod/app --query SecretString --output text | pbcopy
```
Pega en tu gestor de contraseñas como nota segura «Brújula loyalty/prod/app» con la fecha, y limpia el portapapeles: `pbcopy </dev/null`. No lo pegues en un chat, un correo ni un archivo del repo.

Repite la copia cada vez que `bootstrap-db.sh` diga `creada` o `reescrita`. Nunca edites esas dos llaves. Para reponer el secreto desde la copia: guarda el JSON en un archivo temporal fuera del repo, `aws secretsmanager put-secret-value --secret-id loyalty/prod/app --secret-string file://RUTA`, borra el archivo y corre `infra/deploy.sh`.

## 10. Costo mensual (estimación, sin verificar contra la consola)

| Recurso | USD/mes |
|---|---|
| Fargate ARM, 2 tareas de 0,5 vCPU y 1 GB (el escalado automático agrega más solo bajo carga) | 40–50 |
| Balanceador | 25–30 |
| RDS `db.t4g.micro` + 20 GB + respaldos | 28–35 |
| 4 direcciones IPv4 públicas (2 del balanceador, 1 por tarea) | 15 |
| Secretos, logs, alarmas, ECR, tráfico | 3–6 |
| **Total** | **110–135** |

Cuando crezca el uso, en este orden: `DbInstanceClass=db.t4g.small` (la base suele ser el primer cuello), `DbMultiAz=true` (copia en otra zona con conmutación automática; dobla el costo de la base), y `TaskCpu=1024 TaskMemory=2048` si las tareas van justas de CPU. Las tres son parámetros de los stacks; ninguna toca los datos.

Estos números son de memoria (precios de Virginia): confírmalos en `calculator.aws`. El presupuesto del stack (USD 150 por defecto, `BUDGET_AMOUNT_USD`) cubre **toda la cuenta**, incluidos los servidores que ya existen; ajústalo sumando lo que hoy pagas.

## 11. Plan B: la misma imagen en una EC2 con Caddy, con la base en RDS

Solo si a las 18:00 del sábado ECS no está sano. Los stacks de base y datos se quedan.

1. Borra el stack de servicio: `aws cloudformation delete-stack --stack-name loyalty-service` (`loyalty-migrate` puede quedarse: no cuesta).
2. Lanza una EC2 `t4g.small` (ARM, Ubuntu 24.04) en una **subred pública de la VPC `loyalty`**, con IP elástica.
3. Ponle **dos** grupos de seguridad: `loyalty-task` (es el que la base acepta) y uno nuevo con 80 y 443 abiertos y 22 solo desde tu IP.
4. Dale un perfil de instancia con dos permisos: leer ECR (`AmazonEC2ContainerRegistryReadOnly`) y `secretsmanager:GetSecretValue` sobre `loyalty/prod/app`.
5. Instala Docker y Caddy; copia la receta de `mantenimiento/deploy/`.
6. `aws ecr get-login-password | docker login …` y `docker pull` de la imagen del SHA (la que ya subió `deploy.sh`).
7. Escribe el secreto a `/etc/loyalty.env` (modo 600, de root) como `LLAVE=valor` y agrega las variables simples de la tabla del inicio.
8. Migraciones: `docker run --rm --env-file /etc/loyalty.env IMAGEN node dist/migrate.cjs`; luego el servicio: `docker run -d --restart always --env-file /etc/loyalty.env -p 127.0.0.1:8080:8080 IMAGEN`.
9. Caddyfile: `brujula.libertariocoffee.com { reverse_proxy 127.0.0.1:8080 }`. El registro DNS 2 pasa a ser un `A` hacia la IP elástica (o `IP.sslip.io` mientras tanto). `TRUST_PROXY=1` sigue siendo correcto.
10. Escribe la fecha de mudanza de vuelta a ECS. Se pierden: despliegue sin corte, alarmas del balanceador y reversión automática.

## 12. SQL en producción (`infra/sql.sh`)

La base no tiene puerta de entrada desde tu Mac, y la imagen de la app no trae `psql`. `sql.sh` lanza una tarea de un solo uso con la definición de `bootstrap` (que ya tiene `psql`, la red y el permiso) y te muestra el resultado.

```bash
infra/sql.sh "SELECT id, name, pilot, active FROM stores ORDER BY sort_order"
infra/sql.sh "SELECT version, effective_from FROM policies ORDER BY effective_from DESC"
WRITE=1 infra/sql.sh "UPDATE stores SET pilot = true WHERE id = 'calle-93'"
```

- **Solo lectura salvo `WRITE=1`**; en modo lectura es PostgreSQL quien rechaza una escritura. Con `WRITE=1` pide escribir el nombre del stack para confirmar.
- **El texto del SQL queda en CloudTrail y el resultado en CloudWatch (30 días).** Nunca pongas ni pidas una cédula, un nombre, un celular o un correo: trabaja con ids y conteos. Un número de 6 a 10 dígitos detiene el script (`ALLOW_NUMBERS=1` si es un valor en pesos).
- Corre con el rol de la aplicación: los libros (movimientos, permisos, auditoría) siguen sin aceptar `UPDATE` ni `DELETE`.
- No deja fila en `audit_log`. Si el panel de administración puede hacer lo mismo, usa el panel.

Para qué sirve el lunes si una pantalla del panel no alcanzó a quedar: marcar la sede piloto (`stores.pilot`), publicar la primera política (`INSERT INTO policies (version, data_policy_url, terms_url, effective_from) VALUES (…)`), encender o apagar un interruptor (`UPDATE feature_flags SET enabled = … WHERE key = '…'`; la API lo lee en diez segundos), y mirar conteos.

**Devolver una cuenta abierta con la cédula de otra persona, o borrar una cuenta a pedido.** El camino previsto es el panel: `POST /api/v1/admin/members/:id/status` con `{"status":"deleted","reason":"…"}` borra el nombre y los contactos, cierra las sesiones y libera la cédula para que su dueño se registre. Mientras esa ruta no esté escrita, el equivalente con el id del miembro (búscalo en el panel; nunca por cédula aquí):
```bash
WRITE=1 infra/sql.sh "UPDATE sessions SET revoked_at = now(), revoked_reason = 'deleted' WHERE member_id = 'ID' AND revoked_at IS NULL; UPDATE member_contacts SET removed_at = now() WHERE member_id = 'ID' AND removed_at IS NULL; UPDATE members SET status = 'deleted', deleted_at = now(), name = NULL WHERE id = 'ID'"
```

## 13. Límites conocidos del piloto

- **Dos roles en la base (esquema 3, revisión de seguridad del 30-nov, S6).** `loyalty_app` es dueño de la base y de las tablas, y solo lo usa la tarea de migración (llave `DATABASE_URL` del secreto). El servicio se conecta como `loyalty_api` (llave `API_DATABASE_URL`, que la tarea del servicio recibe como su `DATABASE_URL`), miembro del grupo `loyalty_service`: la migración 0003 le da leer y escribir lo que la API necesita, y nada de `UPDATE`, `DELETE` ni `TRUNCATE` sobre `cereza_ledger`, `consents`, `audit_log`, `policies` y `reward_values`; no es dueño de nada, así que no puede `ALTER TABLE … DISABLE TRIGGER`. **En producción la API se niega a arrancar si su usuario es dueño de las tablas o puede reescribir el libro** (sale con código 1 y lo dice en el log). Lo que queda: quien tenga la llave `DATABASE_URL` (el dueño) sí puede; por eso solo la lee la tarea de migración.

### Antes del primer despliegue del esquema 3 (una vez, en este orden)

Sin estos pasos el despliegue falla a propósito: el servicio no arranca como dueño de las tablas.

```bash
# 1. el stack de datos trae el SQL nuevo de la tarea de bootstrap (parámetro DbServiceRole = loyalty_api)
aws cloudformation deploy --region us-east-1 --stack-name loyalty-data \
  --template-file infra/cfn/10-data.yaml --capabilities CAPABILITY_NAMED_IAM --tags project=loyalty
# 2. escribe DB_API_PASSWORD y API_DATABASE_URL en el secreto (no toca las llaves que ya existen)
#    y crea el grupo loyalty_service y el usuario loyalty_api dentro de la base
infra/bootstrap-db.sh
# 3. copia de llaves (sección 9): el secreto tiene dos llaves nuevas
# 4. el despliegue de siempre: la tarea de migración aplica 0003 como dueño (los GRANT a
#    loyalty_service) y el servicio arranca como loyalty_api
infra/deploy.sh
```

Para comprobarlo después: `infra/sql.sh "SELECT usename FROM pg_stat_activity WHERE application_name = 'loyalty-api'"` debe decir `loyalty_api`.
- **La alarma de 5xx no distingue un `501`** (ver la tabla de la sección 5).

### Esquema 6: la capa de IA (Claude), opcional

La API puede usar Claude (Anthropic) para leer los comentarios de «¿Cómo estuvo?» y para ordenar «Para ti». Es **opcional**: sin llave, la API funciona igual, solo con las reglas (recomendaciones del cuestionario, alertas por calificaciones de 1 y 2 estrellas).

- **La llave.** `ANTHROPIC_API_KEY` vive solo en el secreto de la aplicación (Secrets Manager) y llega a la tarea del servicio como variable de entorno. Nunca en el repositorio, en un log ni en el navegador. La llave tiene que **existir** en el secreto (ECS no arranca una tarea si falta una llave que inyecta), pero puede ir **vacía**: vacía = sin IA. `deploy.sh` lo revisa (`OPTIONAL_SECRET_KEYS`).
- **Antes del primer despliegue del esquema 6 (una vez):** agrega la llave al secreto, vacía o con valor. `merge-secret.mjs` nunca reemplaza un valor existente:

  ```bash
  # vacía (sin IA):
  infra/bootstrap-db.sh
  # o con la llave de la consola de Anthropic (no queda en el historial si la escribes con read -s):
  read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY && infra/bootstrap-db.sh; unset ANTHROPIC_API_KEY
  ```

  Para cambiar una llave que ya tiene valor: consola → Secrets Manager → `loyalty/prod/app` → editar, y `infra/deploy.sh` para que la tarea la lea. Después, copia de llaves (sección 9).
- **Tope de gasto.** `AI_MONTHLY_BUDGET_USD` (parámetro `AiMonthlyBudgetUsd`, 50 por defecto; `AI_MONTHLY_BUDGET_USD=20 infra/deploy.sh` lo cambia). Al llegar al tope estimado del mes (hora de Bogotá), la API deja de llamar al modelo y responden las reglas. `0` apaga la IA sin tocar el secreto.
- **Interruptores.** `ai_recommendations` y `ai_sentiment` empiezan apagados; se encienden en `/admin` → Gestión → Interruptores. Con cualquiera apagado no se envía nada.
- **Trabajo de fondo.** Cada tarea del servicio corre la cola de comentarios cada minuto y, entre las 3 y las 6 a. m. de Bogotá, el refresco nocturno de perfiles por la Message Batches API (mitad de precio), cada uno bajo un candado de PostgreSQL (`pg_try_advisory_xact_lock`): con dos tareas, solo una lo hace. `AI_JOBS=off` lo apaga en una tarea.
- **Qué sale y qué no.** Ver `api/README.md`, «Schema 6».
- **Sin verificar contra la cuenta real** (diez minutos cada una, en este orden al crear los stacks):
  - Que ECS inyecte el secreto completo en `APP_SECRETS_JSON` (`ValueFrom` con el ARN sin `:llave::`) y que acepte una llave con valor vacío (`ANTHROPIC_API_KEY`). Si la tarea no arranca con `ResourceInitializationError`, es esto: el motivo exacto sale en `describe-tasks` (sección 5).
  - Que el rol enlazado `AWSServiceRoleForApplicationAutoScaling_ECSService` se cree solo al registrar el `ScalableTarget` (la política del usuario de despliegue lo permite). Si el stack falla ahí, créalo una vez con el administrador: `aws iam create-service-linked-role --aws-service-name ecs.application-autoscaling.amazonaws.com`.
  - `EngineVersion: "17"` (solo la versión mayor): `aws rds describe-db-engine-versions --engine postgres --engine-version 17 --default-only`.
  - Que una tarea Fargate pueda bajar `public.ecr.aws/docker/library/postgres:17` sin permiso de ECR: se ve en la primera corrida de `bootstrap-db.sh` (`CannotPullContainerError` si no).
  - `RetainExceptOnCreate` aceptado en `us-east-1`: lo dice `preflight.sh` (`validate-template`).
  - Las llaves `username` y `password` del secreto maestro y su rotación: consola → Secrets Manager → `rds!db-…`.
  - Parada de emergencia y nuevo despliegue: el stack debería devolver las tareas a 1; si no, `deploy.sh` termina con código 4 y dice el comando.
  - Los permisos de `iam/deployer-policy.json` (incluye `ec2:GetSecurityGroupsForVpc`, que el balanceador pide al crearse con grupos de seguridad) y el de Budgets.

## Variables de los scripts

| Variable | Por defecto | Uso |
|---|---|---|
| `AWS_PROFILE` | — | Perfil de la CLI (`loyalty`) |
| `AWS_REGION` | `us-east-1` | No lo cambies (la política IAM la nombra). Ojo: si ya está exportado en la terminal con otro valor, gana ese |
| `APP_HOST` | `brujula.libertariocoffee.com` | Dominio público. Con el dominio del plan B, expórtalo siempre (sección 3) |
| `ALLOW_HOST_CHANGE` | `0` | `1` acepta cambiar el dominio de un servicio ya publicado |
| `SKIP_BUDGET` | `0` | `1` no crea la alerta de presupuesto |
| `MIN_CLIENT_VERSION` | el que tenga el stack (0) | Builds de la app por debajo de este número reciben 426 y se recargan |
| `AI_MONTHLY_BUDGET_USD` | el que tenga el stack (50) | Esquema 6: tope estimado de gasto en Claude al mes; `0` apaga la IA |
| `ANTHROPIC_API_KEY` | — | Solo `bootstrap-db.sh` / `merge-secret.mjs`: llena la llave del secreto si está vacía (opcional) |
| `WRITE`, `ALLOW_NUMBERS` | `0` | Solo `sql.sh`: permitir escrituras; permitir números largos |
| `CERTIFICATE_ARN` | se busca solo | Certificado de ACM para `APP_HOST` |
| `BUDGET_EMAIL`, `BUDGET_AMOUNT_USD` | correo de alarmas, 150 | Alerta de presupuesto |
| `DESIRED_COUNT` | `2` | Tareas del servicio y piso del escalado automático (el techo es `MaxCount`, 6, parámetro del stack) |
| `ENABLE_EXEC` | `false` | ECS Exec |
| `SKIP_NPM_CI` | `0` | `1` reutiliza `node_modules` (y no tumba los otros árboles de trabajo) |
| `MIGRATE_COMMAND` | `node --enable-source-maps dist/migrate.cjs` | Comando de la tarea de migración |
| `DOCKERFILE`, `DOCKER_CONTEXT` | `api/Dockerfile`, `.` | Qué se construye: la raíz del repo, filtrada por `/.dockerignore` |
| `RDS_CA_PATH` | `/app/certs/rds-global-bundle.pem` | No lo cambies después del paso 4 |
