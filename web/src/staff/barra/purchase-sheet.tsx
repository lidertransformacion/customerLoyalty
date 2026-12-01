import { useRef, useState } from "react";

import type { CounterMemberView, RegisterPurchaseResponse } from "@/src/contract/api";
import { TICKET_MAX_COP, TICKET_MIN_COP } from "@/src/data/rules";

import { haptics } from "../../core/haptics";
import { Press } from "../../ui/press";
import { barra } from "../i18n/barra";
import { useStaff } from "../session";
import { displayName } from "./core/member";
import {
  backToEdit,
  failed,
  openPurchase,
  purchaseRequest,
  refusalOnField,
  review,
  startSending,
  succeeded,
  typeAmount,
  typeReceipt,
  type AmountProblem,
  type PurchaseForm,
  type ReceiptProblem,
} from "./core/purchase";
import { refusalText } from "./core/refusal";
import { BarraField, Note } from "./ui";

const copy = barra.purchase;

function receiptText(problem: ReceiptProblem | null): string | null {
  if (problem === "required") return copy.problems.receiptRequired;
  if (problem === "invalid") return copy.problems.receiptInvalid;
  if (problem === "cedula") return copy.problems.receiptCedula;
  if (problem === "taken") return copy.problems.receiptTaken;
  return null;
}

function amountText(problem: AmountProblem | null): string | null {
  if (problem === "required") return copy.problems.amountRequired;
  if (problem === "low") return copy.problems.amountLow(TICKET_MIN_COP);
  if (problem === "high") return copy.problems.amountHigh(TICKET_MAX_COP);
  return null;
}

/**
 * "Registrar compra": the order number and the total, a confirmation that repeats the person,
 * the amount and the order, then the result card. Mounted when the sheet opens, which is when
 * its `Idempotency-Key` is made; every retry of this form sends the same key.
 */
