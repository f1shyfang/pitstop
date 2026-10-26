# Publishing reusable credential vault — independent review checkpoint

Date: 2026-10-25. Scope: reusable vault only, including its public Advertising entry, keyring port, registered audit, schema/migration and focused tests. Coordinator-assigned independent reviewer role: GPT-6.1 Sol medium; implementation author identified by coordinator as Luna high. No implementation, shared Identity code, git history or credentials were changed. This checkpoint does not approve Publishing's complete workflow; an independent full code review after completion remains required.

## Provenance

Repository: MichaelF/slowlane-publishing, local HEAD `6c1ac72722912d06772d26afddbe845c9660ecd3`. Vault files were uncommitted/untracked during review, so HEAD alone does not identify the reviewed implementation. Exact inspected Git blob hashes:

| Path | Blob |
| --- | --- |
| `apps/web/src/modules/publishing/infrastructure/secrets.ts` | `9cc3918d4fced7a7086336d60f33102f2e791306` |
| `apps/web/src/modules/publishing/infrastructure/credential-vault.ts` | `558084fb1ae41f6a4fbe08eaabf34a18eea1b162` |
| `apps/web/src/modules/publishing/infrastructure/audit.ts` | `d8c3378c2e3405875e1b521027860be6c8ba1a05` |
| `apps/web/src/modules/publishing/application/ports.ts` | `c880d97a49331b4c7cad2e03f9cd2a7f0c7b05a9` |
| `apps/web/src/modules/publishing/infrastructure/schema.ts` | `6a6d5e60cf2a948781608a61932b9bdea8cfa9c0` |
| `apps/web/drizzle/0007_publishing.sql` | `72ba6eb60d0b4c10db28cf7d876f95b7ff5ba85f` |
| `apps/web/src/modules/publishing/infrastructure/secrets.test.ts` | `92329e3e29b5ca1c9d62e798ae99e0ccc755e54f` |
| `apps/web/src/modules/publishing/infrastructure/pglite.test.ts` | `64e35abf555ab5e1884fdc9442fef1be3b2e57f9` |
| `apps/web/src/lib/audit.ts` | `9c2ed5dbdfe688207fc78f121fe16beff509b712` |
| `apps/web/src/lib/auth/workspace.ts` | `73dbf176e9d8f4df57be28c8acf10bc1ba8792aa` |

Read current Identity shared authorization/audit sources directly; Identity candidate `c5ebf852a48513bf55a01fa99ac0bacd9d36b148` is an ancestor of inspected HEAD. Read Publishing contract-alignment ledger as context, without treating its older owner checkpoints as current guarantees.

## Gate: changes required before reusable vault approval

### High — durable public API does not require current authorized authority

`secrets.ts:249–433` accepts any `AppTx`, binding and freely constructed `{actorUserId, actorKind}`. None of store/load/rotate/replace/revoke checks current membership or requires a transaction-bound authorized workspace capability. `credential-vault.ts` exports this factory directly for Advertising. A caller with the binding/reference and a database transaction can receive plaintext via load, including with `{actorKind:"system",actorUserId:null}`. Shared appendAudit validates event shape, not authorization. The current PGlite test demonstrates a system actor succeeding without even creating a membership table.

Caller-side authorization can be a valid design, but its invariant is currently unenforced by this reusable entry. Require an enforceable same-workspace, same-transaction authorization context/capability, or an injected authorization guard invoked by every operation. Reuse current Identity authorization and its workspace lock/current membership rules; do not invent parallel role/version claims. Workers must revalidate their initiating user's current membership and relevant authority, and system audit classification must not bypass that check. Derive audit attribution from the trusted authority rather than accepting an unrelated user ID. Test removed membership, cross-workspace context, wrong actor/worker authority and ownership change before decrypt/mutation.

### High — payload bounds and runtime shape are incomplete

