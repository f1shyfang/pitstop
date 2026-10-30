# Ref reconciliation checkpoint

All 123 original remaining refs were reviewed as 117 distinct tips. The [per-ref ledger](ref-dispositions.json) records every decision and its evidence. Completed planning artifacts, repository issue tooling and the portable six-test harness guard are selected for consolidation; unaccepted runtime and fixed-cloud-path browser/native fixtures remain separate. Brand Kit and LinkedIn outbound feature drafts remain separate.

Rigor is high because branch deletion can discard pointers to historical work. Each cleanup requires ancestor, complete patch-equivalence or exact current/historical-main blob coverage; exact-tip archives and guarded remote deletions preserve recovery. An independent GPT-6.1 Sol medium judge checked all 28 blob-covered tips and 99 paths, all 168 planning files, and the source/tooling/test scope.

The [decision log](decisions.tsv) is a prelanding checkpoint. Final protected-merge and cleanup results are recorded in the consolidation PR and the local append-only log at /private/tmp/fastlane-ref-reconciliation-20261030/decisions.tsv. Active external coordinator refs are retained when they advance or reappear.

Recovery refs live under refs/archive/reconcile-20261030/ in this repository. A verified standalone bundle and ref map are stored locally in .git/branch-recovery/reconcile-20261030.bundle and .git/branch-recovery/reconcile-20261030-refs.json. Restore a pointer with git branch MichaelF/recovered-name COMMIT_SHA. The bundle is not committed.

Local validation passed offline project-sync mocks, issue-form YAML parsing, six guard tests, scoped Biome and original planning byte/hash checks. Two blank-at-EOF warnings in imported Performance Markdown are preserved to retain attested bytes; no whitespace exemption applies to new code. Historical native/provider/browser execution is not claimed.

Local type generation and TypeScript checking also passed after making the recovered guard input dictionary explicit; the original typecheck failure is preserved alongside the passing result. The committed offline verifier is scripts/verify-github-project-sync.py, executed by the required quality job.
