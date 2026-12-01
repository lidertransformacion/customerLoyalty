import type { DetectorKind } from "../core/camera";

/**
 * The QR reader of the counter: the browser's own `BarcodeDetector` where it reads QR codes
 * (Chrome on Android with Google Play Services, Chrome on a Mac), otherwise the ZXing
 * WebAssembly ponyfill, fetched only now, only inside `/barra`.
 */
export type CodeDetector = {
  kind: DetectorKind;
  /** The raw values of the QR codes in the frame. */
  detect(source: HTMLVideoElement): Promise<string[]>;
};

type NativeResult = { rawValue: string };
type NativeDetector = { detect(source: HTMLVideoElement): Promise<NativeResult[]> };
type NativeDetectorClass = {
  new (options?: { formats?: string[] }): NativeDetector;
  getSupportedFormats(): Promise<string[]>;
};

let loading: Promise<CodeDetector> | null = null;

async function nativeDetector(): Promise<CodeDetector | null> {
  const Native = (globalThis as { BarcodeDetector?: NativeDetectorClass }).BarcodeDetector;
  if (typeof Native !== "function" || typeof Native.getSupportedFormats !== "function") return null;
  try {
    const formats = await Native.getSupportedFormats();
    if (!formats.includes("qr_code")) return null;
    const detector = new Native({ formats: ["qr_code"] });
    return { kind: "native", detect: async (source) => (await detector.detect(source)).map((result) => result.rawValue) };
  } catch {
    return null;
  }
}

async function create(): Promise<CodeDetector> {
  const native = await nativeDetector();
  if (native) return native;
  const { createZxingDetector } = await import("./ponyfill");
  const detector = await createZxingDetector();
  return { kind: "zxing", detect: async (source) => (await detector.detect(source)).map((result) => result.rawValue) };
}

/** One reader per page load. A failed load (no connection for the WebAssembly) can be tried again. */
export function loadDetector(): Promise<CodeDetector> {
  if (!loading) {
    loading = create().catch((error: unknown) => {
      loading = null;
      throw error;
    });
  }
  return loading;
}
