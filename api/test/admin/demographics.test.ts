import { randomInt } from "node:crypto";

import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AdminCompositionResponse, Gender } from "@/src/contract/api";
import { PERCENT_MIN_RESPONDENTS, SMALL_GROUP } from "@/src/data/rules";

import { suppressAge, suppressGender } from "../../src/domain/analytics";
import { businessDate } from "../../src/lib/time";
import { createTestApp, type TestApp, type TestClient } from "../helpers/app";
import { makeMember, setFlag } from "../helpers/factories";
import { signedInAdmin } from "./helpers";

/**
 * Non-inference of the optional profile details (design D, 4.3 "Suppression"): a group of one to
 * four people never leaves the server, not as a cell and not as the difference of two answers.
 * First the two functions over many generated distributions, then the view itself.
 */

const small = (count: number) => count >= 1 && count < SMALL_GROUP;

/** A count that is often small, sometimes zero, sometimes large. */
function someCount(): number {
  const roll = randomInt(0, 10);
  if (roll < 3) return 0;
  if (roll < 6) return randomInt(1, SMALL_GROUP);
  return randomInt(SMALL_GROUP, 60);
}

describe("suppressGender", () => {
  it("over 500 distributions: no cell of 1 to 4, the cells add up to `of`, and `none` is `of − respondents`", () => {
    for (let n = 0; n < 500; n += 1) {
      const counts: Record<Gender, number> = { woman: someCount(), man: someCount(), non_binary: someCount(), other: someCount() };
      const answered = Object.values(counts).reduce((a, b) => a + b, 0);
      const of = answered + someCount();
      const result = suppressGender(counts, of);
      const label = JSON.stringify({ counts, of });
      expect(result.of, label).toBe(of);
      for (const cell of result.cells) expect(small(cell.count), `${label} ${cell.key}`).toBe(false);
      if (result.sufficient) {
        expect(result.cells.reduce((sum, cell) => sum + cell.count, 0), label).toBe(of);
        expect(result.cells.find((cell) => cell.key === "none")?.count, label).toBe(of - result.respondents);
        // merged groups are sent as `other` only
        if (small(counts.non_binary) || small(counts.other)) expect(result.cells.some((cell) => cell.key === "non_binary"), label).toBe(false);
      } else {
        expect(result.cells, label).toEqual([]);
      }
      // a folded group is in no number: respondents never include it
      if (result.folded) expect(result.respondents, label).toBe(counts.woman + counts.man);
      expect(result.percentages, label).toBe(result.respondents >= PERCENT_MIN_RESPONDENTS);
    }
  });

  it("two distributions that differ only in the size of a folded group give the same answer, byte for byte", () => {
    // other: 1 against 3; "no answer" moves to keep `of`
    const one = suppressGender({ woman: 20, man: 15, non_binary: 0, other: 1 }, 50);
    const three = suppressGender({ woman: 20, man: 15, non_binary: 0, other: 3 }, 50);
    expect(one.folded).toBe(true);
    expect(JSON.stringify(one)).toBe(JSON.stringify(three));
    // also when the two small groups are merged first: 1 + 2 against 2 + 2
    expect(JSON.stringify(suppressGender({ woman: 20, man: 15, non_binary: 1, other: 2 }, 50))).toBe(
      JSON.stringify(suppressGender({ woman: 20, man: 15, non_binary: 2, other: 2 }, 50)),
    );
  });

  it("a main group of 1 to 4 hides the breakdown, and the hidden answer does not say which size", () => {
    const answers = [1, 2, 3, 4].map((women) => JSON.stringify(suppressGender({ woman: women, man: 30 - women, non_binary: 0, other: 0 }, 60)));
    expect(new Set(answers).size).toBe(1);
    const hidden = suppressGender({ woman: 4, man: 26, non_binary: 0, other: 0 }, 60);
    expect(hidden).toMatchObject({ sufficient: false, cells: [], respondents: 30, of: 60 });
  });

  it("percentages from 30 respondents, not at 29", () => {
    expect(suppressGender({ woman: 15, man: 14, non_binary: 0, other: 0 }, 40).percentages).toBe(false);
    expect(suppressGender({ woman: 15, man: 15, non_binary: 0, other: 0 }, 40).percentages).toBe(true);
  });
});

describe("suppressAge", () => {
  const thisYear = 2026;
  it("over 500 distributions: no cell of 1 to 4, and the cells add up to `of` when shown", () => {
    for (let n = 0; n < 500; n += 1) {
      const years: { year: number; members: number }[] = [];
      for (let k = 0; k < randomInt(0, 8); k += 1) years.push({ year: thisYear - randomInt(18, 90), members: someCount() });
      const answered = years.reduce((sum, row) => sum + row.members, 0);
      const of = answered + someCount();
      const result = suppressAge(years, of, thisYear);
      const label = JSON.stringify({ years, of });
      for (const cell of result.cells) expect(small(cell.count), label).toBe(false);
      if (result.sufficient) {
        expect(result.cells.reduce((sum, cell) => sum + cell.count, 0), label).toBe(of);
        expect(result.cells.find((cell) => cell.key === "none")?.count, label).toBe(of - result.respondents);
      } else {
        expect(result.cells, label).toEqual([]);
      }
    }
  });

  it("falls back to the wide bands when a fine band is small", () => {
    const fine = suppressAge(
      [
        { year: thisYear - 20, members: 10 },
        { year: thisYear - 30, members: 10 },
        { year: thisYear - 40, members: 10 },
        { year: thisYear - 50, members: 10 },
        { year: thisYear - 60, members: 10 },
        { year: thisYear - 70, members: 10 },
      ],
      70,
      thisYear,
    );
    expect(fine.granularity).toBe("fine");
    const wide = suppressAge(
      [
        { year: thisYear - 20, members: 3 },
        { year: thisYear - 30, members: 10 },
        { year: thisYear - 40, members: 10 },
        { year: thisYear - 60, members: 10 },
      ],
      40,
      thisYear,
    );
    expect(wide).toMatchObject({ granularity: "wide", sufficient: true });
    expect(wide.cells.map((cell) => cell.key)).toEqual(["18-34", "35-54", "55+", "none"]);
  });
});

