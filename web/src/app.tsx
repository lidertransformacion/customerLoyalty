import { AnimatePresence } from "motion/react";
import { Component, lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";

import type { FlagKey } from "@/src/contract/flags";
import { CARD_STAGE_PATH } from "@/src/contract/native";
import { productionBlocked } from "@/src/data/program";

import { surfaceOf } from "./core/events";
import { menuOnly } from "./core/mode";
import { useCopy } from "./i18n";
import { Celebrate } from "./motion/celebrate";
import { Home } from "./screens/home";
import { HistoryScreen, MyBrujulaScreen, RewardsScreen, UsualsScreen } from "./screens/home-pages";
import { ItemScreen } from "./screens/item";
import { Landing } from "./screens/landing";
import { LoginScreen } from "./screens/login";
import { MenuScreen } from "./screens/menu";
import { Opening } from "./screens/opening";
import { SignupScreen } from "./screens/signup";
import { AccountProvider, useAccount } from "./state/account";
import { NativeBridge } from "./native/native-bridge";
import { CatalogProvider } from "./state/catalog";
import { ConfigProvider, useConfig, useFlag } from "./state/config";
import { PresenceProvider } from "./state/presence";
import { AlertProvider } from "./ui/alert";
import { BrandLoader } from "./ui/brand-loader";
import { LensFilter } from "./ui/glass";
import { Press } from "./ui/press";
import { Screen } from "./ui/screen";
import { Toast } from "./ui/toast";
import { LocationAsk } from "./screens/location-ask";

/*
 * Three trees, chosen here:
 *
 * - the menu-only build (`VITE_APP_MODE=menu`): the menu and nothing else, exactly as before.
 *   `__APP_FULL__` is a build-time `false` there, so the bundler drops everything below that
 *   belongs to the account, the staff pages and the API: no `/api/v1` call can be made.
 * - the member's app (`full`): the screens of always, plus `/login` and `/signup`.
 * - the staff areas (`full`, `/barra/*` and `/admin/*`): lazy chunks behind the staff session.
 *   They mount none of the member's providers and no tab bar.
 */

/* ------------------------------------------------------------------ */
/* Lazy pages                                                          */
/* ------------------------------------------------------------------ */

const RELOAD_KEY = "libertario-chunk-reload";

/** After a deploy an open page can ask for a chunk that no longer exists. Reload once to get the new page; never in a loop. */
function reloadOnce(): boolean {
  try {
    const last = Number(window.sessionStorage.getItem(RELOAD_KEY) ?? "0");
    if (Date.now() - last < 60_000) return false;
    window.sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    return false;
  }
  window.location.reload();
  return true;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lazyPage<T extends ComponentType<any>>(load: () => Promise<{ default: T }>) {
  return lazy(() =>
    load().catch((error: unknown) => {
      if (reloadOnce()) return new Promise<{ default: T }>(() => {});
      throw error;
    }),
  );
}

/**
 * The screens a member opens now and then (top-up, identity, the order, settings, the card, the taste
 * questions) load on first visit, so the first open of the app downloads and parses less.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lazyScreen<M, K extends keyof M>(load: () => Promise<M>, name: K) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return lazyPage(() => load().then((module) => ({ default: module[name] as unknown as ComponentType<any> })));
}

const TopupResultScreen = lazyScreen(() => import("./screens/topup"), "TopupResultScreen");
const TopupSandboxScreen = lazyScreen(() => import("./screens/topup"), "TopupSandboxScreen");
const TopupScreen = lazyScreen(() => import("./screens/topup"), "TopupScreen");
const IdentityResultScreen = lazyScreen(() => import("./screens/identity"), "IdentityResultScreen");
const IdentitySandboxScreen = lazyScreen(() => import("./screens/identity"), "IdentitySandboxScreen");
const IdentityScreen = lazyScreen(() => import("./screens/identity"), "IdentityScreen");
const OrderScreen = lazyScreen(() => import("./screens/order"), "OrderScreen");
const OrderPayScreen = lazyScreen(() => import("./screens/order-pay"), "OrderPayScreen");
const OrderPaySandboxScreen = lazyScreen(() => import("./screens/order-pay"), "OrderPaySandboxScreen");
const PedidosScreen = lazyScreen(() => import("./screens/pedidos"), "PedidosScreen");
const BookingsScreen = lazyScreen(() => import("./screens/bookings"), "BookingsScreen");
const CreateScreen = lazyScreen(() => import("./screens/create"), "CreateScreen");
const SettingsScreen = lazyScreen(() => import("./screens/settings"), "SettingsScreen");
const TasteQuizScreen = lazyScreen(() => import("./screens/taste-quiz"), "TasteQuizScreen");
const TierPreviewScreen = lazyScreen(() => import("./screens/tier"), "TierPreviewScreen");
const TierScreen = lazyScreen(() => import("./screens/tier"), "TierScreen");

const StaffGate = __APP_FULL__ ? lazyPage(() => import("./staff/gate")) : null;
const BarraEntry = __APP_FULL__ ? lazyPage(() => import("./staff/barra/entry")) : null;
const AdminEntry = __APP_FULL__ ? lazyPage(() => import("./admin/entry")) : null;

function isUnder(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

function staffAreaOf(pathname: string): "barra" | "admin" | null {
  if (isUnder(pathname, "/barra")) return "barra";
  if (isUnder(pathname, "/admin")) return "admin";
  return null;
}

/* ------------------------------------------------------------------ */
/* Notices that take the whole screen                                  */
/* ------------------------------------------------------------------ */

type NoticeAction = { label: string; onPress: () => void; testId: string };

function ServiceNotice({ testId, title, body, primary, secondary }: { testId: string; title: string; body: string; primary: NoticeAction; secondary?: NoticeAction }) {
  const copy = useCopy();
  return (
    <Screen testId={testId}>
      <div className="pad pad-top" style={{ flex: 1, display: "flex", flexDirection: "column", justifyContent: "center", paddingBottom: "calc(var(--sab) + 32px)" }}>
        <div style={{ width: "100%", maxWidth: 440, margin: "0 auto" }}>
          <div className="kicker">{copy.program}</div>
          <h1 className="serif" style={{ fontSize: 36, lineHeight: 1.05, margin: "10px 0 0" }}>{title}</h1>
          <p style={{ fontSize: 16, lineHeight: 1.45, color: "var(--smoke)", margin: "12px 0 24px" }}>{body}</p>
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <Press className="ink-button" onClick={primary.onPress} data-testid={primary.testId}>
              {primary.label}
            </Press>
            {secondary ? (
              <Press className="ghost-button" onClick={secondary.onPress} data-testid={secondary.testId}>
                {secondary.label}
              </Press>
            ) : null}
          </div>
        </div>
      </div>
    </Screen>
  );
}

/** This build is older than the server accepts. Nothing else is shown until it updates. */
function OutdatedNotice() {
  const copy = useCopy();
  const { updateApp } = useConfig();
  return (
    <ServiceNotice
      testId="outdated"
      title={copy.errors.notice.outdatedTitle}
      body={copy.errors.notice.outdatedBody}
      primary={{ label: copy.errors.notice.update, onPress: updateApp, testId: "outdated-update" }}
    />
  );
}

/** 29-Dec: an address that is no page (QA 28-Dec): said plainly, with the way to the menu and, when signed in, home. */
function NotFound({ home }: { home: boolean }) {
  const copy = useCopy();
  const navigate = useNavigate();
  const primary: NoticeAction = { label: copy.errors.notice.seeMenu, onPress: () => navigate("/menu", { replace: true }), testId: "not-found-menu" };
  return (
    <ServiceNotice
      testId="not-found"
      title={copy.errors.notice.notFoundTitle}
      body={copy.errors.notice.notFoundBody}
      primary={home ? { label: copy.errors.notice.goHome, onPress: () => navigate("/home", { replace: true }), testId: "not-found-home" } : primary}
      {...(home ? { secondary: primary } : {})}
    />
  );
}

/** A lazy page that could not be fetched even after a reload: the same calm notice, with the same way out. */
class PageBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    return this.state.failed ? <OutdatedNotice /> : this.props.children;
  }
}

