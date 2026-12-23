# Technical design: FEAT-066 — Insights: analytics with date range and CSV; approval analytics

> Implements: DSH-02 (visitor feedback part: thumbs-down counts only until FEAT-031 adds thumbs up and ratings), APR-05 · Realizes: UC-37 (step 2: filter analytics by date and export CSV; Agent own stats) · Screens: SCR-APP-034 (Insights, replaces the `/insights` placeholder) (see [ui-design.md](ui-design.md)) · ADRs: ADR-005, ADR-009, ADR-014, ADR-016 (not touched), ADR-021
> Status: designed · 2026-12-23 (M5 run: decisions D1–D11 taken under the M5 rule, logged in `docs/build/m5-decision-log.md` rows 109–114)

## 1. Intent

The nav already has "Insights" (`/insights`, a FEAT-066 placeholder). This feature makes it the analytics page (DSH-02, APR-05) for a chosen date range:

- **Conversations by channel** over time (trend), with totals.
- **Top questions**: the facts the AI answered with most often.
- **Unanswered topics**: the coverage gaps visitors hit in the range (FEAT-019's grouping), linking to their Review item.
- **Conversion**: share of conversations that produced a lead, overall and by channel.
- **Response times**: AI reply time and staff reply time after an escalation (median and 90th percentile).
- **Visitor feedback**: thumbs-down counts (the only feedback recorded today; FEAT-031 adds thumbs up and ratings).
- **Approval analytics** (APR-05): average and median time to decide, approval rate, what staff changed when they edited, and the latest reasons given.

A date-range filter (presets and custom, up to 366 days) and a CSV export of the same figures. Agents see their own stats (UC-37 actors), as on Home (FEAT-065 D3).

## 2. Codebase context

- **Analytics module** `packages/analytics`: `usage.ts` (ledger, cost governor) and FEAT-065's `metrics.ts` (`homeMetrics`, `windowsOf`; plain SQL in the caller's `withTenant` tx; depends on `@kaki/db`, `@kaki/tenancy`, `@kaki/contracts`). This feature adds `insights.ts`, `approval-stats.ts`, `insights-csv.ts` beside it; it imports no module above it (no kb, inbox, governance).
- **Labels come from the API layer**, like `apps/api/src/coverage.ts`: fact names through kb `factLabel` (exported from `@kaki/kb`), a gap item's newest question through inbox `gapQuestions(tx, tenantId, ids, { perItem: 1 })` (as `apps/api/src/gaps.ts` `gapStatsIn`). Audit through governance `audit.append` (as leads `auditExport`).
- **Tables read** (all tenant-scoped; the dashboard zone has SELECT): `conversations` (`created_at`, `channel`), `messages` (`author`, `in_reply_to`, `fact_ids`, `task_kinds`, `gap_reason`, `gap_correction_id`, `author_user_id`, `created_at`), `escalations` (`created_at`, `assignee_user_id`, `conversation_id`), `leads` (`conversation_id`, `superseded_by`), `corrections` (`source_type` = `thumbs_down` / `coverage_gap`, `conversation_ref`, `status`), `approvals` (`status`, `created_at`, `decided_at`, `decided_by`, `draft`, `final`, `reason`), `facts` (labels).
- **Channels**: `ConversationChannel` = `widget | email | telegram` (contracts). Series are keyed by it, so a new channel kind appears without code changes in the page (ADR-011 spirit).
- **Approvals**: `ApprovalTerms` = `{ lines: ApprovalLine[], discountPct, note }`, `ApprovalLine` = `{ factId, label, unit, quantity, unitPriceCents, … }`; statuses `pending | approved | edited_approved | rejected | expired | undeliverable`; `reason` required on `rejected`, optional otherwise (≤ 500 chars).
- **Roles**: `can(role, 'inbox.read')` for every member; Owner/Admin have `kb.manage`; `canApprove(s)` for approval stats.
- **CSV cell rule**: governance `csvCell` (RFC 4180 + formula prefix `'`) is copied, not imported (analytics may not import governance; leads keeps its own copy too).
- **Dashboard**: `router.tsx` `{ path: 'insights', element: <Placeholder … feature="FEAT-066" /> }`; nav entry `/insights` "Insights" exists. Leads export's download helper (fetch → blob → object URL) is the pattern for the CSV button. Audit event texts live in `apps/dashboard/src/lib/audit.ts` (FEAT-060).

