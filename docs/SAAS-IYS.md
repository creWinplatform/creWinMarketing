# İYS in the send flow (30 October 2026)

**Status (2 November 2026): switched off.** With `NEXT_PUBLIC_IYS_ENABLED` unset (`iysEnabled()` in `lib/platform/iys-types.ts`):
- every project, Crewin included, behaves as if it declared no İYS duty: no gate, no send block, no queueing, no worker calls to İYS, no team alerts;
- the settings tab, the consent-source selects, the review check and the job-guide step are hidden, and `/api/platform/iys` answers 404;
- records already stored stay in their tables.

Setting it to `1` and restarting turns everything below back on (a production build needs a rebuild, since the value is inlined in the browser bundle).

İYS (İleti Yönetim Sistemi) is Turkey's register of commercial-message consents. Ryzevo checks it inside the email pilot and WhatsApp send flows of standard projects, so no live commercial message reaches a recipient in Turkey without a consent İYS confirms. New consents and opt-outs are reported to İYS within three business days.

## Decisions
- **Duty:** İYS is mandatory for a project that declares "we send commercial messages to recipients in Turkey". Without a declaration, live email and WhatsApp stay closed; rehearsals work. A "no" is recorded with who and when.
- **Scope:** Ryzevo projects, and Crewin's own WhatsApp and email senders. Crewin declares and connects on its own project. Its WhatsApp gate applies to Turkish (+90) numbers; its email gate asks for a consent from recipients whose nationality is TR or unknown and starts in measure mode, and it registers the companies of its company campaigns (`docs/CREWIN-WHATSAPP-CONSENT.md`).
- **Recipients:** treated as individuals (BIREYSEL). The merchant (tacir/esnaf) exemption is off unless the project turns it on (schema 77, below).
- **Channels:** email is EPOSTA; WhatsApp is MESAJ.
- **Deadline:** three business days (`iysDueAt`).
  - Skipped: weekends and Turkey's full-day official holidays (`TR_FIXED_HOLIDAYS`, `TR_RELIGIOUS_HOLIDAYS`).
  - Half days (eves, 28 October) count as business days.
  - Religious holidays count only for years whose Diyanet calendar is published (2026 and 2027 for now; add a year when it is out). A year without them skips only the fixed holidays.
  - So the deadline is never later than the legal one.
- **Legal confirmation:** the owner confirms with a legal adviser that WhatsApp counts as MESAJ, the deadline rule, and the exemptions below.

## How it works
- **Declaration and connection** (Project settings → Sending consents (İYS), `components/platform/IysPanel.tsx`, `GET/POST /api/platform/iys`):
  - The declaration and the connection need `connections.manage`.
  - The connection takes the İYS API user (username, password), İYS code, brand code and environment (live or sandbox).
  - The user is checked at connect time: a token is requested (password grant) and the brand must be one of the account's brands.
  - Credentials are stored in the encrypted connection envelope (provider `iys`) and never returned.
- **Statuses** (`platform_iys_recipients`): what İYS reported per recipient and channel (ONAY / RET), where it came from (query, change feed or our own upload) and when.
  - The keys are the same ones the email store (`emailIdentity(...,'email',[email])`) and the WhatsApp store (`phone_hash`) use. Addresses are stored encrypted.
- **Reporting queue** (`platform_iys_outbox`):
  - **Queued as a consent (ONAY):**
    - email consent reviews (`EmailRecipients.review`), which then need "How was consent obtained?" (an İYS `HS_*` source);
    - WhatsApp contacts added with consent, which need the same.
    - A consent older than three business days is not queued; İYS should already hold it, so its status is queried instead.
  - **Queued as an opt-out (RET):**
    - a consent withdrawal;
    - a Ryzevo unsubscribe link (`processRyzevoUnsubscribe` + `queueIysUnsubscribe`; the address is found in the mapped source);
    - an opt-out reported by the product webhook;
    - a WhatsApp opt-out or STOP reply.
    - An opt-out blocks sending at once, before İYS is told.
  - **Unresolved:** when the address cannot be found, the item is marked failed for a person to report.
- **Worker** (`deliverIysOutbox`, `pullIysChanges`):
  - Uploads up to 10 due items per tick. An İYS rejection is final; other failures retry up to 3 times.
  - Reads İYS's change feed every 30 minutes per project, so rejections made on İYS's side apply.
- **Status query:** the "Check recipients in İYS" button queries the email pilot allowlist (addresses found in mapped records) and the WhatsApp contacts: at most 50 per run, oldest first.

