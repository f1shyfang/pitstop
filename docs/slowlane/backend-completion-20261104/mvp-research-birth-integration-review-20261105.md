# Independent repaired research birth-guard integration review

**NEEDS WORK — one remaining authorization early-flush scheduling escape.** Previously reported audit omission, orphan canonical reservation and ordinary mutable-source birth rechecking are repaired in the inspected drafts. This is source review only, not native/runtime/verifier acceptance.

## Remaining finding

**[P2] A finality INSERT does not reschedule a newly born authorization after an early flush.** `/tmp/mvp-research-authorization-birth-draft-20261105.sql:27` requires no finality for that child at authorization birth. But `/tmp/mvp-research-birth-transaction-draft-20261105.sql:51` omits intelligence_research_finalities entirely, and its generated triggers at58 handle only UPDATE/DELETE.

Concrete supported two-child held fixture:

1. Insert a valid child0 authorization in a new transaction.
2. Explicitly SET CONSTRAINTS research_authorization_birth IMMEDIATE; its current authority/no-finality predicate passes.
3. Insert child0 definitive-failure finality with the matching authorization/hash/version. Keep child1 unknown. No operation or reservation/line UPDATE is necessary; the held family remains an allowed incomplete projection.
4. COMMIT: the scheduled family check sees one known child and preserves the hold. No same-transaction authorization recheck is scheduled by the finality INSERT. The transaction therefore can commit an authorization/finality combination that the unflushed original authorization-birth predicate would reject.

This remains an early SET CONSTRAINTS bypass of the implementation's own declared birth invariant. It does not require a forged delivery, quota change or current authority loss. Immutable finality UPDATE/DELETE guards do not cover its initial INSERT.

Required fix: schedule same-transaction authorization rechecks on relevant finality INSERTs (or explicitly prohibit an authorization and its finality being born in the same transaction using a separate immutable invariant). Preserve already-committed authorizations and their legitimate later terminal results. Add the exact two-child native early-flush negative alongside a positive later-transaction terminal case. No DB reproduction was executed by this reviewer; this is source-level trigger/predicate tracing.

## Exact reviewed draft hashes

Inspection source HEAD in root research checkout: `b42b60768609696b79999887a4b8a6467c39f277`.

| `/tmp/mvp-research-…-draft-20261105.sql` | SHA256 |
| --- | --- |
| family-guard | aeb5281940f0f755bdc21997dd640a067c8158ba8ed6b4b229474d51726887c4 |
| conservation | b8481e0767536bd16609b8050cb79e5053eb0de939b430dfa0a3b89f461ed099 |
| audit-birth | 247af8ad63d935180cb0d9f20518a6a5f9abc6665699c6b1d06bc05803453bbc |
| authorization-birth | c6e0ad637c91c04252e3bee6334e38c254a5c7d1ffee6042c66839424b6696ff |
| delivery-birth | 6ea9f902d148f925be4389ef6b00b513ea5e3069824b4ef1e5e8adf908f5f9b0 |
| birth-transaction | 9f092c63f9887ae9d6201afd6ecbd6b4154ad65d7933efdfc04a3ed35559191a |

Read all six in full, model marker fields, existing proof/operation immutability, selected protocol/schema seams and previous findings. Work is concurrent; these hashes delimit the verdict rather than certify later edits.

## Repaired invariants verified in source

- Model and generated table definitions add bigint NOT NULL DEFAULT txid_current markers to operations, authorizations and deliveries. BEFORE INSERT requires exact server current transaction ID even if caller supplies a value. Generic append-only authorization/delivery guards and full accepted-operation identity comparison protect markers against later mutation. No xmin or row-update/subtransaction inference is used.
- Same-transaction rechecks collect OLD and NEW workspaces, sort/distinct them and select only births whose creation_transaction_id equals txid_current. Evidence/head/revision/competitor/job/operation/receipt/membership/grant/batch/reservation/line UPDATE/DELETE paths reschedule the appropriate birth predicates. New same-transaction redaction, current-revision changes, target edit/archive, grant/owner loss and receipt scrub cannot consume the only INSERT event through an earlier flush.
- Later historical deliveries/authorizations/acceptances are excluded from those birth rechecks, preserving legitimate erasure, revocation and receipt expiry without rewriting the original committed accounting facts. Immutable exact child/finality/delivery and observation FK identities remain protection for predicate references not otherwise mutable.
- Family check now always invokes assert_audits. Missing all audit inserts therefore no longer avoids the check. Exact held/queued/settled counts, actor/kind/target/metadata are required independently of audit-row events; counted audit UPDATE/DELETE and table TRUNCATE remain protected.
- Billing-side conservation now recognizes a final canonical v1 intent even without a line/operation and rejects that orphan. New research-line INSERT still has no legacy-label opt-out; historical non-v1 jobs/commitments are not converted into fake producer proofs.
- Family checker obtains workspace→grant→research usage→operation locks before its final-state reads. This addresses the previously identified READ COMMITTED independent-child write-skew path at the structural-check boundary. Root reports native concurrency/orphan GREEN; I did not execute or independently reread that native package in this source review.
- Delivery predicate now requires provider head origin and uses the explicit ECMAScript trim whitespace set for nonempty excerpt. It preserves current exact captured revision, redaction exclusion, known revision class/provider, exact batch observation/job, source target job/version1 and competitor active accepted version. The HTTP regex remains only a conservative SQL shape check; real runtime URL normalization is still required. Root's Unicode native rerun is pending, so no native whitespace PASS is claimed here.

## Lock-order and timing assessment

Delivery birth locks the workspace then batch/head/exact revision/competitor rows it reads; acceptance and authorization birth lock workspace/grant and relevant membership/receipt/job/target state. The common workspace lock serializes legitimate operations before those later locks, and locked mutable reference rows prevent a source value changing between the checked read and transaction completion. UPDATE/DELETE rechecks after early flush retain those locks until transaction end.

The **application must still obtain the selected full workspace→grant→usage prefix before producer/source mutations**, as documented in the drafts. Deferred checks cannot retroactively repair an earlier runtime lock inversion. For raw SQL that locks later rows before the prefix, conservative deadlock/abort is possible; do not mistake that for an accepted unsafe commit. Native concurrent birth/erasure/archive and selected-isolation tests remain the proof obligation. No new late lock-order redesign is approved here.

Lease time is not a row mutation. Explicit early flushing followed only by waiting past expiry cannot be solved by mutable-row rescheduling alone; PostgreSQL deferred constraints are not an unflushable exact-COMMIT hook. Runtime acknowledged authorization COMMIT plus live pre-send/lease/capability rules and the conservative authorization→fetch gap remain necessary and are expressly outside this source acceptance. A passed old birth predicate is not renewed permission to send. No provider/vendor origin is cryptographically proven by these structural rows.

## Remaining scope and validation

No SQL parser/native DB, browser, auth/provider, source/index/ref or process-control effect was invoked. Review used read-only source/model/trigger tracing and hashes; only this report was written. Supplied native delivery cases and Root's concurrency/orphan results remain supplied context, with the Unicode rerun still pending.

Terminal runtime capability, genuine registered verifier composition, real transport, receipt/admission integration, complete canonical migration/model parity and whole research feature acceptance remain next work and are not claimed. Resolve the remaining finality-INSERT scheduling gap, then review exact amended bytes and native regression before calling this birth integration complete.
