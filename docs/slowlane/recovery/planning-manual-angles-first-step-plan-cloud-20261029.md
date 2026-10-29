# Manual angles and the first campaign step

Date: 29 October 2026. Planning only, pending independent plan review and root source GO.

Baseline: clean published checkpoint `c4f61d1b1214942be0cc7f1dbe228dec4a46dc19`, production campaign-start source `38317cefe19317cdf26592680692761447154806`. Preserve its exact campaign-start behavior, replay semantics, historical evidence and original refs. Do not copy the old unapproved campaign/angle candidate.

Root reported and reassessed this feature before resumption. Estimate **55–70 minutes**, including implementation, independent source review, focused checks, actual native verification and browser proof. Report and reassess before expanding the allowlist, changing a shared contract/schema, or exceeding 70 minutes. The previous continuation window is historical; no new deadline is inferred here.

## Accepted result and exclusions

An authorized user can create reusable manual angles for an active workspace audience, select at least five, save the first campaign step, reload the same persisted selections and reach “Where it runs.” Incomplete step-1 drafts remain saveable. This is not full-wizard or whole-domain acceptance.

Exclude angle edit/archive UI, suggestions, accounts and account-owner bindings, review/approval, provider calls, Billing, live auth acceptance, Identity/shared-contract changes, migrations/schema admission, Creative C2 and other paused work. Do not enable providers or invent fixture entitlements. Only the external Clerk boundary is substituted in the existing local harness.

## Exclusive implementation allowlist

Production branch, after root grants exclusive ownership:

1. `apps/web/src/modules/planning/infrastructure/identity-runtime.ts`: GET/POST angles, selected-audience campaign PATCH, transaction-bound resolver/audit wiring.
2. `apps/web/src/modules/planning/infrastructure/postgres-repository.ts`: angle list/insert and PATCH invariants, optional private mutation ports, request-only receipt digest for the newly bound path.
3. `apps/web/src/modules/planning/infrastructure/audit-actions.ts`: register `angle.created` using existing safe metadata conventions.
4. `apps/web/src/modules/planning/infrastructure/postgres-repository.test.ts`: focused repository/idempotency/invariant/rollback regressions.

Separate isolated harness branch:

5. NEW `apps/web/test-harness/user-flows-e2e/campaign-angles-native.mjs`.
6. `apps/web/test-harness/user-flows-e2e/p1-journeys.mjs`: dedicated first-step scope and exact acceptance assertions.

No production UI edit is assumed. If native/browser execution reveals a UI lifecycle defect, preserve the failure and seek a scope reassessment before editing another file. Root-owned temporary launch/grant/readback controllers and private receipts remain outside production source and contain no published keys.

## Existing contracts used

PRD lines 27, 30 and 38 require reusable angle selection, partial draft saves and **at least five** distinct active angles for confirmation. Technical specification lines 34, 48, 52, 62 and 63 define angle fields, normalization, idempotency and audience-change clearing. Existing schema already has manual/provider provenance, version checks and the active normalized-name unique index. No migration is required.

Reuse `validateAngleName` and `validateAngleDescription` from Planning domain contracts. Names use existing trim/NFKC/whitespace collapse/locale-independent lowercase normalization; both display and normalized forms must satisfy the existing 120-code-point checks. Description uses the existing 2,000-code-point bound; empty remains permitted for incomplete drafting.

Keep the established public canonical errors: `VALIDATION_ERROR`, `CONFLICT`, `NOT_FOUND`, etc. The technical specification names `NORMALIZED_NAME_TOO_LONG` and `ANGLE_NAME_CONFLICT`, but the current public mapper does not expose those codes. Preserve current normalization/name-field feedback and return duplicate-name `CONFLICT` with useful name feedback. Do not invent a new public field, DTO, error enum or UI flow to carry the accessible duplicate ID in this package. This limited difference from that specification wording is explicit for independent review; no shared/API-contract expansion is authorized.

## Manual angle GET and POST

GET `/api/planning/angles?audienceId=...` requires a canonical lowercase UUID, current Identity authorization and actual active Intelligence audience resolution. Use the supplied Identity AppTx and actual Intelligence state lock/repository; do not manufacture an actor, workspace context or transaction. Return `{items}` with only active rows for that workspace/audience in stable `created_at,id` order, carrying `id`, `audienceId`, `version`, `name`, `description`, `provenance` and `active`. Missing, foreign and archived audiences return the established NOT_FOUND result. No hidden provider request is created.

