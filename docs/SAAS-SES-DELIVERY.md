# Phase 3C2b - Amazon SES controlled pilot

## Release boundary

Implemented inside the existing Next.js modular monolith. Existing campaign,
consent, connection, suppression, unsubscribe and job services are reused.
Crewin's adapters and credentials are unchanged. This is a bounded standard-
project pilot, not bulk marketing or a production launch. Sending defaults OFF.
No actual email was sent during development; unit transports/provider replies
and browser QA credentials are disposable fixtures, not live provider evidence.

## Operator setup

1. Save a customer-project SES SMTP connection for the chosen region (465 TLS or
   587 STARTTLS), then select it in Sender & pilot. Do not copy Crewin credentials.
2. Verify the sending domain and Easy DKIM in SES. Complete Ryzevo's separate DNS
   TXT ownership challenge. If custom MAIL FROM is configured it must succeed in
   SES. Provider-managed MAIL FROM is supported, but is not receiver SPF evidence.
3. Create a project-specific configuration set with an enabled SNS destination
   covering DELIVERY, BOUNCE and COMPLAINT. Use a distinct topic/project in the
   same AWS sending account and commercial region. Historical topic ownership
   cannot move projects.
4. In SES settings enter configuration-set name, topic ARN and a permanent AWS
   access-key pair matching the selected SMTP account. Access-key ID must equal
   SMTP username; AWS's regional SMTP-password derivation must match the saved
   password. Unrelated IAM keys and temporary STS keys are rejected. Keys use the
   existing project-bound encrypted envelope and never appear in responses.
5. Required IAM actions on that principal: `ses:SendRawEmail` for the authorized
   sender, `ses:GetEmailIdentity`, `ses:GetAccount`, and
   `ses:GetConfigurationSetEventDestinations`. For sales emails also
   `sns:Publish` on the project's topic (`"Resource"`: the topic ARN from step 3),
   so that Ryzevo can publish the check message of step 7 itself later on. Without
   it everything else works, but after 24 hours without a notification (every
   weekend) a person has to publish it. Restrict resources where supported;
   account-level reads need the appropriate account scope. The app never creates
   IAM grants, identities, subscriptions or DNS records automatically.
6. Deploy behind public HTTPS and set `PLATFORM_PUBLIC_ORIGIN` to the actual
   Ryzevo origin. Copy the scoped feedback URL from the panel. Create and confirm
   the SNS HTTPS subscription in AWS with raw-message delivery disabled. Ryzevo
   never visits SubscribeURL or auto-confirms a subscription.
7. Publish `{"eventType":"RyzevoFeedbackCheck"}` through that SNS topic. AWS wraps
   and signs it. Only a genuine signed notification records endpoint evidence;
   posting unsigned JSON cannot open the gate.
8. Check SES from the panel. Identity, Easy DKIM, sending health and the exact
   configuration-set event destination must pass. SES evidence expires after an
   hour; signed feedback evidence after 24 hours. DNS/SMTP have independent
   lifetimes. AWS still enforces sandbox destination-identity restrictions.
9. Only after operator approval set `PLATFORM_EMAIL_PILOT_SEND_ENABLED=1` and
   restart the deployment. Do not enable it just to make local status green.
   Review consent, suppression and the pilot allowlist. An owner/admin must
   approve current content and separately acknowledge the real pilot.

## Existing queue and API

Migration 18 preserves migration-17 rehearsal jobs and encrypted snapshots. It
adds SES settings, historical topic bindings, signed-receipt deduplication,
encrypted prepared MIME and unique submission reservations. `platform_jobs`
uses `email.pilot_send` beside `email.rehearsal`, not a second worker subsystem.

- `/api/platform/ses`: authenticated GET; POST `action:save` or `action:verify`.
  Standard-project connection/recipient managers only. Fixed AWS SDK read commands,
  exact saved credentials, one attempt and bounded timeout; no global AWS fallback.
- GET `/api/platform/email-pilots?campaignId=...&mode=send`: scoped actual history.
  Omit mode for existing rehearsal history.
- POST `action:enqueue_send`: campaignId, expectedDigest, expectedReviewId,
  idempotencyKey, acknowledged, sendAcknowledged. Client mode/proof/scope cannot
  grant authority; existing `enqueue` remains no-send.
- POST `action:run_send`: id; one recipient per call. The existing private cron
  worker handles the same job type. POST `action:cancel` cancels untouched rows;
  already handed to SMTP means uncertain, not falsely unsent.
