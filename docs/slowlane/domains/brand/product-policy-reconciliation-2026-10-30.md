# Product media policy reconciliation — 30 October 2026

Source reviewed: `f1shyfang/fastlane-proj` at merged PR #24 head `a09de01981bb0b2ea36c64b39691ea9b3c7eb9d0`. This note records the product/media evidence boundary; it does not change code or claim full Brand acceptance.

## Exact source evidence and review scope

The independent Creative media-policy review, `creative-policy-source-review.md`, recorded **SOURCE PASS** on its original frozen nine-file manifest. Its focused verification was four files, 58 tests passing, plus `tsc --noEmit` passing. That review closed the ready-reference context-duration and measurement-validation findings and corrected the documented effective video dimension limit to 4096×4096. It expressly did not establish decoder fixtures, actual storage/private bytes, native database, signed-in browser, integration, or release acceptance.

The original review's two recorded file hashes for `media-service.test.ts` and `ready-media.ts` were superseded by the later 43-file formatting/type cleanup reviewed in `scoped-lint-source-review.md`. That review reports SOURCE PASS for its exact 43-file cleanup scope and records AST equivalence after formatting, apart from two type annotations. The coordinator independently verified the current nine-file content hashes recorded here. This is a reconciliation of the two review scopes, not a claim that the 58-test policy suite was rerun on the post-format bytes.

| Current file | SHA-256 |
|---|---|
| `apps/web/src/modules/creative/application/media-service.ts` | `66d106d5669188996e1e8dfd0c4c40e5648034e3cbb3f5183b85d7e01a35bcd0` |
| `apps/web/src/modules/creative/application/media-service.test.ts` | `f7ac522ae29927572443f3ef3a7d4862f9feecfbeb32b634c9a7cc716c3c4fa3` |
| `apps/web/src/modules/creative/application/ready-media.ts` | `bac043f1c8e3092cd86f6f17b88ce99d314415eba11020d07cc92d7550c13eff` |
| `apps/web/src/modules/creative/application/ready-media.test.ts` | `4bbce18f48b0ff747beadf8a6b217340f5da967702b4700fdf76744c51cc5e11` |
| `apps/web/src/modules/creative/infrastructure/brand-media.ts` | `eb2795b1f7edbedfad80dc1180db58f364a8c847d110827285f9bc673ef79526` |
| `apps/web/src/modules/creative/infrastructure/brand-media.test.ts` | `86d87958a207b6a0c4a307943dfa2ae4a60b1c63e6fde8bf13e73c2ed23a6af7` |
| `apps/web/src/modules/creative/infrastructure/creative-asset.ts` | `706862ef9dfef1c3e9f13c6cc71b6e7f3d0a8ac5b29b0129a169b21a224a0db8` |
| `apps/web/src/modules/creative/infrastructure/creative-asset.test.ts` | `e69ec4cb8e734ab747182dab6f292b2eb35b7d674cfa55079cb97ea11e2c1395` |
| `docs/slowlane/domains/brand/creative-policy-reconciliation.md` | `b407991d36b33ef9c3ad140fdf472b5bfae868c4a783452b3a7745815f872ffc` |

## Product submission source evidence

`review-reconciliation.md` records Product server SOURCE PASS for the exact 12-file manifest in that section: the product/demo audit mapping is closed, the route tests invoke both demo handlers through the real route wrapper with controlled Identity/composition/persistence, and product submission composes text, photos, and an optional demo under one receipt/revision with Creative ready-row locking. Its scoped run passed 56 tests; 11 native database route tests were skipped. Product UI has a separate final SOURCE PASS for its exact five owned files: 28 focused tests and TypeScript passed. AUX Brand media management source review is also PASS on its three-file manifest, with 31 tests passing and five native tests skipped. These are source/review checkpoints, not provider acceptance.

The PR's hosted checks at the exact head report branch quality, proposed-merge quality, and native PostgreSQL workflow successful. The independent supplemental shipping verification reports 221 tests in 34 files passed, with one opt-in public-extractor test skipped. Its limits state that media storage/provider and signed-in browser acceptance were not exercised. The recorded checks did not establish configured real storage, decoder, private-preview, or refresh-scheduler acceptance; this statement is limited to the evidence captured and makes no claim about production environment state. A separate native migration reviewer identified the absent old-data migration fixture as an acceptance/test gap; additive SQL metadata or a fresh-install migration test alone does not prove upgrade behavior for existing product-photo rows.

## Acceptance status

| Criterion | Current evidence | Remaining acceptance |
|---|---|---|
| BK4 — Pronunciation | Text confirmation and version invalidation have source/API persistence coverage. | Audio upload, ready probe, revocation, and confirmation invalidation against actual media storage remain unaccepted. |
| BK7 — Products | Text/archive and combined product/photo/demo source paths have review and API/persistence coverage. | Actual upload/probe and native old-data upgrade proof remain pending; do not equate source PASS or mocked ready references with usable assets. |
| BK8 — Product assets | Product photo ordering/main fallback and one-demo association, replacement, and detach have source coverage. | Real ready-asset lifecycle, complete migration from existing photo collections, browser journey, and dispatch availability remain pending. |
| BK9 — Upload policy | Creative measured policy and ready-reference validation passed source review; hosted native CI passed its configured PostgreSQL workflow. | Actual decoder fixtures and storage acceptance at measured byte/duration/content boundaries remain blocked. |
| BK10 — Media use | Manual usage/association, safe management states, and detach semantics have source coverage. | Actual private previews and real missing/revoked provider behavior remain blocked. |
| BK11 — Shared context | API/persistence verification covers Brand text snapshot capture and consumer persistence/replay paths with controlled provider boundaries. Creative's `providers/brand-context.ts` projects supported provider context as text-only. | Creative generation rejects captured Brand media before durable preparation or external Billing; no configured adapter has a reviewed path for authorized Brand asset materialization. Media consumer integration, live dispatch revalidation, and signed-in end-to-end acceptance remain incomplete. |

Product submission and Brand media management source reviews found no further confirmed defect in their reviewed scopes. Step 2 and full Brand acceptance remain incomplete. Creative's media consumer integration remains an unimplemented BK11 dependency; its current provider projection is text-only and its generation path rejects Brand media before durable preparation/Billing; configured storage, decoder, private-preview, and browser proof are separate acceptance gaps. Record each boundary at its actual status; source approval does not imply provider or consumer-media acceptance.
