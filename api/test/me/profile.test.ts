import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { MemberExport, MemberSessionResponse, TasteAnswersResponse } from "@/src/contract/api";

import { createTestApp, type TestApp } from "../helpers/app";
import { grantConsent, makeContact, makeHeldRedemption, makeMember, makePilotStore, makePolicy, makePurchase, memberClient, setFlag } from "../helpers/factories";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePolicy(t, "test-1");
  await makePilotStore(t);
});

afterAll(() => t.close());

beforeEach(async () => {
  t.clock.reset();
  await setFlag(t, "taste_questions", true);
});

async function auditOf(action: string, memberId: string) {
  return t.db.selectFrom("audit_log").selectAll().where("action", "=", action).where("target_id", "=", memberId).orderBy("id").execute();
}

async function consentRows(memberId: string, purpose: string) {
  return t.db.selectFrom("consents").selectAll().where("member_id", "=", memberId).where("purpose", "=", purpose as never).orderBy("id").execute();
}

describe("GET /me", () => {
  it("is the member as the server knows them: balance, stamps and level are never the browser's", async () => {
    const member = await makeMember(t, { name: "Camila Restrepo", verificationLevel: 1, homeStoreId: "zona-g" });
    await makePurchase(t, member.row.id, { amountCop: 50_000 });
    const browser = await memberClient(t, member.row.id);
    const res = await browser.get<MemberSessionResponse>("/me");
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({
      id: member.row.id,
      name: "Camila Restrepo",
      cedulaMasked: `•••• ${member.cedula.slice(-4)}`,
      verificationLevel: 1,
      // welcome 100 + ticket 50 + the first stamp of the house 20
      cerezas: 170,
      stampCount: 1,
      visits: 1,
      homeStoreId: "zona-g",
      canRedeem: true,
      activeRedemptionId: null,
    });
    expect(res.body.member.lastPurchaseAt).not.toBeNull();
    expect(res.text).not.toContain(member.cedula);
    expect(res.headers["cache-control"]).toBe("no-store");
  });

  it("is each member's own: one session never shows another member", async () => {
    const one = await makeMember(t, { name: "Uno Primero" });
    const two = await makeMember(t, { name: "Dos Segundo", cerezas: 40 });
    const res = await (await memberClient(t, two.row.id)).get<MemberSessionResponse>("/me");
    expect(res.body.member).toMatchObject({ id: two.row.id, name: "Dos Segundo", cerezas: 40 });
    expect(res.text).not.toContain(one.row.id);
  });

  it("gives the cerezas of a hold that ran out back, and says nothing is waiting", async () => {
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const hold = await makeHeldRedemption(t, member.row.id, { rewardId: "cappuccino" });
    const browser = await memberClient(t, member.row.id);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member).toMatchObject({ cerezas: 0, activeRedemptionId: hold.id });
    t.clock.advance(10 * 60_000 + 1000);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member).toMatchObject({ cerezas: 300, activeRedemptionId: null });
    const row = await t.db.selectFrom("redemptions").select("status").where("id", "=", hold.id).executeTakeFirstOrThrow();
    expect(row.status).toBe("expired");
  });
});

