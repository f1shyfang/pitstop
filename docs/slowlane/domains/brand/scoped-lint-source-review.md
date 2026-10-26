# Scoped style and type cleanup — independent source review

Date: 26 October 2026 UTC. Reviewer: `/root/creative_review`, independent Sol medium as dispatched. **SOURCE PASS for the exact 43-file cleanup manifest below.** No implementation source was edited by this reviewer. This supplements the previous semantic reviews; it does not erase their history or extend their acceptance scope.

## Authoritative comparison and findings

Independently fetched all 43 preimage files through the GitHub connector from `f1shyfang/fastlane-proj` at published commit `e7bc5b87474c675ab804e46bb521372580024628` (coordinator tree `cfb93317b25b7885405984d9ea824a04fa382026`). Every fetched UTF-8 byte stream matched its recorded `before_sha256` in `/workspace/scratch/1d65b2d3179d/scoped-lint-evidence.json`; all 43 current local byte streams matched its `after_sha256`, including a final check after test execution. The previously missing pre-format byte copies are therefore independently recovered from a real immutable commit rather than inferred from the formatter's behavior.

- All 42 TypeScript/JavaScript files have equivalent TypeScript-emitted JavaScript ASTs after ignoring trivia, named-import order, repeated declarations of imports from the same module, and module-declaration order. This comparison preserves statement order, identifiers/literal values, calls, operators, branches and function bodies. There are no remaining runtime AST mismatches.
- A separate original-TypeScript AST body comparison found no body/type changes after removing exactly two new annotations on the two `let issued` declarations in `creative/presentation/generation-handlers.ts`: `Awaited<ReturnType<typeof dependencies.service.issueQuote>>`. Both annotations describe the actual awaited service return type and erase at runtime; they do not add an initializer, change any assignment, or alter success/error handling.
- Import/export reordering was inspected separately rather than declared harmless by the normalized AST check alone. Runtime binding names, aliases and module identities are unchanged. The two existing generation-service import declarations in the handlers were combined. Explicit side-effect `server-only` imports remain present and first where used. Test mock calls and fixture initialization remain in the same statement order; no mock was moved across a body statement.
- The schema barrel's export order changed to module-name order; the same 12 domain schema modules are still exported. These modules declare schema builders and lazy foreign-key references; no eager lookup/registration of another module's exported table was added or moved. The Brand-to-Identity schema reference is deferred. The Creative imports reordered around model/data/provider helpers retain pure declarations/constants; Brand runtime composition remains lazy, so no DB client, service registration or provider invocation is introduced by the new import order. Provider artifact/context helpers also initialize only constants/functions. No side-effect-order regression was found, and the actual cross-domain import/integration tests pass.
- `apps/web/drizzle/meta/0013_snapshot.json` was actually parsed on both sides and independently **deep-equal**, including all nested schema/check/index content. Its `id` remains `d7ac505c-994c-4b4b-9c9d-5f050c23e029`, `prevId` remains `267fe7e1-2ab5-4726-bb8b-7b5ad5179324`, version remains `7`, and dialect remains `postgresql`. Before SHA-256 `4678570dd494e6413dbfdffd05b3622813b76f853a3cc6345a284d5b2775d252`; after `f182d8503a18891229d39e3863254bd087fc0b89117c5fceab58c3b5d719c70a`. This closes the author's earlier unverified deep-equality statement using observed preimage bytes.
- Independently fetched the 13 existing SQL migrations 0000–0012 and metadata snapshots 0000–0002 from the same commit and compared local bytes: **all 16 protected files are byte-identical**. No applied SQL or historical metadata rewrite is part of this cleanup.

No new source finding remains within the scoped cleanup. Earlier Brand core, Creative consumer, Website, admission and schema semantics remain governed by their existing independent reviews and external acceptance blockers.

## Executed verification

Read-only checks on the frozen current bytes:

```sh
node /workspace/scratch/1d65b2d3179d/scoped-lint-review-compare.cjs
pnpm --filter @repo/web exec tsc --noEmit --pretty false
```

The comparison harness verifies both hash maps and compares emitted ASTs/JSON; a separate source AST check verifies the exact two annotations. Source evidence is retained in `scoped-lint-review-before.json`, `scoped-lint-review-comparison.json` and `scoped-lint-review-protected-results.json` in the workspace parent; these are review artifacts, not application files.

Ran `pnpm exec biome check --reporter=json` with exactly the 43 paths from `scoped-lint-files.json`: **0 errors, 64 warnings, 43 unchanged, exit 0**. Warnings remain visible; this is not a warning-free claim.

