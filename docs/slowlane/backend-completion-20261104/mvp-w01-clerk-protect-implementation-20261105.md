# W01 Clerk Protect observation binding — frozen candidate

Recovery checkout HEAD: `2ec457642d6d8e632c53f8ddec47eaf735bb7629`. Exactly four leased helper/test files changed; control.py is unchanged (SHA256 `140f72db52a7c4ed489196b36b51f26f331354964cc694dfb8c4b7c133149fd9`). Existing untracked __pycache__ was left untouched. No branch operation, commit, push, external GET, browser, auth, provider or DB action occurred. All original failed runs, including run04, remain FAIL.

## Grounding

Authority: `/tmp/mvp-w01-clerk-protect-grounding-20261105.md`, its retained private environment/loader snapshot and exact bootstrap-derived report endpoint. Pinned official protectSession.ts revision `700f37569453d3b21c773bbb3ffc05d8035fc776`, source SHA256 `39d88b8cef46a7eb7c97b51c261e6b8e39719ec3199bda92cd9684af27b55432`, lines55–68 defines `/^1-[a-z2-7]{26}-[a-z2-7]{26}$/`. Root and grounding reviewer independently supplied that exact expression. CID is correlation, never instance ownership. No bootstrap source was executed, re-fetched or printed.

## Implemented behavior

Before browser setup, using the already-reviewed TEST publishable-key-derived frontend, the caller performs a fresh credential-free GET of exactly `/v1/environment`, redirects prohibited. Abort deadline10 seconds and streamed JSON ceiling256KiB are internal resource limits; overflow, malformed JSON, changed loader or fetch failure refuses the run. The parser accepts exactly one reviewed head/script/module loader with the configured instance and literal cid/sdkver placeholders. It retains only the safe loader configuration, frontend origin and publishable-key SHA256 in exclusive private0600 `protect-configuration.json`; no key, full environment or bootstrap content is saved.

Each predeclared surface's context ledger observes the actual exact configured CDN loader GET. Only the approved version query is allowed (numeric x.y.z); no credentials, fragment or alternate port. The safe ledger records instance-derived path hash, origin, CID, version, surface and actual response/transport. A report POST is recognized only after that same surface's loader actually finished200. Its HTTPS host must contain the strict CID, and its path must exactly equal the owned configured instance/CID report path. No query, fragment, credentials, alternate port, extra label/path or method is accepted. Safe URL-shape booleans are retained alongside the existing private origin/path hash and distinct `owned-clerk-protect-report` provenance.

A recognized report remains unobserved until an actual response and requestfinished. Only2xx is accepted;4xx,5xx, aborted/failed/missing transport and missing response remain blocking. All other foreign origins retain the sticky unknown behavior. No status-only or suffix-only exemption was added, and no Protect endpoint is invoked by the helper; only normal SDK traffic can supply the observation. The existing auth, loaded UI, session revocation, actor ownership and zero-workspace proofs remain separate and unchanged.

Python independently rebuilds loader/report origins and path SHA256 from retained configuration, strict CID and surface. It rejects changed instance, CID, hash, scheme/port/query/credential metadata, foreign origin, method, loader status/transport/surface and unsuccessful report completion. The lifecycle also compares proof configuration with the exclusive0600 retained snapshot. Completed Protect transport cannot waive pending/unknown auth effects or failed business proof.

## Verification

- Node pure tests:87/87 passed, including actual extracted ledger request/response/finished/failed paths.
- Python pure tests:5/5 passed; Protect negative test covers21 independent corruptions including auth still pending.
- JS syntax, both Python AST parses, Biome formatting and git diff whitespace checks passed.
- No live integration claim. In particular, whether the browser emits requestfinished for the bootstrap before the normal report POST is still a real-run observation requirement. Missing/out-of-order evidence fails closed. Future loader versions/shapes outside the reviewed numeric version/template likewise fail closed.

## Frozen SHA256

- `identity-session-bootstrap.mjs`: `8d20f62b55874328100e0c2fc88e18904d64906c33743317eb83ac54e5ad5f2b`
- `identity-session-bootstrap.test.mjs`: `fa6cd433e66b20049e04b923569032292fa39e13eefde0d9d76d8dc5771d1d0f`
- `identity-session-lifecycle.py`: `ebd50546935d542b6f6a83ff899b5f01fa4634ea337cb40576bf742dc1cc430b`
- `identity-session-lifecycle.test.py`: `161d3576db4e867b59ceb6650bd4abd1e02ea9ca3629785a2fd11ce1df7e57c4`

Independent source review is required before a fresh authorized run. Runtime needs the existing exact two-key adapter, owned TEST configuration and reviewed Chromium/context observer; it does not widen credential handling, alter control.py or disable Protect. Native/browser effects remain Root-coordinated.
