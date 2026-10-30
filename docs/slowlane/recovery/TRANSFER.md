# TRANSFER — Slowlane backend program

**Transfer freeze, 26 October 2026 (Australia/Sydney). No domain is accepted complete.** This file supersedes every older instruction to continue the old master. The old master must finish publication verification and pause; the final publication reply confirms that pause. The new cloud master inherits final integration and acceptance. Do not resume the old master or delete any chat, branch, tag, worktree or local database.

Repository: https://github.com/f1shyfang/fastlane-proj
Handoff branch: `MichaelF/slowlane-transfer-20261026`
Document: `docs/slowlane/recovery/TRANSFER.md`

The handoff branch starts from the reviewed integration below and adds transfer documentation/evidence only. Its final full commit SHA is in the publication reply and can be verified with `git ls-remote`. It deliberately excludes the unfinished metadata-recovery implementation.

## 1. Start here

1. Read this file and `transfer-remote-verification.json`. Verify the handoff commit from the final reply and the referenced remote branch/tag tips before writing.
2. Establish the working published cloud environment. Actual successful execution required **shell `bash`, workdir `/`, login false**; old scratch paths were absent. A successful `pwd` is not proof of repository access.
3. Inspect current network policy through supported runtime tools. Intelligence and Performance could execute, but Git fetch to `https://github.com:443` was explicitly policy-blocked. The GitHub connector could read/write planning artifacts; that did not create the missing local Git objects. Do not bypass the proxy or policy. Resolve permitted Git access through the approved environment workflow before cloning/fetching/implementing.
4. Confirm old workers remain frozen, inventory any other user-created work, and assign one isolated `MichaelF/` branch/worktree per writer. The old program’s ten chats all acknowledged freeze/no active child writer at **2026-10-26 07:54:25 UTC (18:54 Sydney)**. Local implementation/review agents reached final reports and stopped. No reconnection or implementation work continued after the transfer directive.
5. Use **GPT-6.1 Sol / medium** for planning and independent reviews, **GPT-6 Luna / high** for implementation, and fresh independent Sol medium implementation review. No model substitution on capacity failure. Existing PRD/spec/plan reviews are preserved; perform a staleness sweep and review bounded amendments before code.
6. Treat the current integration as a tested recovery candidate, not proof that every historical domain implementation satisfies its PRD. Integrate only reviewed deltas, then run combined/native/UI acceptance centrally.

## 2. Current integration and exact evidence

| Purpose | Branch / checkpoint | Status |
| --- | --- | --- |
| Latest reviewed integration/report | `MichaelF/slowlane-recovery-integration` at `8a7ffb1490083691cf30dc832d5750bbdfe4a7d0` | Pushed; application source remains exact `5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98`. Later commits adopt only reviewed private test harness files/reports. |
| Full source verification | `5a648c7389c9614df5eb9ae0e1a4fbf6899c0a98` | **542 tests passed, 76 skipped, zero failures; 126 files passed /17 skipped; 88.06s. Typecheck PASS. Production build PASS, 34 static pages.** Skips are not passes. |
| Real signed-in browser merge | `e8831bb1b4f7ad083fff259030b2d4f7b4e64cc6` | **5/5 passed**, app source exact above/report `5da34ed4d1a660ce29014e3d9881120649bd74a1`, private harness exact `a25f659a031fdd20e3f37d68a984b4f89cf6da00`. |
| Final harness | `MichaelF/slowlane-navigation-assertions-20261026` at `ade6c3012d954614a6efcb35781960f5126c939d` | Reviewed directory guard after the live run; fake-data tests2/2 PASS. Seven exact harness files adopted at `51ac4673fe485f9c7a76cd35307f66d0a4feaa81`; aggregate pure tests11/11 PASS. No repeat UI run for that pure guard; app code unchanged. |
| Preserved older draft | `MichaelF/slowlane-integration-draft` at `8ebb082bd36b2afc8c05270ae981445c58bdb7a9` | Historical recovery point; not a fully approved entire-code baseline. Never replace the current integration with it. |

