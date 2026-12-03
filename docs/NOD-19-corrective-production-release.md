# NOD-19 — Corrective development, simplification and production release

Session 3 December 2026 (Europe/Amsterdam). Branch `claude/nod-19-production-release` from `e048c3e`, worktree `~/Documents/BRS/NOD-19-worktree`. Hosted database NODDB (`ncemlrkezqaiadmlgcwc`). Vercel project `nod` (`prj_QYR4iM376IYr9Gg6jVTFRZurSFUW`).

## 1. Release status

<!-- RELEASE-STATUS:BEGIN -->
| Question | Answer |
|---|---|
| Hosted migrations | **all 6 applied and verified** (§3); last one `nod19_organisers_hardening` as version `20261203193113` |
| Production commit | release in progress: `main` fast-forwarded from `4f3de95` (see the release summary for the final deployment) |
| Release candidate | head of `claude/nod-19-production-release` |
| Hosted smoke tests | not yet run (they follow deployment) |
<!-- RELEASE-STATUS:END -->

| Switch | State |
|---|---|
| Live payments | **Off.** `PAYMENT_PROVIDER` is not set; a `test_` key is refused on production; `live_` also needs `NOD_LIVE_PAYMENTS_ENABLED=true`. The event page shows "Online ticket sales open soon". |
| Application email | **Off.** `NOD_EMAIL_DELIVERY` is not set. Messages are held (not discarded) with expiry and cancellation checks. |
| Organiser access | Nobody yet: `profile_roles` is empty. The owner creates the four accounts and assigns roles (§7). |

## 2. What changed in this release

### 2.1 Organisers
- One trusted organiser level: every assigned role (`owner`, `admin`, `editor`, `finance`) has the same rights. Roles are assignable only server-side; no self-service or signup path can grant them.
- Event-centred admin: Overview (real to-dos only, plus counts of waiting and uncertain emails) · Events · Venues · Orders & finance · Website. Per event: tickets & orders, participants (with personal ticket links), teams (planner: propose, regenerate, confirm), programme & games, check-in, waitlist, finance (expenses, CSV), history, details.
- Duplicate an event (structure only, as a draft). **Archive** a completed or cancelled event to hide it from the website; reversible and audited.
- The order detail shows the purchaser's name.

### 2.2 Website and participants
- **Event listings:** upcoming published, sold-out and cancelled events (labelled); **completed events stay listed under "Past events"** with an "Event finished" label (owner decision); archived events and drafts are hidden. Only published events can sell. The homepage teaser shows upcoming events only.
- **NOD imagery:** the banner (1000×249) and gameplay photo DSC05735 (1024×683) from nerdsofdarts.nl, stored locally (no hotlinking), SHA-256 recorded in `lib/nod-assets.ts`, no GPS metadata. Events without their own artwork show the gameplay photo, labelled as generic.
- **Checkout (registration policy 2026-12-03):** purchaser name and email are mandatory; every player needs a name (first and last name fields); player emails stay optional; accounts stay optional.
- **Tickets:** guest purchase, purchase while signed in, account creation afterwards, individual invitations (claim links) accepted with an existing or new account, and personal guest links (`/ticket#t=…`) for players without an account. Account creation alone never grants a ticket: ownership requires a claim token or a link from an organiser. Both views show the same QR code (a random ticket reference only), validated by the same check-in function.
- **My NOD** (`/account`, `/account/tickets`): own tickets split into upcoming and past events, team (after confirmation), programme, editable registration details, QR codes, event history, and a check-in count computed from real tickets. No invented statistics, no scoring engine.
- **Password recovery:** "Forgot password?" on the login page → `/forgot-password` (same answer whether or not an account exists) → Supabase sends the link → `/reset-password` handles implicit and PKCE links, recognises expired, used and invalid links, removes the link data from the address bar, requires 10–72 characters typed twice, then signs out on all devices. Both pages are excluded from search engines.

