import { registerRootComponent } from "expo";
import { Platform } from "react-native";
import { registerWidgetTaskHandler } from "react-native-android-widget";

import App from "./App";
import { cardWidgetTaskHandler } from "./src/card-widget/android-widget";

// The card on an Android home screen draws, resizes and flips without the app open.
if (Platform.OS === "android") registerWidgetTaskHandler(cardWidgetTaskHandler);

// registerRootComponent calls AppRegistry.registerComponent('main', () => App), in Expo Go or a native build.
registerRootComponent(App);
