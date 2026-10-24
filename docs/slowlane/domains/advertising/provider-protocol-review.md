# Meta provider protocol amendment review

Author: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning.
Independent reviewer: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning, separate reviewer managed by coordinator.
Reviewed amendment: `provider-protocol-amendment.md` at `44def2662f5b81e37b68dc1fb193d1ad08a8a885`.
Verdict relayed by coordinator: confidential-server OAuth approach APPROVED, subject to the required implementable session binding and scope clarifications below.
Author clarification revision: `f01339d3daf71d2a38218bb38896b5aee2445f6f`. This record does not invent a separate independent rereview of that clarification commit.

| Required disposition | Recorded change |
|---|---|
| Persist an implementable opaque initiating-session binding. | OAuth state record binds to a keyed digest of trusted stable Identity/Clerk server session identity, scoped to the attempt; callback recomputes/matches it. Same actor/different session rejects. Raw session credential/token/cookie is never stored/exposed. Missing trusted stable session/approved key keeps start dependency-blocked. |
| State the actual paused-only capability. | Scope is preparation and provider acceptance of a PAUSED hierarchy only. UI/evidence must use “Create paused campaign”; no activation or implied running delivery. |
| Preserve original activation gap honestly. | Original activation capability is UNIMPLEMENTED/BLOCKED, not merely live-unverified; paused creation cannot count as completion of active-launch acceptance or full original launch scope. |
| Later activation requires a separate gate. | Verified provider mapping and independently reviewed activation-specific explicit confirmation, fresh authorization/account/reference/entitlement/budget/schedule validation, durable idempotency and uncertain-outcome controls. Paused-creation approval never authorizes activation. |

The approved confidential flow retains >=256-bit hashed actor/workspace/provider-bound single-use 10-minute state, exact configured trusted redirect/callback, fresh authenticated account-owner authority checks, server-only confidential token exchange/secret references, and PKCE only when documented support applies to the selected flow. No claim that Meta universally lacks PKCE is approved.

No code was changed by this documentation task. Implementation remains GPT-6 Luna high with independent fresh GPT-6.1 Sol medium code review. Root's scoped conditional GO and the recorded controls govern continuation; no production or live paid effects are authorized for verification.
