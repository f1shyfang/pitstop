# Fixed external Instagram credential packet

2026-11-16. External retention-only proposal; main adoption remains held for root review. The original sibling `instagram-credential-v1` and its original28/native2 results remain byte-identical. Its reviewed generic-write and exchange-getter defects are recorded in the independent RED receipt, not rewritten.

## Exact focused repair

`focused-repair.patch` changes four source files and adds one regression test file relative to the original packet. Full main-to-fixed proposal is `proposal.patch`; `fixed-source-freeze.json` pins all9 proposed TypeScript paths.

- Generic store/replace capture a strict LEGACY4 owned snapshot synchronously before any await or enriched codec call. Data descriptors reject payload/array-item accessors without invoking getters; actual primitive scope values are copied, validated with the strict legacy codec, and frozen with the result. Caller objects remain mutable and are never forwarded to the enriched private codec. Existing genuine owner/AppTx/queries/constraints and Page-only generic reads remain.
- OAuth privately captures an immutable issued-credential snapshot at real codeexchange. Discovery first finds that exact original object, validates/copies its data descriptors once, and rejects accessor/mutation before provider reads. Every subsequent request and retained token/expiry fact uses the privately captured original; repeated mutable-property comparisons and earlier destructured tokens are gone. Caller-owned exchange objects are not frozen.
- The prospective V3 sourceVersion-vs-numericRevision predicate and raw User callback are removed. The retained method is an explicit FORBIDDEN/unavailable stub with a never-value callback. Token-free current-owner metadata remains. This is **not** positive V3 review/dispatch capability evidence; both require the future genuine factory.

The original actual Facebook User/Page separation, verified User identity, PageID/tasks/professional subject, exact granted scopes, app/version binding, encrypted inner variant and original four-field generic Page projection remain. No scopes, pricing, grants, migration, login product, provider effect or default Instagram Metrics/publication activation are added. Actual app approval/retention/version and conditional BM prerequisites retain the original explicit qualifications.

## Evidence

Author final portable run:31 passed,0 skipped (original28+2 immutable/accessor controls+reviewer exchangev2). Existing non-Instagram OAuth assertions:6 passed; one superseded Instagram fixture intentionally filtered, unchanged. Whole-web custom compiler overlay:0 diagnostics for9 files. Read-only Biome:0 errors,3 warnings.

The original genuine-owner/AppTx generic store+replace probes changed from native RED2 to GREEN2 unchanged; author combined native run passed4 cases (2 prior retention/refresh controls+2 probes), with18 original OAuth callbacks filtered. That author component run preceded a mechanical non-Instagram expiry correction; shared-protocol tests/typecheck cover it. Independent final replay validates the exact frozen9 bytes:34 portable and5 native passed,1226 input hashes unchanged, owned namespace cleaned. Independent added controls cover immediate caller mutation after generic store and token/scope/expiry mutation before/during discovery.

Original exchange witness v1 would crash its diagnostic `.includes` call after successful rejection left candidate undefined. Reviewer-owned v2 changes only that logging expression to null-coalesce; both assertion AST texts are byte-identical. Original v1, RED reports and hashes are retained. No unchanged-entire-v1-body green claim is made.

All native runs use actual registered25, the verified isolated PG17 allocation and global mutex. All HTTP is denied by default and explicitly controlled. No main source, schema, journal, fake Actor/capability or native guard changes. V3 review/dispatch positives, live provider/browser and whole Instagram/MVP acceptance remain unclaimed. See `fixed-receipt.json` for exact commands, hashes, diagnostics and independent artifact links.
