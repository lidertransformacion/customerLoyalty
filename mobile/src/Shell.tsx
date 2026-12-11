import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, AppState, BackHandler, Image, Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import * as Notifications from "expo-notifications";
import * as SplashScreen from "expo-splash-screen";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from "react-native-webview";
import type { ShouldStartLoadRequest } from "react-native-webview/lib/WebViewTypes";

import { copy } from "../../src/i18n/strings";
import { NATIVE_EVENT, type FromNative, type NativeFeature, type NativeInfo, type ToNative } from "../../src/contract/native";
import { widgetsDirectory } from "expo-widgets";

import { addWalletPass, walletPassAvailable } from "../modules/wallet-pass";
import { requestPinWidget } from "react-native-android-widget";

import { ANDROID_WIDGET } from "./card-widget/android-widget";
import { CardSnap, type CardSnapHandle } from "./card-widget/snap";
import { APP_URL, APP_VERSION, appUrl, pathOfLink } from "./config";
import { decide } from "./links";
import { pathOf, pushToken } from "./push";

const NAVY = "#122136";
const PAPER = "#ffffff";

SplashScreen.preventAutoHideAsync().catch(() => {});

function features(): NativeFeature[] {
  const list: NativeFeature[] = ["push", "location"];
  if (walletPassAvailable()) list.push("apple-wallet");
  // the card on the home screen: Android always; the iPhone when the widget's shared folder exists
  if (Platform.OS === "android" || widgetsDirectory) list.push("card-widget");
  // Android lets the app offer the widget itself, with the system's dialog
  if (Platform.OS === "android") list.push("card-widget-pin");
  return list;
}

/** Runs before the page's own scripts: the page reads it to know it is inside the app. */
function bootScript(info: NativeInfo): string {
  return `window.__BRUJULA_NATIVE__ = ${JSON.stringify(info)}; true;`;
}

function parse(raw: string): ToNative | null {
  try {
    const message = JSON.parse(raw) as ToNative;
    return message && typeof message.type === "string" ? message : null;
  } catch {
    return null;
  }
}

/**
 * Brújula: the web app in a web view, with what only a phone app can do around it — notifications,
 * Apple Wallet, Android's back button, links that open the right app, and a calm screen when there
 * is no connection.
 */