## The gate
`iysGate(db, scope, channel, key)` runs right before each live send: `EmailPilotQueue.liveReason` for `email.pilot_send`, and the claim step of `ProjectWhatsApp.process`.

| Reason | When |
|---|---|
| `iys_scope_missing` | no declaration |
| `iys_not_connected` | declared Turkey, no connection |
| `iys_no_consent` | no ONAY known for the recipient |
| `iys_rejected` | RET (ours or İYS's) |
| `iys_stale` | the status is older than 24 hours and the change feed has not been read successfully in 24 hours |

- **Before queueing:** a live pilot or WhatsApp batch is refused without a declaration, or without a connection for Turkey (`iysSendBlock`). The campaign review shows an "İYS declaration and connection" check before approval.
- **Not gated:**
  - rehearsals (nothing is sent);
  - inbox replies to conversations the customer started (24-hour window).

## Also in this change
- **WhatsApp:** removing a contact that had opted out keeps a hashed suppression (`platform_whatsapp_suppressions`). The number comes back only with a consent dated after the opt-out.
- **Team alerts:**
  - `iys_deadline`: items due within a day, overdue, or failed;
  - `iys_sync`: the change feed has not been read for 6 hours.
- **Job guide:** the email job has "Declare sending consents (IYS)". The go-live checklist item points to the panel.
- **Schema 67:** `platform_iys_settings`, `platform_iys_recipients`, `platform_iys_outbox`, `platform_whatsapp_suppressions`. The recovery contracts cover both encrypted recipient columns.

## Merchant exemption (schema 77, 5 November 2026)

Commercial messages to merchants and tradespeople (tacir/esnaf) need no prior consent. The recipient can still reject through İYS.

**Turning it on**

- The exemption is the project's statement. It is turned on with an explicit acknowledgement by a connection manager (`setMerchantExemption`).
- Who turned it on and when is kept (`platform_iys_settings.merchant_*`). Turning it off makes marked recipients need a consent again.

**Marking recipients**

- Recipient or connection managers mark email addresses or phones as merchants, with an evidence note such as a trade name or tax number (`addMerchants`, `removeMerchant`).
- Marking needs the exemption on.
- The list is stored in `platform_iys_merchants`, encrypted and masked, with at most 20,000 per project (2,000 until 27 December 2026).

**The gate for a marked recipient**

| Situation | Result |
|---|---|
| İYS holds a RET | `iys_rejected` |
| The address is in İYS's register, and the check (or the change feed) is less than 24 hours old | sent, without needing a consent |
| Checked, but İYS has no record of it | `iys_unregistered` |
| Never checked | `iys_stale` |

**İYS calls**

- The status query uses `recipientType: TACIR` for marked recipients. The check time is stored even when İYS has no record.
- An address without a record is registered (next section).
- Their opt-outs are queued with `recipient_type = TACIR` and uploaded as such.
- Everyone else stays BIREYSEL.

**Panel:** Project settings → Sending consents (İYS) → "Merchant recipients".

**Legal confirmation:** which recipients count as merchants, and that a rejection check is enough for them, must be confirmed with a legal adviser before turning the exemption on.

## Registering merchants before the first message (27 December 2026)

The regulation on commercial electronic messages (Art. 6/6) asks for two steps before a message to a merchant, although no consent is needed: the sender records the address in İYS, then checks there whether the recipient has rejected. Until 27 December 2026 Ryzevo only did the second. İYS says the same in its questions and answers (`https://iys.org.tr/iys/sss`, service providers and API support): merchants must be reported before the message, their first record needs no source and no date, and the three-business-day rule does not apply to it.

**When an address is registered**

| Channel | When |
|---|---|
| Sales emails to companies in Türkiye, or without a known country | right before the first email, after the other checks; an approval alone, or an email that still waits, registers nobody |
| Crewin's company and prospect campaigns: companies in Türkiye, or without a country in the list | when the campaign starts, before its first email (`lib/crewin-iys-email.ts`) |
| Marked merchants of email pilots and WhatsApp | when the team presses "Check recipients in IYS"; until then the gate answers `iys_unregistered` |

**What is sent** (`checkMerchant` in `lib/platform/iys.ts`): `POST .../consents` with the recipient, the channel, `status: ONAY` and `recipientType: TACIR`. There is no source and no date: İYS asks for them only when a consent was given, and here none was.

**Rules**

- İYS is asked first, in the same step. An ONAY sent over a rejection would replace it, so an address is registered only after a clear "no record": a plain 404, a 204 or an empty answer. Any other answer holds the message (`iys`), and nobody is registered.
- An address that opted out in Ryzevo is never registered.
- When İYS refuses the registration (for example H525, the subscription's consent limit), the email waits with its own reason (`iys_register`) and is tried again every hour.
- İYS keeps individuals and merchants apart, and so does Ryzevo: a registration is no consent of an individual. Turning the exemption off or removing the mark forgets it here, and an ONAY from the change feed counts only for the matching kind. A rejection counts for both.
- After connecting an İYS account (also from the sandbox to the live one), every merchant is looked up again and registered there when needed.
- `H174` (İYS already holds this status) counts as done. `H175` for an opt-out (İYS has no record to reject) needs no report: the opt-out holds in Ryzevo.
- Each registration is written to the audit log (`iys.merchant.register`).
- A campaign shares one İYS sign-in (`iysClient`) and sends at most 8 requests a second. İYS allows 10 a second, 1,000 status queries and 100 sign-ins an hour per IP address.

**Panel:** the merchant list shows "registered in IYS", "rejected in IYS" or "no record in IYS" for each address.

**Not checked with a real İYS account.** Try it in the sandbox before switching İYS on, above all what the status query answers for an address without a record: İYS's documentation does not say. If it is anything but a 404, a 204 or an empty answer, sales emails wait instead of going unregistered, and `IysClient.status` needs that answer added.

Tests: `test/platform-iys-merchants.test.cjs`.

## Sales emails: the company's country decides (26 December 2026)

İYS is Turkey's register, so the sales assistant asks it only about companies in Türkiye. Campaigns, email pilots and WhatsApp are unchanged.

| Country on the company's card | İYS |
|---|---|
| Türkiye | declaration, connection and merchant exemption needed; the address is registered before the first email and the rejection check runs before every email |
| missing or not recognised | the same as Türkiye |
| any other country | not needed: the address is not marked as a merchant or registered, and İYS is not asked |

- The country is read again before every email, so correcting a card changes the next one. `lib/platform/country-code.ts` turns the hand-written country into a code (`inTurkiye`).
- A project that declared "we send nothing to recipients in Turkey" can write to companies abroad. An email to a company in Türkiye, or without a known country, is refused with a message that says to write the country or update the declaration (`declared_none`).
- The settings card and the job guide look at all approved companies (`projectOutreachIysState`): when all of them are abroad, there is nothing to set up.
- The same for every country: approval by a teammate, the one-click opt-out link, blocked addresses and the never-contact list. Only opt-outs of companies in Türkiye are queued for İYS.

The country also decides the default language of what the company reads: Turkish in Türkiye, English abroad, the project's language when the country is not known (`lib/platform/prospect-language.ts`). The team can pick another language for each draft and proposal. Tasks, notes and summaries for the team stay in the project's language.

Tests: `test/platform-prospect-language.test.cjs`.

### Sending hours and WhatsApp links follow the country too

**Sending hours.** Sales emails go on weekdays 9–18 in the time of the company's country (`lib/platform/country-time-zone.ts`): the first email, the follow-ups and every retry. Türkiye, and a country that is missing or not recognised, keep the project's time zone. The country is read again before every email.

The card does not say which city a company is in, so in wide countries an email goes only while it is 9–18 at both ends of where most companies are:

| Country | Both ends | Opening |
|---|---|---|
| USA | New York, Los Angeles | 12–18 in New York |
| Canada | Toronto, Vancouver | 11 or 12 to 18 in Toronto |
| Mexico | Mexico City, Tijuana | 10 or 11 to 18 in Mexico City |
| Brazil | São Paulo, Manaus | 10–18 in São Paulo |
| Australia | Sydney, Perth | 11 or 12 to 18 in Sydney |
| Russia | Moscow, Novosibirsk | 9–14 in Moscow |
| Indonesia | Jakarta, Makassar | 9–17 in Jakarta |
| DR Congo | Kinshasa, Lubumbashi | 9–17 in Kinshasa |

Every other country uses the one zone most of its companies are in. "Weekdays" is Monday to Friday everywhere, also where the weekend is Friday and Saturday; public holidays are not known.

**WhatsApp links** (`lib/platform/whatsapp-number.ts`). In Türkiye and without a known country, 90 goes in front of a local number. Abroad, a number that starts with `+` or `00` is used as it is, and a local one is completed only when the country's way of writing numbers leaves one reading (`030…` in Germany, ten digits in the USA). Any other number is shown without a link.

Tests: `test/platform-prospect-abroad.test.cjs`.

## Access to İYS's API: usually through an authorised integrator (checked 27 December 2026)

The software alone is not enough. Its requests go straight to İYS's own API (`api.iys.org.tr`), and İYS opens that API to few companies:

| Rule | Source |
|---|---|
| A company may record consents and rejections itself or through an integrator; nobody without the ministry's authorisation may do it for others | Communiqué on İYS integrators, Art. 4 and 7 (`https://www.resmigazete.gov.tr/eskiler/2024/09/20240918-6.htm`) |
| A company may connect its own systems to İYS, under a contract | the same, Art. 14 |
| With fewer than 250,000 addresses, a company reaches the integration (API) services only through an integrator it authorises in İYS; above that it contacts İYS | `https://iys.org.tr/hizmet-saglayici/kurumsal-hizmetler` |
| Adding, changing and looking up records by hand on İYS's website is free, without a limit on addresses | the same page |

What this means here:

- **Before switching İYS on, choose the way in.** Either İYS gives the company its own API user, or an integrator from İYS's list (`https://iys.org.tr/is-ortaklari`) does the exchange. Then `lib/platform/iys-client.ts` has to speak that integrator's API: not built, and each integrator has its own.
- **What stays the same:** the declaration, the registration before the first message, the rejection check, the gate and the queue do not depend on which way is used. Only `IysClient` (sign-in, status, register, change feed) is replaced.
- **Ryzevo for its customers:** registering the recipients of other companies may count as an integrator's service, which needs the ministry's authorisation. Ask a legal adviser and İYS before offering it; working through an authorised integrator avoids the question.
- **The company itself** needs an İYS membership and its brand in İYS in every case.

## Open points
- **API details:** the paths, fields and error codes were compared with İYS's own documentation (`https://apidocs.iys.org.tr`, version 3.2.4 of 9 November 2026) on 27 December 2026:
  - `POST /oauth2/token`;
  - `GET /sps/{iysCode}/brands`;
  - `POST /sps/{iysCode}/brands/{brandCode}/consents`;
  - `POST .../consents/status`;
  - `GET .../consents/changes?after=`.
  - The live server allows, per IP address, 10 requests a second, 1,000 status queries an hour and 100 sign-ins an hour. Each look-up for a sales email signs in once; a Crewin company campaign signs in once in all.
  - Still to try in the sandbox before going live: the answer for an address without a record (above) and the paging of the change feed.
- **Not built yet:**
  - SMS;
  - religious holidays for 2028 onwards (add them to `TR_RELIGIOUS_HOLIDAYS` when Diyanet publishes the dates);
  - Reporting Crewin's sign-up email consents (ONAY) and backend opt-outs (RET): the panel's queue will report them once the backend exposes consent changes (`docs/CREWIN-BACKEND-IYS.md`).
  - a connection through an authorised integrator (above);
  - Crewin campaigns to individuals sent by the backend's own Dispatch are not measured. In enforce mode the panel sends individual audiences itself, through the gate, until the backend applies the same rule. Company campaigns are covered (`docs/CREWIN-WHATSAPP-CONSENT.md`).
  - Turkish recipients only: Crewin applies its gates to +90 numbers and to TR or unknown nationalities; Ryzevo projects still apply them to every recipient of a campaign, a pilot or a WhatsApp message (sales emails follow the company's country, above).

## Tests
`test/platform-iys.test.cjs` uses a fake İYS transport, with no network. It covers:
- the declaration gate, viewer and Crewin access;
- connect and verify, with no password in views or storage;
- queueing, the 3-business-day rule (official holidays included), the upload body (BIREYSEL, İYS date format) and freshness;
- the merchant exemption: opt-in, marking, the TACIR status query, registration and opt-out upload, the gate and turning it off;
- opt-outs from withdrawal, unsubscribe (resolved and unresolved) and the change feed;
- the email pilot refusal and the review check;
- the WhatsApp source requirement, opt-out, suppression after removal and shared keys;
- bounded queries, business-day deadlines and final İYS rejections;
- the team alert.

Shared fixtures (`email-pilot-fixture.cjs`, the WhatsApp test setup) declare "no İYS duty" so the existing live-send tests keep their meaning.