`secrets.ts:95–111` checks truthiness and a few `.length` values, then serializes the entire supplied object. It does not require string token types, an array of bounded string scopes, a valid nullable expiry, or a strict object. For example, a runtime payload with `accessToken:1`, `refreshToken:{}`, `scopes:[]`, `expiresAt:null` passes seal and passes open's truthiness/array check (`:150–153`), returning data that contradicts `CredentialPayload`. One arbitrarily large scope string also bypasses the 64-item count, and extra properties are serialized without a total byte bound. TypeScript annotations do not validate provider/runtime data. Invalid expiry reaches `new Date(...)` and the SQL adapter instead of being rejected at the vault boundary.

Validate one strict versioned runtime payload schema both before encryption and after decryption. Bound token byte lengths, each scope and total serialized bytes; require finite valid nullable expiry with an explicit format. Reject extra properties and unsupported versions. Test wrong primitive types, nonarrays, giant individual scopes, extra keys, malformed expiry, oversized serialized payload and malformed authenticated plaintext. No live provider data is needed.

### Medium — keyring/provider errors escape the safe vault boundary

`secrets.ts:75–79` awaits the arbitrary injected `KeyringPort.getKey` without normalizing exceptions. An adapter throwing an Error containing a secret or provider diagnostic is propagated unchanged by store/load/rotate/replace. JSON/crypto/driver errors are also not consistently mapped to stable safe vault errors. The supplied environment keyring's null result is safe, but the public API accepts other keyring implementations and does not require their errors to be redacted.

Normalize key resolution, format/decryption and input failures to fixed safe error codes/messages at the reusable boundary, without carrying unsafe original messages/causes into browser/log-facing results. Preserve enough stable classification for server callers to distinguish unavailable key, invalid credential and conflict. Test a throwing keyring containing a secret sentinel and assert no returned error text/cause leaks it. This is an error-path risk established by source; no actual credential leak was observed.

### Medium — fail-closed identifier and persisted-format validation is inconsistent

`assertBinding` accepts any 36-character combination of hex and hyphens as a workspace UUID. load uses the same loose reference pattern; rotate and revoke do not validate the reference, rotate omits assertBinding entirely, and expectedRevision is not validated as a positive safe integer. These cases can fall through to database-specific errors. Reads accept a persisted key ID without checking its identifier syntax before calling getKey; custom keyrings are validated only by byteLength, not Uint8Array runtime type.

Use shared canonical UUID validation where available, one consistent binding/reference/revision validator for all methods, and validated nonempty bounded key IDs for active and persisted versions. Require actual 32-byte key material and sanitize lookup failure. Test malformed IDs/revisions, malformed persisted key IDs, wrong key material/type and unsupported persisted versions.

### Medium — generic vault SQL constraints are weaker than the public contract

`0007_publishing.sql:36–51` constrains purpose only by length, accepting purposes outside publishing/advertising/performance; provider/subject/key IDs only have length checks, and sealed_payload has no format-length bound. `schema.ts` does not represent even the SQL payload-version/revision checks or binding index. A future schema-generated migration can therefore lose invariants relative to the hand-written migration.

Align the migration and Drizzle schema on allowed purpose, identifier bounds/formats, supported payload version, positive revision and ciphertext envelope bounds, keeping the generic subject binding independent of social accounts. Extend actual migration tests to attempt invalid direct inserts rather than relying solely on API typing. The absence of a social-account FK is intentional and correct.

## Positive observations and limits

The durable factory uses supplied real AppTx queries, not a process map or fake SQL facade. It generates opaque UUID references, uses fresh 12-byte random AES-256-GCM nonces and authenticates JSON AAD containing workspace/provider/purpose/subjectRef/keyId/version. Ciphertext/tag/nonce are persisted, with no plaintext columns in the generic vault. The public entry is server-only. The generic Advertising subject has no social-account FK. load scopes its row lookup by the complete binding, rejects revoked/expired rows and returns plaintext only through the server API. rotate and replace use revision CAS; rotate's final update also checks nonrevocation. No lost-update defect was established in these paths. Revocation increments revision and blocks subsequent load/replace/rotate; repeated revoke updates again, so callers should not assume idempotent revision behavior.

