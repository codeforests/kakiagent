# Handoff: FEAT-059 — Retention settings and purge job
Branch: feat/FEAT-059-retention-purge · PR: https://github.com/codeforests/kakiagent/pull/80 · Updated: 2026-11-30 by verify
Stage done: verify (accepted)
Next: design FEAT-062, which the orchestrating session starts (M5 run). This feature needs no further stage.

## What the next stage needs
- Report: `acceptance-report.md` (all 11 ACs pass; verify added one AC-4 test for the superseded-lead clause, in the `contact_merge()` shape).
- New tenant tables must be classified in both `DSR_STORES` and `RETENTION_STORES` (each registry's test fails otherwise).
- Supersession only happens between leads of different contacts in one merge cluster (`leads_one_open_uq`); fixtures must follow that shape.

## Left to CI or later
- Nothing for this feature. CI run 150 (build head) was green, including E2E in all three browsers; run 151 ran on the final code head (see the report and the PR).

## Pending for Ken
- Findings 1: the purge runner logs a failing tenant without the cause (ops follow-up, M5 decision log).
- D11: the mockup wasn't reviewed (autonomous run).

## Token use (/mnt/project-files missing, so noted here)
- Verify: ~45 tool calls, roughly 110k new context: design and tasks (~30k), the migration (~25k), runner, API and UI code (~20k), test reading and the added test (~15k), checks and CI (~10k), documents (~10k). One wrong first test shape cost one extra integration run. About the same as FEAT-061's verify.
