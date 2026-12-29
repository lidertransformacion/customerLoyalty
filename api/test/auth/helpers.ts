/**
 * Helpers only the auth tests use. The door is the phone since 29-Dec; everything that drives it
 * (the fake sender, the proof, a sign-up through the door) lives in `test/helpers/otp.ts`, because
 * the journey and the `me` tests need it too.
 */

/** `1.032.456.789`: the same number as people write it. */
export function dotted(cedula: string): string {
  return cedula.replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}