The live suite covered Clerk TEST setup, normal first/second workspace creation and switching, preferences/signout, foreign-actor isolation, invitation acceptance/member restrictions/removal, both workspace Brand request scopes, all14 domain read-page headings, calendar/integration notices, exact Billing API capability shape, and supplier unavailable state. The final unexpected-5xx/page-error list was empty; diagnostics recorded no Billing summary failure. The only deliberately expected 503 was supplier offers with exact `PROVIDER_UNAVAILABLE`. **No live payment, order, upload, provider publication or advertising action was performed.** It does not establish all provider integrations or all domain features.

Owned Clerk TEST users, organizations and sessions were removed. Runner, manifest, attestation, invitation signing key, error-context, screenshots/traces/video are absent; port3200 is free. Synthetic application rows remain intentionally preserved. The source guards ensure normal clicks, local target attestation, real cookies/API paths, and Supplier credentials forced empty before env loading. A preflight once ran from the wrong checkout and failed importing postgres before DB/server/auth requests; no values were output. Do not claim secrets loaded. The final directory guard rejects incorrect physical cwd before any env read/mutation.

Sanitized result/hash receipts: `transfer-evidence/test-receipts.json`. Raw browser/auth logs and actual environment files are **not** in Git.

## 3. All ten original domain checkpoints

These are the original published **recovery handoff** tips; runtime source pins are separate. Remote verification and ancestry evidence are in `transfer-remote-verification.json`. Do not assume a whole original domain branch was merged or accepted.

| Domain | Preserved original branch | Pushed handoff HEAD | Last runtime/code checkpoint |
| --- | --- | --- | --- |
| Identity | `MichaelF/slowlane-identity` | `c302c961427fec38ff9d6ec7c6bf8ffb72294ab7` | `11a169dfcbe52dd7d80a08dd9262712f933aaf4a` |
| Brand | `MichaelF/slowlane-brand` | `91e1190b8a2fba9f8f786edbe67cf6d5ba767f54` | `6ef23b1ccb7881a88ee68d87336e3164ec075e59` |
| Intelligence | `MichaelF/slowlane-intelligence` | `1c5eedbfc4bd168bfda6b36ff95016f73e025d9a` | `e40543c6afbaea16a631cfb6bae289fcd521f485` |
| Planning | `MichaelF/slowlane-planning` | `fc38df12f8e94416da28f250dd8c30e0ff82cdc0` | `4beeec16f079be8192dae406afc4a1ef4df40449` |
| Creative | `MichaelF/slowlane-creative` | `02b8757b0320bf94a5392846c8d8b42bd92e85c5` | `94a0ce048925cbdde94adfa5bad26b75cca06cd3` |
| Publishing | `MichaelF/slowlane-publishing` | `3cd5073bcad1fe4e25d7fab51ee43378b038eb89` | `bd7d68fcedf8416effe31a18cd61cf9875952ed4` |
| Advertising | `MichaelF/slowlane-advertising` | `d899240c1e76461ba96641498ed2fc594751c7dc` | `4c91818fa4bb030c57a3ec597519f3af18354cdb` |
| Performance | `MichaelF/slowlane-performance` | `c0a1bf75ae103c9563aad62d844e3f02da60925c` | `da2cc674d84074d06b45b1868d525e94086338d9` |
| Billing | `MichaelF/slowlane-billing` | `ba8540272340c9b7872eacc66c751f4402b31765` | `f1e28d47fed1004f07802ab2bd7734763737cd63` |
| Provisioning | `MichaelF/slowlane-provisioning` | `7c6a424373318162f60be3fa30676ef501e99b85` | `88d69c72397bb16b3489787bfaa89b42f48cc795` (test/docs); production parent `1495eba57a00c050ee8ff67718066c5dd88ec8ce` |