## 3. API contracts (`packages/contracts/src/index.ts`, new section `// ---- Insights (DSH-02, APR-05; FEAT-066 §3)`)

`GET /api/v1/analytics?from=YYYY-MM-DD&to=YYYY-MM-DD` (any member, `inbox.read`) → `AnalyticsView`. `GET /api/v1/analytics/export?from&to` → `text/csv`. Dates are Singapore calendar days, inclusive. No PII in the URL (dates only).

```ts
export const PlainDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);       // validated as a real date
export const AnalyticsQuery = z.object({ from: PlainDate, to: PlainDate }); // from ≤ to ≤ today (SGT), ≤ 366 days
const Duration = z.object({ count: z.int().min(0), medianSeconds: z.int().nullable(), p90Seconds: z.int().nullable() });
export const AnalyticsView = z.object({
  scope: z.enum(['business', 'own']),
  generatedAt: z.iso.datetime({ offset: true }),
  range: z.object({ from: PlainDate, to: PlainDate, days: z.int().min(1).max(366),
    bucket: z.enum(['day', 'week']) }),                   // week when days > 92 (D4)
  trend: z.object({
    buckets: z.array(PlainDate),                          // bucket start dates, oldest first, every bucket present
    channels: z.array(z.object({ channel: ConversationChannel, total: z.int().min(0),
      counts: z.array(z.int().min(0)) })),                // counts.length = buckets.length; channels with total 0 included
    total: z.int().min(0),
  }),
  topQuestions: z.array(z.object({ factId: z.uuid(), label: z.string(), answers: z.int().min(1) })).max(10).nullable(),
  unanswered: z.object({
    asks: z.int().min(0), ungrouped: z.int().min(0),
    byReason: z.object({ unavailable: z.int(), unsure: z.int(), escalated: z.int() }),
    topics: z.array(z.object({ correctionId: z.uuid(), question: z.string(), asks: z.int().min(1),
      open: z.boolean() })).max(10),
  }).nullable(),                                          // null without kb.manage
  conversion: z.object({ conversations: z.int(), withLead: z.int(),
    byChannel: z.array(z.object({ channel: ConversationChannel, conversations: z.int(), withLead: z.int() })) }).nullable(),
  responseTimes: z.object({ ai: Duration.nullable(), staff: Duration.extend({ unanswered: z.int().min(0) }) }),
  feedback: z.object({ thumbsDown: z.int().min(0), conversations: z.int().min(0) }).nullable(),
  approvals: z.object({
    created: z.int(), pending: z.int(), approved: z.int(), editedApproved: z.int(), rejected: z.int(),
    expired: z.int(), undeliverable: z.int(),
    meanDecideSeconds: z.int().nullable(), medianDecideSeconds: z.int().nullable(),
    editChanges: z.array(z.object({ change: z.enum(['price', 'quantity', 'items', 'discount', 'note']),
      count: z.int().min(1) })),                          // most common first
    latestReasons: z.array(z.object({ status: z.enum(['edited_approved', 'rejected']),
      reason: z.string(), decidedAt: z.iso.datetime({ offset: true }) })).max(5),
  }).nullable(),                                          // null when !canApprove
});
```

Errors: 400 `invalid_range` (bad date, `from > to`, `to` after today, more than 366 days) with the standard error body; 401/403 as every dashboard route. Response `Cache-Control: no-store`. `api.analytics(range)` and `api.analyticsCsv(range)` in `apps/dashboard/src/lib/api.ts`.

**CSV** (D8): UTF-8 with BOM, CRLF, header `section,metric,dimension,period_start,value`, one row per figure (long format, pivot-friendly). Filename `insights-<from>-to-<to>.csv`. Aggregates and fact labels only: **no visitor question text and no staff reason text** (unanswered topics export as counts by reason and topic count; reasons as edit-change counts). `analytics.exported` is audited (payload `{ from, to, scope }`, no PII; ADR-014).