export function PurchaseSheetBody({
  memberRef,
  member,
  onMember,
  onClose,
  onLost,
}: {
  memberRef: string;
  member: CounterMemberView;
  onMember: (member: CounterMemberView) => void;
  onClose: () => void;
  onLost: (text: string) => void;
}) {
  const { api, staff } = useStaff();
  const [form, setForm] = useState<PurchaseForm>(() => openPurchase(api.newKey(), { cedulaLast4: member.cedulaLast4 }));
  const [result, setResult] = useState<RegisterPurchaseResponse | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const sending = useRef(false);
  const name = displayName(member);

  const send = async () => {
    const body = purchaseRequest(form, memberRef);
    if (!body || sending.current) return;
    sending.current = true;
    setRefusal(null);
    setForm(startSending(form));
    const answer = await api.call("counter.registerPurchase", { body, idempotencyKey: form.key });
    sending.current = false;
    if (answer.ok) {
      haptics.success();
      setForm((current) => succeeded(current));
      setResult(answer.data);
      onMember(answer.data.member);
      return;
    }
    haptics.warn();
    const text = refusalText("purchase", answer.error, { role: staff.role, now: Date.now() });
    if (answer.error.code === "member_ref_expired" || answer.error.code === "member_ref_invalid") {
      onLost(text);
      return;
    }
    const next = failed(form.step === "sending" ? form : startSending(form), answer.error.code, answer.error.fields);
    // a refusal about the order or the total is said on that field, not twice
    setRefusal(refusalOnField(next) ? null : text);
    setForm((current) => failed(current, answer.error.code, answer.error.fields));
  };

  if (form.step === "done" && result) {
    const placeStamps = result.stamps.filter((stamp) => stamp.family === "place");
    const storeName = (id: string | null) => staff.stores.find((store) => store.id === id)?.name ?? id ?? "";
    // schema 7: the card that went up (the stamps no longer move a level)
    const levelUp = result.tier ? (result.tier.after !== result.tier.before ? barra.tiers[result.tier.after] : null) : result.level.after !== result.level.before ? barra.levels[result.level.after] : null;
    const tierBonus = result.earned.tierBonus && result.tier ? copy.tierBonus(result.earned.tierBonus, barra.tiers[result.tier.before]) : null;
    return (
      <div data-testid="barra-purchase-done">
        <div className="barra-result">
          <div className="serif barra-result-big" data-testid="barra-purchase-earned">
            {copy.earned(result.earned.total)}
          </div>
          {placeStamps.map((stamp) => (
            <div key={stamp.id} className="barra-result-line" data-testid="barra-purchase-stamp">
              {copy.newStamp(storeName(stamp.storeId))}
            </div>
          ))}
          {tierBonus ? <div className="barra-result-line" data-testid="barra-purchase-tier-bonus">{tierBonus}</div> : null}
          {levelUp ? <div className="barra-result-line" data-testid="barra-purchase-tier-up">{copy.levelUp(levelUp)}</div> : null}
          <div className="barra-result-line muted">{name}</div>
        </div>
        <Press type="button" className="ink-button" onClick={onClose} data-testid="barra-purchase-back">
          {copy.back}
        </Press>
      </div>
    );
  }

  if (form.step === "confirm" || form.step === "sending") {
    const busy = form.step === "sending";
    return (
      <div data-testid="barra-purchase-confirm">
        <div className="kicker">{copy.confirmKicker}</div>
        <dl className="barra-facts">
          <div>
            <dt>{copy.who}</dt>
            <dd data-testid="barra-purchase-confirm-name">{`${name} · •••• ${member.cedulaLast4}`}</dd>
          </div>
          <div>
            <dt>{copy.total}</dt>
            <dd className="serif barra-facts-big" data-testid="barra-purchase-confirm-amount">{`$${form.amount}`}</dd>
          </div>
          <div>
            <dt>{copy.order}</dt>
            <dd data-testid="barra-purchase-confirm-receipt">{form.receipt.trim()}</dd>
          </div>
        </dl>
        <Note text={refusal} testId="barra-purchase-refusal" />
        <div className="staff-sheet-actions">
          <Press type="button" className="ink-button" disabled={busy} onClick={() => void send()} data-testid="barra-purchase-send">
            {busy ? copy.sending : form.failure ? copy.retry : copy.send}
          </Press>
          <Press type="button" className="ghost-button" disabled={busy} onClick={() => setForm(backToEdit(form))} data-testid="barra-purchase-edit">
            {copy.edit}
          </Press>
        </div>
      </div>
    );
  }

  return (
    <form
      className="staff-form"
      style={{ maxWidth: "none" }}
      onSubmit={(event) => {
        event.preventDefault();
        setForm(review(form));
      }}
      data-testid="barra-purchase-form"
    >
      <div className="staff-hint">{`${name} · •••• ${member.cedulaLast4}`}</div>
      <BarraField
        label={copy.receipt}
        value={form.receipt}
        onChange={(value) => {
          setRefusal(null);
          setForm(typeReceipt(form, value));
        }}
        testId="barra-purchase-receipt"
        inputMode="numeric"
        enterKeyHint="next"
        placeholder={copy.receiptPlaceholder}
        hint={copy.receiptHint}
        error={receiptText(form.problems.receipt)}
        maxLength={40}
        autoFocus
      />
      <BarraField
        label={copy.amount}
        value={form.amount}
        onChange={(value) => {
          setRefusal(null);
          setForm(typeAmount(form, value));
        }}
        testId="barra-purchase-amount"
        inputMode="numeric"
        enterKeyHint="go"
        hint={copy.amountHint}
        error={amountText(form.problems.amount)}
        trailing={<span className="barra-currency" aria-hidden="true">COP</span>}
      />
      <Note text={refusal} testId="barra-purchase-refusal" />
      <Press type="submit" className="ink-button" data-testid="barra-purchase-review">
        {copy.review}
      </Press>
    </form>
  );
}
