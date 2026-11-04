# Backend rescheduling verification

Status: local behavioral and type gates verified at integrated source `68a00e79`; independent source/test/artifact review PASS+NOTES at `2cef9d52`. Published as [draft PR67](https://github.com/f1shyfang/fastlane-proj/pull/67). Canonical CI remains pending and is required before merge.

PR66 merged into main as `89d5a92b356bcafd37a068b9a8741f00f1e7d32c` after independent review and green CI. This increment adds time-only rescheduling that retires the old job immediately and requires fresh review and confirmation before a replacement job exists.

## Rollout contract

1. Apply additive migration `0016_publishing_review_authors.sql` before deploying the new application.
2. Deploy author-aware confirmation to every serving instance.
3. Only then set `PUBLISHING_RESCHEDULE_ENABLED=true`. It defaults off and gates new reschedule review requests only.
4. After revised drafts exist, rollback must retain author-aware confirmation/cancellation or fail closed for those drafts. Disabling new reviews does not disable completion or cancellation of existing drafts.

This work does not deploy or migrate a live database. The caller must display the returned complete snapshot and obtain consent before calling ordinary confirmation; rescheduling immediately invalidates the previous schedule. No UI or provider delivery is added.

## Evidence boundaries

Canonical migrations were applied to a dedicated local PostgreSQL database. Native tests use independent connections and observed lock contention, while portable tests exercise application transactions and route/composition contracts. Mocked identity context does not establish live Clerk/browser authorization. No live provider posting or production acceptance is claimed.

Implementation and independent review use separate subagents; the reviewer is `gpt-6.1-sol` at medium reasoning. Architecture candidates and judge share the same model family, so this is independent perspective, not provider diversity. The earlier cloud dispatch never returned a task ID; no cloud output is accepted as evidence and no duplicate task was launched.

The designed high-rigor playbook is in `plan.md`, architecture in `judgment.md`, and append-only decisions in `decisions.tsv`. Evidence comes from source, command logs, and tool observations; a raw conversation transcript is not included. The user's original dirty checkout was preserved.

## Integrated verification

- Root affected portable run: 185 passed, 8 skipped, 4 todo across Publishing and Creative distribution (before adding the separately verified migration test).
- Root native and migration run: 10 passed (nine PostgreSQL integration cases and one PGlite backfill test). Native cases include both observed claim/reschedule lock winners and simultaneous expected-revision competition. Pending-review confirm-versus-cancel contention was not added.
- Root normal route typegen and TypeScript passed; TypeScript passed again with integrated test files.
- Root lint: ten changed product/test files clean; two native/migration files have zero errors and two pre-existing non-null assertion warnings.
- Canonical default local production build: NOT VERIFIED, because Turbopack rejects dependencies symlinked outside this isolated worktree. Webpack fallback compiled but failed generated types for the unchanged Creative capabilities optional Request handler. This is not a production build pass. See build logs; canonical CI remains required before merge.
- Baseline regression evidence records new native cases failing before the API existed; existing six native cases remained green. Canonical migration generation and eleven applied migrations were verified on the isolated database. The backfill test uses canonical global placement identity and tenant FK constraints.

The additive schema metadata contains one new column and foreign key, without unrelated schema drift. The large generated snapshot is expected. Original review source `caf94c6f` was replayed as `30e249bc` on merged main; `43502aec` only formats the new schema declaration. Native test commits are `e6c8f017` and `68a00e79`.

CI follow-up: quality stopped at formatting of generated `0010_snapshot.json`. Formatting was corrected with parsed JSON equality verified; full web lint now passes (`full-lint.log`). Future schema changes must include generated JSON in the full lint gate. Native CI passed before this formatting-only correction; current-head CI must pass before merge.

Second CI follow-up: full tests found the canonical migration-history expectation still stopped at0015 (one failed,1726 passed). The expected index/tag list now explicitly includes0016. Root reproduced1failure/2passes then verified3passes, including fresh canonical migration and rerun. Full migration verification must accompany future schema edits, alongside full lint. No product or migration SQL changed in this correction.
