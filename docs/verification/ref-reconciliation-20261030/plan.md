# Remaining ref reconciliation

Done when all original123 refs have an individual evidence-backed disposition; ready work is landed with required checks; proven merged branches are cleaned up; unfinished drafts and checked-out branches remain separate; original working files survive.

High rigor. Capture exact ref tips and local archival refs before deletion. Three read-only lanes inspect disjoint ref batches; parent judges each candidate and owns all Git writes. Baseline is origin/main in inventory.json.

1. Freeze current refs, original123 scope, PR states and worktree occupancy.
2. For each ref, inspect unique patches against main and existing review/admission records. Distinguish merged-equivalent, superseded, held/incomplete and ready missing work.
3. Review and verify each ready change against current main in an isolated worktree before any merge. No automatic import of historic domains.
4. Delete only live refs proven ancestor-contained or fully patch-equivalent, with exact-tip guards and local archive refs. Retain checked-out branches and every unfinished draft.
5. Re-fetch and verify all claimed outcomes, exact123 coverage, main state and original dirty-file preservation.
