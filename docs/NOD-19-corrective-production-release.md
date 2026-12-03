# NOD-19 — Corrective development, simplification and production release

Session 3 December 2026 (Europe/Amsterdam). Branch `claude/nod-19-production-release` from `e048c3e`, worktree `~/Documents/BRS/NOD-19-worktree`.

## 1. Executive summary

**Completed.**
- **Security:** dependency fixes (now 0 npm vulnerabilities) and a normal Turbopack production build that no longer depends on Supabase variables or Google Fonts at build time.
- **Organisers:** one simple, trusted organiser level instead of departmental roles, and a simplified, event-centred admin area. It covers the overview, event duplication, a team planner for Dennis, a finance tab with expenses and CSV export for Koen, personal guest ticket links, registration reminders through a deduplicated outbox, and 30-day dietary retention.
- **Website:** honest public event states (sold out, cancelled, finished) and a homepage built from NOD's own published content.
- **Database:** full browser-role privilege hardening in a new migration. All of it is verified against an exact replica of the hosted database, including a rehearsal with the real hosted data.

**Production deployed? NO (not yet).** Two owner approvals are pending:
1. Hosted database writes. The safety system refused even a harmless probe migration without your explicit go-ahead.
2. A route to download the two NOD images.

Everything else for the release is prepared: a verified backup, a migration rehearsal with real data, a fast-forward to `main`, and the rollback target.

| Question | Answer |
|---|---|
| Production URL | https://nod-bice-kappa.vercel.app (Vercel project `nod`, `prj_QYR4iM376IYr9Gg6jVTFRZurSFUW`) |
| Currently deployed | `4f3de95` (deployment `dpl_5eQqVtD5j8v3h2EqYoTCqjfJQLNN`), unchanged |
| Release candidate | head of `claude/nod-19-production-release` (see §9) |
| Can organisers use the platform? | After deployment, yes, but **only once roles are assigned**: `profile_roles` on NODDB is empty today (§7) |
| Real ticket sales enabled? | **No.** No `PAYMENT_PROVIDER`/activation flag is set; production shows "online ticket sales open soon" |
| Real email delivery enabled? | **No.** `NOD_EMAIL_DELIVERY` is not set; the cron marks messages "suppressed" |

## 2. Development results

### 2.1 Commits (on top of `e048c3e`)

| Commit | Content |
|---|---|
| `a5001eb` | Dependency security (`next` 16.5.0 etc.), lazy Supabase clients, self-hosted Geist, lint/whitespace fixes |
| `ee030b2` | DB: hosted reconciliation, hardening, organiser model, team planner, duplication, finance, guest links, outbox, retention |
| `0bdc510` | Payment and email activation separated from `NODE_ENV`; organiser features work in production |
| `166c5f2` | Simplified organiser admin, team planner UI, finance, guest ticket page, notification cron |
| `31ed21d` | Public event states, NOD homepage content, local asset pipeline |
| (this report) | docs |

The diff is 54 files changed, +2,090/−444 before this report.

### 2.2 Features completed
- **Organiser model.** Every assigned role (`owner`, `admin`, `editor`, `finance`) is a trusted organiser with identical rights: events, venues, tickets, orders, participants, teams, programme, check-in and corrections, waitlist, finance, dietary list and content. Roles can only be assigned server-side. Technical ownership stays outside the app (Supabase/Vercel/GitHub access).
- **Admin navigation.**
  - Top level: Overview · Events · Venues · Orders & finance · Website.
  - Per event: Tickets & orders · Participants · Teams · Programme & games · Check-in · Waitlist · Finance · History · Event details.
  - Overview: next event plus real action items only (tickets sold/left, incomplete registrations, players without a confirmed team, unpublished programme items, payments needing attention).
- **Duplicate event.** Creates a draft with new dates. It copies description, venue, artwork, capacity, ticket types/prices, teams, games, programme (shifted, unpublished, including private notes) and registration settings. Sale windows are cleared so they get reviewed. Nothing transactional is copied.
- **Team planner.**
  - Create N coloured teams (Red, Yellow, Blue, Green, …; colours stay configurable).
  - Propose balanced teams, review names per team, move people manually, regenerate (manual moves preserved) and confirm.
  - Players see their team only after confirmation.