| Domain | Review and tests/results | Remaining blockers and next action |
| --- | --- | --- |
| Identity | Original runtime candidate source-reviewed. Coordinated new service/audit API source and native-test checkpoints passed independent review; native12/12 and actual UI journeys pass. | Perform whole-PRD conformance before acceptance. Use the integrated current APIs, not the original draft tree. Keep caller-purpose, persisted job provenance, current scope/fence and revocation boundaries intact. |
| Brand | Runtime binding source-reviewed; current integration CRUD/read pages and two-workspace Products pass. Typed metadata parity package independently reviewed, pure inventory3/3, all66 column definitions covered. Historical native results have narrower old-pin provenance in the ledger. | No full domain acceptance. Reconcile broader refresh/general media and remaining product requirements against current code; preserve actual Creative association/uploader contracts. Avoid overlapping separate user-created Brand Kit work. |
| Intelligence | Latest domain runtime is **review-blocked**, not tested/accepted as a complete checkpoint. Older integrated bound-route native checks passed2/2; combined current suite is green. | Do not merge e405 wholesale. Its duplicated SQL is already corrected in main’s immutable migration; metering, unmetered observations, revoked-initiator terminal settlement and exact fence proofs still need bounded repair/review. Resume planning stopped before worktree creation because Git transport was blocked. |
| Planning | Narrow D5 source PASS at4bee; later source execution not claimed. Earlier integrated native suite passed after explicit prepared-vs-dispatched fixture correction; does not validate unpublished Relay drafts. | Queue fairness/relay recovery and terminal proof obligations remain. Recover only reviewed D5; the audience/angle candidate and memory-only terminal helper are unapproved. No canonical SQL edits without reservation. |
| Creative | Integrated bridge/fixture corrections have scoped native evidence in the ledger; latest off-branch binding/distribution drafts remain **NEEDS WORK**, authored tests not executed there. | Complete genuine supplied-AppTx Billing/generation/media composition. Fix committed-quota cleanup projection, cleanup starvation after LIMIT, shared deadline budget and persisted distribution evidence. Do not invent media policy or fake Billing/service contexts. |
| Publishing | Reviewed e9 static callbacks, corrected typed FK and safe read/calendar pages are integrated. Live OAuth/provider publication not performed. Local composition draft783 is **not approved** wholesale. | Durable publication runner/CLI; approval/confirmation/reschedule/cancel; deadline/calendar rules; real credential/Creative/Performance bindings and capacity evidence remain. Reserve/approve schema changes centrally; draft0013 is excluded/unapplied. |
| Advertising | Latest4c source remains unreviewed; earlier claim/lease/fence native proof has narrower scope. Current read pages and combined tests pass, no live Meta action. | Budget propagation and campaign-parent confirmation negative routes; terminal reconciliation independent of dispatch admission; actual current credential/asset binding. Do not reintroduce unsupported `signal` on Creative `readImmutable` or assert the already-refuted request.actorId fallback bug. |
| Performance | Latestda2 partial/unreviewed, old source had6/6 native results. Current Analytics read UI passes. New remote resume **plan only** independently PASS-reviewed at527 below; no code/tests from that plan. | Port only six-file validated source/connection package after permitted Git access and new-master GO. Fix config/state-versus-binding mismatch, expiry and workspace checks; never invent Meta API version/timezone or confuse YouTube/Pacific protocol with account configuration. Actual owner ports/revisions/persistence remain later dependencies. |
| Billing | Coordinated producer ef5 and new summary9806 independently reviewed; real native producer parent proof5/5 plus new default-route suite7/7. Summary repair fully integrated; unit/build/UI gates green within stated scope. | Default purchase-capture outbox still needs actual Provisioning supplier-proof verifier (C1); actual consumer factories must be adopted by domains. No live Stripe or complete purchase/provider acceptance. Keep quote/reserve/lookup/settle same-AppTx, immutable proof, lock order and explicit account-link policy. |
| Provisioning | Configured supplier capture verifier exists; historical1 embedded+2 native evidence/fixture repairs are scoped in ledger. No new recovery-turn execution or live supplier fulfillment. | Bind real supplied-AppTx purchase intent on order admission, validate actual supplier protocol/configuration and prove capture/recovery behavior. Unknown supplier protocol is a configuration gap, not permission to simulate fulfillment. |

The exact original handoffs are preserved in `received/<domain>.md` with source provenance, plus three independent recovery audits. The older 2026-10-26-manifest.json is a historical inventory; transfer-status.json and transfer-remote-verification.json are the current transfer records. Historical files contain dated statements superseded by this transfer (e.g. Billing producer unpublished, UI blocked, source tags absent). Do not treat old timestamps as current availability or merge authority.

## 4. Newer coordinated branches and draft recovery points

