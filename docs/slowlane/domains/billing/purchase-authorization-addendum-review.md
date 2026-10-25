# Independent purchase-authorization addendum review

**Reviewer provenance:** GPT-6.1 Sol, medium reasoning, independent billing reviewer assignment.  
**Reviewed:** `purchase-authorization-addendum.md` against root's supplied manual-authorization contract and the previously reviewed purchase-payment boundary. Independently opened the current [official Stripe hold documentation](https://docs.stripe.com/payments/place-a-hold-on-a-payment-method) on 2026-10-25.  
**Gate: PASS for the root-authorized amendment implementation.** No P1/P2 documentation blocker. This review does not authorize paid effects, production migration or provider enablement without the stated bindings/configuration.

| Required outcome | Disposition |
|---|---|
| `reservePurchase` obtains authorization, never upfront capture | Met. Explicit manual capture, authorization-only backward alias and updated consumer states prevent interpreting authorization as payment/delivery. |
| Authoritative lookup exposes usable authorization and expiry | Met. Full bound amount/currency, capturable amount and provider deadline are verified. Missing deadline fails closed; no fixed authorization duration is assumed. |
| `captureVerifiedPurchase` requires supplier delivery | Met. The unavailable-by-default trusted verifier proves current immutable order/workspace/operation binding, promised output and final durable delivery. Its evidence revision is fenced and retained with the admitted effect. |
| No timer/expiry-triggered capture | Met. Automatic and automatic-delayed capture are disabled. Approaching expiry cannot bypass delivery verification; explicit customer-approved reauthorization preserves provenance and prohibits concurrent collectible intents. |
| Cancel/refund and uncertainty remain safe | Met. Payment locks serialize effects; unknown effects remain unresolved; stable keys/lookup prevent duplicate capture; cancellation cannot masquerade as refund and pending refunds reserve capacity. |
| Financial/credit separation and trusted service access | Met. No purchase effect mutates generation credits, public callers cannot submit settlement authority, and current Identity/Provisioning fences remain required. |

Stripe's reference supports manual Checkout authorization, provider-reported card capture deadlines, `requires_capture`, explicit capture/cancellation and the release of uncaptured remainder on partial capture. The addendum deliberately narrows this to supported full-amount manual authorization with no automatic capture; unsupported methods remain disabled.

Implementation/code-review checkpoints remain mandatory: verify the pinned API actually requests and normalizes the documented fields; ensure durable send authorization is distinct from a worker lease and cannot be reused after pre-send revocation; test that every old consumer treats `authorized` separately from `paid`/delivered; and retain exact binding/amount/currency checks on authoritative captured evidence. Missing evidence verifier or transactional identity binding disables capture. Real concurrent-session PostgreSQL verification remains pending root's isolated environment; fixtures are not live-payment evidence.

No code, migration, capture, refund or repository mutation was performed by this reviewer. Root's explicit concurrent amendment authorization is the implementation authority; this is an independent document review.
