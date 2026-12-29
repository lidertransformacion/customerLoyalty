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
- En Android (`html.lite`, `LITE` en `web/src/motion/prefs.ts`, estilos en `web/src/styles/lite.css`) el vidrio va sin desenfoque (solo la barra de pestañas lo conserva), sin lente, y las fotos vivas sin efectos: el WebView de Android no da abasto con `backdrop-filter` ni con filtros SVG (QA del 2026-12-11). Un `backdrop-filter` o un filtro SVG nuevo para el cliente lleva su regla `html.lite`.
- Todo elemento interactivo lleva `data-testid`.
- La sección de Eventos (`/eventos`, la tarjeta del inicio y su copy) se retiró de la app el 2026-11-29 por decisión de Santiago. No se vuelve a agregar sin que él lo pida.
- Los módulos compartidos por el alias `@` (`src/data/program.ts`, `src/data/menu.*`, `src/i18n/strings.ts`, `src/format.ts`) alimentan las dos apps. Después de cualquier cambio se corre `npx tsc --noEmit` en `web/` y en la raíz.
- `EXPO_PUBLIC_ODOO_URL` nunca apunta a producción. `productionBlocked()` también rige en la web: Vite inyecta esa variable con `define`.
- La carta (modo `menu`) se publica en Cloudflare Pages como hasta ahora. El programa de lealtad (modo `full` + `api/`) se publica solo en AWS, con `infra/deploy.sh`, y lo corre Santiago: un agente no despliega ni toca la cuenta de AWS por su cuenta.
- Excepción de pruebas (2026-12-02, pedido de Santiago): un MVP de lealtad corre en Cloudflare (Worker y contenedor `brujula-mvp` en Cloudflare + PostgreSQL en Railway, con `DATABASE_SSL=verify-ca` y la CA fijada). Todo vive en `cloudflare/` y su README. Ahí el servidor corre en modo producción: sin proveedores de prueba. El Worker `brujula` que ya existía en la cuenta no es de este repo y no se toca.

## App para iPhone y Android (`mobile/`)

