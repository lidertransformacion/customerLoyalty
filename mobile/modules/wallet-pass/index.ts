import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";

type WalletPassNative = {
  canAddPasses(): boolean;
  addPass(base64: string): Promise<boolean>;
};

// iOS only; absent on Android and in Expo Go
const native = Platform.OS === "ios" ? requireOptionalNativeModule<WalletPassNative>("WalletPass") : null;

export const walletPassAvailable = (): boolean => {
  try {
    return !!native?.canAddPasses();
  } catch {
    return false;
  }
};

/** Shows Apple's «Add to Apple Wallet» sheet. Resolves whether the pass is now in Wallet. */
export async function addWalletPass(base64: string): Promise<boolean> {
  if (!native) throw new Error("Apple Wallet is not available here");
  return native.addPass(base64);
}