The audit action is genuinely registered with current Identity safeaudit. Metadata is a strict purpose/operation enum, uses an opaque reference target and is written on the supplied transaction. Successful read audit occurs before plaintext is returned; mutations await audit before returning. A caller must allow errors to abort the encompassing transaction to retain atomicity; catching an audit error and committing the transaction is not covered by the current tests. No plaintext logging, browser serialization or unsafe audit metadata was found in the reviewed files. HTTP/provider/workflow caller paths are outside this vault-only gate and still require the complete review.

## Verification

Ran `pnpm --filter @repo/web exec vitest run src/modules/publishing/infrastructure/secrets.test.ts src/modules/publishing/infrastructure/pglite.test.ts`: **2 files, 6 tests passed**, Vitest 4.1.12, duration 7.03s. The actual 0007 migration is exercised in PGlite. The durable integration test covers Advertising storage without a social account, ciphertext opacity, load, purpose/subject mismatch, rotation to a second key, expiry, tamper, missing key, revocation and registered credential audit. The low-level tests cover workspace/account AAD and tampering. This corrects the preliminary filename-based impression that durable tests were absent.

These tests do not establish current membership authorization, full binding/key/version tamper coverage, strict payload/error redaction, stale rotation/replacement conflicts, concurrent revocation, invalid direct SQL constraints, audit-failure rollback, or server-only caller serialization. PGlite is not a multi-connection native PostgreSQL concurrency proof. No live credentials, provider/network calls, production database or native PostgreSQL were used. Re-review the exact changed blobs and add focused negative tests before approving this reusable vault; the complete Publishing workflow still needs its separately requested independent full code review.

## Re-review checkpoint — 2026-10-25, fixes in progress

This appendix preserves the original findings above. Read `credential-vault-dispositions.md` and directly inspected the revised public wrapper, crypto/durable core, audit, SQL/Drizzle constraints, payload tests, PGlite tests, bound-route tests and current Identity service helper. The following first-read blobs identify this checkpoint; implementation advanced during the review, so these findings must not be presented as a judgment of an uninspected later blob.

| Path (under `apps/web/` unless stated) | First-read blob |
| --- | --- |
| `src/modules/publishing/infrastructure/credential-vault.ts` | `7a1d812e4308e2ddd6ee77a5a449f4355fc24c9d` |
| `src/modules/publishing/infrastructure/secrets.ts` | `9ce69b36906bd067c490e3ea5f08601dcb513b4e` |
| `src/modules/publishing/infrastructure/audit.ts` | `d8c3378c2e3405875e1b521027860be6c8ba1a05` |
| `src/modules/publishing/infrastructure/schema.ts` | `2d5e4aaab20c40d89b2108acd5ab011c747ed2e9` |
| `drizzle/0007_publishing.sql` | `4201958bca0f7e6b9daa73a26496c82402c939c3` |
| `src/modules/publishing/infrastructure/secrets.test.ts` | `76083ad1d31e6ca7e08ec2ae72365bcb334145e3` |
| `src/modules/publishing/infrastructure/pglite.test.ts` | `f3108faac1b3c8a769851aebeaafe15bc946f793` |
| `src/modules/publishing/infrastructure/bound-routes.integration.test.ts` | `c641faeb9218edbbc00520b57e8f34ac74458603` |
| `src/lib/jobs/service.ts` | `63f596e01247ee8c25229ab4c7ef937baed3ddba` |

HEAD remained `6c1ac72722912d06772d26afddbe845c9660ecd3`; shared workspace authorization remained blob `73dbf176e9d8f4df57be28c8acf10bc1ba8792aa`.

### Original findings: closure status

