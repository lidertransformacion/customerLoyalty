import { describe, expect, it } from "vitest";

import { createHash } from "node:crypto";

import { CANDIDATE_REF_MINUTES, COUNTER_TOKEN_SECONDS, MEMBER_REF_MINUTES, PRESENCE_MINUTES } from "@/src/data/rules";

import { CANDIDATE_REF_PREFIX, base32Decode, base32Encode, createCounterTokens, isCandidateRef, tokenProof } from "./countertoken";
import { ApiError } from "./errors";

const key = Buffer.from("unit-test-counter-key-0123456789abcdef");
const tokens = createCounterTokens(key);
const now = new Date("2026-11-30T15:00:00Z");
const later = (seconds: number) => new Date(now.getTime() + seconds * 1000);

const member = "7b0d8c3e-2f4a-4c1b-9e6d-5a1f0c2b3d4e";
const staff = "0f9e8d7c-6b5a-4f3e-8d2c-1b0a9f8e7d6c";
const otherStaff = "11111111-2222-4333-8444-555555555555";

function codeOf(work: () => unknown): string {
  try {
    work();
  } catch (error) {
    return error instanceof ApiError ? error.code : `not an ApiError: ${String(error)}`;
  }
  return "no error";
}

describe("base32", () => {
  it("round-trips bytes of every length", () => {
    for (let length = 0; length < 40; length += 1) {
      const bytes = Buffer.from(Array.from({ length }, (_unused, index) => (index * 37 + 11) % 256));
      const text = base32Encode(bytes);
      expect(text).toMatch(/^[A-Z2-7]*$/);
      expect(base32Decode(text)?.equals(bytes)).toBe(true);
    }
  });

  it("matches the RFC 4648 vectors", () => {
    expect(base32Encode(Buffer.from("foobar"))).toBe("MZXW6YTBOI");
    expect(base32Encode(Buffer.from("fooba"))).toBe("MZXW6YTB");
    expect(base32Decode("MZXW6YTBOI")?.toString()).toBe("foobar");
  });

  it("answers null for a character outside the alphabet", () => {
    expect(base32Decode("MZXW6YTB0I")).toBeNull();
    expect(base32Decode("mzxw")).toBeNull();
  });
});

describe("counter token (the QR on the member's phone)", () => {
  it("is LBT1. plus upper-case base32, and carries the member and nothing readable", () => {
    const { token, expiresAt } = tokens.issueCounterToken(member, now);
    expect(token).toMatch(/^LBT1\.[A-Z2-7]{60}$/);
    expect(expiresAt.getTime() - now.getTime()).toBe(COUNTER_TOKEN_SECONDS * 1000);
    expect(token.toLowerCase()).not.toContain(member.slice(0, 8));
    expect(tokens.verifyCounterToken(token, later(10))).toEqual({ memberId: member, expiresAt, proof: tokenProof(token) });
  });

  it("proves which code was read: sha256 of its one spelling, 16 bytes, the same however the scanner typed it", () => {
    const { token } = tokens.issueCounterToken(member, now);
    const { proof } = tokens.verifyCounterToken(token, later(1));
    expect(proof).toHaveLength(16);
    expect(proof.equals(createHash("sha256").update(token).digest().subarray(0, 16))).toBe(true);
    expect(tokens.verifyCounterToken(`  ${token.toLowerCase()}\n`, later(2)).proof.equals(proof)).toBe(true);
    // the code the app shows one second later is another string, so another proof
    const next = tokens.issueCounterToken(member, later(1)).token;
    expect(next).not.toBe(token);
    expect(tokens.verifyCounterToken(next, later(2)).proof.equals(proof)).toBe(false);
  });

  it("lives 120 seconds", () => {
    const { token } = tokens.issueCounterToken(member, now);
    expect(tokens.verifyCounterToken(token, later(119)).memberId).toBe(member);
    expect(codeOf(() => tokens.verifyCounterToken(token, later(120)))).toBe("token_expired");
    expect(codeOf(() => tokens.verifyCounterToken(token, later(3600)))).toBe("token_expired");
  });

  it("is not single use: a second scan of a live code still works", () => {
    const { token } = tokens.issueCounterToken(member, now);
    expect(tokens.verifyCounterToken(token, later(5)).memberId).toBe(member);
    expect(tokens.verifyCounterToken(token, later(6)).memberId).toBe(member);
  });

  it("survives a scanner that lower-cases or pads it", () => {
    const { token } = tokens.issueCounterToken(member, now);
    expect(tokens.verifyCounterToken(`  ${token.toLowerCase()}\n`, later(1)).memberId).toBe(member);
  });

  it("refuses any altered character", () => {
    const { token } = tokens.issueCounterToken(member, now);
    for (const index of [5, 12, 30, 45, token.length - 1]) {
      const swapped = token[index] === "A" ? "B" : "A";
      const forged = token.slice(0, index) + swapped + token.slice(index + 1);
      expect(codeOf(() => tokens.verifyCounterToken(forged, later(1))), `position ${index}`).toBe("token_invalid");
    }
  });

  it("refuses a later expiry grafted onto a real token, and garbage", () => {
    const first = tokens.issueCounterToken(member, now).token;
    const second = tokens.issueCounterToken(member, later(600)).token;
    // the body of the newer token with the signature of the older one
    const grafted = second.slice(0, -26) + first.slice(-26);
    expect(codeOf(() => tokens.verifyCounterToken(grafted, later(1)))).toBe("token_invalid");
    for (const junk of ["", "LBT1.", "LBT2.AAAA", "libertario:counter:ABC123", "LBT1.!!!!", `LBT1.${"A".repeat(200)}`]) {
      expect(codeOf(() => tokens.verifyCounterToken(junk, now)), junk).toBe("token_invalid");
    }
  });

  it("refuses a token signed with another key", () => {
    const foreign = createCounterTokens(Buffer.from("some-other-counter-key-0123456789abcdef")).issueCounterToken(member, now);
    expect(codeOf(() => tokens.verifyCounterToken(foreign.token, later(1)))).toBe("token_invalid");
  });

  it("refuses a short key", () => {
    expect(() => createCounterTokens(Buffer.from("short"))).toThrow();
  });
});