| Branch/tag | Exact pushed checkpoint | Admission |
| --- | --- | --- |
| `MichaelF/slowlane-billing-composition` | `ef5ab1aec07666e25d1eba94a701e31521093eed` | Reviewed producer; full ancestry integrated, not just tail delta. |
| `MichaelF/slowlane-billing-summary-20261026` | `9806a6ec5159cc560e691e79a26982a2d1e2b661` | Reviewed source/native conformance, integrated. Native7/7, fixture-only earlier failures resolved; genuine quote producer positive control, no production JSON normalization. |
| `MichaelF/slowlane-identity-repair-20261026` | `684ed34e9814579c8f63f56a60e9f59212c2cb19` | Reviewed test atop API source `95d1a2bb3bcea23b0c9a6ba60efb79a58a013ab9`, integrated; branch now protected remotely. |
| `MichaelF/slowlane-workspace-ui-20261026` | `1872ca540cdfa7aa2a1657e2b804f7b024afb166` | Reviewed sidebar overflow fix; real normal-click journey passed; integrated. |
| `MichaelF/workspace-request-scope-20261026` | `111a85dd9a738e006ed2cbfc8669b32548a49276` | Reviewed core parent/child request-scope fix plus Brand load-attempt fence; integrated. Core parent `a2b09a857e7d58ed3b5f8afa7b432a9504ab04f4`. |
| `MichaelF/slowlane-metadata-prerequisites-20261026` | `0d57457a34d3a45246d989663464a454db44dbd3` | Reviewed typed Publishing/Brand parity, integrated. Publishing source `432ea9e127de3fe2671e335ad812b0b373780eb1`. No canonical SQL changed. |
| `MichaelF/slowlane-test-corrections` | `de6ddba8fc0ec7807ae61d5c21cd1f109f1cb128` | Reviewed fixtures/default serialization and duplicate-check correction, integrated. |
| `MichaelF/slowlane-publishing-composition` | `7837a3fa6564d974944233aa1825c928ca7b609a` | **UNREVIEWED DRAFT.** Callback/typed-FK slices separately selected/reviewed; do not merge whole branch. |
| `MichaelF/slowlane-metadata-recovery-20261026` | `aedd35a49fa60504a95c69b43190c42dfbadb149` | **UNREVIEWED BOUNDED DRAFT.** Earlier `8fc341a5e201aad3605968d10045a4e1b94b5ea8` source review FAILED with8 findings. Follow-up not re-reviewed; no native grant/execution. |
| `MichaelF/performance-resume-20261026` | `527efe4a1f90cace6b2309726c13b7dfd2ac25ea` | **Docs-only plan PASS**, no implementation/local worktree. Plan review bound to parent `f20363db5157c569d166bfbc07c958a1ff584527`; saved copy in transfer-evidence. |
| Tag `MichaelF/recovery-identity-tree-20261026-dc38a64` | tree `dc38a64df3118c837ed0a25e9484532ae28e547c` | Preserved draft tree, not a commit or approved domain branch. Relevant helper fixes were separately recovered/reviewed. |
| Tag `MichaelF/recovery-creative-binding-20261026-4c0b22e` | `4c0b22e5b365d23e86daed5266c71c680d9f8f48` | Unapproved staging source; no tests run. |
| Tag `MichaelF/recovery-creative-distribution-20261026-0bba9fb` | `0bba9fb9972d93a5ade01c2c9325bde00237b7e4` | Unapproved staging source; authored tests unrun. |
| Tag `MichaelF/recovery-planning-draft-20261026-3989895` | `3989895b29d1c60671043e10067339bb0923aa13` | Newly protected off-branch draft; unreviewed/untested, do not adopt wholesale. |
| Tag `MichaelF/recovery-native-verification-20261026-e371852` | `e37185267d56ec5ea71738b4b3f73d17d14860e5` | Preserved older detached local verification extraction, not current integration or whole-domain acceptance. |

The old master’s authority/recovery documentation is preserved from `MichaelF/slowlane-backend` at `f7a73bd5a978c6e0f00c036ced78a2a33a1553a2`. The handoff branch overlays only curated authority/recovery docs on the reviewed code and keeps the newer integration’s Billing specs and verification reports.

## 5. Pending Billing and schema work

### Billing/Identity coordination

