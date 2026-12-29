import { AnimatePresence, motion } from "motion/react";
import { useEffect, useMemo, useState } from "react";

import { ORDER_CANCEL_NOTE_MAX_LENGTH } from "@/src/data/rules";
import { ORDER_STAFF_CANCEL_REASONS, type BoardOrderView, type PrinterPaper } from "@/src/contract/api";

import { haptics } from "../../core/haptics";
import { BRAND } from "../../core/photos";
import { useLocale } from "../../i18n";
import { validPrinterIp, type PrintProblem } from "../../print/epos";
import { Glass } from "../../ui/glass";
import { Press } from "../../ui/press";
import { Screen } from "../../ui/screen";
import { Sheet } from "../../ui/sheet";
import { useStaffCopy } from "../i18n/es";
import { useStaff } from "../session";
import { StaffStoreOptions } from "../sign-in";
import { cancelledOrders, dayOf, deliveredOrders, hourOf, isFresh, isLate, lineText, minutesWaiting, momentOf, pendingOrders, pickupText, searchOrders, whereText } from "./core";
import { useComandas, type Board, type StaffCancelReason } from "./state";

import "./comandas.css";

const icon = { width: 20, height: 20, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2.2, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true } as const;
const PrinterIcon = () => (
  <svg {...icon}><path d="M7 9V4h10v5" /><rect x="4" y="9" width="16" height="8" rx="2" /><path d="M7 14h10v6H7z" /></svg>
);
const CheckIcon = () => (
  <svg {...icon} strokeWidth={2.6}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
);
const PlayIcon = () => (
  <svg {...icon} strokeWidth={2.4}><path d="M8 5.5v13l10-6.5z" /></svg>
);
const BackIcon = () => (
  <svg {...icon}><path d="M9 14l-4-4 4-4" /><path d="M5 10h9a5 5 0 0 1 0 10h-3" /></svg>
);
const TrashIcon = () => (
  <svg {...icon}><path d="M4 7h16" /><path d="M9 7V4h6v3" /><path d="M6 7l1 13h10l1-13" /><path d="M10 11v5M14 11v5" /></svg>
);
const SearchIcon = () => (
  <svg {...icon}><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4 4" /></svg>
);
const PinIcon = () => (
  <svg {...icon}><path d="M12 21s-6-5.6-6-10.5a6 6 0 0 1 12 0C18 15.4 12 21 12 21z" /><circle cx="12" cy="10.5" r="2.2" /></svg>
);

type Tab = "new" | "delivered" | "cancelled";

/**
 * The bar's board for the orders members send from the menu (`/comandas`). New tickets wait in a
 * grid, ring and print by themselves on the device that prints; «Entregar» moves a ticket to the
 * history, where «Devolver» brings it back; «Anular» asks why. The Sura board, in the house's colours.
 */
