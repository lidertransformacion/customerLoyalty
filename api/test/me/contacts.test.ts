import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { AddContactResponse, MemberSessionResponse } from "@/src/contract/api";

import { normaliseContact } from "../../src/modules/me/contacts";
import { createTestApp, type TestApp } from "../helpers/app";
import { makeMember, memberClient } from "../helpers/factories";

let t: TestApp;

beforeAll(async () => {
  t = await createTestApp();
});

afterAll(() => t.close());

beforeEach(() => t.clock.reset());

async function liveContacts(memberId: string) {
  return t.db.selectFrom("member_contacts").selectAll().where("member_id", "=", memberId).where("removed_at", "is", null).orderBy("kind", "desc").execute();
}

describe("POST /me/contacts", () => {
  it("stores a phone, unverified, and only ever shows it masked", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    expect((await browser.get<MemberSessionResponse>("/me")).body.member.nudges).toContain("add_contact");

    const res = await browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: "+57 300 123-4567" });
    expect(res.status).toBe(201);
    expect(res.body.contact).toMatchObject({ kind: "phone", masked: "•••• 4567", verified: false });
    expect(res.body.contact.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.body.member.contacts).toEqual([res.body.contact]);
    expect(res.body.member.nudges).not.toContain("add_contact");
    expect(res.text).not.toContain("3001234567");

    const rows = await liveContacts(member.row.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "phone", value: "+573001234567", verified_at: null });

    const audit = await t.db.selectFrom("audit_log").selectAll().where("action", "=", "member.contact_added").where("target_id", "=", member.row.id).execute();
    expect(audit).toHaveLength(1);
    expect(audit[0]?.details).toEqual({ kind: "phone", contactId: res.body.contact.id, replacedContactId: null });
  });

  it("stores an email in lower case and masks it", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const res = await browser.post<AddContactResponse>("/me/contacts", { kind: "email", value: "  Santiago.Privado@Gmail.com " });
    expect(res.status).toBe(201);
    expect(res.body.contact).toMatchObject({ kind: "email", masked: "s•••@gmail.com", verified: false });
    expect((await liveContacts(member.row.id))[0]?.value).toBe("santiago.privado@gmail.com");
    expect(res.text.toLowerCase()).not.toContain("santiago.privado");
  });

  it("keeps one of each kind: a new one replaces the previous, which stays on file as removed", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const first = await browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: "+573001234568" });
    await browser.post("/me/contacts", { kind: "email", value: "uno@example.com" });
    const second = await browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: "3109998877" });
    expect(second.status).toBe(201);
    expect(second.body.contact.id).not.toBe(first.body.contact.id);
    // phone first, then email
    expect(second.body.member.contacts.map((contact) => contact.masked)).toEqual(["•••• 8877", "u•••@example.com"]);

    const all = await t.db.selectFrom("member_contacts").selectAll().where("member_id", "=", member.row.id).execute();
    expect(all).toHaveLength(3);
    expect(all.find((row) => row.id === first.body.contact.id)?.removed_at).not.toBeNull();
    expect((await liveContacts(member.row.id)).map((row) => row.value)).toEqual(["+573109998877", "uno@example.com"]);

    const audit = await t.db.selectFrom("audit_log").select("details").where("action", "=", "member.contact_added").where("target_id", "=", member.row.id).orderBy("id").execute();
    expect(audit.at(-1)?.details).toMatchObject({ kind: "phone", replacedContactId: first.body.contact.id });
  });

  it("the same value again is the same contact: nothing is replaced, nothing is written", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const first = await browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: "+573001234569" });
    const again = await browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: "300 123 4569" });
    expect(again.status).toBe(201);
    expect(again.body.contact.id).toBe(first.body.contact.id);
    expect(await t.db.selectFrom("member_contacts").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(1);
  });

  it("refuses what is not a phone or an email", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const bad: [string, string][] = [
      ["phone", "12345"],
      ["phone", "+0573001234567"],
      ["phone", "tres cero cero"],
      ["phone", "laura@example.com"],
      ["email", "sin-arroba.example.com"],
      ["email", "a@b"],
      ["email", "dos @example.com"],
      ["email", "+573001234567"],
    ];
    for (const [kind, value] of bad) {
      const res = await browser.post("/me/contacts", { kind, value });
      expect(res.status, value).toBe(400);
      expect(res.error).toMatchObject({ code: "validation_failed", fields: { value: "invalid" } });
    }
    expect((await browser.post("/me/contacts", { kind: "fax", value: "+573001234567" })).error).toMatchObject({ code: "validation_failed", fields: { kind: "invalid" } });
    expect((await browser.post("/me/contacts", { kind: "phone" })).error).toMatchObject({ code: "validation_failed", fields: { value: "required" } });
    expect(await liveContacts(member.row.id)).toHaveLength(0);
  });

  it("0016: a phone that is another account's live contact is 409 phone_taken, and the previous one stays", async () => {
    const owner = await makeMember(t);
    expect((await (await memberClient(t, owner.row.id)).post("/me/contacts", { kind: "phone", value: "+573001234571" })).status).toBe(201);
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    expect((await browser.post("/me/contacts", { kind: "phone", value: "+573001234572" })).status).toBe(201);
    const res = await browser.post("/me/contacts", { kind: "phone", value: "300 123 4571" });
    expect(res.status).toBe(409);
    expect(res.error?.code).toBe("phone_taken");
    expect((await liveContacts(member.row.id)).map((row) => row.value)).toEqual(["+573001234572"]);
    expect((await liveContacts(owner.row.id)).map((row) => row.value)).toEqual(["+573001234571"]);
  });

  it("several at once for one member leave exactly one live contact of that kind", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const answers = await Promise.all(
      ["+573001110001", "+573001110002", "+573001110003", "+573001110004"].map((value) => browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value })),
    );
    for (const answer of answers) expect(answer.status).toBe(201);
    expect(await liveContacts(member.row.id)).toHaveLength(1);
    expect(await t.db.selectFrom("member_contacts").select("id").where("member_id", "=", member.row.id).execute()).toHaveLength(4);
  });

  it("never lets the value reach the logs or the audit log", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    await browser.post("/me/contacts", { kind: "phone", value: "+573215550199" });
    await browser.post("/me/contacts", { kind: "email", value: "muy.privado@example.org" });
    await browser.post("/me/contacts", { kind: "email", value: "no es un correo privado" });
    const logs = t.logText();
    const audit = JSON.stringify(await t.db.selectFrom("audit_log").selectAll().execute());
    for (const secret of ["3215550199", "muy.privado", "no es un correo privado"]) {
      expect(logs.includes(secret)).toBe(false);
      expect(audit.includes(secret)).toBe(false);
    }
  });
});