describe("PATCH /me", () => {
  it("changes name, home store and language, and writes who changed what without the name", async () => {
    const member = await makeMember(t, { name: "Nombre Anterior" });
    const browser = await memberClient(t, member.row.id);
    const res = await browser.patch<MemberSessionResponse>("/me", { name: "  Nombre   Nuevo Privado ", homeStoreId: "usaquen", locale: "en" });
    expect(res.status).toBe(200);
    expect(res.body.member).toMatchObject({ name: "Nombre Nuevo Privado", homeStoreId: "usaquen", locale: "en" });

    const audit = await auditOf("member.profile_updated", member.row.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.details).toMatchObject({ changed: ["name", "homeStoreId", "locale"], homeStoreId: "usaquen", locale: "en" });
    expect(JSON.stringify(audit)).not.toContain("Privado");
    expect(t.logText()).not.toContain("Privado");
  });

  it("takes one field at a time, clears the home store with null, and leaves the rest alone", async () => {
    const member = await makeMember(t, { name: "Laura Gómez", homeStoreId: "zona-g" });
    const browser = await memberClient(t, member.row.id);
    expect((await browser.patch<MemberSessionResponse>("/me", { locale: "en" })).body.member).toMatchObject({ name: "Laura Gómez", homeStoreId: "zona-g", locale: "en" });
    expect((await browser.patch<MemberSessionResponse>("/me", { homeStoreId: null })).body.member).toMatchObject({ name: "Laura Gómez", homeStoreId: null, locale: "en" });
  });

  it("writes nothing when nothing changes", async () => {
    const member = await makeMember(t, { name: "Laura Gómez" });
    const browser = await memberClient(t, member.row.id);
    expect((await browser.patch("/me", {})).status).toBe(200);
    expect((await browser.patch("/me", { name: "Laura Gómez", locale: "es" })).status).toBe(200);
    expect(await auditOf("member.profile_updated", member.row.id)).toHaveLength(0);
  });

  it("refuses a store that does not exist or is closed, a bad name, and any field that is not the member's to set", async () => {
    const member = await makeMember(t, { cerezas: 100 });
    const browser = await memberClient(t, member.row.id);
    expect((await browser.patch("/me", { homeStoreId: "no-existe" })).error).toMatchObject({ code: "validation_failed", fields: { homeStoreId: "unknown" } });
    await t.db.updateTable("stores").set({ active: false }).where("id", "=", "calle-85").execute();
    expect((await browser.patch("/me", { homeStoreId: "calle-85" })).error).toMatchObject({ code: "validation_failed", fields: { homeStoreId: "unknown" } });
    await t.db.updateTable("stores").set({ active: true }).where("id", "=", "calle-85").execute();
    expect((await browser.patch("/me", { name: "x" })).error).toMatchObject({ code: "validation_failed", fields: { name: "too_short" } });
    expect((await browser.patch("/me", { locale: "fr" })).error?.code).toBe("validation_failed");

    // the server is the only source of truth: a balance, a level or a verification sent by the browser is refused
    for (const forged of [{ cerezas: 99_999 }, { verificationLevel: 2 }, { stampCount: 12 }, { isTest: true }]) {
      const res = await browser.patch("/me", forged);
      expect(res.status).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
    }
    expect((await browser.get<MemberSessionResponse>("/me")).body.member).toMatchObject({ cerezas: 100, verificationLevel: 0 });
  });
});

