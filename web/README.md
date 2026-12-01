# Libertario loyalty, web (PWA)

La app web de la casa Libertario: Brújula (cerezas, Bitácora de sellos, niveles), el saldo, el código de mostrador y la carta. Es una PWA instalable (Vite 7 + React 19 + TypeScript, `motion` v12, `react-router` v7, `vite-plugin-pwa`) pensada para el teléfono. En una tableta (720 a 1023 px) se enmarca como un teléfono de 430 px; en un monitor (desde 1024 px) usa un lienzo ancho: las pantallas de texto se leen en una columna de 760 px y la carta se lee como una hoja centrada de 600 px.

Comparte con la app Expo de la raíz las reglas del programa, la carta y los textos. El alias `@` apunta a la raíz del repositorio: `@/src/data/program` (cerezas, sellos, niveles, carta de canje, casas, `productionBlocked()`), `@/src/data/menu` (carta base), `@/src/i18n/strings` (español) y `@/src/format`. Esos módulos están incluidos en el `tsconfig.json` de `web/` y en `server.fs.allow` de Vite. También comparte con la API (`api/`) el contrato (`@/src/contract`) y las reglas (`@/src/data/rules`). No cobra y no llama a Odoo. El modo `menu` se publica en Cloudflare Pages; el modo `full` con la API se publica solo en AWS, con `infra/deploy.sh`, y lo corre Santiago.

## Cómo correr

```bash
cd web
npm install
npm run dev        # http://localhost:5173, con --host para abrirla desde el celular en la misma red
npm run build      # tsc --noEmit + vite build, deja dist/
npm run preview    # sirve dist/ en http://localhost:4173, con service worker
npm run typecheck  # solo tsc --noEmit
```

## Brújula contra la API local (dos terminales)

Desde el 2026-11-27 la cuenta de Brújula vive en un servidor (`api/`, ver `api/README.md`). En desarrollo Vite reenvía todo `/api` a la API local, así el navegador ve un solo origen, igual que en AWS (cookie de sesión `HttpOnly`, sin CORS).

```bash
# Terminal 1, desde la raíz: base de datos y API en http://127.0.0.1:8787
docker compose up -d db
cd api && npm install && cp -n .env.example .env
npm run migrate && npm run seed && npm run dev

# Terminal 2: la app en http://localhost:5173
cd web && npm install && npm run dev
```

- Abre `http://localhost:5173` (con `localhost`, no con `127.0.0.1` ni con la IP de la red: la API solo acepta cambios que vengan de los orígenes de `PUBLIC_ORIGIN` y `ALLOWED_ORIGINS` en `api/.env`). Para usar otro puerto, agrégalo ahí.
- Esta rama corre en modo `full` (`VITE_APP_MODE=full` en `web/.env`): sin él no existen `/barra`, `/admin`, `/login` ni `/reset`.
- Barra: `http://localhost:5173/barra`. Panel: `http://localhost:5173/admin`. `npm run seed` deja estas entradas; las contraseñas no se escriben en ningún lado, se leen de `api/.env`:

  | Usuario | Dónde entra | Contraseña |
  | --- | --- | --- |
  | `admin` | `/admin` | el valor de `SEED_ADMIN_PASSWORD` |
  | `encargado` | `/barra`, Calle 93 o Zona G (elige al entrar) | el valor de `SEED_LEAD_PASSWORD` |
  | `cajero` | `/barra`, Calle 93 | el valor de `SEED_CASHIER_PASSWORD` |

  Para registrarse como cliente en `/signup`, el código de invitación `EQUIPO`. Si una contraseña ya no abre (se cambió desde la página): `cd api && npm run seed -- --reset-passwords`.
- `API_PROXY_TARGET=http://127.0.0.1:9000 npm run dev` apunta el reenvío a otra API (también sirve en `web/.env.local`).
- Si la API no está corriendo, la app sigue abriendo: `/api/where` lo responde Vite (el sustituto de siempre, con `VITE_DEV_CITY`) y el resto de `/api` contesta `503 unavailable` con la forma de error de la API. La app lo muestra como «sin conexión con la casa» y usa los interruptores por defecto (`FLAG_DEFAULTS`).
- El modo carta (`VITE_APP_MODE=menu npm run dev`) no llama a `/api/v1` nunca.
- `npm run preview` (el `dist/` con service worker) también reenvía `/api`.

## Rutas

