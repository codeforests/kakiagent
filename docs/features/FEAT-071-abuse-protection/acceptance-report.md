# Acceptance report: FEAT-071 — Abuse protection and spend alerts

> Verified: 2026-12-23 · Verifier: an independent verify session that didn't write the code · PR #91 · Re-verified after rework R1 (2026-12-23, a fresh verify session)
>
> - **Branch:** `feat/FEAT-071-abuse-protection`, build head `6966782` plus the verify commit (one added test, this report, RTM, STATE). `origin/main` had not moved since the design branched (4c82c35), so no merge was needed.
> - **M5 autonomous run:** design decisions are in `docs/build/m5-decision-log.md`, rows 116–121. Verify took none.

## Verdict summary

**Accepted (after rework R1).** R1 added `position: relative` to `.table-scroll` (`apps/operator/src/app.css`, `432339c`), so the table's visually hidden `.sr-only` text is clipped by the scroll region. Re-checked with a stubbed-API render of the built console at 375 × 5000: `/alerts` with two open alerts is 375 px wide (608 px with the line removed), `/audit` 375. CI run 170 then ran AC-11's remaining E2E steps for the first time: Firefox and WebKit passed the whole spec; Chromium failed at line 223 because `check()` on the URL-driven Acknowledged radio saw no immediate state change (React re-renders it after the navigation). Test corrected to click and then expect it checked (as `insights.e2e.ts` does); run 171 green. All eleven acceptance criteria pass.

Original verdict, kept for the record: **Rework (R1).** One acceptance criterion fails: AC-11's E2E (`abuse-limits.e2e.ts:208`) finds the Alerts page 590 px wide at 375 px in Chromium and WebKit (CI run 169; Firefox passed). Cause, reproduced here with a stubbed-API render of the built console: the visually hidden `.sr-only` spans inside the table (the "Action" header and each Acknowledge button's hidden text) are `position: absolute`, and `.table-scroll` (`apps/operator/src/app.css:542`) is not positioned, so they escape the scroll region's clipping and widen the page (scrollWidth 595). Adding `position: relative` to `.table-scroll` brings it to 375. That is production CSS, so it goes back to a build session. Everything else passed: AC-1 to AC-10 by tests re-run here and in CI, and every CI job other than E2E on run 169. The E2E steps after line 208 (filter, acknowledge, Acknowledged view, second axe pass) have not run yet.

## Audit standard

Each AC is checked against its requirement text, then against the test that claims it: the assertion must check what the criterion says (nothing stored, no model call, counts only), with a fake clock or explicit `now`, and cross-tenant cases where counts are kept. Code was read for the invariants in `AGENTS.md` (limits before any write or LLM call, tenant from the widget key, platform table grants, audit codes only).

## Audit table