describe("PUT /me/consents/:purpose", () => {
  it("grants and withdraws an optional purpose by appending rows; nothing is ever rewritten", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);

    const granted = await browser.put<MemberSessionResponse>("/me/consents/marketing_whatsapp", { granted: true });
    expect(granted.status).toBe(200);
    expect(granted.body.member.consents.marketing_whatsapp).toMatchObject({ granted: true, policyVersion: "test-1" });
    expect(granted.body.member.consents.marketing_email.granted).toBe(false);

    const withdrawn = await browser.put<MemberSessionResponse>("/me/consents/marketing_whatsapp", { granted: false });
    expect(withdrawn.body.member.consents.marketing_whatsapp).toMatchObject({ granted: false, policyVersion: "test-1" });

    const again = await browser.put<MemberSessionResponse>("/me/consents/marketing_whatsapp", { granted: true });
    expect(again.body.member.consents.marketing_whatsapp.granted).toBe(true);

    const rows = await consentRows(member.row.id, "marketing_whatsapp");
    expect(rows.map((row) => row.granted)).toEqual([true, false, true]);
    const session = await t.db.selectFrom("sessions").select("id").where("member_id", "=", member.row.id).executeTakeFirstOrThrow();
    for (const row of rows) expect(row).toMatchObject({ source: "settings", policy_version: "test-1", session_id: session.id });

    const audit = await auditOf("member.consent_changed", member.row.id);
    expect(audit.map((row) => row.details)).toEqual([
      { purpose: "marketing_whatsapp", granted: true, policyVersion: "test-1" },
      { purpose: "marketing_whatsapp", granted: false, policyVersion: "test-1" },
      { purpose: "marketing_whatsapp", granted: true, policyVersion: "test-1" },
    ]);
  });

  it("saying again what already stands writes nothing", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    // never answered and "no": nothing to record
    expect((await browser.put("/me/consents/marketing_sms", { granted: false })).status).toBe(200);
    expect(await consentRows(member.row.id, "marketing_sms")).toHaveLength(0);
    await browser.put("/me/consents/marketing_sms", { granted: true });
    await browser.put("/me/consents/marketing_sms", { granted: true });
    expect(await consentRows(member.row.id, "marketing_sms")).toHaveLength(1);
    // five taps at once are still one answer
    await Promise.all([1, 2, 3, 4, 5].map(() => browser.put("/me/consents/marketing_email", { granted: true })));
    expect(await consentRows(member.row.id, "marketing_email")).toHaveLength(1);
  });

  it("records the same answer again when it is given to a newer policy", async () => {
    const other = await createTestApp();
    try {
      await makePolicy(other, "v1");
      const member = await makeMember(other);
      const browser = await memberClient(other, member.row.id);
      await browser.put("/me/consents/personalisation", { granted: true });
      other.clock.advance(120_000);
      await makePolicy(other, "v2");
      const res = await browser.put<MemberSessionResponse>("/me/consents/personalisation", { granted: true });
      expect(res.body.member.consents.personalisation).toMatchObject({ granted: true, policyVersion: "v2" });
      const rows = await other.db.selectFrom("consents").select("policy_version").where("member_id", "=", member.row.id).orderBy("id").execute();
      expect(rows.map((row) => row.policy_version)).toEqual(["v1", "v2"]);
    } finally {
      await other.close();
    }
  });

  it("refuses 422 consent_required for the three of the required box: they are not withdrawn from a toggle", async () => {
    const member = await makeMember(t);
    await grantConsent(t, member.row.id, "terms");
    const browser = await memberClient(t, member.row.id);
    for (const purpose of ["adult", "data_treatment", "terms"]) {
      for (const granted of [false, true]) {
        const res = await browser.put(`/me/consents/${purpose}`, { granted });
        expect(res.status, purpose).toBe(422);
        expect(res.error?.code).toBe("consent_required");
      }
    }
    expect(await consentRows(member.row.id, "terms")).toHaveLength(1);
  });

  it("refuses a purpose that does not exist and a body that is not a yes or a no", async () => {
    const browser = await memberClient(t, (await makeMember(t)).row.id);
    expect((await browser.put("/me/consents/marketing_fax", { granted: true })).error).toMatchObject({ code: "validation_failed", fields: { "params.purpose": "invalid" } });
    expect((await browser.put("/me/consents/personalisation", { granted: "yes" })).error).toMatchObject({ code: "validation_failed", fields: { granted: "invalid" } });
    expect((await browser.put("/me/consents/personalisation", {})).error).toMatchObject({ code: "validation_failed", fields: { granted: "required" } });
  });

  it("withdrawing personalisation removes the taste answers and the usage events kept under it", async () => {
    const member = await makeMember(t);
    const bystander = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    await browser.put("/me/consents/personalisation", { granted: true });
    await grantConsent(t, bystander.row.id, "personalisation");
    expect((await browser.put("/me/taste-answers", { answers: [{ question: "flavour", answer: "fruity" }] })).status).toBe(200);
    for (const memberId of [member.row.id, bystander.row.id]) {
      await t.db
        .insertInto("member_events")
        .values({ event_id: crypto.randomUUID(), member_id: memberId, type: "screen_view", surface: "/home", occurred_at: t.clock.now() })
        .execute();
    }

    const res = await browser.put<MemberSessionResponse>("/me/consents/personalisation", { granted: false });
    expect(res.body.member.consents.personalisation.granted).toBe(false);
    expect(await t.db.selectFrom("taste_answers").select("question").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
    expect(await t.db.selectFrom("member_events").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
    // somebody else's are untouched, and the proof of both answers stays in the book
    expect(await t.db.selectFrom("member_events").select("id").where("member_id", "=", bystander.row.id).execute()).toHaveLength(1);
    expect(await consentRows(member.row.id, "personalisation")).toHaveLength(2);
    const audit = await auditOf("member.consent_changed", member.row.id);
    expect(audit.at(-1)?.details).toMatchObject({ purpose: "personalisation", granted: false, tasteAnswersRemoved: 1, eventsRemoved: 1 });
  });

  it("cannot record a consent while no policy is published", async () => {
    const empty = await createTestApp();
    try {
      const member = await makeMember(empty);
      const res = await (await memberClient(empty, member.row.id)).put("/me/consents/personalisation", { granted: true });
      expect(res.status).toBe(409);
      // the sign-up's answer to the same situation: the app reloads `/config`
      expect(res.error?.code).toBe("policy_outdated");
      expect(await empty.db.selectFrom("consents").select("id").execute()).toHaveLength(0);
    } finally {
      await empty.close();
    }
  });
});

