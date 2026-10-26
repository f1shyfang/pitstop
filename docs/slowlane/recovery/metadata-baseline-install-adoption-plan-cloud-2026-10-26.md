# Policy B P4 — canonical installer and adoption protocol plan

Status: docs-only proposed protocol, amended after independent review2 for fresh Sol re-review and root-central ratification, 2026-10-26. Policy B strategy is selected; this document authorizes no source implementation, ledger/schema creation, test, native grant, Kit/generation, database adoption or production execution. Only this document was written. No source/tests/DB/Kit/network/provider/install operations occurred. Existing root combined-round verification, database reservations and metadata workers remain undisturbed.

## Authority, inputs and installed behavior

Read the selected `metadata-baseline-policy-decision-cloud-2026-10-26.md`, transfer recovery constraints, actual `apps/web/scripts/recovery/{registered,history,replay,local-guard}.ts` in the metadata worktree and installed Kit0.31.11/ORM0.44.7 source. Preserve all original canonicalSQL0000–0012, inherited snapshot0000–0002/journal bytes, historical ledgers and A2/B1 artifacts. Publishing0013 stays reserved/excluded; this protocol grants no future numbering.

Current `registered.ts` deliberately throws before execution and requires a13-entry reconstructed history. Do **not** remove that blocker or adapt Policy A's synthetic journal requirement to B. `history.ts` verifies unchanged original3-entry journal and inherited IDs; leave it intact. `replay.ts` sends each frozen SQL file via `connection.query` and captures catalogs, but does not implement the proposed durable canonical execution ledger or explicit per-file transaction/restart protocol.

Installed ORM `readMigrationFiles` reads the journal, splits exact `--> statement-breakpoint` text, and hashes file text. PostgreSQL dialect migrator creates Drizzle infrastructure, reads only latest `created_at` as pending-work boundary, then executes pending statements and inserts hash/time rows in a session transaction. Installed Kit chooses `pg` when available, then`postgres`; `pg` migration binds its adapter and `postgres` uses its adapter transaction. Kit's generic transaction proxy can return caught errors in a result array; process success alone is not execution proof. The observed A2 driver was`postgres`, not a guarantee future package resolution will stay so.

This protocol is deliberately separate: **canonical file ordinal+exact hash**, not guessed generation timestamps, determines execution. No synthetic Drizzle rows are written and no new journal is made to pretend0003–0012 snapshots existed. P4's new ledger records only SQL this installer actually commits. Existing ledger evidence enters an immutable adoption attestation, never a fabricated execution row.

All source pins/tool versions/driver resolution and canonical17-input hash manifest must be refreshed and frozen before any later code grant. Read-only installed-source reasoning here is not native transaction/rollback evidence. Current corrected0004 is frozen; archived malformed IntelligenceSQL is not imported. No producer/application changes belong in P4.

## Three distinct records

### A. Canonical manifest — input identity

Versioned immutable manifest binds exact ordered13tuples `(ordinal0..12, canonical relative filename, SHA256 of raw bytes)`, original inherited snapshot/journal hashes, reviewed SQL-only semantics specification, transaction-admissibility review for those exact file hashes, application/source pin and installer/protocol version. Canonical source root is explicit; reject symlink/path escape, extra/missing/reordered files,0013, changed bytes or duplicate identity. Read file bytes once into memory, hash/verify **before** execution and send exactly those decoded bytes without rewriting SQL/breakpoints/identifiers.

No generated baseline CREATE SQL, prospective tool journal/snapshot or arbitrary CLIfile can enter this manifest. Old canonical manifest and new installer source manifest have separate hashes. No timestamp is substituted for file identity.

### B. New canonical execution ledger — only actual committed work

Proposed root-central database infrastructure namespace: `slowlane_install`. New relations, names/types/constraints below are **schema proposals requiring independent root review before code**, not approved additions to canonicalSQL:

- `slowlane_install.installations`: singleton per database/lineage identity; protocol version; canonical manifest hash; base adoption attestation hash nullable; immutable base prefix (`-1` fresh or verified0..12); origin evidence digest; created-at server time. Insert once, never update/rebase. Database name/OID/role are observed evidence, not globally immutable identity; database copy/restore requires a fresh reviewed identity attestation.
- `slowlane_install.canonical_executions`: installation ID; ordinal; exact filename/hash; predecessor record digest or base-attestation digest; installer source/driver/protocol version; server committed-record time; execution record digest. Unique installation+ordinal and exact filename, FKinstallation. Only insert after actual canonicalSQL succeeds in the **same transaction**. No pending/running/success status that can be mistaken for commit; committed row presence is the evidence. No bootstrap rows for adopted prefixes.

