# Technical design: FEAT-071 — Abuse protection and spend alerts

> Implements: GOV-13 · Realizes: UC-20 (rate-limit exception: polite refusal before any LLM call), UC-34 (operator sees spend spikes and abuse flags) · Screens: SCR-OPS-006 (Alerts, new), SCR-WGT-002 (rate-limited state only) (see [ui-design.md](ui-design.md)) · ADRs: ADR-005, ADR-007 (cost governor stays separate), ADR-011, ADR-014, ADR-016, ADR-021, ADR-023 (C4: Bot Control deferred)
> Status: designed · 2026-12-23 (M5 run: decisions D1–D10 taken under the M5 rule, logged in `docs/build/m5-decision-log.md` rows 116–121)

## 1. Intent

GOV-13 asks for four things; this feature builds each at launch-profile scale:

1. **Per-visitor message limit** (default 20 per minute): widget messages are refused at the api before they are stored; other channels' turns are skipped before triage. Refused traffic never reaches the LLM and gets a polite message.
2. **Per-tenant new-conversation limit** (default 30 per minute) on the widget, at the api.
3. **Automated-traffic detection without CAPTCHAs**: the widget reports interaction signals; traffic without them is counted and flagged to operators, never challenged. WAF adds a per-IP rate rule on `/widget/v1/*` and the known-bad-inputs managed rules; Bot Control is written behind the `full` profile (ADR-023 C4).
4. **Daily spend alert**: an hourly sweep compares each tenant's LLM spend today (SGT) with its 30-day daily average and alerts the operators above 3×, by email and on a new console screen, **Alerts** (SCR-OPS-006), which also lists abuse flags.

## 2. Codebase context

- **Limiter:** `@kaki/platform` `RateLimiter` (`rate-limit.ts`, Valkey fixed window, `memoryRateLimiter` for tests) is already in api `deps.rateLimiter`; keys never hold personal data. The api runs with `trustProxy: true`.
- **Widget routes** (`apps/api/src/app.ts`): `visitorFrom` gives claims `{ t: tenant, v: visitorId, o: origin }`; `POST /widget/v1/conversations` (create) and `POST /widget/v1/conversations/:id/messages` (append via `appendVisitorMessage`, which enqueues the turn). No limit today.
- **Other channels:** email and Telegram inbound go through channels `receive.ts` → message stored → agent-worker turn (`runVisitorTurn`, `TurnDeps`). Telegram hooks already have `rl:hook:<connectionId>`; channels have `ai_reply_cap` per 24 h. Non-visitor messages in non-widget conversations are delivered by the `messages_channel_delivery` trigger, so a stored notice reaches the visitor with no extra code.
- **Spend:** `usage_events` (`cost_usd` per call, `usage_events_tenant_created_idx`); `ops_tenant()` already shows 7-day/30-day spend on SCR-OPS-003. The cost governor (ADR-007) is unrelated and unchanged.
- **Operator side:** `/ops/v1` scope in `apps/api/src/operator.ts`; reads through NOLOGIN-owned functions; `operatorAudit` is the only `operator_audit` writer; tenancy `admin/` holds operator reads/writes; console nav in `apps/operator/src/shell.tsx` `NAV`.
- **WAF:** `infra/terraform/modules/edge/main.tf` `aws_wafv2_web_acl.this` (common, IP reputation, `rate-per-ip`, `body-size`); `routes.waf_rules` output is asserted in `envs/prod/tests/profiles.tftest.hcl`.

## 3. API contracts (`packages/contracts/src/index.ts`, new section `// ---- Abuse protection (GOV-13; FEAT-071 §3)`)

