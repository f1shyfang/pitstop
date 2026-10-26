# Creative Brand snapshot source review

Date: 26 October 2026 UTC. Independent reviewer: `/root/creative_review`, Sol medium as dispatched. **Current verdict: SOURCE PASS after the final independent budget-fix re-review below.** Original NEEDS CHANGES findings are preserved as history. No implementation files changed. This review supersedes an unpersisted earlier reported 17-test SOURCE PASS for this bounded consumer checkpoint; it does not supersede unrelated historical binding reviews.

Read the full verified PRD, technical specification, and implementation plan and the cloud/core ledgers. Their SHA-256 values match the cloud ledger: PRD `fa09e2dddd5677c795dd15afe996f883817d60fa086ac3adf439879ee7c30507`, specification `b04d701238ff97305b2711e5416e4321786dad44d20596956d83f6ec4ae491cd`, plan `1cee6aa9e86d49d5f674441c5e6661d5c2c25328d065ec83798b3f1070290250`. The materialized checkout has no `.git`; exact reviewed bytes are identified below, not represented as independently verified commit objects.

## Required changes

1. **P1: saved Brand context never reaches generation.** In `application/generation-jobs.ts:545`, `provider.submit()` receives only the original prompt and scalar options, model, operation and client reference. The canonical input from `infrastructure/generation-access.ts` copies the client prompt unchanged. The saved `references.brand` facts, ordered rules, promotion, pronunciation and product/media context are persisted and revalidated but never used to construct a provider request. `providers/contracts.ts` has no source/context input. Therefore two preparations with different saved kits can produce identical actual provider input; retaining a kit in the output manifest does not establish BK11 consumption. Implement a deterministic, server-owned generation-context projection from the immutable approved snapshot, with authorized usable media passed only through a supported reviewed provider path. A controlled provider test must inspect the actual submitted input and show the old preparation stays immutable while a new preparation uses changed knowledge. Keep unsupported affected capabilities unavailable instead of claiming media use that the provider cannot accept.

2. **P2: required real consumer transaction and retry coverage is absent.** The five focused files pass, but handler tests stub the complete service and Identity transaction; application tests stub access and repository; preparation repository tests create a private minimal PGlite schema; access tests do not execute the positive real Creative-to-Brand capture path. There is no demonstrated real `captureCreativeBrandSnapshot` -> Brand service/media -> preparation persistence rollback test under the supplied AppTx, no stale expected-revision capture integration, or actual membership-loss capture/finalization race coverage. Add meaningful adapter/public-workflow integration tests with the actual Brand capture and consumer persistence, substituting external Billing/provider calls only. Cover rollback, same-key immutable capture/hash, lost Billing response/retry with stable key, definitive failure, expiry before finalization/dispatch, and foreign membership/assets. Native PostgreSQL overlapping-session evidence remains separately required and must not be inferred from PGlite.

3. **P2: revision-zero current kit is rejected as an internal failure.** `infrastructure/brand-consumer.ts:25` accepts positive revisions only, while Brand deliberately returns an empty current kit at revision 0 and the public capture accepts expected revision 0. The generation request schema accepts version `"0"`, then this adapter throws a plain Error, mapped to HTTP 500. Permit the valid empty current-kit revision and retain unknown facts, or establish an explicit reviewed product restriction and typed validation response. Malformed/non-safe revision strings must also return a typed 400 rather than generic 500. Test the real adapter boundary.

## Confirmed safeguards and limits

