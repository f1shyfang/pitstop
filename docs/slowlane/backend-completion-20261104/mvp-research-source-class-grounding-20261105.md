# Research source-class grounding — 2026-11-05

Read-only inspection of `/Users/mf/dev/fastlane-backend-next-20261104` (HEAD observed e0a0d98a96caf0196509da5c8978ab95f1d566a5 during concurrent work), approved Intelligence documents, retained backlog, current evidence/provider/persistence/read/privacy paths, selected pilot judgment and schema seams. Only this report authored. No code/SQL/index/DB/browser/network/provider changes or tests.

## Recommendation: use the already approved four classes, authoritative on revisions

The approved technical spec explicitly defines **revision** sourceClass with exactly `manual_review | manual_observation | discovered_source | competitor_ad` (`technical-spec.md:22`). Its S3 evidence contract at49 makes manual kind/class combinations explicit, provider classes server-only, and classification immutable on correction. Independent spec round2 closes INT-SPEC-01 on exactly those rules. Implementation-plan:38,68,94 preserves that mapping and says source queries yield only discovered_source. PRD:21,36–38 distinguishes manual review/observation from discovered excerpt and forbids fabricated reviews/verified analysis. Retained backlog I05 and I07 retain discovery and manual evidence/insights; they do not authorize adding a new classification taxonomy.

Smallest storage addition: `intelligence_evidence_revisions.source_class varchar(24)` with a CHECK restricting nonnull values to those four. **Do not add a second authoritative head classification unless required by a concrete query.** The approved model places it on revisions; current readers already join the current revision. A second head column would need immutable consistency guards and cannot replace checking the exact cited/delivered revision. This is an implementation recommendation grounded in the spec, not a requirement to duplicate metadata on both tables.

| New write | Existing evidence kind/origin | source_class | Authority |
|---|---|---|---|
| Legacy manual POST omitting kind/class | manual_customer / manual | manual_observation | explicit application default only |
| New manual customer observation | manual_customer / manual | manual_observation | strict owner command |
| New manual customer review | manual_customer / manual | manual_review | explicit owner selection; still not verified by Slowlane |
| New manual trend observation | trend_source / manual | manual_observation | explicit owner kind plus required window/limitations from approved manual slice |
| Tavily customer_sources | manual_customer / provider | discovered_source | server derives from accepted job/provider/adapter |
| Tavily trend_sources | trend_source / provider | discovered_source | server derives from accepted job/provider/adapter |
| Meta competitor_ads | competitor_ad / provider | competitor_ad | server derives from accepted job/provider/adapter |

Existing kind names remain compatibility categories. `manual_customer` plus origin provider is presently how customer discovery is stored; it must never imply an actual manual review. Do not rename every existing kind, add source text to proof tables or expose provider classifications in owner input. No sourceClass field is required in untrusted provider JSON: derive it at trusted persistence from the validated accepted operation, then enforce against revision origin/provider and child/target. A provider-supplied string/Boolean cannot authorize classification or usable delivery.

## Defaults and legacy preservation

**Do not use a blanket SQL DEFAULT manual_observation** across provider revisions. It would lie about old/new Tavily and Meta data. Use an additive nullable column first, backfill only deterministic provenance, then require an explicit approved class on all new writes (manual compatibility default is applied by its actual manual create path).

Concrete migration mapping:

- Historical manual-origin revisions with supported manual kind → manual_observation, never inferred manual_review from excerpt, URLs or ratings.
- Historical provider revisions whose own retained provider is tavily and head category is manual_customer/trend_source → discovered_source.
- Historical provider revisions whose own provider is meta_ad_library and head kind is competitor_ad → competitor_ad.
- Do not blanket classify arbitrary historical provider strings, inconsistent origin/kind/provider families or missing provenance as manual/verified/discovered. Preserve their content, identifiers and revision numbers. Run an upgrade inventory first. If such rows exist, keep **NULL as grandfathered unknown metadata**, denied for new pilot delivery, until provenance resolves; this is not a fifth class. New insert guards reject NULL. If inventory proves all historical rows mappable, Root can validate NOT NULL instead. No guessed time cutoff or caller-controlled legacy flag.

This conditional unknown handling is the smallest preservation mechanism given current SQL allows arbitrary provider text and current data has not been inspected; it is explicitly a proposed migration compatibility rule, not an already approved fifth label. Do not claim an actual unmatched row exists. Revision-level provider metadata is the migration source: scrubEvidence currently clears provider on the head but leaves revision provider/version/origin, so relying only on head.provider would unnecessarily lose known classification for redacted history. No text is restored or inspected to infer review status.

Backfill must not create revisions, move current_revision, rewrite kind, alter observation/citation keys or mutate hashes/credits/quota. It is metadata labeling from preserved provenance only. Root owns upgrade SQL and checks.

## Insert, dedup, correction and erasure semantics

