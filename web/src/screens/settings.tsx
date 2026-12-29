import { useState } from "react";
import { useNavigate } from "react-router";

import type { ContactKind, MemberExport, OptionalConsentPurpose } from "@/src/contract/api";
import { lealToPoints } from "@/src/data/program";

import { cardCode } from "../core/account";
import { errorText } from "../core/api";
import { CITIES, isLaunched, type CityId } from "../core/catalog";
import { CLIENT_VERSION } from "../core/client-version";
import { DECLINE, ERASE, profileState, showProfileSection } from "../core/profile-details";
import { MARKETS, type MarketId } from "../core/market";
import { consentLine, contactOf, initialOf } from "../core/settings";
import { useCatalog, useCity } from "../state/catalog";
import { useCopy, useLocale } from "../i18n";
import { useAccount } from "../state/account";
import { useConfig, useFlag } from "../state/config";
import { useAlert } from "../ui/alert";
import { Glass } from "../ui/glass";
import { Press } from "../ui/press";
import { Screen } from "../ui/screen";
import { Sheet } from "../ui/sheet";
import { Toggle } from "../ui/toggle";
import { ContactSheet } from "./contact-sheet";
import { ProfileDetailsSheet } from "./profile-details";
import { ChoiceSheet, Group, IconTile, Row, type IconName } from "./settings-parts";
import "./settings.css";

/** WhatsApp invitations are off for now (Santiago, 29-Dec): the purpose stays in the contract, the switch is not shown. */
const PERMISSIONS: OptionalConsentPurpose[] = ["personalisation", "marketing_email", "marketing_sms"];
const CONTACTS: ContactKind[] = ["phone", "email"];
const MAX_LEAL_DIGITS = 7;

/** Everything the house holds about the member, as a file on their phone. */
function download(data: MemberExport): void {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "brujula-libertario.json";
  anchor.click();
  URL.revokeObjectURL(url);
}

