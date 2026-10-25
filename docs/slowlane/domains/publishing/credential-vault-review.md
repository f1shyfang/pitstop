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
