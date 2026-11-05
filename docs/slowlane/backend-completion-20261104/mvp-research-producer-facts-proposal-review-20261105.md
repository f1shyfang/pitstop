# Independent producer-facts SQL split proposal review

**PASS for the bounded factoring proposal.** No substantive producer-proof parity defect found. This is not actual registered-verifier, canonical migration or terminal runtime acceptance; the rewritten full-family wrapper remains to be reviewed when implemented.

Reviewed `/tmp/mvp-research-producer-facts-proposal-20261105.sql`, SHA256 **`a62f0318db14b89cc6935459ac9c58e017c4a2d1960f437492ad9a7bfdc1bee7`**, against the full-family draft SHA256 `aeb5281940f0f755bdc21997dd640a067c8158ba8ed6b4b229474d51726887c4` and runtime seam report SHA256 `c3160724f2edb14abcaf3782108d3d96ff71f778b4a63d10de26d7640ff57321`. Also read the called plan guard and actual Billing research verifier wrapper/settlement ordering. No SQL was executed.

## Proof parity and circularity

An independent full textual diff shows the producer conditions are retained: original job/operation/reservation/policy/intent and exact requested-one/growth-zero shape through assert_plan; complete immutable child plan/hash; authorization request/version binding; terminal authorization/adapter/version/epoch/outcome hash checks; historical delivery count and exact child/finality/batch/target association; all-known count; exact manifest final pointer and sole aggregate identity/version/epoch/decision/hash; and no finality newer than the aggregate.

The removed pieces are precisely outside pre-settlement producer proof: audit checking, loading Billing reservation/line for their terminal states, incomplete-family held-line/absence-of-settlement assertions, and final Billing line/settlement-evidence/wrapper-hash agreement. They must remain in the full deferred guard. The proposal retains the producer half of the incomplete branch: an unknown child forbids aggregate/final pointer and returns held. A known family derives capture iff a historical valid delivery exists, release otherwise. It does not reread scrubbed content or require current original-owner membership/active grant for finality-only reconciliation after revocation.

This avoids the identified circularity. Actual Billing verifies producer evidence before writing terminal quota/line/settlement/audit, so a verifier must not require those writes already exist. assert_plan legitimately reads the original reservation binding and requested-unit shape; it does not demand terminal state. The proposal therefore can validate the final producer facts while the original Billing line is still held, then the same supplied AppTx can settle it. Deferred full-family rejection still rolls that whole transaction back if the quota/line/audit side never becomes correct.

## Interface and trust boundary

Two immutable locators in and a closed derived text outcome out is a suitably small internal SQL interface. All successful branches return only held/capture/release; no caller quantity, hash, version or charge decision is accepted. No additional generic port framework or public proof object is justified.

For the actual registered verifier, held must mean unresolved/no final proof and must not be converted to a generic settlement call. Only capture/release plus reloaded exact aggregate/command binding can generate the fixed one-unit verifier line. Parse the returned closed outcome rather than using an unchecked string cast. The verifier still must:

- validate genuine intelligence.jobs.run capability before and after awaited reads;
- bind command producer operation, reservation and evidence revision to the exact same persisted workspace/grant/policy/intent and aggregate;
- reload safe producer version/epoch/hash and derive quantities/IDs itself;
- use the original supplied AppTx and common ordered prefix;
- register in actual owner/HTTP/CLI/default composition with no permissive empty-registry fallback.

This SQL helper is a structural validator, not capability or provider-origin authority. A direct SQL call cannot authorize send, content attachment or quota growth. Historical delivery birth and current terminal/reconciliation authority remain separate enforced boundaries.

## Locking and full-family integration requirement

The workspace→grant→research usage→operation prefix is preserved before producer fact reads. Runtime must already acquire the selected prefix before later producer writes; the factoring does not justify reacquiring earlier locks after arbitrary later-row locks. Existing raw-SQL concurrency tests must be retained through the refactor.

Make the full-family guard call this one producer implementation and then validate the appropriate Billing/audit branch; do not leave a second copied producer predicate that can drift. In particular preserve all of:

- held outcome: original reservation held, exact line tuple0/1/0/version0, no terminal settlement evidence;
- final outcome: exact captured/released reservation/line, original unit/growth0, exact producer revision/version/hash/resource/evidence IDs and sole Billing settlement family hash;
- required held/queued/settled audit cardinality/tuples;
- bidirectional mutation scheduling, quota-versus-line sums, immutable history and birth checks.

The actual full-family draft is still the old unsplit implementation at inspection. The proposed wrapper contract is sound, but its eventual source and migration assembly cannot be certified from this helper alone.

## Required next verification

Before registered-verifier activation, native parity cases should demonstrate: final producer capture/release validates while Billing is still held; full-family cannot COMMIT that unsettled state; actual same-AppTx verifier settlement plus audits commits; any quota/audit/deferred error rolls back finality/aggregate and settlement together; unknown returns held and cannot settle; exact aggregate replay is stable; changed/stale/foreign command revision fails; later redaction preserves historical capture; capability denied after awaits has no effects. These are verification obligations, not tests run in this review.

No DB, browser, auth/provider, source/index/ref or process effect was performed. Only this requested report was written. The split addresses a real pre-settlement verifier seam; it does not itself enable research admission/send or satisfy whole-feature acceptance.
