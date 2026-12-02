# NOD — Overnight development handover (2–3 December 2026)

Programme NOD-11R → NOD-18 · Agent session started 2 Dec 2026 19:02 (Europe/Amsterdam)

## 1. Executive summary

**Starting state.** `/Users/blackravenstudios/Documents/BRS/NOD` on `qwen/nod-development` at `4f3de9576d3e89275b246752ff45e94373b2100c` (same as `main` and `origin/main`), clean apart from 19 untracked Assignment 11 files (admin pages/APIs, `lib/admin-*`, the A11 migration, 7 test files, 2 docs). No stash, no other worktrees.

**Final state.** Branch `claude/nod-overnight-20261202` in a separate worktree at `/Users/blackravenstudios/Documents/BRS/NOD-overnight-worktree`. It holds 8 local commits on top of `4f3de95` (this report is the last one). The original working directory is unchanged: same branch, same HEAD, and the same untracked files byte for byte (checksums in §9). Nothing was pushed, merged or deployed.

**What now works (locally verified).**
- All five proposed migrations (A04, A09, A11 and two new ones) were **executed for the first time on real PostgreSQL 17.11** and apply cleanly in order. The database was rebuilt locally from the read-only Assignment 03 catalog.
- Real-database evidence for the financial core:
  - Concurrent buyers can't oversell an event or a ticket type.
  - Duplicate and concurrent payment callbacks issue tickets exactly once.
  - Amount mismatches and reused payment IDs are rejected.
  - A late payment after expiry is fulfilled only if capacity remains; otherwise it goes to reconciliation.
  - Cancelled, draft and completed events accept no checkouts.
- Event operations for staff, gated by capability and audited:
  - Inventory dashboard and order overview/detail with reconciliation warnings.
  - Participant overview and per-event registration requirements.
  - A restricted dietary view whose every access is logged.
  - Duplicate-safe QR or ticket-number check-in, with corrections audited.
  - Teams with Red/Yellow/Blue/Green colours and a balanced distribution you preview before applying.
  - Games, and a schedule with publication control and conflict warnings.
  - Waitlist and a change history.
- Participant portal (`/account/tickets`): QR check-in code, team, personal programme, and self-service details.
- Public event page:
  - Honest sold-out state and a waitlist form.
  - Published programme.
  - SEO metadata and schema.org Event data.
  - robots/sitemap rules, plus a read-only venue display mode.
- The Mollie webhook no longer uses floating point for amounts.

**Overall readiness.** The platform is **functionally complete for local, synthetic use, but not commercially launchable.** The local validation is real: 34 real-PostgreSQL tests, 666 unit/contract tests, typecheck, lint and build all pass. Hosted readiness needs the owner-gated steps in §7 and the blockers below.

**Critical remaining blockers**
1. Migrations A04, A09, A11 and the two new ones have never run against hosted Supabase. Hosted compatibility is unproven because the local baseline is a reconstruction (§5.3).
2. **Hosted writes are intentionally disabled.** Administration, operations, participant self-service and waitlist POST/PATCH routes return 503 when `NODE_ENV=production`, following the existing A10/A11 release policy. Activating them is an explicit owner decision plus a code change.
3. **Live payments are disabled.** Mollie needs credentials, a review of the existing create/webhook routes, and a live webhook URL. The production payment route currently returns 503.
4. Transactional email (Resend outbox) is not activated. Only the claim-link email flow exists; the other emails in §7.5 don't exist yet.
5. No browser or mobile verification was possible from this sandbox (§4.4).

## 2. Work package results

