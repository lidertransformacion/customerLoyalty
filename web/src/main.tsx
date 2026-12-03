import "@fontsource-variable/fraunces";
import "@fontsource-variable/fraunces/wght-italic.css";
import "@fontsource-variable/outfit";
import "@fontsource-variable/manrope";
import "./styles/tokens.css";
import "./styles/base.css";
import "./styles/glass.css";
import "./styles/chile.css";

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { registerSW } from "virtual:pwa-register";

import { App } from "./app";
import { menuOnly } from "./core/mode";
import "./core/cities";
import "./core/chile";
import "./core/colombia";
import { LocaleProvider } from "./i18n";
import { installImageFallback } from "./ui/img-fallback";
import { AccountProvider } from "./state/account";
import { CatalogProvider } from "./state/catalog";
import { PresenceProvider } from "./state/presence";

installImageFallback();
registerSW({ immediate: true });
document.documentElement.classList.toggle("menu-only", menuOnly);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <BrowserRouter>
      <LocaleProvider>
        <CatalogProvider>
          <AccountProvider>
            <PresenceProvider>
              <App />
            </PresenceProvider>
          </AccountProvider>
        </CatalogProvider>
      </LocaleProvider>
    </BrowserRouter>
  </StrictMode>,
);
