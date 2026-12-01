/**
 * Why the camera cannot be used, from what `getUserMedia` threw. Pure: the error is passed in.
 *
 * - `refused`: the browser or the person said no (`NotAllowedError`, `SecurityError`);
 * - `missing`: there is no camera, or no way to ask for one (`NotFoundError`, `OverconstrainedError`,
 *   no `navigator.mediaDevices` outside a secure page);
 * - `busy`: another app holds it (`NotReadableError`, `AbortError`);
 * - `failed`: anything else.
 *
 * In every case the typed path keeps working, and a USB scanner types the code into the field.
 */
export type CameraProblem = "refused" | "missing" | "busy" | "failed";

export function cameraProblemOf(error: unknown): CameraProblem {
  const name = typeof error === "object" && error !== null && "name" in error ? String((error as { name: unknown }).name) : "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "refused";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
    case "ConstraintNotSatisfiedError":
    case "TypeError":
      return "missing";
    case "NotReadableError":
    case "TrackStartError":
    case "AbortError":
      return "busy";
    default:
      return "failed";
  }
}

/** Only the member's counter code is ever posted; anything else the camera sees is ignored. */
export function isCounterCode(value: string): boolean {
  // the app's rotating QR, or the card code of a Wallet pass (identify and earn only)
  return value.startsWith("LBT1.") || value.startsWith("BRJ1.");
}

/** `native`: the browser's own `BarcodeDetector`. `zxing`: the WebAssembly ponyfill. */
export type DetectorKind = "native" | "zxing";

/** How often to look at a frame: the native reader is cheap, the WebAssembly one is not. */
export function detectIntervalMs(kind: DetectorKind): number {
  return kind === "native" ? 150 : 250;
}