- Public `/api/platform/email-feedback/{connectionId}` accepts bounded SNS
  envelopes. Persisted connection/topic bindings determine project ownership.

Every submit rechecks source freshness, exact content approval, initiator/manual-
runner roles, consent, unsubscribe/suppression, allowlist, SMTP/DNS, SES proof,
configuration revision and deployment flag. Checks run again after network setup
immediately before reserving the single SMTP attempt.

## Limits and semantics

- 1-5 deterministic allowlisted recipients/pilot; one active actual job/project.
- At most 20 reserved actual recipients/project/UTC day; once/contact/day and
  once/campaign-content-contact. A new idempotency key or cancellation does not
  recycle reservations. Conservative reservations require deliberate review.
- Existing shared queue quota: 20 new pilot jobs/project/day, 500 retained jobs;
  rehearsal and actual modes share it. SES checks: 20/day.
- One recipient/claim, 60-second fenced lease, 18-second SMTP deadline, 2-second
  minimum gap, at most seven claims for a five-recipient job.
- `accepted` means SES acknowledged SMTP, not delivery. `delivered` requires a
  signed Delivery event and means recipient-server acceptance, not inbox/read.
  Queue `completed` means all submission attempts were processed.
- Ambiguous SMTP or expired in-flight lease is not retried automatically; the
  rest stops. SMTP Message-ID is not an exactly-once guarantee.
- Permanent bounce/complaint blocks the project address and source identity,
  cancels unsent rows and cannot be downgraded by Delivery. Earlier-send feedback
  still works after credential rotation or manager revocation.
- Signature, fixed certificate host/public-IP pin, TLS, certificate size/expiry,
  timestamp, topic/account, random attempt, recipient HMAC and provider message ID
  are validated. Raw SNS bodies and SMTP responses are not persisted/returned.

## Sales emails: checks that renew themselves

A sales email often leaves long after a person last pressed a check: a follow-up
days later, or a first email abroad that waits for the company's business hours.
While such an approved email is due, the worker repeats the checks that ran out
(`lib/platform/sender-checks.ts`). What the checks ask and how long they last did
not change; pilots and campaigns still need the buttons.

**Approving a new email.** A person can approve a sales email although the checks
ran out (`SENDER_RENEWS`: `stale`, `feedback`, `feedback_waiting`, `limit`).
The approval itself looks nothing up: the email waits as `sender_check`, and the
worker renews and sends it like any other approved email. With `limit` it goes
after the renewal continues the next day. A first check, changed settings, a check
that failed, an expired DNS value, a lost right or a missing `sns:Publish` still
refuse the approval, and the panel says what to do.

| Check | Lasts | Renewed for a due sales email |
| --- | --- | --- |
| Domain TXT record | 24 hours | yes |
| Amazon SES identity, DKIM, account, events | 1 hour | yes |
| SMTP login | 1 hour | yes |
| The DNS value | 7 days to be found for the first time; then for as long as the checks find it | nothing to renew |
| Signed SNS notification | 24 hours | yes: every signed notification refreshes it, and when none came, Ryzevo publishes `RyzevoFeedbackCheck` to the project's topic |

**The signed notification.** Sales emails go on weekdays only, so from Friday
evening to Monday morning no delivery notification comes and the proof runs out.
When an approved email is due and the other checks are fine, Ryzevo publishes
`{"eventType":"RyzevoFeedbackCheck"}` to the project's own topic with the
project's own key (`lib/platform/sns-publish.ts`: one signed request, no email).
Publishing proves nothing by itself: the email goes only after AWS's signed
notification has come back to the feedback URL, usually at the next try a minute
later. What can go wrong, and what the panel then says:

- `feedback_denied`: the key lacks `sns:Publish`. The panel names the permission
  and shows the message for publishing by hand. It is tried again every hour, so
  adding the permission in AWS is enough.
- `feedback_unavailable`: AWS did not answer or refused the key or the topic.
- `feedback_lost`: published, but nothing came back within ten minutes. The
  topic's HTTPS subscription is not confirmed or has another address.
- `feedback_first`: no notification has come since the SES settings were saved.
  The first check message is a person's (step 7).

The last message and its outcome are two `platform_usage` rows (period `started`,
`feedback_check` and `feedback_check_result`); a notification that comes later
makes them void.

**The DNS value.** A value that was never found expires after 7 days. A value that
was found once has no date: each check has to find it again. When a check does not
find it, the email stops, the same value has 7 days to come back (looked up every
hour while an email waits), and after that a person needs a new one. A changed
connection or a manager who lost the right stops the email as before.

