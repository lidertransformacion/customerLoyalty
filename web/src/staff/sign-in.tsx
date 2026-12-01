import { useState, type FormEvent, type ReactNode } from "react";
import { useNavigate } from "react-router";

import { PASSWORD_MIN_LENGTH } from "@/src/data/rules";

import type { ApiFailure } from "../core/api";
import { haptics } from "../core/haptics";
import { BRAND } from "../core/photos";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { AREA_RULES, canEnter, type StaffArea } from "./core/access";
import { staffErrorText, useStaffCopy } from "./i18n/es";
import { useStaffSession } from "./session";
import { StaffField, StaffPasswordField } from "./ui/field";

/**
 * The screens before the frame: sign in, first password with a setup code, the forced password
 * change, choosing the store, and the three quiet ones (loading, no connection, not allowed).
 * The gate (`gate.tsx`) decides which one shows.
 */

type FrameProps = {
  testId: string;
  title: string;
  lead?: string;
  children: ReactNode;
  /** Top right: the way out of a screen someone signed in can be stuck on. */
  action?: ReactNode;
};

function Frame({ testId, title, lead, children, action }: FrameProps) {
  const copy = useStaffCopy().common;
  return (
    <Screen testId={testId} className="staff-sign">
      <div className="pad pad-top">
        <div className="staff-head">
          <div className="row" style={{ justifyContent: "space-between", minHeight: 44 }}>
            <img className="staff-logo staff-logo-lg" src={BRAND.wordmark} alt={copy.team} />
            {action}
          </div>
          <h1 className="serif staff-title">{title}</h1>
          {lead ? <p className="staff-lead">{lead}</p> : null}
        </div>
      </div>
      <div className="scroll pad" style={{ paddingTop: 20, paddingBottom: "calc(var(--sab) + 40px)" }}>
        {children}
      </div>
    </Screen>
  );
}

function ErrorLine({ error }: { error: string | null }) {
  if (!error) return null;
  return (
    <div className="staff-error" role="alert" data-testid="staff-error">
      {error}
    </div>
  );
}

function SignOutChip() {
  const copy = useStaffCopy().common;
  const { signOut } = useStaffSession();
  const [busy, setBusy] = useState(false);
  return (
    <Press
      type="button"
      quiet
      className="staff-chip"
      disabled={busy}
      onClick={async () => {
        setBusy(true);
        await signOut();
        setBusy(false);
      }}
      data-testid="staff-sign-out"
    >
      {busy ? copy.shell.signingOut : copy.shell.signOut}
    </Press>
  );
}

function failed(error: ApiFailure): string {
  haptics.warn();
  return staffErrorText(error);
}

/** Username and password; or, for someone holding a setup code, the first password. */
export function StaffSignIn() {
  const [mode, setMode] = useState<"signIn" | "firstPassword">("signIn");
  const [username, setUsername] = useState("");
  return mode === "signIn" ? (
    <SignInForm username={username} setUsername={setUsername} onHaveCode={() => setMode("firstPassword")} />
  ) : (
    <FirstPasswordForm username={username} setUsername={setUsername} onBack={() => setMode("signIn")} />
  );
}

type Shared = { username: string; setUsername: (value: string) => void };

function SignInForm({ username, setUsername, onHaveCode }: Shared & { onHaveCode: () => void }) {
  const copy = useStaffCopy().common;
  const { signIn, ended } = useStaffSession();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<{ username?: string; password?: string }>({});

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const found = {
      ...(username.trim() ? {} : { username: copy.signIn.usernameMissing }),
      ...(password ? {} : { password: copy.signIn.passwordMissing }),
    };
    setMissing(found);
    setError(null);
    if (found.username || found.password) {
      haptics.warn();
      return;
    }
    setBusy(true);
    const result = await signIn({ username, password });
    setBusy(false);
    if (!result.ok) {
      setPassword("");
      setError(failed(result.error));
    }
  };

  return (
    <Frame testId="staff-sign-in" title={copy.signIn.title} lead={copy.signIn.lead}>
      <form className="staff-form" onSubmit={submit} noValidate>
        {ended && !error ? <div className="staff-notice" data-testid="staff-session-ended">{copy.shell.sessionEnded}</div> : null}
        <StaffField label={copy.signIn.username} value={username} onChange={setUsername} error={missing.username} autoComplete="username" plain autoFocus testId="staff-username" />
        <StaffPasswordField label={copy.signIn.password} value={password} onChange={setPassword} error={missing.password} autoComplete="current-password" testId="staff-password" />
        <ErrorLine error={error} />
        <Press type="submit" className="ink-button" disabled={busy} style={{ marginTop: 6 }} data-testid="staff-sign-in-submit">
          {busy ? copy.signIn.busy : copy.signIn.submit}
        </Press>
        <Press type="button" quiet className="staff-link" onClick={onHaveCode} data-testid="staff-have-code">
          {copy.signIn.haveCode}
        </Press>
        <div className="staff-hint">{copy.signIn.forgot}</div>
      </form>
    </Frame>
  );
}

