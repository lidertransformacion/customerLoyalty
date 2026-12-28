import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";

import type { ProductRatingView } from "@/src/contract/api";
import type { MenuItem } from "@/src/data/menu";
import { storeName } from "@/src/data/program";
import { cleanFeedbackComment, FEEDBACK_COMMENT_MAX_LENGTH, FEEDBACK_RATING_MAX } from "@/src/data/rules";
import { upcomingTastings } from "@/src/data/tastings";

import { errorText } from "../core/api";
import { haptics } from "../core/haptics";
import { fold } from "@/src/format";
import { readJson, writeJson } from "../core/storage";
import { visualFor } from "../core/visuals";
import { useCopy, useLocale } from "../i18n";
import { useAccount } from "../state/account";
import { useCatalog } from "../state/catalog";
import { api, useFlag } from "../state/config";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";
import { HomePage, useUsuals } from "./home-pages";
import "./benefits.css";

const INTEREST_KEY = "libertario-tasting-interest-v1";
/** How many products show before «Ver más». */
const FIRST_PAGE = 9;

function pictureOf(item: MenuItem): string {
  const visual = visualFor(item);
  return visual.kind === "photo" ? visual.photo.src : visual.src;
}

/**
 * «Crea con nosotros» (27-Dec): the menu tastings to come (`src/data/tastings.ts`), and
 * «Califica nuestros productos»: a product, stars, a word (`POST /me/product-ratings`, schema 17).
 * Easy on purpose: tap a product, tap the stars, send.
 */
