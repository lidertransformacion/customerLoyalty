# Libertario loyalty, web (PWA)

La app web de la casa Libertario: puntos, tazas, código de mostrador y la carta. Es una PWA instalable (Vite 7 + React 19 + TypeScript, `motion` v12, `react-router` v7, `vite-plugin-pwa`) pensada para el teléfono. En una tableta (720 a 1023 px) se enmarca como un teléfono de 430 px; en un monitor (desde 1024 px) usa un lienzo ancho: las pantallas de texto se leen en una columna de 760 px y la carta se abre a doble página, como un libro.

Comparte con la app Expo de la raíz las reglas del programa, la carta y los textos. El alias `@` apunta a la raíz del repositorio: `@/src/data/program` (puntos, bonos, casas, `productionBlocked()`), `@/src/data/menu` (carta base), `@/src/i18n/strings` (español) y `@/src/format`. Esos módulos están incluidos en el `tsconfig.json` de `web/` y en `server.fs.allow` de Vite. Como la app Expo: no cobra ni llama a Odoo. Solo se publica la carta (modo `menu`): la de Colombia en Cloudflare Pages y la de Chile en AWS, ver «Despliegue».

## Cómo correr

```bash
cd web
npm install
npm run dev        # http://localhost:5173, con --host para abrirla desde el celular en la misma red
npm run build      # tsc --noEmit + vite build, deja dist/
npm run preview    # sirve dist/ en http://localhost:4173, con service worker
npm run typecheck  # solo tsc --noEmit
```

## Mapa de carpetas

- `src/core/`: lógica pura, sin React. `account.ts` (la cuenta como reducer, con reloj y azar inyectados), `catalog.ts` y `colombia.ts` (catálogo por ciudad: `colombia-menu.ts` para Bogotá y Medellín, `cartagena-menu.ts` para Cartagena, generados desde `scripts/data/*.csv`), `market.ts` (país, moneda, idioma, visita por QR), `promo.ts` (promo de llegada), `stores.ts` (coordenadas de las casas y distancia), `google.ts` (Google Identity), `storage.ts` (puerto clave-valor), `haptics.ts`, `photos.ts`, `visuals.ts`.
- `src/state/`: providers. `LocaleProvider` (en `i18n/`), `CatalogProvider`, `AccountProvider`, `PresenceProvider`. Se anidan en `main.tsx` en ese orden.
- `src/ui/`: componentes Liquid Glass. `Glass`, `Press`, `Screen`, `Sheet`, `TabBar`, `Toast`, `Counter`, `QR`, `Ring`, `Stamps`.
- `src/motion/`: animaciones de café en SVG con `motion`. `Roast` (el tueste, al abrir), `Brew` (V60), `Espresso`, `Liquid`, `Beans`, `Steam`, `Celebrate`.
- `src/book/`: el motor de pasar página de la carta (`Book`, `pages.tsx`). Una página en el teléfono, pliego doble en pantalla ancha; se arrastra con el pulgar, se toca cerca del borde o se usan las flechas del teclado.
- `src/screens/`: `opening`, `landing`, `signup`, `home`, `menu`, `item`, `order`, `settings`, `store-picker`.
- `src/i18n/`: `LocaleProvider`, `useLocale()`, `useCopy()` y `en.ts`.
- `src/styles/`: `tokens.css`, `base.css` (marco de teléfono en tableta, lienzo ancho en escritorio, keyframes `drift`/`burst` para los SVG), `glass.css`.
- `public/`: favicon, iconos del manifest y fotos de la carta.

Rutas: `/` (tueste), `/welcome`, `/signup`, `/home`, `/menu`, `/item/:id`, `/table`, `/settings`. `/home` exige cuenta; lo demás se puede mirar sin registrarse.

