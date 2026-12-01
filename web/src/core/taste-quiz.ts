import { TASTE_ALONE, TASTE_QUESTIONS, TASTE_QUIZ, isMultiChoice, type TasteAnswerInput, type TasteQuestion } from "@/src/contract/api";

/**
 * «Déjanos conocerte» as a state machine: one question per step, back and skip everywhere, the
 * permission first when it is missing, then saving and the thanks. Pure: no clock, no storage,
 * no network. The answers live here until they are sent, and in the server's answer after that;
 * they never go into usage events, storage or a URL.
 */

export type QuizQuestion = (typeof TASTE_QUIZ)[number];

/** What the member chose so far, per question, in the order the question lists its answers. */
export type QuizAnswers = Partial<Record<QuizQuestion, string[]>>;

/**
 * - `consent`: the `personalisation` permission is missing; nothing can be saved without it.
 * - `question`: answering.
 * - `saving`: on its way to the house.
 * - `done`: saved; the thanks and the first picks.
 * - `failed`: the house did not take it; «Intentar de nuevo» goes back to `saving`.
 * - `closed`: back from the first step, or «Ahora no»: the screen leaves.
 */
export type QuizPhase = "consent" | "question" | "saving" | "done" | "failed" | "closed";

export type QuizState = {
  phase: QuizPhase;
  /** Index into `visibleQuestions(answers)`. */
  index: number;
  answers: QuizAnswers;
  /** Which way the last step moved, for the slide. */
  direction: 1 | -1;
};

export type QuizAction =
  | { type: "consented" }
  | { type: "choose"; question: QuizQuestion; answer: string }
  | { type: "next" }
  | { type: "skip" }
  | { type: "back" }
  | { type: "close" }
  | { type: "saved" }
  | { type: "failed" }
  | { type: "retry" };

/** How a question is drawn: big photographs, the four bags, or chips. */
export const QUESTION_LAYOUT: Record<QuizQuestion, "photos" | "bags" | "chips"> = {
  drink: "photos",
  milk: "chips",
  food: "photos",
  profile: "bags",
  moment: "chips",
  home_brew: "photos",
  interests: "chips",
};

/** The milk is asked only of someone whose way of drinking can carry it. */
const MILK_DRINKS = new Set(["with_milk", "cold", "no_coffee"]);

/** The questions of this run, in order: all seven, but the milk when nothing chosen takes milk. */
export function visibleQuestions(answers: QuizAnswers): QuizQuestion[] {
  const drinks = answers.drink ?? [];
  const milk = drinks.length === 0 || drinks.some((drink) => MILK_DRINKS.has(drink));
  return TASTE_QUIZ.filter((question) => question !== "milk" || milk);
}

function ordered(question: QuizQuestion, answers: Iterable<string>): string[] {
  const set = new Set(answers);
  return (TASTE_QUESTIONS[question] as readonly string[]).filter((answer) => set.has(answer));
}

/** The answers on file, as the quiz holds them (the first design's questions are not asked again and are dropped). */
export function answersFrom(stored: readonly { question: TasteQuestion; answer: string }[]): QuizAnswers {
  const out: QuizAnswers = {};
  for (const question of TASTE_QUIZ) {
    const chosen = stored.filter((row) => row.question === question).map((row) => row.answer);
    if (chosen.length > 0) out[question] = ordered(question, chosen);
  }
  return out;
}

export function quizStart(input: { consent: boolean; stored: readonly { question: TasteQuestion; answer: string }[] }): QuizState {
  return { phase: input.consent ? "question" : "consent", index: 0, answers: answersFrom(input.stored), direction: 1 };
}

export function currentQuestion(state: QuizState): QuizQuestion | null {
  if (state.phase !== "question") return null;
  return visibleQuestions(state.answers)[state.index] ?? null;
}

/** One answer tapped. One-answer question: it replaces the other. Several: it toggles; «Solo café» and «No preparo» clear the rest and are cleared by them. */
export function choose(answers: QuizAnswers, question: QuizQuestion, answer: string): QuizAnswers {
  if (!(TASTE_QUESTIONS[question] as readonly string[]).includes(answer)) return answers;
  const current = answers[question] ?? [];
  let next: string[];
  if (!isMultiChoice(question)) {
    next = current.length === 1 && current[0] === answer ? current : [answer];
  } else if (current.includes(answer)) {
    next = current.filter((entry) => entry !== answer);
  } else {
    const alone = (TASTE_ALONE[question] ?? []) as readonly string[];
    next = alone.includes(answer) ? [answer] : [...current.filter((entry) => !alone.includes(entry)), answer];
  }
  const out = { ...answers };
  if (next.length > 0) out[question] = ordered(question, next);
  else delete out[question];
  return out;
}

function advance(state: QuizState, answers: QuizAnswers): QuizState {
  const steps = visibleQuestions(answers);
  const current = currentQuestion(state);
  // where the question just answered sits now (the milk may have come or gone before it)
  const at = current ? steps.indexOf(current) : state.index;
  if (at + 1 >= steps.length) return { ...state, answers, phase: "saving", direction: 1 };
  return { ...state, answers, index: at + 1, direction: 1 };
}

export function quizReducer(state: QuizState, action: QuizAction): QuizState {
  switch (action.type) {
    case "consented":
      return state.phase === "consent" ? { ...state, phase: "question", index: 0, direction: 1 } : state;
    case "choose": {
      if (state.phase !== "question" || currentQuestion(state) !== action.question) return state;
      return { ...state, answers: choose(state.answers, action.question, action.answer) };
    }
    case "next":
      return state.phase === "question" ? advance(state, state.answers) : state;
    case "skip": {
      const question = currentQuestion(state);
      if (!question) return state;
      const answers = { ...state.answers };
      delete answers[question];
      return advance(state, answers);
    }
    case "back":
      if (state.phase === "consent") return { ...state, phase: "closed" };
      if (state.phase === "failed") return { ...state, phase: "question", index: Math.max(0, visibleQuestions(state.answers).length - 1), direction: -1 };
      if (state.phase !== "question") return state;
      return state.index === 0 ? { ...state, phase: "closed" } : { ...state, index: state.index - 1, direction: -1 };
    case "close":
      return { ...state, phase: "closed" };
    case "saved":
      return state.phase === "saving" ? { ...state, phase: "done" } : state;
    case "failed":
      return state.phase === "saving" ? { ...state, phase: "failed" } : state;
    case "retry":
      return state.phase === "failed" ? { ...state, phase: "saving" } : state;
  }
}

/** The bar on top: the consent counts as no step; the thanks fills it. */
export function progressOf(state: QuizState): { step: number; total: number; ratio: number } {
  const total = visibleQuestions(state.answers).length;
  if (state.phase === "consent" || state.phase === "closed") return { step: 0, total, ratio: 0 };
  if (state.phase !== "question") return { step: total, total, ratio: 1 };
  return { step: state.index + 1, total, ratio: state.index / total };
}

/** What `PUT /me/taste-answers` sends: one entry per answer, the questions of this run only, in the quiz's order. */
export function requestOf(answers: QuizAnswers): TasteAnswerInput[] {
  const out: TasteAnswerInput[] = [];
  for (const question of visibleQuestions(answers)) {
    for (const answer of answers[question] ?? []) out.push({ question, answer } as TasteAnswerInput);
  }
  return out;
}

export function answeredCount(answers: QuizAnswers): number {
  return visibleQuestions(answers).filter((question) => (answers[question] ?? []).length > 0).length;
}
