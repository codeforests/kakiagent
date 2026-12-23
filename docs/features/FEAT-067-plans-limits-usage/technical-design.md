# Technical design: FEAT-067 — Plan stubs, limits, trial, downgrade preview, usage meter

> Implements: DSH-04, DSH-07, DSH-08 · Realizes: UC-37 (step 4: usage against plan limits), UC-34 (step 4 "the system enforces new limits"; 3a downgrade over limits) · Screens: SCR-APP-046 (new), banner 2 "Trial / plan limit" (design.md §4.3), SCR-APP-007, SCR-APP-023, SCR-APP-024, SCR-APP-026 and SCR-APP-036 (changed: upgrade prompt, "Paused" chips), SCR-APP-050 (changed: audit texts), SCR-OPS-003 (changed: downgrade preview, pending downgrade) (see [ui-design.md](ui-design.md)) · ADRs: ADR-005, ADR-010, ADR-012, ADR-014, ADR-018, ADR-021
> Status: designed · 2026-12-23 (M5 run: decisions D1–D12 taken under the M5 rule, logged in `docs/build/m5-decision-log.md` rows 92–99)

## 1. Intent

**Limits (DSH-04, SRS D2).** Each tenant's plan sets its limits: other channels live (Starter 1, Growth and Pro all), KB website pages (100 / 500 / 2,000), files (50 / 200 / 1,000), and plan features (proactive greetings from Growth, outbound webhooks and priority support on Pro). Seats are unlimited. Conversations have a monthly fair-use level (1,000 / 3,000 / 10,000, SRS D6) and are never cut off. Adding a website, uploading a file or chat export, or taking a channel live past a limit is refused with a `plan_limit` error, and the screen shows an upgrade prompt that links to Plan and usage. There is no payment: the prompt says to ask us, and an operator changes the plan (FEAT-070).

**Lifecycle (DSH-07, SRS D10).** A new tenant is on a 14-day Growth trial (already true since FEAT-070: unassigned = trial). When the trial ends the tenant keeps Growth limits until an operator assigns a plan, and the Owner and Admins see banner 2. When an operator assigns a plan whose limits the tenant's current usage exceeds, the change becomes a **pending downgrade** that takes effect after 7 days. The Owner gets an alert and, on Plan and usage, sees exactly which sources would pause and which channels would go offline, can change that choice within the new limits, and can apply it at once. When the date comes, the scheduler applies the Owner's choice, or the default choice if the Owner made none. Nothing is deleted: paused sources keep their pages and facts (hidden from visitors), and paused channels keep their setup. When the limits allow it again, the Owner resumes them. A downgrade that fits takes effect immediately, as today.

**Usage meter (DSH-08).** Plan and usage shows usage against each limit and the fair-use level, using the same counts that enforcement uses (one function, `planUsage`). The Owner is alerted once when a metric reaches 80 % and once at 100 % (once per month for conversations).

## 2. Codebase context

- **Plans** (`packages/tenancy/src/admin/plans.ts`, FEAT-070): `PLAN_TIERS`, `PLAN_FAIR_USE` (mirrored by SQL `ops_fair_use()`, 0063, with a test), `TRIAL_DAYS = 14`, `planState()` → `trial | trial_ended | assigned`. `tenants.plan` (default `growth`), `plan_assigned_at/by`. `admin/write.ts` `changePlan` writes the plan, the tenant chain entry `plan.changed` and `operator_audit` `tenant.plan_changed` in one transaction, refusing while deleting.
- **Current limits** are config, not plan: api `CRAWL_PAGE_LIMIT` (default 100, max 2,000) is every new website source's `page_limit`; `FILE_LIMIT` (50) is checked in `uploads.ts` and `kb/sources.ts` `createFileSource` (`countFileSources` counts kinds `file`, `spreadsheet`, `chat`) → `FileLimitError` → 409 `file_limit_reached`, which `add-files.tsx`/`add-chat.tsx` handle.
- **Sources** (`kb_sources`): `status queued|processing|ready|failed`, `pages_included` (current attempt), `page_limit`; crawl stops at `page_limit` (`ingest/crawl.ts`). `retrySource`, `deleteSource`. Facts carry `source_id`. Visitors read facts only through `visitor_facts` (0011), and `searchVisitorFacts` joins `visitor_chunks` to it (ADR-010).
- **Channels**: one `channel_connections` row per kind; `state live|offline`; `goLiveOne` (tenancy `readiness.ts`) is the only go-live path from the dashboard; email/Telegram setup inserts rows offline.
- **Conversations this month**: `ops_tenants()` counts `conversations.created_at` since the start of the calendar month in Asia/Singapore. This feature uses the same rule.
- **Notifications**: `notify(tx, …)`; never-muted kinds via `muteEvent` (`platform/notifications/kinds.ts`) and links in `links.ts`, as FEAT-010.
- **Registries** for any new tenant table: `TENANT_SCOPED_TABLES` + RLS case, `DSR_STORES`, `RETENTION_STORES`, `EXPORT_STORES`, `tenant_purge()` + DELETE for `kaki_tenant_purge` (FEAT-010).

