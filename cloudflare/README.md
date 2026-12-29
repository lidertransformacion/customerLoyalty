# Brújula MVP en Cloudflare (solo pruebas)

Desde el 2026-12-02 el MVP de lealtad corre en Cloudflare mientras se decide dónde vive el
piloto real. Es la misma imagen que la de AWS (`infra/`), con otra puerta y otra base.

```
celular ─► Worker brujula-mvp ─► contenedor (Fastify: API + PWA, mismo origen)
                                     │
                                     └─► Railway Postgres (por su proxy TCP público)
```

- **URL:** https://brujula-mvp.libertario.workers.dev
- **Worker y contenedor:** `wrangler.jsonc`, `src/index.ts`, `Dockerfile` (1 instancia `basic`: 1/4 vCPU, 1 GiB).
  Un cron cada 5 minutos lo mantiene despierto.
- **Base:** Railway Postgres, base `brujula`. Las migraciones corren como `postgres` (dueño); la
  API entra como `loyalty_api`, miembro de `loyalty_service`, igual que en AWS.
- **Certificado:** el proxy de Railway presenta un certificado hecho para `localhost`, así que el
  nombre nunca coincide. La primera vez, `npm run bootstrap` fija la CA que presenta el servidor
  (`~/.config/brujula-mvp/db-ca.crt`; córrelo desde una red de confianza) y la API exige esa
  cadena sin mirar el nombre (`DATABASE_SSL=verify-ca`). Si Railway rehace la base, se borra ese
  archivo y se vuelve a correr.
- **Llaves:** `~/.config/brujula-mvp/secrets.env` en este Mac (modo 600) y en los secretos del Worker.
  Nunca en el repo. Cópialas a tu gestor de contraseñas.
- El Worker se llama `brujula-mvp` porque ya hay otro llamado `brujula` en la cuenta, que no es de este repo.

## Qué queda apagado aquí

El servidor corre en modo producción, así que se niega a usar los proveedores de prueba:

- Recargas: necesitan Wompi en producción (`PAYMENTS_PROVIDER=wompi`).
- Verificación de identidad: necesita Didit (`IDENTITY_PROVIDER=didit`).
- Apple y Google Wallet: necesitan sus certificados.
- IA: sin `ANTHROPIC_API_KEY` corre solo con reglas.

## Primera vez

1. **Crear la base (tú, en Railway):** New Project → Database → **PostgreSQL**. Región: la más
   cercana a us-east (los contenedores de Cloudflare corren cerca de quien los llama).
2. **Copiar la conexión pública:** en el servicio Postgres → Variables → `DATABASE_PUBLIC_URL`
   (la que tiene `…proxy.rlwy.net:<puerto>`, no la de `railway.internal`). Guárdala en este Mac,
   sin pegarla en ningún chat:
   ```bash
   mkdir -p ~/.config/brujula-mvp && chmod 700 ~/.config/brujula-mvp
   pbpaste > ~/.config/brujula-mvp/railway-admin.url && chmod 600 ~/.config/brujula-mvp/railway-admin.url
   ```
3. **Preparar la base y los secretos:** `cd cloudflare && npm run bootstrap`. Crea la base,
   los roles, corre las migraciones, genera las llaves y se las pasa al Worker.
4. **Desplegar:** `cloudflare/deploy.sh`. Arma `web/` y `api/` y sube la imagen.
5. **Entrar al admin:** `https://brujula-mvp.libertario.workers.dev/admin` con
   `BOOTSTRAP_ADMIN_USERNAME` / `BOOTSTRAP_ADMIN_PASSWORD` de `secrets.env`. Pide cambiar la clave.
   Desde ahí se crean cajeros, encargados y códigos de invitación.

## Cada cambio

```bash
cloudflare/deploy.sh          # construye y sube; la versión es el commit
cd cloudflare && npm run logs # registros en vivo
```

Una migración nueva: `cd cloudflare && npm run bootstrap` (no toca llaves que ya existen) y luego `deploy.sh`.

## La puerta: código al celular con Twilio Verify (29-dic)

Desde el 29-dic un cliente entra y crea su cuenta **solo** con los seis dígitos que Twilio Verify manda a
su celular. No hay contraseña, ni cédula en la puerta, ni código de la barra para el cliente (el personal
sigue entrando con usuario y contraseña). Sin proveedor configurado nadie puede entrar ni registrarse:
la app dice «por ahora no podemos mandar códigos». La migración 0019 cierra todas las sesiones de
clientes que existían (las del personal no se tocan).

1. En Twilio: el servicio de Verify ya existe (`VAc344…`; no se crea otro) y una API key (`SK…` con su
   secreto). El auth token de la cuenta **no** se usa: la API se niega a arrancar si está puesto.
2. Agregar a `~/.config/brujula-mvp/secrets.env` (nunca al repo ni a un chat):

   ```
   LOGIN_CODE_PROVIDER=twilio
   TWILIO_VERIFY_SERVICE_SID=VA…
   TWILIO_API_KEY_SID=SK…
   TWILIO_API_KEY_SECRET=…
   # opcionales
   LOGIN_CODE_CHANNEL=sms            # o whatsapp (el servicio debe tener el canal activo)
   # LOGIN_CODE_EMAIL=on             # segunda puerta: código al correo verificado. Apagada hasta tener dominio
                                     # propio (Santiago, 29-dic); exige la integración de SendGrid en el servicio de Verify
   OTP_ALLOWED_COUNTRIES=CO          # países del selector, en orden; el primero es el de siempre
   OTP_DAILY_LIMIT=50                # tope de códigos de toda la casa en 24 horas (Santiago, 29-dic)
   TURNSTILE_SITE_KEY=…              # Cloudflare Turnstile, las dos o ninguna
   TURNSTILE_SECRET_KEY=…
   ```

3. `cd cloudflare && npm run bootstrap` (manda al Worker solo las llaves que estén en el archivo y
   aplica la migración 0019) y `cloudflare/deploy.sh`. La API revisa la forma de cada llave al arrancar
   y se niega a arrancar si falta una o sobra el auth token; `/api/health/ready` dice si arrancó.
   El código nunca sale en un log ni en la auditoría: solo el sid de la verificación de Twilio, el
   canal y los últimos cuatro dígitos del número.

Límites en el servidor (`src/data/rules.ts`): 60 s entre códigos al mismo número, 5 por hora y 10 por
día por número, 40 por hora por red (/24 o /64: el wifi de una tienda), y el tope diario de la casa.
Las variables completas están en `api/.env.example`; el cliente de Verify en `api/src/otp/`.

## Para borrarlo todo

`npx wrangler delete` en `cloudflare/` y borrar el proyecto en Railway. Los datos se pierden.
