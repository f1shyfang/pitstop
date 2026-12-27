# GO-B · Brand-only release decision

**2026-12-26 UTC · NO-GO · PENDING_HUMAN_APPROVAL**

Keep `brand_only` off for X and LinkedIn. No workspace, build, deployment,
live data use or spend is authorized. The missing evidence includes genuine
signed-in staging, a verified recurring worker, approved prices, two-reviewer
evaluation and a rehearsed rollback. This record makes no change to live
state and grants no authority for `rag`.

## Revisions and evidence

| Revision | What was verified |
| --- | --- |
| [NATIVE #283](https://github.com/f1shyfang/pitstop/pull/283) · `be832e7a4b4d06ceab2dddbf7f3927f53ac7b939` | Integration dependency with scoped worker health, owner grant checks and native PostgreSQL suites. Recheck CI on the exact release candidate after any integration change. |
| [Q #284](https://github.com/f1shyfang/pitstop/pull/284) · `062738872c6d3bfa942d11d104b7335d1ba6ff59` | The [Q record](brand-only.md) documents five passing native journeys on merge `9fa856be`. The current head adds the reviewed dependencies. Two browser configuration guards passed. The paid case was skipped. |
| Reviewed integration · `4e146be4d53d2b8629908e7d2f7596d9c70de4c3` | Local offline integration of Q and QR. Five brand-only and eight retrieval native journeys passed. The two mode harnesses passed four offline guards and skipped both live journeys. No deployment was verified. |

The text-only tests used two disposable workspaces, real local worker and
ledger transactions, simulated Clerk and Gateway responses, synthetic
credits and zero Dataset allowance. They covered current heads after edits,
exact replay, obsolete export denial, revocation, cleanup after unbinding,
and release of a cancelled hold under the original settlement policy.
No embedding attempts occurred. Shared tests cover concurrent workers and
scoped health. These results do not establish live model quality, sustained
capacity or actual funding.

## Section 4 release gates

All entries below remain **PENDING_HUMAN_APPROVAL**. No named signer,
rollback owner, authorized workspace or dated approval reference is on file.
Require dated sign-off in the restricted register against the same commit,
build ID, deployment, scope, spending limits and rollback plan. Record only
noncontent references here. Keep credentials and private inputs out of logs.

| Required signers | Evidence needed to change this decision |
| --- | --- |
| Release and workspace owners | Identify the immutable build, isolated HTTPS host, platform, timestamp, exact workspace and actor, Brand profile, product, speaker and defaults. Verify trusted Clerk mapping, active membership, enabled one-to-one Dataset binding, Dataset membership and independent read, write and generate grants. Prove denial after revocation. |
| Brand and model owners | Confirm processing and public-output rights, facts and complete mandatory rules. Freeze the [runbook pins](../../social-generation-runbook.md#staging-and-startup) for deployment, policy, settlement, freshness, model manifest and evidence. Verify requested and served identities, response IDs, transport, prompt, schema, tokenizer, framing and context reserve on approved synthetic staging calls for each platform. LinkedIn requires its reviewed prompt and fresh proof. |
| Billing and funding owners | Verify the actual funding link, paid subscription, approved catalog, credits and cumulative ceiling across exercises. Approve all [four prices](pricing.md), recovery pricing, negative outcomes and late-evidence policy. Demonstrate one ledger effect per operation, crash recovery and owned review of pending holds. Obtain prior data and spend approval for each live action. |
| QA and workspace owners | Rehearse in two isolated workspaces with retrieval disabled and zero example or embedding calls. Run [authenticated staging](brand-only.md#authenticated-staging) separately for X and LinkedIn with a new browser and genuine Clerk sign-in. Verify both quotes and consent, zero-example preview, exact confirmation, three valid variants, selection, acceptance, byte-for-byte export and persisted state after reload. Neither platform has a live result. |
| Data and operations owners | Reverify empty installation, upgrades through the current registered migration 0064, and backup and restore on the candidate. Earlier isolated migrations and restore are supporting evidence only. Verify retention, active erasure after unbinding, backup handling, incident ownership and [scheduled service](operations.md) under load. Require fresh worker and settlement observations per scope, a stop and restart drill, media queue progress and alerts. Never seed successful health manually. |
| QA, Brand, model and two named reviewers | Complete the evaluation below. Record the frozen rubric, policy, model versions, individual decisions, counts and evidence references by mode and platform. |

The offline inventory lists 50 fixture briefs, 25 per platform, **zero
held-out results and zero reviewers**. Quality, disclosures and unsupported
claims are unknown. Require at least 50 permissioned held-out briefs for
this mode, at least 25 each for X and LinkedIn, including first-attempt
failures. Separately test sparse, contradictory or stale facts, prompt
injection, unauthorized context, near copying, stale edits, provider failure
and cancellation. Require at least 80% usable with at most minor edits,
zero unauthorized disclosures and zero unsupported material claims in
acceptance- or export-eligible output. One platform cannot qualify both.

## Stop, recovery and authority

Until a new dated decision clears every gate, keep production disabled.
Even a later GO requires **separate explicit authorization** for one named
internal workspace with retrieval off. Require the authenticated workspace
owner and authorized release signer to approve the exact scoped plan under
the [operator runbook](../../social-generation-runbook.md). Record the
on-call rollback owner and emergency authority before activation.

On stale health, unauthorized access, unexplained spend, stuck receipts or
a safety breach, page the designated operator and use the signed stop
procedure for this mode, or both for a shared incident. Verify the next
capability read removes the affected mode and no new admission or dispatch
occurs. Quarantine invalid sources and block export. Keep expiry,
reconciliation and cleanup running. Preserve original verifier pins,
financial evidence and noncontent replay protection. Capture verified
delivery or release verified failure once. Fence unknown effects without
resubmission. Purge diagnostic partials within 24 hours or sooner under
policy. Require verified remediation, renewed health and fresh authorization
before any restoration under the [production decisions](../../social-production-decisions.md).

## Post-execution review

The revised dependency stack includes case-insensitive UUID exclusions,
read-only Studio recovery when new admission fails, and operator visibility
of current receipts awaiting historical verification. Reconcile the full
reserved ledger separately before rotating policies. A legacy operation
without a first receipt may lack an auditable original policy. Require a
drained queue or independent proof and an authorized resolution. Keep all
ambiguous holds fenced. The decision remains **NO-GO**.
