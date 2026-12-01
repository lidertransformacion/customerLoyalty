This is an Expo / React Native application. Prefer mobile-first patterns, performance, and cross-platform behavior.

## Expo moves

Expo ships breaking changes every SDK release. Before writing code that touches an Expo, EAS, or React Native API:

1. Read the major version of the `expo` package in `package.json`.
2. Fetch the matching docs: `https://docs.expo.dev/versions/v<major>.0.0/`
3. For anything else, fetch https://docs.expo.dev/llms.txt and follow its links.

## Commands

```bash
npx expo install <package>
npx expo start
npx tsc --noEmit
```

Use `npx expo install` so the version matches the SDK.

## Navigation

Routes live in `app/`. Non-route code stays in `src/`. Import `Link`, `router`, and `useLocalSearchParams` from `expo-router`.

## Rules

- If `ios/` and `android/` do not exist, they are generated. Do not create or edit them by hand. Configure native behavior in `app.json`.
- Customer-facing Spanish copy belongs in `src/i18n/strings.ts` with English keys.
- Do not call production Odoo. `productionBlocked()` refuses `libertariocoffee.odoo.com`.
- The Expo app is not deployed.

## Web app (`web/`)

- Los textos para el invitado viven en `src/i18n/strings.ts` (español, claves en inglés). El inglés es un override parcial en `web/src/i18n/en.ts`; lo que falte lo llena el español. No se escribe copy dentro de las pantallas.
- La lógica pura de `web/src/core` no toca `window`, `document` ni el DOM. Las únicas excepciones son los adaptadores de storage (`storage.ts`) y de mercado (`market.ts`), y el cargador de Google Identity (`google.ts`). Tiempo y azar se inyectan (`Clock`), no se leen dentro del reducer.
- Superficies, botones, pantallas y hojas se construyen con `Glass`, `Press`, `Screen` y `Sheet` de `web/src/ui`, no con `div` y `button` sueltos.
- Todo elemento interactivo lleva `data-testid`.
- La sección de Eventos (`/eventos`, la tarjeta del inicio y su copy) se retiró de la app el 2026-11-29 por decisión de Santiago. No se vuelve a agregar sin que él lo pida.
- Los módulos compartidos por el alias `@` (`src/data/program.ts`, `src/data/menu.*`, `src/i18n/strings.ts`, `src/format.ts`) alimentan las dos apps. Después de cualquier cambio se corre `npx tsc --noEmit` en `web/` y en la raíz.
- `EXPO_PUBLIC_ODOO_URL` nunca apunta a producción. `productionBlocked()` también rige en la web: Vite inyecta esa variable con `define`.
- La carta (modo `menu`) se publica en Cloudflare Pages como hasta ahora. El programa de lealtad (modo `full` + `api/`) se publica solo en AWS, con `infra/deploy.sh`, y lo corre Santiago: un agente no despliega ni toca la cuenta de AWS por su cuenta.

## Programa de lealtad: API (`api/`) e infraestructura (`infra/`)

Desde el 2026-11-27 la app de lealtad deja de ser una demo: la cuenta vive en un servidor. Plan y diseños en `analisis/mvp-brujula/` (no se commitea).

- `api/` es TypeScript (Fastify + Kysely sobre PostgreSQL). Las reglas del programa se importan de `src/data/rules.ts`, las mismas que usa el navegador: no se reescriben en el servidor.
- Los tipos que comparten la API y la web viven en `src/contract/` (solo tipos). Un cambio de contrato se hace ahí primero.
- El servidor es la única fuente de verdad de cerezas, sellos, nivel y canjes. El navegador nunca envía un saldo.
- La cédula no se guarda en claro ni se escribe en logs: huella con llave (`cedula_hmac`) y últimos cuatro dígitos.
- Los libros (`cereza_ledger`, `consents`, `audit_log`) solo reciben filas nuevas. Una corrección es una reversa, nunca un borrado.
- Las migraciones (`api/migrations/NNNN_*.sql`) solo avanzan: no se edita una que ya se aplicó.
- La API se conecta como `loyalty_api` (miembro de `loyalty_service`, sin ser dueña de nada); las migraciones corren como dueño (`MIGRATION_DATABASE_URL`). Una migración que crea una tabla de solo agregar le revoca `UPDATE`, `DELETE` y `TRUNCATE` a `loyalty_service`.
- Ningún secreto entra al repo ni al paquete del navegador. En local van en `api/.env` (ignorado por git); en AWS, en Secrets Manager.
- Toda ruta de personal o de administración lleva su prueba de autorización (cada rol y sin sesión).
- Después de cualquier cambio: `npx tsc --noEmit` en `api/`, en `web/` y en la raíz, y `npx vitest run` en `api/` y en `web/`.
- La copia para el personal (barra y panel) vive en `web/src/staff/i18n/es.ts`; la del cliente sigue en `src/i18n/strings.ts`.
- La llave de Anthropic (`ANTHROPIC_API_KEY`) vive solo en el entorno del servidor (`api/.env` en local, Secrets Manager en AWS): nunca en el repo, en un log ni en el paquete del navegador, y solo `api/src/ai/` habla con Anthropic. El modelo nunca recibe nombre, cédula, contactos, notas de pedidos ni comentarios sin pasar por `scrubComment`; los perfiles se calculan solo con el permiso `personalisation`.