| Package | Status | Actual status |
|---|---|---|
| NOD-11R Recovery | **Completed** | Untracked A11 work snapshotted with checksums and committed unchanged (`61e037d`). Baseline: 647 tests (646 passed; the 1 failure was environmental, §4.1). `tests/admin-contract.test.mjs` verified intact: 8/8 tests execute, no corruption. |
| NOD-12 Event administration | **Partially completed** | A11 already provides create/edit, publication validation, lifecycle (draft→published→sold_out/completed/cancelled), locations, ticket categories and the dashboard; now verified on real PostgreSQL. Added: event-context operations navigation, cancellation impact ("remaining financial/operational actions"), and an audit trail of status/capacity/price changes. **Not done:** free-text search in the event list (status filter only); image upload (URL only); a separate "archived" state (A11 deliberately treats *completed* as archive-equivalent). |
| NOD-13 Tickets, inventory, capacity | **Completed** | Ticket types via A11. Inventory overview (confirmed, pending, expired holds, in reconciliation, issued, cancelled, available) per type and per event. Event- and type-level capacity enforced in SQL and proven under concurrency. Reservation expiry is count-based, so no worker is needed. Waitlist only when actually sold out, deduplicated, enumeration-safe, with a manual follow-up workflow (no emails, no promises). |
| NOD-14 Checkout & payment | **Partially completed** | DB lifecycle (A09) verified for every §7.7 case except a crash between provider payment creation and local persistence (not simulated). Server-side pricing verified: client price fields are rejected. Exact decimal handling in the webhook and payment creation. Order overview/detail with masked provider IDs and no editing of financial history. **Not done:** a structural review/rewrite of the legacy Mollie create/webhook routes (they still rely on `metadata.order_id` and are guarded by A09's payment gate); refund/"refund pending" workflow; reconciliation *actions* (view only); a browser walk-through of the checkout journey. |
| NOD-15 Participants, claiming, check-in | **Mostly completed** | Participant overview without contact/dietary data; bounded registration requirements (claim/phone/dietary confirmation); restricted, audited dietary view; CSV export with minimal fields (formula-injection safe); participant portal and self-service (own tickets only, before the event); atomic check-in (ticket number, QR `NOD1:<uuid>` token, manual) with exactly-once semantics under concurrency; owner/admin correction with mandatory reason. Existing A04 claim RPC exercised once on real PostgreSQL (valid claim, re-use rejected, guessed token rejected). **Not done:** a purchaser UI to re-distribute claim links (still via the existing email outbox); camera scanning (hardware QR scanners and manual entry work). |
| NOD-16 Teams, schedules, games | **Completed** | Event teams on the existing configurable `team_colours`; one assignment per participant per event (existing unique key); move/remove; sizes; unassigned count; distribution with preview, stale-preview guard and no overwrite of manual assignments; reusable games linked per event; schedule with teams, location, game, publish flag, private notes (separate private table) and team/location overlap warnings (never auto-rearranged); personal programme distinguishes my team, everyone and other teams; display mode at `/display/<slug>` (published data only). Team colours aren't shown on the public display because team names aren't public under current RLS. |
| NOD-17 Website | **Partially completed** | Event page: sold-out state, waitlist, hiding sold-out types, programme, per-event title/description/canonical/Open Graph, Event JSON-LD from known fields only; robots disallows private routes; sitemap of public pages and events; "My tickets" in navigation. **Not done:** homepage and visual-identity redesign — **no approved NOD logo, photography or palette exists in the repository or the BRS folder** (`public/branding/README.md`: pending Carlo approval), so placeholders remain; cancelled/completed events still disappear from public pages (published-only RLS and projection, an owner decision); analytics unchanged (none present). |
| NOD-18 Acceptance & readiness | **Partially completed** | Programme §12 scenarios A–F automated against real PostgreSQL (§4.2); RLS/privilege isolation verified at database level; migration documentation, deployment sequence and checklist below. **Not done:** browser/mobile acceptance, hosted verification, email activation. |

## 3. Technical changes

### 3.1 Routes
New pages:
- `/admin/events/<id>/ops/{overview,orders,participants,checkin,teams,schedule,waitlist,audit}`
- `/admin/orders`, `/admin/orders/<id>`
- `/account/tickets`
- `/display/<slug>`
- `/robots.txt`, `/sitemap.xml`

New APIs:
- `/api/admin/ops/[...path]` (GET/POST)
- `/api/account/tickets` (GET/PATCH)
- `/api/waitlist` (POST)

Modified:
- `/admin/[[...section]]`: staff gate for operations pages.
- `/api/admin/session`: staff with any capability can open the operations shell.
- `/events/[slug]`: availability, programme, waitlist, metadata.
- `/api/payments/webhook` and `/api/payments/create`: exact amounts.

### 3.2 Components and libraries
New:
- `components/admin/OpsWorkspace.tsx`, `TicketPortal.tsx`, `WaitlistForm.tsx`
- `lib/ops-contract.ts` (pure input contracts), `lib/ops-auth.ts` (Auth + capability verification, error mapping)
- `lib/money.ts` (exact cents)
- `lib/time.ts` (Europe/Amsterdam display/editing; timestamps stay `timestamptz`)
- `lib/public-operations.ts`

Modified:
- `AdminWorkspace.tsx`: operations/check-in/orders links and event-context navigation.
- `SiteHeader.tsx`: "My tickets".

### 3.3 Database
**`20261203090000_event_operations.sql`**
- Private schema `nod_ops_private` with these tables, all with RLS enabled and every grant revoked: `audit_log`, `event_settings`, `ticket_registration`, `schedule_notes`, `waitlist`.
- `event_schedule` gains `published` (existing rows stay published; new rows default to draft), `location` and `updated_at`.
- New table `event_schedule_teams`.
- Public schedule policy replaced, so only published entries of published/sold-out/completed events are visible.
- Write privileges revoked from browser roles on schedule, teams, assignments, colours, games, event_games and tickets (defence in depth; RLS already denied them).
- Inserts reference colours Red/Yellow/Blue/Green with `ON CONFLICT DO NOTHING`.
- Audit triggers on `events` and `ticket_types`.
- 26 public functions, all `SECURITY DEFINER SET search_path=''`, with EXECUTE granted to `service_role` only (plus 12 private helpers with no grants). Each re-authorises the actor:
  - `nod_ops_inventory`, `nod_ops_orders`, `nod_ops_order`, `nod_ops_participants`, `nod_ops_save_event_settings`, `nod_ops_dietary`
  - `nod_ops_checkin`, `nod_ops_checkin_undo`
  - `nod_ops_teams`, `nod_ops_save_team`, `nod_ops_delete_team`, `nod_ops_assign_team`, `nod_ops_distribute_teams`
  - `nod_ops_games`, `nod_ops_save_game`, `nod_ops_link_game`
  - `nod_ops_schedule`, `nod_ops_save_schedule_entry`, `nod_ops_delete_schedule_entry`
  - `nod_participant_tickets`, `nod_participant_update`
  - `nod_waitlist_join`, `nod_ops_waitlist`, `nod_ops_waitlist_update`
  - `nod_ops_audit`, `nod_ops_capabilities`

**`20261203100000_public_event_availability.sql`**
- `nod_public_availability(uuid)`: sold-out booleans for published events only, executable by anon. Returns no counts and no personal data.

**Not edited:** A04, A09 and A11 migrations are byte-identical to the recovered files.

### 3.4 Permissions (no new roles)
The capability map uses the existing `user_role` enum:

| Role | Capabilities |
|---|---|
| owner, admin | Everything, including dietary data, check-in corrections, waitlist management and event settings |
| **editor** | Check-in staff: participants (no contact/dietary data), check-in, teams, schedule, inventory, waitlist read |
| **finance** | Orders, inventory, audit history |

A11 screens remain owner/admin only. **Owner decision needed:** whether "editor" is the right home for check-in staff.

### 3.5 Dependencies
Added:
- `qrcode` 1.5.4 (runtime, MIT), for ticket QR codes.
- `pg` 8.23.1 (dev), for real-database tests.
- `@types/qrcode` (dev).

Verified versions: Next.js 16.3.8, React 19.2.8, supabase-js 2.117.2, TypeScript 5.9.3.

### 3.6 Payment integration
- `decimalStringToCents` (strict `^\d+\.\d{2}$`) replaces `parseFloat`.
- `centsToDecimalString` replaces `/100 .toFixed(2)`.
- No change to provider flow, keys or activation. Production payment routes still fail closed.

### 3.7 Architectural decisions
1. All new authority sits in SQL functions that re-check the actor. The server passes only the Supabase-verified user id, never a client-supplied one; routes are thin and allow-listed.
2. Sold-out is *computed* from inventory, so the event stays `published` and visible. Using the `sold_out` status hides the event under current public RLS. Recommendation: don't use it until §8 item 7 is decided.
3. Dietary data is held back from every list and export; it's only in a restricted, audited view.
4. Private schedule notes live in a private table, because column-level hiding on a publicly readable table is fragile.
5. Same production write freeze as A11, deliberately, rather than silently loosening a reviewed policy.

## 4. Testing

### 4.1 Baseline (before changes)
- `node --test`: 647 tests, 646 passed, 1 failed, 0 skipped.
- The failure, `Git index contains no environment files…`, is environmental. In a fresh worktree `.next/` doesn't exist, and `.gitignore`'s `/.next/` pattern only matches an existing directory. It passes once a build has created `.next` (647/647). No assertion was changed.
- `tsc` needs `npx next typegen` first (global `LayoutProps`); after that it's clean.
- ESLint: 0 errors, 2 pre-existing warnings.

### 4.2 Final results

| Suite | Executed against | Pass | Fail | Skipped |
|---|---|---|---|---|
| `npm test` (unit/contract/static, 700 tests) | Mocked Supabase, simulated payment provider | 666 | 0 | 34 (the DB suites below, which skip without a database) |
| `npm run test:db` → `checkout-payment.db.test.mjs` | **Real local PostgreSQL 17.11** | 13 | 0 | 0 |
| `event-operations.db.test.mjs` | **Real local PostgreSQL 17.11** | 15 | 0 | 0 |
| `acceptance-scenario.db.test.mjs` (Scenarios A–F) | **Real local PostgreSQL 17.11** | 6 | 0 | 0 |
| TypeScript (`tsc --noEmit`) | — | clean | | |
| ESLint | — | 0 errors, 2 pre-existing warnings | | |
| Production build | — | **passed** (see §4.4) | | |

New unit tests:
- `tests/ops-contract.test.mjs`: contracts, money round-trip, Amsterdam DST, check-in references, prototype-injection rejection.
- `tests/ops-route.test.mjs`: Auth-only actor id, production freeze, same-origin, error masking, no DB call on invalid input, participant and waitlist privacy.
- `tests/admin-page.test.mjs`: three new staff-gate tests. Existing harness extended with the new mocks; no assertions removed.
- `tests/visitor-navigation.test.mjs`: `/account/tickets` added to the allowlist of implemented routes.

### 4.3 How to run the real-database tests
Use a disposable local PostgreSQL 17 (any install; this session used the `@embedded-postgres` binaries outside the repo):

```
NOD_ALLOW_LOCAL_DB_TESTS=1 NOD_LOCAL_DB_URL=postgres://postgres:<local-password>@127.0.0.1:<port>/postgres npm run test:db
```

- Each suite creates and drops its own `nod_scratch_*` database.
- Non-loopback hosts are refused.
- The harness supplies the reviewer attestations the migrations require (quiesced writers, legacy reconciliation, A11 source manifest computed from the scratch database). **On hosted Supabase these must be supplied from an independent review, never computed from the target.**

### 4.4 Limitations (read before trusting the results)
- **Reconstructed baseline.** The repository has no initial schema migration. `tests/sql/local/00-reconstructed-hosted-baseline.sql` is generated by `scripts/local-db/reconstruct-hosted-baseline.mjs` from the read-only A03 catalog (columns, constraints, indexes, policies, ACLs, triggers, verbatim function sources) and the A11 enum evidence. Approximations:
  - Supabase `auth`/roles are minimal stubs.
  - `orders.order_number`, `tickets.ticket_number` and `nod_config.id` are assumed to be identity columns.
  - Local `postgres` is a superuser; hosted is not.
- Concurrency is real (parallel connections against PostgreSQL row locks). PostgREST, real Supabase Auth and the network path were **not** exercised.
- **Build.** The sandbox blocks `fonts.googleapis.com`, so `next/font/google` can't fetch Geist. The build was verified with `next build --webpack`, Next's own `NEXT_FONT_GOOGLE_MOCKED_RESPONSES` test hook (placeholder font) and synthetic non-secret Supabase variables. **The default Turbopack build (what Vercel runs) wasn't verified here.** Run `npm run build` on a normal network before deploying.
- **No browser, mobile-viewport or accessibility testing was executed.** The dev server runs in the sandbox VM, which your Mac's browser can't reach. UI accessibility rests on code review only: labels on every control, `role=status/alert`, status text plus icons (not colour alone), focusable native controls, `min-h-11` touch targets, `overflow-x-auto` tables.
- No hosted infrastructure or live Mollie was used. Development payment mode wasn't exercised over HTTP; the payment DB lifecycle was exercised directly.

## 5. Deployment preparation

### 5.1 Migration order and checksums (SHA-256)
1. `20261113141232_secure_participant_ownership.sql`, A04: `9926f11c8fe3657e2cce822d8c5c2dc7ba7f92755473b87f5decbecbda149d51`
2. `20261114140000_atomic_checkout_inventory.sql`, A09: `8ca0c0d292a3c79a22e4c3f9ff462644ada54342144d936a294848d1a44b7c27`. Requires session settings `nod.checkout_capacity_semantics`, `nod.checkout_legacy_reconciled`, `nod.checkout_writers_quiesced`.
3. `20261114180000_event_administration.sql`, A11: `244c141d29aeeb215f590c948c51dbabba2eff1455ad4f8954e46f4f6aaf31ad`. Requires `nod.admin_legacy_attested`, `nod.admin_writers_quiesced` and an **independently reviewed** `nod.admin_source_manifest`. The manifest must be computed with an empty `search_path`; this session found that a manifest computed with the default path never matches.
4. `20261203090000_event_operations.sql`: `e2acaea3f3d2e6c0634fb219e19725581a62b62d2e360bb8fc18a67be4cda2a9`
5. `20261203100000_public_event_availability.sql`: `670ba327539e3bb22e4e30d0eb9a3e91414bc0b6cc53e3f13608888cdf0b1cfa`

No checksum mechanism exists in the repository; the hashes above are the record.

Operational impact of migration 4:
- Brief `ACCESS EXCLUSIVE` locks while columns are added and policies replaced.
- Existing schedule rows remain public.
- Four team-colour rows are inserted if absent.
- Triggers add one audit insert per event/ticket-type update.

Rollback: there is no automatic down-migration. Drop the new functions, the schema `nod_ops_private`, `event_schedule_teams`, the triggers and the new columns, and restore the old schedule policy. Plan this with a backup.

### 5.2 Environment variables (names only)
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`
- `NEXT_PUBLIC_SITE_URL` (new: canonical URLs, robots and sitemap), `NOD_SITE_URL`
- `PAYMENT_PROVIDER`, `MOLLIE_API_KEY`, `ENABLE_DEVELOPMENT_PAYMENTS` (never in production), `CHECKOUT_RESERVATION_SECONDS`
- `TICKET_CLAIM_ENCRYPTION_KEY`, `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, `CRON_SECRET`
- Test only: `NOD_ALLOW_LOCAL_DB_TESTS`, `NOD_LOCAL_DB_URL`

### 5.3 Platform configuration
- **Supabase:** apply migrations 1–5 to a *separate staging project* first. Give staff `profile_roles` rows (owner/admin/editor/finance). Configure Auth redirect URLs for the Preview domain. Keep the Data API exposed only for `public`.
- **Mollie:** test API key on Preview. Webhook URL `https://<preview-host>/api/payments/webhook`. Redirect `/checkout/return`. Live key only after owner approval.
- **Email:** managed SMTP/Resend domain verification (SPF/DKIM); `RESEND_*` variables; scheduled call to `/api/cron/ticket-emails` with `CRON_SECRET`.
- **Vercel:** the variables above per environment, `NEXT_PUBLIC_SITE_URL` per environment, and protected Previews. The production domain is untouched.

### 5.4 Suggested sequence
1. Back up the hosted database.
2. Staging project: apply 1–5 with reviewed attestations.
3. Run `npm run test:db` against staging's PostgreSQL, if a disposable copy is available.
4. Push the branch, then create a protected Preview.
5. Run the manual checklist (§6).
6. Owner decision on activating writes, payments and email.
7. Production migration in a quiet window.
8. Domain cutover, later, separately.

Recovery: migrations are transactional, so a failed precondition rolls back fully. Keep A09/A11 attestation values and the backup reference with the change record.

## 6. Manual acceptance checklist (protected Preview)
- [ ] An admin signs in, verifies access at `/admin`, creates a draft event with a location, two ticket types and capacity, then publishes it. Publishing is refused while the description or tickets are missing.
- [ ] The event page shows the price, date and location (Amsterdam time) and the programme once published. A draft programme entry stays invisible.
- [ ] A guest buys three tickets (Mollie test mode). The total matches. The return page waits for confirmation; tickets appear only after the webhook. Refreshing the return page creates nothing extra.
- [ ] Order overview shows the order as paid, 3/3 issued, no warnings. Order detail masks the payment reference.
- [ ] A participant opens the claim link, signs up/in, claims the ticket, completes their details at "My tickets" and sees the QR code and team.
- [ ] Operations → Teams: create four teams, preview the distribution, confirm. Participants show their team.
- [ ] Check-in (editor account): scan the QR, see the green result; scan again, see "Already checked in". An admin undoes it with a reason; History shows both.
- [ ] Sell out a ticket type: the event stays visible, shows "Sold out" and the waitlist. Join twice: a single entry appears in Operations → Waitlist.
- [ ] Cancel the event: Overview lists the follow-up actions (refund decisions); no new checkout is possible; existing tickets are preserved.
- [ ] A signed-in non-staff user gets "Forbidden" on `/admin` and `/admin/orders`, and sees nobody else's tickets.
- [ ] On a phone: buy, claim, my tickets, check-in page and programme are usable without horizontal scrolling.

## 7. Remaining work

### 7.1 Release blockers
1. Apply and verify migrations on a staging Supabase with reviewed attestations, real Auth and PostgREST.
2. Owner-approved activation of hosted writes. Today every admin/ops/participant/waitlist write returns 503 in production by design.
3. Turbopack production build on a normal network, then browser and mobile acceptance (§6).
4. Hosted grants: the A03 catalog shows `anon`/`authenticated` holding **full DML privileges on most public tables**, with RLS (SELECT-only policies) as the only barrier. The new migrations revoke writes on the tables they touch. **Recommendation:** a reviewed migration revoking browser-role writes on every remaining public table.

### 7.2 Commercial launch requirements
- Review the Mollie create/webhook routes end to end, including unknown and conflicting statuses, refunds and chargebacks.
- Reconciliation *actions* for `payment_review` orders: refund vs. capacity override, audited.
- A refund workflow and statuses.
- Transactional emails: purchase confirmation, ticket distribution/claim invitation (exists via outbox), account activation and password recovery (Supabase Auth templates), event cancellation, important updates.
- Terms, privacy notice and cookie/consent review. There is no analytics today; keep personal data out of any future analytics.

### 7.3 Operational improvements
- Event-list text search.
- Attribution of A11 admin edits in the audit log (A11 RPCs don't pass an actor).
- Purchaser UI to resend or reassign claim links.
- Camera QR scanning.
- Public team names/colours on the display screen (needs a deliberate public projection).
- Showing cancelled/completed events publicly (RLS and projection change).
- Rate limiting on `/api/waitlist`.

### 7.4 Optional future enhancements
Offline check-in, an image upload pipeline, the homepage/visual identity once Carlo approves assets, advanced team balancing.

### 7.5 Privacy and retention recommendations
Where data is stored:
- **Purchaser data:** `orders.customer_email/phone`, `order_holders`.
- **Participant data:** `tickets.holder_*`, `dietary_requirements`, `nod_ops_private.ticket_registration`.
- **Authentication data:** Supabase `auth.users`, `profiles`.
- **Financial data:** `orders`, `order_items`, `payments`.
- **Operational history:** `nod_ops_private.audit_log`.
- **Waitlist:** `nod_ops_private.waitlist`.
- **Logs:** Vercel/Supabase platform logs.

Recommendations:
- Keep financial records for the statutory period (7 years for Dutch bookkeeping; confirm with your accountant).
- Delete or anonymise dietary requirements and phone numbers about 30 days after an event.
- Purge the waitlist after the event.
- Keep the audit log, but it holds no secrets: claim tokens and full payloads are never written.

No destructive retention job was implemented, pending an approved policy.

## 8. Decisions requiring owner approval
1. Check-in staff mapped to the existing `editor` role, finance to `finance` (§3.4).
2. Keep the production write freeze until activation; who approves activation, and when.
3. Default registration requirements per event (all off by default; name always required).
4. Dietary data retention (§7.5).
5. The four default team colours are inserted as reference data.
6. The schedule publication default: existing entries stay public; new entries start as drafts.
7. Whether the `sold_out`, `completed` and `cancelled` statuses should be publicly visible.
8. Replacement assets: logo, photography and palette (Carlo).

## 9. Git evidence
- **Original:** `qwen/nod-development` @ `4f3de9576d3e89275b246752ff45e94373b2100c`. Working directory untouched; 19 untracked files still present and byte-identical to the snapshot.
- **Snapshot:** `~/Documents/BRS/NOD-overnight-20261202-snapshot/` (`files/`, `sha256.txt`, `untracked-files.txt`, `git-status.txt`, `HEAD.txt`).
- **Development branch:** `claude/nod-overnight-20261202`, worktree `~/Documents/BRS/NOD-overnight-worktree`.
  - Its `node_modules` was installed on Linux; run `npm ci` there before using it on the Mac.
  - The worktree's `.git` links are rewritten to Mac paths at handover; if git reports a broken worktree, run `git worktree repair` from `~/Documents/BRS/NOD`.
- **Commits (oldest first):**
  - `61e037d` fix: recover existing NOD event administration development
  - `7badd73` test: real local PostgreSQL 17 harness and checkout/payment integrity tests
  - `e6e8b05` feat: event operations database layer
  - `51c8355` feat: event operations admin UI and APIs; exact payment amounts
  - `a8b1a1f` feat: participant ticket portal
  - `b677810` feat: public event availability, programme, waitlist, SEO; integrated acceptance scenario
  - `92353e7` feat: read-only event display mode
  - final: docs: overnight handover report (this file; its SHA is in `git log -1` and the session summary)
- Commit identity: `Claude (NOD overnight agent) <noreply@anthropic.com>`, passed per command; no git config was changed.
- Working tree status at handover: clean.
- **Exported diff:** `~/Documents/BRS/NOD-overnight-20261203.diff` = `git diff 4f3de95..<final>`, covering all recovered and new source; no environment files, secrets or `node_modules`.
- Outside the committed diff (local tooling only, not needed by the project): the embedded PostgreSQL binaries and the font/build helper scripts lived in the sandbox VM's home directory, not in your folders.

## 10. Restrictions confirmation

| Question | Answer |
|---|---|
| Hosted Supabase modified? | **No** |
| Hosted migrations applied? | **No** |
| GitHub updated (push/PR)? | **No** |
| Vercel deployed? | **No** |
| Real payments initiated? | **No** |
| Real emails sent? | **No** |
| Existing WordPress website modified? | **No** |
| BRS or BRI repositories modified? | **No** |

`.env.local` was never read or copied; only its variable names were listed. No credentials were created or exposed.
