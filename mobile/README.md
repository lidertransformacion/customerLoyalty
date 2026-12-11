# Brújula para iPhone y Android (`mobile/`)

La app nativa es un envoltorio Expo (SDK 57) alrededor de la app web de `web/`, la misma que sirve la API. Cuentas, permisos, datos, reglas y pantallas son los de la web: una sola fuente de verdad, sin copia de lógica.

Lo nativo que suma:

| Función | Dónde | Notas |
|---|---|---|
| Notificaciones push | `src/push.ts`, `expo-notifications` | El permiso se pide en contexto (recibo de un pedido). La web registra el token con su sesión (`push.register`); el servidor envía con `PUSH_PROVIDER=expo`. |
| Abrir desde una notificación | `src/Shell.tsx` | `data.path` abre esa página por el router de la web; con la app cerrada carga esa ruta. |
| Apple Wallet | `modules/wallet-pass` (módulo local en Swift) | La web baja el `.pkpass` firmado con su cookie y la app muestra «Agregar a Apple Wallet». |
| Google Wallet | `src/links.ts` | El enlace de guardado (`pay.google.com`) abre la app de Wallet. |
| Ubicación | WebView `geolocationEnabled` + permisos de `expo-location` | La web pide la ubicación como siempre. |
| Cámara (barra) | `mediaCapturePermissionGrantType` | La barra lee el QR del cliente. |
| Botón Atrás de Android | `BackHandler` | Recorre el historial antes de cerrar la app. |
| Sin conexión | `src/Shell.tsx` | Pantalla de reintento; al volver al frente la web relee el servidor. |

El puente entre la app y la web está tipado en `src/contract/native.ts` (raíz del repo). La web lo usa desde `web/src/native/`.

## Desarrollo

```bash
cd mobile
npm ci
npx tsc --noEmit
npx expo-doctor
npx expo run:android            # emulador Android (necesita ANDROID_HOME y el AVD brujula-pixel)
npx expo run:ios                # simulador de iPhone (necesita Xcode 26.4+)
```

La dirección que abre la app sale de `EXPO_PUBLIC_APP_URL` (por defecto el MVP en Cloudflare). Para probar contra la web local en el emulador de Android:

```bash
EXPO_PUBLIC_APP_URL=http://10.0.2.2:5173 npx expo run:android
```

`ios/` y `android/` se generan (`npx expo prebuild`); no se editan a mano. Lo nativo se configura en `app.config.ts`.

## Compilar y entregar (EAS)

Proyecto de Expo: `@libertario-coffee-roasters/libertariocoffee` (id `5f32fc3b-a912-49ad-9100-275a7a6236a3`, en `app.config.ts`). Una sola vez por equipo: `eas login`.

```bash
npm run build:apk        # APK instalable para probar en Android
npm run build:aab        # AAB para Google Play
npm run build:ios-sim    # build para el simulador de iPhone
npm run build:ipa        # IPA firmado para TestFlight
npm run submit:ios       # sube el IPA a TestFlight
npm run submit:android   # sube el AAB al canal interno de Google Play
```

## Pruebas de extremo a extremo (Maestro)

```bash
maestro test e2e -e CEDULA=<cédula de prueba> -e PASSWORD=<clave de prueba>
```

Las capturas quedan en `e2e/evidence/` (no se commitean).

## Lo que falta de afuera

| Falta | Para qué | Dónde |
|---|---|---|
| Cuenta de Expo (`eas login`, `eas init`) | Compilar en la nube y el token de push | expo.dev |
| Apple Developer Program (con D-U-N-S) | TestFlight, push en iPhone (APNs), firmar el pase de Wallet | developer.apple.com |
| Google Play Console | Subir el AAB | play.google.com/console |
| Proyecto de Firebase (`google-services.json`) | Push en Android (FCM) | console.firebase.google.com; luego `eas credentials` |
| Cuenta emisora de Google Wallet | Emitir la tarjeta | pay.google.com/business/console |
| `PUSH_PROVIDER=expo` en el servidor | Que el servidor envíe | Secrets del Worker / Secrets Manager |