## 3. API contracts (`packages/contracts/src/index.ts`, new section `// ---- Plans and usage (DSH-04, DSH-07, DSH-08; FEAT-067 §3)`)

**Shared (Zod-free, in `@kaki/tenancy/admin` `plans.ts`, re-exported by contracts):** `PLAN_LIMITS: Record<PlanTier, { channels: number | null; pages: number; files: number }>` (`channels` = live channels other than the widget; null = all), `PLAN_FEATURES: Record<PlanTier, { proactiveGreetings: boolean; webhooks: boolean; prioritySupport: boolean }>`, `PLAN_METRICS = ['conversations', 'pages', 'files', 'channels'] as const`, `DOWNGRADE_NOTICE_DAYS = 7`, `USAGE_ALERT_LEVELS = [80, 100] as const`.

- `UsageMetric { used: number, limit: number | null }` (for `conversations`, `limit` is the fair-use level).
- `PlanView { plan: PlanTier, state: PlanState, trialEndsAt | null, limits, features, usage: Record<PlanMetric, UsageMetric>, periodStart (SGT month start, ISO), pending: PendingDowngrade | null, paused: { sources: PausedSource[], channels: PausedChannel[] }, contact: string | null (config `SUPPORT_EMAIL`), canChoose: boolean (Owner) }`.
- `PendingDowngrade { id, from: PlanTier, to: PlanTier, effectiveAt, chosenAt | null, chosenBy: { userId, name | null } | null, version }`.
- `DowngradePreview { to: PlanTier, limits, sources: PreviewSource[], channels: PreviewChannel[], keep: { pages, files, channels } (totals of the current selection), fits: boolean }`; `PreviewSource { id, kind, name, pages, factsCount, createdAt, keep }`, `PreviewChannel { id, kind, state, keep }` (the widget is never listed).
- `PausedSource { id, kind, name, pages, pausedAt }`, `PausedChannel { id, kind, pausedAt }`.
- `PlanLimitError { error: 'plan_limit', metric: 'pages' | 'files' | 'channels', limit, used, plan }` (409). `file_limit_reached` is retired; the two dashboard pages switch to `plan_limit`.
- `Me.tenant.plan { tier, state, trialEndsAt | null, pending: { to, effectiveAt } | null }` (for banner 2 on every page).

**Dashboard** (`/api/v1`, `sessionFrom`; view: Owner and Admin, `settings.manage`; choices: Owner, capability `plan.choose`):
- `GET /plan` → `PlanView`.
- `GET /plan/downgrade` → `DowngradePreview` of the pending downgrade (404 `no_pending_downgrade`).
- `PUT /plan/downgrade { keepSourceIds: uuid[], keepChannelIds: uuid[], version }` (Owner) → `DowngradePreview`. 422 `over_limit { metric, limit, keep }` when the selection exceeds the new limits; 409 `state_changed` on a stale version; 404 `no_pending_downgrade`. Unknown or already-paused IDs → 400 `invalid_selection`.
- `POST /plan/downgrade/apply { version }` (Owner) → `PlanView`: applies now with the saved (or default) selection.
- `POST /plan/resume { kind: 'source' | 'channel', id }` (Owner) → `PlanView`. 409 `plan_limit` when there is no room; 404 when not paused. A resumed source is re-indexed only if it was mid-crawl (its current stage is re-queued); a resumed channel stays offline until the Owner takes it live as usual.
- Changed: `POST /kb/uploads`, `POST /kb/sources` (website, file, chat), `POST /channels/:id/live` and `POST /kb/sources/:id/retry` answer 409 `plan_limit`; retry and live of a paused item answer 409 `source_paused` / `channel_paused`.

