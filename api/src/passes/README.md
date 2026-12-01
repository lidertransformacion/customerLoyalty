# Passes: the member's card in Apple Wallet and Google Wallet (schema 10)

The member's Brújula card as an Apple Wallet pass (`storeCard`) and a Google Wallet loyalty card:
the card (Café, Plata, Oro, Negra), the name, the cerezas, the seals (`n/10`, the collection the
app shows) and a QR. No NFC, no payments.

| File | What |
|---|---|
| `cardcode.ts` | the card code (`BRJ1.`) and each Apple pass's `authenticationToken` |
| `store.ts` | the card's row (`wallet_passes`), `revokeCardCode`, what a pass shows (`passContent`) |
| `look.ts` | words (`copy.walletPass` in `src/i18n/strings.ts`) and colours per card |
| `apple.ts` | the signed `.pkpass` (`passkit-generator`, MIT) from `apple-model/` |
| `apns.ts` | the push that tells an iPhone to fetch the pass again (HTTP/2, the pass certificate) |
| `google.ts` | LoyaltyClass / LoyaltyObject, the «Save to Google Wallet» JWT, the PATCH client |
| `updater.ts` | the worker that sends Apple pushes and Google PATCHes after a change is committed |
| `index.ts` | `createPassService(env)`: what is configured, used by `modules/passes` and the counter |
| `apple-model/` | `pass.json` template (no secret, no member data) and the images |

Routes (contract: `passes.*` in `src/contract/api.ts`): `GET /me/passes`, `GET /me/passes/apple`
(binary `.pkpass`), `GET /me/passes/google` (`{ url }`), and Apple's pass web service under
`/api/v1/passes/apple/v1/…` (register, unregister, serials since, latest pass, log).

## The card code (the QR on the pass)

`BRJ1.<serial>.<version>.<mac>`, upper-case base32 and digits (QR alphanumeric mode, survives a
keyboard-wedge scanner):

- `serial`: 16 random base32 characters (80 bits), made the first time the member asks for a pass
  (`wallet_passes.serial`). It is also the Apple `serialNumber` and the Google object id
  (`<issuerId>.<serial>`). It carries **no cédula and no member id**.
- `version`: `wallet_passes.code_version`, starts at 1 and only goes up (a trigger refuses less).
- `mac`: HMAC-SHA256 of `BRJ1.<serial>.<version>` with a key derived from
  `WALLET_CARD_CODE_SECRET`, base32, 16 characters (80 bits).

**At the counter it only identifies and earns.** `POST /counter/members/resolve` accepts it as
`token`: `identifiedBy: "qr"`, a memberRef, a purchase earns (audit `card: true`). With
`purpose: "redeem"` it is `403 card_code_not_for_redeem`: a static code never mints a presenceRef,
so a screenshot of a pass can never spend. An altered code, a code of a card that does not exist,
or an old version is `400 token_invalid`; with the `wallet_passes` flag off, `403 feature_off`.
The app's rotating QR (`LBT1.`) is unchanged and is still the only way to redeem.

**Revoking.** `revokeCardCode(db, memberId)` bumps the version: every printed code dies at once and
the update worker sends the pass with the new code. A counter password reset does it by itself
(a lost phone takes its pass with it). For a leaked code without a reset, an admin can run
`UPDATE wallet_passes SET code_version = code_version + 1, change_seq = change_seq + 1 WHERE member_id = '…';`
as the owner until a panel button exists.

**Apple's token.** `authenticationToken` = 32 base32 characters of HMAC(serial) under another label
of the same secret: nothing stored, checked in constant time, and it does not change when the code
is revoked (the device must still be able to fetch the new pass).

Changing `WALLET_CARD_CODE_SECRET` invalidates every card code and every Apple token at once
(members then download the pass again): treat it like the other keys.

## Updates (cerezas, seals, card, name, status)