- **When.** Only for an approved email that is due and that nothing else holds
  back: business hours, the daily limit, a pause, the sales domain, the recipient
  and İYS are settled first. No email due means no lookup.
- **What.** Only checks that already ran with the same settings, with the stored
  credentials, as the person who set the sender up. After a changed connection,
  changed SES settings or a lost right, the first check is a person's again.
- **A failure stops the email.** The renewal stops at the first check that fails,
  the email waits an hour, and a failed check is repeated at the earliest an hour
  after it ran. The panel names the check and says what to do
  (`SENDER_PROBLEMS` in `sender-checks-types.ts`). The check message is published
  last, so it is not sent when another check fails.
- **Limits.** The renewal uses at most 15 of the 20 daily checks of each kind
  (`ses_verify`, `email_domain_check`); five stay for a person. One worker call
  renews one project at most.
- **Two workers.** A `platform_usage` row (period `started`, resource
  `sender_renewal`) holds the second a renewal began. One UPDATE takes it; the
  other worker's email waits a minute (`sender_check`). After an error the claim
  stays for ten minutes, so the same error is not repeated in a loop.
- **Campaign reviews stay valid.** A renewal with the same result changes neither
  the sender's revision nor the email safety revision. A new result (DKIM went
  off, say) does, as a check by hand always does.
- **Audit.** `sender.domain_renewed`, `ses.renew`, `connection.renew` and
  `ses.feedback_check` (`ses.feedback_check_failed` when AWS did not take it); a
  failed domain check is `sender.domain_failed` as before.
- Managed sending has its own checks and never uses this.

Tests: `test/platform-sender-renewal.test.cjs` (stand-in lookups, no network) and a
step in `scripts/mssql-smoke.cjs` with two renewals at once on SQL Server.

## Remaining live acceptance

Choose one explicitly authorized test address. Inspect received content and
Authentication-Results (SPF/DKIM/DMARC), DKIM coverage of one-click unsubscribe
headers, body unsubscribe and one-click POST. Reconcile real signed feedback.
Do not claim this from metadata, offline MIME or fixture events.

Back up database AND encryption key before deployment; restore with the same
key and AUTH_SECRET. Current Node 20 works with this installed SDK; plan Node 22+
before adopting AWS SDK versions requiring it. No major runtime upgrade included.

Primary references: [SMTP credentials](https://docs.aws.amazon.com/ses/latest/dg/smtp-credentials.html),
[SNS signatures](https://docs.aws.amazon.com/sns/latest/dg/sns-verify-signature-of-message.html),
[SES event fields](https://docs.aws.amazon.com/ses/latest/dg/event-publishing-retrieving-sns-contents.html),
[RFC 8058](https://www.rfc-editor.org/info/rfc8058/).

## Local verification - 2026-10-16

- 153 platform tests pass, including 20 SES/transport/feedback/migration tests.
  Official SDK commands and native SNS cryptography are covered without real
  credentials or sends. An 18-second stalled-DNS test checks the real deadline.
- All 22 existing agent regression tests pass. The Windows sandbox initially
  denied atomic rename; the unchanged suite passes outside that restriction.
- TypeScript and isolated production build pass. Expanded production HTTP test
  passes with disposable databases, revoked/viewer/cross-project checks, unsigned
  feedback denial, rejected client proof, OFF deployment flag and rehearsal mode.
- Production dependency audit: zero vulnerabilities. Existing development-tool
  advisories and workspace-root/lockfile build warning were not silently changed.
- Chrome: 1440 desktop, 768 tablet and 390 mobile; no document horizontal overflow.
  TR/EN, light/dark, mismatched-key error, successful disposable save with cleared
  secret fields, reopening forms and three-recipient no-send rehearsal checked.
  Real pilot remained disabled; no actual message or AWS verification was made.
- Before local migration, online backup:
  `crewinjob-web/data/backups/2026-10-16T07-48-32-812Z-5fde2263` (schema 17).
  Local schema 18 integrity is `ok`, foreign-key errors zero, SES configurations
  zero; fixture accounts/credentials were not added to the real database.
- Local development restored on port 3033, isolated dev output, sending OFF.
  Disposable QA servers/tabs closed and viewport override reset. No deploy.

Screenshots: [desktop](screenshots/ses-settings-desktop.jpg),
[mobile](screenshots/ses-pilot-mobile.jpg). They show disposable QA data only.
