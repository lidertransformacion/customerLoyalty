import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useNavigate } from "react-router";

import { TASTE_QUESTIONS, isMultiChoice, type HomePick } from "@/src/contract/api";
import type { MenuItem } from "@/src/data/menu";

import { haptics } from "../core/haptics";
import { firstNameOf } from "../core/account";
import { answerImage, quizImages, resolvePicks } from "../core/taste-visuals";
import {
  QUESTION_LAYOUT,
  currentQuestion,
  progressOf,
  quizReducer,
  quizStart,
  requestOf,
  visibleQuestions,
  type QuizQuestion,
  type QuizState,
} from "../core/taste-quiz";
import { useCopy, useLocale } from "../i18n";
import { Beans } from "../motion/beans";
import { useReduced } from "../motion/prefs";
import { useAccount } from "../state/account";
import { useCatalog } from "../state/catalog";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { Toggle } from "../ui/toggle";
import { PickRow } from "./taste-parts";
import "./taste.css";

type Copy = ReturnType<typeof useCopy>;

/** A one-answer question moves on by itself, a moment after the tap, so the choice is seen. */
const AUTO_NEXT_MS = 360;

/**
 * «Déjanos conocerte» (`/gustos`): the permission first when it is missing, then one question per
 * step, then the thanks with the first three picks. Back and skip on every step; nothing is saved
 * until the end, and nothing of it goes into usage events.
 */
