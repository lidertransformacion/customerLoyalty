import { describe, expect, it } from "vitest";

import type { ApiFailure, ApiResult } from "../../../core/api";
import { barra } from "../../i18n/barra";
import { errors } from "../../i18n/errors";
import { afterRefusal, doneVoidText, isStaffCedulaMissing, refusalText, reopensAt, voidBlockedText, type CounterAction } from "./refusal";
import { READ_RETRY_DELAYS_MS, REDEEM_RETRY_DELAYS_MS, withRetries } from "./retry";

function fail(code: ApiFailure["code"], over: Partial<ApiFailure> = {}): ApiFailure {
  return { code, status: 400, fields: {}, retryAfter: null, details: {}, requestId: null, ...over };
}

const cashier = { role: "cashier" as const, firstName: "Laura" };
const lead = { role: "store_lead" as const, firstName: "Laura" };

describe("the counter's sentence for each refusal", () => {
  const r = barra.refusals;

  it("a staff member without a cedula on file is told so, whatever the step", () => {
    const missing = fail("forbidden", { status: 403, details: { reason: "staff_cedula_required" } });
    expect(isStaffCedulaMissing(missing)).toBe(true);
    expect(isStaffCedulaMissing(fail("forbidden", { status: 403 }))).toBe(false);
    for (const action of ["resolve", "void", "purchase", "today", "reset"] as CounterAction[]) {
      expect(refusalText(action, missing, cashier)).toBe("Tu usuario no tiene cédula registrada: pídele al administrador que la agregue.");
    }
  });

  it("the reset code: which limit, when it opens again, and that the admin can issue it (S2)", () => {
    // 30-Nov-2026 15:00 in Bogotá
    const now = Date.parse("2026-11-30T20:00:00.000Z");
    const member = fail("reset_limit", { status: 429, retryAfter: 2 * 3600, details: { limit: "member_cooldown" } });
    const staff = fail("reset_limit", { status: 429, retryAfter: 20 * 3600, details: { limit: "staff_daily" } });
    const memberText = refusalText("reset", member, { ...lead, now });
    expect(memberText).toContain("últimas 24 horas");
    expect(memberText).toMatch(/hoy a las 5:00\u00a0p\.\u00a0?m\. Mientras tanto/);
    // the cool-down holds for everyone, the admin too: nobody is promised
    expect(memberText).not.toContain("administrador");
    expect(memberText).not.toContain("..");
    const staffText = refusalText("reset", staff, { ...lead, now });
    expect(staffText).toMatch(/^Ya generaste 3 códigos, el tope de tu usuario\. Puedes generar otro mañana a las 11:00/);
    expect(staffText).toContain("el administrador puede generarlo");
    // without a clock or a retryAfter, still which limit and who can help
    expect(refusalText("reset", member, lead)).toContain("uno por día");
    expect(refusalText("reset", staff, lead)).toContain("el administrador puede generarlo");
    expect(refusalText("reset", fail("reset_limit", { status: 429 }), lead)).toBe(r.resetLimit);
  });

  it("knows the day the limit opens again, at the store", () => {
    const now = Date.parse("2026-12-01T04:30:00.000Z"); // 11:30 p. m. on the 30th in Bogotá
    expect(reopensAt(now, 3600).day).toBe("tomorrow");
    expect(reopensAt(now, 600).day).toBe("today");
  });

  it("the receipt: the shape, the cedula and the receipt already used", () => {
    expect(refusalText("purchase", fail("receipt_format_invalid", { fields: { receiptRef: "cedula" } }), cashier)).toBe(barra.purchase.problems.receiptCedula);
    expect(refusalText("purchase", fail("receipt_format_invalid", { fields: { receiptRef: "invalid" } }), cashier)).toBe(barra.purchase.problems.receiptInvalid);
    expect(refusalText("purchase", fail("receipt_already_registered"), cashier)).toBe(barra.purchase.problems.receiptTaken);
  });

  it("acting on one's own member account, by step", () => {
    expect(refusalText("idSeen", fail("self_redemption_blocked"), lead)).toBe(r.selfIdSeen);
    expect(refusalText("reset", fail("self_redemption_blocked"), lead)).toBe(r.selfReset);
    expect(refusalText("redeem", fail("self_redemption_blocked"), lead)).toBe(r.selfRedemption);
  });

  it("why a delivered redemption cannot be voided here, and who can (S1)", () => {
    expect(voidBlockedText("lead_daily_limit")).toBe("Ya hiciste 5 anulaciones hoy; pídeselo al administrador.");
    expect(voidBlockedText(null)).toBeNull();
    expect(voidBlockedText(undefined)).toBeNull();
    expect(doneVoidText("lead_daily_limit", "store_lead")).toContain("pídele al administrador");
    expect(doneVoidText("own_handover", "store_lead")).toContain("otro encargado o el administrador");
    // an older server says no reason: the old sentence, which never promises the lead alone
    expect(doneVoidText(null, "cashier")).toBe(barra.done.cashierVoid);
    expect(barra.done.cashierVoid).toContain("administrador");
  });

  it("nobody found reads the same for a cedula, an email or a name", () => {
    expect(refusalText("resolve", fail("member_not_found"), cashier)).toBe(r.nobody);
  });

  it("the code and the presence", () => {
    expect(refusalText("resolve", fail("token_invalid"), cashier)).toBe(r.tokenInvalid);
    expect(refusalText("redeemResolve", fail("token_expired"), cashier)).toBe(r.tokenExpired);
    expect(refusalText("redeemResolve", fail("presence_mismatch"), cashier)).toBe("Ese código es de otra persona. Pídele a Laura que muestre el suyo.");
    expect(refusalText("redeem", fail("presence_expired"), cashier)).toBe(r.presenceExpired);
    expect(refusalText("redeem", fail("presence_used"), cashier)).toBe(r.presenceUsed);
    expect(refusalText("redeem", fail("presence_invalid"), cashier)).toBe(r.presenceInvalid);
  });

  it("the first redemption: the cashier calls the lead, the lead looks at the cedula", () => {
    expect(refusalText("redeem", fail("verification_required", { details: { requiredLevel: 1 } }), cashier)).toBe(r.verificationCashier);
    expect(refusalText("redeem", fail("verification_required", { details: { requiredLevel: 1 } }), lead)).toBe(r.verificationLead);
    expect(refusalText("redeem", fail("verification_required"), { role: "admin", requiredLevel: 2 })).toBe(r.verificationLevel2);
  });

  it("names the cerezas missing, from the server or from the card", () => {
    expect(refusalText("redeem", fail("insufficient_cerezas", { details: { missing: 40 } }), cashier)).toBe("Le faltan 40 cerezas para este premio.");
    expect(refusalText("redeem", fail("insufficient_cerezas"), { ...cashier, missing: 1200 })).toBe("Le faltan 1.200 cerezas para este premio.");
    expect(refusalText("redeem", fail("insufficient_cerezas"), cashier)).toBe(errors.byCode.insufficient_cerezas);
  });

  it("the rules of the day and of one's own account", () => {
    expect(refusalText("redeem", fail("redemption_daily_limit"), cashier)).toBe(r.dailyLimit);
    expect(refusalText("redeem", fail("redemption_already_active"), cashier)).toBe(r.alreadyActive);
    expect(refusalText("consume", fail("self_redemption_blocked"), cashier)).toBe(r.selfRedemption);
  });

  it("a switch that is off says which one", () => {
    expect(refusalText("search", fail("feature_off"), cashier)).toBe(r.searchOff);
    expect(refusalText("redeem", fail("feature_off"), cashier)).toBe(r.redeemOff);
    expect(refusalText("redeemResolve", fail("feature_off"), cashier)).toBe(r.redeemOff);
    expect(refusalText("purchase", fail("feature_off"), cashier)).toBe(errors.byCode.feature_off);
  });

  it("the search", () => {
    expect(refusalText("search", fail("validation_failed", { fields: { name: "too_short" } }), cashier)).toBe(r.nameShort);
    expect(refusalText("search", fail("rate_limited", { retryAfter: 300 }), cashier)).toBe(r.searchThrottle);
  });

  it("voids: own hand-over, the cap, the window, twice", () => {
    expect(refusalText("void", fail("forbidden"), lead)).toBe(r.voidOwn);
    expect(refusalText("void", fail("rate_limited", { retryAfter: 3600 }), lead)).toBe(r.voidCap);
    expect(refusalText("void", fail("void_window_closed"), lead)).toBe(r.voidWindow);
    expect(refusalText("void", fail("already_voided"), lead)).toBe(r.alreadyVoided);
    expect(refusalText("reverse", fail("forbidden"), lead)).toBe(errors.byCode.forbidden);
  });

  it("no answer at all", () => {
    for (const action of ["search", "resolve", "redeem", "purchase"] as CounterAction[]) {
      expect(refusalText(action, fail("network", { status: 0 }), cashier)).toBe(r.offline);
      expect(refusalText(action, fail("timeout", { status: 0 }), cashier)).toBe(r.offline);
    }
  });

  it("anything else is the staff sentence for that code", () => {
    expect(refusalText("purchase", fail("receipt_already_registered"), cashier)).toBe(errors.byCode.receipt_already_registered);
    expect(refusalText("redeem", fail("not_implemented"), cashier)).toBe(errors.byCode.not_implemented);
  });

  it("tells the page what to do with the code and the person", () => {
    expect(afterRefusal(fail("token_expired"))).toBe("rescan");
    expect(afterRefusal(fail("presence_used"))).toBe("rescan");
    expect(afterRefusal(fail("member_ref_expired"))).toBe("lost");
    expect(afterRefusal(fail("redemption_daily_limit"))).toBe("stay");
  });
});

