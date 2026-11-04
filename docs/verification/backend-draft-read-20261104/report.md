# Backend draft detail verification

Status: VERIFIED locally; published as draft PR71 (https://github.com/f1shyfang/fastlane-proj/pull/71). New-head CI and production build remain pending.

This increment adds authenticated GET for the existing draft detail path, restoring persisted caption and revision after reload. A matching current snapshot supplies reviewed content; missing current snapshot with older snapshot history fails closed. Snapshot-free exact saved content may be read without promising PATCH eligibility. No writer policy, schema, UI, provider or production change is included.

## Workflow

Plan and append-only decisions are in plan.md and decisions.tsv. The two designs were independently reviewed; candidate A's five-field projection was chosen without B's write-policy refactor or extra source field. judgment.md is authoritative. Both candidates and the independent reviewer use gpt-6.1-sol at different configured reasoning levels; this is independent perspective, not provider diversity.

Implementation and contract tests use separate sparse worktrees and owned files. A full new checkout initially hit disk limits copying tracked videos; the retry excludes vods_to_process, preserving Git history. Only the generated .next cache from the completed reschedule worktree was removed. User source and the original dirty checkout were not modified.

## Baseline and shipping

Root Publishing baseline at9e549f03 passed196 tests, with14 skipped and4 todo. The skipped native tests are not passes. PR68's independent reviewer personally ran17 bound-route/inventory tests successfully at the exact head; its product matches the previously reviewed source. All exact-head CI checks passed and PR68 merged at2026-11-04T11:27:38Z as00cbfc50384bd698ca5540bd00124b64f30fb8a5. Its quality run passed1748 web tests and the production build. These baseline CI results do not count as validation of this new increment.

## Proof boundaries

The selected read uses one composite SQL projection inside existing Identity workspace admission. It has no multi-statement caption/revision race, so no new native race suite is required. Portable bound tests use a Clerk identity stub with real database-backed membership checks; they do not establish live Clerk/browser acceptance. No provider activity or deployment is claimed.

Default local production builds previously failed on this linked-dependency worktree topology. That unchanged environment limitation is not retested here; canonical new-head CI remains the build gate before merge. A raw transcript artifact is unavailable; source, recorded logs and tool observations support the decision trail.

## Integrated verification

Root direct Node24 run passed214 tests in30 files, with14 native tests skipped and4 todo (root-portable.log). This includes both new bound detail suites, Publishing regression coverage, Creative distribution media, and canonical migrations. The independent five-case suite first failed against the missing GET, then passed against stable implementation59c904bd. Three implementation cases cover create/read/edit/read, actual review/confirm/reschedule, and readable job-only history with PATCH denied.

Next type generation and TypeScript passed (root-types.log). Full web Biome passed945 files with727 existing warnings and26 infos (root-lint.log). Root corrected formatting in five newly edited files after the first lint run. Log copies trim trailing whitespace only. Generated next-env.d.ts was restored. No dependency installation was performed.

Independent gpt-6.1-sol reviewer passed source/tests atd81cda67 and confirmed the subsequent formatting-only changes. Rebase onto00cbfc50 produced identical content (a5740d8e versus a16e8742). Independent gpt-6.1-sol artifact audit passed with notes atad6eae07. Canonical constraints prevent malformed snapshot-caption fixtures; reachable missing-current-history and infinity-date cases prove fail-closed behavior, while unreachable malformed snapshot values receive source review rather than an invented runtime claim.

## Review and remaining work

High privacy rigor used an approved design, separate implementation and contract-test ownership, a real failing baseline, independent source review, and root regression gates. No browser, live Clerk, provider, deployment, or new native-database acceptance is claimed. Current-member admission is exercised with real database fixtures and an external identity stub. PR71 remains draft; its own CI/build must pass before any later merge.