Record digest covers immutable identity/order/content fields using a versioned canonical encoding. Server timestamp is observation metadata, not historical generation/adoption proof. A hash chain is integrity evidence, not a digital signature or permission. Exact row definitions, constraints and append-only enforcement must be implemented through reviewed installer-owned DDL; forbid UPDATE/DELETE through packageAPI, and propose database immutability triggers or restricted installer-role privileges under that separate schema review. Owner/superuser can still tamper; never claim absolute tamper-proof security.

No use of `drizzle.__drizzle_migrations`, Billing ledgers or application tables as the new execution ledger. Do not append fake original rows, mark a generated baseline applied, reset identities or translate prospective timestamps into historic `created_at`. The original Drizzle schema/rows/sequences remain byte/value-observed history.

### C. Immutable adoption attestation — observed existing boundary

Separate root-reviewed content-addressed file artifact, not a SQL execution row. Fields: schema version; attestation ID/contentSHA256; canonical/protocol/policy/source hashes; exact observed target identity and capture time; adopted canonical prefix; raw full original Drizzle ledger capture hash+ordered rows and any other known ledger identities; complete prefix catalog/proof hashes; reviewed equivalence decisions; unsupported evidence/behavior status; explicit current-source/owner review decision; reason adoption is justified. No credential/connectionURL/secrets/raw customer data.

Files are write-once with exclusive creation in a unique root-reserved evidence directory. Preserve superseded attestations; correction creates a new object, never edits old bytes. A root commit/review binds trust; digest alone does not authenticate a caller. An arbitrary suppliedJSON cannot authorize skippingSQL. Runtime uses only an exact root-granted attestation hash and revalidates its bound database/catalog/ledger before creating installation origin. Current target identity mismatch/copy/restore requires separate approval.

Fresh installs need no adoption claim (base-1). A final existing database can be adopted at12 with **zero** canonical execution rows. An earlier verified prefix can be adopted atp, then actual executed p+1..12 receive ledger rows. Never backfill rows0..p. That distinction remains visible in every receipt and future boundary proof.

## Locking, identity and infrastructure projection

One explicitly pinned connection per run. Verify loopback/disposable target identity/owner before any write under a fresh root-issued mode-specific grant. Preserve original native safety restrictions: exact host/port/db/OID/role, noURLquery/fragment overrides, no applicationDATABASE_URLfallback, no production/test-summary/application target borrowing. An old grant file or an existing allowed DB name is not authority.

Acquire a fixed protocol-scoped **session advisory lock** on this same connection using bounded polling of `pg_try_advisory_lock`, not an unbounded blocking call. It coordinates only this installer; external DDL can ignore it, so native grants additionally require root-exclusive database ownership/use. No concurrent app/test/migrator is allowed. Revalidate role/db/manifest, full before catalog and original ledger before each transaction; query changes or unexpected objects stop. Use server time for record timestamps; do not depend on client clock ordering. Pin and check `pg_backend_pid()` continuity at connection acquisition, advisory-lock acquisition, beforeBEGIN, beforeCOMMIT and during same-session postcommit inspection; any unexpected PID change stops as session-loss uncertainty, never continues with a fresh pool connection.

Fresh target starts empty except allowed PostgreSQL default public/plpgsql infrastructure; existing-prefix target starts with its exact attested catalog/ledger. Installer schema bootstrap is a separately committed, reviewed infrastructure transaction after identity/empty-or-adoption proof. If canonical work then fails, that known empty installer infrastructure can remain; do not claim failure left a completely empty database.

Full raw catalogs retain all installer infrastructure. Application-catalog projection may exclude **only** the exact validated proposed tables/keys/indexes/triggers/function/sequence inventory, qualified definitions and expected ownership. Unknown object in `slowlane_install` is a stop, not a namespace-wide exemption. Existing `drizzle` infrastructure keeps its exact independent validation and raw ledger capture. Do not silently broaden catalog.ts's old ignore list. P2's complete routines/extension capture is prerequisite to final admission.

## Per-file transaction and commit semantics

Use one explicit database transaction for **each canonical file**, with no statement-level partial commit. Within it:

