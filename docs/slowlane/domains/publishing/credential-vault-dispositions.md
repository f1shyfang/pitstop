# Credential vault review dispositions

Review source: `credential-vault-review.md` (2026-10-25, independent Sol medium).

This records the implementation author's response to that review checkpoint. The reviewer must re-check the changed code and tests before the reusable vault is accepted.

| Finding | Disposition |
| --- | --- |
| Durable API accepted arbitrary AppTx, binding and audit actor | The Advertising entry now accepts neither AppTx nor caller-supplied workspace/actor in an operation. `createCredentialVault(...).withWorkspace(...)` runs the real Identity `withWorkspaceMutation` and provides a workspace-scoped handle only inside that callback; `withService(...)` runs `withServiceWorkspaceMutation`, which rechecks the initiating member and required role. Audit attribution comes from the checked context. The handle rejects use after its callback returns. Existing transactions owned by Performance/Advertising still need an Identity same-AppTx capability export; current Identity only exports transaction-opening helpers. No nested transaction or copied auth check was introduced. |
| Credential runtime payload was not strict or bounded | Seal and decrypt now use the same strict Zod v1 schema: exact keys, string tokens, unique bounded string scopes, and nullable offset-aware ISO expiry. Token/scope UTF-8 bytes and total serialized payload bytes are capped. Unsupported extra fields and invalid runtime primitives reject. |
| Keyring and crypto errors could expose provider details | Keyring exceptions become `CREDENTIAL_KEY_UNAVAILABLE` with a fixed message. The callback-scoped entry maps unclassified storage/audit errors to a fixed `CREDENTIAL_STORAGE_UNAVAILABLE` without cause. Decryption/format failures use `CREDENTIAL_INVALID`; no original cause is attached. |
| Identifier, revision and persisted format validation was inconsistent | Workspace/ref UUIDs use canonical RFC UUID shape; provider, purpose, subject, key ID, revision and sealed format are validated at API boundaries. Rotate/replace use positive safe revision CAS; persisted key IDs and versions fail closed. Key material must be an actual 32-byte `Uint8Array`. |
| SQL and Drizzle constraints did not match the API | Migration 0007 and Drizzle schema now enforce the same purpose allowlist, provider/subject/key character and length bounds, payload version 1, positive revision and 29..65,536 byte sealed envelope. The binding index is represented in both. No social-account FK was added. |

Focused verification after these fixes:

- `pnpm --filter @repo/web exec vitest run src/modules/publishing/infrastructure/secrets.test.ts --pool=threads --maxWorkers=1`: 1 file, 3 tests passed.
- `pnpm --filter @repo/web exec vitest run src/modules/publishing/infrastructure/pglite.test.ts --pool=threads --maxWorkers=1`: 1 file, 4 tests passed, including direct SQL constraint failures and actual 0007 application.
- `pnpm --filter @repo/web exec vitest run src/modules/publishing/infrastructure/bound-routes.integration.test.ts --pool=threads --maxWorkers=1`: 1 file, 4 tests passed, including real Identity workspace binding, current membership failure, purpose mismatch, same-tx audit and post-callback handle rejection.
- `pnpm --filter @repo/web exec tsc --noEmit`: passed after the current vault and schema edits.

The existing-transaction binding remains a specific integration dependency for Performance/Advertising resolution. Exact Identity export requested from the coordinator: a callback-scoped authorization binding that accepts the already supplied `AppTx` and a trusted workspace or service context, proves that context belongs to that transaction under the Identity lock/membership rules, then supplies the vault handle without opening a nested transaction. The separate `withWorkspace` and `withService` wrappers remain usable for consumers that own the whole transaction.
