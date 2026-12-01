import { copy as memberCopy } from "@/src/i18n/strings";

import { PHOTOS, photoSpec } from "../../core/photos";
import { LivingPhoto } from "../../motion/living-photo";
import { Glass } from "../../ui/glass";
import { previewContent, type CampaignDraft } from "./core/campaigns";
import { useManageCopy } from "./ui";

/**
 * The member's card as the member's app draws it (`screens/home.tsx`): the Home card on a living
 * photograph, or the sheet that opens once. Same Glass, same type, same buttons; the member
 * app's own Spanish words fill what the form leaves empty. Nothing here can be pressed.
 */
export function CampaignPreview({ draft }: { draft: CampaignDraft }) {
  const f = useManageCopy().campaigns.form;
  const content = previewContent(draft);
  const kicker = content.kicker || memberCopy.campaign.kicker;
  const title = content.title || f.previewTitle;
  const body = content.body || f.previewBody;
  const cta = content.ctaLabel || memberCopy.campaign.ok;
  const key = draft.imageKey;
  const photo = key && PHOTOS[key] ? photoSpec(key) : photoSpec("coffee.jpg");

  return (
    <div className="manage-preview" data-testid="campaign-preview" aria-hidden="true">
      <div className="manage-legend">{f.preview}</div>
      <div className="manage-phone">
        {draft.surface === "home_card" ? (
          <LivingPhoto photo={photo} radius={26} style={{ minHeight: 210 }} interactive={false} testId="campaign-preview-card">
            <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(27,22,18,0.15), rgba(27,22,18,0.82) 70%)" }} />
            <div style={{ position: "absolute", inset: 0, padding: 18, display: "flex", flexDirection: "column", justifyContent: "flex-end", color: "#fff" }}>
              <span className="kicker" style={{ color: "rgba(255,255,255,0.75)" }}>{kicker}</span>
              <div className="serif" style={{ fontSize: 28, lineHeight: 1.05, marginTop: 6, overflowWrap: "anywhere" }}>{title}</div>
              <div style={{ fontSize: 14, color: "rgba(255,255,255,0.85)", marginTop: 4, lineHeight: 1.4, whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{body}</div>
              <div className="row" style={{ marginTop: 14, gap: 8 }}>
                <span className="ink-button" style={{ background: "#fff", color: "var(--ink)", minHeight: 44, flex: 1 }}>{cta}</span>
                <span style={{ color: "rgba(255,255,255,0.8)", padding: "0 10px", fontSize: 14 }}>{memberCopy.web.close}</span>
              </div>
            </div>
          </LivingPhoto>
        ) : (
          <div style={{ position: "relative", paddingTop: 120 }}>
            {/* the Home behind the sheet: the same photograph, still and dimmed */}
            <img src={photo.src} alt="" style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", objectPosition: photo.focus ?? "50% 50%", borderRadius: 26, opacity: 0.7 }} />
            <Glass strong className="lift manage-preview-sheet" data-testid="campaign-preview-sheet">
              <div style={{ display: "grid", placeItems: "center", paddingBottom: 8 }}>
                <span style={{ width: 40, height: 5, borderRadius: 3, background: "rgba(27,22,18,0.18)" }} />
              </div>
              <div className="kicker">{kicker}</div>
              <div className="serif" style={{ margin: "4px 0 0", fontSize: 26, fontWeight: 500, lineHeight: 1.1, overflowWrap: "anywhere" }}>{title}</div>
              <div style={{ fontSize: 15, color: "var(--smoke)", lineHeight: 1.45, marginTop: 10, whiteSpace: "pre-line", overflowWrap: "anywhere" }}>{body}</div>
              <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
                <span className="ink-button">{cta}</span>
                <span className="ghost-button">{memberCopy.campaign.later}</span>
              </div>
            </Glass>
          </div>
        )}
      </div>
    </div>
  );
}
