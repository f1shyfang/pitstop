# W06 linked generated drafts: implementation handoff

Checkout `/Users/mf/.codex/worktrees/linked-draft-workflow-20261211/fastlane-proj`, integrated HEADec8df9ede4dca961b9b4eeef352a98a65fa42237/current35. Owned15production/portable files frozen in `/tmp/backend-w06-implementation-source-hashes-20261211.json`; this is not a GitHub merge/CI attestation. Root owns CI/docs/schema/build; C owns two native files and the exclusive database lease; A independently reviews. This author made no schema/migration/CI/native fixture/frontend mounting edits, no native/server/provider/browser effects, no commit/push. Portable tests use isolated PGlite and explicit component ports.

## Resulting behavior

Mounted POST drafts now accepts a genuinely generated source with both creativeVersionId/mediaId and required exact positive assetVersion plus its original caption. The private actual Creative resolver selects originalCaption from the exact immutable annotation revision bound into the consumed approved generation quote/job, never the mutable annotation head. Actual current workspace/media readiness, exact manifest/version/provenance and original annotation caption are required. Plain unlinked caption drafts remain supported.

PATCH performs a meaningful source-ref/version replacement with that replacement source's actual original caption under expectedRevision CAS, only before any immutable review/job/effect history. Unchanged-source arbitrary caption overrides deny. Detail reload exposes safe source IDs/version as metadata, not storage access/readiness. No account/mode/campaign fields were added to drafts.

Optional review.draft{id,expectedRevision} binds the exact saved source/caption and writes its first immutable review at the same placement UUID and successor revision. Fully specified account/campaign/mode/date/disclosures remain the actual existing review command. Omitted draft preserves direct-review newUUID/revision1/intent-digest behavior. Original command replay follows current Identity membership/tenant authority and precedes lazy optional source readiness, returning the original metadata receipt without duplicating placement/audit/retention/post holds or requiring current R2 configuration. Editing after any immutable history denies; no original generation/accounting record is rewritten.

Existing confirmation assumed every revision>1 meant rescheduling. The repair classifies a first linked review only from matching valid private payload/current immutable snapshot, explicit review author, manual/draft/approved-null/reason-null state, no other snapshots or retentions and no reviews/jobs/attempts/operations/allowance/settlement/feed. Existing unique current snapshot/hold, exact hold source/version/expiry, snapshot digest/time, current real source original caption/provenance/account/entitlement and author checks still execute. Every other later revision follows the unchanged reschedule/automation history guards. No protocol tag or caller flag alone grants authority.

A saved draft creates no new indefinite byte hold, job or publication reservation. Existing unexpired review retention and confirmed distribution retention begin at their existing actual stages. Source deletion/archive before a new review denies; original capture/used generation action and byte proof remain intact. Typed CreativeAssetUnavailableError is translated at the existing Publishing boundary to409CONFLICT like its existing distribution-media error; unknown faults/error-shaped objects remain500. No broad catch or proof bypass.

## Preserved RED and causal repairs