- `requireServiceWorkspaceInTransaction` validates genuine private-symbol service capability/current enabled scope, locks current workspace/membership and uses the supplied genuine AppTx. `appendAuditReturningId` returns the actual inserted audit UUID; the old void helper remains compatible. Consumer purpose, persisted operation/job identity and exact live fence still must be checked by the caller.
- Billing generation/consumer operations use the supplied AppTx for quote/reserve/lookup/proof capture/release, atomically persisting producer intent/outbox as applicable. External provider/S3 I/O stays outside database locks. Do not cast an audit/unsafe facade to AppTx or fabricate actor/service/proof contexts.
- Paid capture remains dependent on persisted supplier evidence and exact immutable authorization. C1 is unresolved: default Billing purchase-capture effects lack the real Provisioning verifier although the configured Provisioning runner binds one. Keep this centrally owned and review any producer change independently.
- The new required `workspaceSummary` authenticates real Actor and derives membership/context/funding/read in one locked transaction. Only a private typed ordinary-no-active-link result becomes `availability.state=unconfigured`, workspace-only/null finances/all5 capabilities unavailable. No new account/link is created for a second workspace or member. Configured summaries gain a discriminator; subscription/capability restrictions remain. Genuine stale ownership/inactive/audit/unknown errors escape, and CONFIGURATION_UNAVAILABLE still maps503. Strict other reads/mutations/consumers are unchanged.

### Migration registry and metadata draft

- Canonical 0000–0011 are frozen. Reviewed `0012_billing_resource_allocation_workspace_id_unique.sql` SHA-256 is `643fe98ad043ce2f27265403e0fc2e4dfbf09426b5f6fb7a668f5faa779a48de`: nondeferrable validated unique `(workspace_id text,id uuid)`, applied only to isolated tests. Publishing draft0013 is reserved for capacity evidence, unreviewed/unapplied/excluded; do not renumber/reuse it.
- The current default `apps/web/drizzle.config.ts` still selects only users/Identity (10 tables) and loads app environment configuration. Do not use it to regenerate the whole backend. The complete12-file union and credential-free recovery config exist only in the unaccepted draft.
- Journal/snapshots still contain only0000–0002. Do not run the ordinary migrator and claim it applies all0000–0012. Earlier direct DDL replay/counts are not registered-history/catalog-parity proof.
- Typed source now includes158 tables/four enums over12 schema files. Brand’s8 unique constraints,10 check renames+missing base revision check and full66-column inventory are corrected. Publishing named tenant FK and vault composite UNIQUE constraint match0007. ORM cannot represent `DEFERRABLE INITIALLY DEFERRED`; preserve canonical SQL and verify that semantic property independently, including the Identity owner-membership constraint as well as Publishing’s credential tenant FK. The unsupported-property inventory must be complete, not just one example.
- Reconstruction plan (preserved below) passed planning review. It requires independent catalog for each immutable prefix, genuine pull/normal generation, preserved inherited snapshots, real journal IDs/timestamps, exact canonical SQL restoration/hashes, supported-object parity, unsupported semantic ledger, real registered fresh/upgrade and failure probes. Never copy today’s final/empty JSON into historical snapshot slots or infer deployment eligibility from `drizzle-kit check`.
- Draftaedd reports15 pure tests PASS, Biome/input hash checks PASS, Kit0.31.11/ORM0.44.7/driver `postgres`. Full tsc lacks generated RouteContext types in26 existing Intelligence route sites; not reported as full typecheck PASS. No DB connection, replay, pull, migration or native execution occurred. No grant file exists.
- Draft method document: `docs/slowlane/recovery/metadata-recovery-harness-2026-10-26.md` on the separate metadata-recovery draft branch (not part of this handoff’s accepted code).
- The file-only Kit smoke **FAILED**: omitted seeded tables led to `Error: Interactive prompts require a TTY terminal`; Kit exited0, emitted no new migration/snapshot/receipt. CLI migration-tag behavior remains unverified. Original8fc had8 source blockers; author says follow-up addresses them, but no second independent source gate exists. Registered commands now explicitly fail closed until field-level snapshot/catalog parity, deferrability behavior and partial-failure gates are implemented. Keep the draft off accepted integration.
- Next: review8fc→aedd, fix the smoke fixture to preserve its seed model, prove actual CLI naming/positive no-change evidence, then obtain a narrowly scoped native grant. Grant is a non-secret root manifest matching exact source/hash/mode/local DB name/OID/role; no secret token or implicit permission from stale files. No recovery DBs were created. Never touch the Billing summary DB as a recovery target. Existing applied-ledger adoption remains unverified and no production ledger change/deployment is authorized.