### 2.3 Email (SMTP, replaces Resend)
- Sent through NOD's own mail server: `mail.nerdsofdarts.nl`, port 465, implicit TLS, certificate verification, TLS 1.2 or later, bounded timeouts. No paid service. Library: `nodemailer` 10.6.3 (MIT-0, no dependencies).
- Sender: `Nerds of Darts <info@nerdsofdarts.nl>` (the authenticated mailbox) by default. Per-category senders (tickets@, events@, support@) are optional overrides, to set only after sending from the aliases is verified. Reply-To: tickets@ (tickets, invitations, reminders), events@ (event updates, cancellations, waitlist), support@.
- Subject prefix `[Nerds of Darts]`. Headers: `X-NOD-Message-Type`, `X-NOD-Event` (slug), `X-NOD-Order` (order number, invitations), `Auto-Submitted: auto-generated`, and a stable `Message-ID` per message.
- **Delivery protections kept:** deduplicated outbox, expiry, cancellation checks immediately before each send, a maximum of 5 attempts, and an advisory lock against concurrent workers.
- **SMTP has no exactly-once guarantee.** Outcomes:
  - Failure before hand-over (connection refused, authentication, envelope): retried.
  - Permanent rejection (5xx): `rejected`, final.
  - Unknown outcome (connection lost or timeout during/after the message, a worker stopped mid-send, anything unrecognised): `uncertain`, **never resent automatically**. Organisers see the count; they can issue a personal ticket link instead.
  - The same rule applies to ticket invitation batches: a stuck send is parked with an `UNCERTAIN:` reason instead of being re-claimed.
- Supabase Auth email (sign-up confirmation, password recovery) uses Supabase's own custom SMTP settings. **The owner configured these on 2026-12-03.**
- The provider confirms that sending from the aliases is supported; actual delivery from them has not been tested yet. Until it has, keep the default sender info@.

### 2.4 Commits (on top of `e048c3e`)

| Commit | Content |
|---|---|
| `a5001eb` | Dependency security (`next` 16.5.0), lazy Supabase clients, self-hosted Geist |
| `ee030b2` | DB: hosted reconciliation, hardening, organiser model, planner, duplication, finance, guest links, outbox, retention |
| `0bdc510` | Payment and email activation separated from `NODE_ENV` |
| `166c5f2` | Organiser admin, team planner, finance, guest ticket page, notification cron |
| `31ed21d` | Public event states, NOD homepage, local asset pipeline |
| `3dc95e6` | Pre-deployment handover |
| `3e62329` | NOD imagery and manifest |
| `87c22e3` | Completed events listed, archiving, notifications held while email is off |
| `aa394ea` | Migration headers marked owner-approved (before first application) |
| `b12d2c7`, `e63d774` | Never resend email with an unknown SMTP outcome; comment fix |
| `e318e01` | SMTP email, password recovery, purchaser name, My NOD upcoming/past |
| `f3c4976` | Migration ledger with checksum guard; ticket invitation cron scheduled |
| (this report) | docs |

## 3. Database

### 3.1 Migration ledger (repository file → hosted version)
The authoritative record is `supabase/migration-ledger.json`; `tests/migration-ledger.test.mjs` fails if an applied file is ever edited. Hosted versions are assigned by the Supabase migration API.

<!-- LEDGER:BEGIN -->
| Repository file | SHA-256 | Hosted version | Notes |
|---|---|---|---|
| `20261113141232_secure_participant_ownership.sql` (A04) | `c623729a…f43f2` | `20261203084439` | |
| `20261114140000_atomic_checkout_inventory.sql` (A09) | `1dcf52e8…3f2` | `20261203141257` | attestation preamble |
| `20261114180000_event_administration.sql` (A11) | `d93d9280…9dced` | `20261203141546` | preamble with independently computed source manifest |
| `20261203090000_event_operations.sql` | `cf82457b…1eb742042` | `20261203144449` | |
| `20261203100000_public_event_availability.sql` | `db570289…6beaf96ae` | `20261203144503` | |
| `20261203120000_nod19_organisers_hardening.sql` | `77e7aa1d…4df15` | `20261203193113` | |
<!-- LEDGER:END -->

Full checksums are in the ledger.

