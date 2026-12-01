# Handoff: FEAT-062 — Tenant data export
Branch: feat/FEAT-062-tenant-data-export · PR: https://github.com/codeforests/kakiagent/pull/82 · Updated: 2026-12-01 by verify
Stage done: verify (accepted; PR ready, CI run 154 green at `1137803`; squash-merge not done: the session's permission check refused it)
Next: design FEAT-070 (M5 order in `docs/build/STATE.md`) — started by the orchestrating session, not by this one.

## What the next stage needs
- `EXPORT_STORES` (`packages/governance/src/export/stores.ts`) must classify every new tenant table, like `DSR_STORES` and `RETENTION_STORES`; an exported table also needs `app_export` SELECT grants (column lists leave out `omit` columns).
- New trust zone `export` (`app_export`, `EXPORT_DATABASE_URL`, `APP_EXPORT_PASSWORD`).
- E2E inputs must not depend on the time of day: the dev bakery is open Mon–Fri 8–19 SGT, and escalations get the consent card only after hours (CI run 153).

## Left to CI or later
- Nothing. Follow-ups (report Findings): build alerts check active membership while the sweep checks Owner/Admin; a download is audited before the URL is signed.

## Pending for Ken
- Squash-merge PR #82 at head `c186946` (docs-only after the green code head `1137803`); this session's merge call was refused.
- Decision log rows 36–48 to review. `/mnt/project-files` is missing, so token notes are below.

## Token use (verify session, 2026-12-01)
- About 60 tool calls. New context went mostly on the migration and builder review (~15k), the CI E2E log triage (~8k) and the fake-triage/`cardForReply` hunt for the run-153 failure (~6k). Local coverage runs for governance/api/platform fail only on Testcontainers suites (no Docker); CI covers them. CI artifacts can't be downloaded here (blob host blocked), so failures are read from job logs.
- Would save more: a code-map note that the dev tenant's hours change agent outcomes in E2E; reading only the `✘`/error lines of a job log first.
