import { useState } from "react";
import { useNavigate } from "react-router";

import type { Group } from "../core/chile";
import { useCopy } from "../i18n";
import { lineLabel } from "../sheets/minimal";
import { useAccount } from "../state/account";
import { Press } from "../ui/press";

/**
 * The house account under a product in the wide shop's panel: the same actions as the dock of
 * the product page. Signed in, it adds the chosen size or blend to the order kept on the phone
 * and goes to the order; signed out, it leads to creating an account. Only the full build
 * mounts it; the menu-only build has no account.
 */
export function OrderActions({ group }: { group: Group }) {
  const copy = useCopy();
  const navigate = useNavigate();
  const { account, dispatch } = useAccount();
  const [chosen, setChosen] = useState(group.lines[0]?.id ?? "");
  const line = group.lines.find((entry) => entry.id === chosen) ?? group.lines[0];
  if (!line) return null;

  if (!account) {
    return (
      <div className="st-panel-foot">
        <Press className="ink-button" onClick={() => navigate("/signup")} data-testid="panel-signup">
          {copy.order.createAccount}
        </Press>
      </div>
    );
  }

  const inOrder = account.order.find((entry) => entry.itemId === line.id)?.quantity ?? 0;
  return (
    <div className="st-panel-foot" data-testid="panel-order">
      {group.lines.length > 1 ? (
        <div className="st-panel-picks">
          {group.lines.map((entry) => (
            <Press key={entry.id} quiet className={`chip${entry.id === line.id ? " active" : ""}`} onClick={() => setChosen(entry.id)} aria-pressed={entry.id === line.id} data-testid={`panel-line-${entry.id}`}>
              {lineLabel(entry, group, copy)}
            </Press>
          ))}
        </div>
      ) : null}
      <div className="st-panel-actions">
        <Press className="ink-button" onClick={() => dispatch({ type: "addToTable", itemId: line.id })} data-testid="panel-add">
          {copy.menu.addToTable}
          {inOrder ? <span style={{ background: "#fff", color: "var(--ink)", borderRadius: 999, padding: "2px 9px", fontSize: 13 }}>{inOrder}</span> : null}
        </Press>
        <Press className="ghost-button" style={{ width: "auto", padding: "0 18px" }} onClick={() => navigate("/table")} aria-label={copy.order.title} data-testid="panel-go-order">
          →
        </Press>
      </div>
    </div>
  );
}
