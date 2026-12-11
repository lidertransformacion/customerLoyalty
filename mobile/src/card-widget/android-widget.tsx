import { FlexWidget, ImageWidget, OverlapWidget, TextWidget, type WidgetTaskHandler } from "react-native-android-widget";

import type { CardShape } from "../../../src/contract/native";
import { copy } from "../../../src/i18n/strings";
import { CARD_RATIO, readCard, saveSide, type StoredCard } from "./store";

/**
 * The member's card on an Android home screen (`react-native-android-widget`, name `BrujulaCard` in
 * `app.config.ts`). It draws the two photographs of the web's own card the app took (`snap.tsx`) on a
 * transparent widget, so the card itself sits on the wallpaper, corners and all.
 *
 * - Two models: `BrujulaCard` (4×2) shows the whole card; `BrujulaCardSmall` (2×2) shows the card's
 *   square drawing (`?forma=cuadro`), seals in two rows. A large one made narrow falls back to the square.
 * - A tap on the front turns it over (the side is kept in `store.ts`).
 * - On the back, the code's panel opens the live code in the app (`brujula://tarjeta/qr`); the rest
 *   of the card turns it back.
 */

export const ANDROID_WIDGET = "BrujulaCard";
/** The small model (2×2): always the square. */
export const ANDROID_WIDGET_SMALL = "BrujulaCardSmall";
export const QR_LINK = "brujula://tarjeta/qr";

type Size = { width: number; height: number };

/** The drawing fitted inside the widget, centred. */
function fit(size: Size, ratio: number): Size {
  const width = Math.min(size.width, size.height * ratio);
  return { width: Math.floor(width), height: Math.floor(width / ratio) };
}

/** The small model always draws the square; the large one, the card, unless made too narrow for it. */
export function shapeFor(widget: string, size: Size): CardShape {
  return widget !== ANDROID_WIDGET_SMALL && size.width >= size.height * 1.2 ? "card" : "square";
}

export function CardWidgetView({ card, size, shape }: { card: StoredCard | null; size: Size; shape: CardShape }) {
  if (!card) {
    return (
      <FlexWidget
        clickAction="OPEN_APP"
        style={{ height: "match_parent", width: "match_parent", justifyContent: "center", alignItems: "center", backgroundColor: "#122136", borderRadius: 22, padding: 16 }}
      >
        <TextWidget text={copy.nativeShell.widgetEmpty} style={{ fontSize: 15, color: "#ffffff", textAlign: "center" }} />
      </FlexWidget>
    );
  }
  const face = card[shape];
  const box = fit(size, shape === "card" ? CARD_RATIO : 1);
  const radius = Math.round(box.width * (shape === "card" ? 0.042 : 0.1));
  const back = card.side === "back";
  const qr = back ? face.qr : null;
  return (
    <FlexWidget style={{ height: "match_parent", width: "match_parent", justifyContent: "center", alignItems: "center" }}>
      <OverlapWidget style={{ width: box.width, height: box.height }}>
        <ImageWidget image={back ? face.back : face.front} imageWidth={box.width} imageHeight={box.height} radius={radius} clickAction="FLIP" />
        {qr ? (
          <FlexWidget
            clickAction="OPEN_URI"
            clickActionData={{ uri: QR_LINK }}
            style={{
              marginLeft: Math.round(qr.x * box.width),
              marginTop: Math.round(qr.y * box.height),
              width: Math.round(qr.width * box.width),
              height: Math.round(qr.height * box.height),
            }}
          />
        ) : null}
      </OverlapWidget>
    </FlexWidget>
  );
}

/** Android calls this, without the app open, to draw, resize and answer taps. */
export const cardWidgetTaskHandler: WidgetTaskHandler = async ({ widgetInfo, widgetAction, clickAction, renderWidget }) => {
  if (widgetAction === "WIDGET_DELETED") return;
  let card = await readCard();
  if (widgetAction === "WIDGET_CLICK" && clickAction === "FLIP" && card) {
    card = { ...card, side: card.side === "front" ? "back" : "front" };
    await saveSide(card.side);
  }
  const size = { width: widgetInfo.width, height: widgetInfo.height };
  renderWidget(<CardWidgetView card={card} size={size} shape={shapeFor(widgetInfo.widgetName, size)} />);
};
