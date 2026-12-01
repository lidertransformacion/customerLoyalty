import type { Handler } from "../../http/route";
import { requestOrigin } from "../../http/auth";
import { audit } from "../../lib/audit";
import { apiError } from "../../lib/errors";
import { PKPASS_CONTENT_TYPE } from "../../passes/apple";
import { ensureWalletPass } from "../../passes/store";

/**
 * The member's side: which wallets the server can issue for, the Apple pass itself, the Google
 * save link. All three sit behind the `wallet_passes` flag (the route says so). The first pass of
 * either kind makes the member's card (`wallet_passes`) and its serial.
 */

/** `GET /me/passes` */
export const getPasses: Handler<"passes.get"> = async ({ ctx }) => ({ passes: ctx.passes.view() });

/** `GET /me/passes/apple`: the signed `.pkpass`; Safari offers «Add to Apple Wallet». */
export const applePass: Handler<"passes.apple"> = async ({ ctx, member, now, request, reply }) => {
  if (!ctx.passes.appleConfigured) throw apiError("not_found", { message: "Apple Wallet is not configured on this server." });
  const pass = await ensureWalletPass(ctx.db, member.id, "apple", now);
  const file = await ctx.passes.applePass(ctx.db, pass);
  await audit(ctx.db, {
    action: "member.wallet_pass_issued",
    actor: { type: "member", id: member.id },
    target: { type: "member", id: member.id },
    ...requestOrigin(request),
    details: { platform: "apple", codeVersion: pass.code_version },
  });
  reply.type(PKPASS_CONTENT_TYPE).header("content-disposition", 'attachment; filename="brujula.pkpass"').header("last-modified", pass.updated_at.toUTCString());
  return file;
};

/** `GET /me/passes/google`: the «Save to Google Wallet» link of the member's card. */
export const googlePass: Handler<"passes.google"> = async ({ ctx, member, now, request }) => {
  if (!ctx.passes.googleConfigured) throw apiError("not_found", { message: "Google Wallet is not configured on this server." });
  const pass = await ensureWalletPass(ctx.db, member.id, "google", now);
  const url = await ctx.passes.googleSaveLink(ctx.db, pass, now);
  await audit(ctx.db, {
    action: "member.wallet_pass_issued",
    actor: { type: "member", id: member.id },
    target: { type: "member", id: member.id },
    ...requestOrigin(request),
    details: { platform: "google", codeVersion: pass.code_version },
  });
  return { url };
};
