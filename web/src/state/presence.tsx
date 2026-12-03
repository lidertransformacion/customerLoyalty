import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import { storeName, type StoreId } from "@/src/data/program";
import { copy } from "@/src/i18n/strings";

import { courtesyFor, type Courtesy } from "../core/courtesy";
import { haptics } from "../core/haptics";
import { readJson, writeJson } from "../core/storage";
import { geoById, nearestStore, type LatLng, type Nearest } from "../core/stores";
import { useAccount } from "./account";
import { useCity } from "./catalog";
import { useFlag } from "./config";

/**
 * Courtesies decided on the phone and "simulate walking in" belong to the trial version. The real
 * ones will be decided by the server (flag `courtesies`); until that exists they only run in a
 * development build, and only while the flag is on.
 */
const DEV = import.meta.env.DEV;

export type Permission = "idle" | "asking" | "granted" | "denied" | "unsupported";

type Api = {
  permission: Permission;
  position: LatLng | null;
  nearest: Nearest | null;
  simulated: StoreId | null;
  courtesy: Courtesy | null;
  live: boolean;
  ask: () => void;
  /** The opening question is due: nothing decided yet on this phone, not put off in this visit. */
  promptDue: boolean;
  /** «Ahora no» (or the question was answered): not again in this visit. */
  skipPrompt: () => void;
  simulate: (storeId: StoreId | null) => void;
  claim: () => void;
  dismiss: () => void;
};

const PresenceContext = createContext<Api | null>(null);

const PERMISSION_KEY = "libertario-presence-v1";
const COURTESY_KEY = "libertario-courtesy-v1";
const PROMPT_SKIP_KEY = "brujula.location-ask";

function promptSkipped(): boolean {
  try {
    return window.sessionStorage.getItem(PROMPT_SKIP_KEY) === "1";
  } catch {
    return false;
  }
}

type StoredPermission = { permission: "granted" | "denied" };

function isStoredPermission(value: unknown): value is StoredPermission {
  return (
    !!value &&
    typeof value === "object" &&
    ((value as StoredPermission).permission === "granted" ||
      (value as StoredPermission).permission === "denied")
  );
}

/** The courtesy on the table now, and the ids already activated or closed. Nothing is offered twice. */
type StoredCourtesy = { current: Courtesy | null; seen: string[] };

function isStoredCourtesy(value: unknown): value is StoredCourtesy {
  if (!value || typeof value !== "object") return false;
  const stored = value as Partial<StoredCourtesy>;
  return Array.isArray(stored.seen) && (stored.current === null || typeof stored.current === "object");
}

function notify(title: string, body: string): void {
  try {
    if (typeof Notification === "undefined") return;
    if (Notification.permission !== "granted") return;
    if (document.visibilityState === "visible") return;
    new Notification(title, { body, icon: "/icons/icon-192.png", tag: "libertario-courtesy" });
  } catch {
    /* notifications are optional */
  }
}

