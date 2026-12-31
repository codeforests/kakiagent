# Pipeline Verification Report

> Generated: 2026-12-25, at `main` f6a8ee9 (after FEAT-073) · Scope: full sweep, M5 close · Verdict: **0 errors, 4 warnings** (all four wait for M6)
> Derived view, regenerable with `python3 scripts/pipeline-verify.py` (`--info` lists info findings, `--json F` dumps everything). The pipeline artifacts are the truth; this sweep changed nothing else. The M4 close report is in git history (`ee6e339`).

## Verdict and counts

**0 errors, 4 warnings, 11 info.** M5's 13 features (FEAT-060, 061, 059, 062, 070, 063, 010, 067, 065, 066, 071, 072, 073), plus the two owner-requested features before them (FEAT-075, FEAT-076), left no seam errors. The `check-rtm.mjs` guard added at the M4 close (a Plan ref feature must list the requirement in its plan §4 row) stopped the plan-row drift that M3 and M4 both repeated: every M5 design amended its §4 row in the same commit.

| Namespace | Defined | Cited (distinct) | Resolved | Unresolved |
|---|---|---|---|---|
| Requirements (FR + NFR) | 137 (1 removed: KB-10) | 137 | 137 | 0 |
| UC | 34 | 36 | 34 | 2 (UC-09, UC-17: the reserved-gap note in use-cases.md, info) |
| SCR | 76 | 79 | 76 | 3 (SCR-APP-061, SCR-WGT-008, SCR-OPS-010: "next free" notes, info) |
| ADR | 27 | 27 | 27 | 0 |
| FEAT | 76 | 77 | 76 | 1 (FEAT-077: "next free" note, info) |

Other counts: 137 RTM rows ⇔ 137 SRS IDs, priorities agree. 71 of 76 inventory screens in the manifest; the five missing (SCR-APP-035, -040, -054, -057, SCR-OPS-005) belong to FEAT-064, 040, 068 and 069, all M7 Shoulds not built yet. Every `source`/`extended_by` locator resolves. 62 feature folders, all in plan §4, all with technical-design.md, tasks.md and an **Accepted** acceptance report (FEAT-001 has no folder; it is the skeleton). 59 hex colours in design.md's CSS block, all in tokens.json. `node scripts/check-rtm.mjs`: passed (62 features). The last CI run on main's head (run 177, `aec6950`, FEAT-073) passed every job.

Checks run: resolution, tombstones, coverage (RTM ⇔ plan §4 and §7), RTM integrity, feature folders and verdicts, manifest locators and ui-design sections, testing conformance, value authority. Skipped: the defect ledger (`docs/defects.md` absent); design-tool locators (all screens are code-native).

## Findings

### acceptance-verification

- [WARNING ×3, carried from M3] Plan §7 assigns an NFR to an accepted feature whose report doesn't verify it: NFR-03 (FEAT-004) and NFR-05 (FEAT-006, FEAT-034). The k6 load test and the ASVS L1 checklist at M6 verify them.
- [WARNING, new in M5] Plan §7 assigns NFR-20 (operator alerts acknowledged within 1 hour in the pilot) to FEAT-071, but NFR-20's Test ref has no FEAT-071 entry. FEAT-071 built the mechanism (Alerts page, acknowledge, `acknowledged_at`); the response-time target can only be measured in the pilot, with the on-call rota at M6 (plan §7). Left for M6 like the three above, rather than appending a Test ref this sweep didn't verify.

### detailed-design

- [INFO ×3] FEAT-004, FEAT-034 and FEAT-049's Test refs credit NFR-01, NFR-11 and NFR-04, which their technical designs' "Implements:" lines don't name (the M3 fixes appended those Test refs from what the reports measured). Harmless.

### implementation-planning

- [INFO ×2] NFR-17's Plan ref names FEAT-036 and FEAT-037; §7 assigns NFR-17 to "every channel and ingestion feature", so this is consistent.

### requirements-engineering · software-architecture · ux-foundations · ui-design · project-scaffolding

- None. RTM rows and requirement columns match the SRS; ADR citations resolve; tokens agree; every M5 ui-design section is referenced from the manifest.

## Dashboard

### Counts