describe("member reference (what the counter page holds after resolving a member)", () => {
  const holder = { staffId: staff, storeId: "calle-93" };
  const input = { memberId: member, staffId: staff, storeId: "calle-93", identifiedBy: "qr" as const };

  it("round-trips member, staff, store and how they were identified, for ten minutes", () => {
    const { memberRef, expiresAt } = tokens.issueMemberRef(input, now);
    expect(memberRef.startsWith("LBR1.")).toBe(true);
    expect(expiresAt.getTime() - now.getTime()).toBe(MEMBER_REF_MINUTES * 60_000);
    expect(tokens.verifyMemberRef(memberRef, holder, later(599))).toEqual({ ...input, card: false, expiresAt });
    expect(codeOf(() => tokens.verifyMemberRef(memberRef, holder, later(600)))).toBe("member_ref_expired");
  });

  it("remembers that the cedula was typed", () => {
    const { memberRef } = tokens.issueMemberRef({ ...input, identifiedBy: "cedula" }, now);
    expect(tokens.verifyMemberRef(memberRef, holder, later(1)).identifiedBy).toBe("cedula");
    // schema 10: a QR read from a Wallet card stays "qr", and the reference remembers the card
    const viaCard = tokens.issueMemberRef({ ...input, identifiedBy: "qr", card: true }, now).memberRef;
    expect(tokens.verifyMemberRef(viaCard, holder, later(1))).toMatchObject({ identifiedBy: "qr", card: true });
    expect(tokens.verifyMemberRef(tokens.issueMemberRef(input, now).memberRef, holder, later(1)).card).toBe(false);
  });

  it("is worthless to another cashier or at another store", () => {
    const { memberRef } = tokens.issueMemberRef(input, now);
    expect(codeOf(() => tokens.verifyMemberRef(memberRef, { staffId: otherStaff, storeId: "calle-93" }, later(1)))).toBe("member_ref_invalid");
    expect(codeOf(() => tokens.verifyMemberRef(memberRef, { staffId: staff, storeId: "zona-g" }, later(1)))).toBe("member_ref_invalid");
  });

  it("refuses any altered byte, and things that are not references", () => {
    const { memberRef } = tokens.issueMemberRef(input, now);
    for (const index of [6, 20, 40, memberRef.length - 2]) {
      const swapped = memberRef[index] === "A" ? "B" : "A";
      const forged = memberRef.slice(0, index) + swapped + memberRef.slice(index + 1);
      expect(codeOf(() => tokens.verifyMemberRef(forged, holder, later(1))), `position ${index}`).toBe("member_ref_invalid");
    }
    for (const junk of ["", "LBR1.", member, "LBR1.AAAA", "LBR1.$$$", `LBR1.${"A".repeat(400)}`]) {
      expect(codeOf(() => tokens.verifyMemberRef(junk, holder, now)), junk).toBe("member_ref_invalid");
    }
  });

  it("a counter token cannot pass for a member reference, nor the other way round", () => {
    const { token } = tokens.issueCounterToken(member, now);
    const { memberRef } = tokens.issueMemberRef(input, now);
    expect(codeOf(() => tokens.verifyMemberRef(token, holder, later(1)))).toBe("member_ref_invalid");
    expect(codeOf(() => tokens.verifyMemberRef(`LBR1.${token.slice(5)}`, holder, later(1)))).toBe("member_ref_invalid");
    expect(codeOf(() => tokens.verifyCounterToken(memberRef, later(1)))).toBe("token_invalid");
  });
});