export function ComandasBoard() {
  const copy = useStaffCopy().comandas;
  const { money } = useLocale();
  const { staff, store, signOut } = useStaff();
  const [range, setRange] = useState<"today" | "week">("today");
  const labels = useMemo(
    () => ({
      house: copy.ticketHouse,
      store: store?.name ?? "",
      fromApp: copy.ticketFromApp,
      table: copy.table,
      pickup: copy.pickup,
      togo: copy.togo,
      pickupAt: copy.pickupAt,
      total: copy.total,
      payAtTill: copy.payAtTill,
      paidByCard: copy.paidByCard,
      reprint: copy.ticketReprint,
      money,
      test: copy.testTicket,
    }),
    [copy, store?.name, money],
  );
  const board = useComandas(labels, range);
  const [tab, setTab] = useState<Tab>("new");
  const [query, setQuery] = useState("");
  const [sheet, setSheet] = useState<"printer" | "store" | null>(null);
  const [cancelling, setCancelling] = useState<BoardOrderView | null>(null);
  const [tick, setTick] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setTick(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!board.notice) return;
    const timer = window.setTimeout(board.clearNotice, 5000);
    return () => window.clearTimeout(timer);
  }, [board.notice, board.clearNotice]);

  // the server's clock: «Nuevo» and the minutes waiting do not depend on how this laptop is set
  const now = new Date(tick + board.skew);
  const pending = pendingOrders(board.orders);
  const today = dayOf(now.toISOString());
  const inRange = (iso: string | null) => range === "week" || dayOf(iso) === today;
  const delivered = deliveredOrders(board.orders).filter((order) => inRange(order.deliveredAt));
  const cancelled = cancelledOrders(board.orders).filter((order) => inRange(order.cancelledAt));
  const shown = searchOrders(tab === "new" ? pending : tab === "delivered" ? delivered : cancelled, query);
  const noticeText = board.notice ? (board.notice.text ?? (copy.notices as Record<string, string>)[board.notice.code] ?? copy.notices["print-other"]) : "";
  const canSwitchStore = staff.stores.length > 1;
  const firstName = staff.name.trim().split(/\s+/)[0] ?? staff.name;

  return (
    <Screen testId="comandas" className="full cm-screen">
      <header className="cm-top">
        <div className="cm-brand">
          <img src={BRAND.logoWhite} alt="Libertario" decoding="async" />
        </div>
        <div className="cm-title">
          <h1>{copy.title}</h1>
          <p>{copy.kicker}</p>
        </div>
        <div className="cm-top-actions">
          <Press className="cm-chip" onClick={() => canSwitchStore && setSheet("store")} disabled={!canSwitchStore} aria-label={copy.changeStore} data-testid="comandas-store">
            <PinIcon />
            <span>{store?.name ?? ""}</span>
          </Press>
          <span className={`cm-live${board.offline ? " off" : ""}`} data-testid="comandas-live">
            <i aria-hidden="true" />
            <span className="cm-live-text">{board.offline ? copy.offline : copy.live}</span>
          </span>
          <Press className={`cm-chip${board.printerReady ? " on" : ""}`} onClick={() => setSheet("printer")} data-testid="comandas-printer">
            <PrinterIcon />
            <span>{board.printerReady ? (board.paperLow ? copy.paperLow : copy.printerOn) : copy.printerOff}</span>
          </Press>
          <Press className="cm-chip quiet" onClick={() => void signOut()} title={copy.signedAs(staff.name)} aria-label={copy.signOut} data-testid="comandas-signout">
            <span className="cm-avatar" aria-hidden="true">{firstName.slice(0, 1).toUpperCase()}</span>
            <span className="cm-signout-text">{copy.signOut}</span>
          </Press>
        </div>
      </header>

      <div className="cm-bar">
        <div className="cm-tabs" role="tablist">
          <Press role="tab" aria-selected={tab === "new"} className={tab === "new" ? "on" : ""} onClick={() => setTab("new")} data-testid="comandas-tab-new">
            {copy.tabNew}
            <b data-testid="comandas-count">{pending.length}</b>
          </Press>
          <Press role="tab" aria-selected={tab === "delivered"} className={tab === "delivered" ? "on" : ""} onClick={() => setTab("delivered")} data-testid="comandas-tab-delivered">
            {copy.tabDelivered}
          </Press>
          <Press role="tab" aria-selected={tab === "cancelled"} className={tab === "cancelled" ? "on" : ""} onClick={() => setTab("cancelled")} data-testid="comandas-tab-cancelled">
            {copy.tabCancelled}
          </Press>
        </div>
        {tab !== "new" ? (
          <div className="cm-range" role="group">
            <Press className={range === "today" ? "on" : ""} onClick={() => setRange("today")} data-testid="comandas-range-today">{copy.today}</Press>
            <Press className={range === "week" ? "on" : ""} onClick={() => setRange("week")} data-testid="comandas-range-week">{copy.week}</Press>
          </div>
        ) : null}
        <label className="cm-search">
          <SearchIcon />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={copy.search} aria-label={copy.search} enterKeyHint="search" autoComplete="off" data-testid="comandas-search" />
          {query ? (
            <Press type="button" onClick={() => setQuery("")} aria-label={copy.clearSearch} data-testid="comandas-search-clear">×</Press>
          ) : null}
        </label>
      </div>

      <div className="scroll cm-body">
        {!board.loaded ? (
          <p className="cm-empty" data-testid="comandas-loading">{board.offline ? copy.notices.network : copy.loading}</p>
        ) : shown.length === 0 ? (
          <div className="cm-empty" data-testid="comandas-empty">
            <strong>{query ? copy.emptySearch : tab === "new" ? copy.emptyNew : tab === "delivered" ? copy.emptyDelivered : copy.emptyCancelled}</strong>
            {!query && tab === "new" ? <span>{copy.emptyNewHint}</span> : null}
          </div>
        ) : tab === "new" ? (
          <div className="cm-grid">
            <AnimatePresence mode="popLayout" initial={false}>
              {shown.map((order) => (
                <Ticket key={order.id} order={order} now={now} board={board} failed={board.unprinted[order.id]} onCancel={() => setCancelling(order)} />
              ))}
            </AnimatePresence>
          </div>
        ) : (
          <History orders={shown} board={board} cancelled={tab === "cancelled"} />
        )}
      </div>

      <AnimatePresence>
        {board.notice ? (
          <motion.div className={`cm-notice ${board.notice.kind}`} role="status" initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }} data-testid="comandas-notice">
            {noticeText}
          </motion.div>
        ) : null}
      </AnimatePresence>

      <div className="cm-sheets">
        <Sheet open={sheet === "printer"} onClose={() => setSheet(null)} title={copy.printerTitle}>
          <PrinterSettings board={board} onDone={() => setSheet(null)} />
        </Sheet>
        <Sheet open={sheet === "store"} onClose={() => setSheet(null)} title={copy.storeTitle}>
          <StaffStoreOptions onChosen={() => setSheet(null)} />
        </Sheet>
        <Sheet open={cancelling !== null} onClose={() => setCancelling(null)} title={copy.cancelTitle}>
          {cancelling ? <CancelForm order={cancelling} board={board} onDone={() => setCancelling(null)} /> : null}
        </Sheet>
      </div>
    </Screen>
  );
}

