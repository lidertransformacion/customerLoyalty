import { admin } from "./admin";
import { barra } from "./barra";
import { comandas } from "./comandas";
import { common } from "./common";
import { errors, staffErrorText } from "./errors";

/**
 * Everything the staff pages say, in Spanish. Staff copy is kept out of `src/i18n/strings.ts`
 * so the member's bundle never carries it, and it is not translated.
 *
 * - `common`: sign-in, first password, store, the frame. Owned by the foundation.
 * - `errors`: one sentence per error code. Owned by the foundation.
 * - `barra`: the counter page. Owned by the counter engineer.
 * - `admin`: the panel. Owned by the admin engineer.
 */
export const staffCopy = { common, errors, barra, admin, comandas } as const;

export type StaffCopy = typeof staffCopy;

/** A hook, so the day the staff pages need a second language no screen changes. */
export function useStaffCopy(): StaffCopy {
  return staffCopy;
}

export { staffErrorText };