**Operator** (`/ops/v1`, `opFrom`; writes need step-up):
- `GET /tenants/:id/plan-preview?plan=` → `{ plan, fits, over: { pages?, files?, channels? } (used vs limit), effectiveAt (now if fits, else now + 7 days) }`.
- `PUT /tenants/:id/plan` (FEAT-070) now answers `{ applied: boolean, pending: PendingDowngrade | null }` plus the detail; assigning a plan while one is pending replaces it (the old one `cancelled`).
- `DELETE /tenants/:id/plan/pending` (step-up) → cancels the pending downgrade (404 when none).
- `OpsTenantDetail.pendingDowngrade: PendingDowngrade | null`.

## 4. Schema changes (`0066_plans_limits.sql`, then `pnpm db:generate`)

- **`plan_downgrades`** (tenant-scoped, forced RLS): `tenant_id`, `id`, `from_plan`, `to_plan` (tier checks), `state pending|applied|cancelled`, `requested_by` (operator ID, FK set null), `requested_at`, `effective_at`, `keep_source_ids uuid[]`, `keep_channel_ids uuid[]` (null = default), `chosen_by` (user ID), `chosen_at`, `applied_at`, `applied_by text check in ('owner','scheduler')`, `paused_sources int`, `paused_channels int`, `version int`. Partial unique `(tenant_id) where state = 'pending'`. Grants: operator zone INSERT/UPDATE(state) /SELECT; dashboard SELECT, UPDATE (`keep_*`, `chosen_*`, `version`); export SELECT; `kaki_tenant_purge` DELETE.
- **`plan_usage_alerts`** (tenant-scoped): `tenant_id`, `metric`, `level smallint check in (80,100)`, `period text` (`YYYY-MM` for conversations, `stock` otherwise), `created_at`; PK `(tenant_id, metric, level, period)`. Written only by the sweep function.
- **`kb_sources.paused_at timestamptz`**, **`channel_connections.plan_paused_at timestamptz`** (null = not paused). Check: a paused channel is `offline`.
- **`visitor_facts`** re-created with `AND NOT EXISTS (SELECT 1 FROM kb_sources s WHERE s.tenant_id = f.tenant_id AND s.id = f.source_id AND s.paused_at IS NOT NULL)`; `GRANT SELECT (tenant_id, id, paused_at) ON kb_sources TO kaki_visitor_views`.
- **`plan_limit(plan text, metric text) RETURNS integer`** (IMMUTABLE; null = unlimited), mirrored by `PLAN_LIMITS` with a test as `ops_fair_use`.
- **`plan_usage_of(p_tenant uuid)`** (SECURITY DEFINER, NOLOGIN owner `kaki_plan_usage`, STABLE): returns `(metric, used)` for the four metrics, under the rules of §5.1. EXECUTE to the dashboard, operator and outbox zones. `ops_tenant()` keeps its own conversation count.
- **`plan_usage_sweep()`** (SECURITY DEFINER, owner `kaki_plan_timer`, EXECUTE `app_outbox`): for every tenant not deleting, computes usage against the effective limits (§5.1), inserts the missing `plan_usage_alerts` rows for each level reached and returns them as `(tenant_id, metric, level, used, limit)`; deletes `stock` rows whose metric fell below the level (re-arming them).
- **`plan_downgrade_apply(p_tenant uuid, p_id uuid, p_by text)`** (SECURITY DEFINER, owner `kaki_plan_apply`, EXECUTE dashboard and outbox zones): locks the row; refuses (`KP001`) unless pending; computes the default selection when `keep_*` is null (§5.2); sets `paused_at = now()` on website and file sources not kept and `state = 'offline', plan_paused_at = now()` on non-widget channels not kept; sets `tenants.plan = to_plan, plan_assigned_at = now(), plan_assigned_by = requested_by`; marks the row `applied` with counts. Returns the counts.
- **`plan_downgrades_due()`** (owner `kaki_plan_timer`, EXECUTE `app_outbox`): `(tenant_id, id)` of pending rows past `effective_at` for tenants not deleting (a suspended tenant's downgrade still applies: limits are not a service).
- Notification kinds `plan_usage`, `plan_downgrade_scheduled`, `plan_downgrade_applied` (never muted, Owner only); subject type `plan`. Audit actions below.
- Registries: both tables in `TENANT_SCOPED_TABLES` and the RLS suite; `DSR_STORES` (no personal data), `RETENTION_STORES` (kept for the tenant's life; `plan_usage_alerts` stock rows re-arm themselves), `EXPORT_STORES` (`plan_downgrades` without `requested_by`), `tenant_purge()` + DELETE grants.

## 5. Component design

### 5.1 Limits and usage (`packages/tenancy/src/limits.ts`, exported as `@kaki/tenancy/limits`)
- `effectivePlan(t)`: the current plan's limits, or per metric the lower of the current and pending plan's while a downgrade is pending (so nothing new is added that would pause in 7 days).
- `planUsage(tx, tenantId)` calls `plan_usage_of()`: **conversations** = conversations created since the SGT month start; **pages** = over non-paused website sources, `pages_included` when `ready`/`failed`, `page_limit` while `queued`/`processing` (a crawl in flight reserves its ceiling); **files** = non-paused sources of kind `file`/`spreadsheet`/`chat`; **channels** = live non-widget connections.
- `assertRoom(tx, tenantId, metric, adding)` throws `PlanLimitError` when `used + adding > limit`. Callers: `uploads.ts` and `createFileSource` (files, replacing `FILE_LIMIT`), `createWebsiteSource` (pages: refuses when no page is left; otherwise `page_limit = min(CRAWL_PAGE_LIMIT, limit − used)`), `retrySource` (re-reserves the website ceiling), `goLiveOne` for non-widget kinds (channels). `FILE_LIMIT` leaves the api config; `CRAWL_PAGE_LIMIT` stays as the per-crawl ceiling.
- `planFeature(tx, tenantId, feature)` for FEAT-030 (proactive greetings) and FEAT-053 (webhooks), which are not built yet (§8).
- `planView(tx, s)` assembles `PlanView`; `Me.tenant.plan` comes from the same `planState` + pending row.

### 5.2 Downgrades (`packages/tenancy/src/admin/downgrade.ts`; dashboard parts in `packages/tenancy/src/downgrade.ts`)
- `changePlan` (operator, `admin/write.ts`): compares `planUsage` with the target's limits. Fits → as today (immediate, `plan.changed`). Over → cancels any pending row, inserts a `pending` row with `effective_at = now + 7 days`, chain `plan.downgrade_scheduled { from, to, days }` + `operator_audit` `tenant.plan_changed` (detail `pending: true`), and `notify` `plan_downgrade_scheduled` to the Owner. An upgrade or a fitting plan while one is pending cancels it (`plan.downgrade_cancelled`). `cancelPending` (operator `DELETE …/plan/pending`) the same.
- **Default selection** (used by preview and apply when the Owner chose nothing): keep sources in creation order, oldest first, while both the page and file totals fit; then keep live non-widget channels by earliest `state_changed_at`, up to the limit. Offline channels are never paused (they cannot go live while over).
- `previewDowngrade(tx, tenantId)`, `saveSelection(tx, s, body)` (validates against the new limits, `version` compare-and-set, chain `plan.downgrade_choice_saved` with counts), `applyNow(tx, s, version)` → `plan_downgrade_apply(…, 'owner')`, chain `plan.downgrade_applied { pausedSources, pausedChannels, by }`, `notify` `plan_downgrade_applied`.
- `resume(tx, s, kind, id)`: `assertRoom` then clears `paused_at` (a source mid-crawl gets its current stage re-queued through `enqueueStage`) or `plan_paused_at`; chain `plan.source_resumed` / `plan.channel_resumed`. Paused sources refuse retry; paused channels refuse go-live.
- The ingest stage runner skips a paused source's queued stage jobs (they stay `queued`/`processing` until resumed).

### 5.3 Workers (scheduler `plan-timers.ts`, `PLAN_SWEEP_MS`, default hourly)
- `plan_downgrades_due()` → for each, `plan_downgrade_apply(…, 'scheduler')` in its own transaction with the chain entry and `plan_downgrade_applied` alert (one failing tenant doesn't stop the others).
- `plan_usage_sweep()` → `notify` `plan_usage` to the Owner per returned row (`dedupeKey` = tenant, metric, level, period), subject "You've used 80 % of your files" style texts in platform templates.

### 5.4 API (`apps/api/src/plan.ts` `registerPlanRoutes`; operator routes in `operator.ts`)
- Routes of §3; `PlanLimitError` → 409 `plan_limit` in `app.ts`'s error handler (replacing `FileLimitError`); `SUPPORT_EMAIL` optional in api config and `.env.example`.

### 5.5 UI (session 2; ui-design.md)
SCR-APP-046 at `/settings/plan`, banner 2, upgrade prompts on Add website / Add files / Add chat export / Channels, "Paused" chips on Knowledge sources and Channels, audit texts, operator preview and pending card. The operator's `FairUseMeter` becomes `Meter` in `@kaki/ui` (both apps use it).

## 6. Acceptance criteria

- **AC-1** (DSH-04 limits, SRS D2) `PLAN_LIMITS`/`PLAN_FEATURES` match D2; `plan_limit()` mirrors them (test). A trial or trial-ended tenant gets Growth limits.
- **AC-2** (DSH-04 "enforced with an upgrade prompt") On Starter: the 51st file upload ticket and file source → 409 `plan_limit` (`files`, 50, 50); a website source with 100 pages used → 409 `plan_limit` (`pages`); with 60 used, the new source's `page_limit` is 40; a second non-widget channel going live → 409 `plan_limit` (`channels`); the widget always goes live. Seats are not limited (an invitation still works). Conversations are never refused over fair use.
- **AC-3** (DSH-08 "figures match the enforcement") `GET /plan` usage equals the counts `assertRoom` uses in the same fixtures (paused sources excluded, in-flight crawls reserved, SGT month boundary for conversations). Agents get 403; Admins see `canChoose: false`.
- **AC-4** (DSH-08 alerts) The sweep notifies the Owner once at 80 % and once at 100 % per metric (conversations once per SGT month; stock metrics re-arm after falling below the level); a second sweep sends nothing; deleting tenants are skipped.
- **AC-5** (DSH-07 trial, SRS D10) A tenant 13 days old reads `trial` with `trialEndsAt`; at 15 days `trial_ended` with Growth limits; `Me.tenant.plan` carries both for banner 2.
- **AC-6** (DSH-07 "Owner sees what will be paused before a downgrade takes effect"; UC-34 3a) An operator assigning Starter to a Growth tenant over its limits creates a pending downgrade 7 days out (the plan is unchanged until then), notifies the Owner, and writes the chain and operator audit. `GET /plan/downgrade` lists exactly the sources and channels the default selection would pause. A fitting downgrade or an upgrade applies at once.
- **AC-7** (DSH-07 "chosen by the Owner") The Owner saves a selection within the limits (200); over → 422 `over_limit`; stale → 409; Admin → 403. The preview reflects it. Apply now pauses exactly the unselected items and sets the plan. While pending, new additions are held to the lower limits.
- **AC-8** (DSH-07 "nothing is deleted") After apply: every source, page, fact and channel row still exists (counts equal before and after); facts of paused sources are absent from `visitor_facts` and from `searchVisitorFacts`; paused channels are offline and refuse go-live (`channel_paused`); paused sources refuse retry. The scheduler applies a due downgrade once with the default when the Owner chose nothing.
- **AC-9** (resume) After an upgrade the Owner resumes a source (its facts reach visitors again) and a channel (it can go live); without room → 409 `plan_limit`. Chain entries for each.
- **AC-10** (registries, ADR-005/014) Both tables in `TENANT_SCOPED_TABLES`, the RLS suite, `DSR_STORES`, `RETENTION_STORES`, `EXPORT_STORES`, `tenant_purge()` (their tests pass). Chain entries hold codes and counts only.
- **AC-11** (SCR-APP-046, banner 2, prompts, SCR-OPS-003; NFR-09) The screens follow ui-design.md at 1440 and 375 px, axe-clean (E2E in CI): the second tenant's Owner sees usage; an operator schedules a downgrade (preview shown first); the Owner sees banner 2 and the preview, changes the choice, applies, sees the paused list; an upload past the limit shows the prompt; the operator restores the plan and the Owner resumes.

## 7. Decisions

- **D1** Channel limit = live channels other than the widget; setting up a second channel is allowed, taking it live is not. "Disconnected" (DSH-07) = taken offline and marked paused, with credentials and settings kept, so "nothing is deleted" also holds for channel setup. Rejected: deleting credentials (reconnect work for the Owner, and contradicts "nothing is deleted").
- **D2** A paused source's facts stay in the KB (staff see them, marked paused) but don't reach visitors (`visitor_facts`), and the source doesn't crawl or retry. Rejected: pausing only re-crawls (the tenant would keep serving 2,000 pages on Starter, so the limit would mean nothing).
- **D3** KB pages = included pages of website sources; spreadsheet rows and file pages don't count (files count as files). An in-flight crawl reserves its `page_limit`.
- **D4** A downgrade over limits waits 7 days (`DOWNGRADE_NOTICE_DAYS`) so the Owner can choose; the Owner can apply sooner; an operator can cancel. Rejected: applying at once with a default (the Owner would not see it first, DSH-07 criterion).
- **D5** Default selection: oldest sources first, then the longest-live channels. Predictable and keeps what the tenant built first.
- **D6** Resuming is manual and Owner-only; an upgrade doesn't auto-resume (a channel going live without the Owner would surprise visitors and staff).
- **D7** Plan and usage is visible to Owner and Admin; only the Owner chooses, applies and resumes (UC-34 3a names the Owner). No re-auth: not in the AUTH-03 list, and nothing is deleted.
- **D8** Alerts for all four metrics at 80 % and 100 %, Owner only, never muted; conversations once per SGT month.
- **D9** No billing: the upgrade prompt says "Ask us to change your plan" with `SUPPORT_EMAIL` when set.
- **D10** Plan features (proactive greetings, webhooks) are declared and readable through `planFeature`, enforced by FEAT-030 and FEAT-053 when they're built; priority support is a label only.
- **D11** `file_limit_reached` and api `FILE_LIMIT` are replaced by `plan_limit` and the plan's file limit.
- **D12** UI built code-native from ui-design.md, no mockup (the screen reuses existing components); Home's usage meter (SCR-APP-013) is FEAT-065's, reading `GET /plan`.

## 8. Escalations and open items

- Ken's review: D1 (channels offline, not disconnected), D2 (paused facts hidden from visitors), D4 (7-day notice).
- FEAT-030 and FEAT-053 must call `planFeature` (added to their plan rows' notes via this design; recorded in pending actions).
- FEAT-065 renders the Home usage meter from `GET /plan` (DSH-08 partial until then on SCR-APP-013).
- A real billing integration is out of scope (SRS D2 "no payment processing").

## 9. Self-check

Every AC traces to DSH-04, DSH-07, DSH-08, UC-34 or UC-37. Tenant IDs come from the session or the operator's path with step-up; cross-tenant work only in NOLOGIN-owned functions (`kaki_plan_usage`, `kaki_plan_timer`, `kaki_plan_apply`); no BYPASSRLS (ADR-005). Facts still reach visitors only through `visitor_facts`, now narrower (ADR-010). Chain entries carry codes and counts (ADR-014). Alerts go through `notify` in the same transaction (ADR-012). No model call, no widget change, no new dependency, five runtime roles unchanged.
