import { useState } from "react";

import {
  REDEMPTION_VOID_REASONS,
  REVERSAL_REASONS,
  type CounterMemberView,
  type RedemptionVoidReason,
  type ReversalReason,
} from "@/src/contract/api";
import type { RewardId } from "@/src/data/rules";

import { normaliseCedula } from "../../core/forms";
import { haptics } from "../../core/haptics";
import { Press } from "../../ui/press";
import { barra } from "../i18n/barra";
import { useStaff } from "../session";
import { displayName, firstNameOf } from "./core/member";
import { refusalText } from "./core/refusal";
import { BarraField, Choices, Note } from "./ui";

/* ------------------------------------------------------------------ */
/* Marcar cédula vista (lead, admin)                                  */
/* ------------------------------------------------------------------ */

/** The lead looks at the physical cedula and types its number: verification level 1. */
export function IdSeenSheetBody({
  memberRef,
  member,
  onDone,
  onLost,
}: {
  memberRef: string;
  member: CounterMemberView;
  onDone: (member: CounterMemberView) => void;
  onLost: (text: string) => void;
}) {
  const { api, staff } = useStaff();
  const copy = barra.idSeen;
  const [cedula, setCedula] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const digits = normaliseCedula(cedula);
    if (!digits) {
      setProblem(copy.invalid);
      return;
    }
    setBusy(true);
    const result = await api.call("counter.idSeen", { body: { memberRef, cedula: digits } });
    setBusy(false);
    if (result.ok) {
      haptics.success();
      setCedula("");
      onDone(result.data.member);
      return;
    }
    haptics.warn();
    const text = refusalText("idSeen", result.error, { role: staff.role });
    if (result.error.code === "member_ref_expired" || result.error.code === "member_ref_invalid") onLost(text);
    else setProblem(text);
  };

  return (
    <form
      className="staff-form"
      style={{ maxWidth: "none" }}
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      data-testid="barra-idseen-form"
    >
      <p className="staff-lead" style={{ margin: 0 }}>{copy.lead(firstNameOf(member))}</p>
      <BarraField
        label={copy.field}
        value={cedula}
        onChange={(value) => {
          setProblem(null);
          setCedula(value);
        }}
        testId="barra-idseen-cedula"
        inputMode="numeric"
        enterKeyHint="done"
        maxLength={20}
        error={problem}
        autoFocus
      />
      <Press type="submit" className="ink-button" disabled={busy} data-testid="barra-idseen-submit">
        {busy ? copy.busy : copy.submit}
      </Press>
    </form>
  );
}

/* ------------------------------------------------------------------ */
/* Anular: a redemption (lead, admin) or a purchase                   */
/* ------------------------------------------------------------------ */

export type VoidTarget =
  | { kind: "redemption"; id: string; rewardId: RewardId; cost: number; name: string }
  | { kind: "purchase"; id: string; amountCop: number; cerezas: number; name: string };

/**
 * The reason, and a note when the reason is "Otro motivo". A redemption voided by a lead gives
 * the cerezas back but not the day's allowance; a purchase reversed takes its cerezas away.
 */
export function VoidSheetBody({ target, onDone, onCancel }: { target: VoidTarget; onDone: (text: string) => void; onCancel: () => void }) {
  const { api, staff } = useStaff();
  const copy = barra.void;
  const [reason, setReason] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const options =
    target.kind === "redemption"
      ? REDEMPTION_VOID_REASONS.map((id) => ({ id: id as string, label: copy.redemptionReasons[id] }))
      : REVERSAL_REASONS.map((id) => ({ id: id as string, label: copy.purchaseReasons[id] }));

  const submit = async () => {
    if (!reason) return;
    const text = note.trim();
    if (reason === "other" && text === "") {
      setProblem(copy.noteMissing);
      return;
    }
    setBusy(true);
    setRefusal(null);
    const noteField = text ? { note: text } : {};
    const result =
      target.kind === "redemption"
        ? await api.call("counter.voidRedemption", { params: { id: target.id }, body: { reason: reason as RedemptionVoidReason, ...noteField } })
        : await api.call("counter.reversePurchase", { params: { id: target.id }, body: { reason: reason as ReversalReason, ...noteField } });
    setBusy(false);
    if (result.ok) {
      haptics.success();
      onDone(target.kind === "redemption" ? copy.redemptionDone(target.name, target.cost) : copy.purchaseDone);
      return;
    }
    haptics.warn();
    setRefusal(refusalText(target.kind === "redemption" ? "void" : "reverse", result.error, { role: staff.role }));
  };

  return (
    <div data-testid="barra-void">
      <p className="staff-lead" style={{ margin: 0 }} data-testid="barra-void-lead">
        {target.kind === "redemption"
          ? copy.redemptionLead(barra.rewards[target.rewardId].name, target.name, target.cost)
          : copy.purchaseLead(target.name, target.amountCop, target.cerezas)}
      </p>
      <div className="kicker" style={{ margin: "16px 0 8px" }}>{copy.reason}</div>
      <Choices
        options={options}
        value={reason}
        onChange={(value) => {
          setReason(value);
          setProblem(null);
        }}
        testId="barra-void-reason"
      />
      {reason === "other" ? (
        <div style={{ marginTop: 12 }}>
          <BarraField
            label={copy.note}
            value={note}
            onChange={(value) => {
              setNote(value);
              setProblem(null);
            }}
            testId="barra-void-note"
            hint={copy.noteHint}
            error={problem}
            maxLength={200}
          />
        </div>
      ) : null}
      <Note text={refusal} testId="barra-void-refusal" />
      <div className="staff-sheet-actions">
        <Press type="button" className="ink-button" disabled={!reason || busy} onClick={() => void submit()} data-testid="barra-void-submit">
          {busy ? copy.busy : copy.submit}
        </Press>
        <Press type="button" className="ghost-button" disabled={busy} onClick={onCancel} data-testid="barra-void-cancel">
          {copy.cancel}
        </Press>
      </div>
    </div>
  );
}

/** The person as the lists of the counter print them. */
export function personOf(entry: { memberFirstName: string; memberLastInitial: string }): string {
  return displayName({ firstName: entry.memberFirstName, lastInitial: entry.memberLastInitial });
}