| AC | Requirement | Evidence | Result |
|---|---|---|---|
| AC-1 | GOV-13 per-visitor limit (widget) | `widget-limits.int` 21st message → 429 `RateLimited`, `retryAfterSeconds` and `Retry-After`, no message, outbox or usage row; other visitor fine; accepted after the window (fake clock) | Pass |
| AC-2 | GOV-13 per-tenant conversations | `widget-limits.int` 31st conversation → 429, nothing created, flags once; other tenant unaffected | Pass |
| AC-3 | GOV-13 other channels, before LLM | `turn-limit.int` (agent) Telegram 21st turn: no generate/embed call, one `rate_limited` notice with a `message_deliveries` row, 22nd adds none; thrown limiter runs the turn; agent-worker binding unit test | Pass |
| AC-4 | GOV-13 automation detection, no CAPTCHA | `widget-limits.int` missing header, `w1;i0`, `t500`, garbage all 201; 25 human-looking not counted; 20th suspect raises one alert, 21st updates the count; `signals.test.ts` per field and malformed; CORS preflight allows the header | Pass |
| AC-5 | GOV-13 abuse flags | `widget-limits.int` first refused conversation → one `conversation_limit`; 10 refused messages → one `message_limit` with `visitors`; `abuse.test.ts` detail schemas numbers only; `rls.int` dedupe upsert and kind guards | Pass |
| AC-6 | GOV-13 spend alert | `abuse-spend.int` 3.00 vs 3.01 on US$1 × 30 days (`ratio` 3.01, `baselineDays` 30), second sweep inserts nothing, readings after `now` / older than 30 days ignored; 3-day tenant only at US$5; SGT 23:59:59 vs 00:00; deleting tenant skipped; **added in verify:** US$0.99 under the floor (9.9× the average) no alert, US$1.00 alerts with `baselineDays` 10 | Pass |
| AC-7 | GOV-13 operator alerted | `abuse-spend.int` each new alert emailed once to every active operator, none to the disabled one, no tenant contact data; a failed send counted once and not retried; scheduler `spend-alerts.test.ts` | Pass (live SES at MD) |
| AC-8 | UC-34 | `operator.int` 401 without session; 52 open newest first with tenant names and `openCount`, 50 + cursor; state/kind/tenant filters, bad state 400; acknowledge once, one `alert.acknowledged` audit entry, idempotent, unknown 404; `rls.int` `app_dashboard`/`app_visitor` SELECT denied, `app_operator` can't UPDATE `kind`/`detail` | Pass |
| AC-9 | GOV-13 WAF | `profiles.tftest.hcl`: launch has `widget-rate-per-ip` and `aws-known-bad-inputs`, no Bot Control; full adds `aws-bot-control`; CI Terraform job | Pass (live WAF at MD) |
| AC-10 | SCR-WGT-002 rate-limited | (E2E part passed in run 169 in all three browsers) widget `api.test.ts` 429 → `RateLimitedError` (body, then `Retry-After`, then 30 s), signals header only on create, en/zh notice; E2E keeps the text, shows the notice, Send disabled then back; `pnpm size`: loader unchanged 5.96 KB gz, panel 26.11 KB of 35 | Pass |
| AC-11 | SCR-OPS-006 | operator `alerts.test.ts` kind and detail texts, URL filters, focus order pass; E2E: operator sees the bakery's `message_limit` flag and axe passes at 1440, but at 375 × 5000 the page was 590 px wide (run 169, F4); after R1 the whole spec passes: 375 px, kind filter, acknowledge with focus kept, Acknowledged view with who and when, axe at both widths | Pass (after R1; runs 170–171) |

## Changed existing tests (reviewed, not weakened)

- `platform/rate-limit.test.ts`: `toEqual` now includes the new `resetMs` and adds `peek` assertions (stronger).
- `contracts/support-access.test.ts`: 0064's check list is compared with `OPS_AUDIT_ACTIONS` minus FEAT-071's new `alert.acknowledged`; `abuse.test.ts` checks 0069's list in full.
- `db/rls.int.test.ts`: the notice-kind rejection case used `rate_limited` as its unknown kind, which 0069 makes valid; now `not_a_kind`.
- `widget/api.test.ts`: import line widened for `RateLimitedError`.
No skips, `.only` or loosened assertions.

## Corrected tests

- Added `governance/test/abuse-spend.int.test.ts` "needs at least US$1 today and averages over the days a younger tenant has" (AC-6 floor and 10-day baseline).
- `e2e/tests/abuse-limits.e2e.ts`: its setup deleted from `operator_alerts` by `tenant_id`, which the table doesn't have (`target_tenant_id`); CI run 168 failed it in all three browsers in 3 ms. Column name corrected; no assertion changed.
- `e2e/tests/abuse-limits.e2e.ts:223` (re-verify): `check()` on the Acknowledged radio failed in Chromium ("Clicking the checkbox did not change its state"): the radio is controlled by the URL, so its checked state follows a re-render after the click. Now `click()`, then `toHaveURL(/state=acknowledged/)` and `toBeChecked()`, the pattern `insights.e2e.ts` uses. Same end state asserted, nothing removed.
- `platform/test/rate-limit.int.test.ts` (Valkey, container-only, so not run in the build): still expected `hit` without the `resetMs` that T3 added; CI run 168's integration job failed on it. Now asserts `resetMs` within the window and not growing, exactly 1000 on a new window, and `peek` (as the unit test does). Checked here against a local Redis: 2/2.
No production code changed.

## Independent execution

