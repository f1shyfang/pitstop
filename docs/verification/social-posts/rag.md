# Social posts with Dataset examples

**NO-GO. Keep production off.** External staging, corpus access, provider
spend, evaluation, deployment and release are `PENDING_HUMAN_APPROVAL`.
An approval for `brand_only` cannot authorize `rag`. This record covers
both X and LinkedIn. An untested platform leaves the release gate open.

## Local verification

The integrated NATIVE baseline is #283 at
`f46e2964dec2e1787f89a5bb11611f53598bb119`. The local QR test revision
is `b65aeebe006a3ea7122844e15f67e3aaf8200444`. All eight native cases
passed with zero skips. The oversized LinkedIn case recorded no submission
intent, no Dataset call and one release of the original hold. Two browser
guards passed with the live authenticated journey deliberately skipped.

On the final integrated revision record the actual SHA, lockfile digest,
migration results and Social posts native PostgreSQL workflow URL. Require
every native file and case, worker concurrency and restart, settlement
rotation, erasure, owner regressions, lint, route types, TypeScript and build.
Replace old evidence whenever a dependency changes.

Use disposable PostgreSQL 18 with pgvector and a database-creating test role.
Set `TEST_DATABASE_URL_UNPOOLED` to the explicit loopback address
`127.0.0.1` with a port, database `test_social_qr` and no URL options.
The first command below identifies the checkout. The browser command runs
only the local approval guards, leaving the paid journey skipped.

```sh
git rev-parse HEAD
pnpm --filter web exec vitest run --passWithNoTests=false --maxWorkers=1 --no-file-parallelism src/test/social-posts/rag.postgres.test.ts
env -u VERIFY_SOCIAL_BROWSER_MODE pnpm --filter web exec vitest run --passWithNoTests=false test-harness/social-posts/rag.browser.test.ts
```

Require eight passing native cases and zero skips. The fixture migrates
fresh databases, authorizes through the owner grant route and obtains
health from the real worker. Clerk sessions, Gateway transport, corpus,
prices and rollout approvals are synthetic. The two browser guard tests
use synthetic settings. A skipped staging test supplies no browser evidence.

| Native case                      | Required result                                                                                                                                                                                                                                                                                         |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read-only discovery              | Private no-store GET denies other actors and omits RAG for wrong platform, sparse or normalized duplicate posts, wrong index, bad dimensions, zero vectors, exhaustion or stop. No quote or model call.                                                                                                 |
| X and the last allowed embedding | Replay preparation, spend the final call once, match requested and served IDs and response ID, check sources, confirm, generate three valid posts and export the accepted text. A fresh RAG quote fails. Revocation blocks export. Erasure after stop removes unshared text and preserves two captures. |
| Revocation after embedding       | Revoking the second supporting recording for a hit prevents checker submission and preview. One call has occurred. Keep the unresolved hold for review.                                                                                                                                                 |
| Queued stop                      | Stop RAG before worker dispatch. A new RAG quote fails. Text work uses the sole slot. Cancelling the old hold releases once without an embedding.                                                                                                                                                       |
| Split configuration              | A worker missing its embedding configuration invalidates RAG health even when the API has matching pins. A renewed check restores it. With Dataset generation disabled the full text-only journey still completes.                                                                                      |
| Exclusions and fit               | An exclusion leaving one known post stops the quote before a hold. Twelve excluded leaders and an oversized hit cannot displace a viable pair. Only the two permitted bodies reach the preview.                                                                                                         |
| LinkedIn approval                | The v2 prompt and two concise same-platform examples with real-width author fingerprints fit, confirm and settle once. The X source is excluded.                                                                                                                                                        |
| LinkedIn overflow                | The worker rejects a known impossible pair before embedding. Require zero intents, transport calls, allowance use and captured units, no preview, a terminal local preflight failure and one release.                                                                                                   |

The last case reproduces a failure on #283. With the synthetic brief, two
mandatory facts, UUID source IDs, 64-character author hashes and v2 checker,
the 16,000-byte input bound includes 12,000 reserved for a 3,000-character
candidate and 100 for framing. The other serialized fields consume 3,858
bytes, leaving 42 for both escaped example bodies. The concise pair uses
27 bytes. The longer pair uses 49 + 36 bytes and totals 16,043. On
`6a233a07` the worker spent an embedding before discovering this overflow.
The updated worker checks a bounded sample of eligible examples before
reserving allowance and checks the actual ranked examples after embedding.
This cannot guarantee a relevant pair or approval for every corpus.
These measurements are fixture-specific.
Measure the full escaped input again for the approved model, subject,
facts, rules, actual corpus, brief and platform. Never truncate evidence,
lower the reserve or substitute a different source mode to obtain a pass.

## Staging requirements

All rows remain `PENDING_HUMAN_APPROVAL`. Record the date, owner,
non-sensitive evidence reference and exact deployment in a restricted
release record. Keep prompts, example bodies, actor details, tokens,
cookies, provider payloads and private outputs out of reports.

