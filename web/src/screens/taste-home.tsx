import { motion } from "motion/react";

import { TASTE_QUIZ, type TasteAnswerView } from "@/src/contract/api";

import { answerImage } from "../core/taste-visuals";
import { useCopy } from "../i18n";
import { useAccount } from "../state/account";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";

type Copy = ReturnType<typeof useCopy>;

/** Three real photographs of the menu, floating: a cup, a bag, a plate. */
function Art({ className, size }: { className: string; size: number }) {
  const pieces = [
    { src: answerImage("drink", "with_milk"), style: { left: 0, top: size * 0.22, width: size * 0.56 }, delay: 0 },
    { src: answerImage("profile", "libre"), style: { left: size * 0.38, top: 0, width: size * 0.36 }, delay: 0.12 },
    { src: answerImage("food", "pastry"), style: { left: size * 0.5, top: size * 0.4, width: size * 0.5 }, delay: 0.24 },
  ];
  return (
    <div className={className} aria-hidden="true" style={{ width: size, height: size }}>
      {pieces.map((piece, i) =>
        piece.src ? (
          <motion.img
            key={i}
            src={piece.src}
            alt=""
            style={piece.style}
            initial={{ opacity: 0, y: 14 }}
            animate={{ opacity: 1, y: [0, -5, 0] }}
            transition={{ opacity: { delay: piece.delay, duration: 0.5 }, y: { delay: 0.6 + piece.delay, duration: 4 + i, repeat: Infinity, ease: "easeInOut" } }}
          />
        ) : null,
      )}
    </div>
  );
}

/** Home's quiet card: glass, menu photographs, «Empezar» and «Ahora no». */
export function TasteBanner({ onStart, onNotNow }: { onStart: () => void; onNotNow: () => void }) {
  const copy = useCopy();
  return (
    <Glass flat className="tq-banner" data-testid="taste-banner">
      <Art className="tq-banner-art" size={150} />
      <div style={{ position: "relative", maxWidth: "60%" }}>
        <div className="kicker" style={{ color: "var(--roast)" }}>{copy.taste.kicker}</div>
        <div className="serif" style={{ fontSize: 25, lineHeight: 1.05, marginTop: 4 }}>{copy.taste.bannerTitle}</div>
        <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 6, lineHeight: 1.4 }}>{copy.taste.bannerBody}</div>
      </div>
      <div className="row" style={{ position: "relative", marginTop: 14, gap: 8 }}>
        <Press className="ink-button" style={{ minHeight: 44, flex: 1 }} onClick={onStart} data-testid="taste-banner-start">{copy.taste.start}</Press>
        <Press quiet onClick={onNotNow} style={{ color: "var(--roast)", padding: "0 12px", fontSize: 14, fontWeight: 500, minHeight: 44 }} data-testid="taste-banner-not-now">
          {copy.taste.notNow}
        </Press>
      </div>
    </Glass>
  );
}

/** The pop-up: the same offer from the foot of the screen, once a week at most. */
export function TasteSheet({ open, onStart, onNotNow, onClose }: { open: boolean; onStart: () => void; onNotNow: () => void; onClose: () => void }) {
  const copy = useCopy();
  return (
    <Sheet open={open} onClose={onClose} kicker={copy.taste.sheetKicker} title={copy.taste.sheetTitle}>
      <div data-testid="taste-sheet">
        <div style={{ display: "grid", placeItems: "center", margin: "4px 0 2px" }}>
          <Art className="tq-collage" size={190} />
        </div>
        <div style={{ fontSize: 15, color: "var(--smoke)", lineHeight: 1.45 }}>{copy.taste.sheetBody}</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
          <Press className="ink-button" onClick={onStart} data-testid="taste-sheet-start">{copy.taste.start}</Press>
          <Press className="ghost-button" onClick={onNotNow} data-testid="taste-sheet-not-now">{copy.taste.notNow}</Press>
        </div>
      </div>
    </Sheet>
  );
}

/** «Tus gustos» in words: each question answered, its answers joined. */
export function answerSummary(copy: Copy, answers: readonly TasteAnswerView[]): { question: string; answers: string }[] {
  return TASTE_QUIZ.flatMap((question) => {
    const chosen = answers.filter((row) => row.question === question).map((row) => (copy.taste.answers[question] as Record<string, { label: string }>)[row.answer]?.label ?? row.answer);
    return chosen.length > 0 ? [{ question: copy.taste.questions[question].title, answers: chosen.join(" · ") }] : [];
  });
}

/** «¿Por qué veo esto?»: how the picks are chosen, the member's own answers, and a way to change them. */
export function WhySheet({ open, onClose, onChange, byAi = false }: { open: boolean; onClose: () => void; onChange: () => void; /** Schema 6: the picks on Home come from the AI profile. */ byAi?: boolean }) {
  const copy = useCopy();
  const { account } = useAccount();
  const summary = answerSummary(copy, account?.tasteAnswers ?? []);
  return (
    <Sheet open={open} onClose={onClose} kicker={copy.taste.forYouKicker} title={copy.taste.whyTitle}>
      <div data-testid="why-sheet">
        {byAi ? (
          <div className="kicker" style={{ color: "var(--roast)", marginBottom: 6 }} data-testid="why-ai">{copy.taste.whyAiNote}</div>
        ) : null}
        <div style={{ fontSize: 15, color: "var(--smoke)", lineHeight: 1.45 }} data-testid="why-body">{byAi ? copy.taste.whyBodyAi : copy.taste.whyBody}</div>
        {byAi ? <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.45, marginTop: 8 }}>{copy.taste.whyOff}</div> : null}
        {summary.length > 0 ? (
          <Glass flat className="settings-group" style={{ marginTop: 14, padding: "6px 16px" }}>
            <div className="kicker" style={{ margin: "8px 0 2px" }}>{copy.taste.whyYours}</div>
            {summary.map((row) => (
              <div key={row.question} style={{ padding: "9px 0", borderTop: "1px solid var(--line)" }}>
                <div style={{ fontSize: 12, color: "var(--smoke)" }}>{row.question}</div>
                <div style={{ fontSize: 15, fontWeight: 500, marginTop: 2 }}>{row.answers}</div>
              </div>
            ))}
          </Glass>
        ) : null}
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 16 }}>
          <Press className="ink-button" onClick={onChange} data-testid="why-change">{copy.taste.change}</Press>
        </div>
      </div>
    </Sheet>
  );
}