| Ruta | Qué es | Quién entra |
| --- | --- | --- |
| `/` | El tueste de entrada | Cualquiera |
| `/welcome`, `/signup` | Bienvenida y registro con código de invitación | Cualquiera |
| `/login` | Entrar con cédula y contraseña | Cualquiera |
| `/reset` | Contraseña nueva con el código de ocho caracteres que da el encargado en la barra | Cualquiera |
| `/home`, `/wallet` | La casa del miembro y el saldo | Con cuenta |
| `/menu`, `/item/:id`, `/table`, `/settings` | Carta, producto, mesa, ajustes | Cualquiera |
| `/tarjeta` | «Tu tarjeta» (esquema 7): la tarjeta grande (se voltea), cuánto falta para la siguiente, las cuatro en miniatura, la gráfica de 6 meses con «Ver tabla», lo que da cada una (los secretos llegan bloqueados del servidor), cómo se baja y preguntas. Se entra desde Home (la línea bajo las acciones) y Ajustes. `/dev/tarjetas` solo existe en desarrollo: las cuatro caras lado a lado | Con cuenta |
| `/gustos` | «Déjanos conocerte»: siete preguntas con fotos de la carta; el permiso `personalisation` primero si falta. Se entra desde Ajustes («Personaliza tu Brújula»), el banner de Home y la hoja que aparece de vez en cuando (`core/taste-prompt.ts`) | Con cuenta, con el interruptor `taste_questions` |
| `/barra/*` | Página de barra: leer el QR o escribir la cédula, buscar por nombre o correo (solo abre el lector), registrar la compra, entregar el canje que el cliente apartó, canjear en la barra leyendo el QR para canjear, «Hoy» con compras y canjes, anular un canje del día (encargado o admin), cédula vista y código de contraseña (encargado) | Personal con sesión: cajero, encargado o admin, con sede elegida |
| `/admin/*` | Panel: abre en Resumen; Clientes (y la ficha `clientes/:id`, con «Recomendaciones con IA» y «Recalcular ahora»), Fidelidad, Cerezas y canjes, Sedes, Demografía, Recargas («En construcción»), Operación (con «Comentarios para atender»), Insights (esquema 6: lo más pedido, visto y buscado, sentimiento, temas, alertas y uso de IA; solo totales, grupos de menos de 5 ocultos) y Gestión (`gestion/`: equipo, invitaciones, interruptores, sedes, políticas, premios, auditoría, campañas). Operación e Insights llevan el número de alertas sin atender | Personal con sesión: solo admin |

- En modo `menu` solo existen `/` (la carta) e `/item/:id`.
- `/barra` y `/admin` son trozos aparte del paquete (`React.lazy`): se descargan al abrirlos, el service worker no los guarda en el teléfono de un cliente (`assets/staff-*`) y no montan la barra inferior ni el estado de la cuenta del miembro. Quién entra a cada una sale de `ROUTES` en `src/contract/api.ts` (`web/src/staff/core/access.ts`); el servidor lo vuelve a exigir en cada llamada.
- Antes de la página, la puerta (`web/src/staff/gate.tsx`) resuelve, en este orden: entrar con usuario y contraseña (o crear la primera contraseña con el código de ingreso), cambiar la contraseña si el servidor lo exige, que el rol alcance, y elegir la sede (solo en `/barra`).

## «¿Cómo estuvo?» y recomendaciones con IA (esquema 6)

- Después de un pedido entregado o una compra registrada, Home ofrece una hoja tranquila (`screens/feedback-sheet.tsx`): de 1 a 5 estrellas, un comentario opcional de hasta 280 caracteres y «Ahora no». Dice quién lo lee («Lo lee el equipo para mejorar; un sistema automático nos ayuda a ordenarlo»). La regla de frecuencia es pura y probada (`core/feedback-prompt.ts`): con el interruptor `feedback`, como mucho una vez por visita (tres horas), cada pedido o compra una sola vez, nunca encima de otra hoja ni justo después de registrarse. La memoria va en `localStorage` por miembro y no se envía.
- «Para ti» muestra primero las recomendaciones del perfil de IA cuando el servidor las manda (`source: "ai"`, la razón en `note`, solo en español; en inglés se ve «For you»), y «¿Por qué veo esto?» dice que se hicieron con ayuda de un sistema automático y qué recibe y qué no.
- La barra (`/barra/mas`, encargado) lista los comentarios para atender de su sede y los marca atendidos.

