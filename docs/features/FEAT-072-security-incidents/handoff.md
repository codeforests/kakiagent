# Handoff: FEAT-072 — Security incident register and tenant notifications
Branch: feat/FEAT-072-security-incidents · PR: https://github.com/codeforests/kakiagent/pull/92 (draft) · Updated: 2026-12-24 by build (UI)
Stage done: build (T1–T10 of 10)
Next: verify — kickoff: "Verify FEAT-072 on branch feat/FEAT-072-security-incidents. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the next stage needs
- Screens: `apps/operator/src/pages/incidents.tsx` (`/incidents`), `pages/incident.tsx` (`/incidents/:id`), texts in `lib/incidents.ts`, chips in `parts/incident-parts.tsx`; nav count in `shell.tsx`; alert texts/link in `lib/alerts.ts` + `pages/alerts.tsx`; audit texts in `lib/audit.ts`; dashboard `incident.notified` text in `apps/dashboard/src/lib/audit.ts`.
- **Shared-component change:** `@kaki/ui` `FormDialog` takes `onOpenAutoFocus`; operator `ActionDialog` takes `focusCancel` (notice dialog opens on Cancel, D4).
- Deviations from ui-design: "Mark not affected" also opens a small dialog (optional note), as Mark affected does; timeline lines don't include counts (events carry only the note, backend handoff); a pending row's button reads "Send update" (aria-disabled) and its Notice due cell "Queued at …"; table captions are "Businesses in this incident" / "Notices sent to businesses" so the card and table regions have different names (axe landmark-unique).
- E2E `incidents.e2e.ts` waits up to 90 s for the scheduler send (`INCIDENT_SWEEP_MS` 60 s) and finds the notice in Mailpit by subject `Security incident notice <ref>: your business data was affected`; bakery Owner `owner@kaki-bakery.test` checks `/settings/audit`.

## Left to CI or later
- E2E (`incidents.e2e.ts`, three browsers) and the live-stack axe runs: GitHub CI in verify. Only a stubbed render ran here.
- Live SES delivery and alarm wiring at MD.

## Pending for Ken
- Non-blocking review: decision-log rows 122–127 (D2 email only, D3/D8 12-hour alert, D6 no retention purge).
- Tabletop test of the incident runbook before pilot go-live (GOV-10 stays partial until recorded).
- Optional: look over the two new console screens (no mockup, D10).