## 6. Frozen ownership and domain dependencies

All previous GOs are suspended. New master must establish new explicit ownership before resuming. Original chat IDs use host `durable`:

| Domain | Original chat ID |
| --- | --- |
| Identity | `01a1702f-ecf8-7705-907b-a9f8f43c0092` |
| Brand | `01a17030-1f0f-72ce-a22a-be089ebd3090` |
| Intelligence | `01a17030-233e-74af-89dc-879f134ec096` |
| Planning | `01a17030-2b4a-75cd-8847-8ca8e6e2d095` |
| Creative | `01a17030-32ce-7380-8291-493179f4b08d` |
| Publishing | `01a17030-3593-73be-a4ab-a5a54c4b9094` |
| Advertising | `01a17030-3e23-70ac-a142-925d962540a5` |
| Performance | `01a17030-3fe7-7630-aefe-5691a7d120b6` |
| Billing | `01a17030-4740-756e-b4d9-7930dc206087` |
| Provisioning | `01a17030-4c42-74c8-9d49-4e9dcce720af` |

Last access results, not a reusable readiness guarantee: Identity/Brand/Intelligence/Creative/Publishing/Advertising/Performance/Billing had successful bash-from-root evidence; Planning and Provisioning still had no usable environment. Publishing and Identity/Billing also experienced intermittent Sol capacity failures; models were not substituted. New checkouts often belonged to a separate completed feature-planning program, not the old implementation repo; the exact reviewed base was absent. Preserve those checkouts and other tasks’ work.

Only three resume planning packages were granted before transfer: Intelligence worker/runtime/metering private files; Publishing independent workflow/calendar private files (excluding schema/callback/shared contracts); Performance’s6-file validation package. No implementation GO was given. Intelligence stopped before creating its worktree due network policy; Publishing’s planning turn hit capacity, with no new source/worktree; Performance wrote only the remote reviewed plan. Intended Intelligence/Publishing resume branches were not created. Do not mistake an assignment for executed work.

Native agents are old-master-local handles, not transferable running services. Integration writer, Billing summary author, metadata prerequisite author, browser owner and metadata harness author all reached final reports. No old source writer remains active. Metadata native grants are not outstanding. Keep one heavy DB/PGlite/browser/full-suite job at a time per shared executor; do not kill another owner’s process. New workers require real dependencies, no manual node_modules symlinks, verified local-only test config and separate branches/worktrees.

Dependencies: Identity supplies authorization/transactions/audit; Billing supplies financial/capability/settlement ports; Brand and Creative own asset association/bytes; Intelligence/Planning consume metering; Publishing/Advertising own provider account credentials and dispatch; Performance consumes current owner/source revisions; Provisioning supplies immutable supplier evidence for purchase capture. Schema migration numbers and shared contracts are new-master-owned. No future generated migration may silently discard deferred tenant FK semantics.

A **single pre-freeze successor creation request** was submitted for Identity through the cloud-chat API and returned only client ID `local-chatgpt:a328f3c3-f764-4eb1-ad42-f7d7a1f96890`. No resolved server conversation/execution ID or execution success was discoverable through thread listing. Its prompt authorized access-only, explicitly forbade source writing and awaited master GO. No implementation was granted. Inspect this pending UI request before creating another successor. Preserve it; do not claim a functioning successor. The fork API attempt returned unsupported and created no fork.

Other user-created feature planning/Brand Kit/LinkedIn-generator/GitHub-tracking chats/worktrees exist outside this program’s worker ownership. They were not stopped or accepted by this transfer. Inspect their ownership before overlapping Brand/Creative work; do not overwrite or message unrelated tasks without authorization. This quiescence statement covers this master’s ten domain chats and its local agents.

## 7. Local-only material and recreation

Nothing below was uploaded as authentication/configuration artifacts. The new cloud environment cannot rely on these paths existing.

### Plans preserved in Git

See `transfer-plans/README.md` and `transfer-plan-hashes.json`. Byte-identical non-secret copies:

