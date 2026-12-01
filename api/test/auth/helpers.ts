import type { SignupRequest } from "@/src/contract/api";

import { withMemberLock } from "../../src/db/tx";
import { issuePasswordReset } from "../../src/domain/resets";
import type { TestApp } from "../helpers/app";
import { makeStaff, randomCedula } from "../helpers/factories";

/** Helpers only the auth tests use. */

export const GOOD_PASSWORD = "cafetal de la sierra 77";

/** A whole, valid sign-up form: the required box ticked, the optional ones as they start (unticked). */
export function signupForm(overrides: Omit<Partial<SignupRequest>, "consents"> & { consents?: Partial<SignupRequest["consents"]> } = {}): SignupRequest {
  const { consents, ...rest } = overrides;
  return {
    name: "Laura Gómez",
    cedula: randomCedula(),
    password: GOOD_PASSWORD,
    policyVersion: "test-1",
    ...rest,
    consents: {
      adult: true,
      data_treatment: true,
      terms: true,
      personalisation: false,
      marketing_whatsapp: false,
      marketing_email: false,
      marketing_sms: false,
      ...consents,
    },
  };
}

/** A reset code as a lead would issue it at the counter, through the same domain function. */
export async function issueReset(t: TestApp, memberId: string, staffId?: string): Promise<{ code: string; resetId: string; staffId: string }> {
  const issuer = staffId ?? (await makeStaff(t, { role: "store_lead" })).row.id;
  const issued = await withMemberLock(t.db, memberId, (trx, member) =>
    issuePasswordReset(trx, {
      member,
      staffId: issuer,
      storeId: "calle-93",
      checks: { originalDocument: true, photoMatches: true, nameMatches: true },
      keys: { passwordPepper: t.env.passwordPepper },
      now: t.clock.now(),
    }),
  );
  return { code: issued.code, resetId: issued.id, staffId: issuer };
}

/** `1.032.456.789`: the same number as people write it. */
export function dotted(cedula: string): string {
  return cedula.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}