1. Reload installation/base/execution chain and original ledger guard; require exact nextordinal/hash and expected prefix catalog beforeSQL. Verify no existing row for this ordinal and no gaps/conflicts. Recheck exact grant/source/hash identities immediately before writes.
2. Execute the frozen file's fullSQL on the pinned transaction connection, preserving function bodies and breakpoints as comments. Do not naively split by semicolon or treat PL/pgSQLBEGIN as a transaction boundary. All statements must succeed. The exact manifest's per-file transaction-admissibility review is required before execution; any command requiring nontransactional execution is rejected pending another protocol, never silently switched to autocommit.
3. Capture/validate the resulting prefix catalog on that transaction, including current coverage/SQL-only checks; reject unexpected/missing structural objects and ledger mutation. Insert one new execution record tied to this exact ordinal/hash/predecessor in the same transaction. Commit only after validation succeeds.
4. After acknowledgedCOMMIT, reconnect/observe if needed and capture the complete postcommit ledger/catalog proof. Write a unique immutable filesystem receipt. Missing filesystem receipt is not proofSQL did not commit: the database execution row is authoritative for this installer.

Canonical0009 `CREATE EXTENSION IF NOT EXISTS pgcrypto` needs explicit target privileges, transactional/extension dependency proof and exact preexisting absence/presence rule. No extension install privilege is granted by this plan. Function-bodyBEGIN in0008/0010 is not evidence of top-level transaction control. Reviewed file hashes make this a finite13-file admissibility decision, not an untrusted arbitrarySQLrunner. Future migrations with CONCURRENTLY/nontransactional effects are excluded until their own protocol.

Independent native proof must establish same-session behavior for the **actually selected** pinned driver. `pg`: acquire oneClient for the whole run and send every lock/query/BEGIN/COMMIT/ROLLBACK directly to it; never pool.query for transaction statements.

For `postgres`/postgres-js, call rootclient`reserve()` once and keep the reservedSQLhandle for the **whole session/advisory-lock lifetime**. Installed reservedSQL has no `.begin` method; rootclient`.begin` may acquire an independent connection. Therefore the adapter implements its own transaction-callback boundary by issuing explicitBEGIN, all callbackSQL/catalog/ledger calls, COMMIT and ROLLBACK **solely through the reservedhandle**. Never combine a sessionlock on reservedSQL with rootclient.begin, and never call root/poolSQL inside that callback. Verify backendPIDcontinuity through those boundaries. Reject nested transactions in this protocol. Do not rely on max1connections to prove binding.

Retain the reservedhandle/acquiredpgClient until the transaction outcome is resolved and the lock is explicitly released. If the connection is lost or outcome cannot be resolved within budgets, failHOLD and close/discard that connection rather than return it for reuse; do not release a handle while an outstanding COMMIT/inspection can still drive another file. A replacement connection used for uncertainty inspection must first prove oldsessiontermination or reacquire the advisorylock on the exacttarget, and has its own observedPID; that is explicit recovery, never silent continuity. Unknown driver/version/resolution mismatch stops. Errors are thrown explicitly; a result array containing an error cannot count as success.

## Finite grant-bound budgets and cancellation

Every future nativegrant binds explicit positive budgets within these proposed hardcaps: connect10seconds; advisory-lock acquisition5seconds; individualSQLstatement30seconds; individualcatalog/ledgerinspection10seconds; percanonicalfile120seconds includingBEGIN/SQL/catalog/ledger/COMMIT; wholerun600seconds; postfailureinspection30seconds total. Grants may lower, never silently raise these caps. Missing/invalid/unbounded budgets reject before connection. This is a proposed localverification budget policy requiring independent review; no currentgrant is issued.

Use one monotonic run clock for scheduling/waitbudgets, grantwallclock expiry for authority and DBtime for executionrecord times. The effective budget for any operation is the minimum of its operation/file/run/grantremainingtime. Set transaction-local PostgreSQL statement_timeout/lock_timeout from remainingbudget on the pinnedhandle before work and never run overlappingqueries on thathandle. Connection acquisition must also use the selected driver's verified finite connecttimeout plus an outer waitguard; an outertimeout alone cannot claim transportcancellation. Catalogcollection must honor an overall catalogbudget across its multiple queries, not reset10seconds indefinitely.

No nextfile/transaction/retry starts after deadline/cancellation/grantexpiry. BeforeBEGIN and immediately beforeSQL/COMMIT recheck authority/budgets; reserve enough remainingtime for boundedcommit+outcomeinspection, otherwise do not start work. Explicit commit inspection itself consumes the definedbudget; it is not an unlimited cleanup exemption. A revoked/expiredgrant allows only its predeclared bounded rollback/outcomeinspection allowance for already-startedwork, no newcanonicalSQL. No automatic retry; after a definitely-uncommitted result a later attempt needs fresh deliberate rootauthorization/grant and revalidation.