/* ------------------------------------------------------------------ */
/* The member's app                                                    */
/* ------------------------------------------------------------------ */

/** The server could not be asked who is signed in. One calm screen that keeps trying; the menu needs no server. */
function OfflineNotice() {
  const copy = useCopy();
  const navigate = useNavigate();
  const { refresh } = useAccount();
  return (
    <ServiceNotice
      testId="offline"
      title={copy.errors.notice.offlineTitle}
      body={copy.errors.notice.offlineBody}
      primary={{ label: copy.errors.notice.retry, onPress: () => void refresh(), testId: "offline-retry" }}
      secondary={{ label: copy.errors.notice.seeMenu, onPress: () => navigate("/menu"), testId: "offline-menu" }}
    />
  );
}

/**
 * A screen that belongs to a member. A phone that has signed in before is sent to "sign in",
 * keeping where it was going; a phone that never has goes to the landing.
 */
function RequireAccount({ children }: { children: React.ReactElement }) {
  const { ready, status, account, hadSession } = useAccount();
  const location = useLocation();
  // never a white page while the session is checked: the logo, breathing
  if (!ready) return <BrandLoader />;
  if (status === "unreachable") return <OfflineNotice />;
  if (!account) {
    return <Navigate to={hadSession ? "/login" : "/welcome"} replace state={{ from: `${location.pathname}${location.search}` }} />;
  }
  return children;
}