- New captures require the same-workspace current-kit reference and actual Identity AppTx/context. `withWorkspaceSnapshot` opens repeatable read before authorization; Brand capture checks isolation and locks current membership. Workspace locking follows the actual shared Identity helper. Capture and durable preparation insertion use the same supplied transaction; Billing is issued after that wrapper returns.
- Preparation lookup precedes capabilities/capture for replay. Request hashes detect changed input. Billing receives `creative-brand-preparation:<preparationId>`; ambiguous thrown responses keep a nonrunnable preparation for reconciliation/retry, while errors explicitly marked definitive are persisted failed. Existing Billing configuration is intentionally unavailable in the default runtime; no actual Billing idempotency implementation is demonstrated.
- Quote finalization copies the persisted preparation JSON/hash/version rather than recapturing. Quote-to-job and output manifest retain the Brand DTO. Finalization and first dispatch revalidate promotion and usable media. Current snapshots are UTC fallback, so current UTC day comparison is consistent. Unrelated newer Brand revisions do not invalidate the old snapshot. Repeated asset associations are deduplicated by ID/version; conflicting versions fail.
- Schema `creative_quotes.brand_preparation_id` is intentionally nullable for non-Brand legacy quotes, with same-workspace composite FK and uniqueness for nonnull preparation IDs. Drizzle preparation identity/hash fields are NOT NULL. Current checked-out canonical SQL has no new preparation table/quote column yet; the new integration-owner migration was assigned separately and is not reviewed/applied here. No SQL identity CHECK, generated metadata, old-to-new migration or NULL-bypass acceptance is claimed from a hand-written fixture.
- Default runtime preserves unavailable generation capability, unconfigured Billing and generated-output quota. It has not been enabled or declared accepted. No native PostgreSQL, browser, real storage/upload/probe, paid provider, deployment or production migration was performed.

## Verification

Ran actual Vitest against the reviewed source:

```sh
pnpm --filter @repo/web exec vitest run src/modules/creative/application/generation-jobs.test.ts src/modules/creative/infrastructure/generation-access.test.ts src/modules/creative/infrastructure/generation-recovery.test.ts src/modules/creative/infrastructure/brand-preparation-repository.test.ts src/modules/creative/presentation/generation-handlers.test.ts --no-file-parallelism
```

Result: **5 files passed; 17 tests passed; 0 skipped; 16.20 seconds**, Vitest 4.1.12. These include PGlite execution, repository transitions and controlled adapters; this is not native PostgreSQL or full consumer acceptance. No test failure is concealed by the source verdict.

## Exact bounded reviewed-byte manifest

