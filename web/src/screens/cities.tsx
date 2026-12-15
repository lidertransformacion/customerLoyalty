import { motion } from "motion/react";
import { useNavigate } from "react-router";

import type { CityId } from "../core/catalog";
import { cityCards } from "../core/cities";
import { menuOnly } from "../core/mode";
import { BRAND, photoSpec } from "../core/photos";
import { useCopy, useLocale } from "../i18n";
import { LivingPhoto } from "../motion/living-photo";
import { Product } from "../motion/product";
import { LangSwitch } from "../sheets/minimal";
import { useCity } from "../state/catalog";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import "./cities.css";

/** The menu's front door: the pour, the logo, and one card per city. Tapping a card opens that city's menu. */
export function CitiesScreen() {
  const copy = useCopy();
  const { lang, setLang, market } = useLocale();
  const navigate = useNavigate();
  const { catalog, source, setCity } = useCity();
  const cards = cityCards(market.id === "CL" ? "CL" : "CO");
  const picked = source === "chosen" || source === "url";
  const menuPath = menuOnly ? "/" : "/menu";

  const choose = (id: CityId) => {
    setCity(id, "chosen");
    navigate(menuPath);
  };

  return (
    <Screen dark testId="cities">
      <LivingPhoto photo={photoSpec("filter.jpg")} radius={0} style={{ position: "absolute", inset: 0 }} interactive>
        <div style={{ position: "absolute", inset: 0, background: "linear-gradient(180deg, rgba(27,22,18,0.6) 0%, rgba(27,22,18,0.2) 30%, rgba(27,22,18,0.55) 58%, rgba(27,22,18,0.97) 100%)" }} />
      </LivingPhoto>

      <div className="ct">
        <div className="ct-top">
          <div className="kicker" style={{ color: "rgba(255,255,255,0.75)" }}>{market.id === "CL" ? copy.market.chile : copy.market.colombia}</div>
          <LangSwitch lang={lang} setLang={setLang} dark />
        </div>

        <motion.div className="ct-head" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1, type: "spring", stiffness: 160, damping: 22 }}>
          <img src={BRAND.logoWhite} alt={copy.brand} className="ct-logo" data-testid="cities-logo" />
          <div className="kicker" style={{ color: "rgba(255,255,255,0.7)", marginTop: 18 }}>{copy.cities.kicker}</div>
          <h1 className="serif ct-lead">{copy.cities.lead}</h1>
        </motion.div>

        <div className="ct-list">
          {cards.map((card, i) => {
            const current = picked && catalog.city.id === card.id;
            return (
              <motion.div key={card.id} initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.25 + i * 0.08, type: "spring", stiffness: 160, damping: 22 }}>
                <Press className={`ct-card glass dark lens${current ? " current" : ""}`} onClick={() => choose(card.id)} aria-label={`${copy.cities.open} · ${card.name}`} data-testid={`city-${card.id}`}>
                  <span className="ct-text">
                    <span className="serif ct-name" style={{ display: "block" }}>{card.name}</span>
                    <span className="ct-size" style={{ display: "block" }}>{copy.cities.size(card.chapters, card.products)}</span>
                    {current ? <span className="ct-tag">{copy.cities.current}</span> : null}
                  </span>
                  {card.photo ? <Product src={card.photo.src} size={86} style={{ pointerEvents: "none" }} /> : null}
                  <span className="ct-go" aria-hidden="true">
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M9 5l7 7-7 7" /></svg>
                  </span>
                </Press>
              </motion.div>
            );
          })}
        </div>
      </div>
    </Screen>
  );
}
