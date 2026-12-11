# LinkedIn outbound completion

Target PR #26. Base main 9693126dc04c62ae2d58114078e7f90b1ee31617. User authorized implementation, existing project `.env.local` key reuse, and merge after checks. Restored historical branches stay untouched.

Definition of done: frozen PRD LO1–LO13 verified against real persisted APIs and Studio journey, actual Billing authority and restricted recovery tested, canonical additive migration and native concurrency/deletion proof, full frozen 180-generation/540-candidate and 120-independent-validation gates, independent final source/evidence review and required CI green on the landed source. Unavailable checks do not pass. No production deployment or migration is implied.

Checklist:
- [x] Read Principles; isolate checkout, preserve root changes, merge current main.
- [x] Freeze existing evaluation inventory; retain its original manifest.
- [x] Finish canonical persistence and verify native constraints/races.
- [x] Finish durable jobs, provider adapter, real Billing/restricted cleanup and focused crash/revocation/deletion checks.
- [ ] Complete authorized API and persisted Studio flow; verify browser behavior.
- [ ] Execute frozen real quality gates with two independent scorers.
- [ ] Independent review, required full CI, protected normal merge.

Three implementation lanes own disjoint persistence, durable-execution, and Billing/Identity files. Integration owner serializes schema/migration, API and UI composition. Each unit must pass its appropriate checks before dependent stages advance. Baseline focused suite had 49 passes, six native skips, and one expected schema allowlist failure after new operational metadata fields; this is not a green baseline claim.

Implementation checkpoint: lint and web typecheck pass. Focused native and deterministic regression suite passes 160 tests (24 files); opt-in full evaluation is not included in that count. Real provider samples exposed and retained v1/v2 failures before task-specific context review and stronger pinned-model verification. Full gates remain open.
