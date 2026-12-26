# Social production decisions · POL

**NO-GO for both modes.** This engineering contract follows #231 and
[social-post-ports.md](social-post-ports.md). It specifies behavior to test
on isolated data. It grants no workspace access, deployment, provider spend,
commercial approval or production rollout. The approval register below is empty.

## Who may act

Use the current Clerk session, trusted mapping and workspace membership.
For ordinary requests require the enabled Dataset binding and membership
even for brand_only. Check each grant independently in the same transaction.

| Operation | Minimum authority |
| --- | --- |
| Read status, defaults, permitted bodies or export | read plus applicable live source, validation and selection checks |
| Create a brief | write, also read before returning an existing head on replay |
| Edit, adopt, select or accept | write and read |
| Probe capabilities, obtain a paid quote, submit or preview, including recovery | generate and read |
| Confirm a preview | generate, read and write |
| Archive or erase | current member with write, even after unbinding, no content in response |
| Change grants | authenticated workspace owner with the current binding, auditable expected-version update |
| Dispatch | scoped service and revalidated initiator, grants, binding, rollout, current inputs and rights |
| Settle or purge | scoped service with durable evidence, independent of fresh dispatch authority |

A generate grant never grants confirmation or publishing. Keep the v1 private,
no-store capability shape and Identity errors. GET cannot reserve or invoke a
provider. A changed replay conflicts. Same operation, quote, inputs and actor
return existing status without another hold. Return current authorized heads
with their current checks for the original context. If superseded and still
authorized to see metadata, return only the superseded run contract. Deny
revoked access. Do not expose obsolete drafts, selections or findings.

## Requests and mode health

Preserve original v1 hashes. Do not retry a different hashing scheme on
mismatch. Persist or derive the version unambiguously before verification.
For new v2 requests hash canonical, server-owned text pins including requested
and served identities, provider routing, approved text version, tokenizer,
prompt, schema, input limit, context window and framing. RAG also hashes the
approved embedding identity, version and dimensions. Never include secrets.
Use that identity for issuance and verification. A retrieval-only change
must leave text-only work valid. Keep the rest of the signed request bound.

Require matching mode, platform, workspace, deployment, model identity,
stage plan and settlement version. Validate worker and settlement evidence
independently. Reject missing, future, stale or failed checks. A text-only
worker cannot attest retrieval health. Stop new admission and dispatch on
disablement, while continuing settlement, expiry and authorized cleanup.
A source denial affects the relevant operation, never unrelated healthy work.

## Funding and resolution

All four prices, negative-result treatment and spending ceilings require
dated Billing and funding approval before live work. Require an active funded
subscription and exact request-bound quotes. Preparation including recovery,
generation, refinement and validation have fixed output counts 1, 3, 1 and 1.
Per-action affordability does not promise sufficient funds for a whole run.

| Evidence | Required handling |
| --- | --- |
| No approval or known impossible inputs before submission | Deny new work before reservation or paid calls |
| Verified complete delivery under the approved original policy | Capture once against the existing hold |
| Verified terminal failure under that policy | Release once |
| Negative preparation, local block, exhausted checker, invalid reply or partial set | Record distinct outcomes and apply an explicit original policy. Without one keep pending for review |
| Submission intent with unknown effect, lost response or missing proof | Fence, alert and reconcile. Never infer failure from timeout or redispatch |

Late proof must be independently authenticated and tied to the original
workspace, actor, operation, reservation, request and input hashes, attempt,
lease, operation version, provider identity and receipt. Use approved historical
verifier pins, including SOCIAL_SETTLEMENT_HISTORY where applicable. Reject
mismatches and contradictory evidence. Commit one version-checked decision
and ledger effect. Replays produce no second effect. Stop rollout on stuck
holds and page the named operator.

Quarantine revoked sources immediately, purge diagnostic partials within
24 hours or earlier under policy, and erase unshared raw inputs, excerpts,
derivatives and findings on authorized erasure. Preserve only authorized
financial proof and noncontent replay protection. Require a backup policy.

## Release register

| Decision | Owner | Recorded approval |
| --- | --- | --- |
| Build, deployment, actor, grants, subject, workspace and exact mode | Release and workspace owners | Pending |
| Text and embedding pins, measured budgets, corpus rights and rubric | Model, Brand and Dataset owners | Pending |
| Four prices, negative outcomes, cumulative ceiling, reconciliation policy | Billing and funding owners | Pending |
| Retention, erasure, monitoring, stop and restore authority | Data and operations owners | Pending |
| Authenticated staging, independent stop and evaluation | QA and two reviewers | Pending |

Keep X and LinkedIn in scope. Freeze exact model pins, policy and rubric
before scoring. Per mode use at least 50 permissioned held-out briefs,
25 or more per platform, and separate negative tests. Include first failures.
Require at least 80% usable with at most minor edits, zero unauthorized
disclosures and zero unsupported material claims in acceptance or export
eligible results. A skipped browser case or an unavailable platform leaves
the gate open. Follow the [runbook](social-generation-runbook.md) and record
[brand_only](verification/social-posts/brand-only.md) and
[rag](verification/social-posts/rag.md) separately. Require explicit approval
before any live spend and a separate decision before activating a named workspace.
