import { motion } from "motion/react";
import { useEffect, useState } from "react";

import type { CreateFeedbackRequest, FeedbackDue } from "@/src/contract/api";
import { cleanFeedbackComment, FEEDBACK_ALERT_MAX_RATING, FEEDBACK_COMMENT_MAX_LENGTH, FEEDBACK_RATING_MAX } from "@/src/data/rules";

import type { ApiResult } from "../core/api";
import { haptics } from "../core/haptics";
import { useCopy } from "../i18n";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";

/**
 * «¿Cómo estuvo?» (schema 6): five stars, an optional comment, and «Ahora no». It says plainly who
 * reads the comment. Closing the sheet counts as «Ahora no»: the visit is not asked about again.
 */
export function FeedbackSheet({ due, onSend, onClose }: { due: FeedbackDue | null; onSend: (body: CreateFeedbackRequest) => Promise<ApiResult<unknown>>; onClose: () => void }) {
  const copy = useCopy();
  const words = copy.feedback;
  const [rating, setRating] = useState<number | null>(null);
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [thanks, setThanks] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setRating(null);
    setComment("");
    setThanks(null);
    setFailed(false);
  }, [due?.subjectId]);

  useEffect(() => {
    if (!thanks) return;
    const timer = window.setTimeout(onClose, 1800);
    return () => window.clearTimeout(timer);
  }, [thanks, onClose]);

  if (!due) return <Sheet open={false} onClose={onClose}>{null}</Sheet>;

  const skip = async () => {
    if (busy) return;
    setBusy(true);
    // a skip that cannot reach the house is still a skip on this phone (`core/feedback-prompt.ts`)
    await onSend({ subject: due.subject, subjectId: due.subjectId, rating: null });
    setBusy(false);
    onClose();
  };

  const send = async () => {
    if (busy || rating === null) return;
    setBusy(true);
    setFailed(false);
    const result = await onSend({ subject: due.subject, subjectId: due.subjectId, rating, comment: cleanFeedbackComment(comment) });
    setBusy(false);
    if (result.ok || result.error.code === "conflict") {
      haptics.success();
      setThanks(rating <= FEEDBACK_ALERT_MAX_RATING ? words.thanksLow : words.thanks);
    } else {
      haptics.warn();
      setFailed(true);
    }
  };

  return (
    <Sheet open onClose={() => (thanks ? onClose() : void skip())} kicker={`${words.kicker} · ${due.storeName}`} title={words.title}>
      <div data-testid="feedback-sheet">
        {thanks ? (
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} style={{ fontSize: 16, lineHeight: 1.45, padding: "6px 0 10px" }} data-testid="feedback-thanks">
            {thanks}
          </motion.div>
        ) : (
          <>
            <div style={{ fontSize: 15, color: "var(--smoke)", lineHeight: 1.45 }}>{words.lead(due.storeName)}</div>
            <div role="radiogroup" aria-label={words.title} className="row" style={{ gap: 6, marginTop: 14, justifyContent: "center" }}>
              {Array.from({ length: FEEDBACK_RATING_MAX }, (_, index) => index + 1).map((n) => {
                const on = rating !== null && n <= rating;
                return (
                  <Press
                    key={n}
                    quiet
                    role="radio"
                    aria-checked={rating === n}
                    aria-label={`${words.stars(n)} · ${words.starLabels[n - 1]}`}
                    onClick={() => {
                      haptics.select();
                      setRating(n);
                    }}
                    data-testid={`feedback-star-${n}`}
                    style={{ width: 48, height: 48, display: "grid", placeItems: "center" }}
                  >
                    <motion.svg animate={{ scale: rating === n ? 1.15 : 1 }} width="34" height="34" viewBox="0 0 24 24" fill={on ? "var(--roast)" : "none"} stroke="var(--roast)" strokeWidth="1.6" strokeLinejoin="round">
                      <path d="M12 3.2l2.6 5.5 6 .8-4.4 4.2 1.1 6-5.3-2.9-5.3 2.9 1.1-6L3.4 9.5l6-.8z" />
                    </motion.svg>
                  </Press>
                );
              })}
            </div>
            <div style={{ textAlign: "center", fontSize: 13, color: "var(--roast)", minHeight: 18, marginTop: 2 }} data-testid="feedback-star-label">
              {rating !== null ? words.starLabels[rating - 1] : ""}
            </div>

            {rating !== null ? (
              <Glass flat className="glass-field" style={{ borderRadius: 18, background: "rgba(246,241,234,0.7)", marginTop: 12 }}>
                <label htmlFor="feedback-comment">{words.commentLabel}</label>
                <textarea
                  id="feedback-comment"
                  value={comment}
                  maxLength={FEEDBACK_COMMENT_MAX_LENGTH}
                  onChange={(event) => setComment(event.target.value.slice(0, FEEDBACK_COMMENT_MAX_LENGTH))}
                  placeholder={words.commentPlaceholder}
                  rows={3}
                  data-testid="feedback-comment"
                  style={{ width: "100%", resize: "none", fontSize: 15, lineHeight: 1.4, background: "transparent", border: 0, outline: "none", fontFamily: "inherit", color: "var(--ink)" }}
                />
                <div style={{ textAlign: "right", fontSize: 11, color: "var(--smoke)" }}>{words.commentCount(comment.length, FEEDBACK_COMMENT_MAX_LENGTH)}</div>
              </Glass>
            ) : null}

            <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 10, lineHeight: 1.4 }} data-testid="feedback-who">{words.who}</div>
            {failed ? <div style={{ fontSize: 13, color: "var(--roast)", marginTop: 8 }} data-testid="feedback-failed">{words.failed}</div> : null}

            <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 14 }}>
              <Press className="ink-button" onClick={() => void send()} disabled={busy || rating === null} data-testid="feedback-send" style={{ opacity: rating === null ? 0.5 : 1 }}>
                {busy ? words.sending : words.send}
              </Press>
              <Press className="ghost-button" onClick={() => void skip()} disabled={busy} data-testid="feedback-skip">
                {words.skip}
              </Press>
            </div>
          </>
        )}
      </div>
    </Sheet>
  );
}