export function CreateScreen() {
  const copy = useCopy();
  const words = copy.create;
  const { date, market } = useLocale();
  const { account, track } = useAccount();
  const catalog = useCatalog();
  const feedbackOn = useFlag("feedback");
  const { usuals } = useUsuals(account?.id ?? null);
  const [ratings, setRatings] = useState<Record<string, ProductRatingView>>({});
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [picked, setPicked] = useState<MenuItem | null>(null);
  const [interested, setInterested] = useState<string[]>(() => readJson(INTEREST_KEY, (value): value is string[] => Array.isArray(value)) ?? []);

  const tastings = useMemo(() => upcomingTastings(new Date()), []);

  // the member's newest rating of each product
  useEffect(() => {
    if (!feedbackOn || !account) return;
    const controller = new AbortController();
    void api.call("feedback.myProductRatings", { signal: controller.signal }).then((result) => {
      if (controller.signal.aborted || !result.ok) return;
      setRatings(Object.fromEntries(result.data.items.map((rating) => [rating.itemId, rating])));
    });
    return () => controller.abort();
  }, [feedbackOn, account?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // the products: what the member usually has first, then the menu; a search narrows it
  const products = useMemo(() => {
    const text = fold(query.trim());
    const usual = usuals.map((entry) => entry.item);
    const rest = catalog.items.filter((item) => item.price > 0 && !usual.some((entry) => entry.id === item.id));
    const list = [...usual, ...rest];
    if (!text) return list;
    return list.filter((item) => fold(item.name).includes(text) || fold(item.description).includes(text));
  }, [catalog.items, usuals, query]);
  const shown = all || query.trim() ? products : products.slice(0, FIRST_PAGE);

  const interest = (id: string) => {
    haptics.select();
    const next = interested.includes(id) ? interested : [...interested, id];
    setInterested(next);
    writeJson(INTEREST_KEY, next);
    track({ type: "section_open", surface: "/crea", section: `tasting-interest:${id}` });
  };

  return (
    <HomePage
      testId="create-page"
      title={words.title}
      note={words.note}
      below={
        <RateSheet
          item={picked}
          current={picked ? (ratings[picked.id] ?? null) : null}
          onClose={() => setPicked(null)}
          onRated={(rating) => setRatings((current) => ({ ...current, [rating.itemId]: rating }))}
        />
      }
    >
      {/* the tastings to come */}
      <section data-testid="tastings">
        <div className="kicker">{words.kicker}</div>
        <h2 className="serif cr-title">{words.tastingsTitle}</h2>
        {tastings.length === 0 ? (
          <Glass flat className="cr-empty" data-testid="tastings-empty">{words.tastingsEmpty}</Glass>
        ) : (
          tastings.map((tasting) => {
            const done = interested.includes(tasting.id);
            return (
              <Glass flat key={tasting.id} className="cr-tasting" data-testid={`tasting-${tasting.id}`}>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="serif" style={{ fontSize: 19, lineHeight: 1.1 }}>{tasting.title}</div>
                  <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 3 }}>{words.tastingAt(storeName(tasting.storeId), `${date(tasting.at)}, ${new Date(tasting.at).toLocaleTimeString(market.locale, { hour: "numeric", minute: "2-digit" })}`)}</div>
                  <div style={{ fontSize: 13, marginTop: 4, lineHeight: 1.4 }}>{tasting.note}</div>
                </div>
                <Press className={done ? "chip cr-interest on" : "chip cr-interest"} onClick={() => interest(tasting.id)} disabled={done} data-testid={`tasting-interest-${tasting.id}`}>
                  {done ? words.interested : words.interest}
                </Press>
              </Glass>
            );
          })
        )}
      </section>

      {/* rate a product */}
      <section style={{ marginTop: 30 }} data-testid="rate-products">
        <h2 className="serif cr-title">{words.rateTitle}</h2>
        <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 4, lineHeight: 1.45 }}>{feedbackOn ? words.rateNote : words.off}</div>
        <Glass flat className="glass-field cr-search" style={{ borderRadius: 18, background: "rgba(246,241,234,0.7)" }}>
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={words.search} aria-label={words.search} data-testid="rate-search" style={{ width: "100%", background: "transparent", border: 0, outline: "none", fontSize: 15, fontFamily: "inherit", color: "var(--ink)" }} />
        </Glass>
        <div className="cr-grid" data-testid="rate-grid">
          {shown.map((item) => {
            const mine = ratings[item.id];
            return (
              <Press key={item.id} quiet className="cr-product" onClick={() => (feedbackOn ? setPicked(item) : undefined)} data-testid={`rate-${item.id}`} data-rated={mine ? mine.rating : undefined}>
                <span className="cr-pic" aria-hidden="true">
                  <img src={pictureOf(item)} alt="" loading="lazy" />
                </span>
                <span className="cr-name">{item.name}</span>
                <span className="cr-stars" aria-label={mine ? `${mine.rating}/${FEEDBACK_RATING_MAX}` : undefined}>
                  {Array.from({ length: FEEDBACK_RATING_MAX }, (_, index) => (
                    <Star key={index} on={!!mine && index < mine.rating} size={11} />
                  ))}
                </span>
              </Press>
            );
          })}
        </div>
        {!query.trim() && products.length > FIRST_PAGE ? (
          <div style={{ display: "flex", justifyContent: "center", marginTop: 14 }}>
            <Press className="chip" style={{ background: "var(--cream)", minHeight: 40, padding: "0 20px" }} onClick={() => setAll((value) => !value)} data-testid="rate-more">
              {all ? words.less : words.more}
            </Press>
          </div>
        ) : null}
      </section>
    </HomePage>
  );
}

function Star({ on, size = 30 }: { on: boolean; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill={on ? "var(--roast)" : "none"} stroke="var(--roast)" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3.2l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6L3.4 9.5l6-.8z" />
    </svg>
  );
}