POST body is strictly `{audienceId,name,description}` plus the existing UUID idempotency header. Canonicalize UUIDs, validate using the existing helpers, and digest the canonical audience ID plus validated display name/description. The digest does not contain current audience version, derived snapshot or provider configuration.

Within one supplied transaction, claim and replay before consulting current audience state. An exact retry returns the original public DTO without another angle or audit, including after source rename/archive. Reusing the key with different validated input conflicts. On a new claim, lock Intelligence state, resolve the current active workspace audience, insert version 1 with `provenance='manual'` and `request_id=NULL`, append exactly one `planning.angle.created` audit, and store the replay result atomically.

Use the existing active-name unique index. Prefer conflict-safe insert (`ON CONFLICT` targeting that partial index, `DO NOTHING`, `RETURNING`) and a scoped existing-row lookup when it returns nothing. Do not catch a uniqueness error and then query inside an aborted PostgreSQL transaction. Duplicate normalized names conflict within one audience; another audience may reuse the name. Audit metadata must not include angle names/descriptions.

## Campaign PATCH: replay and private ports

Do not duplicate the campaign UPDATE/join SQL in the route. Extend `patchCampaign` with optional private ports sufficient for (a) current audience resolution, (b) lazy derived objective-version resolution, and (c) a new-write audit callback. Alternatively return an explicit internal replay status, provided the resulting route cannot audit a replay. Do not use a cached-snapshot workaround.

For a newly bound explicit nonnull-audience request, pass a canonical **request-only** digest into the repository. Include `expectedVersion`, validated request fields and meaningful selection order. Exclude server-derived audience snapshot and objective version. Existing omitted/null-audience request digest behavior remains the legacy path; do not silently reinterpret old accepted receipt hashes. Nonnull-audience PATCH previously returned 503, so that newly bound path has no accepted legacy receipts to migrate.

The repository must claim/compare/replay first. Exact replay returns the stored original row/DTO before any current audience lookup, objective-version query, campaign-state/version check, angle revalidation or audit callback. Therefore audience rename/archive or objective-version change cannot block an exact same-key retry or cause another version increment/audit. Different request inputs with that key conflict. Local structural validation can precede replay; mutable owner/objective validation cannot.

Only for a new claim, retain the actual Identity workspace mutation fence, lock/read the campaign, enforce draft state and expected version, resolve derived inputs, validate selections, apply UPDATE/joins, record one audit and store replay result. Callback failure rolls back all rows. The current unconditional route audit must move behind the new-write path; it must not remain after a replay return. Optional ports preserve standalone/PGlite callers, but the newly bound production path must require and invoke its actual resolver; missing ports cannot silently authorize an audience.

Keep all work on the supplied AppTx/SQL adapter. Use consistent existing workspace-first lock ordering, Intelligence state before dependent owner reads, and stable UUID ordering for angle locks. Record and review the final concrete lock order; do not open a nested independent transaction.

## Audience, snapshot and selection rules

- Resolve effective audience from the locked campaign plus the request. Validate the current active audience for new bound saves. No browser-supplied label/version is authoritative.
- Same audience ID preserves its stored snapshot and existing joins when `angleIds` is omitted. Explicit `angleIds` replaces that selection; sending the same audience ID alone must not clear it. Rename does not silently rewrite the original stored audience snapshot.
- Changed or cleared audience atomically refreshes/clears the snapshot, clears angle joins and resets the campaign to step 1. Omitted or empty `angleIds` permits this reset. Nonempty supplied angles reject with 422. An explicit requested advanced step on that audience-change request also rejects; partial editing remains possible at step 1.
- Canonicalize angle UUIDs before duplicate detection. Arrays replace the full selection and retain the existing maximum of 50. Lock rows in sorted UUID order but write join positions in the requested order.
- Every selected row must be active and match the effective workspace/audience. Missing, foreign, archived or wrong-audience rows reject without changes.
- An effective target step of **2 or later** requires **at least five**, not exactly five, distinct active selected IDs, distinct normalized selected names and nonempty descriptions. When `angleIds` is omitted, load and validate the retained joins too. This applies both to crossing step 1 and remaining at an advanced step after editing.
- Effective step 1 permits incomplete selections and empty descriptions. No five-angle condition applies to a partial step-1 save.
- One successful save increments campaign version once; snapshot, joins, receipt and audit commit together. Replays do not change any of them.

Preserve the current explicit unavailable rejection for nonempty account references and all later owner/provider boundaries. Do not claim later steps are complete merely because the first-step route can persist them structurally.

