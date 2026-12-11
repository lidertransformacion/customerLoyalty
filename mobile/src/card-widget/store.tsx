import { Directory, File, Paths } from "expo-file-system";
import { widgetsDirectory } from "expo-widgets";
import { Platform } from "react-native";
import { requestWidgetUpdate } from "react-native-android-widget";

import type { CardBox, CardShape, CardSide } from "../../../src/contract/native";
import { copy } from "../../../src/i18n/strings";
import { ANDROID_WIDGET, ANDROID_WIDGET_SMALL, CardWidgetView, shapeFor } from "./android-widget";
import { CardWidget } from "./ios-widget";

/**
 * Where the photographs of the card live, and how each platform's widget is told.
 *
 * There are two drawings, each with a front and a back: the whole card (medium widget) and the
 * square (small widget).
 *
 * - iPhone: four PNGs in the folder shared with the widget (`widgetsDirectory`), new names each time
 *   (the widget keeps images by path), and `CardWidget.updateSnapshot`.
 * - Android: one JSON in the app's documents with the images as data URIs (the widget's
 *   `ImageWidget` takes those), each code panel's place and the side showing; then a redraw.
 */

/** Width over height of the card (`.card-flip-inner`, `web/src/screens/home.css`). */
export const CARD_RATIO = 1.586;

/** One drawing as the app photographed it: temporary `file://` PNGs, and where the code panel is on the back. */
export type Face = { front?: string; back?: string; qr: CardBox | null };
export type Shots = Record<CardShape, Required<Pick<Face, "front" | "back">> & Face>;

type DataUri = `data:image${string}`;
export type StoredFace = { front: DataUri; back: DataUri; qr: CardBox | null };
export type StoredCard = Record<CardShape, StoredFace> & { side: CardSide };

const ANDROID_FILE = "card-widget.json";

function androidFile(): File {
  return new File(Paths.document, ANDROID_FILE);
}

export async function readCard(): Promise<StoredCard | null> {
  const file = androidFile();
  if (!file.exists) return null;
  try {
    const card = JSON.parse(await file.text()) as Partial<StoredCard>;
    // an earlier app kept one drawing only: wait for the next photographs
    return card.card && card.square ? (card as StoredCard) : null;
  } catch {
    return null;
  }
}

export async function saveSide(side: CardSide): Promise<void> {
  const card = await readCard();
  if (!card) return;
  androidFile().write(JSON.stringify({ ...card, side }));
}

async function redrawAndroid(): Promise<void> {
  const card = await readCard();
  for (const widgetName of [ANDROID_WIDGET, ANDROID_WIDGET_SMALL]) {
    await requestWidgetUpdate({
      widgetName,
      renderWidget: (info) => {
        const size = { width: info.width, height: info.height };
        return <CardWidgetView card={card} size={size} shape={shapeFor(widgetName, size)} />;
      },
      widgetNotFound: () => undefined,
    });
  }
}

/** Two colours of each card's material (`web/src/ui/tier-card.css`), for the iPhone widget behind the card. */
const TINTS: Record<string, [string, string]> = {
  cafe: ["#4a2d1f", "#1d1410"],
  plata: ["#e4e7eb", "#a8b0b9"],
  oro: ["#e2c27c", "#9b7232"],
  negra: ["#2e2e31", "#0c0c0e"],
};

const KEY_FILE = "card-widget-key.txt";

/** The page's `card-changed` key of the card the widgets hold; a cold start skips the same card. */
export function publishedKey(): string | null {
  try {
    const file = new File(Paths.document, KEY_FILE);
    return file.exists ? file.textSync() : null;
  } catch {
    return null;
  }
}

function rememberKey(key: string | null): void {
  try {
    const file = new File(Paths.document, KEY_FILE);
    if (key === null) {
      if (file.exists) file.delete();
    } else file.write(key);
  } catch {
    // the next start photographs again, nothing worse
  }
}

/** The four photographs become the widgets' cards. */
export async function publishCard(shots: Shots, tier: string, key: string): Promise<void> {
  await publish(shots, tier);
  rememberKey(key);
}

async function publish(shots: Shots, tier: string): Promise<void> {
  if (Platform.OS === "ios") {
    if (!widgetsDirectory) return;
    const shared = new Directory(widgetsDirectory);
    const stamp = Date.now();
    const keep = (from: string, name: string) => {
      const file = new File(shared, `card-${name}-${stamp}.png`);
      new File(from).copySync(file);
      return file.uri;
    };
    const props = {
      front: keep(shots.card.front, "front"),
      back: keep(shots.card.back, "back"),
      smallFront: keep(shots.square.front, "small-front"),
      smallBack: keep(shots.square.back, "small-back"),
    };
    for (const old of shared.list()) {
      if (old instanceof File && /^card-[a-z-]+-\d+\.png$/.test(old.name) && !old.name.endsWith(`-${stamp}.png`)) old.delete();
    }
    CardWidget.updateSnapshot({ ...props, side: "front", empty: copy.nativeShell.widgetEmpty, tint: TINTS[tier] ?? TINTS.cafe });
    return;
  }
  const data = async (path: string): Promise<DataUri> => `data:image/png;base64,${await new File(path).base64()}`;
  const face = async (shot: Shots[CardShape]): Promise<StoredFace> => ({ front: await data(shot.front), back: await data(shot.back), qr: shot.qr });
  const card: StoredCard = { card: await face(shots.card), square: await face(shots.square), side: "front" };
  androidFile().write(JSON.stringify(card));
  await redrawAndroid();
}

/** Signed out: the widget goes back to its invitation. */
export async function clearCard(): Promise<void> {
  rememberKey(null);
  if (Platform.OS === "ios") {
    if (widgetsDirectory) {
      for (const old of new Directory(widgetsDirectory).list()) if (old instanceof File && old.name.startsWith("card-")) old.delete();
    }
    CardWidget.updateSnapshot({ side: "front", empty: copy.nativeShell.widgetEmpty });
    return;
  }
  const file = androidFile();
  if (file.exists) file.delete();
  await redrawAndroid();
}
