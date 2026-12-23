# Handoff: FEAT-071 — Abuse protection and spend alerts
Branch: feat/FEAT-071-abuse-protection · PR: none · Updated: 2026-12-23 by design
Stage done: design
Next: build (backend, T1–T6) — kickoff: "Build FEAT-071 (backend) on branch feat/FEAT-071-abuse-protection. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Decisions D1–D10 in technical-design.md §7 (decision log rows 116–121). Row 115 records the FEAT-066 merge.
- Migration is `0069_abuse_protection.sql`. `operator_alerts` is a platform table (like `operator_audit`): not in `TENANT_SCOPED_TABLES` or the DSR/retention/export/purge registries.
- `RateLimiter.hit` gains `resetMs` for `Retry-After`; existing callers ignore it.
- Visitor-path limiters fail open (D6); dashboard ones stay fail-closed. Suspect traffic is never refused (D3).
- `gen-local-env.mjs` must write `WIDGET_NEW_CONVERSATIONS_PER_MIN=600` (CI E2E shares the bakery tenant); per-visitor stays 20 so E2E can hit it.
- Existing widget api and turn tests must pass unchanged (default limits are above what they send).

## Left to CI or later
- E2E (T9) and screen renders run in the verify stage's GitHub CI. Live WAF and SES at MD.
- `terraform test` needs the terraform CLI; if absent locally, note it and leave fmt/validate/test to CI.

## Pending for Ken
- Non-blocking review: D3 (flag, don't block, until Bot Control), D4 (thresholds), D6 (fail open). Added to pending-actions.md.
