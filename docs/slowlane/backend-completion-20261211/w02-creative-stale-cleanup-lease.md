# Let a fresh worker recover an expired Creative cleanup lease

The worker previously tried to reschedule after losing its own claim. If the original requester had left the workspace, the existing-effect fallback could reject that stale attempt and make the entire runner request return 500.

A cleanup worker that observes a stale lease now leaves the original item available for a fresh claim. The same holds when a valid reschedule attempt loses its lease before the write. Both lease checks use database wall time. The batch still surfaces ordinary reschedule errors and checks original-effect authorization and proof before changing storage or accounting.

Provider dispatch and reconciliation still reject stale work, including the existing delayed-PUT case.

## Verification

- Two portable failures reproduced a write attempt after claim loss and a whole-batch rejection when rescheduling lost the lease. The focused runner and repository suites passed 42 cases after the fix.
- The mounted native regression committed an actual cleanup claim, moved the workspace to a new owner and removed the requester, then expired the exact claim using the isolated database. The old runner returned 500. With the fix, it returns an incomplete successful batch with the same jobs, original receipts and quota, and no storage DELETE.
- The next actual claim advanced the fence and finished cleanup with one storage DELETE and byte release. Original action usage remained captured and the removed requester remained denied. Both this regression and the existing requester-removal cleanup passed on the current registered 37-entry chain.
- The scoped repair passed all 21 native terminal cases, including delayed PUT, all 14 mounted deletion cases on the 37-migration chain, and 39 focused portable cases. An intermediate fixture cached error constructors across test resets. The retained evidence shows how the fixture now registers its observer after a fresh reset, without changing production error matching.

No migration or provider configuration is part of this increment.