- Es un envoltorio Expo (SDK 57) alrededor de la app web: las pantallas, la copia y las reglas viven en `web/` y `src/`, nunca se duplican en `mobile/`. Lo nativo (push, Apple Wallet, Atrás de Android, enlaces externos) habla con la web por el puente tipado de `src/contract/native.ts` (lado web: `web/src/native/`).
- `mobile/ios` y `mobile/android` se generan con `expo prebuild`: no se editan ni se commitean; lo nativo se configura en `mobile/app.config.ts`.
- Proyecto EAS `@libertario-coffee-roasters/libertariocoffee`. Compilar o subir a las tiendas lo decide Santiago.
- Después de cualquier cambio en `mobile/`: `npx tsc --noEmit` y `npx expo-doctor` ahí.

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
- La puerta del cliente (29-dic) es solo el código de seis dígitos que Twilio Verify manda al celular (`api/src/otp/`, `LOGIN_CODE_PROVIDER=twilio` con `TWILIO_VERIFY_SERVICE_SID`, `TWILIO_API_KEY_SID` y `TWILIO_API_KEY_SECRET`; nunca el auth token). No hay contraseña ni cédula en la puerta, ni reinicio de contraseña para clientes (tampoco en la barra: `counter.passwordReset` y `me.changePassword` se quitaron el 29-dic); el personal sigue con usuario y contraseña. El código nunca se escribe en un log ni en la auditoría. La cédula se adjunta a la cuenta la primera vez que el encargado la ve en la barra. Cambiar de celular exige una sesión fresca (`PHONE_CHANGE_FRESH_MINUTES`): recién abierta o reconfirmada con un código al número actual (`me.reauthCodeRequest`, `me.reauth`); si no, `403 reauth_required`. Por ahora `OTP_ALLOWED_COUNTRIES=CO` y `OTP_DAILY_LIMIT=50` (decisión de Santiago, 29-dic); Turnstile queda para después.
- Segunda puerta (29-dic, pedido de Santiago; **apagada por ahora**, hasta que Libertario tenga dominio propio para enviar correo: `LOGIN_CODE_EMAIL` sin poner, y con la puerta cerrada la app no ofrece el correo en el inicio, en la bienvenida ni en Ajustes salvo para quitar uno guardado): con `LOGIN_CODE_EMAIL=on` el cliente también entra con un código al correo que su cuenta ya verificó (canal `email` de Twilio Verify, que exige la integración con SendGrid configurada en el servicio de Verify). La cuenta se crea solo con el celular: un correo que nadie verificó responde `unknown_email` y no crea nada. Agregar o cambiar el correo exige un código a ese correo (`me.emailCodeRequest` y luego `me.addContact` con `code`) y la misma sesión fresca que el celular; un correo verificado pertenece a una sola cuenta (`409 email_taken`). El consentimiento `marketing_whatsapp` se deshabilitó en la app el 29-dic por decisión de Santiago (sigue en el contrato y en la base; no se muestra en registro ni en Ajustes). No se vuelve a mostrar sin que él lo pida.
- El nivel 2 de verificación tiene dos caminos: el proveedor (biométrico, opcional, con su consentimiento `biometrics`; `api/src/identity/`) o en persona en la tienda con la cédula física (`counter.identityInPerson`, encargado o admin). Ninguno se quita sin el otro (Decreto 1377, art. 6).
- Después de cualquier cambio: `npx tsc --noEmit` en `api/`, en `web/` y en la raíz, y `npx vitest run` en `api/` y en `web/`.
- La copia para el personal (barra y panel) vive en `web/src/staff/i18n/es.ts`; la del cliente sigue en `src/i18n/strings.ts`.
- El saldo prepagado (billetera, esquema 9) es en pesos y solo se mueve con una fila de `wallet_ledger` (libro de solo agregar; una recarga acredita una sola vez). La pasarela vive detrás de `api/src/payments` (`PAYMENTS_PROVIDER`: vacío, `sandbox` solo en desarrollo, `wompi`); ningún dato de tarjeta toca el servidor y el documento y el correo del pagador de PSE no se guardan (solo tipo y últimos cuatro). Las llaves `WOMPI_*` viven solo en `api/.env` o Secrets Manager.
- La tarjeta en Apple Wallet y Google Wallet (esquema 10) vive en `api/src/passes/` (su README tiene la lista de pasos y las variables `WALLET_CARD_CODE_SECRET`, `APPLE_*`, `GOOGLE_WALLET_*`) y en `api/src/modules/passes/`. Certificados y llaves solo en `api/.env` o Secrets Manager; las pruebas los generan en memoria y nunca se commitean.
- Las imágenes de los pases (la franja de Apple y el «hero» de Google: la parte baja del frente de la tarjeta; y el logo de cada tarjeta para la fila de arriba del pase) son fotos de la tarjeta de la web, no dibujos: las toma `api/scripts/wallet-strips.mjs` (con `web/` en `npm run dev`) y viven en `api/src/passes/strips/` y `api/src/passes/apple-model/logo*`. Después de cambiar el aspecto de la tarjeta se vuelve a correr el script y se commitean las imágenes; no se editan a mano.
- El código de la tarjeta (`BRJ1.`, estático) solo identifica y suma en la barra: nunca acuña un `presenceRef` ni canjea (`403 card_code_not_for_redeem`). Canjear exige el QR rotativo de la app (`LBT1.`). Revocarlo es subir `wallet_passes.code_version` (`revokeCardCode`); un reinicio de clave en la barra lo hace solo. Las actualizaciones de los pases salen después del commit (cola `change_seq`, `api/src/passes/updater.ts`), nunca dentro de la transacción del dinero.
- La llave de Anthropic (`ANTHROPIC_API_KEY`) vive solo en el entorno del servidor (`api/.env` en local, Secrets Manager en AWS): nunca en el repo, en un log ni en el paquete del navegador, y solo `api/src/ai/` habla con Anthropic. El modelo nunca recibe nombre, cédula, contactos, notas de pedidos ni comentarios sin pasar por `scrubComment`; los perfiles se calculan solo con el permiso `personalisation`.
