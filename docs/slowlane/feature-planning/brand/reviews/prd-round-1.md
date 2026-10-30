# Independent PRD review — round 1

Reviewer: `/root/prd_reviewer`, a separately spawned review agent, not the PRD author. Review date: 26 October 2026. No model/provider routing was independently attested. Planning-only review; no implementation or runtime tests performed.

Reviewed PRD commit: `5d4af912d0cac9126dce2f6cd69aa48d4b3f30ea`.
PRD SHA-256: `fe34f68149c0e025992d7f9dbc6bbdf9254dc2146cf764f53c73c93f5c673dd8`.

Read current `prd.md`, `coverage.md`, `evidence.md`; main's `brand.tsx`, `data.ts`, PRODUCT/AGENTS as inherited source context; recovery `shared-contracts.md`, `ui-ownership.md`, `program.md`, domain brief, latest handoff, Brand model/service/media/runtime/refresh runner and Intelligence competitor command source. Checked K1–K15 for ownership, access, conflict behavior, provider truthfulness, source reconciliation and testability. Latest root-reported suite and blocked browser status are distinguished from historical runs in evidence.md; no implementation acceptance inferred.

## Findings

1. **P2 — Competitor permission exception is missing.** PRD K11 (line 37) and permissions paragraph (line 45) grant both member and owner management across this item, but K9 delegates competitor mutations to Intelligence. Actual recovery `apps/web/src/modules/intelligence/application/commands.ts:32–33` requires owner for `addCompetitor`; shared Identity member/owner types do not themselves grant cross-domain mutation rights. This is an acceptance contradiction and can cause a future Brand integration to weaken another owner's policy or falsely fail legitimate member read-only behavior. **Fix:** explicitly exempt Intelligence-owned competitor mutations from Brand's member-writes rule, specify member reads/owner mutations for that surface under the existing producer contract, and cover member read/denied-write and owner CRUD in acceptance. A changed policy would instead need a separately ratified Intelligence contract; do not silently assume it.

2. **P2 — Pronunciation confirmation survives a brand-name change without a defined product rule.** K4 (line 30) binds confirmation only to text/audio changes while showing the saved brand name. A member can confirm pronunciation for Brand A and then save Name=Brand B under K1, leaving the previous pronunciation effectively confirmed under the new name. Actual recovery `brand/application/brand-service.ts:100–147` does not invalidate on a name patch, and `brand/domain/model.ts:168` fingerprints text/audio only. This is a missing acceptance decision, not evidence the implementation meets user intent. **Fix:** define that a changed/cleared saved brand name invalidates effective pronunciation confirmation while retaining text/audio for review (including Name changes accepted from website/Brand Kit). Add a rename/clear/concurrent-confirm acceptance case, or explicitly document an alternative product semantics that prevents confirmation being presented as approval for the new name.

Verdict: **CHANGES REQUIRED — 2 unresolved findings.** No later stage is approved by this review. Re-review the revised full PRD and supporting coverage/evidence after dispositions; this is not a zero-findings round.
