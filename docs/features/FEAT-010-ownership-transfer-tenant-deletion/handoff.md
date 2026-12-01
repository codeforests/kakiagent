# Handoff: FEAT-010 — Ownership transfer and tenant deletion
Branch: feat/FEAT-010-ownership-transfer-tenant-deletion · PR: none · Updated: 2026-12-01 by build (backend)
Stage done: build (T1–T6 of 10, backend complete)
Next: build (UI, T7–T10) — kickoff: "Build FEAT-010 (UI) on branch feat/FEAT-010-ownership-transfer-tenant-deletion. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the UI session needs
- Routes (`/api/v1`): `GET /ownership` (Owner) → `OwnershipView`; `POST /ownership/transfer` `{ userId }` (re-auth) → 201 `OwnershipTransfer`; `POST /ownership/transfer/:id/cancel`; `GET /ownership/incoming` → `IncomingTransfer | null`; `POST /ownership/incoming/:id/accept` (re-auth) → `{ role: 'owner' }`; `POST /ownership/incoming/:id/decline` → 204; `GET /tenant/deletion` (any member, open while deleting) → `TenantDeletion | null`; `POST /tenant/deletion` `{ confirmName }` (Owner, re-auth) → 201; `POST /tenant/deletion/restore` (Owner, re-auth) → `{ restored, channelsToReconnect }`.
- Errors are `{ error, message }` with codes from `OWNERSHIP_ERRORS` (contracts). Accept by someone else is 404 `not_found`; accept's `not_admin` is 409. Every other tenant route answers 403 `tenant_deleting` while scheduled; `/me` (`tenant.status: 'deleting'`, `tenant.deletion`, `incomingTransfer`) stays open. Exports (`/exports*`) stay open for the Owner only.
- Realtime: `/ws` refuses 4403 reason `tenant_deleting`; open sockets close with it. `MemberEvent { type: 'role_changed' }` arrives on both people's member channel after an accept → refetch `['me']`.
- Operator: list filter `state=deleting`, `OpsTenantRow.status` `deleting`, `OpsTenantDetail.deletion { requestedAt, deleteAfter } | null`; plan/suspend/unsuspend → 409 `tenant_deleting` (`OPS_ERRORS`).
- Audit event types for `lib/audit.ts` texts: `ownership.transfer_requested|transfer_cancelled|transfer_declined|transferred`, `tenant.deletion_scheduled` (`{ graceDays }`), `tenant.deletion_cancelled` (`{ channels }`), `channel.offline|channel.disconnected|channel.domain_removed` with `{ reason: 'tenant_deletion' }` (actor system).
- Scheduling also closes channels (all offline, Telegram disconnected, custom email domain removed: D6), cancels a pending transfer and revokes a live support grant. Restore leaves channels offline.
- Code: `@kaki/tenancy/deletion`, `@kaki/governance/tenant-purge`, `channels/src/deletion.ts`, `apps/api/src/{ownership,tenant-deletion}.ts`. T10 adds these to `code-map.md`.
- Decision D19 (purge functions on `app_ingest`) added to the design and decision log row 90.

## Left to CI or later
- E2E (T9) and screen renders run in the verify stage's GitHub CI (no Docker here).
- S3 suites (governance anchors/tenant purge, api uploads) were run here against moto (`/tmp`, not committed) via `KAKI_TEST_S3_ENDPOINT`; CI uses LocalStack.
- Terraform: `terraform validate` and `terraform test` pass locally (providers from releases.hashicorp.com; the registry is blocked here). tflint not run here (CI runs it).
- Full `pnpm lint`/`typecheck`/`test` run in T10.

## Pending for Ken (none blocks the UI build; review in the M5 decision log rows 78–90)
- D5, D6, D13, D15 as listed by the design; D19 (build).
- /mnt/project-files is not mounted: token notes are below instead of `reviews/feat-010-token-use.md`.

## Token use (backend build session, 2026-12-01: T4–T6)
- About 150 tool calls; the context grew by roughly 200k from the starting prompt. Biggest spends: reading the 0065 migration, the API auth/app/export patterns, and test-run output; installing moto and Terraform providers to run the S3 and Terraform checks locally (~10 calls).
- Compared with the design session (~40 calls, ~120k), the backend build cost more per task because T4–T6 each spanned 3–5 packages.
- Would save more: a code-map entry for "tenant lifecycle" (sessionFrom gate, `user_workspaces`, `visitor_tenant_state`, object-key builders), and a test-env option for an S3 endpoint (moto) so S3 suites run in cloud sessions without ad-hoc setup.
