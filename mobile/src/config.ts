import Constants from "expo-constants";

/** The web app this shell shows. Set per build profile in eas.json (`EXPO_PUBLIC_APP_URL`). */
export const APP_URL: string = (Constants.expoConfig?.extra?.appUrl as string | undefined) ?? "https://brujula-mvp.libertario.workers.dev";
export const APP_ORIGIN = new URL(APP_URL).origin;

export const APP_VERSION = `${Constants.expoConfig?.version ?? "0.0.0"}${Constants.nativeBuildVersion ? ` (${Constants.nativeBuildVersion})` : ""}`;

export const PROJECT_ID: string | undefined =
  (Constants.expoConfig?.extra?.eas?.projectId as string | undefined) ?? Constants.easConfig?.projectId ?? undefined;

/** The address for a path of the app; anything that is not a plain path opens the start page. */
export function appUrl(path?: string | null): string {
  if (!path || !path.startsWith("/") || path.startsWith("//")) return APP_URL;
  return APP_ORIGIN + path;
}
