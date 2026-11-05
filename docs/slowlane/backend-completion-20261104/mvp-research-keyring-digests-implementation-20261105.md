# Research keyring and digest implementation — 2026-11-05

Implemented only four leased application files in `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`, preserving Root's current committed verifier/base HEAD865ab2ff5a2f93a06fcceca5f25c4872b84de471 and all other work. No branch/index/commit/push, database, browser, provider, auth, environment-secret or default-runtime effects. No repository/admission workflow implemented.

## Exports and exact behavior

New server-only `pilot-research-keyring.ts` exports `parseResearchKeyring(encoded)` and readonly `ResearchKeyring`. It receives the future INTELLIGENCE_RESEARCH_HMAC_KEYRING string as an argument; it never reads process.env. Strict object shape is active/retained only. Limits are16,384UTF8 config bytes,32 total active+retained keys, and each canonical unpadded base64url secret decodes to32..256bytes. Overflow, duplicate active/retained values, missing fields, unknown fields, invalid characters, padding, noncanonical trailing bits and malformed JSON fail closed with a fixed unavailable error. No truncation or single-key fallback. Successful key objects/array/ring are frozen.

Every key ID is server-derived SHA256 of UTF8(`slowlane:pilot-research:key-id:v1`) + one NUL byte + exact canonical encoded secret UTF8. No operator ID/label is accepted. Different secret gives different ID; old retained material preserves exactly its ID/digests. Existing HMAC semantics deliberately continue to use the encoded secret string UTF8, not decoded bytes. Persisted coverage checks remain necessary to reject missing retained IDs; the parser alone cannot inspect DB history and makes no claim to do so.

Existing `pilot-research-plan.ts` adds:

- `researchRequestDigests(clientKey,command,key)`: exact nonwhitespace printableASCII key16..128 (`0x21..0x7e`), separate request-key/command domains, strict user commands source query or exactly one competitor UUID. Source trim and3..500 raw length use existing validatedSourceQuery; competitor UUID canonicalizes lowercase. Config/generation/current target version and caller proof fields are not accepted as user-command inputs. Request-key identity is unchanged by a body change while command digest changes, enabling conflict detection.
- `competitorResearchDigests(input,key)`: semantic scope includes only competitor_ads and one canonical competitor UUID. Provider request digest includes targetversion, actual Meta pageID/APIversion/countries, provider/adapter identifiers, fixed GET, existing field list and limit100. Country ordering/case is preserved exactly, not sorted or uppercased. Provider/config/target-version changes do not alter semantic identity. Input remains one target/page; no fanout/synthesis support added.

Root-approved internal hashing-resource bounds are at most256 nonempty country strings, each at most64characters. They are not ISO validation or a claim of Meta policy; tests deliberately accept a non-ISO string within the bound. No transport or user-facing country input was added or modified. Existing source helper, maxResults10 and query normalization semantics remain unchanged: semantic source NFKC equivalence can coexist with distinct actual provider-query/command bytes.

## Corrected future admission ordering

Root's adopted correction supersedes the earlier plan's placement of every replay inside Billing scope: under current Identity owner/workspace lock, resolve exact durable **read-only replay** and required retained key before entering withAdmissionInTransaction, so provider/config/grant outage does not block an otherwise authorized exact replay. Do not take Intelligence-state/producer locks before Billing prefix. Only new admission enters the prefix and repeats key coverage/request replay/unresolved-scope checks after waits before Billing prepare. Persist the producer receipt before Billing commit's audit. These ordering rules are documented here for Root's forthcoming repository/workflow integration; this pure helper delta does not implement or falsely verify them.

## Validation

- Two focused Vitest suites: **65/65 PASS**.
- Full app `tsc --noEmit --incremental false`: PASS.
- Focused Biome check/format and git diff --check: PASS.
- Independent vector generator retained at `/tmp/mvp-research-keyring-digest-vectors-20261105.py`; pure Python hashlib/hmac/json uses only public deterministic fixture bytes. Six fixed vector outputs match TypeScript: keyID, request-key, source command, competitor command/scope/request. No real secret read.

Tests cover active rotation with retained exact commitments, changed-secret IDs, immutable snapshots, exact byte/key/secret limits and overflow, malformed/duplicate configuration, fixed errors, request-key boundaries/case, changed-body separation, single-target/source-only command limits, existing query trim/NFKC distinctions, UUID normalization, exact target/provider request changes with stable semantic scope, privacy-safe returned commitments, and the approved country resource ceiling. No native SQL/lock/key-coverage/replay acceptance is claimed.

Frozen SHA256 (under `apps/web/src/modules/intelligence/application/`):

| File | SHA256 |
| --- | --- |
| pilot-research-keyring.ts | a4f9d75b91835685d2a2a7de85463f1f263e09fac3e7ae1bece66df9f1d9e4e9 |
| pilot-research-keyring.test.ts | 233bf4cc5d65b4cc54cdac5528b3aff44b0e62fc71ac2508e9362c583992fe2a |
| pilot-research-plan.ts | 201bbe8f75e41f7f6dcc28827b556860bda94a8c8afce63433bae7e80c6973ac |
| pilot-research-plan.test.ts | cf91d55a032aa530757a9c6865dd3ec7e13e316156ab2dae35dcf8c13c7e15f6 |

Independent source review required before integration. Root still owns actual server config binding, persisted missing-key coverage, read-only replay before revoked-grant gate, post-prefix rechecks, cross-key concurrent admission, real transport/capability flow and native proof.
