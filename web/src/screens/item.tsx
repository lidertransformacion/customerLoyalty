import { motion } from "motion/react";
import { useState } from "react";
import { useNavigate, useParams } from "react-router";


import { groupsOf } from "../core/chile";
import { kindOf } from "../core/colombia";
import { estimatedCerezas } from "../core/earn";
import { menuOnly } from "../core/mode";
import { visualFor } from "../core/visuals";
import { useCopy, useLocale } from "../i18n";
import { Approach } from "../motion/approach";
import { LivingPhoto } from "../motion/living-photo";
import { Product } from "../motion/product";
import { useAccount } from "../state/account";
import { useCatalog, useMenuPaper } from "../state/catalog";
import { useFlag } from "../state/config";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";

import { lineLabel } from "../sheets/minimal";
import "./item.css";
import { useBack } from "../ui/use-back";

/** One product. The photograph lives: it pours, sweats cold, steams or fizzes. Packs float in 3D. */
export function ItemScreen() {
  const copy = useCopy();
  const { money } = useLocale();
  const navigate = useNavigate();
  const back = useBack();
  const { id } = useParams();
  const catalog = useCatalog();
  const { account, dispatch } = useAccount();
  const item = catalog.items.find((entry) => entry.id === id);
  // the size or blend the order takes: the line that was opened, until another is chosen
  const [chosen, setChosen] = useState<string | null>(null);
  useMenuPaper();
  // beans earn double only while the counter counts them so (grain_at_counter); off, the plain number
  const grainDouble = useFlag("grain_at_counter");

  if (!item) {
    return (
      <Screen testId="item">
        <div className="pad pad-top">
          <div className="serif-italic" style={{ fontSize: 18 }}>{copy.menu.missingItem}</div>
          <button onClick={() => back()} className="chip" style={{ marginTop: 12, background: "var(--cream)" }} data-testid="item-missing-back">{copy.back}</button>
        </div>
      </Screen>
    );
  }

  const category = catalog.categories.find((c) => c.id === item.category);
  // the product this line belongs to: all its sizes or blends are priced on the card
  const group = groupsOf(catalog, item.category).find((entry) => entry.lines.some((line) => line.id === item.id));
  const lines = group && (group.lines.length > 1 || item.name.includes(" · ")) ? group.lines : null;
  const kind = kindOf(item.id);
  const visual = visualFor(item);
  const pairing = item.description.match(/(?:Maridaje|Pairing):\s*(.+?)\.?$/)?.[1];
  // With several sizes or blends, a signed-in guest picks the one to add; the cerezas follow it.
  const picking = !menuOnly && !!account && !!lines && lines.length > 1;
  const line = (picking && lines.find((entry) => entry.id === chosen)) || item;
  const inOrder = account?.order.find((entry) => entry.itemId === line.id)?.quantity ?? 0;
  const points = estimatedCerezas(line, grainDouble);
  const earnsAtCounter = grainDouble ? copy.menu.earnsAtCounter : copy.menu.earnsAtCounterPlain;
  // A plate without ground, or a photograph the print has few pixels of, sits whole on the paper
  // at a size it can hold sharp, instead of being stretched across the screen.
  const onPaper = visual.kind === "photo" && (!!visual.photo.cutout || !!visual.photo.studio || (visual.photo.native ?? 9999) < 1100);
  const dark = visual.kind === "photo" && !onPaper;
  const sharpWidth = visual.kind === "photo" ? Math.round((visual.photo.native ?? 1200) / 1.6) : 0;

  return (
    <Screen direction="up" testId="item" className="full">
      <div className="scroll it-scroll">
        <div className={`it-hero${visual.kind === "photo" ? " photo" : ""}`}>
          {visual.kind === "photo" && onPaper && visual.photo.crop ? (
            // a small subject in a large square of white: the square is sized and placed so the subject itself
            // fills what is free between the top of the screen and the card, whole, never cut
            <div style={{ position: "absolute", inset: 0, background: "var(--paper)", overflow: "hidden", padding: "calc(var(--sat) + 62px) 14px 52px" }}>
              <div style={{ position: "relative", width: "100%", height: "100%", containerType: "size" }}>
                <Approach
                  id={item.id}
                  style={{
                    position: "absolute",
                    ["--side" as string]: `min(${(10000 / visual.photo.crop.w).toFixed(1)}cqw, ${(10000 / visual.photo.crop.h).toFixed(1)}cqh, ${Math.round(sharpWidth * 1.35)}px)`,
                    width: "var(--side)",
                    height: "var(--side)",
                    left: `calc(50cqw - var(--side) * ${((visual.photo.crop.x + visual.photo.crop.w / 2) / 100).toFixed(4)})`,
                    top: `calc(50cqh - var(--side) * ${((visual.photo.crop.y + visual.photo.crop.h / 2) / 100).toFixed(4)})`,
                  }}
                  from={0.9}
                  to={1}
                >
                  <LivingPhoto photo={{ ...visual.photo, cutout: true }} radius={18} style={{ width: "100%", height: "100%" }} testId={`living-${visual.photo.mood}`} />
                </Approach>
              </div>
            </div>
          ) : visual.kind === "photo" && onPaper ? (
            <div style={{ position: "absolute", inset: 0, background: "var(--paper)", display: "grid", placeItems: "center", overflow: "hidden", padding: visual.photo.wide ? "calc(var(--sat) + 40px) 8px 40px" : "calc(var(--sat) + 70px) 20px 56px" }}>
              {/* the product comes closer, slowly, from the moment it opens */}
              <Approach
                id={item.id}
                // a wide subject takes the screen's width; the white above and below it spills out of sight
                style={visual.photo.wide ? { width: `min(100%, ${sharpWidth}px)`, aspectRatio: "1", height: "auto" } : { width: `min(100%, ${sharpWidth}px)`, height: "100%" }}
              >
                <LivingPhoto photo={{ ...visual.photo, cutout: true }} radius={18} style={{ width: "100%", height: "100%" }} testId={`living-${visual.photo.mood}`} />
              </Approach>
            </div>
          ) : visual.kind === "photo" ? (
            <LivingPhoto photo={visual.photo} radius={0} style={{ position: "absolute", inset: 0 }} testId={`living-${visual.photo.mood}`}>
              <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(27,22,18,0.35), rgba(27,22,18,0) 30%, rgba(27,22,18,0) 70%, rgba(255,255,255,1) 100%)" }} />
            </LivingPhoto>
          ) : (
            <div style={{ position: "absolute", inset: 0, background: "radial-gradient(80% 60% at 50% 40%, #f6f1ea, #fff)", display: "grid", placeItems: "center", paddingTop: "var(--sat)" }}>
              <Product src={visual.src} size={Math.min(300, window.innerWidth * 0.7)} testId="product-3d" />
            </div>
          )}
          <button onClick={() => back()} aria-label={copy.back} data-testid="item-back" style={{ position: "absolute", top: "calc(var(--sat) + 14px)", left: 16, zIndex: 2 }}>
            <Glass pill lens dark={dark} style={{ width: 44, height: 44, display: "grid", placeItems: "center", fontSize: 20 }}>←</Glass>
          </button>
        </div>

        <div className="pad it-info">
          <motion.div initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ type: "spring", stiffness: 220, damping: 26, delay: 0.1 }}>
            <Glass strong lens className="it-card" style={{ padding: 20, borderRadius: 28 }}>
              <div className="kicker">{category?.name}</div>
              <h1 className="serif" style={{ fontSize: 32, margin: "4px 0 0", lineHeight: 1.05 }}>{lines || kind ? item.name.split(" · ")[0] : item.name}</h1>
              {kind ? (
                <div className="it-kind" data-testid="item-kind">
                  {kind.trait} · <strong>{kind.origin}</strong>
                </div>
              ) : null}
              <div style={{ display: "flex", gap: 8, marginTop: 8, flexWrap: "wrap" }}>
                {item.vegan ? <span className="chip" style={{ background: "rgba(111,143,75,0.14)", color: "var(--matcha)", minHeight: 30, fontSize: 12 }}>🌱 {copy.menu.plant}</span> : null}
                {item.nuts ? <span className="chip" style={{ background: "rgba(122,67,40,0.12)", color: "var(--roast)", minHeight: 30, fontSize: 12 }}>🥜</span> : null}
                {item.profile && !kind ? <span className="chip" style={{ background: "var(--cream)", minHeight: 30, fontSize: 12 }}>{item.profile}</span> : null}
                {visual.kind === "photo" && visual.photo.mood === "cold" ? <span className="chip" style={{ background: "rgba(120,180,255,0.18)", color: "#2a5a9a", minHeight: 30, fontSize: 12 }}>❄︎</span> : null}
              </div>
              <p style={{ fontSize: 16, lineHeight: 1.45, margin: "14px 0 0" }}>{item.description.replace(/\s*(?:Maridaje|Pairing):.*$/, "")}</p>
              {pairing ? (
                <div style={{ marginTop: 12, padding: 12, borderRadius: 14, background: "var(--cream)", fontSize: 14 }}>
                  <span className="kicker" style={{ display: "block", marginBottom: 2 }}>{copy.book.pairing}</span>
                  {pairing}
                </div>
              ) : null}
              {lines && group ? (
                <ul className={`it-lines${picking ? " picking" : ""}`} data-testid="item-lines">
                  {lines.map((entry) =>
                    picking ? (
                      <li key={entry.id}>
                        <Press quiet className={`it-line${entry.id === line.id ? " on" : ""}`} onClick={() => setChosen(entry.id)} aria-pressed={entry.id === line.id} data-testid={`item-line-${entry.id}`}>
                          <span>{lineLabel(entry, group, copy)}</span>
                          <strong className="serif">{entry.price > 0 ? money(entry.price) : copy.menu.askAtBar}</strong>
                        </Press>
                      </li>
                    ) : (
                      <li key={entry.id}>
                        <span>{lineLabel(entry, group, copy)}</span>
                        <strong className="serif">{entry.price > 0 ? money(entry.price) : copy.menu.askAtBar}</strong>
                      </li>
                    ),
                  )}
                </ul>
              ) : null}
              {lines && !menuOnly && line.price > 0 ? <div className="it-earns" data-testid="item-earns">{earnsAtCounter(points)}</div> : null}
              <div className="row" style={{ justifyContent: "space-between", marginTop: 18, display: lines ? "none" : undefined }}>
                <div className="serif" style={{ fontSize: 30 }} data-testid="item-price">{item.price > 0 ? money(item.price) : copy.menu.askAtBar}</div>
                {!menuOnly && !lines && item.price > 0 ? <div style={{ textAlign: "right", fontSize: 13, color: "var(--roast)", maxWidth: 170, lineHeight: 1.3 }} data-testid="item-earns">{earnsAtCounter(points)}</div> : null}
              </div>
            </Glass>
          </motion.div>
          {!menuOnly ? <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 12, textAlign: "center" }}>{copy.menu.notCharged}</div> : null}
        </div>
      </div>

      <div className={`dock${menuOnly ? " it-dock-back" : ""}`} style={{ position: "absolute", bottom: 0, padding: "12px 20px calc(var(--sab) + 16px)", background: "linear-gradient(180deg, rgba(255,255,255,0), #fff 40%)", display: "flex", gap: 10 }}>
        {menuOnly ? (
          <Press className="ink-button" onClick={() => back()} data-testid="item-back-bottom">{copy.back}</Press>
        ) : account ? (
          <>
            <Press className="ink-button" onClick={() => dispatch({ type: "addToTable", itemId: line.id })} data-testid="item-add">
              {copy.menu.addToTable}
              {inOrder ? <span style={{ background: "#fff", color: "var(--ink)", borderRadius: 999, padding: "2px 9px", fontSize: 13 }}>{inOrder}</span> : null}
            </Press>
            <Press className="ghost-button" style={{ width: "auto", padding: "0 18px" }} onClick={() => navigate("/table")} aria-label={copy.order.title} data-testid="item-go-order">→</Press>
          </>
        ) : (
          <Press className="ink-button" onClick={() => navigate("/signup")} data-testid="item-signup">{copy.order.createAccount}</Press>
        )}
      </div>
    </Screen>
  );
}
