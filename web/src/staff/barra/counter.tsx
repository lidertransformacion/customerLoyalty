import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";

import type {
  CounterMemberView,
  CounterSearchHit,
  ResolveMemberRequest,
  ResolveMemberResponse,
  ScanInput,
  VoidBlockedReason,
} from "@/src/contract/api";
import type { RewardId } from "@/src/data/rules";

import type { ApiResult } from "../../core/api";
import { haptics } from "../../core/haptics";
import { useFlag } from "../../state/config";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { Sheet } from "../../ui/sheet";
import { mayCall } from "../core/access";
import { barra } from "../i18n/barra";
import { useStaff } from "../session";
import { useStaffNotice } from "../shell";
import {
  afterRedeem,
  afterResolve,
  alreadyPosted,
  EMPTY_SCAN_MEMORY,
  expectOf,
  forgetCode,
  forgetPresence,
  openVisit,
  presenceState,
  redemptionsToday,
  remember,
  unremember,
  visitExpired,
  withMember,
  type ScanMemory,
  type Visit,
} from "./core/flow";
import { displayName, firstNameOf, rewardChoices, type RewardBlockReason, type RewardChoice } from "./core/member";
import { PurchaseSheetBody } from "./purchase-sheet";
import { classifyQuery, type QueryProblem } from "./core/query";
import { afterRefusal, doneVoidText, isConnectionFailure, isStaffCedulaMissing, refusalText, type CounterAction } from "./core/refusal";
import { READ_RETRY_DELAYS_MS, REDEEM_RETRY_DELAYS_MS, withRetries } from "./core/retry";
import { EMPTY_TRACE, EMPTY_WEDGE, feedWedge, inputOfKeys, scanInputOf, traceKey, type KeyTrace } from "./core/wedge";
import { useStaffCedulaMissing } from "./staff-cedula";
import { Scanner, type CameraStatus } from "./scan/scanner";
import { IdSeenSheetBody, VoidSheetBody, type VoidTarget } from "./small-sheets";
import { BarraField, Note } from "./ui";

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

type Mode =
  | { name: "search" }
  /** Reading the code of someone found by name or email. */
  | { name: "scan"; purpose: "candidate"; hit: CounterSearchHit; via: "name" | "email" }
  /** Reading the code of the person on the card, to redeem. `rewardId`: the reward tapped, if any. */
  | { name: "scan"; purpose: "redeem"; rewardId: RewardId | null; again: boolean }
  | { name: "member" }
  | {
      name: "done";
      rewardId: RewardId;
      cost: number;
      left: number;
      redemptionId: string;
      voidable: boolean;
      /** Why this person cannot void it, from the server (schema 3); null on an older server. */
      voidBlockedReason: VoidBlockedReason | null;
      fromApp: boolean;
    };

type RedeemPhase = "ready" | "sending" | "retrying" | "unconfirmed";

type OpenSheet =
  | null
  | { kind: "redeem"; rewardId: RewardId; cost: number; presenceRef: string; key: string; phase: RedeemPhase }
  | { kind: "purchase" }
  | { kind: "idSeen" }
  | { kind: "void"; target: VoidTarget };

type Results = { items: CounterSearchHit[]; via: "name" | "email" };

const DONE_IDLE_MS = 8000;

const wait = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

function problemText(problem: QueryProblem): string {
  const r = barra.refusals;
  if (problem === "cedula") return r.cedulaInvalid;
  if (problem === "email") return r.emailInvalid;
  if (problem === "name_chars") return r.nameChars;
  return r.nameShort;
}

function blockText(block: RewardBlockReason): string {
  const b = barra.member.blocked;
  switch (block.kind) {
    case "insufficient":
      return b.insufficient(block.missing);
    case "verification":
      return block.level >= 2 ? b.verification2 : b.verification1;
    case "frozen":
      return b.frozen;
    case "hold":
      return b.holdActive;
    case "off":
      return b.featureOff;
    case "daily":
      return b.daily;
    case "suspended":
      return b.suspended;
  }
}

/* ------------------------------------------------------------------ */
/* The page                                                            */
/* ------------------------------------------------------------------ */

/**
 * `/barra`: choose nothing, find the person, read their code, hand over the reward.
 * Buscar → (Resultados) → Cliente → Confirmar → Listo, and back to Buscar.
 * Everything about the person lives in this component's memory and goes when the visit ends.
 */