/** A screen the house has switched off for now: it is not reachable until the server's flag says so. */
function RequireFlag({ flag, children }: { flag: FlagKey; children: React.ReactElement }) {
  const on = useFlag(flag);
  const { status } = useConfig();
  // the switches are not known yet on a page opened straight at the route: wait, do not bounce
  if (status === "loading") return null;
  if (!on) return <Navigate to="/home" replace />;
  return children;
}

/** Tells the house which screen was opened, for the member who agreed to it. Never a query string, never what was typed. */
function ScreenViews() {
  const location = useLocation();
  const { status, track } = useAccount();
  const member = status === "member";
  useEffect(() => {
    if (!member) return;
    const { surface, itemId } = surfaceOf(location.pathname);
    if (itemId) track({ type: "item_view", surface, itemId });
    else track({ type: "screen_view", surface });
  }, [location.pathname, member, track]);
  return null;
}

/** What stays open while the house is in maintenance without asking: the menu needs no server. */
const OPEN_IN_MAINTENANCE = ["/menu", "/item"];

/** The menu-only build: the menu and nothing else, exactly as before. */
function MenuApp() {
  const location = useLocation();
  const { note, dismissNote } = useAccount();
  return (
    <>
      <LensFilter />
      <AnimatePresence mode="wait">
        <Routes location={location} key={location.pathname.split("/")[1] ?? ""}>
          <Route path="/" element={<MenuScreen />} />
          <Route path="/menu" element={<Navigate to={{ pathname: "/", search: location.search }} replace />} />
          <Route path="/item/:id" element={<ItemScreen />} />
          <Route path="*" element={<MenuNotFound />} />
        </Routes>
      </AnimatePresence>
      <Toast note={note} onDismiss={dismissNote} />
    </>
  );
}

/** The menu-only build has no home: the notice's only way out is the menu itself (at `/`). */
function MenuNotFound() {
  const copy = useCopy();
  const navigate = useNavigate();
  return (
    <ServiceNotice
      testId="not-found"
      title={copy.errors.notice.notFoundTitle}
      body={copy.errors.notice.notFoundBody}
      primary={{ label: copy.errors.notice.seeMenu, onPress: () => navigate("/", { replace: true }), testId: "not-found-menu" }}
    />
  );
}

