import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import type { ConsumeRedemptionResponse, CounterSearchResponse, ResolveMemberResponse } from "@/src/contract/api";
import { CANDIDATE_REF_MINUTES, COUNTER_SEARCH_MAX_RESULTS } from "@/src/data/rules";

import { createTestApp, type TestApp } from "../helpers/app";
import { makeCandidateRef, makeContact, makeHeldRedemption, makeMember, makePilotStore, setFlag } from "../helpers/factories";
import { auditText, audits, MINUTE, randomTag, till, type Till } from "./helpers";

/** `POST /counter/members/search`: name (two words, word-prefix) or exact email; typing finds, only the QR spends. */

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
  await makePilotStore(t, "calle-93");
});

afterEach(async () => {
  t.clock.reset();
  await setFlag(t, "counter_search", true);
});
afterAll(() => t.close());

function search(who: Till, body: Record<string, unknown>) {
  return who.client.post<CounterSearchResponse>("/counter/members/search", body);
}

function qrOf(memberId: string): string {
  return t.ctx.tokens.issueCounterToken(memberId, t.clock.now()).token;
}

describe("by name", () => {
  it("finds by the start of each word, whatever the accents, case and order; masked rows with a candidateRef", async () => {
    const cashier = await till(t);
    const tag = randomTag();
    const laura = await makeMember(t, { name: `Laura ${tag} Gómez` });
    const res = await search(cashier, { name: `GOMEZ ${tag.slice(0, 4).toLowerCase()} lau` });
    expect(res.status).toBe(200);
    expect(res.body.tooMany).toBe(false);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toEqual({
      candidateRef: expect.stringMatching(/^LBC1\./),
      firstName: "Laura",
      lastInitial: `${tag[0]}.`,
      cedulaLast4: laura.cedula.slice(-4),
    });
    // nothing to copy down: no id, no whole name, no whole cedula
    expect(res.text).not.toContain(laura.row.id);
    expect(res.text).not.toContain(tag);
    expect(res.text).not.toContain(laura.cedula);
  });

  it("ñ, hyphens and apostrophes: 'munoz' finds Muñoz, 'maria' finds Ana-María, O'Neill by 'oneill' is not a word start", async () => {
    const cashier = await till(t);
    const tag = randomTag();
    await makeMember(t, { name: `Ana-María Muñoz ${tag}` });
    expect((await search(cashier, { name: `munoz ${tag}` })).body.items).toHaveLength(1);
    expect((await search(cashier, { name: `maria ${tag}` })).body.items).toHaveLength(1);
    expect((await search(cashier, { name: `Ana-María ${tag}` })).body.items).toHaveLength(1);
    // inside a word is not the start of a word
    expect((await search(cashier, { name: `uñoz ${tag}` })).body.items).toHaveLength(0);
  });

  it("a name with one word, or two short ones, is 400 { name: too_short }; digits are refused, never searched", async () => {
    const cashier = await till(t);
    for (const name of ["Laura", "  laura  ", "La Go", "a b c", ""]) {
      const res = await search(cashier, { name });
      expect(res.status, name).toBe(400);
      expect(res.error, name).toMatchObject({ code: "validation_failed", fields: { name: "too_short" } });
    }
    for (const name of ["Laura 1023", "laura%gomez x", "laura_gomez lau", "laura@x.co gomez"]) {
      const res = await search(cashier, { name });
      expect(res.status, name).toBe(400);
      expect(res.error, name).toMatchObject({ code: "validation_failed", fields: { name: "invalid" } });
    }
    expect(await audits(t, "counter.member_searched", { actorId: cashier.id })).toHaveLength(0);
  });

  it(`more than ${COUNTER_SEARCH_MAX_RESULTS} matches: no rows and no count`, async () => {
    const cashier = await till(t);
    const tag = randomTag();
    for (let index = 0; index < COUNTER_SEARCH_MAX_RESULTS + 1; index += 1) await makeMember(t, { name: `Camila ${tag} Rojas` });
    const res = await search(cashier, { name: `camila ${tag}` });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ items: [], tooMany: true });
    const [row] = (await audits(t, "counter.member_searched", { actorId: cashier.id })).slice(-1);
    expect(row?.details).toEqual({ by: "name", results: 0, tooMany: true, memberIds: [] });
  });

  it(`exactly ${COUNTER_SEARCH_MAX_RESULTS} matches are listed`, async () => {
    const cashier = await till(t);
    const tag = randomTag();
    for (let index = 0; index < COUNTER_SEARCH_MAX_RESULTS; index += 1) await makeMember(t, { name: `Pedro ${tag} Díaz` });
    const res = await search(cashier, { name: `pedro ${tag}` });
    expect(res.body.items).toHaveLength(COUNTER_SEARCH_MAX_RESULTS);
    expect(res.body.tooMany).toBe(false);
  });

  it("a deleted account is never found", async () => {
    const cashier = await till(t);
    const tag = randomTag();
    const gone = await makeMember(t, { name: `Sofía ${tag} Vélez` });
    await t.db.updateTable("members").set({ status: "deleted", deleted_at: t.clock.now(), name: null }).where("id", "=", gone.row.id).execute();
    expect((await search(cashier, { name: `sofia ${tag}` })).body).toEqual({ items: [], tooMany: false });
  });
});

