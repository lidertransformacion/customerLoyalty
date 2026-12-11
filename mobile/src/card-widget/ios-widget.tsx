import { Button, Image, Text, VStack, ZStack } from "@expo/ui/swift-ui";
import {
  aspectRatio,
  buttonStyle,
  clipShape,
  containerBackground,
  font,
  foregroundStyle,
  frame,
  multilineTextAlignment,
  opacity,
  padding,
  resizable,
  shadow,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type { CardSide } from "../../../src/contract/native";

/**
 * The member's card on the iPhone's home screen (`expo-widgets`, name `BrujulaCard` in
 * `app.config.ts`). It draws two photographs of the web's own card (`card-stage.tsx`), front and
 * back, taken by the app (`snap.tsx`): the card is the app's, pixel for pixel.
 *
 * - Two models: the medium widget shows the whole card; the small one, the card's square drawing
 *   (`?forma=cuadro`: material, logo, name, the ten seals in two rows; on the back the balance).
 * - The front is a button: a tap turns the card over, without opening the app.
 * - On the back, the ↺ corner turns it back; anywhere else opens the live code for the counter in
 *   the app (`brujula://tarjeta/qr`). A photograph of the code would stop working, so the back shows
 *   the house seal where the code goes.
 * - Behind the card, the card's own colours (`tint`, by level), so the widget takes the card's material.
 *
 * This function runs in the widget's own runtime: nothing from outside it exists there (the
 * `'widget'` directive), so every constant lives inside.
 */
export type CardWidgetProps = {
  /** `file://` paths in the shared folder (`widgetsDirectory`); absent until the first photograph. */
  front?: string;
  back?: string;
  /** The small widget's square drawing of the same card, front and back. */
  smallFront?: string;
  smallBack?: string;
  side: CardSide;
  /** The words for a phone without a card yet (`copy.nativeShell.widgetEmpty`). */
  empty: string;
  /** Two colours of the card's material, light to dark, for the widget behind the card. */
  tint?: [string, string];
};

const BrujulaCard = (props: CardWidgetProps, environment: WidgetEnvironment) => {
  "widget";
  const NAVY = "#122136";
  const RATIO = 1.586;
  const QR_LINK = "brujula://tarjeta/qr";
  const CARD_LINK = "brujula://tarjeta";
  const small = environment.widgetFamily === "systemSmall";
  const image = small ? (props.side === "back" ? props.smallBack : props.smallFront) : props.side === "back" ? props.back : props.front;

  if (!image) {
    return (
      <VStack modifiers={[containerBackground(NAVY, "widget"), padding({ all: 16 }), widgetURL(CARD_LINK)]}>
        <Text modifiers={[font({ size: small ? 13 : 15, weight: "medium" }), foregroundStyle("#ffffff"), multilineTextAlignment("center")]}>{props.empty}</Text>
      </VStack>
    );
  }

  // small: the square fills the widget edge to edge (the system rounds its corners); medium: the card, whole, with room around it
  const card = small ? (
    <Image uiImage={image} modifiers={[resizable(), aspectRatio({ ratio: 1, contentMode: "fill" })]} />
  ) : (
    <Image
      uiImage={image}
      modifiers={[resizable(), aspectRatio({ ratio: RATIO, contentMode: "fit" }), clipShape("roundedRectangle", 12), shadow({ radius: 8, y: 4, color: "rgba(0,0,0,0.35)" })]}
    />
  );
  const inset = padding({ all: small ? 0 : 12 });
  const ground = containerBackground(
    props.tint ? { type: "linearGradient", colors: props.tint, startPoint: { x: 0, y: 0 }, endPoint: { x: 1, y: 1 } } : NAVY,
    "widget",
  );

  if (props.side === "front") {
    return (
      <ZStack modifiers={[ground, widgetURL(CARD_LINK)]}>
        <Button target="flip" onPress={() => ({ ...props, side: "back" as const })} modifiers={[buttonStyle("plain"), inset]}>
          {card}
        </Button>
      </ZStack>
    );
  }

  return (
    <ZStack modifiers={[ground, widgetURL(QR_LINK)]}>
      <ZStack alignment="topTrailing" modifiers={[inset]}>
        {card}
        <Button target="flip" onPress={() => ({ ...props, side: "front" as const })} modifiers={[buttonStyle("plain")]}>
          <Text modifiers={[frame({ width: small ? 56 : 52, height: small ? 52 : 44 }), opacity(0.02)]}>↺</Text>
        </Button>
      </ZStack>
    </ZStack>
  );
};

export const CardWidget = createWidget<CardWidgetProps>("BrujulaCard", BrujulaCard);
