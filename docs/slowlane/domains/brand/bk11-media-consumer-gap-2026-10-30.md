# BK11 media consumer gap — pinned source evidence

Date: 30 October 2026 UTC  
Repository: `f1shyfang/fastlane-proj`  
Frozen source head: `29f6ce1fa98a855ad3ab27d4a186d796c15ac4d1`

## Finding

BK11 capture and durable consumer snapshots are present. They already carry ordered, ready Brand media references into a versioned snapshot and revalidate those references before Creative dispatch. The remaining gap is converting those authorized references into a provider's operation-specific media input. The current generation application rejects any media-bearing Brand snapshot before writing a preparation or requesting Billing. The Replicate adapter accepts only a configured prompt and whitelisted scalar options. No approved image, video, or audio input schema or worker-only private materializer exists at the pinned source.

No code outside this note was changed. No tests were run, no provider was called, and no external media operation was performed. Existing test assertions below are source evidence, not execution evidence.

## Implemented in source

- Brand `captureBrandSnapshot` requires the supplied authorized Identity transaction to be repeatable-read/serializable and rechecks membership in it. It reads every media page, inspects assets in batches of at most 50, rejects incomplete or mismatched inspections, and includes only ready same-workspace references. Product photos are ordered, the first usable photo is marked main, and product demo and pronunciation references are included. The canonical hash includes the effective media descriptor and excludes volatile capture time.
- Planning calls Brand capture through its real adapter and stores the complete V2 snapshot, hash, and knowledge revision with the request/attempt. Existing records are not rewritten when Brand changes.
- Creative calls the same capture contract through generation access. Its durable preparation, quote, approved job input snapshot, and result manifest retain the captured context. Before the first submit, Creative rechecks membership, captured promotion expiry, and the captured Brand asset IDs/versions against ready Creative media.
- The generation application rejects incomplete Brand media context and any nonempty Brand asset list before durable preparation and Billing. Text-only Brand context can use the current configured prompt path.

This proves snapshot capture, persistence, and readiness fencing in source. It does not prove provider media consumption or BK11 media acceptance.

## Checked-in test coverage (not executed for this note)

| Test source | Existing assertions relevant to this gap |
|---|---|
| `apps/web/src/modules/brand/application/brand-consumer-snapshot.test.ts` | Reads all association pages and inspects in batches of 50; explicit unavailable completeness; first ready ordered product photo as main; product demo references; content-hash behavior. |
| `apps/web/src/modules/planning/infrastructure/brand-consumer.integration.test.ts` | Real Brand capture through Planning persistence; old stored snapshot remains immutable after later Brand edits; new request receives the new revision. Media fixture is empty. |
| `apps/web/src/modules/creative/application/generation-jobs.test.ts` | Nonempty captured Brand media and incomplete media context each reject before `getOrCreateBrandPreparation`. |
| `apps/web/src/modules/creative/infrastructure/brand-preparation.integration.test.ts` | Actual Brand capture with a ready attached photo returns `GenerationUnavailableError`; no preparation row is created and the Billing quote stub is not called for that request. |
| `apps/web/src/modules/creative/infrastructure/generation-access.test.ts` | Revalidates ready captured Brand asset IDs/versions before dispatch; later rejected status returns false; equal duplicate references are checked once and conflicting versions fail. |

## Blocking contracts

1. **Authorized private materialization (Creative).** A worker-only operation must resolve captured same-workspace asset IDs/versions to bounded provider-consumable bytes or short-lived access, rechecking membership, readiness, and revocation at point of use. Define expiry, limits, cleanup, and failure behavior. Persist only stable IDs/versions; never persist or log signed URLs or private object keys.
2. **Reviewed provider input schema (provider owner).** For each enabled immutable model version and operation, document accepted media fields, cardinality/order, media type constraints, and whether it accepts bytes, URLs, or another supported form. No image/video schema is pinned here. Do not infer field names, model versions, price, or request shapes.
3. **Controlled dispatch and output evidence (Creative/provider owners).** Test real consumer → materializer → provider adapter wiring with controlled transport and no paid call. Prove ordered references map only to declared input fields; unauthorized, revoked, expired, wrong-type, oversized, and incomplete references stop before submit; snapshots remain immutable; output manifests retain captured Brand identity; failures follow current quota/Billing reconciliation. Actual provider acceptance remains a separate gate.

Keep the current pre-preparation/pre-Billing rejection until these contracts exist. Do not add a generic media property or schema seam without a consuming verified adapter path. After the contracts are source-backed, the owner of `apps/web/src/modules/creative/application/generation-jobs.ts` can replace the guard only after Creative's real materializer and provider adapter consume captured references. Preserve capability, authorization, revalidation, quota, Billing, and immutable persistence ordering.