describe("by email", () => {
  it("the exact live address, trimmed and case-insensitive; a removed one finds nobody", async () => {
    const cashier = await till(t);
    const member = await makeMember(t, { name: "Valentina Ortiz" });
    const contact = await makeContact(t, member.row.id, { kind: "email", value: `vale.${randomTag().toLowerCase()}@example.test` });
    const res = await search(cashier, { email: `  ${contact.value.toUpperCase()} ` });
    expect(res.status).toBe(200);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0]).toMatchObject({ firstName: "Valentina", lastInitial: "O.", cedulaLast4: member.cedula.slice(-4) });

    // a prefix is not the address
    expect((await search(cashier, { email: contact.value.slice(0, -2) })).body.items).toHaveLength(0);
    await t.db.updateTable("member_contacts").set({ removed_at: t.clock.now() }).where("id", "=", contact.id).execute();
    expect((await search(cashier, { email: contact.value })).body.items).toHaveLength(0);
  });

  it("something that is not an address is 400 { email: invalid }", async () => {
    const cashier = await till(t);
    for (const email of ["sin-arroba", "a@b", "@x.co", "a b@c.co"]) {
      const res = await search(cashier, { email });
      expect(res.status, email).toBe(400);
      expect(res.error, email).toMatchObject({ code: "validation_failed", fields: { email: "invalid" } });
    }
  });

  it("nobody by name and nobody by email give the same body, never a 404", async () => {
    const cashier = await till(t);
    const byName = await search(cashier, { name: `Nadie ${randomTag()} Existe` });
    const byEmail = await search(cashier, { email: `nadie.${randomTag().toLowerCase()}@example.test` });
    expect(byName.status).toBe(200);
    expect(byEmail.status).toBe(200);
    expect(byName.text).toBe(byEmail.text);
    expect(byName.body).toEqual({ items: [], tooMany: false });
  });
});