describe("PUT /me/taste-answers", () => {
  it("stores the answers of a member who granted personalisation, and replaces them the next time", async () => {
    const member = await makeMember(t);
    await grantConsent(t, member.row.id, "personalisation");
    const browser = await memberClient(t, member.row.id);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.nudges).toContain("taste_questions");

    const first = await browser.put<TasteAnswersResponse>("/me/taste-answers", {
      answers: [
        { question: "pairing", answer: "sweet" },
        { question: "coffee_style", answer: "black" },
        { question: "flavour", answer: "fruity" },
      ],
    });
    expect(first.status).toBe(200);
    // in the order the questions are asked, whatever order they arrived in
    expect(first.body.answers.map((answer) => [answer.question, answer.answer])).toEqual([
      ["coffee_style", "black"],
      ["flavour", "fruity"],
      ["pairing", "sweet"],
    ]);
    expect(Date.parse(first.body.answers[0]?.answeredAt ?? "")).not.toBeNaN();
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.nudges).not.toContain("taste_questions");

    const second = await browser.put<TasteAnswersResponse>("/me/taste-answers", { answers: [{ question: "coffee_style", answer: "with_milk" }] });
    expect(second.body.answers.map((answer) => [answer.question, answer.answer])).toEqual([["coffee_style", "with_milk"]]);
    expect(await t.db.selectFrom("taste_answers").select("question").where("member_id", "=", member.row.id).execute()).toHaveLength(1);

    const cleared = await browser.put<TasteAnswersResponse>("/me/taste-answers", { answers: [] });
    expect(cleared.body.answers).toEqual([]);
  });

  it("refuses 422 consent_required without the personalisation consent, also after it was withdrawn", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const body = { answers: [{ question: "flavour", answer: "classic" }] };
    const without = await browser.put("/me/taste-answers", body);
    expect(without.status).toBe(422);
    expect(without.error?.code).toBe("consent_required");

    await browser.put("/me/consents/personalisation", { granted: true });
    expect((await browser.put("/me/taste-answers", body)).status).toBe(200);
    await browser.put("/me/consents/personalisation", { granted: false });
    expect((await browser.put("/me/taste-answers", body)).error?.code).toBe("consent_required");
    expect(await t.db.selectFrom("taste_answers").select("question").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
  });

  it("refuses an answer the question does not have, a question asked twice and anything that is not an answer", async () => {
    const member = await makeMember(t);
    await grantConsent(t, member.row.id, "personalisation");
    const browser = await memberClient(t, member.row.id);
    const bad: unknown[] = [
      { answers: [{ question: "flavour", answer: "black" }] },
      { answers: [{ question: "music", answer: "salsa" }] },
      { answers: [{ question: "flavour", answer: "fruity" }, { question: "flavour", answer: "classic" }] },
      { answers: [{ question: "flavour", answer: "fruity", note: "me gusta el café de mi abuela" }] },
      { answers: "fruity" },
      {},
    ];
    for (const body of bad) {
      const res = await browser.put("/me/taste-answers", body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.error?.code).toBe("validation_failed");
    }
    expect(await t.db.selectFrom("taste_answers").select("question").where("member_id", "=", member.row.id).execute()).toHaveLength(0);
  });

  it("is closed while the taste_questions flag is off", async () => {
    await setFlag(t, "taste_questions", false);
    const member = await makeMember(t);
    await grantConsent(t, member.row.id, "personalisation");
    const res = await (await memberClient(t, member.row.id)).put("/me/taste-answers", { answers: [] });
    expect(res.status).toBe(403);
    expect(res.error).toMatchObject({ code: "feature_off", details: { flag: "taste_questions" } });
  });
});