## Cliente de la API, interruptores y versión

- `src/core/api.ts`: el único cliente. `createApi({ fetch, clock, newKey, clientVersion })` devuelve `call(idDeRuta, { params, query, body, idempotencyKey })`, con los tipos de `Endpoints` y la ruta de `ROUTES`. Nunca lanza: responde `{ ok: true, data }` o `{ ok: false, error: { code, status, fields, retryAfter, details, requestId } }`. Lo que el servidor no alcanzó a decir llega con códigos propios: `network`, `timeout`, `aborted`, `bad_response`, `unknown`. Es puro (no toca `window`); la instancia del navegador es `api`, en `src/state/config.tsx`.
- Cada petición lleva `credentials: "same-origin"` y `X-Client-Version`; las que cambian algo llevan `X-LBT-CSRF: 1`; `Content-Type: application/json` solo si hay cuerpo; `Idempotency-Key` en las rutas marcadas `idempotent` (los tipos la exigen ahí y la prohíben en las demás; se pide con `api.newKey()` cuando se abre el formulario).
- Textos de error: `errorText(copy.errors, error)` para el cliente (sección `errors` de `src/i18n/strings.ts`) y `staffErrorText(error)` para la barra y el panel (`src/staff/i18n/errors.ts`).
- `src/state/config.tsx`: `ConfigProvider` pide `GET /api/v1/config` una vez al abrir. `useConfig()` da `status` (`loading`, `ready`, `fallback`, `off`), `flags`, `maintenance`, `outdated`, `policy`, `stores` y `signup`; `useFlag("redeem")` da un interruptor. Si el servidor no responde usa `FLAG_DEFAULTS` y sigue preguntando. No se monta en modo `menu` (ahí `useConfig()` responde `off`).
- El build y las pruebas no dependen del `tsconfig.json` de Expo: `vite.config.ts` y `vitest.config.ts` le pasan a esbuild las mismas opciones de compilación (`esbuild.tsconfigRaw`, en `esbuild-tsconfig.ts`), así que `vite build` y `vitest` compilan los módulos compartidos de `../src` sin `npm install` en la raíz.
- Número de build: Vite lo escribe al compilar (`__CLIENT_VERSION__`; `src/core/client-version.ts`): `CLIENT_VERSION=<entero>` si el despliegue lo nombra y, si no, los minutos desde 1970, así un build posterior siempre lleva un número mayor. Queda también en `dist/version.json`. Si el servidor sube `MIN_CLIENT_VERSION` por encima, la app muestra «Hay una versión nueva», le pide al service worker que busque el build nuevo y se recarga.
- Mantenimiento (`flags.maintenance`): el miembro ve un aviso a pantalla completa que puede cerrar para seguir mirando (leer sigue funcionando; el servidor rechaza todo cambio); en `/barra` y `/admin` es una franja bajo la cabecera, porque el admin tiene que poder entrar a apagarlo.

## De quién es cada carpeta (MVP de Brújula)

| Carpeta o archivo | Dueño |
| --- | --- |
| `src/core/api.ts`, `src/core/client-version.ts`, `src/state/config.tsx`, `src/app.tsx`, `src/main.tsx`, `vite.config.ts`, `src/vite-env.d.ts` | Base. Un cambio aquí se pide, no se hace desde otro frente |
| `src/staff/session.tsx`, `sign-in.tsx`, `shell.tsx`, `gate.tsx`, `staff.css`, `core/access.ts`, `ui/field.tsx`, `i18n/es.ts`, `i18n/common.ts`, `i18n/errors.ts` | Base |
| `src/staff/barra/**`, `src/staff/i18n/barra.ts` | Barra (`entry.tsx` es lo que carga `/barra`; conserva el `export default`) |
| `src/admin/**`, `src/staff/i18n/admin.ts` | Panel (`entry.tsx` es lo que carga `/admin`; conserva el `export default`) |
| `src/state/account.tsx`, `src/core/account.ts`, `src/screens/**` (incluidas `login.tsx` y `reset.tsx`), `src/i18n/en.ts`, `../src/i18n/strings.ts` | App del miembro |
| `../src/contract/**`, `../src/data/rules.ts` | El contrato y las reglas: fijos; un cambio empieza ahí y lo hace quien lleva la API |

## Mapa de carpetas

