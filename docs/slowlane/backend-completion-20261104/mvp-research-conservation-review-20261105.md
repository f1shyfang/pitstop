# Independent research conservation draft review

**NEEDS WORK — one confirmed scheduling escape and one unresolved structural concurrency obligation.** No SQL/native execution was performed. Pending birth/current-authority/usability/audit functionality is not labeled complete or treated as a newly discovered omission here.

## Findings

### [P2] Canonical v1 reservation can commit without any producer family or research line

`/tmp/mvp-research-conservation-draft-20261105.sql:43` looks up the operation by reservation ID. If none exists, the only mandatory-family rejection is a newly inserted research **line** at line48. The final branch at53 checks usage only when a research line exists.

Therefore INSERT a valid base Billing reservation with `intent_json.protocol='pilot_research_v1'`, no operation and no lines: the reservation's deferred event finds no operation, is not a line INSERT and has no research line, so returns normally. Base reservation CHECKs/FKs do not require a line. No producer event is scheduled because there is no producer row. A later UPDATE of such a line-free canonical reservation follows the same escape; the identity guard also does not identify it as research while both operation/line are absent.

This is explicitly prohibited by the selected schema seams: a canonical v1 reservation itself must require its exact line/family, independently of new research-line enforcement. This is not the intentionally pending birth-authority/audit verifier.

Required fix: recognize the closed canonical v1 intent in the Billing-side conservation boundary, require its exact producer family and line at final transaction state, and include it in appropriate immutable/delete classification. Preserve existing non-v1 historical reservations rather than inferring research authority from arbitrary legacy billing_reference text. Native negatives should include line-free v1 INSERT, mutation into the v1 label without a family, wrong-meter-only line, and missing operation despite otherwise valid reservation columns.

### [P2] Independent child finalities need an enforced shared serialization fence

The producer event at line31 calls a family checker containing plain SELECTs; assert_usage at lines7–11 also takes no common fence. For a supported two-child protocol fixture with the original one-unit hold and both children unknown, T1 can insert finality for child0 while T2 inserts finality for child1. If both deferred reads occur before either commits, each sees only its own one known child and accepts the family checker's incomplete/held branch. Both can commit, leaving two known children with no aggregate/settlement. Immutable child rows and FKs do not conflict because the rows differ. No usage update is required for the partial-known transitions, so the existing usage projection lock is not automatically reached.

This is source-level READ COMMITTED write-skew analysis, not a claim a native two-session test was run. The actual ordered terminal runtime scope is intended to serialize, but SQL structural conservation must either enforce the same common fence through a reviewed trigger or explicitly depend on a mandatory before-mutation authority guard that does so for every relevant path. A plain deferred snapshot check is not by itself that fence.

Required integration resolution: identify/enforce the shared ordered workspace→grant→usage/operation serialization path before competing producer writes, and prove a two-session last-two-children case. Do not add a late reverse-order lock casually: terminal callbacks may already hold child rows, so the selected lock order still applies. If the pending SQL birth/current-authority guard supplies the fence, retain it as an explicit required dependency rather than duplicate the locking algorithm in this draft. Native default and any supported stronger isolation modes need honest stated assumptions.

## Exact scope and dependencies

Reviewed draft SHA256: **`45df32f565166567f67307f6924172be8c938dc6e32e1da316e0ad181a94279f`**.

Read the separately leased family checker only as a called dependency, SHA256 `711f651bd616d925fff5c2886ca35f78abebdb9485fd0810082dffba68fc8883`; it remains another reviewer's ownership. Read actual staged root research schema/migration, plan/immutability guards, existing Billing projection/append-only rules and selected schema-seams requirements. Observed HEAD `b42b60768609696b79999887a4b8a6467c39f277`; actual root migration image SHA256 at inspection `c677611f45e097bb1c90d7e956633e7ae01d904d4082928ad9c283aa11862c67`. Work is concurrent and these pins delimit this review.

Root identified the separately added `/tmp/mvp-research-delivery-birth-draft-20261105.sql`. I read its batch-binding guard: it rejects workspace/id/job rebinding when deliveries reference that batch. This closes the otherwise unscheduled `intelligence_research_batches.job_id` mutation that would invalidate the family checker's batch ownership test without touching a scheduled producer row. Treat that guard as a required integrated dependency and retain a direct rebinding negative test; no duplicate finding is raised here. Its birth usability predicate is intentionally another reviewer's scope.

## Coverage that holds

- All new protocol producer families and pilot jobs schedule deferred INSERT/UPDATE/DELETE checks. Existing job protocol/accepted identity and operation/request-binding immutability prevent the OLD-versus-NEW locator from silently rebinding a protected family. Legacy job events are deliberately ignored, avoiding invented proof for historical jobs.
- New research line INSERT requires a producer family even with a claimed legacy label. The historical-row distinction comes from the actual INSERT event, not a caller timestamp or opt-out field. Existing historical lines are not automatically converted/backcharged.
- Both Billing-side events and usage INSERT/UPDATE schedule exact grant-level research used/held/lower-bound sums. This is appropriate for a lifetime meter with no opening inventory; no separate Intelligence quota balance is introduced. Existing projection identity/CAS checks and workspace/grant locking remain authoritative on usage updates.
- Research line identity checks reject meter/tenant/reservation/requested/growth rebinding, including a nonresearch→research meter update; line deletion is rejected. Research reservation identity is protected once a line or operation identifies it, subject to the canonical-intent escape above. Research usage deletion is rejected.
- Research usage/line/reservation TRUNCATE guards block when research usage or operations exist. Existing generic settlement-evidence UPDATE/DELETE/TRUNCATE guards already protect that family. Existing new-protocol append-only/transition/TRUNCATE guards protect operations/children/authorizations/finalities/deliveries/aggregates/request bindings, and FK dependencies protect referenced exact observation identities.
- Finality/aggregate/proof removal or mutation cannot be excused by just changing job status. Producer/line checks reread the final family at COMMIT instead of using the queued event's intermediate quantities as proof. Actual deferred rollback and bidirectional enforcement still require native tests.
- Content erasure intentionally does not schedule retroactive usability validation against historical delivery. Birth-only usability checks remain separate, preserving “was delivered.” This conservation review neither validates provider origin nor treats a caller status/hash as genuine external proof.

## Legacy/privacy and validation limits

No evidence of a new accounting algorithm or commercial billing conversion was found. Upgrade inventory must still prove existing research usage equals original line sums before enabling this invariant and preserve all old line/reservation/proof images; this review does not assert actual legacy data was inspected. The new whole-table TRUNCATE protection is an ordinary-history boundary, not an approved workspace-purge implementation.

No DB, native migration, browser, provider, source/index/ref or original evidence changes occurred. I performed read-only source/schema/trigger tracing and file hashing only. Existing root-generated schema/journal files and other contributors' edits were preserved. Only this requested report was authored.

Birth authorization/current authority, delivery usability, audit completeness, canonical assembly/model parity and runtime registry are intentionally pending; they are not granted a PASS by this report. The scheduling escape needs a source fix, and the concurrency fence must be resolved before integrated conservation acceptance.