export function PresenceProvider({ children }: { children: ReactNode }) {
  const { account, dispatch } = useAccount();
  const { placeFromPosition } = useCity();
  const courtesiesOn = useFlag("courtesies") && DEV;
  const [permission, setPermission] = useState<Permission>("idle");
  const [position, setPosition] = useState<LatLng | null>(null);
  const [simulated, setSimulated] = useState<StoreId | null>(null);
  const [stored, setStored] = useState<StoredCourtesy>(
    () => readJson(COURTESY_KEY, isStoredCourtesy) ?? { current: null, seen: [] },
  );
  const [skipped, setSkipped] = useState(promptSkipped);
  // what the browser itself says (Permissions API), before anything is asked; "unknown" where it cannot tell
  const [browserState, setBrowserState] = useState<PermissionState | "unknown" | "checking">("checking");
  const watchId = useRef<number | null>(null);
  const storedRef = useRef(stored);
  storedRef.current = stored;

  const remember = useCallback((next: StoredCourtesy) => {
    setStored(next);
    writeJson(COURTESY_KEY, next);
  }, []);

  const startWatch = useCallback(() => {
    if (!("geolocation" in navigator)) {
      setPermission("unsupported");
      return;
    }
    if (watchId.current !== null) return;
    watchId.current = navigator.geolocation.watchPosition(
      (fix) => {
        const next = { lat: fix.coords.latitude, lng: fix.coords.longitude };
        setPosition(next);
        placeFromPosition(next);
        setPermission("granted");
        writeJson(PERMISSION_KEY, { permission: "granted" });
      },
      (error) => {
        if (error.code === error.PERMISSION_DENIED) {
          setPermission("denied");
          writeJson(PERMISSION_KEY, { permission: "denied" });
        }
      },
      { enableHighAccuracy: false, maximumAge: 20_000, timeout: 15_000 },
    );
  }, [placeFromPosition]);

  useEffect(() => {
    const stored = readJson(PERMISSION_KEY, isStoredPermission);
    if (stored?.permission === "granted") startWatch();
    else if (stored?.permission === "denied") setPermission("denied");
    // the browser may already know: granted elsewhere (start quietly), or blocked (asking would do nothing)
    let cancelled = false;
    if (navigator.permissions?.query) {
      navigator.permissions.query({ name: "geolocation" }).then(
        (status) => {
          if (cancelled) return;
          setBrowserState(status.state);
          if (status.state === "granted") startWatch();
          status.onchange = () => {
            setBrowserState(status.state);
            if (status.state === "granted") startWatch();
          };
        },
        () => {
          if (!cancelled) setBrowserState("unknown");
        },
      );
    } else {
      setBrowserState("unknown");
    }
    return () => {
      cancelled = true;
      if (watchId.current !== null && "geolocation" in navigator) {
        navigator.geolocation.clearWatch(watchId.current);
      }
    };
  }, [startWatch]);

  const ask = useCallback(() => {
    if (!("geolocation" in navigator)) {
      setPermission("unsupported");
      return;
    }
    // only the location: one question at a time (notifications, when they come, ask on their own)
    setPermission("asking");
    startWatch();
  }, [startWatch]);

  const skipPrompt = useCallback(() => {
    setSkipped(true);
    try {
      window.sessionStorage.setItem(PROMPT_SKIP_KEY, "1");
    } catch {
      /* private mode: it may be asked again, never an error */
    }
  }, []);

  const promptDue =
    permission === "idle" &&
    !skipped &&
    typeof navigator !== "undefined" &&
    "geolocation" in navigator &&
    (browserState === "prompt" || browserState === "unknown");

  const effective = useMemo<LatLng | null>(() => {
    if (simulated) {
      const geo = geoById(simulated);
      return { lat: geo.lat, lng: geo.lng };
    }
    return position;
  }, [position, simulated]);

  const nearest = useMemo(() => (effective ? nearestStore(effective) : null), [effective]);

  // Walking in: if the house has something for the guest, it shows. No clock on it.
  // The member's own house is theirs to choose: arriving somewhere else does not change it.
  useEffect(() => {
    if (!courtesiesOn || !account || !nearest?.inside) return;
    const current = storedRef.current;
    if (current.current && !current.current.claimed) return;
    const fresh = courtesyFor(account, nearest.store.id, new Date(), current.seen);
    if (!fresh) return;
    remember({ ...current, current: fresh });
    haptics.select();
    const text = copy.courtesy.catalog[fresh.kind];
    notify(`${copy.brand} · ${storeName(nearest.store.id)}`, `${text.title(storeName(nearest.store.id))}. ${text.detail}`);
  }, [account, courtesiesOn, nearest, remember]);

  const courtesy = stored.current;
  const live = courtesiesOn && !!courtesy && !courtesy.claimed;

  const claim = useCallback(() => {
    const current = storedRef.current.current;
    if (!current || current.claimed) return;
    dispatch({ type: "claimCourtesy", courtesy: current });
    remember({ current: { ...current, claimed: true }, seen: [...storedRef.current.seen, current.id] });
  }, [dispatch, remember]);

  const dismiss = useCallback(() => {
    const current = storedRef.current.current;
    if (!current) return;
    remember({ current: null, seen: [...storedRef.current.seen, current.id] });
  }, [remember]);

  const simulate = useCallback((storeId: StoreId | null) => {
    if (!DEV) return;
    setSimulated(storeId);
    if (storeId) haptics.select();
  }, []);

  const value = useMemo<Api>(
    () => ({ permission, position, nearest, simulated, courtesy, live, ask, promptDue, skipPrompt, simulate, claim, dismiss }),
    [permission, position, nearest, simulated, courtesy, live, ask, promptDue, skipPrompt, simulate, claim, dismiss],
  );

  return <PresenceContext.Provider value={value}>{children}</PresenceContext.Provider>;
}

export function usePresence(): Api {
  const value = useContext(PresenceContext);
  if (!value) throw new Error("Presence provider is missing.");
  return value;
}
