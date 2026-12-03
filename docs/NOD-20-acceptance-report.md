# NOD-20 — Production acceptance and usability review

Date: 3 December 2026. Scope: complete the NOD-19 release and prepare NOD for the first organiser
acceptance session. No new features, no new services, no database changes.

## 1. Status

<!-- RELEASE-STATUS:BEGIN -->
| Item | Result |
|---|---|
| NOD-19 production release | **Live.** `main` = `85fa743`, Vercel deployment `dpl_csZcFyz6kXuV6sxRBZmpWWzvjfcv` READY (pushed by the owner; Claude has read-only GitHub access) |
| Hosted migrations | all 6 applied; ledger matches hosted versions and repository checksums (§2) |
| Orders, tickets, payments | unchanged (row fingerprints identical before and after the migrations) |
| NOD-20 corrections | 6 application-only commits (5 fixes + this report) on `claude/nod-19-production-release` after `85fa743`; **not yet in production** — needs the owner's push (§9) |
| Database changes in NOD-20 | none (no migration written or applied) |
| Live payments / application email | **off** (unchanged) |
<!-- RELEASE-STATUS:END -->

## 2. Release completion (NOD-19)

| Check | Result | How |
|---|---|---|
| All six hosted migrations applied | ✅ | `supabase_migrations.schema_migrations`: A04 `20261203084439`, A09 `20261203141257`, A11 `20261203141546`, event_operations `20261203144449`, availability `20261203144503`, nod19 `20261203193113` |
| Ledger = hosted versions + checksums | ✅ | `supabase/migration-ledger.json`; `tests/migration-ledger.test.mjs` recomputes the SHA-256 of every file |
| Hosted functions = repository | ✅ | 102 functions, identical collation-independent fingerprint `098afafd…` on hosted and on a local PostgreSQL 17 built from the files |
| Orders, tickets, payments intact | ✅ | 11 populated tables hash-identical to the pre-migration fingerprints (9 orders, 7 tickets, 7 payments) |
| Production runs the intended commit | ✅ | Vercel production deployment `dpl_csZcFyz6kXuV6sxRBZmpWWzvjfcv` built from `85fa743` on `main`, state READY |
| Hosted smoke tests | ✅ | `/events` lists the hosted event (new public policy works), `/forgot-password` renders, `/admin` asks visitors to sign in, `/robots.txt` and `/sitemap.xml` correct, images served, cron refuses without secret (401), payment creation refuses GET (405), no runtime errors in the first hour |
| No secrets or personal data committed | ✅ | scan of `4f3de95..85fa743` (and of the NOD-20 commits): no env files, keys, tokens, connection strings or real addresses; only a documented placeholder `<local-password>` |
| Supabase security advisor | ✅ with notes | expected: private tables with RLS and no policies (deny-all by design), `nod_public_availability` public (sold-out flags only). Pre-existing: mutable `search_path` on `set_updated_at` and the retired `link_my_profile_to_person`. Owner: enable leaked-password protection |
| Rollback target | ✅ | `dpl_ECFdW913Z8917jfBavz1jA9XiPmx` (`4f3de95`), works against the new schema |

## 3. How NOD-20 was tested

- **Local browser rendering:** the production build of the app ran locally against a *synthetic Supabase
  stand-in* (auth + the subset of REST/RPC the pages use, fictional people and events only). Chrome
  rendered 39 pages × 3 viewports (desktop 1440×900, tablet 834×1112, mobile 390×844) for a visitor, a
  participant and an organiser; each render was checked for horizontal scrolling, broken images, broken
  internal links and console errors. **This tests the interface, not the database.**
