import type { ConfigContext, ExpoConfig } from "expo/config";

/**
 * Brújula for iPhone and Android: a native shell around the web app (`web/`, served by the API).
 * The address the shell opens comes from `EXPO_PUBLIC_APP_URL` (eas.json sets it per profile);
 * plain http is allowed only when that address is a local one, for the emulators.
 */
const APP_URL = process.env.EXPO_PUBLIC_APP_URL ?? "https://brujula-mvp.libertario.workers.dev";
const LOCAL = APP_URL.startsWith("http://");
const NAVY = "#122136";
/** The widget's name and line in the phone's widget gallery (same words as `copy.nativeShell.widgetName`). */
const WIDGET_NAME = "Tu tarjeta Brújula";
const WIDGET_DESCRIPTION = "Tu tarjeta, igual que en la app. Tócala para darle la vuelta.";
const WIDGET_SMALL_NAME = "Tus sellos Brújula";
const WIDGET_SMALL_DESCRIPTION = "Tus sellos y tu saldo, en un cuadro. Tócalo para darle la vuelta.";

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: "Libertario",
  owner: "libertario-coffee-roasters",
  slug: "libertariocoffee",
  scheme: "brujula",
  version: "1.0.0",
  orientation: "portrait",
  icon: "./assets/icon.png",
  userInterfaceStyle: "light",
  backgroundColor: NAVY,
  ios: {
    bundleIdentifier: "com.libertariocoffee.brujula",
    supportsTablet: false,
    infoPlist: {
      NSCameraUsageDescription: "La barra lee con la cámara el código QR de la app.",
      NSLocationWhenInUseUsageDescription: "Para mostrarte la casa Libertario más cercana y pedir para recoger.",
      ITSAppUsesNonExemptEncryption: false,
      ...(LOCAL ? { NSAppTransportSecurity: { NSAllowsLocalNetworking: true } } : {}),
    },
  },
  android: {
    package: "com.libertariocoffee.brujula",
    adaptiveIcon: { backgroundColor: NAVY, foregroundImage: "./assets/android-icon-foreground.png" },
    permissions: ["CAMERA", "ACCESS_COARSE_LOCATION", "ACCESS_FINE_LOCATION"],
    blockedPermissions: ["RECORD_AUDIO"],
    predictiveBackGestureEnabled: false,
  },
  plugins: [
    "expo-web-browser",
    ["expo-splash-screen", { image: "./assets/splash-icon.png", imageWidth: 200, resizeMode: "contain", backgroundColor: NAVY }],
    ["expo-notifications", { icon: "./assets/notification-icon.png", color: NAVY, defaultChannel: "default" }],
    ["expo-location", { locationWhenInUsePermission: "Para mostrarte la casa Libertario más cercana y pedir para recoger." }],
    ...(LOCAL ? [["expo-build-properties", { android: { usesCleartextTraffic: true } }] as [string, object]] : []),
    // The card on the home screen (src/card-widget): the iPhone's widget and Android's, same names.
    [
      "expo-widgets",
      {
        widgets: [
          {
            name: "BrujulaCard",
            displayName: WIDGET_NAME,
            description: WIDGET_DESCRIPTION,
            ios: { supportedFamilies: ["systemSmall", "systemMedium"], contentMarginsDisabled: true },
          },
        ],
      },
    ],
    [
      "react-native-android-widget",
      {
        widgets: [
          {
            name: "BrujulaCard",
            label: WIDGET_NAME,
            description: WIDGET_DESCRIPTION,
            minWidth: "300dp",
            minHeight: "110dp",
            targetCellWidth: 4,
            targetCellHeight: 2,
            maxResizeWidth: "420dp",
            maxResizeHeight: "300dp",
            previewImage: "./assets/widget-preview.png",
            resizeMode: "horizontal|vertical",
            widgetCategory: "home_screen",
            updatePeriodMillis: 0,
          },
          // the small model: the card's square drawing, 2×2
          {
            name: "BrujulaCardSmall",
            label: WIDGET_SMALL_NAME,
            description: WIDGET_SMALL_DESCRIPTION,
            minWidth: "110dp",
            minHeight: "110dp",
            targetCellWidth: 2,
            targetCellHeight: 2,
            maxResizeWidth: "220dp",
            maxResizeHeight: "220dp",
            previewImage: "./assets/widget-preview-small.png",
            resizeMode: "horizontal|vertical",
            widgetCategory: "home_screen",
            updatePeriodMillis: 0,
          },
        ],
      },
    ],
  ],
  extra: {
    appUrl: APP_URL,
    // `eas init` writes the project id here; the push token needs it
    eas: { projectId: "5f32fc3b-a912-49ad-9100-275a7a6236a3" },
  },
});