### 3.2 How the application was verified
- **Before:** the project identity was confirmed (NODDB, PostgreSQL 17.11, the only reachable project). Migration history was empty. Data was unchanged since the backup (last writes in October). The six pre-existing functions were hash-identical to the local baseline. All 11 populated tables were fingerprinted.
- **During:** each migration ran exactly as committed, as one transaction; its own preconditions guard against drift. The A11 source manifest came from the repository files on a synthetic local database, not from the hosted target, and was compared to hosted before A11 ran (15 of 15 identical).
- **After each step:** the hosted function definitions were compared with a local PostgreSQL 17 database built from the same files: **0 differences** (35 functions after A11, 78 after public availability, **102 after NOD-19**: identical fingerprint `098afafd…`).
- **After NOD-19:**
  - All 11 populated tables are hash-identical to the pre-migration fingerprints (new columns excluded).
  - Browser roles hold no INSERT/DELETE/TRUNCATE on any public table or view; the only column update is `profiles` (own name and phone).
  - Only `nod_public_availability` and the A04 guard trigger are browser-executable; anonymous reads are limited to public catalogue tables (events, ticket types, schedule, games, locations, team colours, `nod_config`).
  - RLS is enabled on every table in the public and NOD private schemas.
  - The email outbox is empty and `profile_roles` is empty.
- **Supabase security advisor after release:**
  - Expected: 17 private tables with RLS on and no policies (deny by default, by design); `nod_public_availability` callable publicly (intended: sold-out flags only).
  - Pre-existing: `set_updated_at` and the retired `link_my_profile_to_person` (no execute grants) have a mutable `search_path`.
  - Owner action: enable leaked-password protection in Supabase Auth.
- **Data:** orders 7 committed/paid and 2 released/pending, exactly as rehearsed; counts unchanged.
- Four Supabase confirmation prompts timed out unanswered (event operations once, NOD-19 three times). Nothing was applied in those cases, and the earlier migrations were re-verified before continuing. No migration was reapplied.

### 3.3 What NOD-19 does
- Browser roles lose every write privilege on public tables (the only exception is their own profile name and phone), and lose SELECT where no policy applies. Sequences and functions become private, except public availability. New objects are private by default.
- It replaces the public events policy (published, sold out, completed and cancelled events are readable unless archived) and adds the archive column and function.
- It adds the planner, duplication, finance, guest links, notification outbox (held, expiry, uncertain outcomes), 30-day dietary retention, overview, purchaser name and the parked-invitation rule.
- Supabase Auth and Storage schemas are not touched.
- One side effect to note: PostgreSQL only allows removing the default PUBLIC EXECUTE on new functions globally. Functions created later by `postgres` (for example by a future extension) therefore need explicit grants.