- **Cancellation/timeout duringSQL:** stop scheduling, request verified driver/server cancellation only where supported, then attempt boundedROLLBACK on the same pinnedsession. Timeout/cancelrequest is **not rollback proof**. Require acknowledgedROLLBACK plus prefixcatalog/executionrow inspection to classify definitelynotcommitted; lostconnection/failedrollback/insufficientinspectionbudget→HOLD/UNCERTAIN. Never issueSQLretry based on a timeout message.
- **Cancellation/timeout aroundCOMMIT:** commit may have succeeded. Do not classify it as rollback, send a newtransaction on the same handle while COMMIT remains pending, or automatically retryfile. Retire/discard the unhealthyhandle safely, then use boundedidentitychecked recoveryinspection under the advisorylock rules. Exactexecutionrow+matchingpostprefixcatalog proves committed; absentrow+matchingpreprefixcatalog proves notcommitted; otherwiseHOLD. Cancellation cannot promise rollback of acknowledgedCOMMIT.
- **Cancellation/timeout duringcatalog/ledgerinspection:** inspection is incomplete. StopnewSQL/files, preserve prior knowncommitfacts and report HOLD for unresolvedoutcome. No absence conclusion from a timedoutquery or partiallycollectedcatalog. Exhausted postfailureinspectionbudget remainsHOLD and needs separate later authorizedinspection.
- **Latecompletion:** observe outstanding promises/rejections and do not allow their handlers to schedulefiles, change a returnedHOLDoutcome, emit success or write a falseappliedreceipt. Do not release/reuse a session while its operation may still progress; boundedclosing/termination behavior must be proven for the chosen driver. If safe cleanup cannot be established withinbudget, failHOLD with connectioncleanup unresolved rather than claiming session/lockrelease.

Nativecontrols must separately prove backendPIDcontinuity, timeout/cancellation/rollback and lostackinspection using actual selecteddriver on root-owned disposablefixtures. Puretimer/mocks cannot certify transport cancellation or PostgreSQL outcome. No backendtermination, grant or databaseaction is authorized by this plan.

## Failure, uncertainty and restart

- **BeforeSQLfailure:** no canonical execution row; record content-free failure receipt, preserve artifacts, release connection/lock. Bootstrap may remain as explicitly documented infrastructure.
- **SQL/catalog/ledger insert failure inside file:**ROLLBACK the entire file; no execution row for it. Earlier committed canonical files stay committed. ROLLBACK/connection status uncertainty is never relabeled clean rollback.
- **Crash/connection loss before or aroundCOMMIT:** discard connection, do not retrySQL automatically and do not issueROLLBACK on a new session as proof. Within the finite postfailureinspection allowance, on a new identity-checked connection/reacquired advisory lock inspect exact execution row+chain and expected prefix catalog. Rowpresent+catalogmatch→committed; rowabsent+preprefixcatalogmatch→not committed and eligible only for a later deliberately authorized retry. Any row/catalog mismatch, incomplete/timedoutinspection or exhaustedbudget→UNCERTAIN/HOLD. No user-visible success/no-effect assertion without evidence.
- **Receipt-write failure afterCOMMIT:** preserve failure artifact; restart proves row/catalog, emits a new receipt stating recovered committed outcome, never rerunsSQL.
- **Corrupt/gapped/duplicate ledger or modified old Drizzle rows:**stop. NoDELETE/UPDATE, prefix guess, latesttimestamp heuristic, auto-reset or forceflag. Root-specific remediation plan is separate.
- **Per-file partial attempt:** if PostgreSQL transactional rollback holds, no partial file state should remain. A partial catalog is therefore a failed protocol/adoption condition needing investigation, not permission to continue at the next statement. No resumable semicolon cursor.

External append-only attempt receipts distinguish attempted/rolledback/unknown/recovered outcomes. They cannot override database commit facts; filesystem writes and DBcommit are not claimed atomic. Repeated invocation with fully matching base/chain/catalog executes noSQL and leaves both execution and original ledgers unchanged.

## Existing ledger/prefix adoption decisions

Read original rows includingID/hash/created_at and ledger schema definitions/order; preserve null/duplicate timestamps rather than coercing them. Strict mapping uses exact canonical hashes and verified schema, not only latesttimestamp. Unknown hashes, duplicates, missing rows, mixed tool lineage, manualDDL or partial migrations block automatic adoption.