- `RateLimited = { error: 'rate_limited', message: string, retryAfterSeconds: int 1–3600 }` — 429 body on the two widget routes (header `Retry-After` too). `message` is English; the widget shows its own localised text.
- `WIDGET_SIGNALS_HEADER = 'x-kaki-signals'` and Zod-free `parseSignals(raw)` in a new `@kaki/contracts/signals` entry (shared with the widget): value `v1;w<0|1>;i<0|1>;t<ms>` — `w` `navigator.webdriver`, `i` a trusted `keydown`/`pointerdown` inside the panel before send, `t` ms from panel open to first send (capped 600000). Unparsable → `null`.
- Notice kind `rate_limited` added to `NOTICE_KINDS`/`Message.noticeKind`.
- Operator: `OPS_ALERT_KINDS = ['spend_spike', 'conversation_limit', 'message_limit', 'automation_suspect']`;
  `OpsAlert = { id, kind, tenant: { id, name }, raisedAt, detail, acknowledged: null | { at, by: { id, name } } }` with `detail` a discriminated union on kind: spend `{ day: PlainDate, todayUsd, averageUsd, ratio, baselineDays }`; `conversation_limit` `{ hour, refused }`; `message_limit` `{ hour, refused, visitors }`; `automation_suspect` `{ hour, conversations }` (counts and numbers only, ADR-014 spirit);
  `OpsAlertQuery = { state?: 'open' | 'acknowledged' | 'all' (default open), kind?, tenant?: uuid, cursor? }`; `OpsAlertList = { alerts: OpsAlert[], nextCursor: string | null, openCount: int }`.
- Routes: `GET /ops/v1/alerts` → `OpsAlertList` (50 per page, newest first); `POST /ops/v1/alerts/:id/acknowledge` → `OpsAlert` (idempotent: an acknowledged alert returns as is; 404 `not_found`). No step-up (acknowledging changes no tenant).
- Operator audit actions `alert.acknowledged` (target tenant, `{ alertId, kind }`).

## 4. Schema changes (`0069_abuse_protection.sql`, then `pnpm db:generate`)

- `operator_alerts` (platform table like `operator_audit`; not tenant-scoped, not in `TENANT_SCOPED_TABLES` or the store registries; no FK to tenants, so a tenant purge leaves the PII-free row): `id uuid pk`, `kind text check in OPS_ALERT_KINDS`, `target_tenant_id uuid not null`, `dedupe_key text unique` (`spend:<tenant>:<sgt-day>`, `<kind>:<tenant>:<sgt-hour>`), `detail jsonb not null` (numbers only), `raised_at`, `emailed_at`, `acknowledged_at`, `acknowledged_by uuid references operators`; index `(acknowledged_at nulls first, raised_at desc)`.
- Grants: `app_operator` SELECT, UPDATE (`acknowledged_at`, `acknowledged_by`) only. No other login role touches the table directly.
- Functions, all SECURITY DEFINER owned by NOLOGIN `kaki_ops_alerts`, `search_path` pinned:
  - `ops_raise_alert(kind, tenant, dedupe_key, detail)` — insert … on conflict (dedupe_key) do update set detail = excluded.detail where not emailed (latest counts), returns nothing; EXECUTE to `app_visitor` (api widget routes) and `app_outbox`. Rejects kinds other than the three abuse kinds from `app_visitor`.
  - `ops_spend_sweep(p_now timestamptz)` → inserted rows; EXECUTE `app_outbox` (scheduler). Rule in §5.4.
  - `ops_alerts_to_email(p_limit int)` → `{ id, kind, tenant_name, detail, raised_at }[]` with `emailed_at` set in the same statement (`for update skip locked`), plus `ops_alert_recipients()` → active operators' emails; EXECUTE `app_outbox`.
- `messages` notice check widened with `rate_limited`.

## 5. Component design

### 5.1 Widget limits (`apps/api/src/widget-limits.ts`, used by the two routes in `app.ts`)