All run in this session (2026-12-23), `scripts/test-env.sh scripts/check-summary.sh`:
- `pnpm format:check`, `pnpm lint` (ESLint, dependency-cruiser, RTM), `pnpm typecheck`: PASS.
- `pnpm test`: 222 files, 2,240 tests PASS.
- `@kaki/tenancy test:coverage` 94, `@kaki/agent test:coverage` 583, `@kaki/db test:integration` 307, `@kaki/contracts test` 150: PASS.
- `@kaki/governance test:integration`: 92 PASS incl. `abuse-spend.int` 7/7; `anchors` and `tenant-purge` need an S3 container (no container runtime here; untouched by this feature; CI runs them).
- `@kaki/api test:coverage`: 59 of 60 files PASS incl. `widget-limits.int` and `operator.int`; `uploads.int.test.ts` needs a LocalStack container (unrelated).
- widget 80, operator 51, scheduler-worker 38, agent-worker 1 unit tests; `pnpm build`, `pnpm size`: PASS.

Re-verify after R1 (only `app.css` and docs changed since the run above): `pnpm format:check`, operator unit 51/51, operator build PASS; stubbed-API render of the built console at 375 × 5000: `/alerts` 375 px (608 px with the R1 line removed), `/audit` 375 px; e2e typecheck, eslint and prettier on the corrected spec PASS.

## Direct verification

- Widget limits run in the routes before any insert, with the tenant from the widget key; a refusal writes nothing to tenant tables (only the Valkey counters and, past a threshold, `ops_raise_alert`). The turn limit sits at the top of `runVisitorTurn`, before triage, so no model call on refusal (ADR-007, UC-20).
- `operator_alerts` is a platform table like `operator_audit`: no tenant zone grant, `app_operator` SELECT plus UPDATE of the acknowledgement columns only, every other write through `SECURITY DEFINER` functions owned by NOLOGIN `kaki_ops_alerts`; `app_visitor` can raise only the three abuse kinds. Details are counts and money only (ADR-014).
- Visitor-path limiters fail open on Valkey errors (D6), tested on both widget routes and the turn.

## Findings

- F1 (MD): live WAF rule behaviour and SES delivery of alert emails are checked at the first deployment; Bot Control turns on with `profile = "full"` (ADR-023).
- F2 (design D8): crawl-abuse reports on SCR-OPS-006 are not built (no intake); follow-up already in pending actions.
- F3 (note): `operator_alerts` has no FK to `tenants`, so a purged tenant's alerts stay (numbers only; the console shows the tenant ID), the same as `operator_audit`. No PII, so no purge entry is due; `tenant_purge()` is unaffected.
- **F4 (rework R1, fixed in `432339c`):** `.table-scroll` needs `position: relative` so absolutely positioned `.sr-only` children are clipped by the scroll region (STATE.md lesson from FEAT-075: `.sr-only` needs a positioned clipping ancestor). The same rule protects the audit table and any other table with hidden text in a cell.
- Ken to review D3, D4, D6 and the T8 deviations (decision-log rows 116–121; pending actions).

## RTM

Test ref appended to:
- GOV-13 (partial: live WAF rules and SES alert email at MD; Bot Control with the full profile).

`node scripts/check-rtm.mjs FEAT-071 --stage verify`: `RTM check passed (FEAT-071).` (2026-12-23, after R1)

## CI

- **Run 168** at `6966782` (build head): E2E failed in all three browsers in setup (`operator_alerts.tenant_id` does not exist) and the integration job on the Valkey limiter test (`resetMs`); both test-only, corrected in `90c7a82`. All other jobs green.
- **Run 169** at `90c7a82`: format, lint, typecheck, unit, integration and coverage, build and widget budget, AI eval, Terraform, scans, workflow lint and E2E Firefox green; E2E Chromium and WebKit failed only `abuse-limits.e2e.ts:208` (page 590 px wide at 375 px, F4). 122 other specs passed in each browser.
- **Run 170** at `432339c` (R1): every job green except E2E Chromium, which failed `abuse-limits.e2e.ts:223` (`check()` on the URL-driven Acknowledged radio, corrected test); Firefox and WebKit passed the whole spec, including the 375 px check that R1 fixed.
- **Run 171** at `0ea865d`: **all green** (attempt 1), all eleven jobs including E2E in Chromium, Firefox and WebKit. Commits after it change only docs.
