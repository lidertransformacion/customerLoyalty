import type { CounterSearchHit } from "@/src/contract/api";
import { COUNTER_SEARCH_MAX_RESULTS } from "@/src/data/rules";

import type { MemberRow } from "../../db/types";
import { findMembersByEmail, nameWords, searchMembersByName } from "../../domain/members";
import { counterName } from "../../domain/views";
import { requestOrigin } from "../../http/auth";
import type { Handler } from "../../http/route";
import { audit } from "../../lib/audit";
import type { CandidateBy } from "../../lib/countertoken";
import { invalidField } from "../../lib/errors";
import { withStaffTurn } from "./members";

/**
 * `POST /counter/members/search`: typing finds, only the QR spends.
 *
 * - `{ email }`: the exact address of a live contact.
 * - `{ name }`: letters, spaces, apostrophes and hyphens only (a digit is refused, never searched);
 *   at least two words of two letters or more, one of them of three or more. Every word must start
 *   a word of the name, accent- and case-insensitive ("gomez lau" finds "Laura Gómez").
 *
 * At most `COUNTER_SEARCH_MAX_RESULTS` rows of first name, surname initial and last four digits,
 * each with a `candidateRef` that opens nothing but the scanner (five minutes, this cashier and
 * store). More than that is `{ items: [], tooMany: true }`, with no count. Nobody is
 * `{ items: [], tooMany: false }`, the same body for a name and for an email: never a 404.
 *
 * No per-person cap (owner, 30-Nov): the switch is the flag `counter_search` (the door checks it),
 * the per-IP limit of every route applies, and every search leaves a line with the ids it showed
 * (`counter.member_searched`), never the text typed. That line answers "who looked this member up".
 */

/** Letters (any script), spaces, apostrophes and hyphens. */
const NAME_CHARACTERS = /^[\p{L}\p{M}' ’-]+$/u;

/** The words of a name worth searching, or the reason it is refused. */
function searchableWords(typed: string): string[] {
  // one spelling of every accent, so "Go\u0301mez" is "Gómez" and not two words
  const name = typed.normalize("NFC");
  if (name === "") throw invalidField("name", "too_short");
  if (!NAME_CHARACTERS.test(name)) throw invalidField("name", "invalid");
  const words = nameWords(name);
  const long = words.filter((word) => [...word].length >= 2);
  if (long.length < 2 || !long.some((word) => [...word].length >= 3)) throw invalidField("name", "too_short");
  return words;
}

export const searchMembers: Handler<"counter.search"> = async ({ staff, storeId, body, ctx, now, request }) => {
  const by: CandidateBy = "email" in body ? "email" : "name";
  // judged before anything is read or written: a refused query leaves no line
  const words = "name" in body ? searchableWords(body.name) : [];

  return withStaffTurn(ctx.db, staff.id, async (trx) => {
    // one more than is shown, to know there are more
    const found: MemberRow[] =
      "email" in body
        ? await findMembersByEmail(trx, body.email, COUNTER_SEARCH_MAX_RESULTS + 1)
        : await searchMembersByName(trx, words, "word_prefix", COUNTER_SEARCH_MAX_RESULTS + 1);
    const tooMany = found.length > COUNTER_SEARCH_MAX_RESULTS;
    const shown = tooMany ? [] : found;

    await audit(trx, {
      action: "counter.member_searched",
      actor: { type: "staff", id: staff.id, role: staff.role },
      storeId,
      ...requestOrigin(request),
      // the ids shown and nothing typed
      details: { by, results: shown.length, tooMany, memberIds: shown.map((member) => member.id) },
      at: now,
    });

    const items: CounterSearchHit[] = shown.map((member) => {
      const face = counterName(member.name);
      return {
        candidateRef: ctx.tokens.issueCandidateRef({ memberId: member.id, staffId: staff.id, storeId, by }, now).candidateRef,
        firstName: face.firstName,
        lastInitial: face.lastInitial,
        cedulaLast4: member.cedula_last4 ?? "",
      };
    });
    return { items, tooMany };
  });
};