An original known prefix may map ordinal/hash unambiguously even when current journal lacks laterentries; attestation records actual timestamps, never invents them. If ledger claimsprefixp but schema matchesp-1,p+1 or an altered set, reject. If schema matches12 but ledger is absent/incomplete/unknown, this P4 protocol **does not** automatically attest it; root needs a separate database-specific provenance/remediation decision. Observed structural similarity alone is not historical execution proof.

For verifiedprefixp: root-reviewed attestation establishes origin0..p from original evidence; initialize newinstallation with that exact origin hash, and execute onlyp+1..12. For already-final12: create no canonical executions, only separately ratified origin. Bootstrap infrastructure and origin insertion must recheck unchanged ledger/catalog under the session lock; stale attestation rejects. Every installed/adopted base remains distinguishable in later receipts.

## Future-only migration boundary

The generation-only prospective baseline CREATE proposal remains permanently nonexecutable. Original Drizzle `migrate` must not be pointed at prospective history: its latesttimestamp selection can skip/execute the wrong work and does not verify this new boundary.

P4 may provide a **pure boundaryvalidator** but no general future migration executor. Validator requires: final12 exact canonical execution/adoption origin chain; admitted prospective baseline manifest/source/catalog hashes; current full catalog equals that boundary plus exactly known later committed migrations; no unknown objects/ledgers; future migration has root-reserved distinct identity/hash/predecessor and supported transaction protocol. Reject baseline proposal/tag, any canonical0–12 reexecution, any reserved0013, changed lineage, fabricated applied marker or future timestamp shortcut.

Actual future migration numbering/runner/config/ledger extensions require a separate concrete plan after baseline admission. No P4code can turn a validvalidator result into default deployment authority. No app migration script/config changes are included. Baseline metadata generation/no-op tests remain P3, independent of canonicalSQLinstallation.

## Exact proposed source implementation allowlist

This plan must PASS review before root grants code. Proposed code is a **new explicit canonical tool**, leaving PolicyA registered/history/replay commands blocked/unchanged. Under `apps/web/scripts/recovery/` exactly:

1. New `canonical-protocol.ts` — pure manifest/ledger/attestation/boundary schemas and deterministic validation/encoding.
2. New `canonical-protocol.test.ts` — pure ordering/hash/provenance/ledger fraud and future boundary controls.
3. New `canonical-driver.ts` — pinned installed pgClient/postgres-jsreservedhandle whole-session adapter, explicitsamehandle transactioncallback and PIDcontinuity/deadline/cleanup controls; no rootclient.begin or fallback to remote drivers/envloading.
4. New `canonical-driver.test.ts` — injected driver session/transaction/error-path/PIDcontinuity/budget/latecompletion controls, including reservedSQLwithout.begin; no connection.
5. New `canonical-installer.ts` — finite0–12 installation/resume engine, exact installer infrastructure DDL proposal, advisory lock, sameTxSQL+execution row, explicit outcome receipts.
6. New `canonical-installer.test.ts` — deterministic transaction/commit/rollback/uncertain/restart controls using injected adapters.
7. New `canonical-adoption.ts` — read-only inventory/proposal validation and exclusive-write immutable attestation artifacts; adopting existing history requires exact root-granted attestationhash, not arbitrary inputJSON.
8. New `canonical-adoption.test.ts` — stale/unknown/conflicting/missing ledger/catalog and write-once attestation controls.
9. New `canonical-grant.ts` — separate strict root-issued protocol grant validation with exact installer-source/manifest/target/mode/expiry and all finitebudgets/cleanupallowance. No use of old grants to infer new authority; no self-issued grantwriter.
10. New `canonical-grant.test.ts` — pure target/mode/source/hash/path/expiry/old-grant/missingbudget/capexceeded rejection.
11. New `canonical-cli.ts` — dedicated explicit proposal/fresh/upgrade/resume modes; no hookup to existing nativeCLI/default appcommands; no autoexecute on import. Proposal is read-only and write modes require their exact freshgrant. Only `SLOWLANE_METADATA_DATABASE_URL` used for approved native modes, no fallback or credential printing.
12. Existing `vitest.config.ts` — add exactly the five new pure testfiles listed above while preserving existing explicit P1 tests. No native discovery.