- Billing summary implementation plan.
- Prefix-by-prefix metadata recovery plan.
- Brand typed-schema prerequisite plan and schema-only catalog JSONL receipt.

The Performance reviewed resume plan is copied to `transfer-evidence/performance-resume-plan.md`; its authoritative remote branch remains listed above. The original required pasted domain brief is `docs/slowlane/domain-brief.md`. Published domain PRDs/specs/plans/review dispositions remain in their original directories/branches; original plan gates were already closed. Performance/Provisioning catch-up plan reviews happened after implementation started and must never be portrayed as preimplementation approval.

### Worktrees and private files

Local repo `/Users/mf/dev/fastlane-proj`; worktree paths below are `/tmp` aliases of `/private/tmp` on this Mac. Preserve all of them. `transfer-local-worktrees.json` inventories exact heads/branches; do not blindly publish an unrelated worktree. Main-local `apps/web/next-env.d.ts` edits, `.impeccable/` auth screenshots, `docs/verification/2026-10-25-deployed-auth.md`, `error.log`, untracked Brand Kit/Creative plans and `.slowlane/planning-monitor*`/HTML belong to local or separate work and were not staged. Their content is not accepted backend implementation.

Private browser checkout: `/tmp/slowlane-identity-browser-c5ebf85`; `.env.local` mode600, private dir700. It contains actual Clerk TEST keys plus both local DB URLs and app origin. **Do not commit/copy it into this repository.** Obtain fresh approved TEST secret bindings and regenerate minimal local config. Source main `.env.local`/`apps/web/.env.local` can target Neon production—never use them for tests or migrations. Raw private auth/test logs, manifests, signing keys, auth state/media and database dumps are not transfer assets.

Recreate Node/package tooling and real `pnpm install --frozen-lockfile`; pinned installed versions were Next16, drizzle-kit0.31.11, ORM0.44.7 (lockfile controls). Before framework edits read the repo’s installed Next guides per AGENTS. Use explicit local `DATABASE_URL` and `DATABASE_URL_UNPOOLED` for app/default-factory tests and the appropriate explicit `TEST_DATABASE_URL`/`TEST_DATABASE_URL_UNPOOLED` to opt into native suites. Never fall back to production. Test DB URL allowlists vary; honor exact guarded names, especially `slowlane_test_summary_20261026`. Supply APP_ORIGIN and valid same-origin/idempotency headers for mutation tests. Full combined runs unset TEST variables; native7/12 evidence is separate.

Private Playwright tools live in `.slowlane/e2e-tools`; install its real npm lockfile dependencies separately if required. Runtime requires exact loopback origin `http://127.0.0.1:3200`, matching local DB and attested owned runner. Test keys must be pk_test/sk_test, fixed424242 only for exact-owned +clerk_test synthetic accounts after Clerk’s same-attempt prepared-code state. Preserve organization setup/cleanup, disabled email delivery and temporary private invitation signing key. Source loader directory guard runs before reads; no env/credential dumps. Keep forced-empty Supplier settings before env loading; all unexpected5xx/page errors fail, not just visible headings. Native tests mock only external Clerk where documented, not internal Actor/auth/funding boundaries.

### Databases / backups

Native PostgreSQL18.6 on localhost, local role `mf` (no password recorded here). Recreate isolated test databases/fixtures; no production migration/deployment was performed. Existing retained names:

- `slowlane_backend_20261025` (old task baseline).
- `test_slowlane_backend_20261025` (real UI fixture; canonical0000–0012,158 tables/four enums; latest retained synthetic counts17 users/28 workspaces/28 memberships/7 invitations, external Clerk entities deleted).
- `slowlane_test_schema_af9ace0` (canonical0000–0011 catalog replay, read-only historical reference).
- `slowlane_test_billing_c8ed3b5`, `slowlane_test_corrections_20261026`, `slowlane_test_intelligence_04c8db7`, `slowlane_test_performance_16e1f55`, `slowlane_test_planning_2adab7b`, `slowlane_test_summary_20261026`.

Native summary suite drops only its uniquely owned schema/closes pools; DB remains. The fresh Identity test DB was already dropped after its earlier owned test cleanup and is not recoverable as data; fixtures/source are preserved. No metadata recovery databases/grant were created. Isolated-schema replay must redirect canonical `"public".` references; workspace and owner-membership seeds must be one transaction because of deferred Identity constraints. Plain postgres.js JSONB fixtures must bind objects (e.g. db.json(object)); stringifying before its JSON serializer double-encodes. Production Drizzle serializer behavior differs; do not normalize malformed snapshots as a supposed product fix.

