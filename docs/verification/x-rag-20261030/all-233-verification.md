# All 233 persistent searchable RAG corpus

The actual committed 233-record complete-distinct X corpus has been admitted and durably indexed in the existing production dataset database. The isolated feature branch is `MichaelF/x-corpus-rag-233`. This report supersedes earlier two-record/excerpt-only test limitations for corpus size and persistence.

## Input and persistent state

- Source commit: `10bf1d30e634c2ad13881ac3445f6fd60a22f1b0`.
- Source file: `apps/web/.dataset-storage/X_posts_only_complete_distinct.jsonl`.
- SHA-256: `97bb4a8bea699da3714be1bf35d208e5b5e87d1e2bda932b2d3e53c8f38285a9`.
- Workspace: `1ef5a137-d66c-5ffc-a4a4-b6aad641f5d1`, X post library.
- Source: `f26691fa-e471-5bb0-8c41-cb0977765f16`.
- Persisted native PostgreSQL counts: 233 imported, 233 eligible, 233 indexed for `text-embedding-3-small`.
- Source JSONL stored immutably in the existing private R2 bucket; source bytes re-read and SHA-256 verified during the repeat import.

The user explicitly requested all 233 for dataset use. Each admission is recorded in dataset_decisions with that reason. The original extraction review state and model versions remain provenance metadata. Approved here records user-directed dataset admission, not verification of author identity, metrics or factual claims. The source remains JSONL; no original video/frame object is falsely claimed as newly hosted evidence.

## Cost and idempotency

Four sequential model requests indexed the entire corpus, in batches 64/64/64/41, with no vision or classification calls. The adapter refuses oversized batches instead of allowing hidden SDK splits; requests have no automatic retries. A current revision/model/content-hash cache skips completed vectors. An owner-token lease prevents concurrent indexers from repeating the same paid work. Publication rechecks membership, source permissions/version/generation, lease, current revisions and text hash.

Repeated native import returned 0 imported/233 reused; repeated indexing returned 0 indexed/0 batches. At the indexing checkpoint the workspace ledger recorded 4 calls used with a 25-call lifetime ceiling. Evidence is `all-233-native.json`. The remaining allowance is visible in the new UI. This is a request ceiling, not measured dollar spend or an OpenAI project-wide billing limit.

Corpus keys identify immutable snapshots. A different sourceRef, source bytes, source hash, declaration, count, changed/deleted/suspended post or changed current revision fails closed. The importer does not recreate a revoked source, silently overwrite edits, reset budgets or reapprove rejected posts.

## UI and verification

The main Relay composer now has an explicit Post library entry. It opens `/datasets?view=relay`, honors authorized workspace preference, and defaults to a corpus only among the signed-in user's memberships. The library shows imported/eligible/indexed counts and remaining calls. Answers use the existing bounded DatasetService retrieval and source-citation gates; generic persisted marketing chats do not copy corpus content.

The normal signed-in production browser selected the new workspace and returned Chris Yoo's strawberry-picking post through keyword search. The production Relay answer and citation flow subsequently passed, as recorded below.

The isolated worktree production build and TypeScript checks passed. Focused tests pass for full 233 import, four-batch indexing, idempotency, snapshot/provenance/source-byte mismatch, tombstone protection, source revocation, concurrent-index exclusion, model output validation, HTTP boundary, UI abort/late-answer behavior and citations. A broader web run encountered the unrelated actor-provisioning 22-second preflight timing assertion while another full suite was running on the host; it was stopped after the failure, rather than represented as green. No unrelated source changes were made to bypass it.

Independent reviews found the provenance tuple/source-byte reuse gap, which was fixed and regression tested; no further source permission, stale-vector, workspace or citation issues were reported. Runtime evidence follows.

## Signed-in production end-to-end result

Deployment `dpl_CyA2GidiR4XFfcJNRXVJbjnBdM2e`, commit `e03ef9b7d024d482be11ce528b92ca4a17ebfa8a`, was READY on the normal production domain. The real Clerk session opened the main Relay composer, followed Post library, and automatically selected X post library with 233 imported/eligible/indexed posts.

A hybrid question about Chris Yoo and cloud strawberry picking returned a grounded answer using `gpt-6-luna` (830 input, 66 output tokens). Read source 1 opened the exact retrieved post body. Post ID `8b0c8e78-8099-5f3b-a47d-25868ac65447`; revision `3c98676f-afdf-57ff-ba14-6b9df690aa7d`. Reload retained the full corpus and 19 remaining calls. Four indexing calls plus two query calls used six of the 25-call ceiling. Keyword searches require no model calls.

Screenshots are local ignored artifacts at `apps/web/test-harness/artifacts/corpus/production-answer.jpg` and `production-reload.jpg`. This is real signed-in production verification, separate from earlier synthetic UI tests.

A subsequent independent main deployment replaced this feature deployment; integration through PR 51 is required to preserve it on future main releases. The corpus and vector cache remain durable throughout deployment changes.