- **Features:** 63 of 76 verified (FEAT-001 plus 62 accepted folders). M0 to M5 features and the owner requests FEAT-075 and FEAT-076 are all accepted and merged. Not built: M1.5 and MD (wait on AWS and Bedrock accounts) and the M7 Shoulds.
- **M5 (13 features):** FEAT-060 (#70), 061 (#77), 059 (#80), 062 (#82), 070 (#83), 063 (#84), 010 (#86), 067 (#88), 065 (#89), 066 (#90), 071 (#91), 072 (#92), 073 (#93), all accepted and merged. Every decision taken during the autonomous run is in `docs/build/m5-decision-log.md` (rows 0–135; Ken reviewed rows 0–91 on 2026-12-23).
- **Requirements, by the Plan-ref ⨝ Test-ref rule** (strict: "fully" = every Plan-ref entry is a feature with a cited, non-partial report; a non-feature Plan ref such as "Foundations" or "M6 verification" keeps a row partial):

  | | Fully | Partially | Pending |
  |---|---|---|---|
  | Must FRs (99) | 43 (M4: 37) | 55 (48) | 1 (14) |
  | Should FRs (16) | 1 (0) | 5 (4) | 10 (12) |
  | Could FRs (1) | 0 | 0 | 1 |
  | NFRs (20) | 0 | 11 (7) | 9 (13) |

  M5 moved 13 Must FRs out of pending. The only pending Must FR is GOV-03 (data residency: FEAT-001 and Foundations, verified at MD). The strict rule undercounts rows that a later report completed: DSH-06, DSH-08 and GOV-05, for example, are complete per STATE.md (FEAT-063, FEAT-065 and FEAT-061 reports say so) but count as partial because an earlier entry is marked partial.
- **M5 requirements still partial, by design** (each recorded in STATE.md and `pending-actions.md`):
  - AUTH-08, GOV-07, GOV-11: the legal text arrives after legal review and is published from the console after MD (FEAT-073).
  - GOV-10: Ken's runbook tabletop test before the pilot; live SES and alarms at MD (FEAT-072).
  - GOV-13: live WAF rules and SES alert email at MD (FEAT-071).
  - DSH-02: thumbs up and ratings with FEAT-031 (FEAT-066).
  - DSH-04: plan features with FEAT-030 and FEAT-053 (FEAT-067).
  - AUTH-03 and GOV-01: each later sensitive action brings its own re-auth and audit events.
- **Screens:** 71 of 76 inventory screens in the manifest (M4: 53).
- **Open defects:** no ledger. **Open escalations:** none blocking; owner decisions and later checks are in `pending-actions.md` (project files).

### Per-feature stage

All 62 feature folders: **verified** (acceptance report Accepted). FEAT-001: verified (skeleton). Every other plan feature: **planned**. This agrees with `docs/build/STATE.md`'s merged list.

### Per-requirement lifecycle

Designed: "yes" = a feature technical design is in the Design ref; "ADR only" = only architecture-level refs so far. Verified by the strict rule above.

| Req | Pri | Plan ref | Designed | Verified |
|---|---|---|---|---|
| ONB-01 | Must | FEAT-005 | yes | fully |
| ONB-02 | Must | FEAT-035 | yes | fully |
| ONB-03 | Must | FEAT-009 | yes | fully |
| ONB-04 | Must | FEAT-012 | yes | partially |
| ONB-05 | Must | FEAT-027 | yes | fully |
| ONB-06 | Should | FEAT-009, FEAT-054 | yes | partially |
| ONB-07 | Must | FEAT-032 | yes | fully |
| ONB-08 | Should | FEAT-035 | yes | partially |
| ONB-09 | Must | FEAT-035, FEAT-054 | yes | partially |
| ONB-10 | Must | FEAT-034, FEAT-035 | yes | partially |
| AUTH-01 | Must | FEAT-005 | yes | fully |
| AUTH-02 | Must | FEAT-005, FEAT-008, FEAT-007, FEAT-070 | yes | partially |
| AUTH-03 | Must | FEAT-006, FEAT-054, FEAT-050, FEAT-060, FEAT-061, FEAT-062, FEAT-070, FEAT-063, FEAT-010 | yes | partially |
| AUTH-04 | Must | FEAT-007 | yes | fully |
| AUTH-05 | Must | FEAT-008 | yes | fully |
| AUTH-06 | Must | FEAT-010 | yes | fully |
| AUTH-07 | Must | FEAT-010 | yes | fully |
| AUTH-08 | Must | FEAT-005, FEAT-073 | yes | partially |
| KB-01 | Must | FEAT-012 | yes | fully |
| KB-02 | Must | FEAT-015 | yes | fully |
| KB-03 | Must | FEAT-016 | yes | fully |
| KB-04 | Must | FEAT-017 | yes | fully |
| KB-05 | Must | FEAT-011, FEAT-012 | yes | partially |
| KB-06 | Must | FEAT-014 | yes | fully |
| KB-07 | Must | FEAT-011, FEAT-022 | yes | partially |
| KB-08 | Should | FEAT-020 | ADR only | pending |
| KB-09 | Must | FEAT-019 | yes | fully |
| KB-10 | Could | _TBD_ | no | removed |
| KB-11 | Must | FEAT-015 | yes | fully |
| KB-12 | Must | FEAT-012, FEAT-076 | yes | partially |
| KB-13 | Must | FEAT-012 | yes | fully |
| KB-14 | Should | FEAT-021 | ADR only | pending |
| KB-15 | Must | FEAT-011, FEAT-022 | yes | partially |
| KB-16 | Must | FEAT-013 | yes | fully |
| KB-17 | Must | FEAT-014, FEAT-018, FEAT-065 | yes | partially |
| KB-18 | Must | FEAT-018, FEAT-019, FEAT-045, FEAT-065 | yes | partially |
| AGT-01 | Must | FEAT-022 | yes | partially |
| AGT-02 | Must | FEAT-022, FEAT-045 | yes | partially |
| AGT-03 | Must | FEAT-023 | yes | partially |
| AGT-04 | Must | FEAT-023, FEAT-044 | yes | partially |
| AGT-05 | Must | FEAT-029 | yes | fully |
| AGT-06 | Must | FEAT-022, FEAT-038, FEAT-044, FEAT-049, FEAT-055 | yes | partially |
| AGT-07 | Must | FEAT-025 | yes | partially |
| AGT-08 | Must | FEAT-024, FEAT-035 | yes | partially |
| AGT-09 | Must | FEAT-023, FEAT-044 | yes | partially |
| AGT-10 | Should | FEAT-030 | ADR only | pending |
| AGT-11 | Must | FEAT-022, FEAT-024, FEAT-035 | yes | partially |
| AGT-12 | Must | FEAT-026 | yes | partially |
| AGT-13 | Must | FEAT-025, FEAT-042 | yes | partially |
| AGT-14 | Must | Foundations, FEAT-051 | yes | partially |
| AGT-15 | Should | FEAT-031 | ADR only | pending |
| AGT-16 | Must | FEAT-022, FEAT-025 | yes | partially |
| AGT-17 | Must | FEAT-027, FEAT-028 | yes | partially |
| CHN-01 | Must | FEAT-034, FEAT-036, FEAT-037 | yes | partially |
| CHN-02 | Must | FEAT-022, FEAT-032, FEAT-033 | yes | partially |
| CHN-03 | Must | FEAT-029 | yes | fully |
| CHN-04 | Must | FEAT-036 | yes | partially |
| CHN-05 | Must | FEAT-037 | yes | partially |
| CHN-06 | Should | FEAT-040 | ADR only | pending |
| CHN-07 | Must | FEAT-038 | yes | fully |
| CHN-08 | Must | FEAT-039 | yes | partially |
| CHN-09 | Should | FEAT-041 | ADR only | pending |
| CHN-10 | Must | FEAT-036 | yes | fully |
| CHN-11 | Must | FEAT-032 | yes | fully |
| CHN-12 | Must | FEAT-034, FEAT-036, FEAT-037 | yes | partially |
| CHN-13 | Must | FEAT-033, FEAT-044 | yes | partially |
| CHN-14 | Must | FEAT-032 | yes | fully |
| INB-01 | Must | FEAT-042, FEAT-043, FEAT-044, FEAT-075 | yes | partially |
| INB-02 | Must | FEAT-043 | yes | fully |
| INB-03 | Must | FEAT-045 | yes | fully |
| INB-04 | Must | FEAT-042, FEAT-029, FEAT-075 | yes | partially |
| INB-05 | Must | FEAT-044 | yes | partially |
| INB-06 | Should | FEAT-048, FEAT-075 | yes | partially |
| INB-07 | Should | FEAT-047 | ADR only | pending |
| INB-08 | Must | FEAT-042 | yes | fully |
| INB-09 | Must | FEAT-043 | yes | fully |
| INB-10 | Could | FEAT-047 | ADR only | pending |
| INB-11 | Must | FEAT-046, FEAT-049 | yes | partially |
| LED-01 | Must | FEAT-049 | yes | fully |
| LED-02 | Must | FEAT-049, FEAT-058, FEAT-050 | yes | partially |
| LED-03 | Must | FEAT-050 | yes | fully |
| LED-04 | Must | FEAT-048, FEAT-052, FEAT-037, FEAT-050 | yes | partially |
| LED-05 | Must | FEAT-050, FEAT-051 | yes | partially |
| LED-06 | Should | FEAT-053, FEAT-051 | yes | partially |
| LED-07 | Must | FEAT-051, FEAT-061 | yes | partially |
| LED-08 | Should | FEAT-049, FEAT-050 | yes | partially |
| LED-09 | Must | FEAT-049, FEAT-039 | yes | partially |
| APR-01 | Must | FEAT-054 | yes | fully |
| APR-02 | Must | FEAT-055 | yes | fully |
| APR-03 | Must | FEAT-056 | yes | fully |
| APR-04 | Must | FEAT-055 | yes | fully |
| APR-05 | Should | FEAT-066 | yes | fully |
| APR-06 | Must | FEAT-055 | yes | fully |
| GOV-01 | Must | FEAT-002, FEAT-054, FEAT-060, FEAT-061, FEAT-062, FEAT-063, FEAT-010 | yes | partially |
| GOV-02 | Must | FEAT-060 | yes | fully |
| GOV-03 | Must | FEAT-001, Foundations | ADR only | pending |
| GOV-04 | Must | FEAT-003 | yes | fully |
| GOV-05 | Must | FEAT-061, FEAT-051 | yes | partially |
| GOV-06 | Must | FEAT-059 | yes | fully |
| GOV-07 | Must | FEAT-058, FEAT-073 | yes | partially |
| GOV-08 | Must | FEAT-057, FEAT-049 | yes | partially |
| GOV-09 | Should | FEAT-064 | ADR only | pending |
| GOV-10 | Must | FEAT-072 | yes | partially |
| GOV-11 | Must | FEAT-058, FEAT-073 | yes | partially |
| GOV-12 | Must | FEAT-062 | yes | fully |
| GOV-13 | Must | FEAT-071 | yes | partially |
| GOV-14 | Must | FEAT-058 | yes | partially |
| DSH-01 | Must | FEAT-065 | yes | fully |
| DSH-02 | Must | FEAT-066 | yes | partially |
| DSH-03 | Must | FEAT-007 | yes | fully |
| DSH-04 | Must | FEAT-067, FEAT-070 | yes | partially |
| DSH-05 | Should | FEAT-068 | ADR only | pending |
| DSH-06 | Must | FEAT-063, FEAT-070 | yes | partially |
| DSH-07 | Must | FEAT-067 | yes | fully |
| DSH-08 | Must | FEAT-067, FEAT-065 | yes | partially |
| DSH-09 | Must | FEAT-052, FEAT-037 | yes | partially |
| DSH-10 | Should | FEAT-069 | ADR only | pending |
| NFR-01 | Must | Foundations (§7), M6 verification, FEAT-004, FEAT-022, MD | yes | partially |
| NFR-02 | Must | Foundations (§7), M6 verification, FEAT-001 | ADR only | pending |
| NFR-03 | Must | Foundations (§7), M6 verification, FEAT-001, FEAT-004 | ADR only | pending |
| NFR-04 | Must | Foundations (§7), M6 verification, FEAT-022, FEAT-049, MD | yes | partially |
| NFR-05 | Must | Foundations (§7), M6 verification, FEAT-001, FEAT-006, FEAT-034, FEAT-070 | yes | partially |
| NFR-06 | Must | Foundations (§7), M6 verification, FEAT-001, FEAT-015, MD | yes | partially |
| NFR-07 | Must | Foundations (§7), M6 verification, MD | ADR only | pending |
| NFR-08 | Must | Foundations (§7), M6 verification, MD | ADR only | pending |
| NFR-09 | Must | FEAT-074, Foundations (§7), M6 verification, every UI feature (§3 gate), FEAT-076 | yes | partially |
| NFR-10 | Must | Foundations (§7), M6 verification, FEAT-009, FEAT-022, FEAT-023 | yes | partially |
| NFR-11 | Must | FEAT-004, Foundations (§7), M6 verification, FEAT-001, FEAT-034 | yes | partially |
| NFR-12 | Must | Foundations (§7), M6 verification, FEAT-001 | ADR only | pending |
| NFR-13 | Must | FEAT-004, Foundations (§7), M6 verification | yes | partially |
| NFR-14 | Must | Foundations (§7), M6 verification, FEAT-001 | ADR only | pending |
| NFR-15 | Must | Foundations (§7), M6 verification, FEAT-001 | ADR only | pending |
| NFR-16 | Must | Foundations (§7), M6 verification, FEAT-012, FEAT-015, FEAT-016 | yes | partially |
| NFR-17 | Must | Foundations (§7), M6 verification, FEAT-001, every channel and ingestion feature (§3 gate), FEAT-036, FEAT-037 | yes | partially |
| NFR-18 | Must | Foundations (§7), M6 verification, FEAT-036, FEAT-052 | yes | partially |
| NFR-19 | Must | Foundations (§7), M6 verification, every UI feature (§3 gate) | ADR only | pending |
| NFR-20 | Must | Foundations (§7), M6 verification, FEAT-069, FEAT-071 | ADR only | pending |