## BK11 handoff

Brand technical specification §8 requires complete immutable snapshots without signed URLs, atomic consumer persistence, pre-dispatch reauthorization/revalidation, and retained output context. Implementation plan §1.5 assigns text capture/persistence to Brand, Planning, and Creative; §2.4 separately requires media-bearing snapshots to reach both consumers and usable references to generation. At this source head, text consumer wiring is implemented. Media capture and reference persistence are also present, but Creative media dispatch remains deliberately unavailable. BK11 media, the Step 2 media-consumer exit, and full Brand acceptance remain blocked pending the three contracts and controlled dispatch tests.

## Source manifest

The GitHub blob SHA identifies exact file contents at the frozen head.

| Path | Git blob SHA |
|---|---|
| `docs/slowlane/domains/brand/brand-kit-prd.md` | `aa0f2ead4a0761c536e4222c2a4bcccf4c0a378e` |
| `docs/slowlane/domains/brand/brand-kit-tech-spec.md` | `802d098e3f45ec86997b2f024007828223ea9241` |
| `docs/slowlane/domains/brand/brand-kit-implementation-plan.md` | `1da956ca7ec1f53fcb26bfb578a5c77ca0827ff2` |
| `docs/slowlane/shared-contracts.md` | `ff2cc60f2e8804dfbfe4176b24d7378e3dae0a34` |
| `docs/slowlane/ui-ownership.md` | `06304896c0ab348ed4f305471357227f8c13b6cb` |
| `docs/slowlane/recovery/environment-and-ownership.md` | `22b658585290d3a45b44b77152ff1316b203b8b4` |
| `apps/web/AGENTS.md` | `af3b7c84114bafeee578bf1adff2ef74af2cc6a2` |
| `apps/web/src/modules/brand/application/brand-consumer-snapshot.ts` | `b6ab526e04f4e5d25ea49e8485e94c56f958d611` |
| `apps/web/src/modules/brand/application/brand-consumer-snapshot.test.ts` | `f8ff850d12295d9aad9fbfde178bfc43b5467d80` |
| `apps/web/src/modules/brand/domain/consumer-snapshot.ts` | `2b1b92e06e0094652660cf43870d44dc411e4fd6` |
| `apps/web/src/modules/creative/application/generation-jobs.ts` | `448cab93ea5c7754559d44e682980a3cd2379f00` |
| `apps/web/src/modules/creative/application/generation-jobs.test.ts` | `d78260cf915d7ae22f313748a7998854c4fb2694` |
| `apps/web/src/modules/creative/infrastructure/brand-consumer.ts` | `cd9cba5821aa82e81c764071871e347e74b226b3` |
| `apps/web/src/modules/creative/infrastructure/generation-access.ts` | `66c976eaadebabfcc2d966e99668811261c4f921` |
| `apps/web/src/modules/creative/infrastructure/generation-access.test.ts` | `2c62185276112f9a8d8895b1c19f03daa5b51dbe` |
| `apps/web/src/modules/creative/infrastructure/brand-preparation.integration.test.ts` | `8717d9d4e87339539fa8875e838aa69775dc2009` |
| `apps/web/src/modules/creative/infrastructure/providers/contracts.ts` | `28bef4e1dfa4c07a5ac9e821cce2327983bc1d35` |
| `apps/web/src/modules/creative/infrastructure/providers/brand-context.ts` | `a6daca8c6f40c6292ec72d05e697cfef1c15646c` |
| `apps/web/src/modules/creative/infrastructure/providers/replicate-provider.ts` | `9f8bd4b006bd008aa00e1e39fe7230751818bf6d` |
| `apps/web/src/modules/creative/infrastructure/postgres-generation-repository.ts` | `886ecce88efe7b49537c68735905b6e7e587b926` |
| `apps/web/src/modules/planning/application/brand-snapshot.ts` | `f327f4e67a3f570a5fc9acb62f1404dae79d18b3` |
| `apps/web/src/modules/planning/infrastructure/brand-snapshot-runtime.ts` | `941e4a467747a8836f7b546af5b04cef2b9558e9` |
| `apps/web/src/modules/planning/infrastructure/postgres-relay-store.ts` | `9b43071019088ca25e4c66b0d49f7f0e80868f5a` |
| `apps/web/src/modules/planning/infrastructure/brand-consumer.integration.test.ts` | `900ef66f387bbd5266cd3ba876bd319e449ecfcd` |
