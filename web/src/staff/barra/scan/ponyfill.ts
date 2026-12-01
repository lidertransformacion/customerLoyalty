import { BarcodeDetector, prepareZXingModule } from "barcode-detector/ponyfill";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";

/**
 * The fallback QR reader: `barcode-detector` (ZXing compiled to WebAssembly), for a till whose
 * browser has no native `BarcodeDetector`.
 *
 * Imported lazily by `./detector` and only from `/barra`, so it lands in a `staff-` chunk that
 * the service worker never stores on a guest's phone and the menu build never contains.
 * The WebAssembly comes from this bundle (a hashed asset beside the chunk), never from the
 * library's default CDN: `locateFile` points it at our own copy.
 */
export async function createZxingDetector(): Promise<BarcodeDetector> {
  await prepareZXingModule({
    overrides: {
      locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path),
    },
    fireImmediately: true,
  });
  return new BarcodeDetector({ formats: ["qr_code"] });
}
