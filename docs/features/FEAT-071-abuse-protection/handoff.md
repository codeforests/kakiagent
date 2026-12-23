# Handoff: FEAT-071 — Abuse protection and spend alerts
Branch: feat/FEAT-071-abuse-protection · PR: https://github.com/codeforests/kakiagent/pull/91 (draft) · Updated: 2026-12-23 by build (UI)
Stage done: build (T1–T10 of 10), status developer-done
Next: verify — kickoff: "Verify FEAT-071 on branch feat/FEAT-071-abuse-protection. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the verify stage needs
- Backend (T1–T6) as in the previous handoff: routes `GET /ops/v1/alerts`, `POST /ops/v1/alerts/:id/acknowledge`; widget 429 `RateLimited` + `Retry-After`; limits 20 msgs/min per visitor, 30 new chats/min per tenant (600 locally); `message_limit` flag from 10 refusals per tenant per SGT hour; alerts dedupe per tenant, kind and hour.
- Widget (T7): `RateLimitedError` in `api.ts`; panel `limited` state; `x-kaki-signals` on create only. Panel 26.11 KB gz, loader 5.96 KB gz unchanged.
- Console (T8): `/alerts`, nav "Alerts {n} open" (60 s refetch), `lib/alerts.ts` texts and filters. Deviations from ui-design.md, all recorded in tasks.md T8: Acknowledge uses `aria-disabled` while pending (focus kept on failure); after the last open alert focus goes to the page title (the table unmounts); times use the console's `dateTime` (12-hour), like the other console pages; the widget notice's `role=status` sits on an inner span (axe `list`).
- E2E (T9) `e2e/tests/abuse-limits.e2e.ts` has never run (no local stack): it clears the bakery's `message_limit` alerts and `rl:wmx/wmv/wmvn:<bakery>:*` keys first, waits up to 65 s for Send to come back, so the test allows 240 s. It needs `DATABASE_OWNER_URL` like the other operator specs.
- Coverage: run `pnpm --filter @kaki/api test:coverage`, governance, tenancy, agent, widget and operator packages.

## Left to CI or later
- E2E (all three browsers) and axe in the verify stage's GitHub CI. Live WAF and SES at MD.
- governance `anchors` and `tenant-purge` integration suites need an S3 container (no Docker here); untouched by this feature.

## Pending for Ken
- Non-blocking review: D3 (flag, don't block, until Bot Control), D4 (thresholds), D6 (fail open), and the T8 deviations above. Already in pending-actions.md (D3/D4/D6).