### 3.4 Hosted data and the temporary replica
- The hosted data was **development test data, but not exclusively synthetic**: 1 test event, 9 orders, 7 tickets and 7 development-provider payments. Among otherwise placeholder values it holds **two real-provider (outlook.com) email addresses and one realistic phone number**, probably the developers' own.
- To rehearse the migrations, a copy of this data was loaded into a temporary local database (in the session's private VM, never committed or sent anywhere).
- That copy, and later the whole local database cluster including its write-ahead log, were **deleted on 2026-12-03**, and no other copy outside the protected backup was found. The local test cluster used afterwards was re-created empty and holds only synthetic test data.

### 3.5 Backup and recovery
`~/Documents/BRS/NOD-backups/` (folder mode 700, files 600, outside Git). The checksums were re-verified on 2026-12-03 and all are OK. `RECOVERY.txt` (with its own checksum) documents the procedure.
- **Contents:** all public application tables (JSON), the verified schema catalog, and schema replay SQL.
- **Not included:** Supabase Auth (accounts and passwords), Storage, project configuration (Auth settings, SMTP, redirect URLs, keys), roles and grants outside public, identity sequence positions, and Vault/cron/Edge Functions.
- **Tested:** the data was restored into the replayed schema locally and all migrations ran on top. **Not tested:** a full restoration into a Supabase project, including Auth.
- **Primary recovery path:** Supabase platform backups / PITR. Check which ones your plan includes.

## 4. Tests

| Suite | Result |
|---|---|
| Unit/contract (`npm test`) | **699 passed, 0 failed** (real-DB suites skipped without a local database) |
| Real PostgreSQL 17.11 (`npm run test:db`) | **50 passed, 0 failed**: checkout/payment concurrency, operations, acceptance A–F, NOD-19 (hardening, organisers, public states, archiving, planner, duplication, finance, guest links, reminders, held/expiring/cancelled notifications, SMTP outcome handling, purchaser name, parked invitations, retention, overview) |
| Migration ledger guard | 3 passed |
| Hosted-data rehearsal (amended migrations) | passed: 12 populated tables unchanged apart from new columns |
| TypeScript | clean |
| ESLint | 0 errors, 1 pre-existing warning (`CheckoutForm` navigation) |
| Turbopack production build (`npm ci` + `npm run build`, no Supabase variables) | **passed**, Next.js 16.5.0 |
| `npm audit` | **0 vulnerabilities** |
| Browser/mobile acceptance | not executed by me; see the checklist (§8) |

## 5. Rollback
- **Application:** in Vercel, Instant Rollback / promote `dpl_5eQqVtD5j8v3h2EqYoTCqjfJQLNN` (`4f3de95`), which is marked as a rollback candidate.
- **Is that previous deployment viable against the new database?**
  - It uses the same Supabase functions that now exist (`create_checkout_draft`, `claim_ticket_for_user`, `fulfill_paid_order_with_email`, `claim_ticket_email_batches`) through the server key.
  - Its public pages read published events and ticket types (still allowed), and its account page reads its own profile and history (still allowed).
  - The purchaser-name field is optional in the database precisely so it keeps working.
  - Its payment, webhook and email routes are hard-disabled on production (503), so a rollback cannot take payments. At most it could create short checkout reservations that expire unpaid.
- **Database:** migrations are not reversed automatically. NOD-19 can be relaxed only by a new, reviewed migration.

## 6. Configuration (owner)

### 6.1 Application email: Vercel → Project `nod` → Settings → Environment Variables (Production)

| Variable | Value | Notes |
|---|---|---|
| `NOD_SMTP_HOST` | `mail.nerdsofdarts.nl` | |
| `NOD_SMTP_PORT` | `465` | |
| `NOD_SMTP_SECURE` | `true` | implicit TLS is required; anything else disables email |
| `NOD_SMTP_USER` | `info@nerdsofdarts.nl` | the authenticated mailbox |
| `NOD_SMTP_PASSWORD` | the mailbox password | mark as **Sensitive**; never commit it |
| `NOD_MAIL_FROM` | `Nerds of Darts <info@nerdsofdarts.nl>` | optional; this is the default |
| `NOD_MAIL_REPLY_TO_TICKETS` | `tickets@nerdsofdarts.nl` | optional; default |
| `NOD_MAIL_REPLY_TO_EVENTS` | `events@nerdsofdarts.nl` | optional; default |
| `NOD_MAIL_REPLY_TO_SUPPORT` | `support@nerdsofdarts.nl` | optional; default |
| `NOD_MAIL_FROM_TICKETS` / `NOD_MAIL_FROM_EVENTS` / `NOD_MAIL_FROM_SUPPORT` | e.g. `Nerds of Darts <tickets@nerdsofdarts.nl>` | **only after** verifying that the server lets info@ send as that alias |
| `NOD_MAIL_SUBJECT_PREFIX` | `[Nerds of Darts]` | optional; default |
| `NOD_EMAIL_DELIVERY` | `enabled` | **the activation switch: leave unset until acceptance testing** |

Already present and still needed: `CRON_SECRET` (at least 16 characters), `NEXT_PUBLIC_SITE_URL`, `NOD_SITE_URL`, `TICKET_CLAIM_ENCRYPTION_KEY`. No longer used, so you can delete them: `RESEND_API_KEY`, `RESEND_FROM_EMAIL`.

**Activation steps:**
1. Add the SMTP variables, without `NOD_EMAIL_DELIVERY`, and redeploy production.
2. Check Admin → Overview for "emails waiting". Every waiting message that is still valid will be sent once email is on. Today's data is test data, so review the queue first.
3. Set `NOD_EMAIL_DELIVERY=enabled` and redeploy.
4. Trigger one run by hand: `curl -H "Authorization: Bearer <CRON_SECRET>" https://<production-domain>/api/cron/notifications`. The JSON response reports `sent`, `failed`, `rejected` and `uncertain`.
5. Then the daily crons take over: notifications at 06:17 UTC, invitations at 06:47 UTC.
6. To stop: remove `NOD_EMAIL_DELIVERY` and redeploy. Messages are held again.

The crons run daily, which every Vercel plan supports. If invitations should go out faster, more frequent schedules need a paid Vercel plan.

### 6.2 Payments (Koen)
- **Live:** set `PAYMENT_PROVIDER=mollie`, `MOLLIE_API_KEY=live_…` and `NOD_LIVE_PAYMENTS_ENABLED=true` (Production), then redeploy.
  - Mollie must have: a verified organisation, a website profile for the production domain, and the payment methods (e.g. iDEAL).
  - The app sends `https://<NEXT_PUBLIC_SITE_URL>/api/payments/webhook` as the webhook and `/checkout/return` as the redirect with each payment; nothing to configure in the Mollie dashboard for these.
- **Test:** `test_` keys are refused on the production deployment by design. Test mode works only in local development (`PAYMENT_PROVIDER=mollie`, `MOLLIE_API_KEY=test_…`, a public HTTPS tunnel for the webhook). Local simulated payments (`PAYMENT_PROVIDER=development`, `ENABLE_DEVELOPMENT_PAYMENTS=true`) only work on localhost.
- Production currently has a `MOLLIE_API_KEY` but no `PAYMENT_PROVIDER`, so payments are off. No real payment or refund was made.

### 6.3 Supabase Auth (dashboard)
- **Authentication → URL Configuration:** set the Site URL to the production URL, and add `https://<production-domain>/reset-password` to the Redirect URLs. Add the nerdsofdarts.nl equivalents later, when the domain moves.
- **Authentication → SMTP Settings:** host `mail.nerdsofdarts.nl`, port `465`, user `info@nerdsofdarts.nl`, sender `info@nerdsofdarts.nl`, name "Nerds of Darts".
- **Email templates:** the default "Reset password" template works as is.

## 7. Owner actions
1. Create the four organiser accounts (sign up on the site, or create them in Supabase Auth). Then assign roles with emails you confirm:
   `insert into profile_roles(profile_id, role) select id, 'admin' from auth.users where email in ('…','…','…','…') on conflict do nothing;`
   I did not assign anyone.
2. Configure the Supabase Auth URLs (§6.3; SMTP is already done). Enable leaked-password protection under Authentication → Policies (it may depend on your Supabase plan).
3. When ready, email activation (§6.1) and Mollie (§6.2).
4. Later: point the nerdsofdarts.nl web traffic to Vercel (DNS untouched in this assignment; the mail stays with the current provider).

## 8. Manual acceptance checklist (production)
1. Home, Events (upcoming plus "Past events"), an event page, About: images load, labels are correct, "Online ticket sales open soon" shows, no console errors.
2. `/robots.txt` and `/sitemap.xml` respond.
3. Sign up a new participant account, confirm it by email (after Supabase SMTP), sign in and out.
4. Forgot password → email → `/reset-password` → set a new password → sign in. Also open an old or used link: it shows "expired".
5. Organiser: after role assignment, `/admin` opens. Without a role it is refused.
6. Create a draft event, add a ticket category, publish, duplicate, then complete and archive the test event: it disappears from the site; restore it.
7. Team planner: propose, move one player, confirm. The player sees their team.
8. Participants: create a personal link and open it in a private window. QR code and details show; edit and save.
9. Check-in: scan or type the ticket number from that QR code. A second scan says already checked in.
10. Message ticket buyers: queue an update. The overview shows "emails waiting" while email is off.
11. Mobile: repeat 1, 4 and 8 on a phone.
12. After email activation: one test message arrives from info@ with the right Reply-To and subject prefix.

## 9. Restrictions honoured
- WordPress, DNS, domains, WooCommerce and nerdsofdarts.nl hosting: untouched.
- No Preview deployment, no new hosted database or project, no duplicate Vercel project.
- No real payments, refunds, emails or registrations. No organiser identities guessed.
- No secrets, `.env` files or personal data committed; mailbox credentials were never requested.
- The original `~/Documents/BRS/NOD` worktree is untouched. No force push.

## 10. Git evidence
Branch `claude/nod-19-production-release`; the diff from `e048c3e` is in `~/Documents/BRS/NOD-19-production-release.diff`. The production commit is recorded in §1.
