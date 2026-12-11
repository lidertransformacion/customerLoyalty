import { Platform } from "react-native";
import * as Device from "expo-device";
import * as Notifications from "expo-notifications";

import type { PushPermission } from "../../src/contract/native";
import { PROJECT_ID } from "./config";

// a notification that arrives with the app open still shows as a banner
Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

let channelReady: Promise<unknown> | null = null;

/** Android 13+ shows the permission prompt only once a channel exists. */
function ensureChannel() {
  if (Platform.OS !== "android") return Promise.resolve();
  channelReady ??= Notifications.setNotificationChannelAsync("default", {
    name: "Pedidos y cerezas",
    importance: Notifications.AndroidImportance.HIGH,
    lightColor: "#122136",
  });
  return channelReady;
}

function asPermission(status: Notifications.PermissionStatus): PushPermission {
  return status === Notifications.PermissionStatus.GRANTED ? "granted" : status === Notifications.PermissionStatus.DENIED ? "denied" : "undetermined";
}

export async function pushPermission(): Promise<PushPermission> {
  await ensureChannel();
  return asPermission((await Notifications.getPermissionsAsync()).status);
}

/**
 * The Expo push token of this phone. `prompt`: the member just asked for notifications, so the
 * system prompt may appear; otherwise only an existing permission is used.
 */
export async function pushToken(prompt: boolean): Promise<{ permission: PushPermission; token: string | null }> {
  await ensureChannel();
  let permission = asPermission((await Notifications.getPermissionsAsync()).status);
  if (permission === "undetermined" && prompt) {
    permission = asPermission((await Notifications.requestPermissionsAsync()).status);
  }
  if (permission !== "granted") return { permission, token: null };
  if (!Device.isDevice && Platform.OS === "android") return { permission, token: null }; // emulators without Play services
  if (!PROJECT_ID) {
    console.warn("[push] no EAS project id: run `eas init` in mobile/");
    return { permission, token: null };
  }
  try {
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId: PROJECT_ID });
    return { permission, token: data };
  } catch (error) {
    console.warn("[push] no token", error);
    return { permission, token: null };
  }
}

/** The app path a notification opens (`data.path`), or null. */
export function pathOf(response: Notifications.NotificationResponse | null | undefined): string | null {
  const path = response?.notification.request.content.data?.path;
  return typeof path === "string" && path.startsWith("/") && !path.startsWith("//") ? path : null;
}