La carta colombiana abre en el selector de ciudad: en modo `menu` la raíz `/` muestra `/ciudades` hasta que el invitado elige una ciudad (un QR con `?ciudad=` o `?sede=` cuenta como elección y entra directo a la carta); la elección queda guardada y las visitas siguientes abren la carta. `/ciudades` también existe como ruta propia: el chorro de fondo, el logo y una tarjeta de vidrio por ciudad (Bogotá, Medellín, Cartagena) con el tamaño de su carta y un plato suyo flotando (`screens/cities.tsx`, datos puros en `core/cities.ts`): el filtrado LIBRE para Bogotá (recorte propio `co-card-bogota-v1`, hecho con `scripts/colombia-card-plate.py` a partir de la foto de estudio del Drive) y la portada del capítulo de bebidas de la casa para Medellín (Freedom Drinks) y Cartagena (bebidas de autor). Tocar una fija la ciudad como elección del invitado y abre la carta; en la carta, el logo con el nombre de la ciudad (portada e índice) vuelve a esa pantalla, donde la ciudad actual aparece marcada «Tu carta» y tocarla devuelve a la carta (no hay botón de volver aparte). Existe en los dos modos (`menu` y `full`). En el sitio de Odoo la página `/menu` es la plantilla `odoo/menu.xml` (Santiago la pega a mano en el editor HTML de la vista `website.menu`): conserva el encabezado del sitio, el botón de la encuesta y las tres tarjetas de ciudad, pero en vez de los PDF cada tarjeta lleva un botón azul «Ver la carta» que abre la carta embebida de su ciudad debajo del encabezado (Atrás vuelve a las tarjetas); en celular y tableta la carta llena la pantalla desde el inicio, sin encabezado ni pie, y ella misma ofrece elegir ciudad. `?ciudad=`, `?sede=` y `?lang=` del enlace pasan a la carta. Chile no pasa por ahí.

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
- Ciudad (`state/catalog.tsx` + `core/geo.ts`): la fuente con más rango gana. Orden: elección del usuario en Ajustes o `?ciudad` del QR → GPS (cuando el invitado activa la ubicación, el centro de ciudad más cercano dentro de 60 km) → IP resuelta en el borde (`GET /api/where`, sin pedir permiso y en cualquier navegador; la implementa `functions/api/where.ts` como Cloudflare Pages Function leyendo `request.cf.city`; en Vercel serían las cabeceras `x-vercel-ip-*`) → por defecto `bogota`. En desarrollo, Vite responde `/api/where` con lo que diga `VITE_DEV_CITY` (por ejemplo `VITE_DEV_CITY=Cartagena npm run dev`). Se guarda en `localStorage` (`libertario-city-v1`) junto con su fuente. Bogotá y Medellín comparten la carta nueva de 2026 (`scripts/data/menu-colombia-2026.csv`); Cartagena sirve su propia carta impresa (`scripts/data/menu-cartagena-2026.csv`, sacada del PDF `menu_ctg_2026.pdf`): otros precios y otros platos, con los mismos capítulos. `python3 scripts/colombia-menu.py` regenera las dos. Las fotos de Cartagena son las de su estudio (carpeta de Drive «menu-cartagena», 2048 px sobre blanco): se publican como `co-p-ctg-<slug>.webp` con el mismo flujo que `colombia-studio.py` (agregando al registro `colombia-studio.ts`, no reescribiéndolo) y la columna `foto_final` del CSV las apunta; un producto sin foto propia reutiliza la de Bogotá cuando es el mismo plato. Sus portadas de capítulo salen de esas fotos con `CITY=cartagena scripts/colombia-covers.py` (`co-cover-ctg-<capítulo>-v1.webp`, registro `cartagena-covers.ts`, `COVER_OF_CTG`): `coverOf(capítulo, ciudad)` las prefiere en Cartagena y cae a la de Bogotá cuando el capítulo no tiene una propia (filtrados, espresso frío, otras bebidas). `colombia-studio-effects.py` mide las dos listas de portadas. En Cartagena los cuatro chai y el matcha son un solo capítulo, «Chai y matcha» (categoría «Matcha y chai» en el CSV, capítulo `co-matcha` renombrado), y los capítulos siguen el orden de su libro (`order` en `MENUS` de `colombia-menu.py`: bebidas, Bowls, Tostadas, Sándwiches, Huevos, Pastelería, Parfait y granola, Postres, Galletas, Adiciones); la lista de aguas, sodas, infusiones, jugo, kombucha y cerveza es «Otras bebidas» (`co-other`).

Los tres se cambian en Ajustes (`/settings`). `useLocale()` entrega `copy`, `market`, `money()` y `date()`.

## Promo de llegada

`PresenceProvider` (`state/presence.tsx`) junta geolocalización, promo y simulación.

