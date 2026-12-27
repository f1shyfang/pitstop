# RAG release decision for X and LinkedIn

**2026-12-26 UTC · NO-GO. Keep `rag` off.** No production workspace,
actor, deployment, provider spend or corpus use is authorized. All external
approvals are `PENDING_HUMAN_APPROVAL`. A separate decision on
`brand_only` conveys no rights to retrieve or process recordings.

## Evidence reviewed

| Revision                                                                                                  | Scope                                                                              |
| --------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [NATIVE #283](https://github.com/f1shyfang/pitstop/pull/283) · `be832e7a4b4d06ceab2dddbf7f3927f53ac7b939` | Integrated worker, ranking and pre-embedding fit corrections                       |
| [QR #285](https://github.com/f1shyfang/pitstop/pull/285) · `d7b33e2a5a5735110976ff93b0f8e21bf58756ba`     | [RAG verification record](rag.md) and staging harness                              |
| Reviewed integration · `4e146be4d53d2b8629908e7d2f7596d9c70de4c3`                                           | Offline integration of Q and QR. No deployed build or authenticated staging result |

Eight of eight native RAG cases passed on disposable PostgreSQL with
pgvector. Both platform approval guards passed. The live browser case
was skipped. The worker, permissions, ranking, revision and ledger paths
ran locally with synthetic approvals, corpus, prices, Clerk sessions and
Gateway responses. The checks covered exclusions, the final embedding
allowance, revocation of a supporting recording, split worker configuration,
queued cancellation, erasure and independent text generation.

The LinkedIn v2 fixture left 42 bytes for both escaped example bodies after
reserving 12,000 bytes for the candidate, 100 for framing and 3,858 for the
remaining serialized input. The concise pair fit at 15,985 of 16,000 bytes.
The longer pair needed 16,043. The corrected worker rejected it without a
provider intent or allowance use and released the hold once. The current
preflight checks eligible candidates in pages and requires a fitting pair
before reserving embedding allowance. Ranking may still select different
examples. Recheck their fit and relevance on the approved corpus and preserve
the full reserve.

## Section 4 release gates

Each row is blocked. The responsible owners must supply dated, attributable
approval and restricted evidence references on the same candidate revision.
No approvers, signers or rollback operator are recorded.

| Required sign-off                | Missing evidence                                                                                                                                                                                                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release and engineering          | Immutable build and deployment IDs, timestamp, lock digest, CI and build evidence on the final SHA, fresh and upgrade migrations, backup and restore rehearsal.                                                                                                                    |
| Workspace, Identity and Brand    | One named internal workspace, real Clerk actor, trusted membership and enabled one-to-one Dataset binding, read/write/generate grants, exact default platform and subject, current confirmed facts, processing and public-output rights and complete mandatory rules.              |
| Dataset and corpus owners        | Approved corpus and use window, current revision and permission history for every supporting recording, internal review, downstream and external-model rights. Prove semantic and keyword retrieval, exclusions, live revocation and 2–5 distinct relevant same-platform examples. |
| Model owner                      | Approved deployment, policy and model pins, prompt, schema, tokenizer, framing and measured platform budgets. Verify the index model and dimensions, remaining allowance, exactly one permitted query embedding, genuine served model, provider and response IDs for each stage.   |
| Billing and funding              | Active paid subscription and linked account, four approved [prices](pricing.md), provider and cumulative spend ceilings, original settlement policy for negative or partial work, replay, crash recovery, unresolved holds and one verified ledger effect per operation.           |
| QA and two independent reviewers | Genuine Clerk sign-in on isolated HTTPS staging for X and LinkedIn, both explicit consents, exact preview and confirmation, three validated variants, selection, acceptance, byte-for-byte export, reopen, stop and reauthorization. Complete the evaluation below.                |
| Operations, security and data    | Named trigger and rollback owners, authenticated bounded worker cadence, fresh independent health, queue and spend alerts, incident and restore drills, retention, quarantine, erasure and cleanup under the [operations procedure](operations.md).                                |

The offline inventory contains 50 fixture briefs, 25 per platform, with
zero reviewed results and zero reviewers. Quality, disclosures and unsupported
claims are unmeasured. Freeze the approved corpus, models, policy and rubric
before scoring at least 50 held-out RAG briefs with at least 25 per platform.
Count first failures and report both platforms separately. Require at least
80% usable with at most minor edits, zero unauthorized disclosures and zero
unsupported material claims eligible for acceptance or export. Run the
separate negative suite, including irrelevant retrieval, stale rights,
near-copy, injection, provider failure and cancellation.

## Independent rollback and reconsideration

Before any canary, demonstrate the [signed stop procedure](../../social-generation-runbook.md#workspace-rollout-control)
in isolated staging. Stop RAG on stale health, lost rights, wrong model,
unexplained spend, unsafe output or stuck receipts. Verify GET omits RAG,
new quotes and dispatch stop, and queued jobs create no new submission
intents. Quarantine revoked text. An independently authorized text-only
request must remain usable with zero retrieval calls. Never switch a request
silently. Stop both modes for a shared failure.

Keep reconciliation, expiry and authorized erasure running. Preserve original
policy pins, receipts, ledger evidence and replay protection. Escalate
ambiguous delivery without resubmitting. Verify diagnostic cleanup within
24 hours or the stricter approved period. Require a named owner to confirm
recovery, fresh worker and settlement checks, renewed rights and repeated
evidence for changed dependencies.

A later GO requires a new dated RAG decision and all [production approvals](../../social-production-decisions.md).
Activation still requires separate explicit authorization for one named
workspace, approved build, platforms, limits, time window and rollback owner.

## Post-execution review

The revised dependency stack includes case-insensitive UUID exclusions,
read-only Studio recovery when new admission fails, and operator visibility
of current receipts awaiting historical verification. Reconcile the full
reserved ledger separately before rotating policies. A legacy operation
without a first receipt may lack an auditable original policy. Require a
drained queue or independent proof and an authorized resolution. Keep all
ambiguous holds fenced. The decision remains **NO-GO**.