## 4. Schema changes (`0068_insights_indexes.sql`, then `pnpm db:generate`)

Indexes only; no new table, so no RLS, purge, DSR, retention, export or support registry change (D2).

- `messages_tenant_created_idx` on `messages (tenant_id, created_at)` (reply times, top questions and gaps by range).
- `approvals_tenant_created_idx` on `approvals (tenant_id, created_at)`.

Existing indexes serve the rest (`conversations_tenant_created_idx`, `escalations_tenant_created_idx`, `leads_conversation_idx`, `corrections_tenant_status_created_idx`).

## 5. Component design

### 5.1 Range (`packages/analytics/src/insights.ts`)

`rangeOf(query, now) → { from, to, days, bucket, start: Date, end: Date, buckets: string[] }` (pure, unit-tested): `start` = `from` 00:00 SGT, `end` = min(`to` + 1 day 00:00 SGT, `now`); throws `InvalidRange` on the rules in §3. Buckets: SGT days; when `days > 92`, ISO weeks starting Monday (the first bucket starts on the Monday on or before `from`, but counting starts at `start`). Every SQL groups by `date_trunc('day'|'week', created_at at time zone 'Asia/Singapore')`, filters `tenant_id` explicitly (ADR-005) and `created_at >= start and created_at < end`.

### 5.2 Figures (`insightsMetrics(tx, { tenantId, userId, role, canApprove, kbManage, range })`)

Returns `AnalyticsView` minus labels (topQuestions carry `factId`, topics carry `correctionId`); the API fills labels.

- **trend** — business: conversations by `created_at` × `channel`. Own: distinct conversations with a staff message by me, bucketed by my first staff message in the range, × the conversation's channel (FEAT-065 D3).
- **topQuestions** (business) — agent replies (`author = 'agent'`, `'answer' = any(task_kinds)`) in the range, `unnest(fact_ids)`, count distinct replies per fact, top 10 (ties by fact id). A fact cited twice in one reply counts once (D5).
- **unanswered** (business, `kbManage`) — visitor messages with `gap_reason` in the range: `asks`, `byReason`, `ungrouped` (`gap_correction_id is null`); topics = per `gap_correction_id` count, top 10 by asks then latest ask; `open` = the correction's `status = 'open'` (D6).
- **conversion** (business) — conversations created in the range; `withLead` = those with a `leads` row (`superseded_by is null`) for the conversation, any time up to `end`; by channel (D7).
- **responseTimes.ai** (business) — for agent replies in the range with `in_reply_to`: reply `created_at` − the visitor message's `created_at`; `percentile_cont(0.5|0.9)` rounded to seconds.
- **responseTimes.staff** — escalations created in the range (own: `assignee_user_id = me`): seconds to the first staff message in the conversation after the escalation (own: by me); `unanswered` = none yet before `end`. Median/p90 over the answered ones.
- **feedback** (business) — `corrections` with `source_type = 'thumbs_down'` created in the range: count and distinct `conversation_ref` (FEAT-031 swaps in `message_feedback` and extends the object).
- **approvals** — `approvalStats` (§5.3) when `canApprove`.

Own scope (Agent): `topQuestions`, `unanswered`, `conversion`, `feedback`, `responseTimes.ai` are null.

### 5.3 Approvals (`packages/analytics/src/approval-stats.ts`)

`approvalStats(tx, { tenantId, range, decidedBy? })`: approvals **created** in the range (own: and `decided_by = me`): counts per status; decide time = `decided_at − created_at` over `approved | edited_approved | rejected` (mean and median, seconds; null when none). `editChanges` from `edited_approved` rows by pure `editChangesOf(draft, final)` (unit-tested, `ApprovalTerms.safeParse` both, skip unparsable): `items` when the set of line keys (`factId ?? label`) differs; for matching lines `quantity` and `price` (`unitPriceCents`); `discount` (`discountPct`); `note` (trimmed text differs). Each approval adds at most one per change kind; sorted by count desc, then the enum order. `latestReasons`: the 5 most recent non-empty `reason` on `edited_approved | rejected` in the cohort (D9). Approval rate is the UI's: `(approved + editedApproved) ÷ (approved + editedApproved + rejected)`.

