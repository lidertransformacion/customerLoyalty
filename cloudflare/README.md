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

## Para borrarlo todo

`npx wrangler delete` en `cloudflare/` y borrar el proyecto en Railway. Los datos se pierden.
