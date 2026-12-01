# Handoff: FEAT-063 — Support access grants
Branch: feat/FEAT-063-support-access · PR: none · Updated: 2026-12-01 by design
Stage done: design
Next: build (backend) — kickoff: "Build FEAT-063 (backend) on branch feat/FEAT-063-support-access. Read docs/build/STATE.md, then run .claude/skills/feature-stage/SKILL.md, stage build."

## What the next stage needs
- Backend = T1–T5; UI = T6–T9 (`## Build session 2 (UI)` in tasks.md).
- The key invariant (D3): every tenant table `app_operator` may SELECT gets a RESTRICTIVE `support_read` policy in the same migration. The PUBLIC permissive `tenant_isolation` policy alone would let any operator read any tenant once `app.tenant_id` is set. T1's RLS cases prove it table by table.
- Check the exact table list the reused reads touch (`listConversations`, `conversationSummary`, `getConversation`, `getThread`, `listFacts`, `listSources`, plus anything `toSummary` joins) before writing 0064, and list any extras in design §4.
- `withSupport` sets `app.operator_id` and `app.support_session_id` from the verified operator session and the server-side session row only.
- Owner names for `support.granted`/sessions: `memberNames`; operator names are snapshots on the rows (D8). Team members in support reads are unnamed (the names resolver returns none).
- `OPS_AUDIT_ACTIONS` and `operator_audit_action_ck` must stay equal (contracts test reads 0064).
- Decisions D1–D12 are in the design §7 and decision log rows 65–72.

## Left to CI or later
- E2E `support-access.e2e.ts` and the axe renders run in the verify stage's GitHub CI (no Docker here).

## Pending for Ken
- None blocking. Review at the M5 log: D1 (durations and areas), D2 (one operator per grant), D5 (read surface); the mockup is unreviewed (D10).

## Token use (design, 2026-12-01; `/mnt/project-files` absent in this session, so recorded here)
- Model: Opus 5.5 family; ~40 tool calls; context grew from ~85k to ~165k (≈80k new): FEAT-070 design read whole (~12k, the base this feature extends), use cases, inbox/kb read functions by range (~10k), the decision log and FEAT-070 ui-design via an oversized `cat` (~10k wasted: read with `tail`/`sed` next time).
- Output ≈ 20k (design 160 lines, ui-design, tasks, mockup, manifest, log rows).
- Modern Web Guidance: skill present (y) but the pinned `pnpx modern-web-guidance@1.0.1 search` was refused by the session's permission classifier; no guides retrieved, nothing changed by guidance, ~1k tokens spent on the attempt.
- Saves next time: read FEAT-070's design §3–§5 only, not whole; don't `cat` docs to find a format.