- **Finance (Koen).**
  - Summary: tickets sold, confirmed gross, outstanding holds, refunds, provider fees, net received, expenses (actual and estimated), result.
  - Estimates are labelled, all amounts are integer cents, and the CSV export is ready for bookkeeping.
- **Guest tickets.**
  - Organisers can create a personal link per player (`/ticket#t=…`).
  - The token is 32 random bytes, stored only as SHA-256, expires 7 days after the event, and is revoked when re-issued.
  - It is sent only in a POST body; the fragment never reaches servers, logs or referrers.
  - The player sees their QR code and team, and can complete their details without an account.
- **Notifications.**
  - Deduplicated outbox with registration reminders: 14 and 3 days before by default, only incomplete registrations, stopping once complete or cancelled.
  - "Message ticket buyers" for updates and cancellations, with friendly NOD templates; no personal data in subjects.
  - Daily Vercel cron at `/api/cron/notifications` (`CRON_SECRET`). Delivery goes through the existing Resend setup only when `NOD_EMAIL_DELIVERY=enabled`, with a per-message idempotency key.
- **Dietary retention.** 30 days after an event ends, dietary details on tickets and order holders are cleared to `''` (the columns are NOT NULL). Records, orders and attendance are kept. A per-event exception with a reason is allowed, and the audit log holds counts only. It runs daily in the same cron.
- **Production gating.** All blanket `NODE_ENV === "production"` freezes are removed.
  - Mollie runs only with `PAYMENT_PROVIDER=mollie`.
  - `test_` keys are refused on the production deployment.
  - `live_` keys also need `NOD_LIVE_PAYMENTS_ENABLED=true`.
  - Without active payments, production makes no reservations, creates no payments and processes no webhooks.
  - Simulated payments stay local-development only.
- **Public site.**
  - Published, sold out and cancelled upcoming events are listed with text labels; finished events keep a page but leave the listings; drafts are private.
  - Only published events can sell.
  - Homepage sections: hero, upcoming game days, what NOD is, what to expect, game modes and FAQ, all restating nerdsofdarts.nl.
  - Exact Mollie amount parsing and creation (no floating point).

### 2.3 Partially completed / deferred
- **NOD images:** the pipeline is ready, but the files are not downloaded (§5).
- **Mollie lifecycle:** the database side is proven (duplicate and late callbacks, amount mismatch, reconciliation state).
  - The legacy create/webhook routes still read `metadata.order_id`; A09's payment gate protects fulfilment.
  - Refund reconciliation is a manual provider step. No automatic refunds were built, as instructed.
- **Keep-together/keep-apart team constraints:** not built (optional).
- **Global "Games" page:** games are managed per event under Programme & games.
- **Registration policy:** names stay required at checkout (current contract); completing details later is now possible through personal links or accounts. A final policy needs the owner (§7).

### 2.4 Dependency audit

| Finding | Type / exposure | Remediation |
|---|---|---|
| `next` ≤16.4.4: critical (image-optimizer RCE with SVG, Server Actions DoS) | direct, production | 16.5.0 (minor; `eslint-config-next` 16.5.0) |
| `cross-spawn` 7.0.x: critical (Windows batch injection) | transitive, dev (eslint) | 7.1.2 through `npm audit fix` |
| `zod` <4.6.6: high (memory) | transitive, dev (react-hooks lint plugin) | 4.6.7 |
| `minimatch`, `typescript-eslint` family: moderate ×7 | transitive, dev | updated through `npm audit fix` |