describe("candidate reference (a hit of a name or email search at the counter)", () => {
  const holder = { staffId: staff, storeId: "calle-93" };
  const input = { memberId: member, staffId: staff, storeId: "calle-93", by: "name" as const };

  it("is LBC1., carries the member and how they were found, for five minutes, for this cashier and store only", () => {
    const { candidateRef, expiresAt } = tokens.issueCandidateRef(input, now);
    expect(candidateRef.startsWith("LBC1.")).toBe(true);
    expect(expiresAt.getTime() - now.getTime()).toBe(CANDIDATE_REF_MINUTES * 60_000);
    expect(tokens.verifyCandidateRef(candidateRef, holder, later(CANDIDATE_REF_MINUTES * 60 - 1))).toEqual({ memberId: member, by: "name" });
    expect(tokens.verifyCandidateRef(tokens.issueCandidateRef({ ...input, by: "email" }, now).candidateRef, holder, later(1)).by).toBe("email");
    expect(codeOf(() => tokens.verifyCandidateRef(candidateRef, holder, later(CANDIDATE_REF_MINUTES * 60)))).toBe("member_ref_expired");
    expect(codeOf(() => tokens.verifyCandidateRef(candidateRef, { staffId: otherStaff, storeId: "calle-93" }, later(1)))).toBe("member_ref_invalid");
    expect(codeOf(() => tokens.verifyCandidateRef(candidateRef, { staffId: staff, storeId: "zona-g" }, later(1)))).toBe("member_ref_invalid");
  });

  it("is told apart from a memberRef by its spelling alone (the counter's `expect` takes either)", () => {
    const { candidateRef } = tokens.issueCandidateRef(input, now);
    const { memberRef } = tokens.issueMemberRef({ memberId: member, staffId: staff, storeId: "calle-93", identifiedBy: "qr" }, now);
    expect(candidateRef.startsWith(CANDIDATE_REF_PREFIX)).toBe(true);
    expect(isCandidateRef(candidateRef)).toBe(true);
    expect(isCandidateRef(memberRef)).toBe(false);
    expect(isCandidateRef(tokens.issueCounterToken(member, now).token)).toBe(false);
  });

  it("refuses any altered byte and anything that is not one", () => {
    const { candidateRef } = tokens.issueCandidateRef(input, now);
    for (const index of [6, 20, 40, candidateRef.length - 2]) {
      const swapped = candidateRef[index] === "A" ? "B" : "A";
      const forged = candidateRef.slice(0, index) + swapped + candidateRef.slice(index + 1);
      expect(codeOf(() => tokens.verifyCandidateRef(forged, holder, later(1))), `position ${index}`).toBe("member_ref_invalid");
    }
    for (const junk of ["", "LBC1.", member, "LBC1.AAAA", "LBC1.$$$", `LBC1.${"A".repeat(400)}`]) {
      expect(codeOf(() => tokens.verifyCandidateRef(junk, holder, now)), junk).toBe("member_ref_invalid");
    }
  });
});