Any implementation edit invalidates the corresponding row and requires fresh independent re-review. Auxiliary dependencies are included to identify the actual inspected transaction/capture/runtime boundary; they are not assigned to the Creative author.

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/creative/application/generation-jobs.ts` | `93bdc8925355bc9351c3db88910f4a98bbe7f12b0317cc19f9e5b39c1b53e5da` |
| `apps/web/src/modules/creative/application/generation-jobs.test.ts` | `5bed7f4af0af996984fc815658114434b7d3e9af23ca77a845fff38ff4603c1c` |
| `apps/web/src/modules/creative/domain/contracts.ts` | `a9154ce741df78439d72d67f758de2258cf3a8e2cc7ade6b484f6ae6e377e8e1` |
| `apps/web/src/modules/creative/infrastructure/generation-access.ts` | `67f6df89b60febe8484430cb61b5f02406f95fb53b39c60922af0a54eab647ac` |
| `apps/web/src/modules/creative/infrastructure/generation-access.test.ts` | `acffa6d6b6271a1aa76663dc43d070c649869169213cf4a7302770470980cef1` |
| `apps/web/src/modules/creative/infrastructure/generation-recovery.test.ts` | `87be1ea7ac66313cdc2e7deebb66dab3d50a3ec89ce7f90a58de0c1b1f97892a` |
| `apps/web/src/modules/creative/infrastructure/postgres-generation-repository.ts` | `38bb449e30e01f211efa259ead67f560185f5df4e815786e16120b8e9c5ca90c` |
| `apps/web/src/modules/creative/infrastructure/schema.ts` | `0773363190731ce8bbd3a9baf07e6175bf0371b0958e4893d0a6fd6ac21f221a` |
| `apps/web/src/modules/creative/infrastructure/shared-identity.ts` | `3ec45927eb3cb7dc6d49a7a8e92fd513198f7b5256e35e2fe354b6d45e543aa4` |
| `apps/web/src/modules/creative/infrastructure/brand-consumer.ts` | `adbb341d99e03a65ad8355f8ed82d5357cbbbd1d3e11e80b154ac7d16ec1fff5` |
| `apps/web/src/modules/creative/infrastructure/brand-preparation-repository.test.ts` | `dc05fda6c382748a1e38b42ed76583eaaee313ba9c2422a81f1cd9fddd19d68d` |
| `apps/web/src/modules/creative/presentation/generation-handlers.ts` | `b60a7920ebd1c8a28d0f6a5147c61a2de0c2c428120e778f68c8989e441b9190` |
| `apps/web/src/modules/creative/presentation/generation-handlers.test.ts` | `5bdaaafad3b7a8c51f7b2b239c6358908bd5621b6700a7a09008f5cbef5637bc` |
| `apps/web/src/modules/creative/infrastructure/providers/contracts.ts` | `8760e6fe13030277f5ada7ec22f1d7867981f277d05322a904bd99ff50bf6f21` |
| `apps/web/src/modules/creative/infrastructure/runtime.ts` | `0250db0a7120849c3fe435a82e0476a0f2e6b826a78c45f1ce568f0cbb65e915` |
| `apps/web/src/modules/brand/application/brand-consumer-snapshot.ts` | `98e037e6bf69137309aba715f6f9c2ac408a879a4cd4323414f50d63d8ea0494` |
| `apps/web/src/lib/auth/workspace.ts` | `6820bf0c6634e6f56f8c202a71a9114f2f490394f36a2c16e4a40b9d55863771` |
| `docs/slowlane/domains/brand/cloud-implementation-ledger.md` | `7015ce186ce4c5aa4382e6a9d2ec543ed70898910659fc54b6ff98e41890d377` |
| `docs/slowlane/domains/brand/core-hardening-evidence.md` | `cb09bbb2fc8c91f52132fe06cb8eaa5e990a3a477509baa784b80009ed782108` |

## Fresh independent Creative fix review — NEEDS CHANGES

The original three findings are resolved at the source level. The real runner now projects the immutable saved Brand DTO into `ProviderSubmitInput.brandContext`, and Replicate serializes that projection alongside the user prompt as explicitly labelled factual JSON data. Its HTTP-boundary test inspects the actual body. The projection keeps facts/provenance source labels, selected-mode products/service, ordered rules, effective promotion and confirmed pronunciation. No extracted value becomes a tool call or application instruction. Revision zero is accepted and malformed/noncanonical/unsafe revisions raise typed validation errors.

The new PGlite integration imports actual Brand capture/service/repositories and Creative access/preparation persistence against canonical migrations including 0013. It demonstrates atomic rollback, empty-kit capture, same-key immutable capture/hash after a later edit, new-key/new-revision context, stale revision conflict, stable Billing key after a lost response, and membership removal blocking finalization. SQL migration/metadata review is assigned separately; these tests are not native overlapping PostgreSQL sessions. Existing repository/schema/Identity adapter hashes remain unchanged from the original review; their confirmed safeguards still apply.

A captured Brand kit with usable media now fails closed with typed unavailable before preparation/Billing because the adapter has no reviewed media materialization path. This preserves the explicit BK11 media / Step 2 blocker. Default runtime remains unavailable for missing actual Billing/output quota/provider acceptance. Text projection is now actual consumer input, not provenance-only acceptance.

**New P2 — preflight assembled provider-input bounds before quoting.** `replicate-provider.ts` checks the assembled prompt at 30,000 characters, then `isSafeOptions()` applies the old 8,000-character scalar string ceiling to that same prompt and the 16 KiB aggregate JSON ceiling. Valid Brand text plus a valid original prompt can therefore persist, be quoted/approved and reserve credits before failing deterministically as `INVALID_PROVIDER_INPUT`. Independently reproduced by importing the actual provider with a controlled fetch, a 4,000-character original prompt and one permitted 4,000-character Brand fact: result `failed/INVALID_PROVIDER_INPUT`, controlled fetch calls 0. The assembled text is below the new advertised 30,000-character guard but above the old generic scalar guard. Larger valid Brand kits also exceed the provider's intended maximum; silently truncating them is not acceptable.

Required correction: reconcile prompt-specific and scalar/aggregate limits, preflight the exact assembled supported-provider input before durable preparation and external Billing, and return a typed safe validation/unavailable result for genuinely unsupported input without truncating or recapturing. Include boundary tests that show the 4,000+4,000 example either succeeds within the declared supported bound or is rejected before Billing/preparation, plus over-limit input never becomes a runnable job. Preserve the original prompt and immutable captured hash.

Independent verification on the exact final manifest below:

```sh
pnpm --filter @repo/web exec vitest run src/modules/creative/application/generation-jobs.test.ts src/modules/creative/infrastructure/brand-consumer.test.ts src/modules/creative/infrastructure/brand-preparation.integration.test.ts src/modules/creative/infrastructure/generation-access.test.ts src/modules/creative/infrastructure/brand-preparation-repository.test.ts src/modules/creative/infrastructure/providers/replicate-provider.test.ts src/modules/creative/infrastructure/generation-recovery.test.ts src/modules/creative/presentation/generation-handlers.test.ts --no-file-parallelism
pnpm --filter @repo/web exec tsc --noEmit --pretty false
```

Actual result: **8 files passed; 36 tests passed; 0 skipped; 25.29 seconds**, Vitest 4.1.12. TypeScript passed with no diagnostics. The actual provider reproduction used `node --import tsx --input-type=module` and a controlled fetch; no paid service/network call occurred. A preliminary `tsx` CLI attempt was blocked by an IPC socket permission before importing the provider; the direct Node import succeeded and produced the result above.

### Fresh frozen full consumer manifest

Includes the original bounded consumer files plus all added projection/provider/adapter integration files and author evidence. Any subsequent edit requires a fresh exact-byte review. Earlier hash rows remain historical evidence only.

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/creative/application/generation-jobs.ts` | `28d59b775be9785881baccaf2685074f16de603198a138321705f63c6318cbf7` |
| `apps/web/src/modules/creative/application/generation-jobs.test.ts` | `e8dddbb6b7593d9a9b424dbcd30406d382145820d32c17ea2b36a935ee9bc756` |
| `apps/web/src/modules/creative/domain/contracts.ts` | `a9154ce741df78439d72d67f758de2258cf3a8e2cc7ade6b484f6ae6e377e8e1` |
| `apps/web/src/modules/creative/infrastructure/generation-access.ts` | `67f6df89b60febe8484430cb61b5f02406f95fb53b39c60922af0a54eab647ac` |
| `apps/web/src/modules/creative/infrastructure/generation-access.test.ts` | `acffa6d6b6271a1aa76663dc43d070c649869169213cf4a7302770470980cef1` |
| `apps/web/src/modules/creative/infrastructure/generation-recovery.test.ts` | `87be1ea7ac66313cdc2e7deebb66dab3d50a3ec89ce7f90a58de0c1b1f97892a` |
| `apps/web/src/modules/creative/infrastructure/postgres-generation-repository.ts` | `38bb449e30e01f211efa259ead67f560185f5df4e815786e16120b8e9c5ca90c` |
| `apps/web/src/modules/creative/infrastructure/schema.ts` | `0773363190731ce8bbd3a9baf07e6175bf0371b0958e4893d0a6fd6ac21f221a` |
| `apps/web/src/modules/creative/infrastructure/shared-identity.ts` | `3ec45927eb3cb7dc6d49a7a8e92fd513198f7b5256e35e2fe354b6d45e543aa4` |
| `apps/web/src/modules/creative/infrastructure/brand-consumer.ts` | `46a57f5beeae043b08c23694b8cec1b8bb7335fb2f7d0ce6ef02e47ed6ea4430` |
| `apps/web/src/modules/creative/infrastructure/brand-preparation-repository.test.ts` | `47aaa71fe6c943631cecfbdee78a464cec8dcc7be76855485f4dc3a53b237013` |
| `apps/web/src/modules/creative/presentation/generation-handlers.ts` | `b60a7920ebd1c8a28d0f6a5147c61a2de0c2c428120e778f68c8989e441b9190` |
| `apps/web/src/modules/creative/presentation/generation-handlers.test.ts` | `5bdaaafad3b7a8c51f7b2b239c6358908bd5621b6700a7a09008f5cbef5637bc` |
| `apps/web/src/modules/creative/infrastructure/providers/contracts.ts` | `3f7d5b86e437a5462b7a62ed8ca4c0950e13142590755aafc011bb56b8fc91e2` |
| `apps/web/src/modules/creative/infrastructure/runtime.ts` | `0250db0a7120849c3fe435a82e0476a0f2e6b826a78c45f1ce568f0cbb65e915` |
| `apps/web/src/modules/brand/application/brand-consumer-snapshot.ts` | `98e037e6bf69137309aba715f6f9c2ac408a879a4cd4323414f50d63d8ea0494` |
| `apps/web/src/lib/auth/workspace.ts` | `6820bf0c6634e6f56f8c202a71a9114f2f490394f36a2c16e4a40b9d55863771` |
| `docs/slowlane/domains/brand/cloud-implementation-ledger.md` | `7015ce186ce4c5aa4382e6a9d2ec543ed70898910659fc54b6ff98e41890d377` |
| `docs/slowlane/domains/brand/core-hardening-evidence.md` | `cb09bbb2fc8c91f52132fe06cb8eaa5e990a3a477509baa784b80009ed782108` |
| `apps/web/src/modules/creative/infrastructure/brand-consumer.test.ts` | `db8f01446a3ed8c937ff7118e8c4eb45f8b245c91ce50b8dd390b912cbe7e630` |
| `apps/web/src/modules/creative/infrastructure/brand-preparation.integration.test.ts` | `e850f1a3d521e4de09eb1c6e3b0715325a6469a49b4952bfed1c7b83548228ad` |
| `apps/web/src/modules/creative/infrastructure/providers/brand-context.ts` | `11022e68e065c67b7c871dc99cb71084a43609a187f3fc1712624a56dd22c22e` |
| `apps/web/src/modules/creative/infrastructure/providers/replicate-provider.ts` | `06191021f9da041c317245c45ed63463d6e709f159b03734b35959a8176cd06f` |
| `apps/web/src/modules/creative/infrastructure/providers/replicate-provider.test.ts` | `13b9f90b0047d05f0b1bccf1690ff2a1e3146aa99e6b7ed0c0e9d621b459de16` |
| `docs/slowlane/domains/brand/creative-consumer-evidence.md` | `d19b6fc8a471a498648a3906aaef68bdf61ab7b55ed139986fb3fb883c8366a7` |

