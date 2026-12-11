import { useEffect, useRef } from "react";
import { useNavigate } from "react-router";

import { useAccount } from "../state/account";
import { api } from "../state/config";
import { native, nativeCan, onNative, toNative } from "./bridge";

/**
 * What the app for iPhone and Android adds to the member's web app. Mounted once, in `MemberApp`;
 * renders nothing, and does nothing in a browser.
 *
 * - Signed in: asks the app for the push token (never a prompt here; the prompt comes from a tap,
 *   `push-enable`) and registers it with the member's session. Signing out revokes it on the server.
 * - A tapped notification opens its page through the router.
 * - Back in front: the page reads the server again, as when a browser tab becomes visible.
 * - The card on the phone's home screen: when what the card shows changes (level, seals, cerezas,
 *   name), the app is told to photograph it again (`card-stage.tsx`); signed out, to clear it.
 */
export function NativeBridge() {
  const { status, account } = useAccount();
  const navigate = useNavigate();
  const registered = useRef<string | null>(null);

  useEffect(() => {
    if (!native) return;
    return onNative((message) => {
      switch (message.type) {
        case "navigate":
          if (message.path.startsWith("/") && !message.path.startsWith("//")) navigate(message.path);
          break;
        case "resume":
          document.dispatchEvent(new Event("visibilitychange"));
          break;
        case "push-token":
          if (registered.current === message.token) break;
          registered.current = message.token;
          void api
            .call("push.register", { body: { token: message.token, platform: message.platform, appVersion: message.appVersion } })
            .then((result) => {
              if (!result.ok) registered.current = null;
            });
          break;
      }
    });
  }, [navigate]);

  useEffect(() => {
    if (!native) return;
    if (status === "member") toNative({ type: "push-sync" });
    else registered.current = null;
  }, [status]);

  const cardKey = account ? [account.tier?.current ?? "cafe", account.stamps, account.points, account.name, account.cedulaMasked, account.createdAt].join("|") : null;
  useEffect(() => {
    if (!nativeCan("card-widget")) return;
    if (status === "member" && cardKey) toNative({ type: "card-changed", key: cardKey });
    else if (status === "guest") toNative({ type: "card-changed", key: null });
  }, [status, cardKey]);

  return null;
}
