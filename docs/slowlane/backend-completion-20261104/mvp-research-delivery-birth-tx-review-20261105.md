# Independent delivery birth transaction-stamp design review

**The proposed transaction-stamped delivery design is viable, with mandatory coverage below.** This is design acceptance only; there is no updated implementation or native execution acceptance in this review. The auxiliary authorization/audit drafts still need the specific source fixes recorded separately below.

Read the prior delivery-birth review and actual delivery predicate, selected schema seams, current immutable proof/FK/source-class guards and newly drafted authorization/audit files. No SQL, browser, provider, source/index or DB effects occurred. Only this report was authored.

## Why the transaction stamp works

Add `creation_transaction_id bigint NOT NULL DEFAULT txid_current()` to immutable delivery facts. A BEFORE INSERT guard must enforce exact equality to the server's current transaction ID, even when a caller supplies an explicit value. Existing proof immutability must include/protect this column; no UPDATE/rebind/DELETE/reinsert escape or configurable “legacy” exemption. This uses explicit server transaction identity rather than xmin, row updates, savepoint tuple IDs or elapsed-time inference.

Extract the actual predicate into `assert_delivery_birth(workspace, deliveryId)`. Delivery INSERT still schedules it. Every subsequent mutation that could invalidate a delivery born in this same transaction must also schedule it, or be independently forbidden. Each scheduled event reloads final current row state and finds deliveries whose creation_transaction_id equals current txid, so early SET CONSTRAINTS firing cannot consume the only necessary check. If constraints remain immediate, the later mutation is rejected immediately; if changed back to deferred, it schedules a final check again. Later transactions' legitimate erasure excludes historical deliveries, preserving immutable “was delivered” accounting facts.

Do not use the stamp as origin authority or permission to deliver; it only selects which accepted facts still need current-usability validation before their first commit. Application roles must not have trigger-disable/bypass privileges. Administrative database forgery is outside the protocol's cryptographic claim.

## Required trigger/write coverage

| Mutable dependency | Required coverage or independent rejection |
| --- | --- |
| Evidence head | INSERT/UPDATE/DELETE paths that change tenant/identity, redacted_at, current_revision, kind, origin or any head provenance used by the predicate. Locate affected same-tx births by OLD identity as well as NEW identity on rebind. A current-revision advance is just as important as redaction. |
| Exact evidence revision | Changes/removal of excerpt, reference_url, source_class, origin, provider/provider_version or revision identity used by usability. Source-class/provenance immutability already rejects some changes, but permitted content scrub must reschedule same-tx births. Cover exact referenced revision, not only head.current_revision. |
| Competitor target | Version/archive/identity changes/removal for the accepted target. A later same-tx edit or archive must not leave a newborn delivery asserting the old current active version. Match all affected births via child/delivery target association. |
| Batch ownership | Workspace/id/job binding changes or removal. Existing delivered-batch guard can independently reject rebinding; preserve it. Mutable counts/outcome alone need not revoke historical birth facts, but any field newly consulted by usability must gain coverage. |
| Exact batch observation | Deletion or identity/association changes. Full composite NO ACTION FK plus immutable delivery identity may independently forbid them; if an admitted path permits them, it must reschedule affected same-tx births using OLD locators. |
| Child/finality/job bindings | Existing append-only/accepted-identity guards must continue preventing a birth from changing target, provider, terminal kind/version or owning job underneath the proof. If any relevant mutable field is added to usability/current-authority checks, add the corresponding birth recheck rather than relying on the original INSERT event. |

Row DELETE and multi-row UPDATE handling must not silently omit old locators. TRUNCATE does not fire row triggers; retain existing FK/append-only/no-TRUNCATE protection or add explicit rejection for affected families. No observer depends on updating the immutable delivery merely to requeue it.

The helper should distinguish “missing delivery is invalid” from “historical delivery intentionally outside birth validation.” Its callers must not accept arbitrary historical IDs as a new usable outcome. Derive affected identities from persisted rows, never a caller-provided list or counter.

## Concurrency remains a separate requirement

