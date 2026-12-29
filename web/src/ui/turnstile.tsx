import { useEffect, useRef } from "react";

/*
 * Cloudflare Turnstile (29-Dec): the human check before a code is sent, while the house turns it
 * on (`config.otp.turnstileSiteKey`). The script is loaded only then, once per page, and only the
 * site key reaches the browser; the server verifies the token with the secret. A token is spent
 * by one request, so the box is reset after every send (`resetKey`).
 */

declare global {
  interface Window {
    turnstile?: {
      render: (container: HTMLElement, options: TurnstileOptions) => string;
      reset: (widgetId: string) => void;
      remove: (widgetId: string) => void;
    };
    __brujulaTurnstileReady?: () => void;
  }
}

type TurnstileOptions = {
  sitekey: string;
  callback: (token: string) => void;
  "expired-callback"?: () => void;
  "error-callback"?: () => void;
  theme?: "light" | "dark" | "auto";
  size?: "normal" | "flexible" | "compact";
  language?: string;
};

const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit&onload=__brujulaTurnstileReady";

let loading: Promise<void> | null = null;

/** The script, once. Resolves when `window.turnstile` can render. */
function loadTurnstile(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.turnstile) return Promise.resolve();
  if (loading) return loading;
  loading = new Promise<void>((resolve, reject) => {
    window.__brujulaTurnstileReady = () => resolve();
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.async = true;
    script.defer = true;
    script.onerror = () => {
      loading = null;
      reject(new Error("turnstile_script"));
    };
    document.head.appendChild(script);
  });
  return loading;
}

type Props = {
  siteKey: string;
  /** A fresh token, or null when it expired or the widget failed: the button waits for the next one. */
  onToken: (token: string | null) => void;
  /** Change it after every request that spent the token: the box asks again. */
  resetKey: number;
  language: string;
  testId: string;
};

/** The box itself. Mounted only while the house asks for the check; nothing else of Cloudflare's runs in the app. */
export function Turnstile({ siteKey, onToken, resetKey, language, testId }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const onTokenRef = useRef(onToken);
  onTokenRef.current = onToken;

  useEffect(() => {
    let gone = false;
    void loadTurnstile()
      .then(() => {
        if (gone || !box.current || !window.turnstile) return;
        widget.current = window.turnstile.render(box.current, {
          sitekey: siteKey,
          theme: "light",
          size: "flexible",
          language,
          callback: (token) => onTokenRef.current(token),
          "expired-callback": () => onTokenRef.current(null),
          "error-callback": () => onTokenRef.current(null),
        });
      })
      .catch(() => onTokenRef.current(null));
    return () => {
      gone = true;
      if (widget.current && window.turnstile) window.turnstile.remove(widget.current);
      widget.current = null;
    };
  }, [siteKey, language]);

  useEffect(() => {
    if (resetKey > 0 && widget.current && window.turnstile) {
      window.turnstile.reset(widget.current);
      onTokenRef.current(null);
    }
  }, [resetKey]);

  return <div ref={box} data-testid={testId} style={{ minHeight: 65 }} />;
}