Ran actual Vitest on the **19 `.test.ts` files in that same path list**, from `apps/web`, with `pnpm exec vitest run <those 19 exact paths> --no-file-parallelism`: **17 files passed, 2 files skipped; 75 tests passed, 11 skipped; 27.33 seconds**, Vitest 4.1.12. The skipped suites are the unavailable native PostgreSQL checks; they are not counted as acceptance. `tsc --noEmit --pretty false` passed with no diagnostics.

The separate Drizzle CLI-only BigInt serialization wrapper and its existing reviewer disposition are outside these 43 files. This cleanup review makes no new application-global serialization change or CLI-generation acceptance claim. No live provider, real storage/upload, native PostgreSQL session, browser journey, migration application, deployment or full-release acceptance was performed or implied.

## Exact 43-file current source boundary

Before hashes were independently checked against the published commit; after hashes identify this cleanup's SOURCE PASS bytes. Any later edit invalidates the affected row and needs a fresh independent review.

| File | Before SHA-256 | Current SHA-256 |
|---|---|---|
| `apps/web/drizzle/meta/0013_snapshot.json` | `4678570dd494e6413dbfdffd05b3622813b76f853a3cc6345a284d5b2775d252` | `f182d8503a18891229d39e3863254bd087fc0b89117c5fceab58c3b5d719c70a` |
| `apps/web/scripts/brand-refresh-runner.mjs` | `895b1595ad12331457182e44a0bd69177b556d960e380e03dbdc0cd18887c25c` | `ff0f44978e322a089d93b80f3e0cf7b26daeae573ef63ca6578bb7a998ee98c9` |
| `apps/web/src/app/api/brand/[workspaceId]/refresh/route.ts` | `29a4a355781141205ca95fe2713ef9988139ba9a663fa58fd37e4a992d2a7844` | `866ebf45fa7eb4c9fa4d279022a062d3443dc9beb167bb2b416f6c75555f4bb6` |
| `apps/web/src/app/api/internal/brand/refresh-jobs/route.test.ts` | `49523c175fb8d9190562b401653658e0fff31ab78d180d09fabeec8087fca7a1` | `a741f2301d4ee646a32ee6e0b7920fb15d0b1bf644c2a2c5353d6aadc8b54181` |
| `apps/web/src/lib/api/route.test.ts` | `4070270250364dc5e0ab402069ad65b245cc02a722a6b97694b43ab5a78d3464` | `5d875cc3813d94667162515b7f4b027c06c52485790dd57ad294005e96dbf9b3` |
| `apps/web/src/lib/api/route.ts` | `e65affaae2d085f569cb5a039fadf2494841422ada7c4bcdafe8892793b99b1a` | `ad1c2acc632458c15ee0f458c1ad31f197bbe8fff540a0e2e45eee0dc335e4e3` |
| `apps/web/src/lib/db/schema.ts` | `8e13c843514401430ea9b2139c60eb43bcd7ead30022179a717cae4472df7f32` | `5c3965b550449ea5ebb42a9a3d5d58e40acc623de240e2a090923e480ef34c99` |
| `apps/web/src/modules/brand/application/brand-consumer-snapshot.ts` | `98e037e6bf69137309aba715f6f9c2ac408a879a4cd4323414f50d63d8ea0494` | `254e8d8e4f76ac012144279863f3776a6407f36a02086c5d949ff15e5d1a5c1a` |
| `apps/web/src/modules/brand/domain/consumer-snapshot.ts` | `e9701a47012a12d4c4130db2e44a12f45e552e791119300861a40650999539aa` | `e5a6ecc97f42ce07443a03f0df2bba8268eadcf49c545d2bc1aeed14f17c3973` |
| `apps/web/src/modules/brand/domain/model.ts` | `a7ea548b20c3516d1cc0cf5db6eb6d3c0228c30bb85753259075e3f29e6c40df` | `72e57ad47b1b4c19bd8856d4b762262ffde65cb691e31aa51ddea862f0414989` |
| `apps/web/src/modules/brand/domain/refresh-admission.test.ts` | `c6cc936b5af714b7db62712886d43f0ca92fed3e61b10e9394c6ea26c37c07b9` | `1bfc0bfcdada258ddfd40dfdb60c8f9c45033aa68a2e26e5232c5bf554edcd7b` |
| `apps/web/src/modules/brand/domain/refresh-admission.ts` | `3194685d6025b84c9a86b2083594041fc726a2b6aba08e9c1eea6dc3489873ca` | `3c9e042de7850a4177718296cb68d5766935a6973cb1ea636cba21672ed6e413` |
| `apps/web/src/modules/brand/infrastructure/brand-kit-migration.pglite.test.ts` | `35652b9fe379baca5aaae7836f7a98f12b51a73e7890b252bb293034a00cc24c` | `eebf3d00825d7a55021ccd16e2f024a9ee78ebec5c37a0bb01b63e5b2310e763` |
| `apps/web/src/modules/brand/infrastructure/drizzle-brand-repository.test.ts` | `879906cf479ae42315fe0e3c78ee1d364677d54536d33a3013d608d6079c26c6` | `2ef7765849353e94f4a5b763418138373303b03a9d0b919ad2e619d5e97ec317` |
| `apps/web/src/modules/brand/infrastructure/native-postgres-concurrency.test.ts` | `b3a2cbf6f29e0f88130b167101fb70122891ff6461f39e4b6999b9f7992dd674` | `d054d0ae7ba8a8704378e8e39401b0383149174fc2b68678ed43549481ced1c6` |
| `apps/web/src/modules/brand/infrastructure/refresh-jobs.ts` | `2a87e81fce6a4e179eb3326648eb8fb7a42fc7e8422bb2e4e2dab4c88753a5a3` | `0bf9ef13cb7dc9e346f07ce8d34914b4763a2ce151ccf6591a733ca8a598634f` |
| `apps/web/src/modules/brand/infrastructure/schema-parity.test.ts` | `e6d6f3733ae0a5818e4d55b2ac5dcde9b8bae0598f92ac7367d54f0c020b889b` | `efe3ae68b38ee82d54c1366748f1051aecc2f2531cd4125ef89255149204eb18` |
| `apps/web/src/modules/brand/presentation/audit.test.ts` | `2ed7b67f0afaa5f86b0fc41bedeace7eafa3ada9093a16fb7e24bf414eeb591b` | `7a442d13954e14b726416883498e87299de214d5b99c4c6b5c0df2e91791a087` |
| `apps/web/src/modules/brand/presentation/http-route.test.ts` | `0daebaffd3f5b8c3c8141df90f897e9da298a6006a69099bfedb246e38e97503` | `f0af9d63b600fff41cfa0b00f91a02412afac9da831f6fda0cddb91c43f03a92` |
| `apps/web/src/modules/brand/presentation/http.test.ts` | `5ececda3d3ab55052d3623cddb384031c24f9b64dc73917e39ffa37cf8cb60e2` | `3f5c2fb674f8e73c6f971c72da9c47b887fa72059260389e2797b7c455010ce1` |
| `apps/web/src/modules/brand/presentation/http.ts` | `c97c4c3489b3632598f2d997d3e05f5a749e44bdb5dd409b02b97e9690334c6e` | `ec245f1aee78ccdf504527b5394d7f01d4c749817dc5dc4222b5296170c9ea9e` |
| `apps/web/src/modules/brand/presentation/runtime.ts` | `6b9103bd7f3ad90768c60cf2d1edfea529449a5c657e0ef617d63e2d4267796e` | `b2696cb6fc474d70ae3df654d10143cb38211038f07d36c34462c0afb7098d75` |
| `apps/web/src/modules/creative/application/generation-jobs.test.ts` | `c883be788cf60e5cf21cbab547f872adbfaceecd176620cd3fc36aa8c8054b88` | `c4f07863a380cf814b01d9338ef7f4c6c27857d07c49f7ae1da942ed649cc015` |
| `apps/web/src/modules/creative/application/generation-jobs.ts` | `ccf9553216d6cdb01dad4d2e7f432d24b6b3c91ab46799f83b748936559dfc55` | `3e1707c90dadedaf2b810b67d3863b02b1cf09b40675026f153d64a8cd946edd` |
| `apps/web/src/modules/creative/application/media-service.test.ts` | `b4232c7ce61ad973b7a394cc942b0bbf16195c31254353af79943b1cc9e0cbbb` | `f7ac522ae29927572443f3ef3a7d4862f9feecfbeb32b634c9a7cc716c3c4fa3` |
| `apps/web/src/modules/creative/application/ready-media.ts` | `c8cb4912b9426f77fc594209de028c4456011062afb129964c3a2dac10885aeb` | `bac043f1c8e3092cd86f6f17b88ce99d314415eba11020d07cc92d7550c13eff` |
| `apps/web/src/modules/creative/domain/contracts.ts` | `a9154ce741df78439d72d67f758de2258cf3a8e2cc7ade6b484f6ae6e377e8e1` | `ff05e235237fe406c3e95fead6ae21b3d1a826a00d36c2b6921d69efa9d71b5c` |
| `apps/web/src/modules/creative/infrastructure/brand-consumer.test.ts` | `db8f01446a3ed8c937ff7118e8c4eb45f8b245c91ce50b8dd390b912cbe7e630` | `aebb324af8e1f57d68e6e75520a69a9b2348499cfd39a6479942fd270ba4d006` |
| `apps/web/src/modules/creative/infrastructure/brand-consumer.ts` | `46a57f5beeae043b08c23694b8cec1b8bb7335fb2f7d0ce6ef02e47ed6ea4430` | `0d75d297d88857ae0fe897bac3f1da2d0c2394979a30db40aced8092e57ede7c` |
| `apps/web/src/modules/creative/infrastructure/brand-preparation-repository.test.ts` | `47aaa71fe6c943631cecfbdee78a464cec8dcc7be76855485f4dc3a53b237013` | `06c4d05f25bf18e39d7a721746f9deb465965f817ea34825d87b0d4422406030` |
| `apps/web/src/modules/creative/infrastructure/brand-preparation.integration.test.ts` | `e850f1a3d521e4de09eb1c6e3b0715325a6469a49b4952bfed1c7b83548228ad` | `b98722182d95b0f2fe036a916c70882407e715bf358f5c5422a8e524ebd8f2dc` |
| `apps/web/src/modules/creative/infrastructure/generation-access.test.ts` | `acffa6d6b6271a1aa76663dc43d070c649869169213cf4a7302770470980cef1` | `661a8bc788d5112850b7906bbd1ea5a76048318a6ef12aca862ff2377ae1245c` |
| `apps/web/src/modules/creative/infrastructure/generation-access.ts` | `67f6df89b60febe8484430cb61b5f02406f95fb53b39c60922af0a54eab647ac` | `d385aacac99eb96102e7a7d58aa6ed74aefa07d0133862b72a3f4ca878eb8195` |
| `apps/web/src/modules/creative/infrastructure/generation-recovery.test.ts` | `87be1ea7ac66313cdc2e7deebb66dab3d50a3ec89ce7f90a58de0c1b1f97892a` | `490b082019611335df6fd582c2344dd5c9f0a0b7deaac2422ea3d26f866dc5f8` |
| `apps/web/src/modules/creative/infrastructure/postgres-generation-repository.ts` | `38bb449e30e01f211efa259ead67f560185f5df4e815786e16120b8e9c5ca90c` | `597976f3850f8dc52d97beda6c9553e0760ec3fc8b4464477ae54f3fac7809f4` |
| `apps/web/src/modules/creative/infrastructure/providers/brand-context.ts` | `11022e68e065c67b7c871dc99cb71084a43609a187f3fc1712624a56dd22c22e` | `a11590e7e482dc64751737e33da51a72515e0618d4a39b3891960f263f30de44` |
| `apps/web/src/modules/creative/infrastructure/providers/contracts.ts` | `3f7d5b86e437a5462b7a62ed8ca4c0950e13142590755aafc011bb56b8fc91e2` | `2f14fa174ff5ea6619b2900a5139d47dbe1fe03d17f665344267cb08b0832108` |
| `apps/web/src/modules/creative/infrastructure/providers/replicate-provider.test.ts` | `13b9f90b0047d05f0b1bccf1690ff2a1e3146aa99e6b7ed0c0e9d621b459de16` | `92502452a2c7fd278029b953dcce5d16005740d14247bf9c601eae2e4457cb59` |
| `apps/web/src/modules/creative/infrastructure/providers/replicate-provider.ts` | `06191021f9da041c317245c45ed63463d6e709f159b03734b35959a8176cd06f` | `1d63fcad9a4ecf14a1ebaf23c43a23ad895f85c6d5492793c9433e8798bc3985` |
| `apps/web/src/modules/creative/infrastructure/schema.ts` | `0773363190731ce8bbd3a9baf07e6175bf0371b0958e4893d0a6fd6ac21f221a` | `e8079c8a3dee3235a966042f002524de28b1a695f99d59e44499b0f7e36c31f1` |
| `apps/web/src/modules/creative/infrastructure/shared-identity.ts` | `3ec45927eb3cb7dc6d49a7a8e92fd513198f7b5256e35e2fe354b6d45e543aa4` | `526c120eea02a0574a4e114f32897977794837fca4db00e533ee10f4ea458b82` |
| `apps/web/src/modules/creative/presentation/generation-handlers.test.ts` | `5bdaaafad3b7a8c51f7b2b239c6358908bd5621b6700a7a09008f5cbef5637bc` | `bcdd731cdef3edfef51e4c2a80b43253fda04b8e5bf6404cd33a9a9c0f5b82f1` |
| `apps/web/src/modules/creative/presentation/generation-handlers.ts` | `b60a7920ebd1c8a28d0f6a5147c61a2de0c2c428120e778f68c8989e441b9190` | `20fd6377e27b005d1629d6c42a650559aa5b77f5ac19c85a236d9e1aabaca5f3` |
