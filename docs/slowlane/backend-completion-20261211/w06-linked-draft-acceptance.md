# W06 linked generated draft: bounded acceptance

This increment connects an existing generated video to a saved Publishing draft, permits a validated source replacement, reviews the same draft identity, and uses the existing confirmation and publication worker. It introduces no new generation format, price, allowance, provider, or migration. Whole W06 acceptance remains open.

## Behavior

Linked create and edit require both source references, a positive bounded asset version, and the exact original caption from the immutable annotation revision used by the approved generation quote. Creative remains the authority for readiness and provenance. Saved source references are authenticated metadata locators; they do not create indefinite storage retention. A later review revalidates source availability.

Source replacement uses the existing draft revision comparison. Review can identify the saved draft and expected revision, then writes its first immutable review at the next revision using the same UUID. Existing direct review and plain-draft callers retain their contracts. Current membership is checked before replay; successful command replay returns its original metadata before optional current source dependencies.

The first linked review may have a revision greater than one because the saved draft was edited. Confirmation distinguishes that case from rescheduling using the actual saved payload, current immutable snapshot, exact review retention, explicit review author, and absence of prior publication history. Existing reschedule restrictions remain in force. Creative's typed unavailable-media error maps to the existing conflict response; unrelated errors remain server failures.

## Defects reproduced

- A genuinely generated and captured source passed direct review but linked draft creation returned503 because ownership validation was unavailable.
- After linked save, source edit and same-draft review succeeded, confirmation returned409 because every revision greater than one was classified as a reschedule.
- Broader native cases found stale asset versions and deletion-admitted sources produced an unhandled Creative unavailable-media error and returned500.

Raw failures are preserved separately from subsequent successes. Final verification passed78 portable tests in7 files,6 native cases in93.88 seconds, full TypeScript and production build. All18 changed source paths have recorded hashes. Independent production review passed; final package and committed-head review plus hosted CI remain merge gates. Earlier overlapping passes are not summed. The final native run includes the corrected controlled owner-transfer/member-removal setup and exact replacement object-key/caption checks.

## Verification boundaries

The native terminal scenario uses actual mounted Creative creation, variants, original annotations, quote approval, free Pilot generation captures, OAuth connection, saved draft commands, review, confirmation, and the default publication worker. It compares uploaded bytes to generated storage bytes and reloads detail and calendar while checking generation accounting remains unchanged. Provider HTTP and storage transports are controlled locally. Tiny video bytes and the controlled probe do not establish real decoder or live provider acceptance. The private storage adapter verifies whole-object bytes before slicing; this is not wire-level Range verification.

Portable dependency-injected tests establish application and error contracts, not genuine financial settlement. Native database target and extension attestations remain mandatory. The new CI job uses an isolated PostgreSQL service and runs the linked-draft native suite; both native jobs and all other required checks must pass at the current commit before merge.

## Remaining approved work

New-caption DistributionContentRevision, Custom handoff, undated Planning queue, automation bridge, review cleanup and the mounted saved-draft browser experience are not completed by this increment. Existing commercial payments, supplier purchasing and advanced Identity deferrals remain. Existing provider gates and other PR ownership remain unchanged.