/** One screen, four groups: your account, alerts and permissions, preferences, privacy. Then the way out. */
export function SettingsScreen() {
  const copy = useCopy();
  const { lang, setLang, market, setMarket, date } = useLocale();
  const { setCity } = useCity();
  const catalog = useCatalog();
  const config = useConfig();
  const { account, setConsent, removeContact, exportData, signOut, say, setProfileDetails, setTasteAnswers } = useAccount();
  const tasteOn = useFlag("taste_questions");
  const lealOn = useFlag("leal_migration");
  const identityOn = useFlag("identity_verification");
  const profileOn = useFlag("profile_details");
  const [profileOpen, setProfileOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [choice, setChoice] = useState<"lang" | "market" | "city" | null>(null);
  const navigate = useNavigate();
  const ask = useAlert();
  const [leal, setLeal] = useState("");
  const [saving, setSaving] = useState<string | null>(null);
  const [contactKind, setContactKind] = useState<ContactKind | null>(null);
  const [working, setWorking] = useState<"download" | "signout" | "erase" | "decline" | "taste-erase" | null>(null);

  const lealPoints = Number(leal);
  const words = copy.settings;
  const contactLabels: Record<ContactKind, string> = { phone: copy.recovery.phone, email: copy.recovery.email };
  const contactIcons: Record<ContactKind, IconName> = { phone: "phone", email: "mail" };
  const permissionIcons: Record<OptionalConsentPurpose, IconName> = { personalisation: "sparkle", marketing_whatsapp: "whatsapp", marketing_email: "mail", marketing_sms: "sms" };
  const languages = [
    { id: "es", label: copy.market.spanish },
    { id: "en", label: copy.market.english },
  ];
  const countries = (Object.keys(MARKETS) as MarketId[]).map((id) => ({ id, label: MARKETS[id].country }));
  // 29-Dec: a city without open houses (Cartagena) is not offered
  const cities = CITIES.filter((city) => (city.market === market.id || market.id === "CL") && isLaunched(city.id)).map((city) => ({ id: city.id, label: city.name }));
  const profile = account?.profileDetails ?? null;
  const aboutState = profileState(profile);
  const aboutValue = aboutState === "answered" ? words.aboutAnswered : aboutState === "declined" ? words.aboutDeclined : copy.profileDetails.notAnswered;

  const consentHint = (purpose: OptionalConsentPurpose): string => {
    if (!account) return words.permissionNever;
    const line = consentLine(account.consents[purpose]);
    if (line.kind === "on") return words.permissionOn(date(line.at));
    if (line.kind === "off") return words.permissionOff(date(line.at));
    return words.permissionNever;
  };

  const change = async (purpose: OptionalConsentPurpose, granted: boolean) => {
    if (saving) return;
    if (!granted && !(await ask({ title: copy.alerts.consentOffTitle, message: copy.alerts.consentOffBody, confirm: copy.alerts.turnOff, cancel: copy.alerts.cancel, testId: "alert-consent-off" }))) return;
    setSaving(purpose);
    await setConsent(purpose, granted);
    setSaving(null);
  };

  const onRemoveContact = async (id: string) => {
    if (saving) return;
    if (!(await ask({ title: copy.alerts.removeContactTitle, message: copy.alerts.removeContactBody, confirm: copy.alerts.remove, cancel: copy.alerts.cancel, destructive: true, testId: "alert-remove-contact" }))) return;
    setSaving(id);
    await removeContact(id).finally(() => setSaving(null));
  };

  const onDownload = async () => {
    if (working) return;
    setWorking("download");
    const result = await exportData();
    setWorking(null);
    if (result.ok) download(result.data);
    else say(errorText(copy.errors, result.error), "warn");
  };

  const onProfile = async (what: "erase" | "decline") => {
    if (working) return;
    if (what === "erase" && !(await ask({ title: copy.alerts.eraseProfileTitle, message: copy.alerts.eraseProfileBody, confirm: copy.alerts.erase, cancel: copy.alerts.cancel, destructive: true, testId: "alert-erase-profile" }))) return;
    setWorking(what);
    await setProfileDetails(what === "erase" ? ERASE : DECLINE);
    setWorking(null);
  };

  const tasteAnswered = (account?.tasteAnswers.length ?? 0) > 0;
  const onEraseTastes = async () => {
    if (working) return;
    if (!(await ask({ title: copy.alerts.eraseTastesTitle, message: copy.alerts.eraseTastesBody, confirm: copy.alerts.erase, cancel: copy.alerts.cancel, destructive: true, testId: "alert-erase-tastes" }))) return;
    setWorking("taste-erase");
    await setTasteAnswers([]);
    setWorking(null);
  };

  const onSignOut = async () => {
    if (working) return;
    if (!(await ask({ title: copy.alerts.signOutTitle, message: copy.alerts.signOutBody, confirm: copy.alerts.signOutConfirm, cancel: copy.alerts.cancel, destructive: true, testId: "alert-sign-out" }))) return;
    setWorking("signout");
    const left = await signOut();
    setWorking(null);
    if (left) navigate("/welcome", { replace: true });
  };

  return (
    <Screen direction="up" testId="settings">
      <div className="pad pad-top row" style={{ justifyContent: "space-between" }}>
        <h1 className="serif" style={{ fontSize: 32, margin: 0 }}>{words.title}</h1>
        <Press quiet onClick={() => navigate(-1)} className="chip" style={{ background: "var(--cream)", minHeight: 40 }} data-testid="settings-close">{copy.web.close}</Press>
      </div>
      <div className="scroll pad" style={{ paddingTop: 14, paddingBottom: "calc(var(--sab) + 40px)" }}>
        {account ? (
          <Glass flat style={{ padding: "16px 16px 14px", borderRadius: 24, background: "rgba(246,241,234,0.72)", display: "flex", gap: 14, alignItems: "center" }} data-testid="settings-profile">
            <span className="serif" aria-hidden="true" style={{ width: 52, height: 52, borderRadius: 26, background: "#fff", display: "grid", placeItems: "center", fontSize: 22, color: "var(--roast)", flexShrink: 0, boxShadow: "0 4px 12px -6px rgba(27,22,18,0.3)" }}>{initialOf(account.name)}</span>
            <div className="grow">
              <div className="serif" style={{ fontSize: 21, lineHeight: 1.2, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{account.name}</div>
              <div style={{ fontSize: 13, color: "var(--smoke)", letterSpacing: 0.4, marginTop: 2 }} data-testid="settings-cedula">{account.hasCedula ? words.cedulaLine(account.cedulaMasked) : words.phoneLine(cardCode(account))}</div>
              <div className="row" style={{ gap: 6, marginTop: 8, flexWrap: "wrap" }}>
                {account.tier ? (
                  <Press quiet type="button" className="settings-pill roast" onClick={() => navigate("/tarjeta")} data-testid="settings-level">{copy.tiers.card(copy.tiers.names[account.tier.current])}</Press>
                ) : (
                  <span className="settings-pill roast" data-testid="settings-level">{copy.levels[account.level].name}</span>
                )}
                <span className="settings-pill" data-testid="settings-cerezas">{words.cerezas(account.points)}</span>
              </div>
              <div style={{ fontSize: 12, color: "var(--smoke)", marginTop: 7 }} data-testid="settings-since">{copy.web.memberSince(date(account.createdAt))}</div>
            </div>
          </Glass>
        ) : (
          <Glass flat style={{ padding: 16, borderRadius: 24, background: "rgba(246,241,234,0.72)" }} data-testid="settings-guest">
            <div style={{ fontSize: 14, color: "var(--smoke)", lineHeight: 1.4 }}>{words.guestLead}</div>
            <div className="row" style={{ marginTop: 12, gap: 8 }}>
              <Press className="ink-button" style={{ minHeight: 44, flex: 1 }} onClick={() => navigate("/login")} data-testid="settings-login">{copy.auth.login}</Press>
              <Press className="ghost-button" style={{ minHeight: 44, flex: 1 }} onClick={() => navigate("/signup")} data-testid="settings-signup">{copy.auth.createAccount}</Press>
            </div>
          </Glass>
        )}

        {/* schema 7: the card, its rules and what each one gives */}
        {account ? (
          <Group testId="settings-tier">
            <Row
              icon="card"
              title={copy.tiers.settingsRow}
              detail={copy.tiers.settingsDetail}
              value={account.tier ? copy.tiers.names[account.tier.current] : undefined}
              onClick={() => navigate("/tarjeta")}
              testId="settings-tier-row"
            />
          </Group>
        ) : null}

        {/* «Déjanos conocerte»: near the top, while the switch is on (and always for someone with answers to erase) */}
        {account && (tasteOn || tasteAnswered) ? (
          <Group title={copy.taste.kicker} foot={copy.taste.settingsFoot} testId="settings-taste">
            {tasteOn ? (
              <Row
                icon="sparkle"
                title={copy.taste.settingsRow}
                value={tasteAnswered ? copy.taste.answered : copy.taste.notAnswered}
                valueMuted={!tasteAnswered}
                valueTestId="taste-row-value"
                onClick={() => navigate("/gustos")}
                testId="taste-row"
              />
            ) : null}
            {tasteAnswered ? (
              <Row
                icon="trash"
                roast
                title={working === "taste-erase" ? copy.taste.erasing : copy.taste.erase}
                onClick={() => void onEraseTastes()}
                disabled={working !== null}
                opens={false}
                testId="taste-erase"
              />
            ) : null}
          </Group>
        ) : null}

        {account ? (
          <Group title={words.yourAccount} foot={words.recoveryFoot} testId="settings-account">
            {CONTACTS.map((kind) => {
              const contact = contactOf(account.contacts, kind);
              // the email row only while the house opens that door, or to show (and take off) one saved before
              if (kind === "email" && !config.otp.emailDoor && !contact) return null;
              return (
                <Row
                  key={kind}
                  icon={contactIcons[kind]}
                  title={contactLabels[kind]}
                  value={contact ? (contact.verified ? contact.masked : `${contact.masked} · ${copy.recovery.unverified}`) : copy.recovery.none}
                  valueMuted={!contact}
                  valueTestId={`contact-value-${kind}`}
                  onClick={() => setContactKind(kind)}
                  testId={`contact-edit-${kind}`}
                />
              );
            })}
            {/* Gender and birth year: optional, the member decides. With the switch off, only someone who answered before sees it, to erase. */}
            {showProfileSection(profileOn, profile) ? (
              <Row icon="person" title={words.aboutYou} value={aboutValue} valueMuted={aboutState !== "answered"} valueTestId="about-you-value" onClick={() => setAboutOpen(true)} testId="about-you-row" />
            ) : null}
            {/* schema 11: document + liveness through a provider; level 2 unlocks the balance and the big rewards */}
            {identityOn && account ? (
              <Row
                icon="shield"
                title={copy.identity.settingsRow}
                value={account.verificationLevel >= 2 ? copy.identity.statusVerified : copy.identity.statusNone}
                valueMuted={account.verificationLevel < 2}
                onClick={() => navigate("/home/verificar")}
                testId="identity-row"
              />
            ) : null}
          </Group>
        ) : null}

        {account ? (
          <Group title={words.alerts} foot={words.permissionsFoot} testId="settings-permissions">
            {PERMISSIONS.map((purpose) => (
              <div key={purpose} className="settings-row toggle-row">
                <Toggle
                  icon={<IconTile name={permissionIcons[purpose]} />}
                  label={words.permission[purpose]}
                  hint={consentHint(purpose)}
                  checked={account.consents[purpose].granted}
                  busy={saving === purpose}
                  onChange={(value) => void change(purpose, value)}
                  testId={`permission-${purpose}`}
                />
              </div>
            ))}
            <Row icon="info" title={words.permissionsMore} onClick={() => setInfoOpen(true)} testId="permissions-info" />
          </Group>
        ) : null}

        <Group title={words.preferences} testId="settings-preferences">
          <Row icon="globe" title={copy.market.language} value={languages.find((option) => option.id === lang)?.label} onClick={() => setChoice("lang")} testId="settings-lang" />
          <Row icon="pin" title={copy.market.country} value={MARKETS[market.id].country} detail={market.live ? undefined : copy.market.soon} onClick={() => setChoice("market")} testId="settings-market" />
          <Row icon="book" title={words.city} value={catalog.city.name} onClick={() => setChoice("city")} testId="settings-city" />
        </Group>

        {/* Coming from Leal: off for the pilot. The balance is brought over by the house from Leal's own records, never typed by the guest. */}
        {account && lealOn ? (
          <section style={{ marginTop: 26 }}>
            <h2 className="kicker settings-section-title">{words.fromLeal}</h2>
            <Glass flat className="settings-group" style={{ padding: 14 }}>
              <div style={{ fontSize: 13, color: "var(--smoke)", marginBottom: 10, lineHeight: 1.4 }}>{words.lealLead}</div>
              <Glass flat className="glass-field" style={{ borderRadius: 18, background: "rgba(246,241,234,0.7)" }}>
                <label htmlFor="leal-points">{words.lealPoints}</label>
                <input
                  id="leal-points"
                  inputMode="numeric"
                  value={leal ? Number(leal).toLocaleString(market.locale) : ""}
                  onChange={(event) => setLeal(event.target.value.replace(/\D/g, "").replace(/^0+/, "").slice(0, MAX_LEAL_DIGITS))}
                  className="serif"
                  style={{ fontSize: 26 }}
                  data-testid="leal-points"
                />
              </Glass>
              {lealPoints > 0 ? (
                <div style={{ fontSize: 13, color: "var(--roast)", margin: "6px 4px 0" }} data-testid="leal-preview">
                  {copy.ledger.migrated(lealPoints, lealToPoints(lealPoints))}
                </div>
              ) : null}
              <div style={{ fontSize: 13, color: "var(--smoke)", marginTop: 10, lineHeight: 1.4 }} data-testid="leal-soon">{words.lealSoon}</div>
            </Glass>
          </section>
        ) : null}

        {account ? (
          <Group title={words.privacy} testId="settings-privacy">
            <Row
              icon="download"
              title={words.download}
              detail={working === "download" ? words.downloading : words.downloadShort}
              onClick={() => void onDownload()}
              disabled={working !== null}
              opens={false}
              testId="download-data"
            />
            {config.policy ? <Row icon="doc" title={words.policy} href={config.policy.dataPolicyUrl} testId="settings-policy" /> : null}
          </Group>
        ) : null}

        {account ? (
          <Group foot={words.signOutHint}>
            <Row icon="exit" roast title={working === "signout" ? words.signingOut : words.signOut} onClick={() => void onSignOut()} disabled={working !== null} opens={false} testId="sign-out" />
          </Group>
        ) : null}

        <div style={{ fontSize: 12, color: "rgba(106,106,106,0.85)", marginTop: 30, textAlign: "center", lineHeight: 1.5 }} data-testid="settings-version">
          {words.version}
          {CLIENT_VERSION > 0 ? <div>{words.build(CLIENT_VERSION)}</div> : null}
        </div>
      </div>

      <ContactSheet
        open={contactKind !== null}
        onClose={() => setContactKind(null)}
        {...(contactKind ? { only: contactKind } : {})}
        // 29-Dec: the phone is the door of every account: it can be changed (with a code to the new one), never removed
        {...(account && contactKind ? { current: contactOf(account.contacts, contactKind), ...(contactKind === "phone" ? {} : { onRemove: onRemoveContact }), removing: saving } : {})}
      />
      <ProfileDetailsSheet open={profileOpen} onClose={() => setProfileOpen(false)} />
      <Sheet open={aboutOpen} onClose={() => setAboutOpen(false)} kicker={words.yourAccount} title={words.aboutYou}>
        <AboutYou
          flagOn={profileOn}
          busy={working === "erase" || working === "decline" ? working : null}
          onAnswer={() => {
            setAboutOpen(false);
            setProfileOpen(true);
          }}
          onDecline={() => void onProfile("decline")}
          onErase={() => void onProfile("erase")}
        />
      </Sheet>
      <PermissionsInfoSheet open={infoOpen} onClose={() => setInfoOpen(false)} />
      <ChoiceSheet open={choice === "lang"} onClose={() => setChoice(null)} kicker={words.preferences} title={copy.market.language} options={languages} value={lang} onChange={(value) => setLang(value as "es" | "en")} testId="lang" />
      <ChoiceSheet
        open={choice === "market"}
        onClose={() => setChoice(null)}
        kicker={words.preferences}
        title={copy.market.country}
        options={countries}
        value={market.id}
        onChange={(value) => setMarket(value as MarketId)}
        testId="market"
        {...(!market.live ? { note: copy.market.soon } : {})}
      />
      <ChoiceSheet open={choice === "city"} onClose={() => setChoice(null)} kicker={words.preferences} title={words.city} options={cities} value={catalog.city.id} onChange={(value) => setCity(value as CityId)} testId="city" />
    </Screen>
  );
}

/** The four permissions in full: the same sentences the member accepted when signing up. */
function PermissionsInfoSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const copy = useCopy();
  const config = useConfig();
  const full: Record<OptionalConsentPurpose, string> = {
    personalisation: copy.auth.personalisation,
    marketing_whatsapp: copy.legal.whatsapp,
    marketing_email: copy.legal.marketing,
    marketing_sms: copy.legal.sms,
  };
  return (
    <Sheet open={open} onClose={onClose} kicker={copy.settings.alerts} title={copy.settings.permissionsSheet}>
      <div data-testid="permissions-info-sheet">
        <div style={{ display: "flex", flexDirection: "column", gap: 14, marginTop: 2 }}>
          {PERMISSIONS.map((purpose) => (
            <div key={purpose}>
              <div style={{ fontWeight: 500, fontSize: 15 }}>{copy.settings.permission[purpose]}</div>
              <div style={{ fontSize: 14, color: "var(--smoke)", lineHeight: 1.45, marginTop: 2 }}>{full[purpose]}</div>
            </div>
          ))}
        </div>
        <div style={{ fontSize: 13, color: "var(--smoke)", lineHeight: 1.45, marginTop: 18, paddingTop: 14, borderTop: "1px solid var(--line)" }}>{copy.legal.permissionsNote}</div>
        {config.policy ? (
          <a href={config.policy.dataPolicyUrl} target="_blank" rel="noreferrer" style={{ display: "inline-flex", alignItems: "center", minHeight: 44, color: "var(--roast)", fontSize: 14, fontWeight: 500 }} data-testid="permissions-policy-link">
            {copy.legal.policy}
          </a>
        ) : null}
      </div>
    </Sheet>
  );
}

/** "Sobre ti": the answers and when they were saved, a way to change them, to say no, and to erase them. */
function AboutYou({ flagOn, busy, onAnswer, onDecline, onErase }: { flagOn: boolean; busy: "erase" | "decline" | null; onAnswer: () => void; onDecline: () => void; onErase: () => void }) {
  const copy = useCopy();
  const { date } = useLocale();
  const { account } = useAccount();
  const view = account?.profileDetails ?? null;
  const state = profileState(view);
  const words = copy.profileDetails;
  const shown = (value: string | null) => value ?? words.preferNot;
  const quiet = { color: "var(--roast)", fontSize: 15, fontWeight: 500, minHeight: 44 } as const;

  return (
    <div data-testid="about-you" data-state={state}>
      <div style={{ fontSize: 14, color: "var(--smoke)", lineHeight: 1.45 }}>{words.sectionNote}</div>
      <Glass flat className="settings-group" style={{ marginTop: 14 }}>
        {state === "answered" && view ? (
          <>
            <div className="settings-row plain" style={{ paddingLeft: 18 }}>
              <span className="grow settings-title">{words.gender}</span>
              <span className="settings-value" style={{ color: "var(--ink)" }} data-testid="about-you-gender">{shown(view.gender ? words.genders[view.gender] : null)}</span>
            </div>
            <div className="settings-row plain" style={{ paddingLeft: 18 }}>
              <span className="grow settings-title">{words.birthYear}</span>
              <span className="settings-value" style={{ color: "var(--ink)" }} data-testid="about-you-year">{shown(view.birthYear !== null ? String(view.birthYear) : null)}</span>
            </div>
          </>
        ) : (
          <div className="settings-row plain" style={{ paddingLeft: 18 }} data-testid="about-you-status">
            <span className="grow settings-title" style={{ fontWeight: 400, fontSize: 15 }}>{state === "declined" ? words.declinedState : words.notAnswered}</span>
          </div>
        )}
      </Glass>
      {state === "answered" && view?.consent.granted && view.consent.at ? (
        <div className="settings-foot" data-testid="about-you-saved">{copy.settings.savedAt(date(view.consent.at))}</div>
      ) : null}
      <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 16 }}>
        {flagOn ? (
          <Press className="ink-button" onClick={onAnswer} disabled={busy !== null} data-testid="about-you-answer">
            {state === "answered" ? words.change : words.answer}
          </Press>
        ) : null}
        {flagOn && state === "open" ? (
          <Press quiet onClick={onDecline} disabled={busy !== null} style={quiet} data-testid="about-you-decline">
            {words.preferNot}
          </Press>
        ) : null}
        {state === "answered" ? (
          <Press quiet onClick={onErase} disabled={busy !== null} style={quiet} data-testid="about-you-erase">
            {busy === "erase" ? words.erasing : words.erase}
          </Press>
        ) : null}
      </div>
    </div>
  );
}
