# Attribution consent waits for prior erasure

The Performance privacy contract requires earlier linkage erasure to finish before attribution is enabled again. The mounted consent endpoint previously returned 200 when an eligible owner re-enabled consent with a queued erasure job.

The authorized consent read and write responses now report the current workspace's purge status. A queued or running erasure is pending. A blocked job remains visible and prevents a disabled-to-enabled transition. When a worker completes erasure, a fresh authorized request can enable consent in a new generation. Member reads and owner withdrawal still work independently of Billing entitlement. Settings shows pending or blocked status and can refresh it through the existing GET.

The native run passed 36 tests across consent recovery, the default privacy worker and Metrics configuration. It used the original 36 migrations and actual mounted withdrawal, denial, worker completion and re-enable. The test confirmed the failed attempt preserved consent, jobs and audit. It checked older running and blocked obligations, foreign workspace isolation, and persisted erasure without restored conversion tokens. The fixture uses isolated Billing prerequisites and controlled provider boundaries. One intermediate assertion used the wrong test-fixture lease column and was corrected to the existing next-attempt contract before the final run. The initial failure and both runs are retained.

The focused client and route run passed 28 tests. Route types, TypeScript and scoped Biome passed. No production worker, provider integration or recurring schedule was activated. Backup restore/deletion replay and separate queued Planning handoff remain open.
