# Handoff: FEAT-070 — Operator console
Branch: feat/FEAT-070-operator-console · PR: none · Updated: 2026-12-01 by design
Stage done: design (technical-design D1–D16, ui-design, mockup, manifest, tasks T1–T9, RTM/plan refs; `check-rtm FEAT-070` passes)
Next: build (backend, T1–T5) — kickoff: "Build FEAT-070 (backend) on branch feat/FEAT-070-operator-console. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."
Then: "Build FEAT-070 (UI) on branch feat/FEAT-070-operator-console. …" for T6–T9.

## What the next stage needs
- Operator API = `/ops/v1/*` on the `api` role, cookie `kaki_ops`, trust zone `operator` (`app_operator`, `OPERATOR_DATABASE_URL`, `APP_OPERATOR_PASSWORD`) (D1). Operators have their own tables; reuse only identity's pure helpers (`totp.ts`, `recovery.ts`, token hashing, mailer) (D2).
- Cross-tenant reads only via `ops_tenants()`/`ops_tenant()` (NOLOGIN `kaki_ops_read`); `app_operator` writes tenants through `withTenant` with column grants and appends to the tenant chain as `app_export` does in 0062 (D6, D9).
- `operator_audit.target_tenant_id` is deliberately not `tenant_id`, so the RLS coverage test doesn't treat it as tenant-scoped; if that test lists platform tables, add the operator tables there.
- `visitor_tenant_state()` changes its return type: DROP + CREATE, re-grant to `app_agent_visitor` and `app_dashboard` (0019, 0027).
- Suspension reuses the gate's `paused` reason so existing callers need no change (D8); the kill-switch columns are untouched.
- Plan = `tenants.plan` default `growth`; "trial" = unassigned (SRS D10); no limits here (FEAT-067) (D7).
- Step-up (TOTP within 10 min) on plan change, suspend, unsuspend and recovery-code regeneration (D4).
- The operator app copies the dashboard's small form helpers (apps can't import apps) and adds react-router, TanStack Query, zod, uqr, `@kaki/contracts` at the dashboard's pinned versions (D13).

## Left to CI or later
- E2E `operator-console.e2e.ts` and axe (verify stage's GitHub CI). `terraform validate/test` in CI if the registry is unreachable.
- MD (Ken): the console's own hostname and any WAF IP allow-list for `/ops/v1` (design §8).

## Pending for Ken
- Decision log rows 50–60 (FEAT-070 D1–D16) for review; none blocks the build. Mockup not reviewed (D14).
- `/mnt/project-files` is missing, so the token notes are below and pending items are only here.

## Token use (design session, 2026-12-01)
- About 40 tool calls. New context mostly went on STATE.md + the skill (~12k, read whole once), code-map sections (~8k), schema/identity/gate/auth reads (~10k), FEAT-062 format (~6k), and writing the four documents (~25k output).
- Modern Web Guidance: skill present (y). Searches "one time code input", "sortable data table"; retrieved `sms-otp-form` (single OTP input with `inputmode`/`autocomplete="one-time-code"` → ui-design SCR-OPS-001 and step-up) and `responsive-table` (focusable named region, caption, row headers → SCR-OPS-002/008). Conflicts: stacked mobile table and `@container` (design.md §4.9 OPS won); WebOTP (not SMS, not used). Guides added ~4k tokens. A first attempt that ran `cd /tmp` before the search was refused by the sandbox; running from the repo worked.
- Compared with FEAT-062's design: similar size; saved by reading the FEAT-062 design only by headings plus §6/§7. Would save more: a code-map line on where `visitor_tenant_state()` was last defined and how `sessionFrom` reads tenant state.
