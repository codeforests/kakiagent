# Handoff: FEAT-072 — Security incident register and tenant notifications
Branch: feat/FEAT-072-security-incidents · PR: none · Updated: 2026-12-24 by design
Stage done: design
Next: build (backend, T1–T5) — kickoff: "Build FEAT-072 (backend) on branch feat/FEAT-072-security-incidents. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Pattern to copy: FEAT-071 (`0069_abuse_protection.sql`, tenancy `admin/alerts.ts`, governance `abuse/email.ts`, scheduler `spend-alerts.ts`). Incidents are platform tables like `operator_alerts`: not tenant-scoped, no registry entries, no `tenant_purge()` entry.
- Migration is `0070_security_incidents.sql`; new NOLOGIN owner `kaki_incidents`; `ops_incident_due_sweep` is owned by `kaki_ops_alerts` (it writes `operator_alerts`).
- Routes go in a new `apps/api/src/operator-incidents.ts`, registered inside the `/ops/v1` scope of `operator.ts` (reuse `opFrom`, `requireStepUp`, `OPS_ERRORS`). Only the notice queue route needs step-up.
- Operator text goes through `piiMask` (`@kaki/platform`) before storing; `operatorAudit` detail carries ids and codes only, never text.
- `SUPPORT_EMAIL` is optional in the api config: queuing a notice needs it (409 `no_support_email`); add a local value in `scripts/gen-local-env.mjs`.
- Every dated query takes an explicit `now` (STATE.md lesson); refs use the SGT year.
- UI session (T6–T9): `ActionDialog` + step-up for the notice, focus on Cancel; tables inside positioned `.table-scroll`; URL-driven radios in E2E: click then `toBeChecked()`. Check the Tenants list query's search parameter before building the add-businesses search.

## Left to CI or later
- E2E (`incidents.e2e.ts`) and screen axe runs in the verify stage's GitHub CI; live SES delivery and alarm wiring at MD.

## Pending for Ken
- Non-blocking review: decision-log rows 122–127 (D2 email only, D3/D8 12-hour alert, D6 no retention purge).
- Tabletop test of the incident runbook before pilot go-live (GOV-10 stays partial until recorded).
