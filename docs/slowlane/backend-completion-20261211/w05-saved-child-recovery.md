# Recover a save from an existing Studio variant

A new copy of a saved Studio variant is a separate draft. A lost response used to leave no way to determine which child had been created, especially after a reload. This change concerns ordinary draft variants. Custom attachments, rendering and publishing retain their own contracts.

## What a repeated save means

A save from the editor supplies a new creation UUID and the parent variant ID. The server validates the request, binds a canonical SHA-256 digest to the actor, workspace, creative, parent, creation ID and normalized draft, and stores the proof on the new variant. Keys use deterministic code-unit ordering. Array and media order remain significant. No new table, migration or backfill is required.

The same creation is serialized under the transaction lock. Current access is required before a replay. An exact first save returns 201. An authorized repeat returns 200 and the same ID and creation receipt. An existing proof is checked before mutable defaults or source versions can reinterpret the original request. Changed inputs, a mismatched parent, a different creator, archival and insufficient proof cannot silently create a second child with that ID. Older callers can still create without a key. The original parent remains intact.

## What survives interruption

The open editor can retry its exact request. A tab can retain a scoped marker containing IDs and the request digest. It does not persist prompt, script, options or media content in browser storage. After a reload the editor can match the receipt on a fresh read or let the user reconstruct the original request. It cannot reconstruct unsaved text from a hash.

An unavailable or malformed marker never authorizes a new save. Where the outcome cannot be reconstructed, the user must review fresh saved state and acknowledge the risk of a duplicate before choosing a separate copy. A new attempt invalidates any earlier readback and confirmation. An exact result discovered during reconstruction leaves a distinct choice to make a separate copy. Removal checks the exact stored value so another attempt's marker survives. A storage failure is reported. Automatic recovery across closed tabs or lost session storage is outside this guarantee.

## Verification

The [twelve source hashes](evidence/w05-saved-child-recovery/source-sha256.json) pin `507d337d74c4b70e02249e959ddaa9db86ad0203` relative to `10a03f1ca13ac21bba43b1f6ca578ca95e115975`. The [log index](evidence/w05-saved-child-recovery/log-sha256.json) retains the failures, early filtered probes, fixes and final runs.

- Four server cases, three client cases and a marker case first failed. Independent review found four additional recovery failures. TypeScript caught nullable parsing. One initial service probe needed a media expiry in its fixture. The locale probe differed under Swedish ordering before the correction. English, Swedish, German and Turkish now agree, including nested metadata.
- Final independent verification passed 25 checks with controlled UI and PGlite boundaries. Route generation, TypeScript and scoped Biome passed with nine warnings. All 286 portable tests passed in eighteen suites. The initial passing test command failed its final clean-tree guard while independent temporary probes were present. The complete command then passed in a clean checkout.
- All 21 native PostgreSQL 17 cases passed using the 44-entry journal. Two concurrent submissions to the mounted variant handler produced one 201 and one 200 for the same child, one creation audit and unchanged Pilot usage and reservations. The suite exercised replay, changed defaults, current membership and archival. The owned allocation returned to zero extra sessions and zero private test schemas.

The native harness controls identity and storage transport. These results do not cover live generation or a signed-in browser recovery across devices.