## Focused verification and independent review

Extend the existing repository tests with real embedded PostgreSQL/adapter coverage, using optional resolver ports only where the test cannot exercise the owner boundary. Cover manual DTO/persistence/normalization, duplicate names, ordering, empty descriptions, partial step-1 saves, same-audience preservation, changed/cleared audience reset, active-angle checks, at-least-five advanced-step rules (including six permitted), stale versions, request-only replay after mutable owner/objective changes, conflicting keys, single audit and rollback. Preserve all three original campaign-start repository regressions.

An independent Sol reviewer must inspect the exact production diff, error translation, replay ordering, lazy objective lookup, callbacks and lock order before root executes native work. Run focused tests, type generation, full TypeScript check and production build at the exact final source. Whole historical-suite acceptance is not inferred.

## Native fixture and grant limits

Reuse the closed, reviewed external-Clerk harness, retained owned local database OID `506874` and existing identity/postmaster attestation. Root must reattest the literal loopback target, owner/current/session role, server address/version, workspace membership and zero conflicting sessions before granting execution. Never use hosted configuration or inherited credentials.

The new fixture receives a private one-use expiring grant pinning exact fixture/runner/app source bytes, production-src/package equivalence, origin, retained target identity, authorized synthetic workspace/actor IDs and output directory. No secret belongs in the grant/report. Root controller uses a clean environment whitelist and existing loopback network guard. Providers remain unavailable.

Initial cap: 4 synthetic audiences, 20 synthetic angles, 8 synthetic campaigns; at most one run-owned conditional audit-fault function/trigger, with exact OID/name/definition evidence. Cap work at 180 seconds with 45 seconds cleanup reserve and a 240-second controller timeout. Fail closed and report a hold if the necessary verification cannot fit those caps; do not silently increase them or leave unresolved requests/DDL behind. No database reset/drop or broad cleanup is permitted; preserve fixture rows and reports.

Native checks use actual default factories, routes, Identity authorization/AppTx, Intelligence/Planning repositories, Postgres and audits. Required evidence:

1. Real outsider read/write denial and workspace isolation; missing/foreign/archived audience and wrong-audience angles reject without changes.
2. Manual angle create/list, bounds/normalization/duplicate handling, cross-audience reuse and exact replay after rename/archive; conflicting keys reject.
3. Same-audience selection/snapshot preservation; changed/cleared audience reset; four/duplicate/archived/empty-description angles reject at advanced steps, five and six pass, incomplete step 1 remains saveable.
4. PATCH exact retry after audience rename/archive and objective-version change returns the original response with one campaign version, receipt and audit. Different input conflicts; stale new-key saves reject.
5. Conditional audit faults for angle creation and campaign PATCH roll back complete relevant angle/campaign/join/idempotency/audit families. Compare exact canonical before/after rows and hashes, not counts alone.
6. Exact temporary object removal, separately corroborated by root OID/name absence checks after the owned app stops. A cleanup hold cannot count as acceptance.

Record actual checks/results; do not predeclare a passing count. Root independently reads persisted rows, request IDs, canonical digests, joins and single audits. Source/data fixtures cannot stand in for actual authorization or rollback evidence.

## Browser proof and completion receipt

Add a closed dedicated runner scope that starts with an existing active audience, creates a new campaign and five uniquely named manual angles with nonempty descriptions, verifies response UUIDs and exact same-workspace GET values, verifies selected controls, saves and continues, then reloads. Require the same campaign ID, expected one-save version increment, persisted audience/snapshot, five ordered joins and step 2/“Where it runs.” Stop before account/provider actions. Include a clearly separate incomplete-save assertion only if reachable in the existing UI; native proof remains mandatory regardless.

Preserve every original case and source pin. Prearm exact mutation responses, permit only legitimate documented bootstrap responses plus this scope's business writes, classify only exact source-defined expected failures, and require acknowledged page/context/browser cleanup with no unexpected errors or external requests. If later unavailable account reads occur on reaching step 2, qualify their exact source contracts; never relabel the whole wizard passed.

Root's final receipt must pin production/harness/runner/fixture sources, focused checks/log hashes, raw native/browser cases, independent row/receipt/audit proof, fault-object absence, stopped app/free port/zero other sessions and retained database. All-domain, Billing, live-auth, provider and later-wizard gates remain open. Fresh independent artifact review is required before integration/publication of the acceptance claim.