- **Authorization: substantially addressed for the standalone entry, with the pending-operation defect below still open.** The public factory now exposes withWorkspace/withService wrappers rather than arbitrary transaction/binding/actor operations. Both invoke actual Identity authorization helpers and bind workspace/audit attribution inside their transaction. The service helper validates its capability, locks the workspace and rechecks the initiating user's current membership and required owner role. The wrapper introduces no copied authorization algorithm or nested transaction within its own operation. bind overrides any runtime-supplied workspace property with the checked workspace. A handle first invoked after callback completion is rejected.
- **Payload validation: substantially addressed, with the envelope boundary defect below still open.** One strict schema runs before encryption and after authenticated decryption, rejects unknown fields, validates nullable offset-aware expiry, string token types and unique bounded string scopes, and adds UTF-8/serialized bounds. The outer sealed envelope supplies payload version 1. The original numeric-token and oversized-scope examples now reject.
- **Error redaction: closed for the public standalone entry at the inspected snapshot.** Keyring exceptions and invalid key types map to fixed key-unavailable errors without cause; crypto/JSON format errors map to fixed invalid-credential errors. The scoped public entry maps unclassified storage/audit failures to a fixed storage-unavailable error without propagating the original diagnostic. Low-level secrets.ts remains a trusted internal API, not the supported Advertising authorization boundary.
- **Identifier/revision/persisted-format validation: closed for the inspected public contract.** Strict UUID shape, allowed binding/key IDs, supported version, actual Uint8Array key material, envelope bounds, and positive safe revision checks are present; rotate now validates its binding and mutation identifiers. This is runtime validation, not only TypeScript annotation.
- **SQL/Drizzle constraints: closed for the originally identified purpose/format/version/revision/index mismatch.** Both now express the purpose allowlist, provider/subject/key character/length constraints, payload version 1, positive revision, 29..65536-byte sealed envelope and binding index. SQL retains the intended generic Advertising subject with no social-account FK. The original SQL also retains a redundant workspace/id unique constraint not declared by Drizzle; no vault consumer composite FK currently relies on it.

### Remaining High — already-started asynchronous operations outlive authorization scope

At public-wrapper blob `7a1d812...`, withinScope checks active immediately before operation() and after awaiting the entire operation. It neither tracks pending operations nor prevents a durable operation's later database effects after callback completion. A callback can start `const pending = vault.store(...)`, attach a rejection handler, and return without awaiting pending. Store reaches `await keyring.getKey(...)`; a delayed adapter keeps it pending. The callback finally block sets active=false and Identity's transaction callback can resolve/commit. Releasing the keyring then allows the captured store to execute its INSERT and audit before withinScope's final inactive check rejects the result.

This is a source-level counterexample, not a claimed executed exploit. The installed postgres-js transaction handler in `apps/web/node_modules/postgres/src/index.js` closes over its connection and calls c.execute; it has no ended-scope test that would supply the missing vault invariant. The current test only covers an escaped handle whose operation starts after the callback ends, which does not cover this case.

Required fix: track every started scoped operation and settle/drain it before returning from the authorized transaction callback (including callback error paths), and prevent new starts once the user's callback finishes. Preserve rollback on any pending operation failure. Alternatively provide equivalent cancellation/lifetime checks before every later database effect with a proven transaction-completion protocol. Test a gated keyring and an unawaited store on callback success and failure; assert no effects can occur after the authorization transaction ends and that a pending operation failure cannot silently commit partial work. This does not require new Identity authorization logic.

### Remaining Medium — serialization and encrypted envelope caps disagree by 28 bytes

At core blob `9ce69b3...`, validatePayload accepts serialized plaintext up to 65536 bytes. AES-GCM ciphertext has the same byte length, while sealFor prepends a 12-byte nonce plus a 16-byte tag. SQL/openRow allow at most 65536 bytes total, and low-level open caps ciphertext at 65508. Therefore seal can accept a payload that its own open rejects and durable store sends to a SQL constraint failure.

Concrete bounded input: `{accessToken:"\u0000".repeat(10910),refreshToken:null,scopes:[],expiresAt:null}`. Its token has 10910 UTF-8 bytes and passes the inspected token/schema checks; JSON.stringify produces **65527 bytes**, measured with Node. Its sealed envelope is 65555 bytes, exceeding the SQL limit. The null characters matter because JSON escapes each to six bytes; raw token bounds do not prevent the boundary case.

Required fix: use one shared envelope/plaintext limit (65508-byte serialized plaintext for a 65536-byte envelope), or consistently increase every relevant bound. Add a near-boundary accepted roundtrip and the exact counterexample rejected before storage. All errors must remain fixed safe errors.

### Existing-AppTx integration remains unsupported

