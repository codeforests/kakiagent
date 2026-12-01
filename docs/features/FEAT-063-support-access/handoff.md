# Handoff: FEAT-063 — Support access grants
Branch: feat/FEAT-063-support-access · PR: none · Updated: 2026-12-01 by build (backend)
Stage done: build (T1–T5 of 9)
Next: build (UI) — kickoff: "Build FEAT-063 (UI) on branch feat/FEAT-063-support-access. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Dashboard routes: `GET/POST /api/v1/support-access` (Owner; POST needs re-auth → 403 `reauth_required`; 409 `grant_exists`; 400 shape), `POST /api/v1/support-access/:id/revoke` (409 `not_active`, 404). Contracts: `SupportAccessView`, `SupportGrant`, `CreateSupportGrantBody`, `SUPPORT_AREAS`/`SUPPORT_HOURS`/`SUPPORT_NOTE_MAX`. Admin/Agent get 403 `forbidden` on all three (D11).
- `/api/v1/me` now has `supportAccess: { areas, expiresAt, inUse } | null` for every member (banner).
- D13 (build): sessions are ended by the operator side only; the page shows an open session of a revoked/expired grant (or an idle one) as ended with the derived reason and time — `SupportGrant.sessions[].endedAt/endReason` already carry it, the UI just renders them.
- Operator routes (in the `/ops/v1` scope, `apps/api/src/support-ops.ts`): `GET /tenants/:id` has `support: { grant: { id, areas, grantedAt, expiresAt, grantedByName, operator } | null, mySession }`; `POST /tenants/:id/support/sessions` (step-up → 403 `step_up_required`; 201 new, 200 resumed; 409 `no_grant`/`grant_in_use`/`tenant_suspended`); `GET …/support/session` → `SupportSession` or 403 `support_ended { reason }` (`reason` incl. `no_session`); `POST …/support/end` → 204; reads `GET …/support/conversations` (`SupportConversationPage`), `…/conversations/:cid` (`SupportConversation`), `…/conversations/:cid/messages?before` (`ThreadPage`), `…/facts` (`FactList`, `SupportFactQuery`), `…/sources` (`SourceList`); 403 `area_not_granted`. New `OPS_ERRORS` codes are in contracts and `operator.ts`.
- Operator console: `apps/operator/src/lib/audit.ts` already has placeholder texts and a "Support access" filter group for `support.session_started|session_ended|viewed` (its test needs one per code); adjust wording per ui-design if needed.
- Dashboard `lib/audit.ts` `eventText` still needs the five `support.*` texts (T6).
- `@kaki/identity` capability `support.manage` (Owner only) exists; the dashboard can gate on `role === 'owner'` as the Settings row does.

## Left to CI or later
- E2E `support-access.e2e.ts` and axe renders (verify stage's GitHub CI; no Docker here). The operator in E2E signs in through Mailpit + TOTP (dev seed), as FEAT-070's spec does.
- `governance` `anchors.int.test.ts` and `api` `uploads.int.test.ts` not run here (LocalStack S3); unrelated. `operator.ts` errors moved to `ops-errors.ts` (depcruise cycle).

## Pending for Ken
- None blocking. Review at the M5 log: D1, D2, D5 (design), D13, D14 (build, rows 73–74); the mockup is unreviewed (D10).

## Token use (build backend, 2026-12-01; `/mnt/project-files` absent, so recorded here)
- ~75 tool calls; context from ~85k to ~215k (≈130k new): FEAT-070 migration 0063 read whole (~6k, the pattern for 0064), inbox/kb reads by range (~8k), operator.ts and exports.ts by range (~8k), test neighbours (~10k), the rest my own writes (~45k output: migration, two domain files, two route files, four test files).
- Compared with the design stage (≈80k new): bigger, as expected for five tasks with integration suites; no test reruns beyond two small fixes (pgcrypto not installed in tests; seed user without display name).
- Saves next time: an index of the RLS suite's helpers in code-map (I read its header and one block, ~4k); `pnpm tokens` must run before `@kaki/api typecheck` in a fresh clone.