- Al tocar "permitir" se abre `navigator.geolocation.watchPosition` (baja precisión, `maximumAge` 20 s) y, si el navegador lo permite, se pide permiso de `Notification`. La decisión se recuerda en `libertario-presence-v1` y el watch se reanuda solo en la siguiente visita.
- `core/stores.ts` tiene las coordenadas de las cuatro casas y la distancia haversine. `nearestStore()` devuelve la más cercana y si se está dentro del radio: `PROMO_RADIUS_METERS = 150`.
- Al entrar en el radio con cuenta, `startPromo()` crea la promo con id `storeId:YYYY-MM-DD`: una promo por casa por día, aunque se salga y se vuelva. Dura `PROMO_MINUTES = 10`; la cuenta regresiva baja cada segundo en la tarjeta de Home. El tipo depende de la hora: `filterCroissant` antes de las 12, `doubleCup` de 12 a 14, `afternoon` desde las 14. Los puntos de cada una están en `PROMO_POINTS`.
- Entrar también mueve el libro a esa casa (`chooseStore`). Activar la promo despacha `claimPromo` al reducer; descartarla la cierra sin puntos. Se persiste en `libertario-promo-v1`.
- Si la pestaña está en segundo plano y el permiso fue concedido, se dispara una notificación local. No hay push.
- Para probar sin salir de la oficina: desde Home se abre la lista de casas (`store-picker.tsx`) y se toca "Simular que llego a …". `simulate(storeId)` reemplaza la posición real por la de la casa; "Dejar de simular" la devuelve.
- Calle 85 fue auditada contra Google (Carrera 13 #85-13). Zona G, Calle 93 y Usaquén están a nivel de manzana (`approximate: true`).

## Google sign-in

1. Copiar `.env.example` a `.env.local` y poner `VITE_GOOGLE_CLIENT_ID` con un cliente OAuth de tipo "Web application" del proyecto Google Cloud de Libertario.
2. En "Authorized JavaScript origins" del cliente: `http://localhost:5173` y el origen final de la app.
3. Sin la variable el botón no se muestra y el registro sigue por correo.

El script de Google Identity Services se carga bajo demanda (`core/google.ts`). El ID token se decodifica en el teléfono solo para prellenar nombre, correo y foto. No se verifica la firma: cuando exista backend, él debe validar el token antes de confiar en el perfil.

## Qué es simulado

- Pedidos: `postOrder` genera un código `P-XXXX` en el teléfono, cierra la compra y suma puntos y tazas en el reducer local. Nada llega a un POS.
- Pago: el pedido se paga en caja, como dice `docs/loyalty-proposal.md`. El saldo prepago (`/wallet`, `screens/wallet.tsx`) tiene una recarga por PSE **simulada**: no llama a ningún banco ni cobra; el flujo real va por un proveedor PSE (Wompi o PayU) desde un backend. El código de mesa no es un pago.
- Odoo: no se llama nunca. Saldo, tazas, código de mostrador y libro viven en `localStorage` bajo `libertario-home-v1`, la misma clave y forma base que la app Expo.
- Guard de producción: `productionBlocked()` lee `process.env.EXPO_PUBLIC_ODOO_URL`, que Vite inyecta con `define` desde el entorno de build. Si contiene `libertariocoffee.odoo.com`, la app muestra el aviso y no arranca.

## PWA y offline

- `vite-plugin-pwa` con `registerType: "autoUpdate"`; `main.tsx` llama `registerSW({ immediate: true })`.
- Manifest: `standalone`, `portrait`, iconos 192, 512 y maskable. `index.html` trae las metas de Apple para pantalla completa.
- Workbox precachea `js`, `css`, `html`, `png`, `jpg` y `woff2`, con `navigateFallback: /index.html`, así que las rutas internas abren sin red.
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
- La carta recuerda la página del libro, el filtro y el scroll de la lista al volver de un producto (`state/menu-memory.ts`). «Volver» en la ficha y en Ajustes usa `ui/use-back.ts`: vuelve por el historial cuando lo hay y, cuando la ficha fue la primera página de la pestaña (enlace compartido, recarga, pestaña restaurada por el teléfono), va a la carta en vez de salir de la app o quedarse quieta. La primera vez, la esquina de la página se levanta sola cada pocos segundos y una flecha semitransparente sugiere el gesto; desaparece al pasar la primera página.
- El índice del libro son tarjetas por categoría con su foto; arriba del libro hay botones para volver a la portada y al índice.

## Modos y ramas

La app lee `VITE_APP_MODE` de `web/.env` (`core/mode.ts`):

- `menu`: solo la carta. El QR o el enlace abren el libro en `/` (con `?sede=`, `?mesa=`, `?ciudad=`, `?lang=`), la ficha de cada producto se abre y se vuelve; no hay barra inferior, cuenta, pedido ni saldo. Es lo que se lanza primero.
- `full`: todo: arranque, registro, Casa, promo de llegada, pedido, saldo y ajustes.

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

La carta de Colombia con el selector de ciudad (rama `menuCiudades`) vive en un proyecto aparte, `libertario-carta-colombia`, en la misma cuenta, URL `https://libertario-carta-colombia.pages.dev` (creado el 2026-12-15; es la URL que se embebe en la página de Odoo). Se construye con el mercado fijo en Colombia:

```bash
git checkout menuCiudades
cd web && npm ci && VITE_APP_MODE=menu VITE_MARKET=CO npm run build
npx wrangler pages deploy dist --project-name libertario-carta-colombia --branch menuCiudades
```

## Despliegue del menú de Chile (AWS EC2, automático)

La rama `menuChile` se publica sola: cada push corre `.github/workflows/deploy-chile-menu.yml`, que instala `web/`, corre las pruebas, construye en modo `menu` con `VITE_MARKET=CL` (el sitio abre la carta de Chile aunque el teléfono sea de otro país; `?pais=` y lo elegido antes siguen mandando) y copia `dist/` por rsync sobre SSH al servidor. Si faltan el secreto o las variables de abajo, el workflow construye y prueba pero no publica (lo avisa en el resumen de la corrida).

**El servidor** es la instancia EC2 `13.59.229.68` (Ubuntu 26.04, llave de administración `smurillo.pem`, usuario `ubuntu`). Tiene nginx sirviendo `/var/www/carta-chile` con el sitio `/etc/nginx/sites-available/carta-chile`: toda ruta cae al `index.html` (SPA), `assets/` con caché de un año e inmutable, fotos, fuentes, íconos y páginas del impreso con un mes, `index.html`, `sw.js`, `workbox-*.js` y `manifest.webmanifest` con `no-cache` para que cada build llegue de inmediato, y `/api/where` responde 404 (la función de Cloudflare no existe aquí; `fetchIpHint` devuelve `null` y la carta de Chile no la necesita). Publica el usuario `deploy`, sin sudo, dueño de esa carpeta, con una llave ed25519 hecha solo para GitHub Actions (`~deploy/.ssh/authorized_keys`).

**En GitHub** (`Settings → Secrets and variables → Actions`): el secreto `EC2_SSH_KEY` (la llave privada del usuario `deploy`) y las variables `EC2_HOST`, `EC2_USER` (`deploy`), `EC2_PATH` (`/var/www/carta-chile`) y `EC2_KNOWN_HOSTS` (la huella `ssh-keyscan -t ed25519` del servidor, para que el runner no confíe a ciegas). Para rotar la llave: `ssh-keygen -t ed25519 -f carta-chile-deploy`, reemplazar la línea en `authorized_keys` del usuario `deploy` y volver a cargar el secreto.

**HTTPS sin dominio propio**: la carta vive en `https://13-59-229-68.sslip.io`. `sslip.io` es un DNS público gratuito que resuelve cualquier nombre con una IP embebida a esa IP, y Let's Encrypt sí emite para él (no para una IP pelada ni para el nombre `amazonaws.com`). En el servidor, certbot 4 (`apt`, `python3-certbot-nginx`) pidió el certificado por el reto HTTP en el puerto 80 y `certbot.timer` lo renueva solo (método `webroot` sobre `/var/www/html`, con un hook en `renewal-hooks/deploy/` que recarga nginx; para ensayarlo a mano, `certbot renew --dry-run --no-random-sleep-on-renew`, porque sin terminal certbot espera hasta 8 minutos al azar antes de empezar); nginx redirige todo el puerto 80 (incluida la IP pelada) al nombre con HTTPS y sirve el sitio en 443 con HTTP/2 (`/etc/nginx/sites-available/carta-chile`, las rutas compartidas en `snippets/carta-chile-locations.conf`). Con HTTPS corre el *service worker*, así que la carta queda cargada aunque el internet del local sea malo. El QR debe apuntar a esa URL. Si algún día hay dominio propio: registro A a la IP, `certbot certonly --nginx -d <dominio>`, cambiar `server_name` y las dos rutas `ssl_*`, y la variable `SITE_URL` del repo. **Security group**: deben estar abiertos 80 y 443 desde cualquier origen; GitHub no lo abre.

## Safari e iOS

- El ajuste "Reducir movimiento" del sistema **no** apaga los clips, los efectos ni el paso de página (`motion/prefs.ts`, `MOTION_ALWAYS = true`); solo desactiva la inclinación por giroscopio. Antes sí lo apagaba todo y en iPhone con ese ajuste la carta se veía estática.
- El clip de la portada va silenciado a nivel del elemento (`muted` como atributo, no solo como propiedad de React), con `playsinline`; si iOS lo bloquea por bajo consumo, arranca al primer toque.
- iOS 13+ solo comparte el giroscopio tras un toque: `requestTiltPermission()` se pide en el primer `pointerdown`.
- La refracción del cristal (`backdrop-filter: url(#…)`) es solo Chromium; Safari muestra el desenfoque y el borde.
- Se prueba con WebKit real: `npx playwright install webkit` y los scripts de recorrido con `webkit.launch()`; con `reducedMotion: "reduce"` en el contexto se emula el ajuste del iPhone.

## Carta Chile

**Diseño actual (minimal):** `web/src/sheets/minimal.tsx` + `minimal.css`. Portada a pantalla completa con la portada impresa de Chile viva; una línea se llena a lo largo del pie durante 2 s y la hoja pasa sola al índice (tocar la portada la pasa antes). El índice es la entrada a la carta: título «Categorías», botón de búsqueda y las categorías como carticas, cada una con su recorte flotando sobre un tono suave (`TINT`), el nombre y cuántas piezas tiene; Café tostado y Drip Coffee y Cápsulas van anchas con sus bolsas y cajas. Tocar una abre su hoja. Un corazón rojo junto a la lupa abre los guardados (el corazón de cada cartica los guarda); se vuelve tocándolo otra vez. Al oprimir buscar todo cambia: queda el campo y, mientras no se escribe, «Recomendados», los productos más llamativos (`CHILE_RECOMMENDED` en `chile-data.ts`) como carticas con su foto de estudio, nombre, precio desde, categoría y corazón; al escribir aparecen los resultados de toda la carta. La búsqueda (`core/search.ts`, pura y sin red) entiende intenciones además de nombres: «desayuno» trae huevos, parfaits, tostadas y panadería; «bebidas frías» el espresso con hielo, sodas, jugos e infusiones frías; «sin café» matcha, tés, chocolate y descafeinado; «dulce», «salado», «para llevar», «vegetariano», «niños», «palta», «sin azúcar»… en español e inglés, sin acentos, con plurales y con todas las palabras a la vez (si ninguna respuesta cumple todas, se afloja a cualquiera). La lupa también va en la cabecera de todas las hojas y abre la búsqueda. Los favoritos viven en el teléfono (`libertario-cl-favs-v1`). Pasar la página desde el índice lleva al primer capítulo; una flecha sutil en la esquina superior derecha de la hoja (menos en la portada y la última) lo insinúa con un vaivén y también pasa la hoja al tocarla; desde el primer capítulo, otra en la esquina izquierda devuelve una hoja. Cuando una hoja sigue más abajo, su pie se desvanece y un «Desliza para ver más» con una flechita baja y sube hasta que el lector hace scroll (tocarlo baja un poco). Cada hoja de categoría: contador "05 / 17", línea de progreso, el producto de portada recortado flotando (`CHILE_COVERS`), el título en Perfectly Nineties y los productos en las mismas carticas que el índice (foto, nombre, precio desde, «N opciones», corazón). Tocar abre la ficha. Favoritos abierto, lo buscado y la página se recuerdan en la pestaña. Las versiones anteriores (hojas del PDF y app con barra de categorías) siguen en `sheets/book.tsx`, `sheets/phone.tsx` y `sheets/app.tsx`.


Chile usa el mismo libro que Colombia (portada, índice en tarjetas, capítulos con foto viva, fichas, español e inglés) con su propia carta: es la ciudad `santiago` (mercado `CL`) del catálogo, con productos, precios en pesos chilenos, maridajes y fotos sacados de la carta impresa `Menú_nuevo_Chile_libertario_2026.pdf`. Los precios siguen la edición compaginada del 29 de octubre de 2026 (`menuNuevoChile/Menú_nuevo_Chile_libertario_2026_compaginado.pdf`): respecto a la anterior solo bajó PAZ 200 g a $14.990, «Hibisco» pasó a «Hibiscus» y el perfil COMPETITION aparece sin precio, así que no es una línea de la carta.

- Se abre en `/chile`, con `?pais=CL` o `?ciudad=santiago`, y sola cuando el visitante está en Chile (zona horaria o región del teléfono, ciudad por IP). La ciudad sigue al país: en Chile nunca sale una carta colombiana, y al revés.
- `src/core/chile-data.ts`: la carta tal como está impresa, con inglés por producto y el punto del PDF donde está su foto. Para cambiar un precio o un plato se edita aquí.
- `src/core/chile.ts`: la convierte en catálogo. Cada tamaño (200/340/454 g, 1/2/3 tazas) y cada Single Origin es una línea, como en Colombia; el maridaje va al final de la descripción.
- `public/menu/cl/`: la foto de cada capítulo y la de cada producto, recortadas del PDF sin el texto, en 900 px y `@2x` de 1500 px. `src/core/chile-photos.ts` (generado) dice cómo vive cada una: vapor, burbujas, condensación, el chorro del V60, destellos y barridos de luz, en las mismas posiciones que en la carta impresa.
- La app instalable no descarga esas fotos de antemano; las guarda a medida que se ven.
- Las fotos que la edición de octubre trajo nuevas (drip coffee, cápsulas PAZ y LIBRE, y la tostada de serrano con durazno) se recortaron a mano con las máscaras del PDF y viven como `cl-drip`, `cl-capsulas-*` y `cl-tostada-serrano` en `core/photos.ts`, no en el archivo generado. Cápsulas y drip no tienen precio en la carta: son el capítulo `cl-formats` (ver abajo).
- **Fotos de estudio por producto** (`core/chile-studio.ts`, generado; archivos `public/menu/cl/cl-p-<slug>.webp` a 640 px y `@2x` a 1200 px): cada producto de la carta tiene su foto cuadrada sobre blanco, de la carpeta `menuNuevoChile/Fotos carta Chile Libertario` (noviembre 2026). Se usó la carpeta principal: las subcarpetas `final` y `final 2` reemplazan las bolsas y los filtrados por mockups genéricos sin marca, y Santiago pidió solo lo oficial. `MenuItem.studio` lleva la clave; `visualFor` la prefiere, así que la ficha del producto la muestra entera sobre el papel (`item.tsx`, como un recorte) y cada fila de capítulo lleva una miniatura (`Thumb` en `sheets/minimal.tsx`). Los héroes de capítulo e índice siguen siendo los recortes del impreso (`printPhoto` en `heroOf`), que flotan sin fondo.
- **Fotos reelaboradas** (nombres `cl-p-<slug>-v2.webp` y `-v3.webp`): la mayoría de las fotos de estudio se volvieron a recortar para quitarles el fondo y ponerles una sombra de contacto suave sobre blanco (objeto al 74 % de un lienzo de 2048, sombra elíptica difuminada al pie). El recorte de las bebidas es la máscara de `rembg` (`isnet-general-use` en las `-v2`; `birefnet-general` en las `-v3`, que respeta mejor los platillos). Para la comida en plato beige (`-v3`) la máscara se une con todo lo que encierran los bordes nítidos de la foto (Canny + relleno desde el borde): un plato tiene contorno nítido y la sombra proyectada no, así que el plato se queda y la sombra se va. Los platos y boles **blancos** no se pueden separar del fondo sin perder el plato, y Santiago pidió no quitarlos: esas fotos (parfait, alfajor, canelé, tartaleta, brownie con helado, volcán, babyccino y las adiciones en bol blanco) se publican tal como llegaron del estudio, y las cinco tazas de Otras bebidas (chocolate, chai, golden milk, té jazmín, té durazno), A base de espresso y los huevos gratinados vienen de archivos que él recortó a mano. Cada reemplazo lleva un nombre nuevo (`-v2`, `-v3`…) porque los teléfonos guardan el anterior 90 días bajo su nombre. Las herramientas viven en `scripts/chile-studio-cut.py` (`cut`, `keep`, `bags`; necesita un venv con `rembg[cpu]` y `opencv-python-headless`, más ImageMagick) y escriben sus archivos de trabajo en `print/studio/`.
- **Fotos vivas** (`scripts/chile-studio-effects.py`, que escribe en `chile-studio.ts` y `chile-covers.ts`): cada bebida lleva su ánimo y sus regiones, medidas sobre la propia foto (dónde está el líquido: lo saturado o lo oscuro dentro del objeto). Las calientes (espresso, filtrados, chocolate, chai, tés, golden milk, matcha caliente, cold brew de invierno) tienen `steam` en el borde de la taza y `liquid`, la elipse de la superficie; las frías tienen `sweat` (gotas y escarcha sobre el vaso), `liquid` (el cuerpo del líquido), `glints`, y las con gas (`espresso tonic`, sodas, tónica, ginger beer, kombucha, matcha lemon spritz) `fizz`. Qué bebida es qué está en los conjuntos del script; una bebida nueva entra en uno. `LivingPhoto` (`motion/living-photo.tsx`) dibuja todo sobre la foto en la ficha y en el héroe de cada capítulo: el humo son volutas que suben, giran y se deshacen, rasgadas por un ruido (`#lp-wisp`), gris cálido sobre papel blanco (el blanco sobre blanco no se ve) y blanco sobre foto oscura; `liquid` es la misma foto dentro de una elipse suave, desplazada por un ruido lento (`#lp-liquid`), así que el café tiembla en la taza y la bebida se mueve en el vaso sin que el borde del vaso se mueva; sobre papel no hay bruma fría. Las carticas del índice y de los capítulos siguen siendo imágenes quietas: decenas de efectos a la vez matan un teléfono barato.
- **Pantalla ancha: la tienda** (1024 px en adelante, `ui/use-wide.ts`, el mismo umbral que la carta colombiana): en escritorio la carta no es un libro sino una tienda (`sheets/store.tsx` + `store.css`), con el mismo papel, tipografía, carticas y botones de vidrio. La cabecera lleva la brújula con la ciudad, el buscador siempre visible, el corazón de favoritos y el idioma. A la izquierda, una columna fija de categorías con su recorte, que sigue el scroll (IntersectionObserver sobre cada sección) y que al tocarla lleva a la sección. A la derecha, toda la carta de corrido: la portada impresa como banner, «Recomendados», y cada capítulo con su héroe vivo (vapor, burbujas, líquido) junto al título y sus carticas de cuatro o cinco por fila. Escribir en el buscador o abrir favoritos cambia la página por la rejilla de resultados y vuelve al tope; limpiar vuelve a la carta. El scroll se recuerda en la pestaña (`libertario-cl-store-scroll`) para volver al mismo sitio desde una ficha. En modo `menu` la app ocupa toda la ventana (`html.menu-only #root` en `base.css`, sin el marco redondeado de la demo). Con ratón, las carticas responden al pasar por encima (sombra más honda, foto que se acerca; el `transform` de la cartica es de `motion`, así que el hover no lo toca). Tocar una cartica no cambia de ruta: el producto se abre en una ventana flotante a la derecha, al lado contrario de las categorías (`ProductPanel` en `store.tsx`), por encima de la carta, que queda atenuada y desenfocada detrás (`.st-backdrop`; un clic ahí la cierra); la ventana trae la foto viva, la categoría, el nombre, las etiquetas, la descripción, el maridaje y cada línea con su precio (`Signature Blends` / `Single Origin`, tamaños), el corazón y una equis; Escape lo cierra y tocar otra cartica lo cambia. La ruta `/item/:id` sigue existiendo para enlaces directos y para el teléfono; en escritorio (`screens/item.css`) pasa a dos columnas: foto viva a la izquierda, tarjeta a la derecha, «Volver» centrado (`.dock` ya no fija `left/right` en línea, para que la regla de escritorio de `base.css` pueda centrarlo; el mismo arreglo en Pedido y Registro). En teléfono y tableta nada cambia: ahí sigue el libro.
- **Por qué nada se movía antes**: el `AnimatePresence` de las rutas (`app.tsx`) llevaba `initial={false}` para que la primera pantalla no entrara deslizándose. En `motion` eso bloquea la *primera* animación de todo lo que esté dentro de esa pantalla, y una animación en bucle (bolsas que flotan, humo, burbujas, entrada de las carticas) solo tiene primera animación: saltaba a su estado final y se quedaba quieta, en todos los navegadores. Ahora el `AnimatePresence` no lo lleva y es `Screen` quien omite su propia entrada solo en la primera pantalla de la visita (`booted`). Si algún día «no se mueve nada», buscar primero un `initial={false}` en un `AnimatePresence` padre.
- **Portadas sin fondo** (`core/chile-covers.ts`, generado; archivos `cl-cover-<capítulo>.webp` con alfa, 600 px y `@2x` 1100 px): cada capítulo tiene un producto de portada (`COVER_OF`) recortado de su foto de estudio con el mismo recorte que su foto reelaborada (ver arriba), con el plato cuando lo tiene. El índice lo flota en la tarjeta y la hoja del capítulo abre con él. Café tostado flota las cuatro bolsas reales recortadas (`CHILE_PACKS` en `core/photos.ts`, archivos `cl-bag-<perfil>-v2.webp` con alfa, 713 px y `@2x` 1426 px: máscara de BiRefNet apretada un píxel y el blanco del fondo restado de los píxeles del borde, `scripts/chile-studio-cut.py bags`; `Product` las muestra con `srcSet` 2x). Para rehacer una portada: `python -m venv venv && venv/bin/pip install "rembg[cpu]" opencv-python-headless`, recortar con `rembg.remove(session=new_session("birefnet-general"), only_mask=True)` (unida a la máscara de bordes si hay plato), aplicar la máscara a la foto original y reencodear con ImageMagick a esos dos anchos, bajo un nombre nuevo.
- **Drip Coffee y Cápsulas** (`cl-formats`): el segundo capítulo, debajo de Café tostado, con la misma tarjeta ancha y los recortes del PDF flotando (trío de drip y las dos cajas). Sus dos productos no tienen precio en el impreso: van con `value: 0` y la carta dice «Pregunta en la barra» (`menu.askAtBar`) en la fila y en la ficha.
- **Adiciones** (`cl-extras`): las 15 adiciones que el impreso lista junto a bowls, huevos, waffle y bebidas a base de espresso son un capítulo más, con su foto. COMPETITION sigue fuera por no tener precio; su foto (`competition.png`) quedó sin usar.
- La ficha de los filtrados ya no muestra el chorro del V60 (`real-v60`): muestra la foto de estudio del producto, como el resto. El recorte del V60 queda en `core/photos.ts` sin uso.

Para regenerar las fotos si cambia el PDF (necesita poppler, Playwright y Python con Pillow):

```bash
sh scripts/chile-build.sh "/ruta/Menú_nuevo_Chile_libertario_2026.pdf" /ruta/python-con-pillow
```

Extrae cada doble página en capas a `print/chile/` (no se publica ni se versiona), recorta las fotos con `scripts/chile-photos.ts` y reescribe `chile-photos.ts`. Los encuadres de capítulo están en ese script; las animaciones, en coordenadas del PDF, en `scripts/chile-print-effects.ts` (`pdftoppm -r 72` da una imagen donde 1 píxel = 1 punto).

## Paginación del libro

Las filas se reparten según el alto y el ancho reales de la página (medidos en pantalla), así una descripción larga no se sale de la hoja ni deja medio vacía la siguiente, en cualquier teléfono.

## Rendimiento con mala red

La carta está pensada para abrir con una conexión pobre y para abrir sin red la segunda vez.

- **Instalación ligera.** El service worker precachea solo la cáscara: código, estilos, HTML, manifest, iconos y el logo (≈1,6 MB, antes 10 MB, porque `includeAssets` metía las fotos colombianas a doble resolución). Todo lo demás (`/menu/`, `/chile/`, `/products/`, fuentes) se guarda a medida que se ve, con `CacheFirst` y vencimiento a 90 días (`vite.config.ts`).
- **Código partido.** Las pantallas de la cuenta (casa, saldo, pedido, registro, ajustes, barra) se cargan solo en el modo `full` (`lazy` en `app.tsx`); los antiguos diseños de Chile y los puntos de toque del impreso (`sheets/hotspots.tsx`) ya no van en el paquete principal (≈205 KB gzip).
- **La portada primero.** `index.html` precarga el JSON y la foto de la portada y la fuente del título, y la portada muestra la foto sola (`.mn-cover-poster`, 40 KB) mientras llegan las capas del impreso. Dura 2 s (`COVER_MS`) y, mientras tanto, precalienta las bolsas y las primeras portadas del índice.
- **Fotos a la medida.** Las carticas piden solo la copia 1x (portadas a 480 px, productos a 640 px); la `@2x` queda para la ficha. Lo que está bajo el pliegue carga `lazy`. El logo de la brújula es un webp de 11 KB en vez de un SVG de 218 KB con glifos.
- **Medir:** `npm run build` y mirar `dist/assets` y la lista `precacheAndRoute` de `dist/sw.js`.

## Pruebas

```bash
npm test          # Vitest sobre src/core (reducer, promo, catálogo por ciudad, geo)
npm run typecheck
```

## Pendientes

- Publicar en Cloudflare Pages (o Vercel) para que `/api/where` resuelva la ciudad por IP; en local siempre devuelve lo de `VITE_DEV_CITY`.

- Backend contra la base de prueba de Odoo: saldo en `loyalty.card`, acumulación y canje en el pedido POS.
- Cliente de Google real en `.env.local` y verificación del ID token en el servidor.
- Push notifications. Hoy solo hay `Notification` local con la pestaña en segundo plano.
- Carta y casas de Chile.
- Confirmar con operaciones las coordenadas de Zona G, Calle 93 y Usaquén.