export function Shell() {
  const web = useRef<WebView>(null);
  const snap = useRef<CardSnapHandle>(null);
  const insets = useSafeAreaInsets();
  const lastTap = Notifications.useLastNotificationResponse();
  const [source, setSource] = useState(() => ({ uri: appUrl(pathOf(lastTap)) }));
  const [canGoBack, setCanGoBack] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const ready = useRef(false);
  const handledTap = useRef<string | null>(null);
  const info = useMemo<NativeInfo>(() => ({ platform: Platform.OS === "ios" ? "ios" : "android", appVersion: APP_VERSION, features: features() }), []);

  const send = useCallback((message: FromNative) => {
    const detail = JSON.stringify(message);
    web.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent(${JSON.stringify(NATIVE_EVENT)}, { detail: ${detail} })); true;`);
  }, []);

  // a tapped notification opens its page: through the app's router when the page is up, else by loading it
  useEffect(() => {
    const path = pathOf(lastTap);
    const id = lastTap?.notification.request.identifier ?? null;
    if (!path || !id || handledTap.current === id) return;
    handledTap.current = id;
    if (ready.current) send({ type: "navigate", path });
    else setSource({ uri: appUrl(path) });
  }, [lastTap, send]);

  // a link into the app (the card widget's `brujula://tarjeta/qr`): open that page
  useEffect(() => {
    const open = (url: string | null) => {
      const path = url ? pathOfLink(url) : null;
      if (!path) return;
      if (ready.current) send({ type: "navigate", path });
      else setSource({ uri: appUrl(path) });
    };
    void Linking.getInitialURL().then(open);
    const sub = Linking.addEventListener("url", ({ url }) => open(url));
    return () => sub.remove();
  }, [send]);

  // back in front: the page reads the server again (balance, orders, the QR)
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active" && ready.current) send({ type: "resume" });
    });
    return () => sub.remove();
  }, [send]);

  // Android's back button walks back through the app before it closes it
  useEffect(() => {
    if (Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (canGoBack && !failed) {
        web.current?.goBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [canGoBack, failed]);

  const handlePush = useCallback(
    async (prompt: boolean) => {
      const { permission, token } = await pushToken(prompt);
      send({ type: "push-permission", permission });
      if (token) send({ type: "push-token", token, platform: info.platform, appVersion: APP_VERSION });
    },
    [info.platform, send],
  );

  const onMessage = useCallback(
    (event: WebViewMessageEvent) => {
      ready.current = true;
      const message = parse(event.nativeEvent.data);
      if (!message) return;
      switch (message.type) {
        case "push-enable":
          void handlePush(true);
          break;
        case "push-sync":
          void handlePush(false);
          break;
        case "apple-wallet":
          addWalletPass(message.pass).then(
            (added) => send({ type: "apple-wallet-result", added }),
            (error: unknown) => send({ type: "apple-wallet-result", added: false, error: error instanceof Error ? error.message : String(error) }),
          );
          break;
        case "card-changed":
          snap.current?.request(message.key);
          break;
        case "card-widget-pin":
          if (Platform.OS === "android") void requestPinWidget({ widgetName: ANDROID_WIDGET }).catch(() => false);
          break;
        case "open-external":
          if (/^(https?|tel|mailto|whatsapp|geo|maps):/i.test(message.url)) void Linking.openURL(message.url).catch(() => {});
          break;
      }
    },
    [handlePush, send],
  );

  const onShouldStart = useCallback((request: ShouldStartLoadRequest) => {
    // frames inside the page (a map, a payment widget) are the page's business
    if (Platform.OS === "ios" && request.isTopFrame === false) return true;
    if (decide(request.url) === "inside") return true;
    void Linking.openURL(request.url).catch(() => {});
    return false;
  }, []);

  const onNav = useCallback((nav: WebViewNavigation) => setCanGoBack(nav.canGoBack), []);

  const retry = () => {
    setFailed(false);
    setLoaded(false);
    ready.current = false;
    web.current?.reload();
  };

  return (
    <View style={[styles.root, Platform.OS === "android" ? { paddingTop: insets.top, paddingBottom: insets.bottom } : null]}>
      <StatusBar style="dark" />
      <CardSnap ref={snap} bootScript={bootScript(info)} />
      <WebView
        ref={web}
        source={source}
        style={styles.web}
        originWhitelist={["*"]}
        injectedJavaScriptBeforeContentLoaded={bootScript(info)}
        applicationNameForUserAgent={`BrujulaApp/${APP_VERSION.split(" ")[0]}`}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={onShouldStart}
        onNavigationStateChange={onNav}
        onLoadEnd={() => {
          setLoaded(true);
          void SplashScreen.hideAsync().catch(() => {});
        }}
        onError={() => setFailed(true)}
        onHttpError={(event) => {
          // only the page itself; a missing photo is the page's business
          if (event.nativeEvent.url === source.uri && event.nativeEvent.statusCode >= 500) setFailed(true);
        }}
        onContentProcessDidTerminate={() => web.current?.reload()}
        onRenderProcessGone={() => web.current?.reload()}
        // the session lives in an HttpOnly cookie: it has to survive closing the app
        sharedCookiesEnabled
        thirdPartyCookiesEnabled
        domStorageEnabled
        javaScriptEnabled
        // the counter reads QR codes with the camera; the guest's location finds the nearest house
        mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        geolocationEnabled
        allowsBackForwardNavigationGestures
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        bounces={false}
        overScrollMode="never"
        pullToRefreshEnabled={false}
        setSupportMultipleWindows={false}
        textZoom={100}
        webviewDebuggingEnabled={__DEV__}
      />
      {!loaded && !failed ? (
        <View style={[StyleSheet.absoluteFill, styles.cover]} pointerEvents="none">
          <ActivityIndicator color={NAVY} />
        </View>
      ) : null}
      {failed ? (
        <View style={[StyleSheet.absoluteFill, styles.cover]}>
          <Image source={require("../assets/splash-icon.png")} style={styles.logo} />
          <Text style={styles.title}>{copy.nativeShell.offlineTitle}</Text>
          <Text style={styles.body}>{copy.nativeShell.offlineBody}</Text>
          <Pressable onPress={retry} style={({ pressed }) => [styles.button, pressed && { opacity: 0.85, transform: [{ scale: 0.98 }] }]} accessibilityRole="button" testID="shell-retry">
            <Text style={styles.buttonText}>{copy.nativeShell.retry}</Text>
          </Pressable>
          <Text style={styles.hint}>{APP_URL.replace(/^https?:\/\//, "")}</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PAPER },
  web: { flex: 1, backgroundColor: PAPER },
  cover: { alignItems: "center", justifyContent: "center", backgroundColor: PAPER, padding: 32, gap: 12 },
  logo: { width: 96, height: 96, borderRadius: 24, marginBottom: 8 },
  title: { fontSize: 24, fontWeight: "600", color: NAVY },
  body: { fontSize: 15, lineHeight: 21, color: "#5b6472", textAlign: "center", maxWidth: 300 },
  button: { marginTop: 12, backgroundColor: "#1E2D54", borderRadius: 999, paddingHorizontal: 32, paddingVertical: 14 },
  buttonText: { color: "#fff", fontSize: 16, fontWeight: "600" },
  hint: { marginTop: 16, fontSize: 12, color: "#9aa1ab" },
});