function Lines({ order }: { order: BoardOrderView }) {
  return (
    <ul className="cm-items">
      {order.lines.map((line, index) => (
        <li key={index}>
          <strong>{lineText(line)}</strong>
          {line.note ? (
            <ul>
              <li>{line.note}</li>
            </ul>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Where({ order }: { order: BoardOrderView }) {
  const copy = useStaffCopy().comandas;
  return (
    <em className={order.mode === "table" ? "table" : order.mode === "togo" ? "togo" : ""} data-testid={`comandas-where-${order.code}`}>
      {whereText(order, copy)}
    </em>
  );
}

/** Schema 18: where a card payment from the phone stands; nothing for an order paid at the till. */
function CardPayment({ order }: { order: BoardOrderView }) {
  const copy = useStaffCopy().comandas;
  if (order.payment !== "card" || order.paymentStatus === "none") return null;
  return (
    <p className={`cm-card ${order.paymentStatus}`} data-testid={`comandas-card-${order.code}`}>
      {copy.cardPayment[order.paymentStatus]}
    </p>
  );
}

function Ticket({ order, now, board, failed, onCancel }: { order: BoardOrderView; now: Date; board: Board; failed: PrintProblem | undefined; onCancel: () => void }) {
  const copy = useStaffCopy().comandas;
  const { money } = useLocale();
  const minutes = minutesWaiting(order, now);
  // a ticket is «new» for its first minute on the board
  const fresh = isFresh(order, now);
  // a togo order is late once its pickup time has come, not after ten minutes on the board
  const late = isLate(order, now);
  const pickup = pickupText(order, copy.pickupAt);
  const busy = board.busy[order.id];
  return (
    <motion.article
      layout
      className="cm-ticket-wrap"
      initial={{ opacity: 0, scale: 0.94, y: 14 }}
      animate={{ opacity: 1, scale: 1, y: 0 }}
      exit={{ opacity: 0, scale: 0.9, transition: { duration: 0.22 } }}
      transition={{ type: "spring", stiffness: 300, damping: 30 }}
      data-testid={`comandas-ticket-${order.code}`}
    >
      <Glass strong className={`cm-ticket${fresh ? " fresh" : ""}`}>
        {fresh ? <span className="cm-fresh" data-testid={`comandas-fresh-${order.code}`}>{copy.fresh}</span> : null}
        <header>
          <span className="cm-number" data-testid={`comandas-code-${order.code}`}>{order.code}</span>
          <span className={`cm-wait${late ? " late" : ""}`}>
            {hourOf(order.createdAt)}
            <small>{copy.waiting(minutes)}</small>
          </span>
        </header>
        <div className="cm-person">
          <strong data-testid={`comandas-name-${order.code}`}>{order.memberFirstName || "—"}</strong>
          <Where order={order} />
        </div>
        {order.acceptedAt ? (
          <p className="cm-stage" data-testid={`comandas-stage-${order.code}`}>
            {copy.accepted} · {copy.acceptedAt(hourOf(order.acceptedAt))}
          </p>
        ) : null}
        {pickup ? (
          <p className={`cm-pickup${late ? " due" : ""}`} data-testid={`comandas-pickup-${order.code}`}>
            {pickup}
          </p>
        ) : null}
        <Lines order={order} />
        <div className="cm-total">
          <span>{copy.total}</span>
          <strong>{money(order.totalCop)}</strong>
        </div>
        <CardPayment order={order} />
        <p className={`cm-printed${failed ? " failed" : order.printedAt ? " ok" : ""}`} data-testid={`comandas-printstate-${order.code}`}>
          <PrinterIcon />
          {failed ? `${copy.printFailed}` : order.printedAt ? copy.printed(hourOf(order.printedAt)) : copy.notPrinted}
        </p>
        <footer>
          <Press className="cm-ghost danger" onClick={onCancel} disabled={Boolean(busy)} aria-label={`${copy.cancel} ${order.code}`} title={copy.cancel} data-testid={`comandas-cancel-${order.code}`}>
            <TrashIcon />
          </Press>
          <Press className="cm-ghost" onClick={() => void board.reprint(order)} disabled={Boolean(busy)} title={order.printedAt ? copy.reprint : copy.print} aria-label={`${order.printedAt ? copy.reprint : copy.print} ${order.code}`} data-testid={`comandas-print-${order.code}`}>
            <PrinterIcon />
          </Press>
          {order.acceptedAt ? (
            <Press
              className="cm-deliver"
              onClick={() => {
                haptics.tap();
                void board.deliver(order.id);
              }}
              disabled={Boolean(busy)}
              data-testid={`comandas-deliver-${order.code}`}
            >
              <CheckIcon />
              {copy.deliver}
            </Press>
          ) : (
            <Press
              className="cm-deliver accept"
              onClick={() => {
                haptics.tap();
                void board.accept(order.id);
              }}
              disabled={Boolean(busy)}
              data-testid={`comandas-accept-${order.code}`}
            >
              <PlayIcon />
              {copy.accept}
            </Press>
          )}
        </footer>
      </Glass>
    </motion.article>
  );
}

function History({ orders, board, cancelled }: { orders: BoardOrderView[]; board: Board; cancelled: boolean }) {
  const copy = useStaffCopy().comandas;
  return (
    <Glass strong className="cm-history" data-testid={cancelled ? "comandas-cancelled" : "comandas-history"}>
      <div className="cm-row head" aria-hidden="true">
        <span>{copy.columns.order}</span>
        <span>{copy.columns.closed}</span>
        <span>{copy.columns.person}</span>
        <span>{copy.columns.products}</span>
        <span />
      </div>
      {orders.map((order) => (
        <div className="cm-row" key={order.id} data-testid={`comandas-${cancelled ? "cancelled" : "delivered"}-${order.code}`}>
          <span className="cm-row-number">
            {order.code}
            <small>{hourOf(order.createdAt)}</small>
          </span>
          <span>
            {momentOf(cancelled ? order.cancelledAt : order.deliveredAt)}
            {cancelled && order.cancelReason ? <small>{copy.cancelReasons[order.cancelReason]}</small> : null}
          </span>
          <span className="cm-row-person">
            <strong>{order.memberFirstName || "—"}</strong>
            <small>{[whereText(order, copy), pickupText(order, copy.pickupAt)].filter(Boolean).join(" · ")}</small>
            <CardPayment order={order} />
          </span>
          <span className="cm-row-products">{order.lines.map((line) => `${lineText(line)}${line.note ? ` (${line.note})` : ""}`).join(" · ")}</span>
          <span className="cm-row-actions">
            {cancelled ? null : (
              <>
                <Press className="cm-ghost" onClick={() => void board.reprint(order)} disabled={Boolean(board.busy[order.id])} aria-label={`${copy.reprint} ${order.code}`} data-testid={`comandas-reprint-${order.code}`}>
                  <PrinterIcon />
                </Press>
                <Press className="cm-ghost wide" onClick={() => void board.giveBack(order.id)} disabled={Boolean(board.busy[order.id])} data-testid={`comandas-return-${order.code}`}>
                  <BackIcon />
                  {copy.giveBack}
                </Press>
              </>
            )}
          </span>
        </div>
      ))}
    </Glass>
  );
}

function CancelForm({ order, board, onDone }: { order: BoardOrderView; board: Board; onDone: () => void }) {
  const copy = useStaffCopy().comandas;
  const [reason, setReason] = useState<StaffCancelReason | null>(null);
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const ready = reason !== null && (reason !== "other" || note.trim().length > 0);
  return (
    <div className="cm-settings" data-testid="comandas-cancel-sheet">
      <p className="cm-settings-lead">{copy.cancelLead(order.code)}</p>
      <div className="cm-reasons" role="radiogroup">
        {ORDER_STAFF_CANCEL_REASONS.map((option) => (
          <Press key={option} role="radio" aria-checked={reason === option} className={`cm-reason${reason === option ? " on" : ""}`} onClick={() => setReason(option)} data-testid={`comandas-reason-${option}`}>
            {copy.cancelReasons[option]}
          </Press>
        ))}
      </div>
      {reason ? (
        <label className="cm-field">
          <span>{copy.cancelNote}</span>
          <input value={note} onChange={(event) => setNote(event.target.value.slice(0, ORDER_CANCEL_NOTE_MAX_LENGTH))} maxLength={ORDER_CANCEL_NOTE_MAX_LENGTH} autoComplete="off" data-testid="comandas-cancel-note" />
          <small>{copy.cancelNoteHint}</small>
        </label>
      ) : null}
      <div className="cm-settings-actions">
        <Press className="cm-ghost wide" onClick={onDone} data-testid="comandas-cancel-no">
          {copy.cancelNo}
        </Press>
        <Press
          className="cm-deliver danger"
          disabled={!ready || sending}
          onClick={async () => {
            if (!reason) return;
            setSending(true);
            const ok = await board.cancel(order.id, reason, note.trim() || undefined);
            setSending(false);
            if (ok) onDone();
          }}
          data-testid="comandas-cancel-yes"
        >
          <TrashIcon />
          {copy.cancelYes}
        </Press>
      </div>
    </div>
  );
}

function PrinterSettings({ board, onDone }: { board: Board; onDone: () => void }) {
  const copy = useStaffCopy().comandas;
  const [ip, setIp] = useState(board.printer.ip ?? "");
  const [paper, setPaper] = useState<PrinterPaper>(board.printer.paper);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<"ok" | PrintProblem | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const edit = board.canSetPrinter;
  // a cashier tests the store's printer as the lead left it
  const address = edit ? ip.trim() : (board.printer.ip ?? "");
  const chosenPaper = edit ? paper : board.printer.paper;
  const ready = validPrinterIp(address);

  const test = async () => {
    setTesting(true);
    setResult(null);
    const answer = await board.testPrint(address, chosenPaper);
    setTesting(false);
    setResult(answer.ok ? "ok" : answer.problem);
  };

  const save = async () => {
    setSaving(true);
    const answer = await board.savePrinter(address, paper);
    setSaving(false);
    setSaved(answer.ok ? copy.printerSaved : answer.text);
  };

  return (
    <div className="cm-settings" data-testid="comandas-printer-sheet">
      <p className="cm-settings-lead">{edit ? copy.printerLead : copy.printerLeadCashier}</p>
      <label className="cm-field">
        <span>{copy.printerIp}</span>
        {edit ? (
          <input value={ip} onChange={(event) => setIp(event.target.value)} inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="192.168.1.50" data-testid="comandas-printer-ip" />
        ) : (
          <output className="cm-readonly" data-testid="comandas-printer-ip-readonly">{board.printer.ip ?? copy.printerNone}</output>
        )}
        <small>{copy.printerIpHint}</small>
      </label>
      <div className="cm-field">
        <span>{copy.paper}</span>
        <div className="cm-range light" role="group">
          {(["80", "58"] as const).map((option) => (
            <Press key={option} className={chosenPaper === option ? "on" : ""} disabled={!edit} onClick={() => setPaper(option)} data-testid={`comandas-paper-${option}`}>
              {option === "80" ? copy.paper80 : copy.paper58}
            </Press>
          ))}
        </div>
      </div>
      {edit ? (
        <div className="cm-field">
          <Press className="cm-ghost wide" onClick={() => void save()} disabled={saving || (address !== "" && !ready)} data-testid="comandas-printer-save">
            {saving ? copy.savingPrinter : copy.savePrinter}
          </Press>
          {saved ? <small role="status" data-testid="comandas-printer-saved">{saved}</small> : null}
        </div>
      ) : null}
      <Press className={`cm-switch${board.device.auto ? " on" : ""}`} role="switch" aria-checked={board.device.auto} onClick={() => board.setAuto(!board.device.auto)} data-testid="comandas-auto">
        <span>{copy.auto}</span>
        <i aria-hidden="true" />
      </Press>
      <p className="cm-settings-lead cm-hint">{copy.autoHint}</p>
      {result ? (
        <p className={`cm-test ${result === "ok" ? "ok" : "bad"}`} role="status" data-testid="comandas-test-result">
          {result === "ok" ? copy.testOk : `${(copy.notices as Record<string, string>)[`print-${result}`]}${result === "unreachable" && ready ? ` ${copy.certificate(address)}` : ""}`}
        </p>
      ) : null}
      {ready && result !== null && result !== "ok" ? (
        <div className="cm-field">
          <Press className="cm-ghost wide" onClick={() => window.open(`https://${address}`, "_blank", "noopener")} data-testid="comandas-open-printer">
            {copy.openPrinter}
          </Press>
          <small>{copy.openPrinterHint}</small>
        </div>
      ) : null}
      <div className="cm-settings-actions">
        <Press className="cm-ghost wide" onClick={() => void test()} disabled={!ready || testing} data-testid="comandas-test">
          <PrinterIcon />
          {testing ? copy.testing : copy.test}
        </Press>
        <Press className="cm-deliver" onClick={onDone} data-testid="comandas-printer-done">
          {copy.done}
        </Press>
      </div>
    </div>
  );
}