## Controlling amendment: root decisions before source GO

This amendment follows independent review of commit `5baaf0dfe8e34e2b21c0af0294bb2b2d40f8ded1`; the original proposal remains above as history. The following explicit root decisions supersede its angle-list ordering/envelope, duplicate-ID omission, 20-angle fixture cap and 55–70-minute estimate. The six-file allowlist and all replay, authorization, transaction, first-step and exclusion requirements remain controlling.

**Revised estimate: 55–75 minutes, with a mandatory root checkpoint at 70 minutes.** Report progress, remaining validation and any blockers at that checkpoint before continuing. Reassess again before exceeding 75 minutes or needing another source file/shared contract/migration.

GET angles implements the technical specification's bounded pagination now: default `pageSize=25`, accepted integer range 1–100, invalid bounds/nonintegers return the existing 422 validation contract. Return `{items,nextCursor}`. Order active rows by `created_at DESC,id DESC`; use a strictly-less-than tuple keyset predicate, fetch one extra row, and produce the next cursor from the last returned row only when another page exists. Preserve requested campaign angle-selection order independently of this list order.

Extend only the existing cursor helper's private family type with an audience-scoped key such as ``angles:${canonicalAudienceUuid}``. Both workspace identity and canonical audience identity must be bound into cursor validation. Preserve the existing campaign/thread payload fields, kind values, signature bytes and behavior exactly; do not rename or reissue their cursor format. Canonicalize audience UUIDs before deriving the family key. A cursor for another audience or workspace, an altered signature, expired cursor or malformed payload must reject with the existing validation contract. No shared contract change is needed.

Root supplies a fresh **local-only** `PLANNING_CURSOR_SECRET` in the owned test server's explicit environment whitelist, persisted privately with mode 0600 and stable for that acceptance session. Never print, publish or put its value in a grant/report. Do not fall back to a hosted/provider credential or enable a provider. Source/cursor tests may use explicit synthetic secrets restored by their own test lifecycle.

The technical specification at line 52 already requires the accessible existing angle ID on an active normalized-name conflict. Root authorizes that established behavior: return the existing public `CONFLICT` envelope with useful name feedback plus an envelope-compatible `fields.existingAngleId` string carrying the **same-workspace, same-audience, active** existing ID. The current Planning error-field interface accepts string arrays and the HTTP envelope flattens them: the internal field can therefore use `existingAngleId: [id]` without a new DTO, shared type or public error enum. Verify this exact translation in tests. Never include a foreign/hidden ID, and do not invent an additional UI flow. Name normalization overflow continues to use the current name-field validation contract.

Expand the native fixture cap to **40 synthetic angles** so it can create at least 26 items for pagination in addition to first-step/invariant checks. Retain caps of 4 synthetic audiences and 8 synthetic campaigns, one exact run-owned conditional audit-fault function/trigger, 180 seconds work plus 45 seconds cleanup reserve, and 240 seconds controller timeout. Report a hold rather than silently raising any cap.

Add native assertions for a 26-or-more-item audience: default first page has 25, next page has the remainder, tuple ordering is descending and stable, pages do not overlap, and all expected IDs are recovered. Exercise limits 1 and 100, invalid limits 0/101/noninteger, and audience/workspace-bound cursor rejection. Verify that name-conflict feedback identifies only the accessible scoped row. Include these results in actual recorded counts; no predeclared passing total.

No production UI pagination is introduced. The browser acceptance uses five **fresh** angles for an audience whose fresh rows appear within the latest 25. Manual POST must return each actual created ID, and GET must include those fresh five; verify that relationship explicitly before saving. Record the UI limitation in the final receipt/report: older angle pages are not exposed by the current wizard. This package proves a bounded first-step journey and paginated API, not complete list-UI/PRD or whole-wizard acceptance. If creating fresh angles cannot stay visible under this bounded setup, preserve the failure and reassess rather than adding an unreviewed UI pagination change.


## Controlling root execution refinement

Before native authority or execution, root tightened the fixture cleanup budget to one shared **20-second** reserve, including exact owned-DDL removal and resource closure; the 45-second values above are superseded. Work remains bounded at 180 seconds and the outer controller at 240 seconds. The 4-audience, 40-new-angle and 8-campaign caps remain unchanged. Expiry, unsettled requests, uncertain DDL ownership or unacknowledged cleanup requires HOLD with the target and artifacts retained. Goal text restoration, when performed, must occur through the real API inside the original work budget, never as a late cleanup write.