describe("retries", () => {
  function script(results: ApiResult<string>[]) {
    let calls = 0;
    const waits: number[] = [];
    return {
      call: async () => results[Math.min(calls++, results.length - 1)]!,
      wait: async (ms: number) => {
        waits.push(ms);
      },
      get calls() {
        return calls;
      },
      waits,
    };
  }
  const offline: ApiResult<string> = { ok: false, error: fail("network", { status: 0 }) };
  const slow: ApiResult<string> = { ok: false, error: fail("timeout", { status: 0 }) };
  const refused: ApiResult<string> = { ok: false, error: fail("presence_used") };
  const ok: ApiResult<string> = { ok: true, data: "done" };

  it("a redemption tries again at 2, 4 and 8 seconds, then gives up", async () => {
    const s = script([offline, slow, offline, offline]);
    const result = await withRetries(s.call, REDEEM_RETRY_DELAYS_MS, s.wait);
    expect(result.ok).toBe(false);
    expect(s.calls).toBe(4);
    expect(s.waits).toEqual([2000, 4000, 8000]);
  });

  it("stops at the first answer, good or bad", async () => {
    const good = script([offline, ok]);
    expect(await withRetries(good.call, REDEEM_RETRY_DELAYS_MS, good.wait)).toEqual(ok);
    expect(good.calls).toBe(2);
    const bad = script([refused]);
    expect(await withRetries(bad.call, REDEEM_RETRY_DELAYS_MS, bad.wait)).toEqual(refused);
    expect(bad.calls).toBe(1);
  });

  it("a search or a resolve tries once more by itself", async () => {
    const s = script([offline, offline]);
    await withRetries(s.call, READ_RETRY_DELAYS_MS, s.wait);
    expect(s.calls).toBe(2);
  });
});
