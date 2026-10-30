# Creative next package — distribution approval provenance

Date: 2026-10-26. Author: independent continuation planner, GPT-6.1 Sol / medium. **PROPOSED; no implementation, execution, integration or acceptance GO.** Fresh independent plan review and root's explicit ownership decision precede Luna high implementation. Root owns source integration, shared contracts and sequential native scheduling.

## Exact source and provenance

Requested root pin: `48f74dcf39e2ceb0bf5cc3a15135900d75423440`. Actual checkout inspected: `42268433a503c1c6eb45991c0fd90e5c3e4608b1`. Git comparison finds no change between those pins in Creative, Publishing's application ports, shared database source or service capability source. Use exact `42268433a503c1c6eb45991c0fd90e5c3e4608b1` as the proposed implementation base; any later base needs a staleness check before GO.

Read the received Creative handoff, `creative-staging-review.md`, `audit-identity-brand-creative.md`, Creative PRD/specification/integration contracts and actual distribution, generation-input hashing, media recovery/runtime and canonical SQL source. This planner ran no tests, installs, database, provider, storage or network operations. Only this plan file is written. Existing documents and source objects are preserved.

Locally verified immutable historical objects:

- Runtime checkpoint `94a0ce048925cbdde94adfa5bad26b75cca06cd3`, tree `b4c35a8a84519f87da0431c88f4a1bcad8426cb6`.
- Native-fixture checkpoint `6dc473882e8605fa31f29f0bbd729002d6bdd51e`, tree `c8fa212bc0c3809832ab5c9c04685343fa126488`.
- Docs ancestor `0f99136757e6c84a1fea2b757fc1f729c1033e01`, tree `0f1fbc1dd3ee8dfe77ee742a72ec0a75a9f41d3c`.
- Latest binding staging `4c0b22e5b365d23e86daed5266c71c680d9f8f48` and latest distribution staging `0bba9fb9972d93a5ade01c2c9325bde00237b7e4` exist as local commit objects. Their historical remote provenance is recorded in the received handoff; no fresh remote verification occurred here.

Current Creative differs from the docs ancestor in the integrated schema/native SQL-bridge fixture corrections only; it has not adopted either staging chain. The recovered staging review says NEEDS WORK, not source acceptance. In particular, newest distribution staging added same-AppTx policy revalidation and a resolver comparing job/quote hashes, but its authored SQL-matcher tests are not persisted PostgreSQL proof. Do not replace root's tree with a staging tree or cherry-pick the complete chains.

Current `distribution-media.ts` SHA-256 is `0e39c294ad44d202a708367d86d8b2e114eff6a62f0531572e8d397bbf6bbaa8` at both inspected pins. Historical native Creative four-pass evidence and historical combined/typecheck receipts remain historical; none covers the proposed change, either staging chain, current provider composition or whole-domain acceptance.

## Chosen package CD1 and concrete defect

Choose **distribution approval/provenance coherence plus real SQL evidence** as the smallest independent package. It stays entirely inside Creative and does not need Billing implementation, a configured distribution policy, live S3, Publishing/Advertising composition changes, Brand UI ownership or schema changes.

The PRD requires immutable generation input and explicit approval. The current server distribution port promises exact approved generation/annotation provenance. However, `resolveProvenance` in `infrastructure/distribution-media.ts` reads `j.input_snapshot` while exporting `q.input_hash` as the approval digest. It checks quote approval/consumption, verified/captured job, selected variant/creative IDs, exact annotation and materialized output, but never selects or compares `j.input_hash` with `q.input_hash`, nor validates either snapshot against its stored digest. The later worker range query and `validCurrentRead` similarly check a syntactically valid quote digest without this relationship.

