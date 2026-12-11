import { useState } from "react";

import { useCopy } from "../i18n";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { nativeCan, toNative, usePushPermission } from "./bridge";

/**
 * The notifications ask, in context: on the receipt of an order that is still being made, inside
 * the app for iPhone and Android. One tap brings the system prompt; nothing shows in a browser, once
 * notifications are on, or after «Ahora no» on this receipt.
 */
export function NotifyAsk({ testId = "notify-ask" }: { testId?: string }) {
  const copy = useCopy();
  const t = copy.nativeShell;
  const permission = usePushPermission();
  const [later, setLater] = useState(false);
  if (!nativeCan("push") || later || permission === "granted" || permission === null) return null;
  return (
    <Glass style={{ width: "100%", padding: 16, marginTop: 18, textAlign: "left" }} data-testid={testId}>
      <div className="serif" style={{ fontSize: 19 }}>{t.notifyTitle}</div>
      {permission === "denied" ? (
        <div style={{ fontSize: 14, color: "var(--smoke)", marginTop: 6, lineHeight: 1.4 }} data-testid={`${testId}-denied`}>{t.notifyDenied}</div>
      ) : (
        <>
          <div style={{ fontSize: 14, color: "var(--smoke)", marginTop: 6, lineHeight: 1.4 }}>{t.notifyBody}</div>
          <div style={{ display: "flex", gap: 10, marginTop: 12, alignItems: "center" }}>
            <Press className="ink-button" onClick={() => toNative({ type: "push-enable" })} data-testid={`${testId}-on`}>{t.notifyOn}</Press>
            <Press quiet onClick={() => setLater(true)} data-testid={`${testId}-later`}>{t.notifyLater}</Press>
          </div>
        </>
      )}
    </Glass>
  );
}
