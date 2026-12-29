import type { FieldProblem } from "../core/forms";
import type { Copy } from "../i18n";

/** Which field of a form a problem is about, for the sentence that goes under it. */
export type FormField = "name" | "lastName" | "inviteCode" | "accept" | "loginCode" | "phone" | "email";

/** From the short word of a problem (`too_short`, `invalid`…) to the sentence under the field. */
export function problemText(copy: Copy, field: FormField, problem: FieldProblem | undefined): string | undefined {
  if (!problem) return undefined;
  const texts = copy.auth.fields;
  if (field === "accept") return copy.legal.required;
  if (problem === "required") return field === "inviteCode" ? texts.invite : texts.required;
  if (field === "name" || field === "lastName") return problem === "too_long" ? texts.nameLong : problem === "too_short" ? texts.nameShort : texts.invalid;
  if (field === "loginCode") return texts.loginCode;
  if (field === "inviteCode") return copy.errors.inviteInvalid;
  if (field === "phone") return texts.phone;
  if (field === "email") return texts.email;
  return texts.invalid;
}
