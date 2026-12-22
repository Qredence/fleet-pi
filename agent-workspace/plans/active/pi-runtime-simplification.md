# Fleet Pi simplification progress

Phases 1–3 are complete. Phase 4 has not started. Dependency upgrades are deferred until after the simplification work.

## Completed

| Phase                    | Outcome                                                                                                                                                                                                                     |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — Development baseline | Restored the frozen pnpm installation, Git hooks and Chromium. Recorded four failing browser tests.                                                                                                                         |
| 2 — Correctness          | Enforced model eligibility, isolated hosted plans by conversation, protected streaming sessions and stopped settings reads from writing global preferences. Restored interactive tool cards and fixed mixed OpenUI parsing. |
| 3 — Simplification       | Removed the empty workspace wait, duplicate resource scanner and five unused helpers. Simplified provider and session interfaces and shared the NDJSON encoder.                                                             |

The Outtrue baseline covers 407 historical findings. Staged lint runs from the repository root and rejects new violations. No dependency versions were upgraded during Phases 1–3.

## Verification after Phase 3

- All 1,459 unit and integration tests passed, including 14 Workers tests.
- All 38 Chromium tests passed, including the four cases that failed in Phase 1.
- Typecheck, formatting, Knip, production build and Cloudflare build passed.
- Lint reported 0 errors and 400 warnings.

These checks used local fixtures and the Workers test environment. No live deployment was performed.

## Remaining work

- [ ] Phase 4 — Compare native SDK capabilities with current behavior before replacing custom implementations.
- [ ] Phase 5 — Simplify repeated runtime and application logic.
- [ ] Phase 6 — Upgrade dependencies in compatible groups and repeat validation.