function FirstPasswordForm({ username, setUsername, onBack }: Shared & { onBack: () => void }) {
  const copy = useStaffCopy().common;
  const { setFirstPassword } = useStaffSession();
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<{ username?: string; code?: string; password?: string }>({});

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const found = {
      ...(username.trim() ? {} : { username: copy.signIn.usernameMissing }),
      ...(code.trim() ? {} : { code: copy.firstPassword.codeMissing }),
      ...(password.length >= PASSWORD_MIN_LENGTH ? {} : { password: copy.firstPassword.passwordShort(PASSWORD_MIN_LENGTH) }),
    };
    setMissing(found);
    setError(null);
    if (found.username || found.code || found.password) {
      haptics.warn();
      return;
    }
    setBusy(true);
    const result = await setFirstPassword({ username, setupCode: code, newPassword: password });
    setBusy(false);
    if (!result.ok) setError(failed(result.error));
  };

  return (
    <Frame testId="staff-first-password" title={copy.firstPassword.title} lead={copy.firstPassword.lead}>
      <form className="staff-form" onSubmit={submit} noValidate>
        <StaffField label={copy.firstPassword.username} value={username} onChange={setUsername} error={missing.username} autoComplete="username" plain autoFocus testId="staff-setup-username" />
        <StaffField label={copy.firstPassword.code} hint={copy.firstPassword.codeHint} value={code} onChange={setCode} error={missing.code} autoComplete="one-time-code" plain maxLength={64} testId="staff-setup-code" />
        <StaffPasswordField
          label={copy.firstPassword.password}
          hint={copy.firstPassword.passwordHint(PASSWORD_MIN_LENGTH)}
          value={password}
          onChange={setPassword}
          error={missing.password}
          autoComplete="new-password"
          testId="staff-setup-password"
        />
        <ErrorLine error={error} />
        <Press type="submit" className="ink-button" disabled={busy} style={{ marginTop: 6 }} data-testid="staff-setup-submit">
          {busy ? copy.firstPassword.busy : copy.firstPassword.submit}
        </Press>
        <Press type="button" quiet className="staff-link" onClick={onBack} data-testid="staff-have-account">
          {copy.firstPassword.haveAccount}
        </Press>
      </form>
    </Frame>
  );
}

/**
 * The fields of a password change. Used full screen when the server demands it (right after a
 * setup code or a bootstrap) and inside the frame's sheet when the person chooses to.
 */
export function StaffPasswordFields({ onDone, idPrefix = "staff-change" }: { onDone?: () => void; idPrefix?: string }) {
  const copy = useStaffCopy().common;
  const { changePassword } = useStaffSession();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<{ current?: string; next?: string }>({});

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const found = {
      ...(current ? {} : { current: copy.changePassword.currentMissing }),
      ...(next.length < PASSWORD_MIN_LENGTH ? { next: copy.firstPassword.passwordShort(PASSWORD_MIN_LENGTH) } : next === current ? { next: copy.changePassword.same } : {}),
    };
    setMissing(found);
    setError(null);
    if (found.current || found.next) {
      haptics.warn();
      return;
    }
    setBusy(true);
    const result = await changePassword({ currentPassword: current, newPassword: next });
    setBusy(false);
    if (!result.ok) {
      setError(failed(result.error));
      return;
    }
    setCurrent("");
    setNext("");
    onDone?.();
  };

  return (
    <form className="staff-form" onSubmit={submit} noValidate>
      <StaffPasswordField label={copy.changePassword.current} value={current} onChange={setCurrent} error={missing.current} autoComplete="current-password" testId={`${idPrefix}-current`} />
      <StaffPasswordField
        label={copy.changePassword.next}
        hint={copy.firstPassword.passwordHint(PASSWORD_MIN_LENGTH)}
        value={next}
        onChange={setNext}
        error={missing.next}
        autoComplete="new-password"
        testId={`${idPrefix}-next`}
      />
      <ErrorLine error={error} />
      <Press type="submit" className="ink-button" disabled={busy} style={{ marginTop: 6 }} data-testid={`${idPrefix}-submit`}>
        {busy ? copy.changePassword.busy : copy.changePassword.submit}
      </Press>
    </form>
  );
}