The new wrappers are standalone transaction owners. They do not support binding to an already existing authorized Advertising/Performance AppTx. No same-existing-AppTx Identity capability/helper is supplied by the inspected code. Consumers needing that integration must remain explicitly unsupported until the requested Identity-owned same-transaction binding is delivered and reviewed. Calling an outer withWorkspace/withService wrapper from inside another domain transaction would open an independent/nested authorization transaction and would not make the caller's work atomic; it is not an accepted workaround. This is a root integration dependency, not a reason to bypass the standalone wrapper.

### Re-review verification and gate

Reviewer run of the combined three focused files with one thread worker was **SIGKILLed**, with no assertion result reported. It is not a pass. Subsequent isolated reviewer runs completed: secrets.test.ts **3 passed**, pglite.test.ts **4 passed**. No further PGlite invocation was started after the coordinator requested a pause for memory pressure. The implementation was advancing during this period, so these executions are bounded signals rather than a frozen final-snapshot verification. The author's reported bound-routes 4-test pass and direct tsc pass were read in dispositions; they were not independently rerun at this checkpoint.

Gate for the first-read standalone snapshot: **changes required**, limited to the pending-operation lifetime and envelope-boundary defects above. The author began changing these files during review; final closure requires reading the stabilized exact blobs and relevant focused results. This appendix does not approve an existing-AppTx adapter or the complete Publishing domain. No implementation/git changes, live credentials, provider requests or native database tests were performed.

## Stabilized re-verification — supplied transaction support and drain fixes

Date: 2026-10-25. HEAD at read: `90d3f3841f892d7ab6723da59f4ba18b2f801378`. Directly read the changed source and regression tests; no new test invocation was started, following the coordinator's memory-pressure pause.

| Path (under `apps/web/` unless stated) | Inspected blob |
| --- | --- |
| `src/modules/publishing/infrastructure/credential-vault.ts` | `fb3040283dd838a55b20e3b2027bb54bd3703b3b` |
| `src/modules/publishing/infrastructure/secrets.ts` | `4f5503afd5be43b7ceed897b08c96a2f75b5ba8c` |
| `src/modules/publishing/infrastructure/audit.ts` | `d8c3378c2e3405875e1b521027860be6c8ba1a05` |
| `src/modules/publishing/infrastructure/schema.ts` | `aa50ccea84675262b79cd7bcb12427143dc1ff72` |
| `drizzle/0007_publishing.sql` | `0872b5ce32274e444ed605ecc33e2360dbb79884` |
| `src/modules/publishing/infrastructure/secrets.test.ts` | `14f5469de55a2e111c0179a5c5d54552090aa670` |
| `src/modules/publishing/infrastructure/pglite.test.ts` | `de208334d040b1b135f44309b7895bcc5ab99966` |
| `src/modules/publishing/infrastructure/bound-routes.integration.test.ts` | `ef1dab2b9ce4ededa6ce3c98f1e6b0bc31231f5a` |
| `src/lib/auth/workspace.ts` | `65ed1e305990d234f662e36bcd2e42f2e038526a` |
| `src/lib/auth/actor.ts` | `3585823ab9df5dd527f48e6e170137b5914e49cf` |
| `docs/slowlane/domains/publishing/credential-vault-dispositions.md` (repository-relative) | `b74378d88ba63754e46863e73804ef8c4cbb0e73` |

### Closed: post-transaction work and envelope mismatch

The original High pending-operation lifetime defect is closed in the inspected implementation: scoped operations register immediately; runScoped stops accepting new work and drains started operations on both callback success and failure before returning to Identity's transaction callback; only then does scope.close invalidate the handle. An already-started gated-keyring store can no longer resume its SQL after the wrapper's transaction completes. The new gated-keyring regression covers successful unawaited work and a failure still pending when drain starts. A narrower failure-retention defect remains below.

The Medium size mismatch is closed. validatePayload now limits serialized plaintext to 65508 bytes, matching the ciphertext bound and 65536-byte envelope after the 28-byte nonce/tag overhead. The exact null-character counterexample is present in secrets.test.ts and rejects before storage. Strict payload, safe keyring/crypto errors, ID/key/revision validation and the generic vault constraints from the previous re-review remain in place.

