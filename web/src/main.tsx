import "@fontsource-variable/fraunces";
import "@fontsource-variable/fraunces/wght-italic.css";
import "@fontsource-variable/outfit";
import "@fontsource-variable/manrope";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/glass.css";
import "./styles/lite.css";
import "./styles/chile.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { registerSW } from "virtual:pwa-register";

import { Root } from "./app";
import { menuOnly } from "./core/mode";
import "./core/cities";
// The Colombian 2026 menu (Bogotá, Medellín, Cartagena) registers itself over the base catalog.
import "./core/colombia";
import { LocaleProvider } from "./i18n";
import { LITE } from "./motion/prefs";
import { installImageFallback } from "./ui/img-fallback";

/*
 * The service worker updates by itself (`registerType: "autoUpdate"`): when it finds a new
 * build it takes over and reloads the page. It never answers `/api` (see `vite.config.ts`).
 */
let registration: ServiceWorkerRegistration | undefined;

// The menu-only build is a site, not a demo: the whole window, no frame (`styles/base.css`).
document.documentElement.classList.toggle("menu-only", menuOnly);
// Android: the glass without the blur, the photographs without their effects (`motion/prefs.ts`).
document.documentElement.classList.toggle("lite", LITE);

installImageFallback();

registerSW({
  immediate: true,
  onRegisteredSW(_url, found) {
    registration = found;
  },
});

/**
 * Brings a new version in when the server says this build is too old.
 * `reload: false` only asks the worker to look (it reloads the page itself if it finds one, so
 * this can never loop); `reload: true` is the guest pressing "Actualizar".
 */
function updateApp(reload: boolean) {
  const looked = registration ? registration.update().then(() => undefined, () => undefined) : Promise.resolve();
  if (reload) void looked.then(() => window.location.reload());
}

// The member's providers (catalog, account, presence) are mounted in `app.tsx`, around the
// member's screens only: the staff areas at /barra and /admin never see them.
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <LocaleProvider>
        <Root onUpdate={updateApp} />
      </LocaleProvider>
    </BrowserRouter>
  </StrictMode>,
);