describe("GET /me/export", () => {
  it("is everything the house holds about the member, and nothing about anybody else", async () => {
    const member = await makeMember(t, { name: "Camila Restrepo", verificationLevel: 1, cerezas: 400 });
    const stranger = await makeMember(t, { name: "Otra Persona" });
    await makePurchase(t, stranger.row.id, { amountCop: 80_000 });
    const browser = await memberClient(t, member.row.id);

    await grantConsent(t, member.row.id, "terms");
    await browser.put("/me/consents/personalisation", { granted: true });
    await browser.put("/me/taste-answers", { answers: [{ question: "pairing", answer: "savoury" }] });
    await makeContact(t, member.row.id, { kind: "phone", value: "+573009876543" });
    await makeContact(t, member.row.id, { kind: "email", value: "camila.privada@example.com" });
    const purchase = await makePurchase(t, member.row.id, { amountCop: 42_000 });
    const hold = await makeHeldRedemption(t, member.row.id, { rewardId: "invite" });
    const eventId = crypto.randomUUID();
    await t.db
      .insertInto("member_events")
      .values({ event_id: eventId, member_id: member.row.id, type: "item_view", surface: "/menu", item_id: "cappuccino", occurred_at: t.clock.now() })
      .execute();

    const res = await browser.get<MemberExport>("/me/export");
    expect(res.status).toBe(200);
    const data = res.body;
    expect(Date.parse(data.exportedAt)).not.toBeNaN();
    expect(data.member).toMatchObject({ id: member.row.id, name: "Camila Restrepo", cerezas: 400 + 42 + 20 - 150 });
    expect(data.consents.map((row) => [row.purpose, row.granted, row.source])).toEqual([
      ["terms", true, "signup"],
      ["personalisation", true, "settings"],
    ]);
    expect(data.consents[0]).toMatchObject({ policyVersion: "test-1", id: expect.stringMatching(/^\d+$/) });
    // the whole ledger, oldest first
    expect(data.ledger.map((row) => row.kind)).toEqual(["welcome", "purchase", "stamp_bonus", "redemption"]);
    expect(data.ledger.at(-1)).toMatchObject({ delta: -150, redemptionId: hold.id });
    expect(data.stamps).toHaveLength(1);
    expect(data.stamps[0]).toMatchObject({ family: "place", key: "place:calle-93" });
    expect(data.purchases).toEqual([
      {
        id: purchase.purchase.id,
        storeId: "calle-93",
        businessDate: purchase.purchase.business_date,
        amountCop: 42_000,
        cerezasEarned: 42,
        stampsEarned: 1,
        status: "posted",
        createdAt: purchase.purchase.created_at.toISOString(),
      },
    ]);
    expect(data.redemptions).toHaveLength(1);
    expect(data.redemptions[0]).toMatchObject({ id: hold.id, rewardId: "invite", cost: 150, status: "held" });
    expect(data.tasteAnswers.map((answer) => [answer.question, answer.answer])).toEqual([["pairing", "savoury"]]);
    expect(data.events).toEqual([{ id: eventId, type: "item_view", at: expect.any(String), surface: "/menu", itemId: "cappuccino", section: null, storeId: null }]);

    // contacts stay masked here too, and no secret of the account is in it
    expect(data.member.contacts.map((contact) => contact.masked)).toEqual(["•••• 6543", "c•••@example.com"]);
    for (const secret of ["+573009876543", "camila.privada", member.cedula, member.row.password_hash ?? "", stranger.row.id, "Otra Persona"]) {
      expect(res.text.includes(secret), secret.slice(0, 10)).toBe(false);
    }

    const audit = await auditOf("member.exported", member.row.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]?.details).toEqual({ ledgerRows: 4, purchases: 1, events: 1 });
  });

  it("is an honest empty export for somebody who just arrived", async () => {
    const member = await makeMember(t, { cerezas: 0 });
    const res = await (await memberClient(t, member.row.id)).get<MemberExport>("/me/export");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ consents: [], ledger: [], stamps: [], purchases: [], redemptions: [], tasteAnswers: [], events: [] });
    expect(res.body.member.cerezas).toBe(0);
  });
});