- `src/core/`: lógica pura, sin React. `account.ts` (la cuenta como reducer, con reloj y azar inyectados), `catalog.ts` y `cities.ts` (catálogo por ciudad), `market.ts` (país, moneda, idioma, visita por QR), `courtesy.ts` (cortesías al llegar: primera vez en la sede, segunda visita, cumpleaños), `stores.ts` (coordenadas de las casas y distancia), `google.ts` (Google Identity), `storage.ts` (puerto clave-valor), `haptics.ts`, `photos.ts`, `visuals.ts`.
- `src/state/`: providers. `LocaleProvider` (en `i18n/`) se monta en `main.tsx`; `ConfigProvider` (solo en modo `full`), y dentro, alrededor de las pantallas del miembro, `CatalogProvider`, `AccountProvider` y `PresenceProvider`, se montan en `app.tsx` en ese orden. Las áreas del personal no montan los tres últimos.
- `src/staff/`: lo que comparten la barra y el panel: la sesión del personal (`session.tsx`), las pantallas de entrada (`sign-in.tsx`), la puerta (`gate.tsx`), el marco (`shell.tsx`: dónde estás, la sede, quién entró, salir) y los textos (`i18n/`). `staff/barra/` es la página de barra.
- `src/admin/`: el panel administrativo.
- `src/ui/`: componentes Liquid Glass. `Glass`, `Press`, `Screen`, `Sheet`, `TabBar`, `Toast`, `Counter`, `QR`, `Ring`, `Stamps`.
- `src/motion/`: animaciones de café en SVG con `motion`. `Roast` (el tueste, al abrir), `Brew` (V60), `Espresso`, `Liquid`, `Beans`, `Steam`, `Celebrate`.
- `src/sheets/`: la carta minimal (`minimal.tsx` + `minimal.css`; `src/menu/` solo guarda `order-actions.tsx`): portada a pantalla completa con el tueste vivo y «Iniciar»; luego el índice en tarjetas y un capítulo por hoja, con su foto viva, el título en la serif de la casa y una lista tranquila de productos agrupados por tamaño o blend (`core/lines.ts`) con precio desde y, en modo `full`, las cerezas. Mismo esqueleto que la carta de Chile de la rama `menuChile`, en la tipografía y los colores de Libertario Colombia.
- `src/book/`: el motor de pasar página (`Book`). Una hoja a la vez, se arrastra con el pulgar, se toca cerca del borde o se usan las flechas del teclado. `pages.tsx` conserva el libro anterior.
- `src/screens/`: `opening`, `landing`, `signup`, `login`, `reset`, `home`, `menu`, `item`, `order`, `settings`, `store-picker`, `wallet`.
- `src/i18n/`: `LocaleProvider`, `useLocale()`, `useCopy()` y `en.ts`.
- `src/styles/`: `tokens.css`, `base.css` (marco de teléfono en tableta, lienzo ancho en escritorio, keyframes `drift`/`burst` para los SVG), `glass.css`.
- `public/`: favicon, iconos del manifest y fotos de la carta.

Las rutas están en la tabla de arriba.

## Parámetros de URL

| Parámetro | Ejemplo | Qué hace |
| --- | --- | --- |
| `sede` y `mesa` | `/?sede=zona-g&mesa=4` | Es lo que imprime el QR de una mesa. La landing muestra la casa y la mesa; la visita se guarda en `sessionStorage` (`libertario-visit`) mientras dure la sesión. |
| `ciudad` | `/?ciudad=cartagena` | Elige el catálogo: `bogota`, `medellin` o `cartagena`. |
| `pais` | `/?pais=CL` | Elige el mercado: `CO` o `CL`. |
| `lang` | `/?lang=en` | Elige el idioma: `es` o `en`. |

Casas: `zona-g`, `calle-93`, `calle-85`, `usaquen`.

## Mercado, idioma y ciudad

Los tres siguen el mismo orden: parámetro de URL, luego lo que se eligió antes, luego una señal del teléfono, luego el valor por defecto. Lo que llega por URL se recuerda.

