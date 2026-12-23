# Technical design: FEAT-065 — Home dashboard: KPIs, "Needs you", KB health

> Implements: DSH-01, DSH-08 (Home usage meter part; FEAT-067 built the rest), KB-17 (the overdue count on Home), KB-18 (the open-items count on Home) · Realizes: UC-37 (step 1: open the home dashboard, data at most 5 minutes old; step 4 in part: usage against plan limits on Home) · Screens: SCR-APP-013 (Home, replaces the skeleton page) (see [ui-design.md](ui-design.md)) · ADRs: ADR-005, ADR-009, ADR-012, ADR-016 (not touched), ADR-021
> Status: designed · 2026-12-23 (M5 run: decisions D1–D10 taken under the M5 rule, logged in `docs/build/m5-decision-log.md` rows 102–107)

## 1. Intent

Home is the first screen after sign-in. Today it shows the setup card (FEAT-035), the incoming ownership notice (FEAT-010) and a "running locally" placeholder. This feature replaces the placeholder with the real dashboard (DSH-01):

- **KPI tiles** for the last 7 days against the 7 days before: conversations, AI resolution rate (SRS §1.4), escalations, leads (after-hours leads highlighted), and pending approvals (a current count). Each tile links to the filtered list.
- **"Needs you"**: the open escalations and pending approvals that wait for this person, most urgent first, and a row per Review queue with items (ux-foundations A5 principle 4: one consistent count).
- **KB health**: facts needing review, open conflicts, overdue facts (KB-17) and open corrections (KB-18), each linking to its queue.
- **Usage meter** (DSH-08's Home part): the four `GET /plan` meters for the Owner and Admins, linking to Plan and usage (FEAT-067 D12).

Data is computed live per request and refreshed by the page every 60 seconds and on realtime events, so it is never more than about a minute old (DSH-01 criterion: at most 5 minutes). Agents see their own stats only (UC-37 actors).

## 2. Codebase context

- **Home page** `apps/dashboard/src/pages/home.tsx` (90 lines): `HomePage` = h1, `IncomingTransferNotice`, `ContinueSetup` (Owner/Admin until first go-live), placeholder `EmptyState`, wizard toast. Keep the first two and the toast; drop the placeholder.
- **Analytics module** `packages/analytics` holds only the usage ledger and cost governor (`usage.ts`); deps `@kaki/db`, `@kaki/llm-gateway`; nothing imports it except workers. Architecture §5.2 gives it `metrics.*`: this feature adds `metrics.ts`. It may import `@kaki/tenancy` (no cycle: tenancy doesn't import analytics).
- **Existing counts to reuse, not re-derive:** kb `reviewSummary` (`GET /api/v1/kb/review/summary`, `ReviewSummary`: `needsReview`, `conflicts`, `overdueFacts`, `openCorrections`; capability `kb.manage`); `PlanView` from `GET /api/v1/plan` (capability `settings.manage`), with `usePlan` in `lib/plan.ts` and `Meter` in `@kaki/ui`; approvals' pending count (`usePendingApprovals`, `canApprove`).
- **Tables read** (all tenant-scoped, dashboard zone already has SELECT): `conversations` (`created_at`, `closed_at`, `contact_id`, `channel`), `messages` (`author = 'staff'`, `author_user_id`), `escalations` (`created_at`, `resolved_at`, `assignee_user_id`, `urgent`, `after_hours`), `approvals` (`status`, `created_at`, `decided_at`, `sla_due_at`, `urgent_at`, `kind`), `corrections` (`source_type = 'thumbs_down'`, `conversation_ref`), `leads` (`created_at`, `superseded_by`), `audit_entries` (`conversation.state_changed` with `to = 'human'` = a takeover; `subject_refs @> conversation:<id>`, as inbox `threadEvents`), `contacts.name`.
- **Opening hours**: tenancy `visitorTenantState(tx)` (used by coach in the dashboard zone) gives `hours`, `openOnPublicHolidays`, `holidays`; `openStatus(hours, openOnPublicHolidays, at, holidays).open`.
- **Indexes**: `conversations_tenant_created_idx` exists; nothing serves `closed_at`, `escalations.created_at` or `leads.created_at` per tenant.
- **Roles** (`@kaki/identity` `can`): Owner/Admin have `kb.manage`, `settings.manage`, `approvals.decide`; Agents have `inbox.read` and `approvalRights` when granted (`canApprove`).
- **Realtime**: `lib/realtime.ts` `onConversation` and the approval events already invalidate the inbox counts and `['approvals']`; Home's query joins those invalidations.

## 3. API contracts (`packages/contracts/src/index.ts`, new section `// ---- Home dashboard (DSH-01; FEAT-065 §3)`)

`GET /api/v1/home` (any member, `inbox.read`) → `HomeView`. One call for everything Home needs except the usage meter (which stays on `GET /plan`, so its figures are by construction the ones enforcement uses, DSH-08).

```ts
export const KpiCount = z.object({ value: z.int().min(0), previous: z.int().min(0) });
export const KpiRate = z.object({            // AI resolution: resolved ÷ closed (SRS §1.4)
  resolved: z.int().min(0), closed: z.int().min(0),
  previousResolved: z.int().min(0), previousClosed: z.int().min(0),
});
export const NeedsYouItem = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('escalation'), conversationId: z.uuid(), channel: ConversationChannel,
    contactName: z.string().nullable(), urgent: z.boolean(), afterHours: z.boolean(),
    since: z.iso.datetime({ offset: true }), mine: z.boolean() }),
  z.object({ kind: z.literal('approval'), approvalId: z.uuid(), approvalKind: z.enum(APPROVAL_KINDS),
    contactName: z.string().nullable(), slaDueAt: z.iso.datetime({ offset: true }), urgent: z.boolean() }),
]);
export const HomeView = z.object({
  scope: z.enum(['business', 'own']),                  // own = Agent (D3)
  generatedAt: z.iso.datetime({ offset: true }),
  windowStart: z.iso.datetime({ offset: true }),       // now − 7 days; previous = the 7 days before
  kpis: z.object({
    conversations: KpiCount,
    aiResolution: KpiRate.nullable(),                  // null for Agents (D3)
    escalations: KpiCount,
    leads: KpiCount.extend({ afterHours: z.int().min(0).nullable() }).nullable(), // null for Agents; afterHours null = no hours set (D6)
    pendingApprovals: z.object({ value: z.int().min(0), overdue: z.int().min(0) }).nullable(), // null when !canApprove
  }),
  needsYou: z.object({
    items: z.array(NeedsYouItem).max(10),              // ≤ 5 escalations then ≤ 5 approvals (D5)
    escalations: z.int().min(0), approvals: z.int().min(0),   // totals behind "View all"
  }),
  kbHealth: z.object({ needsReview: z.int(), conflicts: z.int(), overdueFacts: z.int(),
    openCorrections: z.int() }).nullable(),            // null without kb.manage
});
```

Errors: 401/403 as every dashboard route (`tenant_suspended`, `tenant_deleting` already mapped). No new error codes. `api.home()` in `apps/dashboard/src/lib/api.ts`.

## 4. Schema changes (`0067_home_metrics.sql`, then `pnpm db:generate`)

Indexes only; no new table, so no RLS, purge, DSR, retention or export registry change (D2).

- `conversations_tenant_closed_idx` on `conversations (tenant_id, closed_at) where closed_at is not null`.
- `escalations_tenant_created_idx` on `escalations (tenant_id, created_at)`.
- `leads_tenant_created_idx` on `leads (tenant_id, created_at)`.

Drizzle: the three `index(...)` entries in `schema.ts`.

## 5. Component design

### 5.1 Metrics (`packages/analytics/src/metrics.ts`, exported from `@kaki/analytics`)

`homeMetrics(tx, input: { tenantId, userId, role, canApprove, now }): Promise<Omit<HomeView, 'kbHealth'>>`. Plain SQL through Drizzle in the caller's `withTenant` transaction (RLS applies; every query also filters `tenant_id` explicitly, ADR-005). Windows: current = `[now − 7d, now)`, previous = `[now − 14d, now − 7d)`. `now` is a parameter (STATE.md: pass `now` to every dated query).

- **conversations** — business: `conversations.created_at` in the window. Own: distinct conversations with a `messages` row `author = 'staff' and author_user_id = me` created in the window (D3).
- **aiResolution** (business only) — conversations with `closed_at` in the window; resolved = none of: an `escalations` row for it; a `messages` row `author = 'staff'`; a takeover (`audit_entries` `conversation.state_changed`, `payload->>'to' = 'human'`, subject the conversation); an approval created at or before `closed_at` and not decided before it (`decided_at is null or decided_at > closed_at`); a `corrections` row `source_type = 'thumbs_down'` for it (AGT-15 isn't built yet; the clause is ready for it) (D4).
- **escalations** — business: `escalations.created_at` in the window. Own: the same with `assignee_user_id = me`.
- **leads** (business only) — `leads.created_at` in the window and `superseded_by is null`. `afterHours`: the current window's leads whose `created_at` falls outside opening hours by `openStatus` with the tenant's current hours (from `visitorTenantState`); null when hours aren't set (D6).
- **pendingApprovals** (when `canApprove`) — `status = 'pending'`; `overdue` = `sla_due_at < now`.
- **needsYou.items** — escalations: open (`resolved_at is null`); business: all; own: assigned to me or to nobody; order urgent first, then oldest `created_at`; first 5; `mine = assignee_user_id = me`; `contactName` from the conversation's contact. Approvals (when `canApprove`): pending, order `urgent_at is not null` first then `sla_due_at`; first 5; `urgent = urgent_at is not null and urgent_at <= now`. Totals count all, not just the 5.

`windowsOf(now)` (unit-tested) gives the two windows. Display rules (deltas, percentages) are the dashboard's (`lib/home.ts`, D8); the API returns raw counts.

### 5.2 API (`apps/api/src/home.ts`, `registerHomeRoutes(app, deps, sessionFrom)`, wired at the end of `app.ts`)

`GET /api/v1/home`: session → `can(role, 'inbox.read')` else 403. In one `withTenant(dashboardDb, tenantId, tx)`: `homeMetrics(tx, { tenantId, userId, role, canApprove: canApprove(s), now: new Date() })`, and when `can(role, 'kb.manage')` the four KB counts from kb `reviewSummary` (same function as `/kb/review/summary`, so the numbers match the Review badges). `HomeView.parse(...)`. Response header `Cache-Control: no-store`. No audit entry (a read of aggregates, as `/kb/review/summary`).

### 5.3 UI (session 2; ui-design.md)

- `lib/home.ts`: `useHome()` (`queryKey ['home']`, `refetchInterval: 60_000`, `refetchOnWindowFocus: true`); pure display rules `deltaOf(current, previous, goodWhen)` → `{ text, tone: 'success' | 'danger' | 'neutral', arrow }` (percent when previous ≥ 10, else the absolute difference; neutral when the change is under 2 % or zero; design.md `kpi-tile`), `rateOf(KpiRate)` → whole percent or null, `rateDelta` in percentage points, `needsYouText(item, now)`, `kpiLinks`.
- `lib/realtime.ts`: invalidate `['home']` wherever the inbox counts (`COUNTS_KEY`) and `['approvals']` are invalidated, and on socket reconnect.
- `pages/home.tsx` keeps `IncomingTransferNotice`, `ContinueSetup` and the toast, and renders `HomeDashboard`; parts in `pages/home-parts.tsx` (`KpiTiles`, `NeedsYou`, `KbHealth`, `UsageCard`).
- `UsageCard` uses `usePlan` and `Meter` (`@kaki/ui`), Owner/Admin only.

## 6. Acceptance criteria

- **AC-1** (DSH-01 conversations, escalations) With seeded conversations and escalations in both windows, `GET /home` returns the counts for `[now − 7d, now)` and `[now − 14d, now − 7d)`; rows exactly at a boundary fall in the later window; another tenant's rows never count (integration, two tenants).
- **AC-2** (DSH-01 AI resolution rate, SRS §1.4) Of closed conversations in the window, one each with an escalation, a staff message, a takeover audit entry, an approval pending at close and a thumbs-down correction are not resolved; one with none is; one whose approval was decided before close is resolved. `aiResolution` = `{resolved, closed}` accordingly; with no closed conversations `closed = 0` and the tile shows "—".
- **AC-3** (DSH-01 leads, after-hours highlighted) Leads in the window count once (superseded excluded); a lead created when the business was closed counts in `afterHours`; with no hours set `afterHours` is null and no highlight shows.
- **AC-4** (DSH-01 pending approvals; ux A5 one count) `pendingApprovals.value` equals the Approvals badge's pending count for the same tenant; `overdue` counts those past `sla_due_at`; an Agent without approval rights gets null and no approval items.
- **AC-5** (DSH-01 KB health; KB-17; KB-18) For an Owner or Admin, `kbHealth` equals `GET /kb/review/summary`'s `needsReview`, `conflicts`, `overdueFacts`, `openCorrections`; an Agent gets null.
- **AC-6** (UC-37 actors: Agent own stats) An Agent gets `scope: 'own'`: conversations they sent a staff message in, escalations assigned to them, no AI resolution, no leads, no KB health; their "Needs you" holds escalations assigned to them or to nobody.
- **AC-7** ("Needs you") Items: at most 5 open escalations (urgent first, then oldest) then at most 5 pending approvals (urgent first, then earliest SLA); totals count all; resolved escalations and decided approvals never appear.
- **AC-8** (DSH-08 Home part) An Owner or Admin sees the four usage meters on Home with the same figures as `GET /plan`, linking to Plan and usage; Agents don't see the card.
- **AC-9** (DSH-01 "at most 5 minutes old") Home refetches `['home']` every 60 s and on conversation/approval socket events; the page shows "Updated {time}" from `generatedAt`; an escalation raised while Home is open appears without a reload (E2E).
- **AC-10** (SCR-APP-013) Tiles link to the filtered lists (Inbox open/closed/escalated views, Leads, Approvals, Review queues); the new-tenant, loading, error and Agent states match ui-design.md; axe passes at 1440 and 375 (375 × 5000) for the Owner and the Agent view.

## 7. Decisions

- **D1** Computed live per request (indexed queries over 14 days), not from a rollup table. Rejected: a `metrics_daily` rollup now (a new tenant table with every registry, and a 5-minute job, for data an SME tenant can count in milliseconds). FEAT-066 owns rollups for long date ranges and may move Home onto them.
- **D2** Only indexes change (migration 0067); no new table, so no registry entries.
- **D3** Agent "own stats": conversations they replied in, escalations assigned to them, pending approvals only with approval rights. AI resolution and leads are business-wide numbers and are hidden from Agents; KB health and usage need `kb.manage`/`settings.manage` and are hidden too. Rejected: showing Agents business-wide numbers (UC-37 says own stats only).
- **D4** "Takeover" = a `conversation.state_changed` audit entry to `human`, or any staff message; "pending approval" = created before close and not decided before it; thumbs-down = a `thumbs_down` correction on the conversation, so AGT-15 plugs in without changing the metric.
- **D5** "Needs you" shows at most 5 escalations and 5 approvals with "View all" links, and Review as count rows; Review isn't itemised (it lives in KB health and the Review tab).
- **D6** After-hours leads use the tenant's current opening hours at the lead's creation time (no stored flag exists). Rejected: a new `leads.after_hours` column (a migration and a writer change in FEAT-049's paths for a highlight). A changed timetable re-labels past leads; holiday exceptions outside `visitorTenantState`'s horizon are ignored.
- **D7** Window: a rolling 7 days against the 7 days before, labelled "last 7 days". Rejected: calendar weeks (a Monday morning would show near zero).
- **D8** Display rules (`deltaOf`, `rateOf`) live in the dashboard's `lib/home.ts`; the API returns raw counts so FEAT-066 and CSV exports can reuse them.
- **D9** The usage meter reads `GET /plan` rather than copying usage into `HomeView` (DSH-08 "figures match the enforcement"; FEAT-067 D12).
- **D10** UI built code-native from ui-design.md following FEAT-076's approved Harbour v2 KPI look; no new mockup.

## 8. Escalations and open items

- Ken's review (non-blocking): D1 (live counts), D3 (what Agents see), D6 (after-hours by current hours).
- FEAT-066 (analytics) may introduce rollups; if it does, Home can read today's partial day live and the rest from rollups.
- AGT-15 (visitor thumbs) isn't built: the thumbs-down clause has no producer yet.

## 9. Self-check

Every AC traces to DSH-01, DSH-08, KB-17, KB-18 or UC-37 step 1/4. Tenant ID from the session only; queries in `withTenant` on the dashboard zone with explicit `tenant_id` filters (ADR-005). No writes, no side effects, so no outbox (ADR-012). No PII leaves the tenant: contact names go only to members who can read the inbox. No model calls. The widget is untouched (ADR-016). No new tenant table (registries unchanged).