1. **New provider evidence:** derive expected class from accepted type/provider mapping before writes. Persist it on revision1 and every subsequent provider revision. `finishResearchJob` currently calculates kind at1303–1307, inserts head around1309 and revision at1348/1372. Factor the new pilot persistence from those seams, preserving existing immutable observation membership. Do not use generic ProviderResult.provider alone without checking it equals the accepted child/provider/adapter.
2. **Dedup:** prior identity lookup already suppresses redacted heads. Reload kind/origin/current revision class and provider under current fences. Reusing unchanged readable evidence is allowed only when exact persisted revision has correct known class; inserted0 can still yield valid delivery. Never update an old revision in place to manufacture class for a new delivery. A mismatching/unknown prior classification does not become manual review or delivery merely because HTTP succeeded. Fail closed for that item or reconcile admitted legacy metadata before activation. This avoids silently reclassifying historical evidence. Current provider identity indexes omit evidence kind: the same Tavily source can be discovered by customer and trend jobs. Preserve its original kind and classify it as discovered_source; do not silently change head.kind for the later job. The owning job/observation association supplies discovery context, while the delivered revision supplies classification.
3. **Manual correction:** `correctManualEvidence` currently locks only head origin/version and appends a manual revision. It must read/copy the exact prior class and unchanged kind; owner PATCH cannot alter either. New classification means a new explicit evidence record, as S3 says. Keep existing correction→stale insight→generation/outbox behavior; classification is not a free in-place UPDATE path.
4. **Provider correction:** append a same-class revision when accepted content/provenance changes, preserving existing invalidation behavior. Class mismatch is not another ordinary content change. Unknown legacy metadata cannot be upgraded implicitly via a worker retry.
5. **Erasure:** `scrubEvidence` at1591–1634 clears all revision excerpt/payload/reference/external ID/digest, head identifying metadata, dependent text and receipts and fences jobs. Keep the content-free source_class metadata; do not erase or rewrite it merely to make final accounting pass. Persisted historical delivery identities survive erasure, but an item scrubbed before first valid delivery cannot acquire delivery. Scope a future immutability trigger so approved content scrub remains legal while class changes stay forbidden. No source URL/excerpt/raw query belongs in protocol proof/hash.

## Actual read/DTO gap that must accompany the column

Current listEvidence/getEvidence select exact current revision but omit source_class (`drizzle-repository.ts:433–450`). `getEvidence` sets **verified: row.origin === 'provider'**. Tavily provider origin therefore becomes `verified:true` today; adding the column alone does not fix the misleading public label. Approved behavior requires discovery excerpts and owner interpretations not be presented as verified reviews/analysis. Expose sourceClass from the exact revision and use provenance labels; remove that inference in the new DTO. If retaining legacy `verified` for compatibility, return false for discovered/manual evidence and do not treat Meta transport provenance as verification of ad claims. Prefer eliminating that ambiguous flag in the approved new view rather than inventing a new verified semantics.

Radar's observation query (`:1496`) joins captured revision, not just current head; add source_class from that captured revision. Evidence detail/list and exact insight citation projections should consistently use their selected revision. Public class values are safe metadata; redacted content is still excluded by current filters. Receipt replay resolves current safe projections through getEvidence (`handlers.ts:1131,1198`), so this read fix also prevents replay resurfacing a false verification flag. No need to persist classification copies inside response receipts.

Current `ProviderResult`/`DiscoveredSource` (`providers/shared.ts`) carry provider/version, excerpt/reference and source metadata, no sourceClass. Tavily returns provider=tavily/version=search; Meta returns provider=meta_ad_library/version=configured API version. These are transport provenance, not user review assertions. Both may return empty trimmed excerpts; source classification alone does not establish usability. Delivery guards still require accepted nonempty readable revision/reference/exact child association and current privacy fences.

## Small source seams and ownership

- Root: existing `infrastructure/schema.ts` revision column/check, canonical additive SQL/backfill/new-write/immutable-class guards and source-class delivery predicate; exact provider/target/origin compatibility and existing metadata parity. Head duplication optional only if justified.
- Domain/application owner: closed SourceClass type/validator and trusted operation→class mapping; manual explicit kind/class combinations and immutable correction. Do not implement window/limitations or broader manual UI opportunistically in the source-discovery accounting slice; those remain retained manual-slice requirements.
- Persistence owner: createManualEvidence/correctManualEvidence/finishResearchJob extraction and exact revision dedup queries; no arbitrary provider class accepted from owner body.
- Presentation owner: evidenceInput/evidencePatch (`handlers.ts:172–185`), repository return types/query projections and new evidence/Radar view labels. The current strict input accepts only excerpt/reference/date, so a DB default cannot substitute for the approved explicit manual contract.
- Privacy owner: preserve classifier identity while erasing actual content; delivery verifier reads historical exact revision facts but cannot resurrect content or infer new usability from class.

Required focused implementation checks: legacy manual becomes observation not review; known Tavily/Meta backfill; unknown provenance preserved without pilot delivery; strict false-origin/class attempts rejected; correction cannot change class/kind; dedup unchanged correct class still delivers; cross-context Tavily dedup preserves kind/class; wrong/NULL class cannot authorize delivery; exact captured revision DTO; discovered source never verified review; erasure before delivery yields no fact and erasure after valid delivery retains only permitted historical accounting facts. None were executed here.

No new enum taxonomy, verified-review claim, provider readiness, migration acceptance or whole-feature PASS is asserted. This is narrow source-grounded integration input for Root.