- Mercado (`core/market.ts`): `?pais`, `localStorage` (`libertario-market-v1`), región de `navigator.language` o zona horaria (`America/Santiago` y `America/Punta_Arenas` dan `CL`), y por defecto `CO`. Un mercado define país, moneda, `locale`, prefijo y patrón de teléfono, patrón de documento y ley de datos. Chile está configurado pero `live: false`: su carta y sus casas llegan con la compañía chilena.
- Idioma: `?lang`, `localStorage` (`libertario-lang-v1`), `navigator.language` que empiece por `en`, y por defecto `es`. El español de la raíz es la base; `en.ts` es un override parcial y el español llena lo que falte.
- Ciudad (`state/catalog.tsx` + `core/geo.ts`): la fuente con más rango gana. Orden: elección del usuario en Ajustes o `?ciudad` del QR → GPS (cuando el invitado activa la ubicación, el centro de ciudad más cercano dentro de 60 km) → IP resuelta en el borde (`GET /api/where`, sin pedir permiso y en cualquier navegador; la implementa `functions/api/where.ts` como Cloudflare Pages Function leyendo `request.cf.city`; en Vercel serían las cabeceras `x-vercel-ip-*`) → por defecto `bogota`. En desarrollo, Vite responde `/api/where` con lo que diga `VITE_DEV_CITY` (por ejemplo `VITE_DEV_CITY=Cartagena npm run dev`). Se guarda en `localStorage` (`libertario-city-v1`) junto con su fuente. Bogotá y Medellín comparten la carta base; Cartagena es la base con precios, ocultos y platos propios (`core/cities.ts`), sacados del PDF `menu_ctg_2026.pdf`.

Los tres se cambian en Ajustes (`/settings`). `useLocale()` entrega `copy`, `market`, `money()` y `date()`.

## Cortesías al llegar

`PresenceProvider` (`state/presence.tsx`) junta geolocalización, cortesía y simulación. Brújula no tiene cuentas regresivas ni descuentos: lo que aparece al entrar es algo de la casa, con motivo, y se activa cuando el invitado quiera.

- `core/stores.ts` tiene las coordenadas de las cuatro casas y la distancia haversine. `nearestStore()` devuelve la más cercana y si se está dentro del radio: `PROMO_RADIUS_METERS = 150`.
- Al entrar en el radio con cuenta, `courtesyFor()` (`core/courtesy.ts`) decide si hay algo para ese invitado, en este orden: cumpleaños (el día y los 15 siguientes), segunda visita, primera vez en esa sede. Sin reloj. Nada se ofrece dos veces: los ids activados o cerrados quedan en `seen`.
- Entrar también mueve el libro a esa casa (`chooseStore`). Activar la cortesía despacha `claimCourtesy` al reducer, que la escribe en el libro a cero cerezas; cerrarla la guarda como vista. Se persiste en `libertario-courtesy-v1`.
## Google sign-in

1. Copiar `.env.example` a `.env.local` y poner `VITE_GOOGLE_CLIENT_ID` con un cliente OAuth de tipo "Web application" del proyecto Google Cloud de Libertario.
2. En "Authorized JavaScript origins" del cliente: `http://localhost:5173` y el origen final de la app.
3. Sin la variable el botón no se muestra y el registro sigue por correo.

El script de Google Identity Services se carga bajo demanda (`core/google.ts`). El ID token se decodifica en el teléfono solo para prellenar nombre, correo y foto. No se verifica la firma: cuando exista backend, él debe validar el token antes de confiar en el perfil.

## Qué es simulado

> Esta sección describe la demo que guardaba la cuenta en el teléfono. Deja de ser cierta, punto por punto, a medida que la cuenta pasa a la API (`src/state/account.tsx`); quien cambie un punto lo corrige aquí.

- Pedidos: `postOrder` genera un código `P-XXXX` en el teléfono, cierra la compra y suma cerezas y sellos en el reducer local; con `payWith: "balance"` descuenta del saldo y cada pieza suma el doble. Nada llega a un POS.
- Pago: el pedido se paga en caja, como dice `docs/loyalty-proposal.md`. El saldo prepago (`/wallet`, `screens/wallet.tsx`) tiene una recarga por PSE **simulada**: no llama a ningún banco ni cobra; el flujo real va por un proveedor PSE (Wompi o PayU) desde un backend. El código de mesa no es un pago.
- Odoo: no se llama nunca. Saldo, cerezas, Bitácora, código de mostrador y libro viven en `localStorage` bajo `libertario-home-v1`, la misma clave y forma base que la app Expo.
- Guard de producción: `productionBlocked()` lee `process.env.EXPO_PUBLIC_ODOO_URL`, que Vite inyecta con `define` desde el entorno de build. Si contiene `libertariocoffee.odoo.com`, la app muestra el aviso y no arranca.

