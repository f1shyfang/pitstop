# W03 content and ordinary receipt retention

This increment enforces the approved maximum content lifetime and cleans expired ordinary mutation receipts through the existing Intelligence worker. It reuses source erasure, durable invalidation and Planning delivery. It adds no provider, allowance, migration, public sharing or deployment configuration. Whole W03 acceptance remains open.

## Selected deadlines and proof boundaries

Evidence expires when its oldest retained revision reaches365 days. A fresh correction cannot renew older retained text. Independent insights use created_at plus365 days; accepting, archiving or marking an insight stale does not renew its text. These are conservative maximum lifetimes, not a promise to retain each edit for365 days. No numerical earlier licensing deadline is inferred from a policy hash or key age; actual earlier licensing requirements remain separately unverified.

Expired evidence uses the existing all-revision erasure path: capture suppression tokens before wiping, scrub associated query content, invalidate dependent insights/opportunities, and persist the real Planning event. Independent insight expiry removes its own text and ordinary receipt digest/result while preserving healthy cited evidence. It emits an insight invalidation rather than inventing an evidence deletion. Existing ledger reason remains redacted; content-free system audits identify expiry.

Receipt cleanup uses an exact reviewed allowlist: competitor.update; audiences.replace; evidence.create/correct/redact; insight.create/edit/accept/archive; opportunity.create/revalidate/archive. At expiry, exact receipt-source children and their receipt are deleted together. Competitor create/archive/restore, Research create/cancel and all unknown operations remain protected regardless of expiry or settlement state. No Billing row, original financial proof, erasure token or citation is deleted by receipt maintenance.

## Execution and failure handling

The existing intelligence.jobs.run capability authorizes maintenance independently of the original member. Content and ordinary receipt batches each have a limit of10, with workspace/state/row locking and current eligibility checks. Existing terminal-query cleanup and bounded provider/reconciliation work remain. Final pending counts include busy, deadline-skipped and unavailable-key evidence; protected receipts are excluded from ordinary pending counts.

A reproduced review finding showed missing erasure keys could stop the worker before an existing Research cancellation/reconciliation. The repair recognizes only the owning typed key-configuration failure before evidence expiry. Such evidence remains pending while independent maintenance and original reconciliation can proceed. Source erasure still validates keys, and new ingestion retains its own fail-closed checks. Database and audit failures are not swallowed; the maintenance transaction rolls back.

## Verification checkpoint

Three initial native failures demonstrated retained old source revisions, independently aged insight text and expired ordinary receipts through the actual default worker. Subsequent native tests cover real source producers and Planning delivery, exact boundaries, batch limits, membership/service authority, lock contention, rollback/restart, suppression and retained financial originals. Final frozen-source native verification passed145 tests in12 files in108.05 seconds. Focused portable verification passed51 tests in4 files; full TypeScript and production build passed. Ten source paths have recorded hashes. Independent source review passed; final artifact/current-head review and hosted CI remain merge gates. Earlier overlapping runs must not be summed. An older content-leak assertion was corrected to inspect numeric/boolean values rather than legitimate field names after its actual failure. A subsequent full run hit PostgreSQL disk-full during fixture migration; owned completed caches and byte-verified archived scratch files were cleaned before the same-source145-pass rerun. Both failed runs remain archived.

Controlled fixture timestamp changes retain database guards and do not age or manufacture financial ledger evidence. Existing Planning readiness prerequisites and controlled provider transports are explicit limits; local tests do not establish live provider, deployed scheduling, key custody or backup restoration behavior.

## Remaining acceptance

Actual earlier licensing inputs, deployed key retention and backup/restore suppression remain operational verification limits. Existing new-sharing gates and agreed commercial payments, supplier purchasing and advanced Identity deferrals remain unchanged. The finite backlog remains authoritative; this bounded retention increment does not complete all Research or Planning workflows.
