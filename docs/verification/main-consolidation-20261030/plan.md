# Main consolidation, 2026-10-30

Goal: consolidate current reviewed work into remote main and preserve local edits and unfinished checkpoints.

Done when selected source is contained in origin/main, combined checks pass, local main equals origin/main, original worktree edits survive, and excluded refs are documented.

Rigor is high for source selection and preservation, with sequential unit checks and independent review. No architecture changes or production migrations.

1. Capture refs and dirty checkout state.
2. Freeze source and independently review integration and dashboard fix.
3. Run baseline focused tests on current main.
4. Merge reviewed integration in isolated worktree and verify affected tests.
5. Run lint, typecheck, portable tests and build.
6. Land by ordinary push or PR merge and verify remote source.
7. Update local main, preserve other refs/worktrees, audit trail.

Initial scope: 205 branch refs; 39 ancestral, 166 non-ancestral. Two current units: integration 16 commits / 21 paths and dashboard fix one commit / two paths. Historic non-ancestral refs may be squashed or intentionally superseded. Draft PRs 24 and 26 explicitly declare incomplete acceptance.