- `limitConversation(claims)` before `createConversation`: `rl:wc:<tenant>` `WIDGET_NEW_CONVERSATIONS_PER_MIN` (default 30) / 60 s. `limitMessage(claims)` before `appendVisitorMessage`: `rl:wm:<tenant>:<visitorId>` `WIDGET_MESSAGES_PER_MIN` (default 20) / 60 s. Over → 429 `RateLimited` with `retryAfterSeconds` = seconds left in the window (`PTTL`; `RateLimiter.hit` gains `resetMs`), nothing stored, no outbox row, no turn.
- **Fail open** on a limiter error (log `error`, allow): the WAF per-IP rule and the spend alert stay as backstops (D6).
- Abuse flags (D5): on a refusal, count `rl:wcx:<tenant>:<hour>` / `rl:wmx:<tenant>:<hour>` (distinct visitors counted by a first hit on `rl:wmv:<tenant>:<hour>:<visitorId>`); when the conversation refusals reach 1, or message refusals reach 10 in the SGT hour, call `ops_raise_alert` (visitor zone, `withTenant`), at most once per key per hour (Valkey `SET NX` guard), later calls update the counts.
- Automation signals (D3): `createConversation` reads `x-kaki-signals`; suspect = header missing or unparsable, or `w1` with `i0`, or `t < 800`. Suspects are **served normally**; each counts toward `rl:bot:<tenant>:<hour>`, and at 20 an `automation_suspect` alert is raised (then updated). No column on `conversations`.
- Config (`apps/api/src/config.ts` + `.env.example`): `WIDGET_MESSAGES_PER_MIN`, `WIDGET_NEW_CONVERSATIONS_PER_MIN`, `ABUSE_MESSAGE_REFUSALS_PER_HOUR` (10), `ABUSE_SUSPECTS_PER_HOUR` (20). `scripts/gen-local-env.mjs` writes `WIDGET_NEW_CONVERSATIONS_PER_MIN=600` for the local stack and CI E2E (parallel specs share the bakery tenant); the per-visitor limit stays 20 locally so E2E can hit it.

### 5.2 Turn limit for every channel (`packages/agent/src/turn.ts`)