A source counterexample allowed by canonical SQL: a ready generated media row references a verified/captured job consuming an approved quote, but the job snapshot/hash differs from that quote's approved snapshot/hash. Existing IDs, annotation revision, manifest and other checks can all pass. The port then presents or reads those bytes under the quote's unrelated approval digest. Canonical `0006` has a same-workspace job-to-quote FK and consumed-job binding; it has no equality constraint between their snapshots or input hashes. This is a provenance-validation defect, not an executed unauthorized distribution receipt or a claim that the ordinary generation producer deliberately writes inconsistent rows.

## Exact implementation allowlist — three files

1. `apps/web/src/modules/creative/infrastructure/distribution-media.ts`.
2. `apps/web/src/modules/creative/infrastructure/distribution-media.test.ts`.
3. `apps/web/src/modules/creative/infrastructure/distribution-provenance.postgres.integration.test.ts` — new.

No other writes. Preserve existing public port signatures, consumer DTOs, policy/evidence dependency semantics and all root fixture/schema corrections. No environment factory or policy parser from staging is admitted. No Billing, shared Identity/audit, Publishing, Advertising, Brand, UI, schema, migration, lock-authority or runner changes. If a necessary consumer/type change falls outside these files, stop and amend the plan centrally.

## Contract and implementation requirements

- Reuse existing exported `hashCreativeInput` from `application/creative-service.ts`, which generation quote preparation already uses. Do not introduce another canonicalization algorithm, normalize malformed persisted JSON, or change the digest format.
- Select the actual job and quote input hashes and both persisted snapshots on the supplied AppTx. Require valid plain object snapshots, lowercase SHA-256 hashes, job/quote hash equality, and recomputed digest equality for each snapshot. The exact variant/creative/annotation references used by the existing admission checks must therefore belong to the approved snapshot. Missing, malformed or inconsistent legacy rows fail closed without repair or fabricated approval.
- Apply the same coherent binding to initial ready-version resolution/retention and each existing worker private-range revalidation path. Inspect every entry point in the current file; no previously created retention or prepared value may bypass current persisted proof validation. Extend existing row projections and private validation helpers only as necessary. Persisted quote approval/consumed-job and exact source-job/media/manifest/annotation checks remain mandatory.
- Keep exact approved annotation revision semantics: advancing `creative_annotation_heads` alone must not substitute its newer revision into a previously approved snapshot. Do not require the mutable head to remain equal to a valid historical approved revision. Quote expiry after completed execution does not invalidate historical capture provenance.
- Preserve existing readiness locks and deterministic asset ordering, current-authority contexts, service purpose and effect/fence/lease checks. Use the actual supplied AppTx for admission/retention; keep `getDb().transaction` only at existing owned worker reread boundaries. Never cast an unsafe SQL facade into AppTx, manufacture a service capability, add nested admission transactions or broaden revoked-member access.
- Preserve retention immutability, release behavior, disclosure evidence checks, Publishing approval/review snapshot checks, exact immutable object/version/checksum and range bounds. A digest proves the approved input binding; it does not supply missing mandatory policy, Placement approval, current member authority or output readiness.
- Reject inconsistent proof before retention writes, policy success projection, or external storage reads. No provider/storage calls inside database locks. No new provider call, generation dispatch, spend, quota change or media exposure authority.

## Required tests

Update existing deterministic tests to use genuinely hashed job/quote snapshots instead of unrelated repeated-character digest placeholders where they exercise the new proof. Preserve all current negative assertions; do not teach SQL fakes to manufacture success for mismatched rows.

Required regression matrix:

