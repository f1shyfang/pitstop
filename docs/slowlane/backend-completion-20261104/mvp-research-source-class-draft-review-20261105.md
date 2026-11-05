# Independent source-class SQL/model draft review

**NEEDS WORK — one confirmed backfill compatibility finding.** New-row NULL handling and revision-class guards are otherwise consistent with this bounded draft's stated purpose. No SQL was executed and no canonical migration or feature acceptance is implied.

## Finding

**[P2] Keep inconsistent historical provenance unclassified instead of assigning a known class.** `/tmp/mvp-research-source-class-draft-20261105.sql:4` checks only revision origin plus head kind for manual backfill; lines 5–6 likewise do not check head/revision origin agreement. A historical revision with origin manual, supported manual kind, and nonnull provider/provider_version is assigned manual_observation even though the new INSERT guard rejects that exact tuple. A provider/Tavily revision under a manual-origin head is assigned discovered_source even though the guard rejects its conflicting head origin.

These states are permitted by the current canonical schema: head and revision provenance are not cross-bound, and historical revision provider fields are nullable arbitrary text. No claim is made that an actual unmatched row exists. The grounding explicitly requires inconsistent origin/kind/provider families to remain NULL, not become a deterministic known classification. The current backfill contradicts that conservative migration rule and its own new-write provenance predicate; it may present inconsistent legacy history as a known class.

Required correction: gate the backfill on the compatible retained provenance tuple, including head/revision origin agreement and absent provider/provider_version for manual-origin history, leaving inconsistent cases NULL. Continue deriving provider identity from the revision so approved redacted heads whose provider fields were cleared remain classifiable. Add focused upgrade fixtures for those inconsistencies alongside ordinary manual/Tavily/Meta and scrubbed-head cases. Do not infer manual_review from content or repair inconsistent history in place.

Validation was read-only source inspection plus pure tuple evaluation of the exact CASE/predicate conditions: consistent manual maps and is accepted; manual carrying provider metadata maps but is rejected; conflicting head/revision origin maps but is rejected. This was not database execution.

## Exact reviewed scope

Checkout `/Users/mf/dev/fastlane-backend-next-20261104`, observed HEAD `e0a0d98a96caf0196509da5c8978ab95f1d566a5`.

- Draft SQL SHA256: `9d56576a47e2f3bab69d74e2b452535c0bcf21ccf15c40291a3d6923d1bb83d6`.
- `apps/web/src/modules/intelligence/infrastructure/schema.ts` SHA256: `e2fb5312fa3f21b57b15708f07abf6137c4e77117fda2895ac296c5c6c3724d6`.

Read the full SQL, actual schema diff, source-class grounding, selected protocol/schema seams and approved Intelligence technical spec. Also checked canonical existing evidence/revision schema and current scrub/correction persistence. Working tree contains another research-plan test modification; it is outside this requested source-class verdict and was not changed.

## Checks that hold

- The revision-only nullable column and CHECK allow exactly the four approved nonnull values. No second authoritative head class or default that would relabel all provider data is added. Historical unmatched NULL remains possible.
- INSERT explicitly rejects NULL, checks head/revision origin agreement and uses `(...) IS NOT TRUE`, so SQL three-valued NULL conditions cannot silently accept an unknown provenance combination. Closed manual kind/class and Tavily/Meta provider/kind/class combinations match the approved mapping.
- UPDATE uses row `IS DISTINCT FROM`, correctly protecting known and NULL source_class plus tenant/evidence/revision/origin/provider/version identity against changes. NULL→known is not an implicit correction escape hatch.
- INSERT compares every existing same-evidence revision with `IS DISTINCT FROM`. A prior NULL therefore blocks a new known class rather than silently upgrading uncertain old history. That is the documented conservative behavior, not an implementation defect.
- The insert trigger locks the exact tenant head before comparing sibling revisions, serializing competing class births. Current ordinary correction/provider writes already work under workspace/head locks; current scrub explicitly takes workspace and head before updating revisions. The UPDATE branch takes no extra late head lock. No new reverse lock acquisition was found in the inspected supported paths; canonical integration must retain the selected Billing/workspace prefix.
- Current scrub clears revision excerpt/payload/reference/external ID/dedupe digest while retaining revision origin/provider/version/class. Those updates pass the immutability tuple; head provider clearing is outside this revision trigger. Thus the guard does not block approved content erasure or force retaining source text in quota evidence.
- The provenance-only UPDATE branch is not a general content immutability or delivery-origin verifier. It does not claim to authenticate provider response/accepted child, enforce new-delivery readability or replace trusted writer authority. Those remain explicit integration work.
- The other actual schema hunk adds the selected closed legacy/pilot accounting discriminator and v1 generation/config shape CHECK. It is a structural WIP addition; it does not independently provide protocol completeness or historical-job immutability. No completion claim is accepted from it.

## Validation, dependencies and limits

`git diff --check -- apps/web/src/modules/intelligence/infrastructure/schema.ts` passed. No DB, migration install, generated journal/snapshot, runtime/provider, browser or native test was run. SQL remains unallocated and unexecuted.

As already disclosed by Root, all legacy/new writers must supply the known class, correction/dedup/DTO paths must preserve and expose the exact revision class, and producer delivery guards/privacy fences plus canonical SQL/model/migration integration remain required before landing. Those known missing integrations are not presented as newly discovered defects or as complete. In particular a class string alone does not prove usable delivery or verified review/analysis.

Only the backfill inconsistency above is a required correction from this draft review. After correction, review the exact updated bytes and eventual canonical integration separately. No source/index/ref, DB, browser/provider or original evidence changes were performed; only this requested report was authored.