/** One product: its picture, five stars, a word, send. Shows the rating already given. */
function RateSheet({ item, current, onClose, onRated }: { item: MenuItem | null; current: ProductRatingView | null; onClose: () => void; onRated: (rating: ProductRatingView) => void }) {
  const copy = useCopy();
  const words = copy.create;
  const { date } = useLocale();
  const [rating, setRating] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [thanks, setThanks] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    setRating(current?.rating ?? null);
    setComment("");
    setThanks(false);
    setProblem(null);
  }, [item?.id, current?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!thanks) return;
    const timer = window.setTimeout(onClose, 1600);
    return () => window.clearTimeout(timer);
  }, [thanks, onClose]);

  const send = async () => {
    if (!item || busy || rating === null) return;
    setBusy(true);
    setProblem(null);
    const result = await api.call("feedback.rateProduct", { body: { itemId: item.id, rating, comment: cleanFeedbackComment(comment) } });
    setBusy(false);
    if (!result.ok) {
      haptics.warn();
      setProblem(errorText(copy.errors, result.error) || words.failed);
      return;
    }
    haptics.success();
    onRated(result.data.rating);
    setThanks(true);
  };

  return (
    <Sheet open={item !== null} onClose={onClose} kicker={words.rateTitle} title={item?.name ?? ""}>
      {item ? (
        <div data-testid="rate-sheet">
          <AnimatePresence mode="wait">
            {thanks ? (
              <motion.div key="thanks" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} style={{ fontSize: 16, lineHeight: 1.45, padding: "6px 0 10px" }} data-testid="rate-thanks">
                {words.thanks}
              </motion.div>
            ) : (
              <motion.div key="form" initial={{ opacity: 0 }} animate={{ opacity: 1 }}>
                <div className="cr-sheet-pic" aria-hidden="true">
                  <img src={pictureOf(item)} alt="" />
                </div>
                {current ? <div style={{ textAlign: "center", fontSize: 12, color: "var(--smoke)" }} data-testid="rate-current">{words.yourRating} · {words.rated(date(current.createdAt))}</div> : null}
                <div role="radiogroup" aria-label={words.rateTitle} className="row" style={{ gap: 6, marginTop: 10, justifyContent: "center" }}>
                  {Array.from({ length: FEEDBACK_RATING_MAX }, (_, index) => index + 1).map((n) => (
                    <Press key={n} quiet role="radio" aria-checked={rating === n} aria-label={copy.feedback.stars(n)} onClick={() => { haptics.select(); setRating(n); }} data-testid={`rate-star-${n}`} style={{ width: 48, height: 48, display: "grid", placeItems: "center" }}>
                      <motion.span animate={{ scale: rating === n ? 1.15 : 1 }} style={{ display: "block", lineHeight: 0 }}>
                        <Star on={rating !== null && n <= rating} size={34} />
                      </motion.span>
                    </Press>
                  ))}
                </div>
                <div style={{ textAlign: "center", fontSize: 13, color: "var(--roast)", minHeight: 18, marginTop: 2 }} data-testid="rate-star-label">{rating !== null ? copy.feedback.starLabels[rating - 1] : ""}</div>
                {rating !== null ? (
                  <Glass flat className="glass-field" style={{ borderRadius: 18, background: "rgba(246,241,234,0.7)", marginTop: 12 }}>
                    <label htmlFor="rate-comment">{words.commentLabel}</label>
                    <textarea id="rate-comment" value={comment} maxLength={FEEDBACK_COMMENT_MAX_LENGTH} onChange={(event) => setComment(event.target.value.slice(0, FEEDBACK_COMMENT_MAX_LENGTH))} placeholder={words.commentPlaceholder} rows={3} data-testid="rate-comment" style={{ width: "100%", resize: "none", fontSize: 15, lineHeight: 1.4, background: "transparent", border: 0, outline: "none", fontFamily: "inherit", color: "var(--ink)" }} />
                    <div style={{ textAlign: "right", fontSize: 11, color: "var(--smoke)" }}>{copy.feedback.commentCount(comment.length, FEEDBACK_COMMENT_MAX_LENGTH)}</div>
                  </Glass>
                ) : null}
                <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 10, lineHeight: 1.4 }}>{copy.feedback.who}</div>
                {problem ? <div style={{ fontSize: 13, color: "var(--roast)", marginTop: 8 }} data-testid="rate-problem">{problem}</div> : null}
                <Press className="ink-button" style={{ marginTop: 14, opacity: rating === null ? 0.5 : 1 }} onClick={() => void send()} disabled={busy || rating === null} data-testid="rate-send">
                  {busy ? words.sending : words.send}
                </Press>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      ) : null}
    </Sheet>
  );
}