Same-tx selection fixes manual early-flush sequencing, not a concurrent birth/erasure race. A second transaction cannot see an uncommitted birth and, by design, must not retrospectively validate another transaction's historical delivery. Both birth and source/privacy/target mutations therefore need the reviewed common ordered workspace/grant/usage/source fence (or equivalent enforced serialization), acquired before their respective mutations. Do not add late locks that invert the selected order. Require a two-session birth-versus-redaction/archive test with both commit orders. Document supported isolation assumptions; do not claim the stamp itself supplies a concurrency lock.

Native required cases include: valid delivery then flush then redact/scrub/reference clear/current-revision advance/archive then commit; flush→DEFERRED→mutation→commit; allowed restored-to-valid final state; malicious supplied old/future creation txid; attempted stamp UPDATE; savepoint/subtransaction behavior; and later separate-transaction erasure that preserves already committed delivery/quota history. Existing whitespace/head-origin predicate defects from the prior review still need their own fixes; the stamp does not cure them.

## Auxiliary source findings: audit draft

Reviewed `/tmp/mvp-research-audit-birth-draft-20261105.sql`, SHA256 `a912fc10b5858be171893e41786dbb1bae5216ad298d6dac0559623c6ce8191c`.

**[P2] Omitting all required audit inserts avoids audit completeness checking.** assert_audits is called only from the audit-row event function at lines49–63. The operation acceptance-birth check at19–34 tests owner/grant/receipt but never calls assert_audits, and the inspected family checker does not call it either. An otherwise valid accepted family that inserts neither held nor queued audit creates no audit event to trigger the checker. The same missing-event pattern applies to a final family missing its settlement audit. Wire required audit completeness from producer/family transitions as well as audit mutation events; test zero-audit acceptance and aggregate/line finality without a settlement audit. Counting correctly when an audit is present is insufficient for a bidirectional invariant.

**[P2] Acceptance birth has the same early-flush mutable-authority gap.** Its only event is operation INSERT. After a passing manual flush, the same transaction can remove membership, transfer owner, revoke grant or scrub/delete the response receipt before commit; no acceptance-birth event is rescheduled. Scope the birth check to the actual new acceptance transaction and reschedule/forbid those same-tx authority/receipt mutations, while permitting later revocation and approved receipt expiry/scrub without undoing accepted history. Keep runtime genuine capability checks distinct from SQL structural facts.

## Auxiliary source findings: authorization draft

Reviewed `/tmp/mvp-research-authorization-birth-draft-20261105.sql`, SHA256 `ec245b6a0ea7eb6ec3271ad1e68ea9b386f30de3d668e5c8dd97aaf0189cc887`.

**[P2] Authorization birth is INSERT-only and can be flushed before its mutable authority is invalidated.** Lines29–30 schedule the predicate only once. A transaction can insert a valid authorization, flush its constraint, then clear/cancel the job fence, change lease/cancellation/generation authority, transfer/remove ownership, revoke grant or archive/change the target and still commit the immutable authorization unless another guaranteed guard covers those same-tx changes. The later historical family checker intentionally does not recheck current authority. Apply a deliberate birth/current-authority strategy to those dependencies; do not revalidate old authorizations on every future revocation because they must remain honest unknown commitments.

The clock_timestamp lease predicate has an additional semantic limit: a caller can flush early then wait until the lease expires without performing another write. Mutation rescheduling cannot observe time passing alone, and a deferred trigger must not be described as an unflushable exact-COMMIT hook. Preserve the real runtime's acknowledged-commit and live pre-send/lease checks and conservative authorization→fetch crash gap. State precisely what SQL validates and do not treat a previously passed birth check as renewed dispatch permission.

These auxiliary findings are static source traces, not native reproductions. They identify missing invariant enforcement in the current drafts rather than demand new commercial/provider scope. Parent retains canonical integration and the separately leased family-checker review.

## Verdict limits

Proceed with the delivery stamp design only together with exhaustive affected-row scheduling/independent rejection and the shared concurrency fence. Then review exact updated source and native early-flush/erasure cases. No migration ordinal, source implementation, authority capability or feature acceptance is approved here. The auxiliary audit/authorization drafts require the listed fixes before their own acceptance.