| Owners                | Evidence required before release                                                                                                                                                                                                                                                            |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Release and workspace | Exact SHA, deployment, isolated workspace, selected default subject and platform, real Clerk membership, live Dataset binding, independent read, write and generate grants, current Brand attestations and mandatory rules.                                                                 |
| Dataset and model     | Rights and provenance for every supporting recording, current revision and generation, live review, downstream and external processing permission, exact index model and dimensions, query and text pins, provider routing, prompt, schema, tokenizer, framing and all three input budgets. |
| Funding and Billing   | Dated approval for all four prices, explicit negative and partial outcome policy, active funded account, per-run and cumulative ceilings, remaining embedding calls, historical verification policy and reconciliation owner.                                                               |
| QA and operations     | Independent worker and settlement health, authenticated journeys for both platforms, reviewed attempt evidence and ledger, blocked-source tests, bounded queue progress, independent stop, restart, restoration and reauthorization drills.                                                 |
| Data and security     | Retention and backup approval, immediate quarantine, purge within policy, authorized erasure and proof that affected private text cannot reappear.                                                                                                                                          |
| Two reviewers         | Frozen permissioned held-out corpus and rubric, first-attempt results, negative suite and independent evaluations as described below.                                                                                                                                                       |

### Authenticated Studio journey

Obtain separate written authorization for the corpus, spending and stage
before running. Use a fresh browser context, isolated HTTPS staging host,
designated human Clerk sign-in and UI-created workspace. Run once per
approved platform in a fresh private evidence directory. The harness can
approve both preparation and generation up to the specified aggregate cap.
No automatic retries. After any interruption reconcile previous charges
before authorizing another run.
- Set `VERIFY_SOCIAL_PLATFORM` to `x` or `linkedin`. Pin
  `VERIFY_SOCIAL_BRAND_ID`, `VERIFY_SOCIAL_PRODUCT_ID` and
  `VERIFY_SOCIAL_SPEAKER_ID`. For an absent product or speaker use `none`.
- Supply `VERIFY_SOCIAL_WORKSPACE_NAME`, `VERIFY_SOCIAL_WORKSPACE_ID`
  and `VERIFY_SOCIAL_ACTOR_ID`, plus matching `VERIFY_SOCIAL_STAGE_HOST`
  and `VERIFY_SOCIAL_STAGE_ORIGIN` on the approved HTTPS staging domain.
- Set `VERIFY_SOCIAL_BUILD_SHA` to the full commit, `VERIFY_SOCIAL_DEPLOYMENT_ID`
  and `VERIFY_SOCIAL_APPROVAL_REF` to opaque references. Independently
  verify deployment provenance. These labels are supplied by the operator.
- Set `VERIFY_TOOLS_DIR` to the absolute Playwright directory,
  `VERIFY_SOCIAL_EVIDENCE_DIR` to a fresh absolute path outside the checkout
  and `VERIFY_SOCIAL_MAX_UNITS` to the approved total for this run.
  Track the cumulative budget across both platforms separately.
- After approval only, set `VERIFY_SOCIAL_BROWSER_MODE=rag`,
  `VERIFY_SOCIAL_CORPUS_APPROVED=YES` and `VERIFY_SOCIAL_SPEND_APPROVED=YES`
  for the following command.

```sh
pnpm --filter web exec vitest run --passWithNoTests=false test-harness/social-posts/rag.browser.test.ts
```

Sign in and select the approved workspace at Studio Create. Require three
passing tests per run. Retain the redacted result, public control screenshot
and accessibility snapshot. Correlate the run with restricted server evidence
of exactly one permitted embedding, genuine requested and served identifiers,
response ID, matching dimensions and 2–5 distinct eligible relevant examples
on the correct platform. Verify the exact preview signature, confirmed
context, two explicit approvals, three individual validations, selection,
acceptance, exact export and persisted revision. The browser cannot attest
recording rights, Gateway identity or settlement on its own.

Stop RAG independently using the approved operator procedure. Verify no
new admission or dispatch, including queued RAG. Test revocation after
embedding, cancellation, no repeated call, no automatic fallback, pending
receipt handling, authorized erasure and the independent text-only path.
For a separately authorized restoration require fresh health, current
permissions and a new approval before further spend. Leave production off.

### Evaluation

Freeze the rubric and pins before scoring. Require at least 50 permissioned
held-out briefs for RAG, at least 25 per platform, plus a separate negative
suite. Count first failures and report per-platform and overall denominators.
Require at least 80% usable with at most minor edits, zero unauthorized
disclosures and zero unsupported material claims in acceptance- or
export-eligible results. Include sparse, excluded, incompatible, revoked,
oversized, exhausted and mismatched-provider cases. No live scores or
signatures have been collected.

Follow the [production decisions](../../social-production-decisions.md),
[runbook](../../social-generation-runbook.md) and [operations evidence](operations.md).
