# Backend draft detail verification

Status: implementation in progress; no final feature acceptance yet.

This increment adds authenticated GET for the existing draft detail path, restoring persisted caption and revision after reload. A matching current snapshot supplies reviewed content; missing current snapshot with older snapshot history fails closed. Snapshot-free exact saved content may be read without promising PATCH eligibility. No writer policy, schema, UI, provider or production change is included.

## Workflow

Plan and append-only decisions are in plan.md and decisions.tsv. The two designs were independently reviewed; candidate A's five-field projection was chosen without B's write-policy refactor or extra source field. judgment.md is authoritative. Both candidates and the independent reviewer use gpt-6.1-sol at different configured reasoning levels; this is independent perspective, not provider diversity.

Implementation and contract tests use separate sparse worktrees and owned files. A full new checkout initially hit disk limits copying tracked videos; the retry excludes vods_to_process, preserving Git history. Only the generated .next cache from the completed reschedule worktree was removed. User source and the original dirty checkout were not modified.

## Baseline and shipping

Root Publishing baseline at9e549f03 passed196 tests, with14 skipped and4 todo. The skipped native tests are not passes. PR68's independent reviewer personally ran17 bound-route/inventory tests successfully at the exact head; its product matches the previously reviewed source. Required CI and merge confirmation remain pending.

## Proof boundaries

The selected read uses one composite SQL projection inside existing Identity workspace admission. It has no multi-statement caption/revision race, so no new native race suite is required. Portable bound tests use a Clerk identity stub with real database-backed membership checks; they do not establish live Clerk/browser acceptance. No provider activity or deployment is claimed.

Default local production builds previously failed on this linked-dependency worktree topology. That unchanged environment limitation is not retested here; canonical new-head CI remains the build gate before merge. A raw transcript artifact is unavailable; source, recorded logs and tool observations support the decision trail.
