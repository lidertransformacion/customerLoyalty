import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useState } from "react";

import type { BookingView } from "@/src/contract/api";
import { storeName } from "@/src/data/program";
import { BOOKING_MAX_PEOPLE } from "@/src/data/rules";

import { clockTime } from "../core/account";
import { errorText } from "../core/api";
import { haptics } from "../core/haptics";
import type { StoreGeo } from "../core/stores";
import { useCopy, useLocale } from "../i18n";
import { useAccount } from "../state/account";
import { api, useFlag } from "../state/config";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Sheet } from "../ui/sheet";
import { HomePage } from "./home-pages";
import { HouseList } from "./house-list";
import "./benefits.css";

/** The booking still standing: booked, and the house still holds the table. */
export function openBooking(items: readonly BookingView[], now: number): BookingView | null {
  return items.find((booking) => booking.status === "booked" && Date.parse(booking.holdUntil) > now) ?? null;
}

/**
 * The member's bookings as the server has them (`GET /me/bookings`), asked once and whenever the
 * page comes back to the front. `active`: signed in and the `bookings` switch on.
 */
export function useBookings(active: boolean) {
  const [items, setItems] = useState<BookingView[]>([]);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(async () => {
    if (!active) return;
    const result = await api.call("bookings.mine");
    if (!result.ok) return;
    setItems(result.data.items);
    setLoaded(true);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    void refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [active, refresh]);

  const put = useCallback((booking: BookingView) => {
    setItems((current) => [booking, ...current.filter((entry) => entry.id !== booking.id)]);
    setLoaded(true);
  }, []);

  return { items, loaded, refresh, put, open: openBooking(items, Date.now()) };
}

/**
 * «Reservas» (27-Dec, schema 17): every house with its distance; a tap opens the sheet: «Reservar
 * mesa» (coworking and the meeting room say «Pronto»), for how many, «Confirmar». Done: the
 * house, the people and until when the table waits.
 */
export function BookingsScreen() {
  const copy = useCopy();
  const words = copy.bookings;
  const { status } = useAccount();
  const on = useFlag("bookings");
  const bookings = useBookings(on && status === "member");
  const [picked, setPicked] = useState<StoreGeo | null>(null);

  return (
    <HomePage
      testId="bookings-page"
      title={words.title}
      note={on ? words.note : words.off}
      below={<BookingSheet store={picked} onClose={() => setPicked(null)} onBooked={bookings.put} open={bookings.open} />}
    >
      {bookings.open ? (
        <div style={{ marginBottom: 18 }}>
          <HomeBookingCard booking={bookings.open} onChanged={bookings.put} />
        </div>
      ) : null}
      <HouseList testPrefix="bookings-store" onPick={(store) => (on ? setPicked(store) : undefined)} tag={() => words.book} />
    </HomePage>
  );
}

/** The sheet of one house: what can be booked, for how many, confirm; then the confirmation. */
function BookingSheet({ store, open, onClose, onBooked }: { store: StoreGeo | null; /** The booking already standing, if any: a second one is refused. */ open: BookingView | null; onClose: () => void; onBooked: (booking: BookingView) => void }) {
  const copy = useCopy();
  const words = copy.bookings;
  const { market } = useLocale();
  const [people, setPeople] = useState(2);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<BookingView | null>(null);

  useEffect(() => {
    if (!store) return;
    setPeople(2);
    setProblem(null);
    setDone(null);
  }, [store?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const confirm = async () => {
    if (!store || busy) return;
    if (open) {
      setProblem(words.alreadyOpen);
      return;
    }
    setBusy(true);
    setProblem(null);
    const result = await api.call("bookings.create", { body: { storeId: store.id, kind: "table", people } });
    setBusy(false);
    if (!result.ok) {
      haptics.warn();
      setProblem(result.error.code === "conflict" ? words.alreadyOpen : result.error.code === "feature_off" ? words.off : errorText(copy.errors, result.error) || words.failed);
      return;
    }
    haptics.success();
    onBooked(result.data.booking);
    setDone(result.data.booking);
  };

  return (
    <Sheet open={store !== null} onClose={onClose} kicker={done ? words.doneKicker : words.kicker} title={done ? words.doneTitle(done.storeName) : store ? storeName(store.id) : ""}>
      {done ? (
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} data-testid="booking-done">
          <div style={{ fontSize: 15, lineHeight: 1.45, color: "var(--smoke)" }}>{words.doneBody(words.person(done.people), clockTime(done.holdUntil, market.locale))}</div>
          <Press className="ink-button" style={{ marginTop: 16 }} onClick={onClose} data-testid="booking-ok">{words.ok}</Press>
        </motion.div>
      ) : store ? (
        <div data-testid="booking-sheet">
          <div style={{ fontSize: 13, color: "var(--smoke)" }}>{store.address}</div>
          {/* what can be booked: the table now; coworking and the meeting room on their way */}
          <div className="bk-kinds" role="radiogroup" aria-label={words.kicker}>
            <span className="chip active" role="radio" aria-checked="true" data-testid="booking-kind-table">{words.book}</span>
            <span className="chip bk-soon" role="radio" aria-checked="false" aria-disabled="true" data-testid="booking-kind-cowork">{words.cowork} · {words.soon}</span>
            <span className="chip bk-soon" role="radio" aria-checked="false" aria-disabled="true" data-testid="booking-kind-meeting">{words.meeting} · {words.soon}</span>
          </div>
          <div className="kicker" style={{ marginTop: 18 }}>{words.people}</div>
          <div className="bk-people">
            <button className="bk-step" onClick={() => { haptics.select(); setPeople((n) => Math.max(1, n - 1)); }} disabled={people <= 1} aria-label="−" data-testid="booking-people-minus">−</button>
            <motion.span key={people} className="serif bk-count" initial={{ scale: 1.25 }} animate={{ scale: 1 }} data-testid="booking-people">{words.person(people)}</motion.span>
            <button className="bk-step" onClick={() => { haptics.select(); setPeople((n) => Math.min(BOOKING_MAX_PEOPLE, n + 1)); }} disabled={people >= BOOKING_MAX_PEOPLE} aria-label="+" data-testid="booking-people-plus">+</button>
          </div>
          {problem ? <div style={{ fontSize: 13, color: "var(--roast)", marginTop: 10 }} data-testid="booking-problem">{problem}</div> : null}
          <Press className="ink-button" style={{ marginTop: 16 }} onClick={() => void confirm()} disabled={busy} data-testid="booking-confirm">
            {busy ? words.confirming : words.confirm}
          </Press>
        </div>
      ) : null}
    </Sheet>
  );
}

/** Home and «Reservas», while a table waits: the house, the people, until when, and the way to give it back. */
export function HomeBookingCard({ booking, onChanged }: { booking: BookingView; onChanged: (booking: BookingView) => void }) {
  const copy = useCopy();
  const words = copy.bookings;
  const { market } = useLocale();
  const { say } = useAccount();
  const [busy, setBusy] = useState(false);

  const cancel = async () => {
    if (busy) return;
    setBusy(true);
    const result = await api.call("bookings.cancel", { params: { id: booking.id } });
    setBusy(false);
    if (!result.ok) {
      haptics.warn();
      say(errorText(copy.errors, result.error) || words.failed, "warn");
      return;
    }
    haptics.select();
    onChanged(result.data.booking);
    say(words.cancelled);
  };

  return (
    <Glass flat style={{ padding: 16, background: "rgba(30,45,84,0.08)" }} data-testid="home-booking">
      <div className="kicker" style={{ color: "var(--brujula-blue-text, var(--brujula-blue))" }}>{words.homeKicker}</div>
      <div className="serif" style={{ fontSize: 24, marginTop: 4, lineHeight: 1.1 }} data-testid="home-booking-line">{words.homeLine(booking.storeName, words.person(booking.people))}</div>
      <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 6, lineHeight: 1.4 }}>{words.holdUntil(clockTime(booking.holdUntil, market.locale))}</div>
      <div className="row" style={{ marginTop: 10 }}>
        <Press quiet onClick={() => void cancel()} disabled={busy} style={{ color: "var(--roast)", padding: "0 4px", fontSize: 14, fontWeight: 500, minHeight: 36 }} data-testid="home-booking-cancel">
          {busy ? words.cancelling : words.cancel}
        </Press>
      </div>
    </Glass>
  );
}

/** Home's slot for the table that waits: nothing while none does. */
export function HomeBooking() {
  const { status } = useAccount();
  const on = useFlag("bookings");
  const bookings = useBookings(on && status === "member");
  return (
    <AnimatePresence initial={false}>
      {bookings.open ? (
        <motion.div key={bookings.open.id} className="pad" initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, height: 0 }} transition={{ type: "spring", stiffness: 260, damping: 26 }} style={{ marginTop: 14 }}>
          <HomeBookingCard booking={bookings.open} onChanged={bookings.put} />
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