- **Database behaviour:** 50 scenario tests on a local PostgreSQL 17 built from all six migrations
  (synthetic data, on the owner's machine) — these exercise the real SQL.
- **Unit and route tests:** 710 (Node test runner), including a new SMTP wire test.
- **Hosted:** only read-only checks and the smoke tests in §2. No hosted users, orders, payments or emails.

Mocked results are labelled as such below. Nothing was reported as passed without being executed.

## 4. Test results

| Suite | Environment | Result |
|---|---|---|
| Unit and route tests (`npm test`) | owner's machine and cloud workspace | **710 passed, 0 failed**; the 50 database tests are skipped in this run and run separately |
| Database scenarios (`tests/db/*.test.mjs`) | local PostgreSQL 17, synthetic data | **50 passed, 0 failed** |
| SMTP wire test (`tests/email-acceptance.test.mjs`) | local TLS SMTP catcher | **8 passed**, executed (openssl available) — skipped automatically where openssl is missing |
| Browser acceptance (§5–6) | MOCKED: local build + synthetic stand-in | **28 of 28 passed** (one earlier run had a timing miss on the recovery callback; the wait was lengthened and it passed in two subsequent runs) |
| Visual review | MOCKED: local build + synthetic stand-in | 117 renders, no broken links or images; defects found are in §7 |
| Type check / lint / production build | cloud workspace | clean / 0 errors (1 pre-existing warning) / passes |
| Hosted smoke tests | production | passed (§2) |

**Not executed (and why):** Mollie test-mode payments (blocked, §8); real SMTP delivery and alias senders
(owner step, §8.2); hosted sign-up, recovery email and organiser login (would create hosted users or send
real email — needs separate approval); QR scanning with a physical scanner (the check-in field was tested with
typed ticket numbers and the QR payload format).

## 5. Participant acceptance (§4 of the brief)

| Scenario | Result | Evidence |
|---|---|---|
| Guest checkout, several tickets in one order | ✅ DB | Scenario B: server-calculated total, one order, one ticket per player |
| Checkout with an existing account | ✅ DB/unit | checkout draft is account-independent; claim attaches tickets to the account (Scenario C) |
| Purchaser name and email mandatory | ✅ unit + MOCKED UI | form requires both (`purchaser-name`, email); draft route rejects a missing `customerName`/email |
| Name mandatory for every player; player email optional | ✅ unit + DB | holder first/last name required in route and `create_checkout_draft`; email field labelled optional |
| Individual invitation links | ✅ DB/unit | ticket-email batch renders one claim link per ticket; personal guest links per ticket (`nod_ops_ticket_link`) |
| Guest ticket access | ✅ DB + MOCKED UI | hashed, scoped to one ticket, revocable, expiring; page shows QR and team without an account |
| Account creation through an invitation | ✅ unit | claim flow returns to the claim after sign-up (`claim-auth-flow`, `claim-journey-pipeline`) |
| Claim with an existing account | ✅ DB | Scenario C |
| Invalid, expired and reused invitation links | ✅ unit/DB + MOCKED UI | malformed, expired, already-claimed and conflicting links are told apart and never show ticket data |
| My NOD: upcoming and past events | ✅ MOCKED UI | both sections; past tickets read-only |
| Individual QR codes | ✅ MOCKED UI + unit | one QR per ticket, payload `NOD1:<uuid>` with no personal data |
| Team assignment visibility | ✅ DB + MOCKED UI | players see their team only after organisers confirm |
| Successful check-in / duplicate prevention | ✅ DB + MOCKED UI | concurrent scans check in exactly once; second scan shows "Already checked in" |
| Another participant's ticket | ✅ DB | participants read and edit only their own tickets; guest token reaches one ticket only |

## 6. Authentication (§5 of the brief) — all MOCKED except where stated

| Scenario | Result |
|---|---|
| Login, logout | ✅ MOCKED (sign-out ends the session; My NOD then asks to sign in) |
| Wrong password | ✅ MOCKED ("Unable to sign in", no session) |
| Participant registration | ✅ MOCKED (asks to confirm by email) |
| Forgot-password request | ✅ MOCKED + unit (never reveals whether an account exists) |
| Recovery callback, password reset | ✅ MOCKED + unit (link removed from the address bar, minimum length, all sessions signed out, new password works) |
| Invalid / expired recovery links | ✅ MOCKED + unit |
| Unauthenticated visitors | ✅ MOCKED + **hosted** (`/admin` asks to sign in in production; APIs return 401) |
| Participant denied from organiser pages | ✅ MOCKED + DB ("Forbidden") |

Not executed on hosted Supabase: sign-up, recovery email, organiser login (§4).

## 7. Defects found and corrected (all application-only)

| # | Defect | Fix | Commit |
|---|---|---|---|
| 1 | **SMTP: a wrong mailbox password (535) was classified "rejected"** — every waiting email would have been dropped permanently | login/sender refusals are configuration problems → retryable ("failed") | `fix(email)` |
| 2 | **SMTP: a connection lost after the message content was sent was retried** (nodemailer reports it as `CONN`), risking duplicate emails | treated as "uncertain" (never resent) unless the connection provably never opened | `fix(email)` |
| 3 | My account page told ticket holders they had no tickets (old player-history model) while "My tickets" showed them; two overlapping personal pages | one **My NOD** page at `/account` (tickets, QR, team, programme, change password, sign out); `/account/tickets` redirects | `fix(site)` |
| 4 | Dates in Dutch ("donderdag 24 december") on an English site (My NOD, programme, admin) | English (en-GB), Amsterdam time | `fix(site)` |
| 5 | Event page showed "Choose tickets" while online sales are off | button only when sales are open; otherwise "Ticket information" | `fix(site)` |
| 6 | Opening a second personal ticket link in the same tab kept showing the first ticket | page re-reads the link on change | `fix:` acceptance |
| 7 | Ticket-email cron revealed whether email is enabled to callers without the secret | secret checked first | `fix:` acceptance |
| 8 | Organiser forms required ISO timestamps with offsets and prices in cents | Amsterdam-time date pickers; prices in euros (exact conversion) | `fix(admin)` |
| 9 | Two different organiser menus ("Operate/Locations" vs "Overview/Venues"), event tabs differing per page, 4–5 buttons per event row | one menu and one event tab row everywhere; event rows: Edit · Players · Check-in · On website | `fix(admin)` |
| 10 | Stale banner "A11 staged administration… hosted writes are disabled" and developer wording (SQL/RPC, versions, snapshots) in messages | removed / plain language | `fix(admin)` |
| 11 | Organiser tables collapsed to one character per line on phones; duplicate/message form overflowed; hidden table labels made the Players page scroll sideways | tables scroll sideways inside their own box; forms fit | `fix:` acceptance, `fix(admin): keep…` |
| 12 | "Uncertain" emails were counted but never shown to organisers | shown on Overview with what to do | `fix(admin)` |
| 13 | Checkout banner said "Production payments are deferred" | "online ticket sales are not open yet" | `fix:` acceptance |
| 14 | Catering checkbox rendered as a large white box | normal checkbox | `fix(admin)` |

Tests were added or updated for every change (`email-acceptance`, `mailer`, `admin-ui`, `ops-contract`,
`visitor-navigation`, `visitor-checkout-gate`, `deployment-safety`, `ownership-schema-compatibility`).

## 8. Remaining genuine launch blockers

### 8.1 Payments (Koen) — blocks paid ticket sales
1. **The visitor checkout never calls Mollie.** The form only supports the local development simulation;
   with Mollie configured, buyers would see "Checkout unavailable". The server route
   (`/api/payments/create`), webhook and return page exist, but the form step "create Mollie payment →
   redirect to Mollie" is missing. This is a small but payment-critical piece of work that needs Mollie test
   mode to verify — not done in NOD-20 (no feature work, no way to test it without Mollie).
2. **No place for Mollie test-mode acceptance.** `test_` keys are refused on production by design and Preview
   deployments are not allowed. Options for the owner: allow one protected Preview deployment for test mode,
   or test locally with a public HTTPS tunnel for the webhook.
3. **Refunds made in the Mollie dashboard are not reflected in NOD** (order status, finance "Refunded").
   Until handled, record refunds manually (e.g. as a note) and check Mollie for the truth.

Verified locally (DB): amounts are computed server-side from stored prices; availability and capacity hold
under concurrency; duplicate and concurrent callbacks issue tickets once; amount mismatches are rejected;
expired reservations release places; late payments are fulfilled only while capacity remains, otherwise go to
reconciliation; cancelled orders never fulfil; payment activation needs `PAYMENT_PROVIDER=mollie` plus a key,
and live sales additionally `NOD_LIVE_PAYMENTS_ENABLED=true` on production.

**Mollie checklist (Koen):** register and verify the organisation · add a website profile for the production
domain · enable iDEAL (and others as wanted) · create test and live API keys · in Vercel (Production)
set `PAYMENT_PROVIDER=mollie`, `MOLLIE_API_KEY=live_…`, `NOD_LIVE_PAYMENTS_ENABLED=true` only after test-mode
acceptance · webhook and redirect URLs are sent by NOD with each payment (nothing to configure in Mollie).

### 8.2 Email — needs the owner's real-server check before switching on
Application email stays off. Steps to verify the real server and aliases (no code changes needed):
1. In Vercel (Production) add the SMTP variables from the NOD-19 report §6.1, **without**
   `NOD_EMAIL_DELIVERY`; leave `NOD_MAIL_FROM_*` unset. Redeploy.
2. From a mail program (e.g. Thunderbird) logged in as `info@nerdsofdarts.nl` on `mail.nerdsofdarts.nl:465`
   (SSL/TLS), send one message to an outside address you own (e.g. Gmail): check it arrives, not in spam,
   and that SPF/DKIM pass ("Show original" in Gmail).
3. For each alias you want as sender (`tickets@`, `events@`, `support@`): send from `info@` with that alias as
   From. If the server refuses or the receiver flags it, keep the default sender `info@`. Only set
   `NOD_MAIL_FROM_TICKETS` / `_EVENTS` / `_SUPPORT` for aliases that passed.
4. Reply to a received test message: confirm Reply-To lands in `tickets@` / `events@` (forwarded to `info@`).
5. Review Admin → Overview "emails waiting" (test data — empty the queue first if needed), then set
   `NOD_EMAIL_DELIVERY=enabled`, redeploy, and trigger one run:
   `curl -H "Authorization: Bearer <CRON_SECRET>" https://<production-domain>/api/cron/notifications`.
   Expect `sent`; any `uncertain` count appears on the Overview.
6. Wrong password or refused sender now show as retryable failures (fix #1); correct the setting and the next
   run retries (up to 5 attempts per message).

**Supabase Auth email vs application email:** they are independent. Supabase Auth (sign-up confirmation,
password recovery) uses the SMTP settings in the Supabase dashboard (configured by the owner); NOD's own
emails (tickets, reminders, updates, cancellations) use the Vercel variables and the daily crons. Both send as
`info@`; neither can switch the other on or off. Recovery emails work as soon as Supabase SMTP and the
Redirect URL (`/reset-password`) are set.

### 8.3 Accounts and roles — needed for the acceptance session
- The four organisers need accounts and roles (NOD-19 report §7). Not done: identities were not guessed.
- Supabase Auth: Site URL and `/reset-password` redirect URL for the production domain; leaked-password protection.

### 8.4 Known limitations (not blockers)
- Event photos and homepage text: event photos are set by path or https address; there is no upload in the
  app. Carlo's final artwork replaces files in `public/images/nod/` (via a developer commit). Homepage text
  lives in `lib/visitor-content.ts`.
- Check-in needs an internet connection (no offline mode).
- Invitation emails and reminders go out once a day (Vercel cron), not instantly.

## 9. Releasing the NOD-20 corrections

They are application-only (no migration) and all checks pass, but Claude cannot push to GitHub (read-only
access). To release, from the NOD repository on your Mac — plain push only accepts a fast-forward:

```
cd ~/Documents/BRS/NOD
git push origin claude/nod-19-production-release:refs/heads/main
```

Vercel then deploys production automatically. Rollback: Vercel → Deployments → promote
`dpl_csZcFyz6kXuV6sxRBZmpWWzvjfcv` (NOD-19) or `dpl_ECFdW913Z8917jfBavz1jA9XiPmx`.

## 10. Organiser acceptance checklists (production, after roles are assigned)

Everyone: sign in → `/admin` → "Verify admin access" → Overview shows upcoming events and what needs doing.

**Carlo — website and presentation**
1. Events → Edit an event: change the short description and photo path; save; open "On website" on your phone.
2. Check the home page, event cards and event page on phone and laptop: images, labels (Sold out, Cancelled,
   Event finished), no sideways scrolling.
3. List the artwork you want replaced (banner, event photo, logo placeholder) for the next commit.

**Dennis — players, teams, programme, check-in**
1. Event → Players: filter "Incomplete registration", search a name, export the CSV.
2. Players → "Personal link" for one test ticket; open it in a private window.
3. Teams: create 4 teams, "Propose balanced teams", move one player on the Players tab, Confirm.
4. Programme & games: add two entries (one for selected teams), publish one; check the public event page.
5. Check-in: type the test ticket number → "Checked in"; again → "Already checked in"; undo with a reason.

**Koen — venues and money**
1. Venues: add the real venue with address and map link.
2. Event → Details: set ticket categories (price in euros, total number).
3. Event → Finance: add an expense (and an estimate), check the result, download the CSV.
4. Orders: open an order, check purchaser name, items and payment status.
5. Mollie: work through the checklist in §8.1 (do not activate live payments yet).

**Ray — events, communication, technical**
1. New event → save as Draft → add a ticket category → publish (needs future date, description, active venue).
2. Tickets & orders → "Duplicate this event" for next season; check the copy is a draft with shifted programme.
3. Message ticket buyers (event update) → Overview shows it waiting while email is off.
4. Finish and archive the test event → gone from the website; restore it.
5. Technical: Vercel env vars (§8.2, NOD-19 §6), Supabase Auth URLs, role assignment, crons, rollback target.

## 11. Participant acceptance checklist

1. On a phone: Home → Events → open an event; dates and venue readable, no sideways scrolling.
2. Create an account, confirm the email, sign in; My NOD is empty but friendly.
3. Forgot password → email → choose a new password → sign in.
4. Open a personal ticket link (from an organiser): QR, team (after confirmation) and details; edit and save.
5. Claim a ticket with your account: it appears on My NOD with QR, team and programme.
6. At the door: show the QR; second scan is refused as already checked in.
7. After the event: the ticket moves to "Past events" and can no longer be edited.

## 12. Screenshots

Desktop, tablet and mobile renders of every reviewed page (synthetic data; local build):
`~/Documents/BRS/NOD-20-screenshots/` (named `<viewport>-<page>.png`, plus `report.json` with the automated
checks). Not committed to the repository to keep it small.

## 13. Restrictions honoured

No real payments, no real email, no hosted test users or orders, no DNS or WordPress changes, no destructive
database operations, no new paid services, no Preview deployment, no BRS/BRI changes, no new features. No
hosted migration was written or applied in NOD-20; applied migrations are unchanged (checksums verified).
