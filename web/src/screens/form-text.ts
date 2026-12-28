import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from "@/src/data/rules";

import type { FieldProblem } from "../core/forms";
import type { Copy } from "../i18n";

/** Which field of a form a problem is about, for the sentence that goes under it. */
export type FormField = "name" | "lastName" | "cedula" | "password" | "newPassword" | "currentPassword" | "inviteCode" | "accept" | "code" | "loginCode" | "phone" | "email";

/** From the short word of a problem (`too_short`, `invalid`…) to the sentence under the field. */
export function problemText(copy: Copy, field: FormField, problem: FieldProblem | undefined): string | undefined {
  if (!problem) return undefined;
  const texts = copy.auth.fields;
  if (field === "accept") return copy.legal.required;
  if (field === "password" || field === "newPassword" || field === "currentPassword") {
    if (problem === "required") return texts.required;
    if (problem === "too_short") return copy.errors.password.tooShort(PASSWORD_MIN_LENGTH);
    if (problem === "too_long") return copy.errors.password.tooLong(PASSWORD_MAX_LENGTH);
    if (problem === "common") return copy.errors.password.common;
    if (problem === "contains_cedula") return copy.errors.password.containsCedula;
    return copy.errors.weakPassword;
  }
  if (problem === "required") return field === "inviteCode" ? texts.invite : texts.required;
  if (field === "name" || field === "lastName") return problem === "too_long" ? texts.nameLong : problem === "too_short" ? texts.nameShort : texts.invalid;
  if (field === "loginCode") return texts.loginCode;
  if (field === "cedula") return texts.cedula;
  if (field === "inviteCode") return copy.errors.inviteInvalid;
  if (field === "code") return texts.code;
  if (field === "phone") return texts.phone;
  if (field === "email") return texts.email;
  return texts.invalid;
}
