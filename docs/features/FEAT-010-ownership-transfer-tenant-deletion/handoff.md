# Handoff: FEAT-010 — Ownership transfer and tenant deletion
Branch: feat/FEAT-010-ownership-transfer-tenant-deletion · PR: https://github.com/codeforests/kakiagent/pull/86 (ready) · Updated: 2026-12-01 by verify
Stage done: verify (accepted)
Next: merge by the orchestrating session; then **the M5 run pauses for Ken's review** before FEAT-067 (kickoff once he says so: "Design FEAT-067. Branch feat/FEAT-067-<slug> (create it from main). Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage design.")

## What the next stage needs
- Verify fixed AC-5: `resolve_widget_key()` (in 0065) reports `deleting`, so the widget config, logo and privacy page refuse a deleting tenant (decision row 91, API test).
- The purge catalogue test now checks statically that every `tenant_id` table is in `tenant_purge()` and deletable by `kaki_tenant_purge`: new tenant tables need both.
- GitHub CI run 162 at `bc320c0`: all green (attempt 1). Local checks and the feature's integration suites passed (acceptance-report.md).

## Left to CI or later
- Follow-ups: a visitor token issued before scheduling (≤ 1 h) can still add messages to an open widget chat; background work during grace; anchors' retention; a `tenant_deletions` console view.
- Firefox `handoff.e2e.ts:244` `toBeFocused` flaked once (run 161); watch for a repeat.

## Pending for Ken
- Review of decision rows 78–91 (D5, D6, D13, D15, D17, D19 and the verify fix), and the M5 pause before FEAT-067.
- /mnt/project-files is not mounted: token notes are below.

## Token use (verify session, 2026-12-01)
- About 90 tool calls; context grew by roughly 140k. The biggest costs were reading migration 0065 in full (~25k, needed for the security review), the design (~12k), and CI log triage across three runs. moto had to be installed in a venv for the S3 suites.
- Compared with FEAT-063's verify, this one cost more: it had a larger migration, two E2E reruns, and one acceptance fix.
