# Independent research-plan contract review

**PASS for the isolated, unbound primitives. No confirmed defect requiring a change before integrating these primitives into a separately reviewed producer path.** This is not approval to activate admission, dispatch, schema, verifier registration, settlement or research feature acceptance.

## Exact reviewed scope

Checkout `/Users/mf/dev/fastlane-backend-next-20261104`, branch `MichaelF/backend-research-protocol-20261105`, HEAD `0dad488c04e06a58f448ee68e2ad4e0bcbe89df3`.

The only working-tree additions at inspection and after checks are:

- `apps/web/src/modules/intelligence/application/pilot-research-plan.ts` — SHA256 `851ee3ffb4b790e071fa990e04ec6a8c5b333640d88c13634632478a8dfdbb63`.
- `apps/web/src/modules/intelligence/application/pilot-research-plan.test.ts` — SHA256 `2e962892edf610554a43f66594c139b0f39a4831ad0387044f24b9dc9fd5f342`.

Read both files in full, the selected design judgment and concrete protocol/schema-seams report, and direct canonical JSON/query-validation dependencies. Checked the current Tavily request settings against the commitment fields. No production import/call sites for this new module or its exported constructors were found outside its test.

## Validated API and invariants

- The plan has strict source/competitor object shapes, closed provider and adapter mappings, bounded safe ordinals, positive bounded target version, lower-case digest shapes and bounded safe key IDs. Unknown/extra fields are rejected rather than copied into content-free commitment data. Source plans are exactly one child; generic Meta storage plans retain the reviewed 1–10 ceiling. This constructor does not purport to enforce the separately required one-selected-target production command.
- Plans are parsed into new objects, sorted by ordinal, checked for an exact contiguous ordinal set and unique request digests, and bound to the research type's target family. Objects, children array and returned plan are frozen. All child properties are primitives, so the shallow freezes cover this closed shape.
- Plan hash binds protocol, research type and all ordered accepted child facts using the existing canonical JSON function. Request-digest uniqueness matches the selected storage design; it is not a claim that a caller-supplied digest is authentic provider authority.
- Reservation intent uses a strict input allowlist and derives provider, count and plan hash. It rejects arbitrary fields including plaintext query, caller count/hash and quota units. Job UUID, config revision and generation are bound in the canonical intent; target/version/query/key identities are bound transitively by the derived plan hash and can be rederived from immutable children. The digest is a commitment, not an attestation or capability.
- Source semantic/query/request HMACs are domain-separated and include the closed protocol. Semantic scope binds research type plus trimmed NFKC-normalized query, without mutable job/config/generation/version data. Query/request hashes bind the actual trimmed validated input; request commitment also binds Tavily provider/adapter and current basic-depth, max-10, no-answer/no-raw-content settings. Distinct research types intentionally have different semantic scopes even when the actual provider request is identical.
- Input uses the shared existing query validator, preserving minimum trimmed length 3 and raw input ceiling 500. Returned digest facts contain no raw query or key secret. Empty key material and invalid key identifiers fail closed with unavailable; invalid plan errors expose only fixed local messages.

## Validation and test quality

Completed focused command in `apps/web`:

`pnpm exec vitest run src/modules/intelligence/application/pilot-research-plan.test.ts`

Result: **1 test file, 13 tests passed**. Tests assert a concrete canonical hash, immutability, closed fields/types/providers/adapters, count/ordinal bounds, family mismatch, target-version commitment change, derived intent fields, HMAC separation/key changes, trim behavior, missing secret and shared query rejection. These test actual pure constructors, not mocked acceptance or provider behavior.

Independently recomputed the canonical plan SHA256 with Python `json.dumps(sort_keys=True,separators=(',',':'))` and hashlib: `7528b52bc2d1edf6c35e01f14582efe05519dd9e97ee9f0896ddbeb4ff931298`, matching the fixture.

An initial package-script wrapper invocation was interrupted without a completed test result; only the explicit focused command above is counted as verification. No typecheck or broad-suite claim is made.

## Integration limits retained

The pure API accepts digest-shaped values as data and cannot authenticate their origin, current workspace/owner/grant/config, private transaction authority or persisted child family. Runtime must derive these values from genuine server-owned source snapshots/key material, and SQL/verifier integration must rederive and bind the exact plan and original intent. Do not accept these structs as trusted proof merely because their shape validates.

Key retention/rotation lookup, durable semantic conflict protection, Meta request/semantic digest generation, one-target command admission, source delivery facts, erasure/tombstones, dispatch authorization, aggregate/settlement conservation and bidirectional COMMIT guards remain outside these two files. In particular changing a secret naturally changes hashes; retained-key matching and fail-closed unavailable behavior are still necessary in the eventual admission path. This isolated module does not solve them and does not claim to.

No production admission, provider call, migration, runtime registry or job path was activated. No source/index edits, commits, browser/Clerk/provider or explicit DB operations were performed by this reviewer. Only this requested report was authored. Full research acceptance requires the separately reviewed integrated protocol and native evidence.