/** The server lets this person do nothing else until they set their own password. */
export function StaffPasswordChange() {
  const copy = useStaffCopy().common;
  return (
    <Frame testId="staff-password-change" title={copy.changePassword.forcedTitle} lead={copy.changePassword.forcedLead} action={<SignOutChip />}>
      <StaffPasswordFields />
    </Frame>
  );
}

/** The stores this person may work at, as big buttons. One tap; the server remembers it for the session. */
export function StaffStoreOptions({ onChosen }: { onChosen?: (name: string) => void }) {
  const copy = useStaffCopy().common;
  const { staff, chooseStore } = useStaffSession();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const stores = staff?.stores ?? [];

  if (stores.length === 0) return <div className="staff-notice" data-testid="staff-no-stores">{copy.store.empty}</div>;

  return (
    <div className="staff-form">
      {stores.map((store) => (
        <Press
          key={store.id}
          type="button"
          className="staff-option"
          aria-pressed={staff?.storeId === store.id}
          disabled={busy !== null}
          onClick={async () => {
            if (staff?.storeId === store.id) {
              onChosen?.(store.name);
              return;
            }
            setBusy(store.id);
            setError(null);
            const result = await chooseStore(store.id);
            setBusy(null);
            if (!result.ok) setError(failed(result.error));
            else onChosen?.(store.name);
          }}
          data-testid={`staff-store-${store.id}`}
        >
          <span>
            <span className="staff-option-name" style={{ display: "block" }}>{store.name}</span>
            <span className="staff-option-note">{store.city}</span>
          </span>
          {busy === store.id ? <span className="staff-option-note">{copy.loading}</span> : null}
        </Press>
      ))}
      <ErrorLine error={error} />
    </div>
  );
}

/** The counter needs to know where it is before anything can be registered. */
export function StaffStorePicker() {
  const copy = useStaffCopy().common;
  return (
    <Frame testId="staff-store-picker" title={copy.store.title} lead={copy.store.lead} action={<SignOutChip />}>
      <StaffStoreOptions />
    </Frame>
  );
}

/** Signed in, but this area is not for their role. */
export function StaffNoAccess({ area }: { area: StaffArea }) {
  const copy = useStaffCopy().common;
  const navigate = useNavigate();
  const { staff } = useStaffSession();
  const other: StaffArea = area === "admin" ? "barra" : "admin";
  const canGo = staff ? canEnter(other, staff.role) : false;
  return (
    <Frame testId="staff-no-access" title={copy.noAccess.title} lead={copy.noAccess.lead} action={<SignOutChip />}>
      <div className="staff-form">
        {canGo ? (
          <Press type="button" className="ink-button" onClick={() => navigate(AREA_RULES[other].home, { replace: true })} data-testid="staff-go-other">
            {other === "barra" ? copy.shell.toCounter : copy.shell.toAdmin}
          </Press>
        ) : null}
      </div>
    </Frame>
  );
}

/** The server did not answer when the page asked who is signed in. */
export function StaffUnreachable() {
  const copy = useStaffCopy().common;
  const { refresh } = useStaffSession();
  const [busy, setBusy] = useState(false);
  return (
    <Frame testId="staff-unreachable" title={copy.unreachable.title} lead={copy.unreachable.lead}>
      <div className="staff-form">
        <Press
          type="button"
          className="ink-button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await refresh();
            setBusy(false);
          }}
          data-testid="staff-retry"
        >
          {busy ? copy.loading : copy.retry}
        </Press>
      </div>
    </Frame>
  );
}

/** While the page asks who is signed in, and while a lazy page arrives. */
export function StaffLoading() {
  const copy = useStaffCopy().common;
  return (
    <Screen testId="staff-loading" className="staff-sign">
      <div className="pad pad-top">
        <div className="staff-head">
          <div className="row" style={{ minHeight: 44 }}>
            <img className="staff-logo staff-logo-lg" src={BRAND.wordmark} alt={copy.team} />
          </div>
          <p className="staff-lead" role="status">{copy.loading}</p>
        </div>
      </div>
    </Screen>
  );
}