Local-only backup `/Users/mf/dev/fastlane-proj/.slowlane/backups/test_slowlane_backend_20261025-before-integrated-20261026.dump` and `.slowlane/local-draft-backup` are preserved, not committed. Use PG18 pg_dump/pg_restore; default installed pg_dump17 was incompatible. Treat backup contents/private test config as sensitive and inspect locally before any transfer. The new environment should normally recreate empty canonical test fixtures rather than import old synthetic/auth data.

Metadata ignored scratch `/tmp/slowlane-metadata-recovery-20261026/apps/web/scripts/recovery/.work/kit-smoke-wrgsxK` remains local-only. It contains copied seed/config/fixture, no emitted0003 artifact or receipt; its failed run is documented in the draft method. `/tmp/slowlane-request-abort-diagnosis.cjs` and `/tmp/slowlane-brand-strict-diagnosis.cjs` are temporary reproduction helpers; permanent regression tests are already in Git. Old extraction `apps/web/.slowlane-checkpoints/` configs/logs are not published; recreate them from tracked tests with verified local settings.

## 8. Unpublished, unavailable and incomplete work

- **No current owned implementation edits remain uncommitted** after the bounded metadata draft push. Old inaccessible cloud workspaces were not reset or declared clean. The new visible planning checkouts are not evidence that old implementation dirt survived.
- Identity draft tree is now protected by a remote tag; only separately reviewed service/audit fixes were admitted. Creative two staging chains and Planning off-branch candidate are protected as unapproved tags. Older original handoffs saying unreferenced/unpushed are historical, not evidence that tags/code are approved.
- Intelligence’s later corrections, Planning audience split/terminal helper, Creative additional cleanup/deadline rework, Advertising OAuth/activation drafts, and Provisioning Publishing-handoff designs have memory-only or unavailable source portions. No exact inspected Git bytes are available for those portions. Their intended behavior is recorded in original handoffs, not claimed implemented/tested/pushed.
- The historical local Performance planning-checkout hash inside the copied resume plan was not retrievable from origin. It is explicitly classified in transfer-remote-verification.json as an unverified local object, not a pushed recovery checkpoint. No required reviewed integration or domain handoff depends on that local object.
- Billing historical abbreviated local commits ba69a40/6fbd008 and Planning44a0d4c remain unverified/unrecovered. Do not invent full hashes, duplicate “recovered” code from prose, or claim those commits were pushed. Older transient test pins/commands that were not retained remain explicitly limited in the received handoffs.
- Publishing local783 and metadata draftaedd are pushed but unapproved. Draft source may be recoverable without being correct. No metadata snapshots0003–0012 or registered native receipts were produced.
- Separate local/untracked plans and the pending Identity access-only successor request are listed above; do not conflate them with published source or a live implementation worker.

## 9. New-master continuation order

1. Verify this handoff SHA remotely, read the preserved audits/plans and status manifests, and keep old master paused.
2. Resolve approved Git transport/runtime access and pending successor request; confirm no old writer before any takeover. Preserve original chats and recovery refs.
3. Re-establish exact code in isolated worktrees from this handoff/current integration. Do not use a stale feature-planning checkout as the implementation base. Obtain fresh secret bindings privately; recreate local test configuration/databases.
4. Review metadata draft changes against the failed8fc review and complete blocked parity/behavior/partial-failure gates. No registered migration/adoption until real tool receipts and catalogs agree; production ledger state is unknown.
5. Resume only independent domain packages after reviewed plans and explicit ownership. Reuse the Performance plan only after staleness review and root approval. Coordinate real Billing/Identity producer/consumer contracts, asset/credential/source authority and migrations centrally; retain accounting/terminal evidence safeguards.
6. Use Luna high implementation, independent Sol medium review/fixes, remotely verified checkpoint publication, native/default-factory tests where required, combined suite/build, and real UI/provider-configured acceptance. Report configuration blocks honestly. Stop only when all10 domains meet implementation/review/testing gates; current green read journeys alone do not satisfy that objective.
