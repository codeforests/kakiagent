# Handoff: FEAT-010 — Ownership transfer and tenant deletion
Branch: feat/FEAT-010-ownership-transfer-tenant-deletion · PR: https://github.com/codeforests/kakiagent/pull/86 (draft) · Updated: 2026-12-01 by build (UI)
Stage done: build (T1–T10 of 10; status developer-done)
Next: verify — kickoff: "Verify FEAT-010 on branch feat/FEAT-010-ownership-transfer-tenant-deletion. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage verify."

## What the verify stage needs
- Dashboard: `pages/ownership.tsx` (SCR-APP-053), `pages/ownership-accept.tsx` (SCR-APP-060), `shell/tenant-deleting.tsx` (Owner's scheduled shell with banner 6 and restore; the closed SCR-APP-059 page for others), `lib/ownership.ts`, `lib/deleting.ts`; the Home notice, the Settings row (Owner), audit texts, `role_changed` → refetch `me`. `ExportPanel` was extracted from `pages/export.tsx` and reused on the scheduled page.
- Operator: `StateChip` `deleting`, state filter "Deleting", tenant page `deletion-alert` with Change plan and Suspend hidden.
- Small deviations from ui-design.md (all conservative, no decision needed): accepting navigates to `/settings/ownership` with the toast instead of showing the "Accepted" alert in place; `owner_changed` and `tenant_deleting` refusals on the accept page get their own lead texts; the "Ends" meta shows date and time.
- Typecheck fixes outside the screens: `welcome.tsx` sets `deletion: null` on the new workspace's `me`; `memberToastText`/`MemberEventNotice` take only conversation member events.
- The E2E spec changes the dev tenants (ownership round trip, deletion and restore of the second tenant) and puts them back in `afterAll` by SQL as a fallback, including the second tenant's live channels; its fresh member is deactivated afterwards.

## Left to CI or later
- `e2e/tests/ownership-deletion.e2e.ts` and axe renders run in GitHub CI only (no Docker here). Watch: the invite-then-sign-in path for a fresh Admin, Mailpit re-auth four times (timeout 420 s), and the operator two-step reset shared with `support-access.e2e.ts`.
- Backend integration suites were run in the backend session; re-run them fresh (governance and API S3 suites need `KAKI_TEST_S3_ENDPOINT`).

## Pending for Ken (none blocks verify; M5 decision log rows 78–90)
- D5, D6, D13, D15, D17, D19 as listed in the design and the log.
- /mnt/project-files is not mounted: token notes are below.

## Token use (UI build session, 2026-12-01: T7–T10)
- About 60 tool calls; context grew by roughly 150k from the starting prompt. Biggest spends: reading the support-access page as the pattern (~10k), the E2E patterns (support-access, team), and the stubbed Playwright check.
- Modern Web Guidance: skill present (y), not searched; the patterns used (dialog, radio group, typed confirmation, focus on step change) already exist in `@kaki/ui` and design.md, which win on conflict.
- Compared with the backend build (~150 calls, ~200k), the UI build was cheaper per task because the FEAT-063 page gave a close pattern.
