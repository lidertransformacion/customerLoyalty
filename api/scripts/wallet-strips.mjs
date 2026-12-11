#!/usr/bin/env node
/**
 * Photographs the app's own card for the Wallet passes.
 *
 * - The band (`src/passes/strips/`): the Apple strip and the Google hero image are the card's front
 *   below its top row, as the app draws it (`/tarjeta/foto?muestra=<tier>:<n>&forma=franja`): the
 *   material, the engraved seal, the ten seals. For each card this takes the band twice, with no
 *   seal and with all ten, and notes where each seal sits and the colour along the band's top edge
 *   (the pass's background, so the pass's own top row and the band make one card). The server
 *   (`src/passes/strips.ts`) builds any count from those two, pixel for pixel.
 * - The logo (`src/passes/apple-model/logo-<tier>*.png`): the Libertario wordmark in each card's
 *   metal, on nothing, for the pass's top row (the stack of passes shows only that row).
 *
 * Needs the web app in development (`npm run dev` in `web/`) and Chrome. Run from `api/`:
 *
 *   npm i --no-save playwright-core && node scripts/wallet-strips.mjs [http://localhost:5173]
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright-core";
import { PNG } from "pngjs";

const WEB = process.argv[2] ?? "http://localhost:5173";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const STRIPS = path.join(HERE, "..", "src", "passes", "strips");
const MODEL = path.join(HERE, "..", "src", "passes", "apple-model");
const TIERS = ["cafe", "plata", "oro", "negra"];

/** In CSS pixels: Apple's storeCard strip is 375×123 points; Google's hero image 1032×336 pixels (344×112 at 3×). */
const BANDS = {
  apple: { width: 375, height: 123, scales: [1, 2, 3] },
  google: { width: 344, height: 112, scales: [3] },
};

/** Apple's logo slot is at most 160×50 points: the wordmark 160 wide is 46cqw of a card 348 wide. */
const LOGO_CARD_WIDTH = 348;

const hex = (n) => n.toString(16).padStart(2, "0");

/** The average colour of the top rows of a PNG, `#rrggbb`. */
function topColour(buffer, rows) {
  const png = PNG.sync.read(buffer);
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < png.width; x += 1) {
      const i = (y * png.width + x) * 4;
      r += png.data[i]; g += png.data[i + 1]; b += png.data[i + 2]; n += 1;
    }
  }
  return `#${hex(Math.round(r / n))}${hex(Math.round(g / n))}${hex(Math.round(b / n))}`;
}

const browser = await chromium.launch({ channel: "chrome" });
const layout = {};
mkdirSync(STRIPS, { recursive: true });

for (const [kind, band] of Object.entries(BANDS)) {
  layout[kind] = { width: band.width, height: band.height, scales: band.scales, tiers: {} };
  for (const scale of band.scales) {
    const page = await browser.newPage({ viewport: { width: band.width, height: band.height }, deviceScaleFactor: scale });
    for (const tier of TIERS) {
      for (const [state, stamps] of [["empty", 0], ["full", 10]]) {
        await page.goto(`${WEB}/tarjeta/foto?muestra=${tier}:${stamps}&forma=franja`);
        await page.waitForSelector(".card-seals [role=img]");
        await page.evaluate(() => document.fonts.ready);
        await page.waitForTimeout(600);
        const suffix = kind === "apple" ? (scale === 1 ? "" : `@${scale}x`) : "";
        const shot = await page.screenshot();
        writeFileSync(path.join(STRIPS, `${kind}-${tier}-${state}${suffix}.png`), shot);
        if (state === "empty" && scale === band.scales[0]) layout[kind].tiers[tier] = { background: topColour(shot, 2 * scale), seals: [] };
        if (state === "full" && scale === band.scales[0]) {
          layout[kind].tiers[tier].seals = await page.evaluate(() =>
            [...document.querySelector(".card-seals [role=img]").children].map((seal) => {
              const box = seal.getBoundingClientRect();
              // a little of the material around each seal, so its rim and shadow come along
              return [box.left - 2, box.top - 2, box.width + 4, box.height + 4].map((v) => Math.round(v * 100) / 100);
            }),
          );
        }
      }
    }
    await page.close();
  }
}

// each card's wordmark alone, in its metal, on nothing, for the pass's top row
for (const scale of [1, 2, 3]) {
  const page = await browser.newPage({ viewport: { width: LOGO_CARD_WIDTH, height: Math.ceil(LOGO_CARD_WIDTH / 1.586) }, deviceScaleFactor: scale });
  for (const tier of TIERS) {
    await page.goto(`${WEB}/tarjeta/foto?muestra=${tier}:0`);
    await page.addStyleTag({
      content: `.card-stage__card{background:none!important;box-shadow:none!important}
        .tier-card__texture,.tier-card__sheen,.tier-card__edge,.tier-card__watermark,.card-seals,.tier-card__name{visibility:hidden!important}`,
    });
    const mark = await page.waitForSelector(".tier-card__wordmark");
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(600);
    await mark.screenshot({ path: path.join(MODEL, `logo-${tier}${scale === 1 ? "" : `@${scale}x`}.png`), omitBackground: true });
  }
  await page.close();
}

await browser.close();
writeFileSync(path.join(STRIPS, "strips.json"), `${JSON.stringify(layout, null, 2)}\n`);
console.log(`wrote ${STRIPS} and the logos in ${MODEL}`);