No other file, package/lockfile, installed-tool patch, appconfig, domain schema/source, canonicalSQL/historical metadata, existing `registered.ts`, `history.ts`, `replay.ts`, grant/nativeCLI or P1/P2/P3source edits. Read-only imports of already-reviewed pure helpers are allowed without changing those files. New infrastructure projection validation lives in the newprotocoladapter and retains full raw catalogs, not a blanket change to existing catalog ignores. If an additional dependency change is required, stop for an exact amended allowlist before editing.

New ledger/schema DDL is installer-owned proposed code, **not** a canonical migration application approval. Its exact schema/constraints/triggers/permissions must receive fresh root-central source review before any native bootstrap. This plan's source allowlist cannot grant itself a schema write in a database.

## Evidence phases after source review — not authorized now

**Pure source phase:** focused explicit newtests plus existing recoverycontrols, injected adapters only; require positive counts and no native substitutes. Record exact source/driver package versions. Fresh independent Sol source review must inspect state transitions, exact object inventory, grant/path guards and uncertainty handling, not only green mocks.

**Separately planned native fixture phase:** add exactly one future testfile `apps/web/scripts/recovery/canonical-native.integration.test.ts` under a separately approved native-test plan; do not silently add it to the above code phase/config. Root reserves fresh disposable metadata-only databases and grants exact reviewed modes. Never borrow/reset/migrate Billing summaryDB, active combined/app targets, original A2 diagnostic database or production. No old grantreuse. Testtransaction rollback/extension/trigger/driver semantics against actual selected driver, with real server termination barriers only on root-owned disposable processes.

Required later actual evidence:

- Fresh canonical0–12 install; exact final independent catalog/SQL-only definitions+behavior; execution ledger13rows and nooriginalDrizzlerows inserted. Idempotent rerunSQL0/ledgerunchanged.
- Verified preservedprefix2 and at least one laterprefix (for example7), each with genuine original ledgerfixture/provenance, attestationorigin and new rows onlyforp+1..12. Adoptedfinal12 yields0executionrows, retained original ledger and separate attestation. No assumed existing productionmapping.
- Failure injected within a canonical file beforeSQL completion, afterSQL/beforeexecutionrow, afterrow/beforeCOMMIT; prove file atomic rollback and earlierprefixpreservation. Deferredconstraint failure atCOMMIT must not leave a row. Exercise failedreceiptwriteafterCOMMIT.
- Connection loss beforeCOMMIT, duringack and afterCOMMIT; restart resolves only via row+catalog, no blindSQLretry. Actualpostgres-jsreservedhandle and pgClient backendPID must remain constant across sessionlock/BEGIN/SQL/catalog/ledger/COMMIT; a rootclient.begin crossing connection is rejected by controls. Twoinstallerconcurrency/advisory-lock case, staleattestation, externalDDL/unknownobject, corruptedrow/changedoldledger and unsupporteddriver allstop.
- Connect/lock/SQL/catalog/file/run/grantdeadline and postfailureinspection exhaustion; cancellation duringSQL/COMMIT/inspection; observedlatecompletion/rejection; no nextfile/retry afterexpiry and no false rollback/noeffectclaim. Failedrollback or incompleteinspection staysHOLD; a definitelynotcommitted result still requires deliberate newauthorizationbeforeretry. Nativecontrols verify chosen driver cancellation/closing semantics rather than assuming outerPromise timeout stopsSQL.
- Exact installer-schema inventory enforcement; extraobject ininstaller/drizzle namespace stillfails. Bootstrap failure/restart evidence describes knowninfrastructure separately from canonicalstate.
- Prospective baseline artifact passed as executableSQL, generatedtimestamp replacingoldledger, forgedattestation/markapplied, reserved0013 and unknownfuturemigration are rejected with noSQL.

**Admission phase:** independent review of actual receipts, complete final structural/source/prospective parity, P2missingroutine/extension evidence, unsupported behavioral proofs and realtransaction/upgrade results. Root separately admits canonicalinstaller and baselineboundary only after these pass. Production install/adoption/futuredeployment remains a separate database-specific concrete plan/approval, never the effect of a local testgrant.

## Completion boundary

P4implementation completion can mean reviewed source/puretests only while native/ledger/schema/adoption acceptance is pending. CanonicalSQL and historical metadata remain frozen; prospective metadata is a separate generation lineage; originalDrizzleledger is preserved; newexecutionrows represent only this installer's actualcommits; immutableattestations describe verifiedoldboundaries without appliedmarkers. No generation, ledger/schema/bootstrap, nativegrant, live database adoption or productionexecution follows from authoring or reviewing this plan.
