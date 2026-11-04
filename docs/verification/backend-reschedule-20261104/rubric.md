# Root design checklist
- [x] Ground current scheduling and approved specs.
- [ ] Sketch two candidates independently.
- [ ] Cross-judge completed candidates.
- [ ] Pick base and graft compatible strengths.
- [ ] Verify synthesized contract before implementation.
- [ ] Implement and verify atomic units; scrap only on contrary evidence.

Selection rubric (0 missing, 1 partial, 2 explicit and viable):
1. Server-bound review author and exact snapshot approval; preserve original creator/history.
2. No duplicate/late delivery across reschedule, claim, cancel and retry; all state/retention/audit atomic.
3. Expiry, current dependencies, idempotency, multiple proposals/repeated changes and safe cancellation remain coherent.
4. Small domain-owned API and maintainable source/schema change, no hidden client authority or fake ports.
5. Independently executable red/green portable and native contention tests; bounded implementation scope.