Nothing in a money transaction touches a network. Triggers of migration 0010 add 1 to
`wallet_passes.change_seq` inside the transaction that inserted a `cereza_ledger` row, granted or
revoked a stamp, changed `member_tiers.tier`, or changed the member's name or status (for a member
without a card that is an UPDATE of zero rows). The worker (`updater.ts`, every 15 s inside the API
process, started in `server.ts`) takes the cards whose `change_seq` is ahead of `synced_seq`, stamps
`updated_at` with the database clock (Apple's `passesUpdatedSince` tag, in microseconds), pushes
every registered iPhone (a dead token unregisters the device), PATCHes the Google object, and moves
`synced_seq`. A failed send is retried on the next ticks, 5 times, then dropped until the next
change. Two API tasks may both send the same update: harmless. Logs carry counts only.

A suspended or deleted member's pass is voided (Apple) / `INACTIVE` (Google), without a QR.

## Setup checklist for Libertario

### Apple Wallet

1. **Apple Developer Program as an organization** (99 USD a year), in the name of the company. It
   needs a **D-U-N-S number** for the legal entity (free from Dun & Bradstreet; it can take one to
   two weeks) and someone with authority to sign for it.
2. In Certificates, Identifiers & Profiles → Identifiers → **Pass Type IDs**: register one, e.g.
   `pass.co.libertariocoffee.brujula`. That is `APPLE_PASS_TYPE_ID`. The **Team ID** (10 characters,
   Membership page) is `APPLE_TEAM_ID`.
3. Make a key and a CSR on a trusted Mac: Keychain Access → Certificate Assistant → *Request a
   Certificate From a Certificate Authority* (saved to disk), or
   `openssl req -new -newkey rsa:2048 -keyout pass.key -out pass.csr -subj "/CN=Brujula pass"`.
4. In the Pass Type ID → **Create Certificate**, upload the CSR, download `pass.cer`. Convert:
   `openssl x509 -inform der -in pass.cer -out pass.pem`. The certificate PEM is
   `APPLE_PASS_CERT_PEM`, the key PEM is `APPLE_PASS_KEY_PEM` (and its passphrase, if any,
   `APPLE_PASS_KEY_PASSPHRASE`).
5. Download Apple's **WWDR intermediate, G4** (apple.com/certificateauthority, "Worldwide Developer
   Relations - G4"), convert it to PEM the same way: `APPLE_WWDR_PEM`.
6. **Renewal**: the pass certificate lasts about a year, the WWDR G4 until 2030. Put both dates in
   the calendar with a month of margin. An expired certificate means new passes fail to install
   and updates stop; renewing with the same Pass Type ID keeps every pass working.
7. **Images**: everything in `apple-model/` is a PLACEHOLDER made from `web/public/brand`
   (`icon` 29 pt from the seal, `logo-<card>` 160×32 pt from the wordmark in each card's ink,
   `strip-<card>` 375×144 pt gradients). Design replaces them with the same names and sizes
   (@1x, @2x, @3x where present).
8. The app's button must become Apple's official **«Add to Apple Wallet»** badge (Apple Wallet
   Marketing Guidelines; Spanish: «Agregar a Apple Wallet»), as an SVG in `web/public/`.
9. Apple requires the `webServiceURL` to be **https** for updates: production's `PUBLIC_ORIGIN` is.

### Google Wallet

1. **Google Pay & Wallet Console** (pay.google.com/business/console) with the company's Google
   account: create the **issuer account** (Google Wallet API). Its **Issuer ID** (digits) is
   `GOOGLE_WALLET_ISSUER_ID`. It asks for a **business profile** (legal name, address, contact).
2. In Google Cloud (a project of the company): enable the **Google Wallet API**, create a
   **service account**, create a **JSON key** for it. The JSON (or the path of its file) is
   `GOOGLE_WALLET_SA_KEY_JSON`.
3. In the Wallet Console → Users, **invite the service account's email as Developer** (without
   this every call is 403).
4. The issuer starts in **demo mode**: only the console's test users can save a card. Test with
   them, then **«Request publishing access»** in the console (Google reviews the classes; the
   program logo must be the real one, see below).
5. The classes (`<issuerId>.brujula_cafe`, `_plata`, `_oro`, `_negra`) travel inside the save link
   and are created the first time someone saves a card of that tier. The program logo is
   `<PUBLIC_ORIGIN>/brand/sello-oficial.png` (a PLACEHOLDER; it must be reachable by Google, so it
   only works on the public origin). If the link ever grows too long for some Android browsers,
   insert the classes once through the API (`allLoyaltyClasses` in `google.ts`) and drop them from
   the JWT.
6. Verify in demo mode that a PATCH can move an object to another class (a card that goes up from
   Café to Plata changes `classId`); if Google refuses it, keep one class and show the card in the
   text modules only.
7. The app's button must become Google's official **«Add to Google Wallet»** badge (Google Wallet
   brand guidelines; Spanish: «Agregar a Google Wallet»), as an SVG in `web/public/`.
8. Rotating barcodes (`rotatingBarcode`, TOTP) are a later option: they would let the Google card
   redeem too. For now the code is static and identifies/earns only.

### Turning it on

1. Put `WALLET_CARD_CODE_SECRET` (32+ characters, new and different from the other keys) and the
   Apple and/or Google values in Secrets Manager (`api/.env` locally; see `.env.example`). The API
   checks their shape at boot and refuses to start with half a configuration.
2. Deploy (Santiago runs `infra/deploy.sh`). Migration 0010 seeds the `wallet_passes` flag **off**.
3. Admin panel → Gestión → Interruptores → «Tarjeta en Apple y Google Wallet» → on. `GET /me/passes`
   then says which wallet is available and the app's buttons stop saying «Próximamente».
4. The counter (barra) must also let `BRJ1.` codes through its scanner (camera and keyboard wedge
   accept only `LBT1.` today: `web/src/staff/barra/core/{camera,wedge,query}.ts`). The API already
   accepts them.

Until the official badges are in `web/public/`, the app's two buttons are placeholders and must not
be shown to the public with the flag on.

## Tests

`api/test/passes/`: the card code; `passes.get` by configuration and flag; the `.pkpass` as a zip
(pass.json, images, manifest SHA-1s, a PKCS#7 signature with the pass certificate) per card; the
Google JWT's claims and its RS256 signature; Apple's web service (401, 201/200, serials since, 304,
unregister, log); the counter (identify and earn with `BRJ1.`, redeem refused, altered or revoked
code refused, `LBT1.` unchanged); the update queue and the worker with fake senders. Certificates
and keys are made in memory at test time (`test/helpers/passes.ts`); nothing reaches Apple or
Google, and no key is committed.