export function TasteQuizScreen() {
  const copy = useCopy();
  const { money } = useLocale();
  const navigate = useNavigate();
  const catalog = useCatalog();
  const reduced = useReduced();
  const { account, setConsent, setTasteAnswers } = useAccount();
  const consent = !!account?.consents.personalisation.granted;
  const [state, dispatch] = useReducer(quizReducer, undefined, () => quizStart({ consent, stored: account?.tasteAnswers ?? [] }));
  const [granting, setGranting] = useState(false);
  const timer = useRef<number | null>(null);

  // the pictures of every step, fetched while the first one is read
  useEffect(() => {
    for (const src of quizImages()) {
      const image = new Image();
      image.decoding = "async";
      image.src = src;
    }
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, []);

  // closed: back where the member came from (Ajustes, Home), or Home when the quiz was opened directly
  useEffect(() => {
    if (state.phase !== "closed") return;
    const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
    if (idx > 0) navigate(-1);
    else navigate("/home", { replace: true });
  }, [state.phase, navigate]);

  // the end of the questions: saved in one request, then Home asked again for its picks
  useEffect(() => {
    if (state.phase !== "saving") return;
    let live = true;
    void setTasteAnswers(requestOf(state.answers), { quiet: true }).then((done) => {
      if (!live) return;
      if (done) haptics.success();
      dispatch({ type: done ? "saved" : "failed" });
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase]);

  const question = currentQuestion(state);
  const progress = progressOf(state);
  const close = () => {
    if (timer.current) window.clearTimeout(timer.current);
    dispatch({ type: "close" });
  };

  const onGrant = async (value: boolean) => {
    if (granting || !value) return;
    setGranting(true);
    await setConsent("personalisation", true);
    setGranting(false);
  };

  const onChoose = (q: QuizQuestion, answer: string) => {
    haptics.select();
    const wasChosen = (state.answers[q] ?? []).includes(answer);
    dispatch({ type: "choose", question: q, answer });
    if (!isMultiChoice(q) && !wasChosen) {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => dispatch({ type: "next" }), reduced ? 120 : AUTO_NEXT_MS);
    }
  };

  const stepKey = state.phase === "question" ? `q-${question}` : state.phase;
  const slide = reduced ? { opacity: 0 } : { opacity: 0, x: state.direction * 46 };

  return (
    <Screen direction="up" className="tq" testId="taste-quiz">
      <div className="tq-top">
        <Press
          quiet
          className="tq-round glass pill lens"
          onClick={() => (state.phase === "done" ? navigate("/home", { replace: true }) : dispatch({ type: "back" }))}
          aria-label={copy.taste.back}
          data-testid="taste-back"
          disabled={state.phase === "saving"}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 5l-7 7 7 7" /></svg>
        </Press>
        <div className="tq-track" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.step} data-testid="taste-progress">
          <motion.span className="tq-fill" initial={false} animate={{ width: `${Math.max(4, progress.ratio * 100)}%` }} transition={{ type: "spring", stiffness: 180, damping: 26 }} />
        </div>
        <Press quiet className="tq-round glass pill lens" onClick={close} aria-label={copy.taste.close} data-testid="taste-close" disabled={state.phase === "saving"}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </Press>
      </div>

      <div className="tq-body">
        <AnimatePresence mode="popLayout" initial={false} custom={state.direction}>
          <motion.div
            key={stepKey}
            className="tq-step"
            initial={slide}
            animate={{ opacity: 1, x: 0 }}
            exit={reduced ? { opacity: 0 } : { opacity: 0, x: -state.direction * 46 }}
            transition={{ type: "spring", stiffness: 300, damping: 32 }}
            data-testid={`taste-step-${state.phase === "question" ? question : state.phase}`}
          >
            {state.phase === "consent" ? (
              <ConsentStep copy={copy} granted={consent} granting={granting} onGrant={(value) => void onGrant(value)} />
            ) : state.phase === "question" && question ? (
              <QuestionStep copy={copy} state={state} question={question} step={progress.step} total={progress.total} onChoose={onChoose} />
            ) : state.phase === "saving" ? (
              <div style={{ display: "grid", placeItems: "center", minHeight: "60%", textAlign: "center" }} data-testid="taste-saving">
                <div>
                  <Beans profile="PAZ" size={150} />
                  <div className="serif" style={{ fontSize: 22, marginTop: 8 }}>{copy.taste.saving}</div>
                </div>
              </div>
            ) : state.phase === "failed" ? (
              <div style={{ paddingTop: 30 }} data-testid="taste-failed">
                <h1 className="serif tq-title">{copy.taste.saveFailed}</h1>
              </div>
            ) : state.phase === "done" ? (
              <DoneStep
                copy={copy}
                name={firstNameOf(account?.name ?? "")}
                picks={resolvePicks(account?.picks ?? [], catalog.items).slice(0, 3).map(({ pick, item }) => ({ pick, item, price: item.price > 0 ? money(item.price) : copy.menu.askAtBar }))}
                onOpen={(id) => navigate(`/item/${id}`)}
              />
            ) : null}
          </motion.div>
        </AnimatePresence>
      </div>

      <div className="tq-foot">
        {state.phase === "consent" ? (
          <>
            <Press className="tq-skip" onClick={close} data-testid="taste-not-now">{copy.taste.notNow}</Press>
            <Press className="ink-button" disabled={!consent || granting} onClick={() => dispatch({ type: "consented" })} data-testid="taste-start">
              {copy.taste.start}
            </Press>
          </>
        ) : state.phase === "question" && question ? (
          <QuestionFoot copy={copy} state={state} question={question} onSkip={() => dispatch({ type: "skip" })} onNext={() => dispatch({ type: "next" })} />
        ) : state.phase === "failed" ? (
          <>
            <Press className="tq-skip" onClick={() => dispatch({ type: "back" })} data-testid="taste-failed-back">{copy.taste.back}</Press>
            <Press className="ink-button" onClick={() => dispatch({ type: "retry" })} data-testid="taste-retry">{copy.taste.retry}</Press>
          </>
        ) : state.phase === "done" ? (
          <Press className="ink-button" onClick={() => navigate("/home", { replace: true })} data-testid="taste-see-home">{copy.taste.seeHome}</Press>
        ) : null}
      </div>
    </Screen>
  );
}

function ConsentStep({ copy, granted, granting, onGrant }: { copy: Copy; granted: boolean; granting: boolean; onGrant: (value: boolean) => void }) {
  const art = useMemo(
    () => [
      { src: answerImage("drink", "with_milk"), style: { left: "2%", top: 34, width: "44%" }, delay: 0.05 },
      { src: answerImage("profile", "paz"), style: { left: "35%", top: 0, width: "32%" }, delay: 0.15 },
      { src: answerImage("food", "pastry"), style: { right: "0%", top: 46, width: "42%" }, delay: 0.25 },
    ],
    [],
  );
  return (
    <div data-testid="taste-consent">
      <div className="tq-collage" aria-hidden="true">
        {art.map((piece, i) =>
          piece.src ? (
            <motion.img
              key={i}
              src={piece.src}
              alt=""
              style={piece.style}
              initial={{ opacity: 0, y: 24, scale: 0.92 }}
              animate={{ opacity: 1, y: [0, -6, 0], scale: 1 }}
              transition={{ opacity: { delay: piece.delay, duration: 0.5 }, scale: { delay: piece.delay, type: "spring", stiffness: 200, damping: 20 }, y: { delay: 0.8 + piece.delay, duration: 4 + i, repeat: Infinity, ease: "easeInOut" } }}
            />
          ) : null,
        )}
      </div>
      <div className="tq-kicker">{copy.taste.kicker}</div>
      <h1 className="serif tq-title">{copy.taste.title}</h1>
      <div className="tq-hint" style={{ fontSize: 15 }}>{copy.taste.lead}</div>
      <Glass flat className="tq-consent" style={{ background: "rgba(246,241,234,0.72)" }}>
        <div className="serif" style={{ fontSize: 19, marginTop: 12 }}>{copy.taste.consentTitle}</div>
        <div className="tq-note" style={{ marginTop: 4 }}>{copy.taste.consentBody}</div>
        <Toggle label={copy.taste.consentSwitch} checked={granted} busy={granting} onChange={onGrant} testId="taste-consent-switch" />
      </Glass>
      <div className="tq-note" role="status" data-testid="taste-consent-note">{granted ? copy.taste.consentOn : copy.taste.consentOff}</div>
    </div>
  );
}

function QuestionStep({ copy, state, question, step, total, onChoose }: { copy: Copy; state: QuizState; question: QuizQuestion; step: number; total: number; onChoose: (question: QuizQuestion, answer: string) => void }) {
  const words = copy.taste.questions[question];
  const chosen = state.answers[question] ?? [];
  const answers = TASTE_QUESTIONS[question] as readonly string[];
  const labels = copy.taste.answers[question] as Record<string, { label: string; sub: string }>;
  const layout = QUESTION_LAYOUT[question];
  const enter = (i: number) => ({ initial: { opacity: 0, y: 16 }, animate: { opacity: 1, y: 0 }, transition: { delay: 0.04 + i * 0.045, type: "spring" as const, stiffness: 320, damping: 26 } });

  return (
    <div>
      <div className="tq-kicker" data-testid="taste-step-count">{copy.taste.step(step, total)}</div>
      <h1 className="serif tq-title" data-testid="taste-question-title">{words.title}</h1>
      <div className="tq-hint">{words.hint || (isMultiChoice(question) ? copy.taste.pickMany : copy.taste.pickOne)}</div>

      {layout === "photos" ? (
        <div className="tq-grid">
          {answers.map((answer, i) => {
            const on = chosen.includes(answer);
            const wide = answers.length % 2 === 1 && i === answers.length - 1;
            const src = answerImage(question, answer);
            return (
              <motion.div key={answer} {...enter(i)} style={wide ? { gridColumn: "1 / -1" } : undefined}>
                <Press
                  className={`tq-card${on ? " on" : ""}${wide ? " wide" : ""}`}
                  style={{ width: "100%" }}
                  animate={{ scale: on ? 1.015 : 1 }}
                  onClick={() => onChoose(question, answer)}
                  aria-pressed={on}
                  data-testid={`taste-answer-${question}-${answer}`}
                >
                  <span className="tq-photo">{src ? <img src={src} alt="" decoding="async" /> : null}</span>
                  <span>
                    <span className="tq-label">{labels[answer]?.label}</span>
                    {labels[answer]?.sub ? <span className="tq-sub">{labels[answer]?.sub}</span> : null}
                  </span>
                  <Check on={on} />
                </Press>
              </motion.div>
            );
          })}
        </div>
      ) : layout === "bags" ? (
        <div className="tq-bags">
          {answers.map((answer, i) => {
            const on = chosen.includes(answer);
            const src = answerImage(question, answer);
            if (!src) {
              return (
                <motion.div key={answer} {...enter(i)} style={{ gridColumn: "1 / -1" }}>
                  <Press className={`tq-chip${on ? " on" : ""}`} onClick={() => onChoose(question, answer)} aria-pressed={on} data-testid={`taste-answer-${question}-${answer}`}>
                    <span className="tq-icon"><Spark /></span>
                    <span className="grow">
                      <span className="tq-label">{labels[answer]?.label}</span>
                      <span className="tq-sub">{labels[answer]?.sub}</span>
                    </span>
                  </Press>
                </motion.div>
              );
            }
            return (
              <motion.div key={answer} {...enter(i)}>
                <Press className={`tq-bag${on ? " on" : ""}`} style={{ width: "100%" }} animate={{ scale: on ? 1.02 : 1, y: on ? -3 : 0 }} onClick={() => onChoose(question, answer)} aria-pressed={on} data-testid={`taste-answer-${question}-${answer}`}>
                  <img src={src} alt="" decoding="async" />
                  <span className="tq-label serif">{labels[answer]?.label}</span>
                  <span className="tq-sub">{labels[answer]?.sub}</span>
                  <Check on={on} />
                </Press>
              </motion.div>
            );
          })}
        </div>
      ) : (
        <div className="tq-chips">
          {answers.map((answer, i) => {
            const on = chosen.includes(answer);
            return (
              <motion.div key={answer} {...enter(i)}>
                <Press className={`tq-chip${on ? " on" : ""}`} onClick={() => onChoose(question, answer)} aria-pressed={on} data-testid={`taste-answer-${question}-${answer}`}>
                  <span className="tq-icon"><ChipIcon question={question} answer={answer} /></span>
                  <span className="grow">
                    <span className="tq-label">{labels[answer]?.label}</span>
                    {labels[answer]?.sub ? <span className="tq-sub">{labels[answer]?.sub}</span> : null}
                  </span>
                  <AnimatePresence>
                    {on ? (
                      <motion.svg key="tick" initial={{ scale: 0 }} animate={{ scale: 1 }} exit={{ scale: 0 }} width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ffd39a" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></motion.svg>
                    ) : null}
                  </AnimatePresence>
                </Press>
              </motion.div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function QuestionFoot({ copy, state, question, onSkip, onNext }: { copy: Copy; state: QuizState; question: QuizQuestion; onSkip: () => void; onNext: () => void }) {
  const chosen = (state.answers[question] ?? []).length;
  const multi = isMultiChoice(question);
  return (
    <>
      <Press className="tq-skip" onClick={onSkip} data-testid="taste-skip">{copy.taste.skip}</Press>
      {multi || chosen > 0 ? (
        <Press className="ink-button" disabled={chosen === 0} onClick={onNext} data-testid="taste-next">
          {multi && chosen > 0 ? copy.taste.doneCount(chosen) : copy.taste.done}
        </Press>
      ) : (
        <span className="grow" />
      )}
    </>
  );
}

function DoneStep({ copy, name, picks, onOpen }: { copy: Copy; name: string; picks: { pick: HomePick; item: MenuItem; price: string }[]; onOpen: (id: string) => void }) {
  return (
    <div data-testid="taste-done">
      <motion.div initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 260, damping: 16 }} style={{ width: 64, height: 64, borderRadius: 32, background: "var(--action)", display: "grid", placeItems: "center", marginTop: 10 }}>
        <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#ffd39a" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
      </motion.div>
      <h1 className="serif tq-title" style={{ marginTop: 16 }} data-testid="taste-done-title">{copy.taste.savedTitle(name)}</h1>
      {picks.length > 0 ? (
        <>
          <div className="tq-hint" style={{ fontSize: 16, color: "var(--ink)" }}>{copy.taste.savedLead}</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
            {picks.map(({ pick, item, price }, i) => (
              <PickRow key={item.id} item={item} pick={pick} price={price} index={i} onOpen={() => onOpen(item.id)} />
            ))}
          </div>
        </>
      ) : (
        <div className="tq-hint" data-testid="taste-done-empty">{copy.taste.savedEmpty}</div>
      )}
      <div className="tq-note">{copy.taste.savedNote}</div>
      <div className="tq-note" style={{ marginTop: 4 }}>{copy.taste.noCerezas}</div>
    </div>
  );
}

function Check({ on }: { on: boolean }) {
  return (
    <AnimatePresence>
      {on ? (
        <motion.span key="check" className="tq-check" initial={{ scale: 0, rotate: -30 }} animate={{ scale: 1, rotate: 0 }} exit={{ scale: 0 }} transition={{ type: "spring", stiffness: 500, damping: 24 }}>
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
        </motion.span>
      ) : null}
    </AnimatePresence>
  );
}

function Spark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M18 6l-2.5 2.5M8.5 15.5 6 18" /></svg>
  );
}

/** Small line drawings for the chips: the hour of the day, the milk, what the house offers. */
function ChipIcon({ question, answer }: { question: QuizQuestion; answer: string }) {
  const stroke = { fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round" as const, strokeLinejoin: "round" as const };
  if (question === "moment") {
    if (answer === "morning") return <svg width="20" height="20" viewBox="0 0 24 24" {...stroke}><path d="M4 18h16M7 18a5 5 0 0 1 10 0M12 6v3M5.6 9.6l1.8 1.8M18.4 9.6l-1.8 1.8" /></svg>;
    if (answer === "midday") return <svg width="20" height="20" viewBox="0 0 24 24" {...stroke}><circle cx="12" cy="12" r="4" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6 17 7M7 17l-1.4 1.4" /></svg>;
    return <svg width="20" height="20" viewBox="0 0 24 24" {...stroke}><path d="M4 18h16M8 18a4 4 0 0 1 8 0M3 14h2M19 14h2M12 9v2" /><path d="M10 6l2-2 2 2" /></svg>;
  }
  if (question === "milk") {
    if (answer === "none") return <svg width="20" height="20" viewBox="0 0 24 24" {...stroke}><path d="M8 3h8M9 3v3l-2 4v11h10V10l-2-4V3" /><path d="M4 4l16 16" /></svg>;
    if (answer === "oat") return <svg width="20" height="20" viewBox="0 0 24 24" {...stroke}><path d="M12 21V9M12 9c-3-1-4-4-4-6 3 0 4 3 4 6ZM12 9c3-1 4-4 4-6-3 0-4 3-4 6ZM12 14c-3-1-4-3-4-5 3 0 4 2 4 5ZM12 14c3-1 4-3 4-5-3 0-4 2-4 5Z" /></svg>;
    if (answer === "almond") return <svg width="20" height="20" viewBox="0 0 24 24" {...stroke}><path d="M12 3c4 3 6 7 6 10a6 6 0 0 1-12 0c0-3 2-7 6-10Z" /><path d="M12 8v9" /></svg>;
    return <svg width="20" height="20" viewBox="0 0 24 24" {...stroke}><path d="M8 3h8M9 3v3l-2 4v11h10V10l-2-4V3M7 13h10" /></svg>;
  }
  // interests
  if (answer === "tastings") return <svg width="20" height="20" viewBox="0 0 24 24" {...stroke}><path d="M5 10h14l-1.5 7a3 3 0 0 1-3 2.4h-5a3 3 0 0 1-3-2.4ZM9 4c0 1.5 1 1.5 1 3M13 4c0 1.5 1 1.5 1 3" /></svg>;
  if (answer === "releases") return <Spark />;
  if (answer === "classes") return <svg width="20" height="20" viewBox="0 0 24 24" {...stroke}><path d="M6 5h12l-3 7H9ZM9 12l1 7h4l1-7M12 2v3" /></svg>;
  return <svg width="20" height="20" viewBox="0 0 24 24" {...stroke}><rect x="4" y="5" width="16" height="15" rx="3" /><path d="M4 10h16M9 3v4M15 3v4" /></svg>;
}