describe("presence reference (a QR read at the till to hand over a reward)", () => {
  const holder = { staffId: staff, storeId: "calle-93" };
  const proof = Buffer.alloc(16, 7);
  const input = { memberId: member, staffId: staff, storeId: "calle-93", proof, via: "name" as const, input: "keyboard" as const };

  it("is LBP1. and round-trips member, proof, how they were found and how the code arrived, with its expiry", () => {
    const { presenceRef, expiresAt } = tokens.issuePresenceRef(input, now);
    expect(presenceRef.startsWith("LBP1.")).toBe(true);
    expect(expiresAt.getTime() - now.getTime()).toBe(PRESENCE_MINUTES * 60_000);
    const read = tokens.readPresenceRef(presenceRef, holder);
    expect(read).toEqual({ memberId: member, proof, via: "name", input: "keyboard", expiresAt });
    for (const via of ["scan", "cedula", "name", "email"] as const) {
      for (const how of ["camera", "keyboard"] as const) {
        const again = tokens.readPresenceRef(tokens.issuePresenceRef({ ...input, via, input: how }, now).presenceRef, holder);
        expect([again.via, again.input]).toEqual([via, how]);
      }
    }
  });

  it("does not judge time: an old one is still read, and the caller compares expiresAt", () => {
    const { presenceRef, expiresAt } = tokens.issuePresenceRef(input, now);
    expect(tokens.readPresenceRef(presenceRef, holder).expiresAt).toEqual(expiresAt);
  });

  it("is presence_invalid for another cashier, another store, an altered byte or anything else", () => {
    const { presenceRef } = tokens.issuePresenceRef(input, now);
    expect(codeOf(() => tokens.readPresenceRef(presenceRef, { staffId: otherStaff, storeId: "calle-93" }))).toBe("presence_invalid");
    expect(codeOf(() => tokens.readPresenceRef(presenceRef, { staffId: staff, storeId: "zona-g" }))).toBe("presence_invalid");
    for (const index of [6, 20, 40, 70, presenceRef.length - 2]) {
      const swapped = presenceRef[index] === "A" ? "B" : "A";
      const forged = presenceRef.slice(0, index) + swapped + presenceRef.slice(index + 1);
      expect(codeOf(() => tokens.readPresenceRef(forged, holder)), `position ${index}`).toBe("presence_invalid");
    }
    for (const junk of ["", "LBP1.", member, "LBP1.AAAA", "LBP1.$$$", `LBP1.${"A".repeat(400)}`]) {
      expect(codeOf(() => tokens.readPresenceRef(junk, holder)), junk).toBe("presence_invalid");
    }
  });

  it("refuses a proof that is not 16 bytes when issuing", () => {
    expect(() => tokens.issuePresenceRef({ ...input, proof: Buffer.alloc(8) }, now)).toThrow();
  });
});

describe("no blob passes for another", () => {
  it("a candidate, a presence, a member reference and a counter token are each refused where another is expected", () => {
    const holder = { staffId: staff, storeId: "calle-93" };
    const { token } = tokens.issueCounterToken(member, now);
    const { memberRef } = tokens.issueMemberRef({ memberId: member, staffId: staff, storeId: "calle-93", identifiedBy: "qr" }, now);
    const { candidateRef } = tokens.issueCandidateRef({ memberId: member, staffId: staff, storeId: "calle-93", by: "name" }, now);
    const { presenceRef } = tokens.issuePresenceRef({ memberId: member, staffId: staff, storeId: "calle-93", proof: Buffer.alloc(16, 1), via: "scan", input: "camera" }, now);
    const body = (blob: string) => blob.slice(5);

    for (const blob of [token, memberRef, presenceRef, `LBC1.${body(memberRef)}`, `LBC1.${body(presenceRef)}`]) {
      expect(codeOf(() => tokens.verifyCandidateRef(blob, holder, later(1))), blob.slice(0, 5)).toBe("member_ref_invalid");
    }
    for (const blob of [token, memberRef, candidateRef, `LBP1.${body(memberRef)}`, `LBP1.${body(candidateRef)}`]) {
      expect(codeOf(() => tokens.readPresenceRef(blob, holder)), blob.slice(0, 5)).toBe("presence_invalid");
    }
    for (const blob of [candidateRef, presenceRef, `LBR1.${body(candidateRef)}`, `LBR1.${body(presenceRef)}`]) {
      expect(codeOf(() => tokens.verifyMemberRef(blob, holder, later(1))), blob.slice(0, 5)).toBe("member_ref_invalid");
    }
    for (const blob of [candidateRef, presenceRef]) {
      expect(codeOf(() => tokens.verifyCounterToken(blob, later(1)))).toBe("token_invalid");
    }
  });
});