### Verified: existing user-authorized AppTx overload; service caveat remains

The public `withAuthorizedTransaction(tx, actor, workspaceId, required, run)` uses the landed Identity `requireWorkspaceInTransaction` helper on the exact supplied AppTx. The helper locks the workspace and rechecks current membership/required owner role. It neither opens nor commits another transaction. The resulting scoped operations and their audit use that same tx and runScoped drain protocol. The new regression starts with the actual fixture AppDb.transaction, stores a credential and throws to roll back the consumer transaction. This replaces the previous unsupported status for existing transactions with a **genuine user Actor**.

This overload does not accept or authorize an existing `ServiceWorkspaceContext`; no supplied-transaction service-capability overload is present. A worker must not fabricate/cast an Actor from an initiator ID to enter the user overload. Standalone withService still uses Identity's service capability/current initiator membership/role helper and owns its outer transaction. A worker already inside its own service-authorized AppTx still needs an Identity-backed same-AppTx service binding before that integration can be claimed supported. The dispositions file still describes all existing transactions as unsupported; that paragraph is stale for genuine user-Actor callers and remains applicable to the service-context case.

### Remaining Medium — settled failures are forgotten before drain

At wrapper blob `fb304028...`, createScopeController.track removes a tracked promise from pending on both fulfillment and rejection, but does not retain a rejected outcome. drain records only the rejected outcomes present in its allSettled snapshots. Consequently an unawaited operation that rejects while the user's callback is still awaiting other work is removed before drain starts, and its failure is forgotten. Successful sibling writes may then commit even though the scope had a failed started operation. This contradicts the intended all-started-work rollback guarantee; it is distinct from the now-fixed post-transaction execution defect.

Source-level example: inside one callback, start `void vault.store(binding, invalidPayload)`; let its rejection settle while awaiting other callback work (or a successful sibling store); return normally. track's rejection handler consumes/removes that promise. drain sees no failure and the wrapper returns success. The inspected deferred-failure regression releases its failed key after callback completion, so it does not cover a rejection already settled before drain. No runtime reproduction or new database test is claimed here.

Required fix: retain a first-operation-failure flag/reason independently of the pending set until drain completes (or retain settled outcomes until drain). Test an operation that fails and fully settles before the callback returns, with a successful sibling mutation, and assert the wrapper rejects and outer transaction rolls back. Preserve safe error normalization.

Related Medium callback-failure sentinel issue: runScoped uses `callbackFailure === undefined` to mean no failure. A legal JavaScript `throw undefined`/`Promise.reject(undefined)` therefore gets caught and treated as successful callback completion, allowing already-written state to commit. Use an explicit failure boolean or tagged result, rather than the thrown value as the existence marker. Test a successful store followed by `throw undefined` and require transaction rejection/rollback. These two bounded fixes require no new authorization architecture.

### Current bounded gate

**Changes required** at blob `fb304028...` for failure retention and the undefined rejection sentinel. The prior post-transaction lifetime and 28-byte envelope defects are closed, and the genuine user-Actor supplied-AppTx overload is correctly bound to Identity. No additional implementation, shared code or git edits were made by this reviewer. Retain the earlier independent isolated secrets 3-test and PGlite 4-test evidence with its stated snapshot limits; the coordinator reports author-focused-suite/direct-tsc success, which was not independently rerun here. This is still a vault-only gate, and an independent full Publishing workflow review remains required after implementation is complete.

## Final bounded code verification — rollback findings closed

Date: 2026-10-25. HEAD remained `90d3f3841f892d7ab6723da59f4ba18b2f801378`. Directly re-read the two remaining fixes, their regressions, the supplied-transaction entry, size limit and generic SQL vault definition. Relevant exact latest blobs:

| Path (under `apps/web/`) | Blob |
| --- | --- |
| `src/modules/publishing/infrastructure/credential-vault.ts` | `046bfd7cc85ff79a0c4c3a0cd41908dcb61968e7` |
| `src/modules/publishing/infrastructure/secrets.ts` | `4f5503afd5be43b7ceed897b08c96a2f75b5ba8c` |
| `src/modules/publishing/infrastructure/bound-routes.integration.test.ts` | `15bb8e72ca656d98c2b40bd09ca2f26762db135f` |
| `src/modules/publishing/infrastructure/secrets.test.ts` | `14f5469de55a2e111c0179a5c5d54552090aa670` |
| `src/modules/publishing/infrastructure/pglite.test.ts` | `3f21b26c3f021b7aaa33b7a6a50e88239eac930b` |
| `src/modules/publishing/infrastructure/schema.ts` | `1c025554c357ede3b88396b7572e3b2c71ff4bd0` |
| `drizzle/0007_publishing.sql` | `1916d60dbcc9c94b6f5f971f77a1f27d7cc47585` |
| `src/lib/auth/workspace.ts` | `65ed1e305990d234f662e36bcd2e42f2e038526a` |

**Settled-failure retention: closed by code inspection.** createScopeController now keeps an independent operationFailed flag and first operationFailure reason. A rejection is latched before the tracked promise is removed from pending. drain waits for remaining operations, then rejects from the latched outcome even when that failure settled before drain began. Successful sibling work cannot make that failed scope return success. Error normalization remains inside the scoped operation boundary.

**Undefined callback rejection: closed by code inspection.** runScoped now uses an explicit callbackFailed flag rather than interpreting the thrown value as an existence marker. It drains on callback failure, preserves the original callback failure, and rethrows even when that reason is undefined. Scope closure still happens in finally. The pending-operation lifetime and envelope-size fixes remain present, as does the genuine user-Actor same-AppTx overload through current locked Identity membership authorization.

The new regression source contains an early rejected key request plus a successful sibling store with a rollback count assertion, and a callback throwing undefined with a rejection assertion. Its early-failure scheduling uses a single Promise.resolve rather than explicitly awaiting an observed failure signal; making the before-drain settlement ordering deterministic would strengthen that regression. The undefined test verifies rejection without first writing a row. These are test-strength observations, not remaining code defects in the inspected fix.

### Final vault-only gate and evidence limits

**PASS — bounded independent code review** for the supported standalone withWorkspace/withService wrappers and genuine user-Actor withAuthorizedTransaction entry at the exact blobs above. All findings raised in this vault review are closed at code level. This is not a claim of a fresh all-tests pass or production/native-PostgreSQL concurrency validation.

No new reviewer tests were started during final verification. Earlier independent isolated secrets **3 passed** and PGlite **4 passed** remain evidence for their earlier snapshots only. The coordinator reports an author PGlite **5-test pass before the latest test edits**, and that the latest bound-route rerun was **SIGKILLed**; that rerun is explicitly **not a pass**. The latest failure-latch/undefined regression source was read but not successfully executed under this final review. Complete those focused tests once memory pressure clears before claiming final tested validation.

**Still unsupported:** binding an existing ServiceWorkspaceContext/capability to an already-owned AppTx. Only the genuine user-Actor same-AppTx entry exists; workers must not fabricate an Actor or silently use another outer transaction to claim atomicity. Standalone withService remains the reviewed service path. This integration limitation remains separate from this code-review PASS. Publishing's complete OAuth/jobs/provider/workflow implementation still requires its independent full-domain review when complete. Only this review Markdown was edited; no implementation, git, live credentials, network/provider calls or native database actions were performed by this reviewer.

### Subsequent author-reported validation

After memory pressure cleared, the coordinator relayed these **AUTHOR-REPORTED** results for the current implementation: isolated `pglite.test.ts` **5/5 passed** and `bound-routes.integration.test.ts` **6/6 passed**, using serial thread workers, including the deferred-rejection and undefined-callback regressions. The author also reported the OAuth/provider pair **2 files, 16 tests passed**, and direct `tsc --noEmit` passed. These executions were not performed or independently observed by this reviewer; no new reviewer tests were started. The earlier SIGKILL remains an accurate historical result, followed by these reported successful reruns.

This evidence update does not alter the exact code blobs independently verified above, the bounded code-review PASS, the unsupported existing-service-AppTx integration, or the requirement for independent full Publishing workflow review. The reported OAuth/provider results are contextual evidence outside this vault-only gate.
