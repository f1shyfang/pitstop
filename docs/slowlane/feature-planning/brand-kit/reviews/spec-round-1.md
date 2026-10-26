# Independent technical specification review — round 1

Reviewer `/root/spec_review`, separate from author `/root`. Date: 26 October 2026. Result **NEEDS CHANGES**. Full specification and BK1–BK13 trace reviewed. No implementation or tests executed. Model routing inherited, not independently provider-verified.

Reviewed exact SHA-256:

- tech-spec.md `64972e2613b367b0c52e4291d3df2dd9228acb0fd73576eef82b86330b04dbfb`
- prd.md `0a1e178c8d98543a97545644d5afa91db255e9a596516bb1eb1f1318325f9204`
- coverage.md `8e31e94f0d039c6ba2cd020579efd10b51a8bcc5c7188895d365f5932c1a6a5f`

Evidence inspected with git show: pinned Brand media-schema.ts, application brand-media-service.ts, brand-service.ts, infrastructure drizzle-brand-repository.ts and drizzle-brand-media-repository.ts; pinned Creative infrastructure brand-media.ts and creative-asset.ts; pinned Identity contracts.md. PRD round-3 closure read. Actual source confirms separate legacy knowledge/media mutation repositories each increment aggregate revision; legacy workspace media links have unique per-usage collections, with productId valid only for product_image; Creative association engine locks actual rows but requires unique IDs per call and <=50, and raises whole-call failure for any unavailable reference. Identity workspace preferences lack timezone.

## Findings

### SPEC-R1-1 — High — Two competing workspace media stores lack canonical authority/adoption rule

The specification keeps existing workspace brand_media_links but also creates brand_kit_asset_refs with workspace scope for logo/general media/demo. GET/PATCH /kit addresses selectedLogo while legacy POST/PATCH/DELETE /media remains supported, yet no rule says which store supplies workspace inheritance or how the legacy mutations update the new store. A user could detach a logo in Photos while an independent kit reference continues to supply it, or new workspace selection might be invisible to the existing consumer/UI.

Define one authoritative store per workspace group. Prefer legacy workspace links as canonical, with new refs only for product overrides/product pronunciation; alternatively explicitly migrate/bridge both read and write paths atomically. Specify existing logo/general/demo adoption and tests proving legacy attach/classify/detach and kit selection produce the same resolution and one revision. Do not widen existing product-media constraints.

### SPEC-R1-2 — Medium — Workspace pronunciation clear has no reachable command

BK5 requires clearing workspace pronunciation. Specification says clear removes text/audio/confirmation, but PATCH /kit accepts only palette/selectedLogo and new pronunciation operations are product-only. Existing pronunciation PUT is not a clear command: service validators require nonempty text, and audio:null retains text. Reusing current routes cannot satisfy this requirement.

Define a strict workspace clear operation (or extend /kit with the same bounded pronunciation union), including expectedRevision/key, reference removal, fingerprint invalidation, history/audit and compatibility. Ensure set/removeAudio/confirm/clear are distinguishable and testable.

### SPEC-R1-3 — Medium — Product raw editor GET can fail in service mode

GET /products/:productId/kit is specified to return saved modes plus resolved preview, with “preview returns mode conflict.” If the whole response throws409, the product editor cannot retrieve its raw state in service mode, contrary to BK7's explicit editing availability. The separate GET preview already owns the resolution conflict.

Make raw product-kit GET succeed for authorized active products regardless of selling mode; omit the preview or return a typed preview-unavailable substate while retaining raw editor state. Only explicit resolved preview/capture should409. Define archived/foreign lookup behavior separately.

### SPEC-R1-4 — Medium — Optional-media race and cross-usage association batches need deterministic behavior

Capture inspects assets then calls withReadyAssociation. Actual Creative engine throws for the whole call if any asset becomes revoked/stale between inspection and row lock, while BK11 requires optional unavailable refs be omitted with warnings. Specification does not say how to recover that race without failing an otherwise valid capture or repeatedly attempting unavailable optional refs. Also the same asset can legitimately serve different collections/usages, but actual engine rejects duplicate asset IDs per call; arbitrary grouping could reject such a valid resolved kit.

Define bounded locked validation/capture behavior: unique IDs per producer call, each usage policy checked, global deterministic lock order, and optional failure handled by bounded re-resolution or a producer-owned locked-inspection extension rather than silently dropping required refs. State retry exhaustion behavior and ensure one final immutable snapshot/receipt. Add race tests with revocation after inspect, optional versus required, same asset across usages, >50 total refs, and rollback when later batch fails.

## Additional design observations, not new findings

- Shared finalizer across both actual repositories is correctly required, but the plan must enumerate every mutation call site and test exactly-once revision/history/audit rather than wrapping an existing increment and incrementing again.
- New64KiB commands versus legacy16KiB, UTC fallback, new migration allocation, name-bound fingerprint reset and schema2 opt-in are explicitly reconciled.
- Raw aggregate bound8MiB should be monitored: archived products can accumulate; implementation should document a bounded archival representation or capacity behavior so historical growth does not unexpectedly prevent ordinary editing. The PRD does not require unbounded history payloads in a single revision.
- Erasure/consumer integrations and current native/storage acceptance are honest release gates, not claimed available implementation.

A full revised independent review is required after dispositions. No zero-finding gate established by this round.