## Final independent budget-fix re-review — SOURCE PASS

Independently checked the frozen budget fix and actual five updated hashes against the coordinator's supplied manifest. The shared `brandProviderInputFits()` uses the same 8,000-character string and 16 KiB JSON limits as the actual Replicate provider. It assembles the same immutable text context and uses an 80-character reserved prompt-field name to conservatively cover configured prompt-field length. The provider now uses the shared string/JSON constants, removing the contradictory 30,000-character prompt guard. The Creative application checks the captured projection and canonical prompt/options immediately after real capture and before durable preparation or external Billing. Oversized context returns typed provider-unavailable without truncating, mutating saved Brand data, changing snapshot identity, or creating runnable work. The check applies only to Brand requests; unrelated flows retain their existing behavior.

The meaningful new application test proves oversized valid context is rejected before preparation/Billing. Independent direct Node import additionally exercised the actual shared helper and actual Replicate adapter with a controlled fetch: assembled lengths 7,999 and 8,000 are accepted, 8,001 is rejected, and the original valid 4,000+4,000 reproduction now fails preflight. All boundary assertions passed, with only two controlled local fetch calls and no paid/network submission.

The original three findings and subsequent provider-budget P2 are resolved within this bounded source checkpoint. **SOURCE PASS applies to the complete current consumer manifest below, not only the five budget-fix files.** The earlier capture, durable preparation, immutable replay/hash, fresh authorization, promotion/media revalidation, lost-response handling, actual text-provider projection, output provenance, and duplicate-asset safeguards remain as reviewed. No implementation source was edited by this reviewer.

