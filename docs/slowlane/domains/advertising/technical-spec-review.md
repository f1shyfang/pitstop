# Paid Advertising technical specification review

Author: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning.
Independent reviewer: GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning, separate reviewer managed by coordinator.
Reviewed specification: `technical-spec.md` at `a7bbf64257b7496ca259a6f8f091959c93ec0bbf`.
Initial gate disposition: CHANGES REQUIRED, as relayed by coordinator.
Author revision: `74151b16e6ee37f8219802691b1f172b579beaa1`.
Rereview disposition: APPROVED, independently reviewed by GPT-6.1 Sol (`gpt-6.1-sol`), medium reasoning, as relayed by coordinator. Reviewed revision: `74151b16e6ee37f8219802691b1f172b579beaa1`. All three findings and OAuth wording resolved; no remaining blockers.

| Severity/finding | Author disposition in 74151b16 |
|---|---|
| High: delayed original dispatcher may issue HTTP after recovery lookup reports absence; local fences cannot stop that effect and reopening permits duplicate launch. | Require effective provider-enforced fencing/expiry, OR verified original-dispatcher quiescence followed by authoritative no-effects. Lease expiry/local fences/timeouts/absent lookup are explicitly insufficient. Otherwise preserve unresolved/manual-resolution and duplicate-launch block indefinitely. Added paused-after-reservation → lookup absence → resumed HTTP test. |
| Medium: required account prevents honest offline drafts in fresh unconfigured workspace. | account_id nullable for draft/archived; review/launch require account. Children have composite workspace/campaign/ad-set parentage and inherit account solely from campaign. Explicit attachment/change validation, no silent child recreation, no provisional currency inference. Added unattached hierarchy CRUD/reload/no-adapter-call tests. |
| Medium: inconsistent campaign/account/operation lock acquisition can deadlock confirmation, workers and disconnect. | One global connection → account → campaign → review → operation → step order, sorted IDs, optimistic discovery and locked relationship recheck, nonlocking claim candidate selection, bounded batch invalidation and DB-only retry limits. Added disconnect/confirm/claim/attachment race tests. |
| Wording: OAuth state/code must traverse actual authorization redirect/callback. | Permit only required redirect/callback transport; prohibit logs/general JSON/analytics/unrelated storage; verifier/tokens/vault references remain server-only. |

Next gate: Sol medium authors implementation-plan.md, then independent Sol medium plan review. Root's conditional GO applies only after all planning gates pass; this approval alone does not authorize code.