function MemberApp() {
  const copy = useCopy();
  const location = useLocation();
  const { note, dismissNote, celebration, status: accountStatus } = useAccount();
  const { maintenance, refresh } = useConfig();
  const [carriedOn, setCarriedOn] = useState(false);

  useEffect(() => {
    if (!maintenance) setCarriedOn(false);
  }, [maintenance]);

  // No tabs (15-Dec; the bar for the table and «Pedidos» went on 27-Dec too): the menu and the order carry
  // their own way back and on, at their foot.

  // The kill switch: one calm screen. The guest can go on looking (reads still work); the server refuses every change.
  if (maintenance && !carriedOn && !OPEN_IN_MAINTENANCE.some((path) => isUnder(location.pathname, path))) {
    return (
      <>
        <LensFilter />
        <ServiceNotice
          testId="maintenance"
          title={copy.errors.notice.maintenanceTitle}
          body={copy.errors.notice.maintenanceBody}
          primary={{ label: copy.errors.notice.retry, onPress: () => void refresh(), testId: "maintenance-retry" }}
          secondary={{ label: copy.errors.notice.carryOn, onPress: () => setCarriedOn(true), testId: "maintenance-carry-on" }}
        />
      </>
    );
  }

  return (
    <AlertProvider>
      <LensFilter />
      <ScreenViews />
      <NativeBridge />
      <Suspense fallback={<BrandLoader />}>
      <AnimatePresence initial={false}>
        <Routes location={location} key={location.pathname.split("/")[1] ?? ""}>
          <Route path="/" element={<Opening />} />
          <Route path="/welcome" element={<Landing />} />
          <Route path="/signup" element={<SignupScreen />} />
          <Route path="/login" element={<LoginScreen />} />
          <Route path="/home" element={<RequireAccount><Home /></RequireAccount>} />
          <Route path="/home/brujula" element={<RequireAccount><MyBrujulaScreen /></RequireAccount>} />
          <Route path="/home/premios" element={<RequireAccount><RewardsScreen /></RequireAccount>} />
          <Route path="/home/historial" element={<RequireAccount><HistoryScreen /></RequireAccount>} />
          <Route path="/home/lo-de-siempre" element={<RequireAccount><UsualsScreen /></RequireAccount>} />
          <Route path="/home/recargar" element={<RequireAccount><TopupScreen /></RequireAccount>} />
          <Route path="/home/recargar/sandbox" element={<RequireAccount><TopupSandboxScreen /></RequireAccount>} />
          <Route path="/home/recargar/:id" element={<RequireAccount><TopupResultScreen /></RequireAccount>} />
          <Route path="/home/verificar" element={<RequireAccount><IdentityScreen /></RequireAccount>} />
          <Route path="/home/verificar/sandbox" element={<RequireAccount><IdentitySandboxScreen /></RequireAccount>} />
          <Route path="/home/verificar/:id" element={<RequireAccount><IdentityResultScreen /></RequireAccount>} />
          <Route path="/menu" element={<MenuScreen />} />
          <Route path="/item/:id" element={<ItemScreen />} />
          <Route path="/table" element={<OrderScreen />} />
          {/* the benefits of 27-Dec: the houses first, then the menu; a table held; the menu tastings and the ratings */}
          <Route path="/pedidos" element={<RequireAccount><PedidosScreen /></RequireAccount>} />
          <Route path="/pedidos/:id/pago" element={<RequireAccount><OrderPayScreen /></RequireAccount>} />
          <Route path="/pedidos/:id/pago/sandbox" element={<RequireAccount><OrderPaySandboxScreen /></RequireAccount>} />
          <Route path="/reservas" element={<RequireAccount><BookingsScreen /></RequireAccount>} />
          <Route path="/crea" element={<RequireAccount><CreateScreen /></RequireAccount>} />
          <Route path="/settings" element={<SettingsScreen />} />
          <Route path="/gustos" element={<RequireFlag flag="taste_questions"><RequireAccount><TasteQuizScreen /></RequireAccount></RequireFlag>} />
          {/* the old demo screen of the balance: the real top-up lives under Home */}
          <Route path="/wallet" element={<Navigate to="/home/recargar" replace />} />
          <Route path="/tarjeta" element={<RequireAccount><TierScreen /></RequireAccount>} />
          {/* development only: the four cards side by side, for the owner to look at */}
          {import.meta.env.DEV ? <Route path="/dev/tarjetas" element={<TierPreviewScreen />} /> : null}
          <Route path="*" element={<NotFound home={accountStatus === "member"} />} />
        </Routes>
      </AnimatePresence>
      </Suspense>
      <Toast note={note} onDismiss={dismissNote} />
      <Celebrate trigger={celebration} />
      <LocationAsk />
    </AlertProvider>
  );
}