describe("the view", () => {
  let t: TestApp;
  let admin: TestClient;

  beforeAll(async () => {
    t = await createTestApp();
    admin = (await signedInAdmin(t)).client;
    const plan: [Gender | null, number | null, string | null][] = [];
    for (let n = 0; n < 10; n += 1) plan.push(["woman", 1990, "calle-93"]);
    for (let n = 0; n < 7; n += 1) plan.push(["man", 1980, "zona-g"]);
    plan.push(["non_binary", 2000, "calle-93"], ["non_binary", 2000, null], ["other", 1970, "zona-g"]);
    for (let n = 0; n < 8; n += 1) plan.push([null, null, n % 2 === 0 ? "calle-93" : null]);
    for (const [gender, birthYear, homeStoreId] of plan) {
      const member = await makeMember(t, { name: "Persona Anónima", ...(homeStoreId ? { homeStoreId } : {}), cerezas: 0 });
      await sql`UPDATE members SET gender = ${gender}, birth_year = ${birthYear} WHERE id = ${member.row.id}`.execute(t.db);
    }
    // a test account: out of every number but these (0003, review S3: the test mark is a knob an
    // admin turns, and a cell that moved with it would give one person's answer away)
    const test = await makeMember(t, { isTest: true, cerezas: 0 });
    await sql`UPDATE members SET gender = 'other' WHERE id = ${test.row.id}`.execute(t.db);
  });

  afterAll(() => t.close());

  it("folds the small group, and says only that it exists", async () => {
    const res = await admin.get<AdminCompositionResponse>("/admin/analytics/members");
    expect(res.status).toBe(200);
    const { gender } = res.body.demographics;
    // non-binary 2 + other 1 + the test account's other 1 = 4: merged, still small, folded into "Sin dato"
    expect(gender).toEqual({
      of: 29,
      respondents: 17,
      sufficient: true,
      percentages: false,
      folded: true,
      cells: [
        { key: "woman", count: 10 },
        { key: "man", count: 7 },
        { key: "other", count: 0 },
        { key: "none", count: 12 },
      ],
    });
    expect(res.body.demographics.enabled).toBe(true);
    // fine bands 25-34 (2) and 55-64 (1) are small, and so is the wide 18-34 (2): nothing is shown
    expect(res.body.demographics.age).toEqual({ of: 29, respondents: 20, sufficient: false, percentages: false, folded: false, cells: [], granularity: "wide" });
  });

  it("is the same whatever the store and the date, and with the question switched off it says so", async () => {
    const base = (await admin.get<AdminCompositionResponse>("/admin/analytics/members")).body.demographics;
    const today = businessDate(t.clock.now());
    for (const query of [{ storeId: "calle-93" }, { storeId: "zona-g" }, { to: today }] as Record<string, string>[]) {
      const other = (await admin.get<AdminCompositionResponse>("/admin/analytics/members", { query })).body;
      expect(JSON.stringify(other.demographics), JSON.stringify(query)).toBe(JSON.stringify(base));
    }
    // the store does change the rest of the view
    expect((await admin.get<AdminCompositionResponse>("/admin/analytics/members", { query: { storeId: "calle-93" } })).body.members).toBe(15);
    await setFlag(t, "profile_details", false);
    const off = (await admin.get<AdminCompositionResponse>("/admin/analytics/members")).body.demographics;
    expect(off.enabled).toBe(false);
    expect(off.gender).toEqual(base.gender);
    await setFlag(t, "profile_details", true);
  });

  it("deleting a member erases their gender and birth year with the rest", async () => {
    const member = await makeMember(t, { name: "Se Va Pronto", cerezas: 0 });
    await sql`UPDATE members SET gender = 'woman', birth_year = 1995, demographics_asked_at = now() WHERE id = ${member.row.id}`.execute(t.db);
    const res = await admin.post(`/admin/members/${member.row.id}/status`, { status: "deleted", reason: "Lo pidió por escrito" });
    expect(res.status).toBe(200);
    const row = await t.db.selectFrom("members").select(["status", "gender", "birth_year", "demographics_asked_at"]).where("id", "=", member.row.id).executeTakeFirstOrThrow();
    expect(row).toEqual({ status: "deleted", gender: null, birth_year: null, demographics_asked_at: null });
  });
});