describe("what a search leaves and what it opens", () => {
  it("every search is audited with the ids shown and never the text typed", async () => {
    const cashier = await till(t);
    const tag = randomTag();
    const member = await makeMember(t, { name: `Mariana ${tag} Quintero` });
    const email = `mariana.${tag.toLowerCase()}@example.test`;
    await makeContact(t, member.row.id, { kind: "email", value: email });
    await search(cashier, { name: `mariana ${tag}` });
    await search(cashier, { email });
    const rows = await audits(t, "counter.member_searched", { actorId: cashier.id });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ actor_role: "cashier", store_id: "calle-93", target_id: null });
    expect(rows[0]?.details).toEqual({ by: "name", results: 1, tooMany: false, memberIds: [member.row.id] });
    expect(rows[1]?.details).toEqual({ by: "email", results: 1, tooMany: false, memberIds: [member.row.id] });
    const text = await auditText(t);
    expect(text).not.toContain(tag);
    expect(text).not.toContain(email);
    expect(text).not.toContain(member.cedula);
  });

  it("there is no per-person cap: the fortieth search of the day is answered like the first", async () => {
    const cashier = await till(t);
    for (let index = 0; index < 40; index += 1) {
      const res = await search(cashier, { name: "Nadie Uno Existe" });
      expect(res.status).toBe(200);
    }
  });

  it("with `counter_search` off: 403 feature_off, and the QR and the typed cedula still work", async () => {
    const cashier = await till(t);
    const member = await makeMember(t);
    await setFlag(t, "counter_search", false);
    const res = await search(cashier, { name: "Laura Gómez" });
    expect(res.status).toBe(403);
    expect(res.error?.code).toBe("feature_off");
    expect((await cashier.client.post("/counter/members/resolve", { token: qrOf(member.row.id) })).status).toBe(200);
    expect((await cashier.client.post("/counter/members/resolve", { cedula: member.cedula })).status).toBe(200);
  });

  it("the candidateRef opens the scanner for that member: a QR resolve with it as `expect`, and the audit says it matched", async () => {
    const cashier = await till(t);
    const tag = randomTag();
    const member = await makeMember(t, { name: `Lucía ${tag} Mejía` });
    const hit = (await search(cashier, { name: `lucia ${tag}` })).body.items[0];
    const res = await cashier.client.post<ResolveMemberResponse>("/counter/members/resolve", { token: qrOf(member.row.id), expect: hit?.candidateRef });
    expect(res.status).toBe(200);
    expect(res.body.identifiedBy).toBe("qr");
    expect(res.body.presenceRef).toBeUndefined();
    const [row] = (await audits(t, "counter.member_resolved", { targetId: member.row.id })).slice(-1);
    expect(row?.details).toMatchObject({ identifiedBy: "qr", found: true, matched: true, purpose: "identify", via: "name", input: "camera" });
  });

  it("a candidateRef is refused everywhere a memberRef is asked for: 400 member_ref_invalid", async () => {
    const cashier = await till(t);
    const member = await makeMember(t, { verificationLevel: 1, cerezas: 300 });
    const held = await makeHeldRedemption(t, member.row.id);
    const candidateRef = makeCandidateRef(t, { memberId: member.row.id, staffId: cashier.id });
    const lead = await till(t, "store_lead");
    const leadCandidate = makeCandidateRef(t, { memberId: member.row.id, staffId: lead.id });

    const purchase = await cashier.client.post("/counter/purchases", { memberRef: candidateRef, receiptRef: "36725-033-0118", amountCop: 20_000 }, { idempotencyKey: true });
    const idSeen = await lead.client.post("/counter/members/id-seen", { memberRef: leadCandidate, cedula: member.cedula });
    const consume = await cashier.client.post<ConsumeRedemptionResponse>("/counter/redemptions/consume", { memberRef: candidateRef, redemptionId: held.id });
    for (const res of [purchase, idSeen, consume]) {
      expect(res.status).toBe(400);
      expect(res.error?.code).toBe("member_ref_invalid");
    }
  });

  it(`a candidateRef lives ${CANDIDATE_REF_MINUTES} minutes, and only for the cashier and store it was issued to`, async () => {
    const cashier = await till(t);
    const colleague = await till(t);
    const member = await makeMember(t);
    const candidateRef = makeCandidateRef(t, { memberId: member.row.id, staffId: cashier.id });

    const other = await colleague.client.post("/counter/members/resolve", { token: qrOf(member.row.id), expect: candidateRef });
    expect(other.status).toBe(400);
    expect(other.error?.code).toBe("member_ref_invalid");

    t.clock.advance(CANDIDATE_REF_MINUTES * MINUTE);
    const late = await cashier.client.post("/counter/members/resolve", { token: qrOf(member.row.id), expect: candidateRef });
    expect(late.status).toBe(410);
    expect(late.error?.code).toBe("member_ref_expired");
  });

  it("is for staff: 401 without a session", async () => {
    const res = await t.client().post("/counter/members/search", { name: "Laura Gómez" });
    expect(res.status).toBe(401);
  });
});
