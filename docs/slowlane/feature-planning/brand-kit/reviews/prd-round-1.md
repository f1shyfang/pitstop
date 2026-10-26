# Independent PRD review — round 1

Reviewer: `/root/prd_review`, separate from author `/root`. Date: 26 October 2026. Result: **NEEDS CHANGES**, four findings below. Review only; no implementation or tests executed. Model routing was inherited from the parent; no independent provider/model assertion is made.

Reviewed actual `prd.md` SHA-256 `777a659cabb5957e40c62f1ddf7dd8caa992f0fa26dd69df4e38a4453fc9f1bf` and `coverage.md` SHA-256 `f16ea36790f243e4bb2517a8eb20047925e64289d0dabbb66b0fe276fab0a3a2`. Files initially lived outside repository due to author cwd; parent moved them into the intended repository before this report. No content was silently substituted.

Evidence inspected: Brand pinned branch model.ts/media.ts, application brand-service.ts and brand-repository.ts, infrastructure drizzle-brand-repository.ts readContext; Creative pinned infrastructure/brand-media.ts; Brand past-ad-policy-handoff.md; recovery shared-contracts.md and audit-identity-brand-creative.md. Relevant current behavior: context v1 omits products in service mode; product association presently only supports product_image; confirmation fingerprint binds text/audio, not represented name; Creative logo/pronunciation caps1, other collections50; MP4/MOV demo100MiB30s and supported audio10MiB60s are real producer policy. No deployed UI mutation was tested by reviewer.

## Findings

### PRD-R1-1 — Medium — Define product kit resolution while selling service mode

BK7 says service/product switching changes applicable context, and explicit foreign/archived products fail. BK11 also permits resolution of any selected active product. Current `drizzle-brand-repository.ts:370` suppresses all products in service mode. It is unspecified whether an explicit valid active product request in service mode succeeds and ignores service mode or fails. Different consumers can implement incompatible behavior.

Required change: state a deterministic acceptance rule for explicit product resolution in service mode (recommended: reject with conflict/actionable switch-mode message; keep product edit access and data preserved). Trace same rule through spec/plan later.

### PRD-R1-2 — Medium — Tie pronunciation confirmation to represented identity

BK5 invalidates on pronunciation text/audio change but BK1/BK7 permit brand/product name changes. A confirmed recording or phonetic text for an old name could still be marked confirmed and dispatched for the new name. Existing Brand fingerprint does not bind identity, so reuse alone does not satisfy reliable name representation.

Required change: specify name changes invalidate relevant brand/product confirmation, with acceptance examples; confirmation should identify the exact represented name along with text/audio version. Unrelated descriptive edits should not invalidate it.

### PRD-R1-3 — Medium — Separate raw knowledge history from consumer snapshot history and define legacy baseline

BK13 promises every successful knowledge change produces immutable kit revision but calls the history UI “Snapshot history,” while BK11 creates consumer-specific resolved snapshots including time-sensitive promotion/media observations. These are different histories. Current source has aggregate revision without immutable full history, so upgrading cannot reconstruct older revisions truthfully.

Required change: distinguish knowledge revisions (raw saved inheritance modes/content, created by mutation) from resolved consumer snapshots (created at use, include observed time/warnings). Define which histories are exposed and whether both are required; define one labelled adoption baseline at the existing current revision with pre-adoption history unavailable rather than invented. Explicitly exclude temporary preview from persisted consumer/history mutation unless intentionally chosen.

### PRD-R1-4 — Low — Correct source evidence path and past-ad UI precision

Coverage E7 cites Creative `application/brand-media.ts`, but that file does not exist; actual producer is `infrastructure/brand-media.ts`. Coverage says UI suggests image/video allowance and proposes image past ads. Brand `past-ad-policy-handoff.md` explicitly corrects that earlier shorthand: general image uploads and past-ad copy exist, but no explicit image-to-past-ad mutation is connected. The PRD's policy gate is sound, but evidence should preserve that distinction.

Required change: correct path and state general image upload/past-ad wording do not prove an implemented image past-ad association flow.

## Non-findings / design obligations

- Member/owner read/write matches actual shared Identity role vocabulary; no invented editor role.
- Structured palettes, per-product kit, product editing, rule ordering and immutable history are explicitly new requirements, not falsely described as existing source.
- 16KiB current HTTP parser versus historical 64KiB spec must be reconciled in the technical specification; current PRD does not prescribe transport size, so this is a design obligation, not a PRD blocker.
- Existing shared provider/media/native acceptance gaps are candidly retained. Planning approval must not imply their runtime completion.
- Preserving the separate LinkedIn generator and Creative storage ownership is appropriate.

A new full independent round is required after dispositions/amendments. Zero unresolved findings is not established by this round.