describe("DELETE /me/contacts/:id", () => {
  it("removes the member's own contact", async () => {
    const member = await makeMember(t);
    const browser = await memberClient(t, member.row.id);
    const added = await browser.post<AddContactResponse>("/me/contacts", { kind: "email", value: "laura@example.com" });
    const res = await browser.delete(`/me/contacts/${added.body.contact.id}`);
    expect(res.status).toBe(204);
    expect(res.text).toBe("");

    const me = await browser.get<MemberSessionResponse>("/me");
    expect(me.body.member.contacts).toEqual([]);
    expect(me.body.member.nudges).toContain("add_contact");
    const row = await t.db.selectFrom("member_contacts").selectAll().where("id", "=", added.body.contact.id).executeTakeFirstOrThrow();
    expect(row.removed_at).not.toBeNull();
    const audit = await t.db.selectFrom("audit_log").select("details").where("action", "=", "member.contact_removed").where("target_id", "=", member.row.id).execute();
    expect(audit.map((entry) => entry.details)).toEqual([{ kind: "email", contactId: added.body.contact.id }]);

    // gone is gone: a second delete finds nothing, and a new one can be added
    expect((await browser.delete(`/me/contacts/${added.body.contact.id}`)).status).toBe(404);
    expect((await browser.post("/me/contacts", { kind: "email", value: "laura@example.com" })).status).toBe(201);
  });

  it("0016: the phone of an account without a password is its door: 403 forbidden phone_is_door, and a new phone can replace it", async () => {
    const member = await makeMember(t);
    await t.db.updateTable("members").set({ password_hash: null }).where("id", "=", member.row.id).execute();
    const browser = await memberClient(t, member.row.id);
    const added = await browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: "3009990001" });
    expect(added.status).toBe(201);
    const refused = await browser.delete(`/me/contacts/${added.body.contact.id}`);
    expect(refused.status).toBe(403);
    expect(refused.error).toMatchObject({ code: "forbidden", details: { reason: "phone_is_door" } });
    expect((await liveContacts(member.row.id)).map((row) => row.value)).toEqual(["+573009990001"]);
    // an email is not the door: it goes
    const email = await browser.post<AddContactResponse>("/me/contacts", { kind: "email", value: "laura.puerta@example.com" });
    expect((await browser.delete(`/me/contacts/${email.body.contact.id}`)).status).toBe(204);
    // a new phone replaces the door, so the account is never left without one
    const replaced = await browser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: "3009990002" });
    expect(replaced.status).toBe(201);
    expect(replaced.body.member.contacts.map((contact) => contact.masked)).toEqual(["•••• 0002"]);
  });

  it("somebody else's contact is not found, exactly like one that never existed", async () => {
    const owner = await makeMember(t);
    const ownerBrowser = await memberClient(t, owner.row.id);
    const added = await ownerBrowser.post<AddContactResponse>("/me/contacts", { kind: "phone", value: "+573001234570" });
    const other = await memberClient(t, (await makeMember(t)).row.id);

    const theirs = await other.delete(`/me/contacts/${added.body.contact.id}`);
    const nobodys = await other.delete(`/me/contacts/${crypto.randomUUID()}`);
    expect(theirs.status).toBe(404);
    expect(nobodys.status).toBe(404);
    expect(theirs.error?.code).toBe("not_found");
    expect(theirs.error?.message).toBe(nobodys.error?.message);
    expect(await liveContacts(owner.row.id)).toHaveLength(1);

    expect((await other.delete("/me/contacts/not-a-uuid")).error).toMatchObject({ code: "validation_failed", fields: { "params.id": "invalid" } });
  });
});

describe("normaliseContact", () => {
  it("gives a phone its one spelling", () => {
    expect(normaliseContact("phone", "+573001234567")).toBe("+573001234567");
    expect(normaliseContact("phone", " +57 (300) 123-45.67 ")).toBe("+573001234567");
    expect(normaliseContact("phone", "3001234567")).toBe("+573001234567");
    expect(normaliseContact("phone", "+14155550100")).toBe("+14155550100");
    for (const bad of ["", "6011234567", "573001234567", "+57300", "+5730012345678901234", "++573001234567"]) {
      expect(normaliseContact("phone", bad), bad).toBeNull();
    }
  });

  it("gives an email its one spelling", () => {
    expect(normaliseContact("email", " Laura.Gomez@Example.COM ")).toBe("laura.gomez@example.com");
    for (const bad of ["", "laura", "laura@", "@example.com", "laura@example", "la ura@example.com", "a@b@c.com", `${"x".repeat(250)}@example.com`]) {
      expect(normaliseContact("email", bad), bad.slice(0, 20)).toBeNull();
    }
  });
});