- `TurnDeps.turnLimiter?: { allow(tenantId, conversationId): Promise<boolean> }`. In step (1), after the gate is open and before triage: refused → store the `rate_limited` notice once (not again while the conversation's last non-visitor message is that notice, the `paused` pattern), audit `guardrail.rate_limited` (codes only), no model call, `TurnResult.outcome = 'rate_limited'`. A thrown limiter allows (fail open).
- agent-worker binds it to `createRateLimiter(VALKEY_URL)` with `rl:turn:<conversationId>` 20 / 60 s (`TURN_MESSAGES_PER_MIN`). Widget turns pass too (the api limit is the same, so they never trip it in practice). Telegram/email notices go out through the delivery trigger. Notice text in `@kaki/agent` texts (en, zh), e.g. "You're sending messages faster than we can answer. Please wait a minute, then try again."
- Replay/coaching/suggest don't use it.

### 5.3 Widget panel (`apps/widget/src/panel.tsx`, `api.ts`, `strings.ts`)

- `api.ts`: a 429 `rate_limited` throws `RateLimitedError(retryAfterSeconds)`; `createConversation` sends `x-kaki-signals` (built from a small `signals` object the panel fills: trusted `keydown`/`pointerdown` listeners on the shadow root, `performance.now()` at open). CORS preflight already allows the custom headers the loader uses; the api adds `x-kaki-signals` to `access-control-allow-headers`.
- Rate-limited state per ui-design.md: the typed text stays in the composer, a system notice shows the polite message, Send is disabled until the window ends, then re-enabled and the notice removed. No retry loop. Strings en + zh.
- Budget: panel only (lazy), est. < 0.4 KB gz; loader unchanged (ADR-016).

### 5.4 Spend alert (`ops_spend_sweep`, scheduler `spend-alerts.ts`, `SPEND_SWEEP_MS` hourly)

- Today = the current SGT day up to `p_now`; baseline = sum of `cost_usd` over the 30 SGT days before today ÷ `n`, where `n` = min(30, whole SGT days since the tenant's `created_at`).
- Raise `spend_spike` when today > 3 × baseline and today ≥ US$1.00, with `n ≥ 7`; when `n < 7`, raise when today ≥ US$5.00 (new tenants have no meaningful average; D4). One per tenant per SGT day (`dedupe_key`); a later run the same day updates `detail` until it is emailed. Excludes deleting/purged tenants.
- Same tick: `ops_alerts_to_email(20)` → one email per alert to every active operator (`ops_alert_recipients()`), via the scheduler's mailer: subject "Spend spike: {tenant} at {ratio}× its average" / "Abuse flag: {tenant} …", body numbers and a console link `{OPERATOR_CONSOLE_URL}/alerts`. No tenant contact data. A failed send leaves `emailed_at` set and logs `error` (no retry storm; the console still lists it) — D7.
- Logs `warn` `{ event: 'spend.spike', tenantId, ratio }` for CloudWatch.

### 5.5 Operator API and reads (`@kaki/tenancy/admin` `alerts.ts`, routes in `apps/api/src/operator.ts`)

- `listAlerts(opsDb, query)` keyset on `(raised_at, id)`, tenant names via `ops_tenant_names()`; `acknowledgeAlert(opsDb, operator, id)` sets the two columns where null and writes `operatorAudit('alert.acknowledged')` in one transaction. Contract parse on the way out.
- Console text map for `alert.acknowledged` in `apps/operator/src/lib/audit.ts`.

### 5.6 WAF (`infra/terraform/modules/edge`)

- New rules: `widget-rate-per-ip` (rate-based, IP, scope-down `uri_path` starts with `/widget/v1/`, `var.widget_rate_limit_per_5_min` default 300, block); `aws-known-bad-inputs` (`AWSManagedRulesKnownBadInputsRuleSet`); `aws-bot-control` (`AWSManagedRulesBotControlRuleSet`, COMMON level) only when `var.bot_control` (default false); envs/prod passes `bot_control = var.profile == "full"`. Priorities re-numbered so `body-size` stays after the common set. `routes.waf_rules` lists them; `profiles.tftest.hcl` asserts the launch profile has `widget-rate-per-ip` and `aws-known-bad-inputs` but not `aws-bot-control`, and the full profile has it.

### 5.7 UI (session 2; ui-design.md)

Console `/alerts` page and nav entry; widget rate-limited state.

## 6. Acceptance criteria

- **AC-1** (GOV-13 per-visitor limit, widget) The 21st message from one visitor within 60 s gets 429 `rate_limited` with `retryAfterSeconds` and `Retry-After`; the message is not stored, no outbox row, no usage event; another visitor of the same tenant is unaffected; after the window the next message is accepted (api integration with `memoryRateLimiter` and a fake clock).
- **AC-2** (GOV-13 per-tenant conversations) The 31st conversation for one tenant within 60 s gets 429; another tenant is unaffected; nothing is created.
- **AC-3** (GOV-13 other channels) A Telegram (or email) conversation's 21st visitor message within 60 s produces no triage or reply call (fake gateway call count unchanged) and one `rate_limited` notice, not repeated for the 22nd; the notice is delivered through `message_deliveries`; a thrown limiter lets the turn run (agent integration).
- **AC-4** (GOV-13 automation detection, no CAPTCHA) A conversation created without `x-kaki-signals`, or with `w1;i0`, or `t` < 800, is created normally (201); the 20th such in an SGT hour raises one `automation_suspect` alert whose count updates on the 21st; a conversation with `v1;w0;i1;t2400` is not counted (`parseSignals` unit tests for each field and malformed input).
- **AC-5** (GOV-13 abuse flags) The first refused new conversation in an hour raises one `conversation_limit` alert; 10 refused messages raise one `message_limit` alert with `visitors`; alerts carry numbers only.
- **AC-6** (GOV-13 spend alert) With a seeded 30-day baseline of US$1/day, today US$3.01 raises one `spend_spike` with `ratio` 3.01 and `baselineDays` 30; US$3.00 doesn't; a second sweep the same day inserts nothing new; a tenant 3 days old raises only at ≥ US$5; another tenant's events never count; SGT day boundaries (23:59:59 vs 00:00) are respected.
- **AC-7** (GOV-13 operator alerted) The sweep emails each new alert once to every active operator (Mailpit/fake mailer), with no tenant contact data; disabled operators get nothing.
- **AC-8** (UC-34) `GET /ops/v1/alerts` lists open alerts newest first with tenant names and `openCount`, filters by state, kind and tenant, pages by cursor; `POST …/acknowledge` sets acknowledged, writes one `alert.acknowledged` operator audit entry, is idempotent; without an operator session → 401; tenant zones can't read `operator_alerts` (db integration: `app_dashboard`/`app_visitor` SELECT denied).
- **AC-9** (WAF) `terraform test` passes with the rule assertions in §5.6.
- **AC-10** (SCR-WGT-002 rate-limited) The widget keeps the text, shows the polite notice (en, zh), disables Send for `retryAfterSeconds`, then re-enables it (unit + E2E); the loader size is unchanged and the panel stays within budget.
- **AC-11** (SCR-OPS-006) The Alerts page shows open alerts, the Acknowledged and All filters, kind filter, acknowledge with focus kept, empty, loading and error states per ui-design.md; axe passes at 1440 and 375 × 5000 (E2E).

## 7. Decisions

- **D1** Widget limits live in the api, before the message is stored, so refused traffic costs no write and no model call; defaults 20 messages per visitor per minute and 30 new conversations per tenant per minute, from config. Rejected: per-tenant limits set by the operator (no screen asks for it; config covers a busy tenant until one does).
- **D2** Email and Telegram get the same per-conversation limit at the turn, with one polite notice per burst; their message is still stored for staff. Rejected: refusing at the webhook (the message would be lost; Telegram's hook limit already caps floods).
- **D3** Automated-traffic detection at launch = widget interaction signals + WAF IP reputation, known-bad-inputs and per-IP widget rate rule; suspects are flagged, never refused or challenged. Rejected: refusing suspects (assistive tech and test browsers would be caught; GOV-13 forbids CAPTCHAs for normal visitors); proof-of-work (architecture ties it to WAF Bot Control flags, deferred by ADR-023 C4). Bot Control is written and turns on with `profile = "full"`.
- **D4** Spend spike = today's SGT spend > 3 × the mean daily spend of the previous 30 SGT days (fewer if the tenant is younger, at least 7), with a US$1 floor; tenants under 7 days alert at US$5. Hourly, once per tenant per day. Rejected: a CloudWatch alarm (needs a per-tenant metric and an SNS path that doesn't exist yet); comparing whole days only (a spike would surface up to a day late).
- **D5** Abuse flags = a tripped tenant conversation limit (first per hour), 10 refused messages per tenant per hour, 20 suspect conversations per tenant per hour; one alert per kind per tenant per SGT hour, counts updated until emailed.
- **D6** Visitor-path limiters fail open on a Valkey error (logged); the WAF per-IP rule and the spend alert remain. Rejected: fail closed (a Valkey blip would stop every tenant's chat, NFR-04). Dashboard limiters keep failing closed as built.
- **D7** Operator alerts are a platform table with an email per alert to all active operators; acknowledging needs no step-up and is audited. One email attempt per alert.
- **D8** Crawl-abuse reports (SCR-OPS-006, SRS D9) are not built: there is no report intake yet; reports reach the support email and the operator suspends from SCR-OPS-003. Manifest gap; follow-up in pending actions.
- **D9** Rate-limited widget state keeps the visitor's text and disables Send until the window ends, with a localised notice; no automatic resend.
- **D10** UI built code-native from ui-design.md (operator table pattern of SCR-OPS-008), no mockup.

## 8. Escalations and open items

- Ken's review (non-blocking): D3 (flag, don't block, until Bot Control), D4 (thresholds), D6 (fail open).
- Plan §4 "spend alarm" is an app-level alert, not a CloudWatch alarm (D4); recorded here rather than editing the signed-off plan.
- Live WAF and email behaviour are checked at MD (no AWS account yet, P1).

## 9. Self-check

Every AC traces to GOV-13, UC-20 or UC-34. Tenant ID comes from the visitor token, the conversation or the sweep, never a body. No new tenant table (registries unchanged); `operator_alerts` holds counts only, no PII, readable only by `app_operator`. Refused widget traffic writes nothing; refused turns store one notice and an audit code. The widget loader is unchanged; the panel addition is small and adds no dependency (ADR-016). The model is never called for refused traffic. Bot Control stays deferred per ADR-023.