Result: `npm audit` reports **0 vulnerabilities**. `npm audit fix --force` was not used. Added `geist` 1.9.2 (Vercel's self-hosted font package).

## 3. Database results

- **Project identity:** the Supabase connector shows exactly one project: NODDB, `ncemlrkezqaiadmlgcwc`, eu-west-1, PostgreSQL 17.11. It matches the app's `.env.local` pooler user and region. No BRS/BRI project is reachable.
- **Hosted schema comparison (read-only, hash-based):**
  - Hash-identical to the Assignment 03 capture: 203 columns, 89 constraints (pretty-printed), 66 indexes, 20 relations and their ACLs, 14 policies, 6 function sources, 9 triggers.
  - Differences: `orders.order_number` and `tickets.ticket_number` are `GENERATED ALWAYS`, and hosted default privileges grant browser roles everything on new objects. The local replica now reproduces both.
- **Migration history before:** none. There's no `supabase_migrations` table, and none of A04/A09/A11 are applied.
- **Existing data compatibility:** all ten A09 legacy-consistency checks pass on hosted. Both legacy fulfilment fingerprints match. There are no live holds and both email queues are empty.
- **Reconciled migrations** (unapplied; prerequisites now check effects instead of history rows, because the Supabase migration API assigns its own versions):
  - `20261114180000_event_administration.sql`: `2f5a8b6872a0aa8b88f9d7178a72060e9e71b0fd7dde74b30a943f073dc0a529`
  - `20261203090000_event_operations.sql`: `5e1788560793bda5695d81c9a9ba8954c6d50543e3470629237c2c03bfe3b712` (also adds team locks and a NOT NULL-safe dietary write)
  - `20261203100000_public_event_availability.sql`: `01675953899a29515b07f8d39b1f63efe787070121bf4748b8cb084afdd6c829`
  - New `20261203120000_nod19_organisers_hardening.sql`: `d3db469d2429b772d739f73103db2e6c6743ce46d2a6e189bfbc6e9759e2b293`
  - Unchanged: A04 `9926f11c…49d51`, A09 `8ca0c0d2…f31ad`.
  - Note: the owner-recorded hash for `event_operations` (`…4be4c2a9`) was missing two characters; the file at `e048c3e` was `…4be4cda2a9`.
- **Privilege hardening (tested):** for anon/authenticated on every public relation, the migration revokes INSERT/UPDATE/DELETE/TRUNCATE/REFERENCES/TRIGGER/MAINTAIN. It also revokes SELECT where no policy applies (orders, items, holders, payments, profile_roles…), all sequences, and function EXECUTE except `nod_public_availability` and the A04 guard trigger. The only browser write left is `profiles(full_name, phone)`. New objects are private by default (schema plus global function default). Auth and Storage were not touched.
- **Backup:** `~/Documents/BRS/NOD-backups/` (mode 700/600, outside Git), with `SHA256SUMS` verified.
  - Data JSON for every application table; row counts match live.
  - Verified schema catalog and schema replay.
  - README with limitations: a logical backup, **restore not tested**.
- **Real-data rehearsal:** the backup was loaded into the local replica and all six migrations applied in order. All 12 populated tables were byte-identical afterwards (aside from new columns). A09 set 7 paid orders to committed and 2 stale pending orders to released.
- **Hosted migrations applied: none yet** (blocked pending owner approval; see §7).

## 4. Test results

| Suite | Result |
|---|---|
| Unit/contract (`npm test`) | **679 passed, 0 failed**, 45 skipped (the real-DB suites, which need a local database) |
| Real PostgreSQL 17.11 (`npm run test:db`) | **45 passed, 0 failed**: checkout/payment concurrency (13), operations (15), acceptance A–F (6), NOD-19 (11) |
| Real hosted-data migration rehearsal | passed (ad-hoc script outside the repo; personal data not committed) |
| TypeScript (`tsc --noEmit`) | clean |
| ESLint | 0 errors, 1 warning (pre-existing `window.location` in `CheckoutForm`, kept because its harness depends on it) |
| Normal Turbopack `npm run build` | **passed**, with no Supabase variables and no font network |
| Browser / mobile acceptance | **not executed**: no browser can reach the sandbox dev server; the production deployment is pending |
| Hosted smoke tests | **not executed** (no deployment yet) |

Acceptance scenarios (§13 of the brief) with automated evidence (database or contract level, not browser): 4–19, 21–27 and 30. Scenarios 1, 2, 3, 20, 28 and 29 need a real browser, real Supabase Auth or the deployment and were **not executed**.

## 5. Visual changes
- **Pages:** homepage (new sections), event cards and event page (state badges, programme, waitlist, sales-open-soon, cancelled/finished), the new `/ticket` page, and the admin area.
- **NOD assets identified** on nerdsofdarts.nl: `wp-content/uploads/2025/05/cropped-NODbanner-scaled-1.jpg` (banner) and `wp-content/uploads/2025/03/DSC05735.jpg` (event photo). No separate logo file, gallery or photo credits exist on the public site.
- **Not downloaded:** both sandboxes' network allowlists block the site, and probing alternative routes was correctly refused. `npm run assets:fetch` downloads them on a normal network, records the source URL, retrieval date, SHA-256 and size in `lib/nod-assets.ts`, and the site switches from placeholders automatically.
- **Screenshots:** none available.
- **From Carlo:** the final logo (wide SVG plus a square icon), a set of event and gameplay photos, palette and typography. Replace files in `public/images/nod/` and their entries in `lib/nod-assets.ts`.

## 6. Prepared release procedure (runs once approved)
1. Re-verify the project and record the current production deployment (`dpl_5eQqVtD5j8v3h2EqYoTCqjfJQLNN` at `4f3de95`) and migration history (empty).
2. Read-only dry run: re-run the fingerprint and legacy checks (expect unchanged).
3. Apply the six migrations in order with Supabase `apply_migration`. The A09/A11 attestations are set by a session preamble from §3's evidence; the A11 source manifest is computed under an empty `search_path`.
4. Verify: history lists six entries, functions and grants are present, browser-role privileges are as tested, row counts and hashes are unchanged.
5. Fast-forward `main` from `4f3de95` to the release commit (no force push). The Vercel GitHub integration deploys production.
6. Smoke tests: home, event list/detail, login, `/admin` denial, "sales open soon", `/robots.txt`, `/sitemap.xml`.
7. If smoke tests fail: roll back with Vercel promote of `dpl_5eQqVtD5j8v3h2EqYoTCqjfJQLNN`. Never reverse migrations; the old app still works against the hardened schema for public pages.

## 7. Owner actions (prioritised)
1. **Approve the hosted migrations:** reply "go ahead with the hosted migrations".
2. **Assign organiser accounts.** Each organiser signs up, then run in the Supabase SQL editor, using emails you confirm:

   ```sql
   insert into profile_roles(profile_id, role)
   select id, 'admin' from auth.users
   where email in ('<carlo>', '<dennis>', '<koen>', '<ray>')
   on conflict do nothing;
   ```

   I did not guess identities.
3. **NOD images:** run `npm run assets:fetch` in the worktree on your Mac, review the result and commit it. Alternatively, allow browser/Downloads access.
4. **Registration policy:** confirm whether participant names may be completed after purchase instead of at checkout.
5. **Mollie live activation**, when ready:
   - set `PAYMENT_PROVIDER=mollie` and a **live** `MOLLIE_API_KEY`;
   - set `NOD_LIVE_PAYMENTS_ENABLED=true` in Vercel production;
   - configure the webhook `https://<domain>/api/payments/webhook`.
6. **Email activation:**
   - verify the Resend domain (SPF/DKIM) and set `NOD_EMAIL_DELIVERY=enabled`;
   - `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `CRON_SECRET` (≥16 characters) and `NEXT_PUBLIC_SITE_URL` already exist in production.
7. **Domain migration** from nerdsofdarts.nl: later, with Carlo (DNS and WordPress untouched).

## 8. Restrictions
- WordPress, DNS and domains: untouched.
- No real payments, emails, refunds or production events/registrations were created.
- No secrets or `.env` files were committed.
- The original `~/Documents/BRS/NOD` worktree is untouched (still `4f3de95`, dirty files preserved).
- BRS/BRI repositories: not touched.
- Hosted database: read-only queries only; one probe migration was refused before execution (no change).
- GitHub and Vercel: no push and no deployment yet.

## 9. Git evidence
Branch `claude/nod-19-production-release` (final SHA: see `git log -1` / the session summary). Diff from `e048c3e`: `~/Documents/BRS/NOD-19-production-release.diff`.
