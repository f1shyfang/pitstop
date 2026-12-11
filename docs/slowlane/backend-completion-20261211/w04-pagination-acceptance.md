# W04 bounded account history pagination

The retained Publishing account-list contract requires a default page of25, a maximum100 and a stable opaque continuation. The previous mounted endpoint ignored limit and returned an unbounded array. Genuine native OAuth producers reproduced that failure before implementation.

Every collection GET now returns `data:{items,nextCursor}`. Known browser callers migrate together; internal Scheduling retains its separate uncapped repository read. The canonical versioned cursor is a tenant-bound position in immutable provider/created_at/id order, preserving exact PostgreSQL microseconds. It grants no authorization and is not a cross-request snapshot. Disabled/reconnect-required history remains visible, with unchanged shared-five-slot and restore identity behavior.

The client explicitly loads additional pages, retains failed continuation for retry, deduplicates UUIDs, resets after mutations and fences stale workspace/session responses, actions and notifications. Independent review reproduced a stale platform-request notification, then verified its narrow fix. No shared authentication, command-key or financial contract changed.

Native52 cases across7files pass, including5 new cases with26 genuinely created historical accounts, actual SQL lookahead bounds, exact cursor precision, tenant/member checks and restore identity. Existing expiry cases explicitly include both historical20 andcurrent35; overlapping prior runs are not summed. Portable71 cases pass across6files; new mocked pagination UI cases and existing real WorkspaceProvider session tests are separately qualified. Full types, scoped formatting and the final production build pass. Source, native fixtures and seven-suite required CI gate received independent review.

The API response change is coordinated for all known callers; untracked external array consumers must migrate. Controlled OAuth/Clerk/media boundaries do not establish live provider/browser acceptance. The reconnect_required fixture uses an actual lower-level owner status writer and is not live credential-expiry proof. No schema/index change was introduced. WholeW04, W03 retention and W06 linked-draft workflow remain unfinished; agreed deferrals remain unchanged.

This candidate depends on PR129's reviewed routing repair. PR128 is merged as547c5932; actual PR129 merge/main integration, final committed-head attestation and fresh CI remain gates before this candidate merges.