export function CounterPage() {
  const { api, staff, store } = useStaff();
  const notify = useStaffNotice();
  const navigate = useNavigate();
  const searchOn = useFlag("counter_search");
  const counterRedeemFlag = useFlag("counter_redeem");
  const heldOn = useFlag("redeem");
  const redeemOn = counterRedeemFlag && heldOn;
  const isLead = mayCall("counter.idSeen", staff.role);
  const cedulaMissing = useStaffCedulaMissing();

  const [mode, setMode] = useState<Mode>({ name: "search" });
  const [visit, setVisitState] = useState<Visit | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Results | null>(null);
  const [message, setMessage] = useState<{ text: string; tone: "warn" | "info" } | null>(null);
  const [busy, setBusyState] = useState<string | null>(null);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [camera, setCamera] = useState<CameraStatus>({ state: "starting" });
  const [touchedAt, setTouchedAt] = useState(0);
  const [codeField, setCodeField] = useState("");

  const visitRef = useRef<Visit | null>(null);
  const modeRef = useRef<Mode>(mode);
  const busyRef = useRef<string | null>(null);
  const memory = useRef<ScanMemory>(EMPTY_SCAN_MEMORY);
  const alive = useRef(true);
  const field = useRef<HTMLInputElement>(null);
  /** When each key reached the field: a USB scanner types a whole code in one fast burst. */
  const keys = useRef<KeyTrace>(EMPTY_TRACE);
  modeRef.current = mode;

  /** Who typed the code now in a field: the reader or a person (review S5). */
  const typedInput = useCallback((token: string): ScanInput => {
    const input = scanInputOf(inputOfKeys(keys.current, token.length));
    keys.current = EMPTY_TRACE;
    return input;
  }, []);

  const onFieldKey = useCallback((event: { key: string }) => {
    if (event.key.length === 1) keys.current = traceKey(keys.current, Date.now());
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const setVisit = useCallback((next: Visit | null) => {
    visitRef.current = next;
    setVisitState(next);
  }, []);

  const setBusy = useCallback((next: string | null) => {
    busyRef.current = next;
    setBusyState(next);
  }, []);

  const warn = useCallback((text: string) => {
    haptics.warn();
    setMessage({ text, tone: "warn" });
  }, []);

  /** The visit is over: forget the person, the code and the presence. */
  const finish = useCallback(
    (note?: string) => {
      setVisit(null);
      setSheet(null);
      setResults(null);
      setQuery("");
      setCodeField("");
      setMode({ name: "search" });
      setMessage(note ? { text: note, tone: "warn" } : null);
    },
    [setVisit],
  );

  const context = useCallback(
    (extra: { requiredLevel?: number; missing?: number } = {}) => {
      const current = visitRef.current;
      const hit = modeRef.current.name === "scan" && modeRef.current.purpose === "candidate" ? modeRef.current.hit : null;
      return { role: staff.role, firstName: current ? firstNameOf(current.member) : hit ? firstNameOf(hit) : undefined, ...extra };
    },
    [staff.role],
  );

  /** A refusal on the person on screen: say it, and forget what it spent. */
  const refuse = useCallback(
    (action: CounterAction, result: Extract<ApiResult<unknown>, { ok: false }>, extra?: { requiredLevel?: number; missing?: number }) => {
      if (isStaffCedulaMissing(result.error)) {
        cedulaMissing();
        return;
      }
      const text = refusalText(action, result.error, context(extra));
      const next = afterRefusal(result.error);
      if (next === "lost") {
        haptics.warn();
        finish(text);
        return;
      }
      if (next === "rescan" && visitRef.current) setVisit(forgetPresence(visitRef.current));
      warn(text);
    },
    [cedulaMissing, context, finish, setVisit, warn],
  );

  /* ---------- the memberRef runs out: the card goes away ---------- */
  useEffect(() => {
    if (!visit || mode.name === "done") return;
    const left = visit.memberRefExpiresAt - Date.now();
    const timer = window.setTimeout(() => finish(barra.member.expired), Math.max(0, left));
    return () => window.clearTimeout(timer);
  }, [visit, mode.name, finish]);

  /* ---------- Listo goes back to Buscar after 8 seconds without a touch ---------- */
  useEffect(() => {
    if (mode.name !== "done" || sheet) return;
    const timer = window.setTimeout(() => finish(), DONE_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [mode.name, sheet, touchedAt, finish]);

  /* ---------- resolve ---------- */

  const resolve = useCallback(
    (body: ResolveMemberRequest) => withRetries(() => api.call("counter.resolve", { body }), READ_RETRY_DELAYS_MS, wait),
    [api],
  );

  const openRedeemSheet = useCallback(
    (current: Visit, rewardId: RewardId, presenceRef: string) => {
      const choice = rewardChoices(current.member).find((item) => item.id === rewardId);
      if (!choice) return;
      if (choice.block) {
        warn(blockText(choice.block));
        return;
      }
      setMessage(null);
      setSheet({ kind: "redeem", rewardId, cost: choice.cost, presenceRef, key: api.newKey(), phase: "ready" });
    },
    [api, warn],
  );

  /**
   * A code read by the camera or typed by a USB scanner. What it does depends on the screen.
   * `typed`: it came as keys (a USB reader or a hand), a deliberate act, so the same code is posted
   * again if asked; the camera sees the code over and over, so a code it already posted waits.
   */
  const onCode = useCallback(
    async (token: string, input: ScanInput, typed = false) => {
      const current = modeRef.current;
      if (busyRef.current || sheet) return;
      if (current.name !== "search" && current.name !== "scan") return;
      const purpose = current.name === "scan" && current.purpose === "redeem" ? "redeem" : "identify";
      const now = Date.now();
      if (!typed && input === "camera" && alreadyPosted(memory.current, token, purpose, now)) return;
      memory.current = remember(memory.current, token, purpose, now);

      let body: ResolveMemberRequest;
      if (current.name === "search") body = { token, input };
      else if (current.purpose === "candidate") body = { token, expect: current.hit.candidateRef, input };
      else {
        const v = visitRef.current;
        if (!v) return;
        body = { token, purpose: "redeem", expect: expectOf(v, now), input };
      }

      setBusy("resolve");
      setMessage(null);
      const result = await resolve(body);
      if (!alive.current) return;
      setBusy(null);
      setCodeField("");
      if (!result.ok) {
        if (isConnectionFailure(result.error)) memory.current = unremember(memory.current, token, purpose);
        refuse(purpose === "redeem" ? "redeemResolve" : "resolve", result);
        return;
      }
      haptics.success();
      const data: ResolveMemberResponse = result.data;
      const at = Date.now();
      if (current.name === "search") {
        setVisit(openVisit(data, { via: "scan", code: { token, input }, now: at }));
        setResults(null);
        setQuery("");
        setMode({ name: "member" });
        return;
      }
      if (current.purpose === "candidate") {
        setVisit(openVisit(data, { via: current.via, candidateRef: current.hit.candidateRef, code: { token, input }, now: at }));
        setResults(null);
        setQuery("");
        setMode({ name: "member" });
        return;
      }
      const v = visitRef.current;
      if (!v) return;
      const next = afterResolve(v, data, { token, input }, at);
      setVisit(next);
      setMode({ name: "member" });
      if (current.rewardId && next.presence) openRedeemSheet(next, current.rewardId, next.presence.ref);
      else if (current.rewardId) warn(barra.refusals.presenceInvalid);
    },
    [sheet, resolve, refuse, setBusy, setVisit, openRedeemSheet, warn],
  );

  /* ---------- no camera: the field is the way in (typing, or a USB scanner) ---------- */
  const cameraDown = camera.state === "problem";
  useEffect(() => {
    if (cameraDown && mode.name === "search") field.current?.focus();
  }, [cameraDown, mode.name]);

  /* ---------- a USB scanner typing while no field has the focus ---------- */
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const scanning = mode.name === "search" || mode.name === "scan";
  useEffect(() => {
    if (!scanning) return;
    let wedge = EMPTY_WEDGE;
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      const out = feedWedge(wedge, event.key, Date.now());
      wedge = out.wedge;
      if (out.code) {
        event.preventDefault();
        void onCodeRef.current(out.code, scanInputOf(out.input ?? "keyboard"), true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [scanning]);

  /* ---------- the field: name, cedula, email, or a code typed by a USB scanner ---------- */

  const submitQuery = useCallback(
    async (text: string) => {
      if (busyRef.current) return;
      const kind = classifyQuery(text);
      setMessage(null);
      if (kind.kind === "empty") {
        field.current?.focus();
        return;
      }
      if (kind.kind === "invalid") {
        warn(problemText(kind.reason));
        return;
      }
      if (kind.kind === "code") {
        setQuery("");
        await onCode(kind.token, typedInput(kind.token), true);
        return;
      }
      if (kind.kind === "cedula") {
        setBusy("search");
        setResults(null);
        const result = await resolve({ cedula: kind.cedula });
        if (!alive.current) return;
        setBusy(null);
        if (!result.ok) {
          refuse("resolve", result);
          return;
        }
        haptics.success();
        setQuery("");
        setVisit(openVisit(result.data, { via: "cedula", now: Date.now() }));
        setMode({ name: "member" });
        return;
      }
      if (!searchOn) {
        warn(barra.refusals.searchOff);
        return;
      }
      const body = kind.kind === "email" ? { email: kind.email } : { name: kind.name };
      setBusy("search");
      setResults(null);
      const result = await withRetries(() => api.call("counter.search", { body }), READ_RETRY_DELAYS_MS, wait);
      if (!alive.current) return;
      setBusy(null);
      if (!result.ok) {
        refuse("search", result);
        return;
      }
      if (result.data.tooMany) {
        warn(barra.refusals.tooMany);
        return;
      }
      if (result.data.items.length === 0) {
        warn(barra.refusals.nobody);
        return;
      }
      haptics.select();
      setResults({ items: result.data.items, via: kind.kind });
    },
    [api, onCode, refuse, resolve, searchOn, setBusy, setVisit, typedInput, warn],
  );

  /* ---------- the card ---------- */

  const tapReward = useCallback(
    async (choice: RewardChoice) => {
      const current = visitRef.current;
      if (!current || busyRef.current) return;
      if (choice.block) {
        warn(blockText(choice.block));
        return;
      }
      if (!redeemOn) {
        warn(barra.refusals.redeemOff);
        return;
      }
      const now = Date.now();
      const state = presenceState(current, now);
      if (state.kind === "fresh") {
        openRedeemSheet(current, choice.id, state.presenceRef);
        return;
      }
      if (state.kind === "scan_needed") {
        setMessage(null);
        setMode({ name: "scan", purpose: "redeem", rewardId: choice.id, again: current.identifiedBy === "qr" });
        return;
      }
      setBusy(`reward-${choice.id}`);
      setMessage(null);
      memory.current = remember(memory.current, state.token, "redeem", now);
      const result = await resolve({ token: state.token, purpose: "redeem", expect: state.expect, input: state.input });
      if (!alive.current) return;
      setBusy(null);
      if (!result.ok) {
        if (result.error.code === "token_expired") {
          setVisit(forgetCode(current));
          setMode({ name: "scan", purpose: "redeem", rewardId: choice.id, again: true });
          return;
        }
        if (isConnectionFailure(result.error)) memory.current = unremember(memory.current, state.token, "redeem");
        refuse("redeemResolve", result, { requiredLevel: choice.requiredLevel });
        return;
      }
      const next = afterResolve(current, result.data, { token: state.token, input: state.input }, Date.now());
      setVisit(next);
      if (next.presence) openRedeemSheet(next, choice.id, next.presence.ref);
      else warn(barra.refusals.presenceInvalid);
    },
    [openRedeemSheet, redeemOn, refuse, resolve, setBusy, setVisit, warn],
  );

  const deliver = useCallback(async () => {
    const open = sheet;
    const current = visitRef.current;
    if (!open || open.kind !== "redeem" || !current || open.phase === "sending" || open.phase === "retrying") return;
    setSheet({ ...open, phase: "sending" });
    const result = await withRetries(
      () => api.call("counter.redeem", { body: { presenceRef: open.presenceRef, rewardId: open.rewardId }, idempotencyKey: open.key }),
      REDEEM_RETRY_DELAYS_MS,
      wait,
      () => {
        if (alive.current) setSheet((value) => (value && value.kind === "redeem" ? { ...value, phase: "retrying" } : value));
      },
    );
    if (!alive.current) return;
    if (result.ok) {
      haptics.success();
      const v = visitRef.current ?? current;
      setVisit(afterRedeem(v, result.data.member));
      setSheet(null);
      setMessage(null);
      setTouchedAt(Date.now());
      setMode({
        name: "done",
        rewardId: open.rewardId,
        cost: result.data.redemption.cost,
        left: result.data.member.cerezas,
        redemptionId: result.data.redemption.id,
        voidable: result.data.voidable,
        voidBlockedReason: result.data.voidBlockedReason ?? null,
        fromApp: false,
      });
      return;
    }
    if (isConnectionFailure(result.error)) {
      haptics.warn();
      setSheet({ ...open, phase: "unconfirmed" });
      return;
    }
    setSheet(null);
    const missing = Math.max(0, open.cost - current.member.cerezas);
    const choice = rewardChoices(current.member).find((item) => item.id === open.rewardId);
    refuse("redeem", result, { requiredLevel: choice?.requiredLevel, missing: missing || undefined });
  }, [api, refuse, setVisit, sheet]);

  /** The reward the member asked for in their app: hand it over. */
  const deliverHeld = useCallback(async () => {
    const current = visitRef.current;
    const held = current?.member.activeRedemption;
    if (!current || !held || busyRef.current) return;
    setBusy("held");
    setMessage(null);
    const result = await api.call("counter.consumeRedemption", { body: { memberRef: current.memberRef, redemptionId: held.id } });
    if (!alive.current) return;
    setBusy(null);
    if (!result.ok) {
      refuse("consume", result);
      return;
    }
    haptics.success();
    setVisit(afterRedeem(current, result.data.member));
    setTouchedAt(Date.now());
    setMode({
      name: "done",
      rewardId: held.rewardId,
      cost: result.data.redemption.cost,
      left: result.data.member.cerezas,
      redemptionId: result.data.redemption.id,
      voidable: false,
      voidBlockedReason: null,
      fromApp: true,
    });
  }, [api, refuse, setBusy, setVisit]);

  /* ------------------------------------------------------------------ */
  /* Screens                                                             */
  /* ------------------------------------------------------------------ */

  const cameraProblem = camera.state === "problem";

  if (mode.name === "scan") {
    const name = visit ? firstNameOf(visit.member) : mode.purpose === "candidate" ? firstNameOf(mode.hit) : "";
    const prompt =
      mode.purpose === "candidate" ? barra.scan.askCandidate(name) : mode.again ? barra.scan.askAgain(name) : barra.scan.askRedeem(name);
    return (
      <div className="barra-page" data-testid="barra-scan" data-purpose={mode.purpose}>
        <div className="kicker">{barra.scan.kicker}</div>
        <h1 className="serif barra-prompt" data-testid="barra-scan-prompt">{prompt}</h1>
        <Scanner
          size="tall"
          caption={barra.search.camera}
          onCode={(code) => void onCode(code, "camera")}
          onStatus={setCamera}
          paused={busy !== null}
          testId="barra-scan-camera"
        />
        {busy ? <Note text={barra.search.reading} tone="info" testId="barra-scan-busy" /> : null}
        <Note text={message?.text ?? null} tone={message?.tone} testId="barra-scan-message" />
        {cameraProblem ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const kind = classifyQuery(codeField);
              if (kind.kind === "code") void onCode(kind.token, typedInput(kind.token), true);
              else warn(barra.refusals.tokenInvalid);
            }}
            style={{ marginTop: 14 }}
          >
            <BarraField
              label={barra.camera.codeField}
              value={codeField}
              onChange={(value) => {
                setCodeField(value);
                const kind = classifyQuery(value);
                if (kind.kind === "code" && kind.whole) void onCode(kind.token, typedInput(kind.token), true);
              }}
              onKeyDown={onFieldKey}
              testId="barra-scan-code"
              enterKeyHint="go"
              autoFocus
            />
          </form>
        ) : null}
        <div className="barra-actions">
          {mode.purpose === "candidate" ? (
            <Press
              type="button"
              quiet
              className="staff-link"
              onClick={() => {
                finish();
                setMessage({ text: barra.search.noPhoneHint, tone: "info" });
                window.setTimeout(() => field.current?.focus(), 50);
              }}
              data-testid="barra-scan-no-phone"
            >
              {barra.search.noPhone}
            </Press>
          ) : null}
          <Press
            type="button"
            className="ghost-button"
            onClick={() => {
              setMessage(null);
              setCodeField("");
              if (mode.purpose === "candidate") setMode({ name: "search" });
              else setMode({ name: "member" });
            }}
            data-testid="barra-scan-cancel"
          >
            {barra.scan.cancel}
          </Press>
        </div>
      </div>
    );
  }

  if (mode.name === "done" && visit) {
    const reward = barra.rewards[mode.rewardId];
    const name = displayName(visit.member);
    return (
      <div className="barra-page" data-testid="barra-done" onPointerDown={() => setTouchedAt(Date.now())}>
        <Glass strong className="barra-done-card">
          <div className="barra-done-mark" aria-hidden="true">
            <svg width="34" height="34" viewBox="0 0 34 34" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 17.5 14.5 24 26 11" />
            </svg>
          </div>
          <div className="kicker">{barra.done.kicker}</div>
          <h1 className="serif barra-done-title">{barra.done.title}</h1>
          <p className="barra-done-line" data-testid="barra-done-line">
            {mode.fromApp ? barra.done.heldLine(reward.name, name) : barra.done.line(reward.name, name, mode.left)}
          </p>
          <p className="barra-done-odoo" data-testid="barra-done-odoo">{barra.done.odoo}</p>
        </Glass>
        <div className="barra-actions">
          <Press type="button" className="ink-button" onClick={() => finish()} data-testid="barra-done-next">
            {barra.done.next}
          </Press>
          {mode.voidable && mayCall("counter.voidRedemption", staff.role) ? (
            <Press
              type="button"
              className="ghost-button"
              onClick={() =>
                setSheet({
                  kind: "void",
                  target: { kind: "redemption", id: mode.redemptionId, rewardId: mode.rewardId, cost: mode.cost, name },
                })
              }
              data-testid="barra-done-void"
            >
              {barra.done.void}
            </Press>
          ) : (
            <p className="staff-hint barra-center" data-testid="barra-done-no-void" data-reason={mode.voidBlockedReason ?? ""}>
              {doneVoidText(mode.voidBlockedReason, staff.role)}
            </p>
          )}
        </div>
        <Sheet open={sheet?.kind === "void"} onClose={() => setSheet(null)} kicker={barra.confirm.kicker} title={barra.void.redemptionTitle}>
          {sheet?.kind === "void" ? (
            <VoidSheetBody
              target={sheet.target}
              onCancel={() => setSheet(null)}
              onDone={(text) => {
                notify(text);
                finish();
              }}
            />
          ) : null}
        </Sheet>
      </div>
    );
  }

  if (mode.name === "member" && visit) {
    const member = visit.member;
    const name = displayName(member);
    const today = redemptionsToday(member);
    const choices = rewardChoices(member);
    const typedOnly = visit.identifiedBy === "cedula";
    const held = member.activeRedemption;
    return (
      <div className="barra-page" data-testid="barra-member">
        <Glass strong className="barra-member-card" data-testid="barra-member-card">
          <div className="kicker">{barra.member.kicker}</div>
          <h1 className="serif barra-member-name" data-testid="barra-member-name">{name}</h1>
          <div className="barra-member-facts">
            <span data-testid="barra-member-last4">{barra.member.last4(member.cedulaLast4)}</span>
            <span data-testid="barra-member-tier" data-tier={member.tier ?? "cafe"}>{member.tier ? barra.tiers[member.tier] : barra.levels[member.level]}</span>
            <span data-testid="barra-member-verification" data-level={member.verificationLevel}>{barra.verification[member.verificationLevel]}</span>
            {member.isNew ? <span>{barra.member.isNew}</span> : null}
            {member.status === "suspended" ? <span className="warn">{barra.member.suspended}</span> : null}
          </div>
          <div className="barra-member-balance">
            <span className="serif barra-member-cerezas" data-testid="barra-member-cerezas">{member.cerezas.toLocaleString("es-CO")}</span>
            <span className="barra-member-unit">{barra.member.cerezas}</span>
          </div>
          <div className="barra-member-today" data-testid="barra-member-today">
            <span>{barra.member.redeemedToday(today.done, today.cap)}</span>
            {member.purchasesToday > 0 ? <span>{barra.member.purchasesToday(member.purchasesToday)}</span> : null}
          </div>
        </Glass>

        <Note text={message?.text ?? null} tone={message?.tone} testId="barra-member-message" />

        {held && heldOn ? (
          <div className="barra-held" data-testid="barra-member-held">
            <div className="staff-hint">{barra.member.waiting}</div>
            <Press type="button" className="ink-button" disabled={busy !== null} onClick={() => void deliverHeld()} data-testid="barra-deliver-held">
              {barra.member.deliverHeld(barra.rewards[held.rewardId].one)}
            </Press>
          </div>
        ) : typedOnly ? (
          <div className="barra-rewards" data-testid="barra-member-typed">
            <Press
              type="button"
              className="ink-button"
              disabled={busy !== null}
              onClick={() => {
                setMessage(null);
                setMode({ name: "scan", purpose: "redeem", rewardId: null, again: false });
              }}
              data-testid="barra-read-to-redeem"
            >
              {barra.member.readToRedeem}
            </Press>
            <p className="staff-hint" style={{ margin: "8px 4px 0" }}>{barra.member.readToRedeemHint}</p>
          </div>
        ) : (
          <div className="barra-rewards" data-testid="barra-member-rewards">
            <div className="kicker" style={{ margin: "0 4px 8px" }}>{barra.member.rewardsTitle}</div>
            {choices.map((choice) => {
              const blocked = choice.block !== null || !redeemOn;
              const reason = choice.block ? blockText(choice.block) : !redeemOn ? barra.member.blocked.featureOff : null;
              return (
                <Press
                  key={choice.id}
                  type="button"
                  quiet={blocked}
                  className={`barra-reward${blocked ? " blocked" : ""}`}
                  aria-disabled={blocked}
                  disabled={busy !== null}
                  onClick={() => void tapReward(choice)}
                  data-testid={`barra-reward-${choice.id}`}
                  data-blocked={choice.block?.kind ?? (redeemOn ? "" : "off")}
                >
                  <span className="barra-reward-name">{barra.member.reward(barra.rewards[choice.id].name, choice.cost)}</span>
                  {reason ? <span className="barra-reward-reason">{reason}</span> : null}
                  {busy === `reward-${choice.id}` ? <span className="barra-reward-reason">{barra.search.reading}</span> : null}
                </Press>
              );
            })}
          </div>
        )}

        <div className="barra-divider" />

        <div className="barra-actions">
          <Press type="button" className="ghost-button" disabled={busy !== null} onClick={() => setSheet({ kind: "purchase" })} data-testid="barra-open-purchase">
            {barra.member.registerPurchase}
          </Press>
          {member.verificationLevel < 1 ? (
            isLead ? (
              <Press type="button" className="ghost-button" disabled={busy !== null} onClick={() => setSheet({ kind: "idSeen" })} data-testid="barra-open-idseen">
                {barra.member.markIdSeen}
              </Press>
            ) : (
              <p className="staff-hint barra-center" data-testid="barra-idseen-cashier">{barra.member.idSeenCashier}</p>
            )
          ) : null}
          <Press type="button" quiet className="staff-link barra-center" onClick={() => finish()} data-testid="barra-member-close">
            {barra.member.close}
          </Press>
        </div>

        <Sheet
          open={sheet?.kind === "redeem"}
          onClose={() => {
            if (sheet?.kind === "redeem" && (sheet.phase === "sending" || sheet.phase === "retrying")) return;
            setSheet(null);
          }}
          kicker={barra.confirm.kicker}
          title={barra.confirm.title}
        >
          {sheet?.kind === "redeem" ? (
            <div data-testid="barra-redeem-sheet" data-phase={sheet.phase}>
              <p className="barra-confirm-line" data-testid="barra-redeem-line">
                {barra.confirm.line(barra.rewards[sheet.rewardId].one, name, sheet.cost)}
              </p>
              {sheet.phase === "sending" ? <Note text={barra.confirm.confirming} tone="info" testId="barra-redeem-pending" /> : null}
              {sheet.phase === "retrying" ? <Note text={barra.confirm.retrying} tone="info" testId="barra-redeem-pending" /> : null}
              {sheet.phase === "unconfirmed" ? <Note text={barra.confirm.unconfirmed} testId="barra-redeem-unconfirmed" /> : null}
              <div className="staff-sheet-actions">
                <Press
                  type="button"
                  className="ink-button"
                  disabled={sheet.phase === "sending" || sheet.phase === "retrying"}
                  onClick={() => void deliver()}
                  data-testid="barra-redeem-deliver"
                >
                  {sheet.phase === "sending" || sheet.phase === "retrying" ? barra.confirm.confirming : sheet.phase === "unconfirmed" ? barra.purchase.retry : barra.confirm.deliver}
                </Press>
                {sheet.phase === "unconfirmed" ? (
                  <Press type="button" className="ghost-button" onClick={() => navigate("/barra/hoy")} data-testid="barra-redeem-today">
                    {barra.confirm.toToday}
                  </Press>
                ) : (
                  <Press
                    type="button"
                    className="ghost-button"
                    disabled={sheet.phase === "sending" || sheet.phase === "retrying"}
                    onClick={() => setSheet(null)}
                    data-testid="barra-redeem-cancel"
                  >
                    {barra.confirm.cancel}
                  </Press>
                )}
              </div>
            </div>
          ) : null}
        </Sheet>

        <Sheet open={sheet?.kind === "purchase"} onClose={() => setSheet(null)} kicker={barra.purchase.kicker} title={barra.purchase.title}>
          {sheet?.kind === "purchase" ? (
            <PurchaseSheetBody
              memberRef={visit.memberRef}
              member={member}
              onMember={(next: CounterMemberView) => {
                const v = visitRef.current;
                if (v) setVisit(withMember(v, next));
              }}
              onClose={() => setSheet(null)}
              onLost={(text) => finish(text)}
            />
          ) : null}
        </Sheet>

        <Sheet open={sheet?.kind === "idSeen"} onClose={() => setSheet(null)} kicker={barra.idSeen.kicker} title={barra.idSeen.title}>
          {sheet?.kind === "idSeen" ? (
            <IdSeenSheetBody
              memberRef={visit.memberRef}
              member={member}
              onDone={(next) => {
                const v = visitRef.current;
                if (v) setVisit(withMember(v, next));
                setSheet(null);
                notify(barra.idSeen.done(firstNameOf(next)));
              }}
              onLost={(text) => finish(text)}
            />
          ) : null}
        </Sheet>
      </div>
    );
  }

  /* ---------- Buscar ---------- */
  return (
    <div className="barra-page" data-testid="barra-search">
      {store ? <div className="kicker barra-here" data-testid="barra-here">{barra.here(store.name)}</div> : null}
      <Scanner
        caption={barra.search.camera}
        onCode={(code) => void onCode(code, "camera")}
        onStatus={setCamera}
        paused={busy !== null || results !== null}
        testId="barra-camera"
      />
      <form
        className="barra-search-form"
        onSubmit={(event) => {
          event.preventDefault();
          void submitQuery(query);
        }}
        data-testid="barra-search-form"
        data-input={cameraProblem ? "keyboard" : "camera"}
      >
        <BarraField
          ref={field}
          label={barra.search.field}
          value={query}
          onChange={(value) => {
            setQuery(value);
            if (results) setResults(null);
            if (message?.tone === "warn") setMessage(null);
            const kind = classifyQuery(value);
            if (kind.kind === "code" && kind.whole) void submitQuery(value);
          }}
          testId="barra-query"
          enterKeyHint="search"
          onKeyDown={onFieldKey}
          trailing={
            query ? (
              <Press type="button" quiet className="staff-chip barra-clear" aria-label={barra.search.clear} onClick={() => setQuery("")} data-testid="barra-query-clear">
                ×
              </Press>
            ) : null
          }
        />
        <Press type="submit" className="ink-button" disabled={busy !== null} data-testid="barra-search-submit">
          {busy === "search" || busy === "resolve" ? barra.search.busy : barra.search.submit}
        </Press>
      </form>

      <Note text={message?.text ?? null} tone={message?.tone} testId="barra-search-message" />

      {results ? (
        <div className="barra-results" data-testid="barra-results">
          <div className="kicker" style={{ margin: "0 4px 4px" }}>{barra.search.resultsTitle}</div>
          <p className="staff-hint" style={{ margin: "0 4px 10px" }}>{barra.search.resultsLead}</p>
          {results.items.map((hit, index) => (
            <Press
              key={hit.candidateRef}
              type="button"
              className="staff-option barra-hit"
              onClick={() => {
                setMessage(null);
                setMode({ name: "scan", purpose: "candidate", hit, via: results.via });
              }}
              data-testid={`barra-hit-${index}`}
            >
              <span className="staff-option-name">{barra.search.hit(displayName(hit), hit.cedulaLast4)}</span>
              <span aria-hidden="true">›</span>
            </Press>
          ))}
        </div>
      ) : null}

      <nav className="barra-links" aria-label={barra.title}>
        <Press type="button" quiet className="staff-link" onClick={() => navigate("/barra/hoy")} data-testid="barra-link-today">
          {barra.links.today}
        </Press>
        {isLead ? (
          <Press type="button" quiet className="staff-link" onClick={() => navigate("/barra/mas")} data-testid="barra-link-more">
            {barra.links.more}
          </Press>
        ) : null}
      </nav>
    </div>
  );
}