## PWA y offline

- `vite-plugin-pwa` con `registerType: "autoUpdate"`; `main.tsx` llama `registerSW({ immediate: true })`.
- Manifest: `standalone`, `portrait`, iconos 192, 512 y maskable. `index.html` trae las metas de Apple para pantalla completa.
- Workbox precachea `js`, `css`, `html`, `png`, `jpg` y `woff2`, con `navigateFallback: /index.html`, así que las rutas internas abren sin red. `/api` queda fuera: `navigateFallbackDenylist` impide que el service worker conteste una ruta de la API con la app, y las cachés en tiempo de ejecución solo toman fotos y fuentes, así que nada de `/api` se guarda. Los trozos de la barra y del panel tampoco se precachean: su JavaScript y su CSS salen con el prefijo `assets/staff-` (`chunkFileNames` y `assetFileNames` en `vite.config.ts`) y `globIgnores` los deja fuera.
- En `npm run dev` el service worker está apagado (`devOptions.enabled: false`). Para probarlo: `npm run build && npm run preview`.
- Sin red el invitado ve su cuenta, el código, el libro y la carta con las fotos ya cacheadas. Google sign-in y la geolocalización necesitan red y permisos.

## Camino a React Native

- `core/` e `i18n/` no dependen de plataforma. Las excepciones son los adaptadores: `storage.ts` define `KeyValueStore` (en web, `localStorage`; en nativo, `AsyncStorage` con la misma forma) y `market.ts` lee `window.location` y `localStorage` (en nativo, `Linking` y `AsyncStorage`). `google.ts` es el adaptador web de GIS; en nativo se cambia por `expo-auth-session`.
- `state/` son providers de React y se portan casi tal cual. `presence.tsx` usa `navigator.geolocation` y `Notification`; en nativo, `expo-location` y `expo-notifications`.
- `ui/` y `motion/` son la capa web: DOM, CSS, SVG animado con `motion`. Se reescriben con React Native y Reanimated o Skia. `book/` usa pointer events y CSS 3D; en nativo, gesture-handler y Reanimated.
- La clave de almacenamiento es la misma que la de la app Expo, así que un teléfono que instale el binario nativo encuentra su cuenta.

## Fotos vivas, video y marca

- `web/public/brand/`: logotipo blanco y azul, isotipo. `web/public/products/`: bolsas de café en PNG transparente bajadas de la tienda Shopify (`/products.json`). `web/public/menu/`: fotos reales de la carta. `web/public/video/`: clips cortos del sitio (`beans` = granos tostándose, `cherries` = cerezas), en mp4 + webm con su póster.
- `motion/living-photo.tsx` dibuja una foto "viva": la cámara deriva, el marco se inclina con el giroscopio y encima van capas según la foto (`core/photos.ts`): vapor real (`steam`), condensación (`sweat`), burbujas (`fizz`) y líquido que cae (`pours`, con `motion/stream.tsx`: refracción del fondo, gotas, salpicadura, anillos y mancha húmeda que gira sobre el lecho). Las coordenadas se dan en porcentaje de la fotografía, no del marco, así que caen en el mismo sitio en una tarjeta o a pantalla completa. Si la foto ya muestra el chorro, `body: false` deja solo lo que pasa donde cae.
- Un `PhotoSpec` con `video` reproduce el clip en bucle (silencioso) sobre la foto, que queda de póster y de respaldo. Para usar el clip del V60 vertiendo del sitio: guardarlo como `web/public/video/v60.mp4` (y `.webm`), añadir `CLIPS.v60` en `core/photos.ts` y ponerlo en la portada del libro (`book/pages.tsx`).
- `motion/product.tsx`: la bolsa flota en 3D, se inclina con el dedo o el teléfono y un brillo cruza el empaque.
- La carta recuerda la página del libro, el filtro y el scroll de la lista al volver de un producto (`state/menu-memory.ts`). La primera vez, la esquina de la portada se levanta sola cada pocos segundos; deja de hacerlo al pasar la primera página.
- El índice son tarjetas por capítulo con su foto o sus bolsas. La cabecera de cristal lleva la ciudad, el contador de capítulo, el idioma y el botón de índice, con una línea de progreso; las hojas tienen el lomo sombreado de un libro abierto.

## Modos y ramas

