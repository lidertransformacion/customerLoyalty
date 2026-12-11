import type { Handler } from "../../http/route";
import { apiError } from "../../lib/errors";
import { parseHeroImageName } from "../../passes/strips";

/**
 * `GET /passes/hero/:version/:name`: the band Google Wallet shows on the card (`loyaltyObject.heroImage`),
 * with the seals the name says. Google fetches it when the card is saved or patched, from its own
 * servers, so the route is public; the picture names a card and a count, never a member. The
 * address carries the bands' version: a new set of bands is a new address, and the old one is 404
 * rather than a stale picture kept for a year.
 */
export const heroImage: Handler<"passes.hero"> = async ({ ctx, params, reply }) => {
  const strips = ctx.passes.strips;
  const parsed = parseHeroImageName(params.name);
  if (!strips || strips.version !== params.version || !parsed) throw apiError("not_found", { message: "No such picture." });
  const [scale] = strips.scales("google");
  reply.type("image/png").header("cache-control", "public, max-age=31536000, immutable");
  return strips.image("google", parsed.tier, parsed.seals, scale ?? 3);
};
