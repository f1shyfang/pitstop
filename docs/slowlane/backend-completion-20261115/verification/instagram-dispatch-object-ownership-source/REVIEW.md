# Dispatch observation ownership — source-only review

The inspected dispatcher does not store a recursively frozen result snapshot. Its ordinary projection exposes the same mutable result reference held by the private WeakMap. This is a source-level ownership concern; no provider-ID mutation probe, default-dispatch bypass, altered evidence, or native execution is claimed.

`source-manifest.json` pins four exact files and `inputs/` preserves their bytes. Authority SHA256 is `b6e1eea8ca14309eb8890409e8a96aa7776963f2cd45dda740a36ec0286a4e90`. Later author changes need a successor review.

## Exact source behavior

- `instagram-publication-authority.ts:136–147` stores `result: InstagramObservedResult` in `dispatchObservations`.
- The container/media/prerequisite branches construct ordinary result objects and nested `providerReceipt` objects. The initialize branch parses the HTTP response, then constructs `{kind:'container', providerReceipt:{protocol,containerId}}`; it does not freeze that result or its receipt.
- `instagram-publication-authority.ts:1034–1045` freezes only the opaque handle and places the ordinary `result` directly into the registry. There is no recursive freeze, owned-copy helper, or additional schema snapshot at this insertion.
- `instagram-publication-authority.ts:177–182` freezes a new outer projection but assigns `outcome: proof.result`. Thus the projection and the private registry share the same nested object; freezing the projection does not freeze its `outcome` or `providerReceipt`.
- `instagram-publication-types.ts:41–46` defines ordinary observed results through an `Exclude` of the Zod-inferred outcome union. Those ordinary result and receipt properties are mutable types. Only the separate `public_fact` alternative is wrapped in `Readonly` there.
- The public-fact path is narrower: the public observation handle and its primitive-only `fact` are frozen, and the read method returns the opaque public handle instead of an ordinary receipt reference.
- `instagram-publication-outcome.ts` immediately parses a projection into its own local DTO before SQL. That protects its local parse from later changes, but it does not make the dispatcher's stored registry result immutable or stop a handle consumer from receiving the stored reference before a subsequent read. The current ordinary default writer does not itself mutate the projection. No untrusted HTTP endpoint exposing the handle was identified by this review.

## Minimal non-mutating assertion design

Use the existing genuine worker fixture and instrument only the sole completion-writer boundary after the actual closed executor has produced its real opaque observation. Supply the actual capability, operation, phase and observation already passed to that writer; do not register or fabricate an observation, Actor, lease or provider fact. Call `readInstagramDispatchObservation` and then delegate the original writer with all original arguments unchanged.

For an ordinary real container or media observation:

1. Assert `Object.isFrozen(projection)`.
2. Assert `Object.isFrozen(projection.outcome)`.
3. If a provider receipt is present, assert `Object.isFrozen(projection.outcome.providerReceipt)` and recursively assert its owned nested objects/arrays are frozen. A recursive check can walk own **data descriptors** without invoking getters; a `WeakSet` avoids cycles.
4. Read the same handle a second time. If the outcome object identity is shared, assert that shared graph is frozen. A separately owned defensive-copy projection is also a valid design; it must not share mutable objects with the registry.
5. Preserve the original fixture's provider-returned ID and persisted outcome assertions. Make no assignments, change no IDs, and perform no extra provider requests.

Current source predicts the outer-freeze assertion passes while the ordinary result and nested receipt assertions fail. That prediction is not reported as an executed result. Root and Domain own any routine immutability repair and its actual tests.

Terminal-only and original-tuple/read-only predicate tests are prepared separately and remain unexecuted pending their own coordinated native window. This source review makes no approval claim about the author's Creative component.