- C initial genuine source RED: `w06-linked-draft-native-third.log`,1FAIL13.69s. Real Creative collection/variant/annotation→free Pilot video quote/approval/default capture, actual same-owner YouTube OAuth and default direct review201 succeeded first; linked POST503 was the missing integration. No seedPublicationCreative/fabricated capture rows.
- C confirmation RED: `w06-linked-draft-native-terminal-focused.log`,1FAIL24.53s. Real second source/editr2/sameUUIDreviewr3 succeeded; confirm409 exposed the revision>1 reschedule assumption. Portable actual service confirmation RED `/tmp/backend-w06-confirm-first-review-portable-red-20261211.log`,1FAIL/2focusedskips1.53s, matched the owning error before repair.
- C focused full terminal GREEN: `w06-linked-draft-native-terminal-green.log`,1PASS27.75s. Actual two generated sources→CAS/replay→sameUUIDr3→author confirmation/default worker→exact produced-byte upload/public result/detail/calendar; wrong author403/history409 also checked. C reports this; this author did not run native effects.
- C expanded first matrix `w06-linked-draft-native-full-second.log`,4PASS2FAIL93.91s. Stale assetVersion and actual deletion-admitted source correctly hit Creative's owning availability guard but returned500. Portable actual identityRoute/withPublishingErrors RED `/tmp/backend-w06-media-error-portable-red-20261211.log`,1FAIL2PASS763ms, reproduced exact CreativeAssetUnavailableError500. Narrow instanceof repair yields409; unrelated error-shaped object stays500. C final six-case rerun passed **6/6**,93.88s, `w06-linked-draft-native-frozen-green.log`, with its final two-file native manifest `w06-linked-draft-native-final-source-hashes.json`. C reports actual source replacement/review/confirmation/default worker, exact produced object and original caption/bytes, financial/replay/auth/fault/archive/delete guards. The owning asset guard remains closed and now returns409. Native cleanup returned zero namespaces/clients; this author performed no native effects.
- Initial native fixture-only issues (old201 expectation and missing module reset across closed namespaces) remain C evidence; they are not product defects or guard relaxations. The old preverified/synthetic source fixtures are not used as genuine financial proof for this path.

## Final portable/source verification

`/tmp/backend-w06-portable-final-20261211.log`:7files78PASS22.32s, after typed error repair and fixture type correction. Exact command from apps/web with direct Node24:

```
node node_modules/vitest/vitest.mjs run \
  src/modules/publishing/presentation/errors.test.ts \
  src/modules/publishing/application/linked-drafts.test.ts \
  src/modules/publishing/infrastructure/draft-edit-routes.integration.test.ts \
  src/modules/publishing/infrastructure/draft-detail-contract.integration.test.ts \
  src/modules/publishing/infrastructure/draft-detail-routes.integration.test.ts \
  src/modules/publishing/application/scheduling.test.ts \
  src/modules/creative/infrastructure/distribution-media.test.ts \
  --no-file-parallelism
```

New linked component cases exercise actual DB source CAS/detail/original metadata replay before unavailable source, current membership denial, sameUUID review/confirm, unchanged direct review, caption mismatch, immutable edit denial, actual audit-trigger rollback of edit and review, and tagged-payload prior-snapshot/automation/mismatched-hold denial with zero jobs/reviews. Their source ports are explicit component fixtures; they do not invent positive financial proof. Creative adapter test asserts the private original-caption projection. Existing plain draft/detail/direct/reschedule cases remain meaningful regressions. Earlier70/43/75/8 passes overlap these final78 and are not additional cases.

Full direct `tsc --noEmit` PASSexit0, `/tmp/backend-w06-types-final-20261211.log` empty0bytes; includes current C native files at22:27:58. Root's preceding type run found one owned component Actor brand annotation omission; that test-only fixture type was corrected and full types rerun. Generated `.next/types/routes.d.ts`/validator/cache-life files exist; RouteContext declared routes.d.ts274. No typegen/build by this author. Root final Nextbuild is running separately and no success is claimed here.

Final Biome15ownedfiles exit0/no fixes,4preexisting warnings (unused PublishingMode import, two unused reschedule destructures, BigInt min/max suggestion), `/tmp/backend-w06-biome-final-20261211.log`; git diff check PASS. No unsafe lint rewrites.

## Scope and remaining limits

This is a backend mounted-route/default-worker increment, not full W06/browser/live-provider acceptance. No new frontend mount was introduced. New arbitrary caption-only and unchanged-Custom distribution still require the approved additive D7 distribution revision/provenance integration; this is locally unfinished work, not newly externally deferred. Undated Planning/calendar queue and owner automation bridge remain unfinished. Original W03 retention, W04 full browser/provider acceptance, existing PR113/122 ownership and all user deferrals remain. Controlled Replicate/YouTube/R2 and media probe fixtures establish source/accounting/integration, not live social publication or actual decoder safety. Exact current hosted CI, final head, build and merge are root-owned remaining gates.