Independent verification on these exact bytes: repeated the eight-file Vitest command in the fresh review above: **8 files passed; 37 tests passed; 0 skipped; 19.46 seconds**, Vitest 4.1.12. Repeated `pnpm --filter @repo/web exec tsc --noEmit --pretty false`: passed with no diagnostics.

### Remaining acceptance limits

Usable Brand media still returns unavailable before preparation/Billing because no reviewed provider materialization path exists; this remains a BK11 media/Step 2 blocker. Kits/prompts exceeding the supported provider input budget similarly return unavailable without truncation. The default runtime remains unavailable while actual Billing, generated-output quota and provider configuration/acceptance are absent. Controlled text-provider consumption is demonstrated; no actual paid provider, real storage/upload/probe, signed-in browser journey, native PostgreSQL concurrency, production scheduling, production migration, full delivery step, or full release is accepted by this source pass. Canonical SQL/metadata is separately reviewed by its assigned owner; PGlite use of 0013 is not a native migration/concurrency pass.

### Final frozen full consumer manifest

This is the current source verdict boundary. Historical manifests above remain historical only. Any later edit invalidates its corresponding row and requires a fresh exact-byte review.

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/creative/application/generation-jobs.ts` | `28d59b775be9785881baccaf2685074f16de603198a138321705f63c6318cbf7` |
| `apps/web/src/modules/creative/application/generation-jobs.test.ts` | `401c3cb66e3fa031777ce01f75f625e0a820cfb1169b5ce436bbcc771222c892` |
| `apps/web/src/modules/creative/domain/contracts.ts` | `a9154ce741df78439d72d67f758de2258cf3a8e2cc7ade6b484f6ae6e377e8e1` |
| `apps/web/src/modules/creative/infrastructure/generation-access.ts` | `67f6df89b60febe8484430cb61b5f02406f95fb53b39c60922af0a54eab647ac` |
| `apps/web/src/modules/creative/infrastructure/generation-access.test.ts` | `acffa6d6b6271a1aa76663dc43d070c649869169213cf4a7302770470980cef1` |
| `apps/web/src/modules/creative/infrastructure/generation-recovery.test.ts` | `87be1ea7ac66313cdc2e7deebb66dab3d50a3ec89ce7f90a58de0c1b1f97892a` |
| `apps/web/src/modules/creative/infrastructure/postgres-generation-repository.ts` | `38bb449e30e01f211efa259ead67f560185f5df4e815786e16120b8e9c5ca90c` |
| `apps/web/src/modules/creative/infrastructure/schema.ts` | `0773363190731ce8bbd3a9baf07e6175bf0371b0958e4893d0a6fd6ac21f221a` |
| `apps/web/src/modules/creative/infrastructure/shared-identity.ts` | `3ec45927eb3cb7dc6d49a7a8e92fd513198f7b5256e35e2fe354b6d45e543aa4` |
| `apps/web/src/modules/creative/infrastructure/brand-consumer.ts` | `46a57f5beeae043b08c23694b8cec1b8bb7335fb2f7d0ce6ef02e47ed6ea4430` |
| `apps/web/src/modules/creative/infrastructure/brand-preparation-repository.test.ts` | `47aaa71fe6c943631cecfbdee78a464cec8dcc7be76855485f4dc3a53b237013` |
| `apps/web/src/modules/creative/presentation/generation-handlers.ts` | `b60a7920ebd1c8a28d0f6a5147c61a2de0c2c428120e778f68c8989e441b9190` |
| `apps/web/src/modules/creative/presentation/generation-handlers.test.ts` | `5bdaaafad3b7a8c51f7b2b239c6358908bd5621b6700a7a09008f5cbef5637bc` |
| `apps/web/src/modules/creative/infrastructure/providers/contracts.ts` | `3f7d5b86e437a5462b7a62ed8ca4c0950e13142590755aafc011bb56b8fc91e2` |
| `apps/web/src/modules/creative/infrastructure/runtime.ts` | `0250db0a7120849c3fe435a82e0476a0f2e6b826a78c45f1ce568f0cbb65e915` |
| `apps/web/src/modules/brand/application/brand-consumer-snapshot.ts` | `98e037e6bf69137309aba715f6f9c2ac408a879a4cd4323414f50d63d8ea0494` |
| `apps/web/src/lib/auth/workspace.ts` | `6820bf0c6634e6f56f8c202a71a9114f2f490394f36a2c16e4a40b9d55863771` |
| `docs/slowlane/domains/brand/cloud-implementation-ledger.md` | `7015ce186ce4c5aa4382e6a9d2ec543ed70898910659fc54b6ff98e41890d377` |
| `docs/slowlane/domains/brand/core-hardening-evidence.md` | `cb09bbb2fc8c91f52132fe06cb8eaa5e990a3a477509baa784b80009ed782108` |
| `apps/web/src/modules/creative/infrastructure/brand-consumer.test.ts` | `db8f01446a3ed8c937ff7118e8c4eb45f8b245c91ce50b8dd390b912cbe7e630` |
| `apps/web/src/modules/creative/infrastructure/brand-preparation.integration.test.ts` | `e850f1a3d521e4de09eb1c6e3b0715325a6469a49b4952bfed1c7b83548228ad` |
| `apps/web/src/modules/creative/infrastructure/providers/brand-context.ts` | `11022e68e065c67b7c871dc99cb71084a43609a187f3fc1712624a56dd22c22e` |
| `apps/web/src/modules/creative/infrastructure/providers/replicate-provider.ts` | `06191021f9da041c317245c45ed63463d6e709f159b03734b35959a8176cd06f` |
| `apps/web/src/modules/creative/infrastructure/providers/replicate-provider.test.ts` | `13b9f90b0047d05f0b1bccf1690ff2a1e3146aa99e6b7ed0c0e9d621b459de16` |
| `docs/slowlane/domains/brand/creative-consumer-evidence.md` | `48053d141db988b14a65f32ef34a4262f22a6b93051923f7ac1a70b3d9f75582` |

## Final independent media-completeness refinement re-review — SOURCE PASS

The prior final source pass is superseded by this exact-byte re-review because the author changed two implementation/test files and its evidence record after the earlier freeze. Actual SHA-256 values match the new coordinator freeze: generation jobs `ccf9553216d6cdb01dad4d2e7f432d24b6b3c91ab46799f83b748936559dfc55`, test `c883be788cf60e5cf21cbab547f872adbfaceecd176620cd3fc36aa8c8054b88`, evidence `ca4f7bc1d1bd20f74624760ceb094529558009d26a50f87554e871c74d1b5d38`. The other 22 rows exactly match the previous full consumer manifest.

The refinement rejects a missing, malformed or unavailable Brand media snapshot before preparation/Billing using typed provider-unavailable. It does not turn unavailable media into a fabricated complete view or silently discard assets. Complete snapshots with zero usable assets retain the text-only path, exercised by the real capture/PGlite integration. Snapshots with usable assets remain explicitly unavailable because the provider has no reviewed materialization path. If media completeness cannot be established, this request is truthfully unavailable; this is a capability limitation, not acceptance of the full Step 1/2 exit or release. Existing frozen preparation replay still preserves the same snapshot/hash rather than recapturing current knowledge, and finalization/dispatch continue to reject unusable stored context.

The new regression confirms an unavailable media view creates no preparation; Billing occurs only after successful preparation, so this failure cannot be priced or enqueued by the handler. Budget preflight, actual factual text projection, current-kit revision validation, same-transaction capture/persistence, immutable replay and output context safeguards remain unchanged and passed review. No additional source findings remain in this bounded current consumer slice.

Independent actual verification: the same eight-file Vitest command above passed **8 files, 38 tests, 0 skipped, 20.33 seconds**, Vitest 4.1.12. `pnpm --filter @repo/web exec tsc --noEmit --pretty false` passed with no diagnostics. No implementation files were edited by this reviewer. All remaining live provider, Brand media materialization, storage, native PostgreSQL concurrency, browser, deployment and full-release limits described above continue to apply.

### Latest authoritative frozen full consumer manifest

This 25-file manifest is the sole current SOURCE PASS boundary; preceding manifests are historical. Any new source drift requires another independent review before integration.

| File | SHA-256 |
|---|---|
| `apps/web/src/modules/creative/application/generation-jobs.ts` | `ccf9553216d6cdb01dad4d2e7f432d24b6b3c91ab46799f83b748936559dfc55` |
| `apps/web/src/modules/creative/application/generation-jobs.test.ts` | `c883be788cf60e5cf21cbab547f872adbfaceecd176620cd3fc36aa8c8054b88` |
| `apps/web/src/modules/creative/domain/contracts.ts` | `a9154ce741df78439d72d67f758de2258cf3a8e2cc7ade6b484f6ae6e377e8e1` |
| `apps/web/src/modules/creative/infrastructure/generation-access.ts` | `67f6df89b60febe8484430cb61b5f02406f95fb53b39c60922af0a54eab647ac` |
| `apps/web/src/modules/creative/infrastructure/generation-access.test.ts` | `acffa6d6b6271a1aa76663dc43d070c649869169213cf4a7302770470980cef1` |
| `apps/web/src/modules/creative/infrastructure/generation-recovery.test.ts` | `87be1ea7ac66313cdc2e7deebb66dab3d50a3ec89ce7f90a58de0c1b1f97892a` |
| `apps/web/src/modules/creative/infrastructure/postgres-generation-repository.ts` | `38bb449e30e01f211efa259ead67f560185f5df4e815786e16120b8e9c5ca90c` |
| `apps/web/src/modules/creative/infrastructure/schema.ts` | `0773363190731ce8bbd3a9baf07e6175bf0371b0958e4893d0a6fd6ac21f221a` |
| `apps/web/src/modules/creative/infrastructure/shared-identity.ts` | `3ec45927eb3cb7dc6d49a7a8e92fd513198f7b5256e35e2fe354b6d45e543aa4` |
| `apps/web/src/modules/creative/infrastructure/brand-consumer.ts` | `46a57f5beeae043b08c23694b8cec1b8bb7335fb2f7d0ce6ef02e47ed6ea4430` |
| `apps/web/src/modules/creative/infrastructure/brand-preparation-repository.test.ts` | `47aaa71fe6c943631cecfbdee78a464cec8dcc7be76855485f4dc3a53b237013` |
| `apps/web/src/modules/creative/presentation/generation-handlers.ts` | `b60a7920ebd1c8a28d0f6a5147c61a2de0c2c428120e778f68c8989e441b9190` |
| `apps/web/src/modules/creative/presentation/generation-handlers.test.ts` | `5bdaaafad3b7a8c51f7b2b239c6358908bd5621b6700a7a09008f5cbef5637bc` |
| `apps/web/src/modules/creative/infrastructure/providers/contracts.ts` | `3f7d5b86e437a5462b7a62ed8ca4c0950e13142590755aafc011bb56b8fc91e2` |
| `apps/web/src/modules/creative/infrastructure/runtime.ts` | `0250db0a7120849c3fe435a82e0476a0f2e6b826a78c45f1ce568f0cbb65e915` |
| `apps/web/src/modules/brand/application/brand-consumer-snapshot.ts` | `98e037e6bf69137309aba715f6f9c2ac408a879a4cd4323414f50d63d8ea0494` |
| `apps/web/src/lib/auth/workspace.ts` | `6820bf0c6634e6f56f8c202a71a9114f2f490394f36a2c16e4a40b9d55863771` |
| `docs/slowlane/domains/brand/cloud-implementation-ledger.md` | `7015ce186ce4c5aa4382e6a9d2ec543ed70898910659fc54b6ff98e41890d377` |
| `docs/slowlane/domains/brand/core-hardening-evidence.md` | `cb09bbb2fc8c91f52132fe06cb8eaa5e990a3a477509baa784b80009ed782108` |
| `apps/web/src/modules/creative/infrastructure/brand-consumer.test.ts` | `db8f01446a3ed8c937ff7118e8c4eb45f8b245c91ce50b8dd390b912cbe7e630` |
| `apps/web/src/modules/creative/infrastructure/brand-preparation.integration.test.ts` | `e850f1a3d521e4de09eb1c6e3b0715325a6469a49b4952bfed1c7b83548228ad` |
| `apps/web/src/modules/creative/infrastructure/providers/brand-context.ts` | `11022e68e065c67b7c871dc99cb71084a43609a187f3fc1712624a56dd22c22e` |
| `apps/web/src/modules/creative/infrastructure/providers/replicate-provider.ts` | `06191021f9da041c317245c45ed63463d6e709f159b03734b35959a8176cd06f` |
| `apps/web/src/modules/creative/infrastructure/providers/replicate-provider.test.ts` | `13b9f90b0047d05f0b1bccf1690ff2a1e3146aa99e6b7ed0c0e9d621b459de16` |
| `docs/slowlane/domains/brand/creative-consumer-evidence.md` | `ca4f7bc1d1bd20f74624760ceb094529558009d26a50f87554e871c74d1b5d38` |