/**
 * The member's providers, in the order of always. The staff areas never mount them.
 *
 * The menu-only build mounts this tree too (`MenuScreen` and `ItemScreen` read `useAccount()`),
 * with `MenuApp` inside. `__APP_FULL__` is a build-time `false` there, so the bundler drops
 * `MemberApp`, every account screen and the server-backed account (`state/account.tsx` picks the
 * empty one the same way): the menu bundle carries no account code and no `/api/v1` call.
 */
function MemberTree() {
  return (
    <CatalogProvider>
      <AccountProvider>
        <PresenceProvider>{__APP_FULL__ && !menuOnly ? <MemberApp /> : <MenuApp />}</PresenceProvider>
      </AccountProvider>
    </CatalogProvider>
  );
}

/* ------------------------------------------------------------------ */
/* The staff areas                                                     */
/* ------------------------------------------------------------------ */

function StaffTree({ area }: { area: "barra" | "admin" }) {
  if (!StaffGate || !BarraEntry || !AdminEntry) return null;
  return (
    <PageBoundary>
      <LensFilter />
      <Suspense fallback={null}>
        <StaffGate area={area}>
          <Routes>
            <Route path="/barra/*" element={<BarraEntry />} />
            <Route path="/admin/*" element={<AdminEntry />} />
          </Routes>
        </StaffGate>
      </Suspense>
    </PageBoundary>
  );
}

/* ------------------------------------------------------------------ */
/* The root                                                            */
/* ------------------------------------------------------------------ */

/** `/comandas`: the board of the orders sent from the menu, a lazy staff chunk with its own door and frame. */
const ComandasEntry = __APP_FULL__ ? lazyPage(() => import("./staff/comandas/entry")) : null;

/** `/tarjeta/foto`: the card alone, for the phone's widget (`native/card-stage.tsx`). No tab bar, no toasts, no asks. */
const CardStage = __APP_FULL__ ? lazyScreen(() => import("./native/card-stage"), "CardStage") : null;

function CardStageTree() {
  if (!CardStage) return null;
  return (
    <CatalogProvider>
      <AccountProvider>
        <Suspense fallback={null}>
          <CardStage />
        </Suspense>
      </AccountProvider>
    </CatalogProvider>
  );
}

function ComandasTree() {
  if (!ComandasEntry) return null;
  return (
    <PageBoundary>
      <LensFilter />
      <Suspense fallback={null}>
        <ComandasEntry />
      </Suspense>
    </PageBoundary>
  );
}

function FullApp() {
  const location = useLocation();
  const { outdated } = useConfig();
  const area = staffAreaOf(location.pathname);

  if (outdated) return <OutdatedNotice />;
  if (isUnder(location.pathname, "/comandas")) return <ComandasTree />;
  if (location.pathname === CARD_STAGE_PATH) return <CardStageTree />;
  if (area) return <StaffTree area={area} />;
  return <MemberTree />;
}

type RootProps = {
  /** How this page gets a new version (`main.tsx` passes the service worker's update). */
  onUpdate?: (reload: boolean) => void;
};

export function Root({ onUpdate }: RootProps) {
  const copy = useCopy();

  useEffect(() => {
    document.documentElement.lang = document.documentElement.lang || "es";
    if (menuOnly) document.documentElement.style.setProperty("--tabbar", "0px");
  }, []);

  if (productionBlocked()) {
    return <div className="pad pad-top serif" style={{ fontSize: 22 }}>{copy.productionBlocked}</div>;
  }

  if (!__APP_FULL__) return <MemberTree />;

  return (
    <ConfigProvider onUpdate={onUpdate}>
      <FullApp />
    </ConfigProvider>
  );
}