La app lee `VITE_APP_MODE` de `web/.env` (`core/mode.ts`):

- `menu`: solo la carta. El QR o el enlace abren el libro en `/` (con `?sede=`, `?mesa=`, `?ciudad=`, `?lang=`), la ficha de cada producto se abre y se vuelve; no hay barra inferior, cuenta, pedido ni saldo. Es lo que se lanza primero.
- `full`: todo: arranque, registro, Casa, cortesías al llegar, pedido, saldo y ajustes.

Las ramas solo se diferencian en ese archivo: `main` lleva `VITE_APP_MODE=menu` y `loyalty` lleva `VITE_APP_MODE=full`. El código es el mismo, así que para liberar el resto basta con hacer merge de `loyalty` en `main` y cambiar el valor (o dejar `full`). Para probar el otro modo sin tocar el archivo: `VITE_APP_MODE=menu npm run dev`.

## Carta en inglés

Con el idioma en inglés (`?lang=en`, el selector ES/EN o Ajustes) toda la carta cambia: categorías, nombres, descripciones y maridajes salen de `web/src/i18n/menu-en.ts` (tomados de las cartas impresas bilingües donde existen). Lo que no tenga traducción queda en español.

## Ciudad y QR

El catálogo se elige así, de mayor a menor prioridad: el QR o el enlace (`?ciudad=cartagena` o `?sede=getsemani`; las sedes se mapean a ciudad en `state/catalog.tsx`), lo que el invitado eligió en Ajustes, el GPS si lo activó, la ciudad por IP que resuelve Cloudflare en `/api/where`, y por defecto Bogotá. La IP acierta la ciudad casi siempre en WiFi y a veces falla en datos móviles (los operadores suelen salir por Bogotá), por eso el QR de cada sede lleva su ciudad. Los códigos están en `docs/qr/` (PNG y SVG): `carta` (detecta sola), `carta-bogota`, `carta-medellin`, `carta-cartagena`.

## Despliegue (Cloudflare Pages)

Proyecto `libertario-carta` en la cuenta de Cloudflare de lidertransformacion@libertariocoffee.com, URL `https://libertario-carta.pages.dev`. Se publica lo que hay en `main` (modo `menu`):

```bash
git checkout main
cd web && npm ci && npm run build
npx wrangler pages deploy dist --project-name libertario-carta --branch main
```

`public/_redirects` manda toda ruta al `index.html` (SPA) y `functions/api/where.ts` se despliega como Pages Function. Wrangler está instalado como dependencia de desarrollo y usa la sesión de `wrangler login` del equipo.

## Safari e iOS

- El ajuste "Reducir movimiento" del sistema **no** apaga los clips, los efectos ni el paso de página (`motion/prefs.ts`, `MOTION_ALWAYS = true`); solo desactiva la inclinación por giroscopio. Antes sí lo apagaba todo y en iPhone con ese ajuste la carta se veía estática.
- El clip de la portada va silenciado a nivel del elemento (`muted` como atributo, no solo como propiedad de React), con `playsinline`; si iOS lo bloquea por bajo consumo, arranca al primer toque.
- iOS 13+ solo comparte el giroscopio tras un toque: `requestTiltPermission()` se pide en el primer `pointerdown`.
- La refracción del cristal (`backdrop-filter: url(#…)`) es solo Chromium; Safari muestra el desenfoque y el borde.
- Se prueba con WebKit real: `npx playwright install webkit` y los scripts de recorrido con `webkit.launch()`; con `reducedMotion: "reduce"` en el contexto se emula el ajuste del iPhone.

## Pruebas

```bash
npm test          # Vitest sobre src/**/*.test.ts (reducer, cortesías, reglas, catálogo, el cliente de la API, los permisos del personal)
npm run typecheck
```

## Pendientes

- Publicar en Cloudflare Pages (o Vercel) para que `/api/where` resuelva la ciudad por IP; en local siempre devuelve lo de `VITE_DEV_CITY`.

- Backend contra la base de prueba de Odoo: saldo en `loyalty.card`, acumulación y canje en el pedido POS.
- Cliente de Google real en `.env.local` y verificación del ID token en el servidor.
- Push notifications. Hoy solo hay `Notification` local con la pestaña en segundo plano.
- Carta y casas de Chile.
- Confirmar con operaciones las coordenadas de Zona G, Calle 93 y Usaquén.