1. Matching persisted job/quote canonical snapshots and hashes produce the existing approved descriptor/retention/range behavior.
2. Distinct valid job/quote hashes deny; equal stored hashes with a modified job snapshot deny; modified quote snapshot denies; missing/malformed snapshots/hashes deny. Object key-order differences yield the same canonical digest and remain valid.
3. Wrong variant/creative/annotation, foreign workspace/job/quote, missing approval/consumption, uncaptured/unverified output, mismatching manifest, revoked/not-ready media and released retention retain existing denial behavior. A newer annotation head cannot replace the exact approved revision; a valid historical revision remains usable.
4. After an otherwise valid retention/preparation, change job/quote proof before the worker reread. Assert zero external range reads and no successful use of stale prepared proof. Preserve exact service purpose/effect fence and current consumer approval checks.
5. Real PostgreSQL tests replay canonical schema in a uniquely owned isolated schema, seed legitimate job/quote/variant/media/annotation relationships and exercise actual production port queries. Prove FK-valid but digest-incoherent fixtures deny, coherent fixtures pass, and failed retention leaves no partial row. Use real caller-owned Drizzle transactions. Add an independent-session lock barrier proving attempted conflicting proof updates wait for the supplied transaction to finish. Mock only external range storage where invoked; fabricated SQL responses are unit evidence only.

Native target is proposed, not reserved: `slowlane_test_creative_provenance_20261026` at literal `127.0.0.1:55432`, user/owner `slowlane_test`, exact root-approved PostgreSQL version. Require a query/fragment-free unpooled URL, exact name/host/port/user guards and root-supplied expected positive database OID; verify name/OID/current role/owner/server version before schema DDL. Root must first confirm absence, reserve/create the target and record identity. Use bounded statement/lock/connect timeouts, random schema and owned cleanup. Never reuse C1b, metadata or other active targets. Direct canonical replay is a test fixture, not registered-migration acceptance.

## Verification and admission boundary

Fresh independent Sol medium exact-source review precedes root-scheduled execution. Root runs focused distribution unit tests, then the new native file separately with its guarded URL/OID, and proper pinned Next typegen/typecheck/formatting as applicable. Root schedules combined/build/consumer regressions after admission, records source/dependency pins, commands and executed/pass/fail/skip counts, and owns publication/integration. No automatic test/DB/install authority follows from this plan. Authored or skipped native tests are not executed evidence.

Admission wording if those gates pass: **Creative distribution validates persisted generation input against its consumed approved quote; scoped SQL/provenance evidence passed.** This does not enable unavailable default composition or establish live Publishing/Advertising/Creative acceptance.

## Explicitly deferred packages and blocked gates

- Supplied-AppTx generation/media Billing consumption is a separate central contract/ownership package. Actual published Billing producer APIs must be inspected at the accepted integrated pin. Creative's txless ports and separate reserve/intent/returned-ID persistence are not repaired here. Missing credentials are distinct from absent internal bindings.
- Cleanup producer-state handling remains open: committed Billing quota can be overwritten as `release_pending`; terminal-only staging filtering and same-AppTx terminal evidence need a separate state/authority design. Generic current root has not adopted terminal-only staging, so do not describe its staged pre-LIMIT starvation as an already-enabled current-root mode. Any adopted terminal filter must select eligibility before LIMIT and prove progress beyond an ineligible prefix.
- Shared runner deadline/abort propagation remains open. Current handler runs generation only; staging's generation-then-fresh-recovery budget is not adopted. Generation currently creates its deadline after discovery, and media recovery claims without a caller deadline. A future shared-budget package must thread one absolute deadline through discovery/claim/effects and preserve ambiguity, including actual storage/probe transport cancellation; no partial deadline claim follows from CD1.
- Latest distribution staging is not approved. Strict configured-policy lifecycle, genuine member/effect authority, real persisted retention/consumer proof, private S3 implementation and actual Publishing/Advertising factory adoption remain separate reviewed work. Do not invent empty disclosure defaults, hot reload policy, provider protocol or approved product policy.
- Persona/training, initial-upload atomic quota, generated output materialization, Studio/Brand ownership, source approvals, revoked-initiator terminal exceptions, configured storage/provider/decode and real browser acceptance remain open. Brand's existing association rules remain untouched.
- No migrations, deployment, live generation, publication, payment effects or whole-Creative acceptance are authorized.