### 5.4 CSV (`packages/analytics/src/insights-csv.ts`)

`insightsCsv(view) → string` (pure, unit-tested) from a labelled `AnalyticsView`, rows in section order: `trend` (`conversations`, channel, bucket, count; plus `total` per channel with empty `period_start`), `top_questions` (`answers`, fact label), `unanswered` (`asks`/`ungrouped`/`topics`, reason), `conversion`, `response_times` (`ai_median_seconds`, …), `feedback`, `approvals` (counts, `mean_decide_seconds`, `median_decide_seconds`, `edit_change` × kind). Null sections are omitted. `csvCell` copy with its formula-prefix test.

### 5.5 API (`apps/api/src/insights.ts`, `registerInsightRoutes(app, deps, sessionFrom)`, wired at the end of `app.ts`)

Both routes: session → `inbox.read` else 403; `AnalyticsQuery.parse(req.query)` and `rangeOf(…, new Date())`, `InvalidRange` → 400 `invalid_range`. One `withTenant(dashboardDb, tenantId)`: `insightsMetrics`; labels: facts by id → kb `factLabel` (a deleted fact → "Removed fact"), topics → inbox `gapQuestions(…, { perItem: 1 })` newest body; `AnalyticsView.parse`. Export: same view → `insightsCsv`, `audit.append` `analytics.exported` in the same tx, headers as leads export. No re-auth (not in AUTH-03's list; aggregates only, D8).

### 5.6 UI (session 2; ui-design.md)

- `lib/insights.ts`: `useInsights(range)` (`queryKey ['insights', from, to]`, no polling, `refetchOnWindowFocus: false`); pure `presetRange(preset, today)`, `rangeFromSearch(params, today)` (defaults to last 30 days, clamps invalid input), `durationText(seconds)` ("42 s", "3 min", "1 h 20 min"), `percentText(n, d)` ("—" at d = 0), `approvalRate`, `editChangeText`, `bucketLabel(date, bucket)`; `downloadInsightsCsv(range)` reusing Leads' download helper.
- `pages/insights.tsx` + `pages/insights-parts.tsx` (`RangeBar`, `SummaryTiles`, `ChannelTrend` with `BarSeries`, `TopQuestions`, `UnansweredTopics`, `Conversion`, `ResponseTimes`, `Feedback`, `ApprovalStats`); router replaces the placeholder; `lib/audit.ts` text `'analytics.exported': 'Insights exported'`.

## 6. Acceptance criteria

- **AC-1** (DSH-02 date-range filter) `rangeOf` accepts 1–366 inclusive SGT days with `to` ≤ today and rejects the rest with 400 `invalid_range`; a row at 23:59:59 SGT on `to` counts and one at 00:00 SGT the next day doesn't; `days > 92` buckets by Monday weeks; every bucket is present, zeros included (unit + integration).
- **AC-2** (DSH-02 trends by channel) `trend` counts each conversation once in its SGT bucket and channel; totals equal the sum of counts; another tenant's rows never count (integration, two tenants).
- **AC-3** (DSH-02 top questions) Agent `answer` replies citing facts in the range rank the facts by replies; a fact twice in one reply counts once; replies outside the range and non-answer replies don't count; labels come from `factLabel`, a deleted fact shows "Removed fact".
- **AC-4** (DSH-02 unanswered topics) Gap-marked visitor messages in the range give `asks`, `byReason`, `ungrouped` and the top topics by asks with their newest question and `open` flag; an Agent gets null; each topic links to `/review/corrections/:id`.
- **AC-5** (DSH-02 conversion) `withLead` counts conversations created in the range with a non-superseded lead; by channel sums to the total; with no conversations the UI shows "—".
- **AC-6** (DSH-02 response times) AI reply time is reply − question for replies in the range; staff reply time is escalation → first staff message after it; an unanswered escalation counts in `unanswered`, not the median; median/p90 match a hand-computed seeded set.
- **AC-7** (DSH-02 visitor feedback) `thumbs_down` corrections in the range give `thumbsDown` and distinct conversations; the UI says thumbs up and ratings aren't collected yet.
- **AC-8** (APR-05) For approvals created in the range: per-status counts; mean and median decide time over approved, edited and rejected; approval rate = (approved + edited) ÷ decided in the UI; `editChangesOf` finds price, quantity, items, discount and note changes (unit, one case each and a no-change edit); latest reasons are the 5 newest non-empty reasons; an Agent without approval rights gets null; with rights, only their own decisions.
- **AC-9** (UC-37 Agent own stats) An Agent gets `scope: 'own'`: trend of conversations they replied in, staff reply time for escalations assigned to them, null top questions, unanswered, conversion, feedback and AI reply time.
- **AC-10** (DSH-02 CSV export) The export returns `text/csv` with BOM, CRLF and the header; its figures equal the view's for the same range; no visitor question or reason text appears (seeded marker strings absent); a cell starting `=` is prefixed `'`; `analytics.exported` is in the audit chain with `{ from, to, scope }` only.
- **AC-11** (SCR-APP-034) Presets and custom range update the URL (`?from&to`) and the figures; loading, no-data, error and Agent states match ui-design.md; each chart has a text summary and a table; axe passes at 1440 and 375 (375 × 5000) for Owner and Agent (E2E).

## 7. Decisions

- **D1** Computed live per request with indexed range queries, capped at 366 days; no rollup table or job (FEAT-065 D1, which Home already relies on). Rejected: `metrics_daily` rollups now (a new tenant table in every registry, a job, and a freshness lag, for volumes an SME tenant counts in well under a second). Revisit if a pilot tenant's 12-month range is slow (planned trigger: p95 > 2 s); Home stays as built.
- **D2** Only indexes change (0068).
- **D3** Agent own scope as FEAT-065 D3: conversations they replied in, escalations assigned to them, their approval decisions with approval rights; business-wide figures hidden.
- **D4** Singapore calendar days; daily buckets up to 92 days, Monday weeks beyond; presets 7 days, 30 days (default), 90 days, 12 months, custom.
- **D5** "Top questions" = the facts the AI answered with (no stored question topic exists; grouping free text would need a model). Rejected: clustering visitor questions (FEAT-019's clustering covers only unanswered ones).
- **D6** "Unanswered topics" = FEAT-019 coverage-gap asks in the range, grouped by their gap item, including items since fixed (`open: false`), plus a not-yet-grouped count.
- **D7** Conversion = conversations started in the range that produced a lead (visitors are counted by conversation; a visitor id is per browser and missing on email/Telegram).
- **D8** CSV is aggregate-only: no visitor question or staff reason text, so no PII leaves in the file; every member may export what they see; audited, no re-auth (AUTH-03 lists leads and audit exports only). Rejected: question text in the CSV (personal data in a file outside DSR reach).
- **D9** "Most common reasons for edits" = counts of what staff changed (price, quantity, items, discount, note) computed from draft vs final, plus the 5 latest typed reasons on screen. Rejected: grouping free-text reasons (unreliable at SME volumes, and reasons are optional on edits).
- **D10** Charts: one small bar chart per channel on a shared scale in the accent colour, each with a text summary and a table; no categorical palette (design.md §9 gap stays open, nothing in tokens.json changes). No chart dependency (hand-built SVG).
- **D11** UI built code-native from ui-design.md, no mockup (as FEAT-065 D10, FEAT-067 D12).

## 8. Escalations and open items

- Ken's review (non-blocking): D1 (no rollups), D5 (top questions by fact), D8 (aggregate-only CSV).
- FEAT-031 (AGT-15) must extend `feedback` with thumbs up and ratings from `message_feedback` and drop the "not collected yet" note; until then DSH-02's feedback clause is partial.
- Plan §4's "rollup jobs | metrics rollups" for this row is not built (D1); recorded here rather than editing the signed-off plan.

## 9. Self-check

Every AC traces to DSH-02, APR-05 or UC-37 step 2. Tenant ID from the session only; queries in `withTenant` on the dashboard zone with explicit `tenant_id` filters (ADR-005). The only write is the audit entry, codes only (ADR-014). No model calls; no outbox side effects. Contact names and visitor text are shown only on screen to Owner/Admin (unanswered topics, as Coverage) and never exported. The widget is untouched (ADR-016). No new tenant table (registries unchanged).
