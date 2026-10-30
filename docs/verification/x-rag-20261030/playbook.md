# X ingestion, retrieval, and Relay answers

Goal: retain recording ingestion and searchable posts, add a working retrieval-augmented Relay UI with exact source revisions.

Rigor: high for authorization, model disclosure, concurrent call allowance, and stale responses. Reuse the established architecture without migrations or production writes.

## Predicate

A consumer can ask about approved X posts through the production HTTP handler and UI, receive supported statements with server-validated citations, and inspect source text. Empty retrieval spends no generation call. Unapproved, incomplete, deleted, foreign, and externally forbidden posts never enter the model context. Membership, permission, or revision changes suppress an in-flight answer. Cost is bounded by an atomic workspace call allowance, capped context/output, cancellation/timeouts, and zero automatic retries.

## Checklist

- [x] Read poteto-mode Principles and applicable verification leaves.
- [x] Phase A: Frame. Inspect ingestion, storage, auth, retrieval, UI, and model adapter.
- [x] Capture baseline. Datasets 8 tests and infrastructure 18 tests pass before changes.
- [x] Phase B: Design workflow. Compare service-owned answers with separate orchestration.
- [x] Phase C: Implement and measure each unit.
- [x] Unit 1. Domain answer schemas, strict retrieval, citation and source-revalidation harness; verify failure before implementation.
- [x] Unit 2. Bounded model adapter and service-owned answers; verify persisted PostgreSQL behavior, permission races, allowance, and SDK output.
- [x] Unit 3. Authenticated answers API and Relay panel in dataset workspace; verify HTTP and UI behavior.
- [x] Unit 4. Isolated end-to-end run through ingestion, review, indexing, search, answer handler and live model; browser verification at desktop/mobile.
- [x] Phase D: Record each decision and outcome in decisions.tsv as work proceeds.
- [x] Phase E: Review exact diff, run focused checks, report VERIFIED / NOT VERIFIED / INCONCLUSIVE.

## Architecture and tradeoffs

Current flow: recording -> durable validate/sample/extract/classify/embed jobs -> reviewer approval -> eligible search rows. DatasetService owns workspace locks, roles, lifetime call allowance, and lifecycle. The OpenAI adapter owns schema-validated structured output. The web handler owns authentication, origin validation and error envelopes. DatasetWorkspace owns transient view state.

Candidate A keeps answer orchestration on DatasetService. Candidate B introduces separate retrieval and orchestration ports. Choose A for one bounded question/answer, and graft B's stricter generationEligibleSql and pre/post source revalidation. A avoids policy duplication and extra packages. B remains a future option for multi-tool workflows. No new planner or unrestricted agent loop is needed for one retrieval and synthesis. The data shape is a question, platform, retrieval mode, bounded source snapshots, and structured cited statements. Source IDs are assigned by the server. No model-supplied URLs are rendered.

Throughput checkpoint: keep implementation serial because authorization, retrieval and synthesis share one policy seam; delegate only independent read-only designs and final review. No workers share mutations. Existing uncommitted user changes remain untouched.

## Operational boundaries

Key X-pipe was created through OpenAI Platform and saved to ignored apps/web/.env.local with a 30-day expiry. No secret is included here. Testing uses an isolated embedded PostgreSQL database; no shared remote migration or bootstrap is authorized by this playbook. Native PostgreSQL concurrency and live Clerk/browser identity remain separate verification categories.

## Verification verdict

VERIFIED on the isolated synthetic X fixture. The final live run uploaded a real MP4, decoded/sampled it, extracted one X post, classified it, reviewed/approved it, embedded it, searched it in the production browser UI, asked a hybrid question, and opened the cited source. Five provider calls ran within a ten-call test ceiling. The final answer used 334 input and 46 output tokens and followed the supplied fixture source. See live/result.json and live/answer.json; live/desktop.png and live/mobile.png show the production component and CSS.

The baseline had 26 package tests. The final dataset suites cover authorization, strict external-model eligibility, malformed/invented citations, empty evidence, permission/membership/epoch/revision changes, cancellation, provider failure, exact-model retrieval, unused synthesis allowance, and competing final-budget reservations. Separate UI/HTTP/composition tests cover aborts, late responses, sources, error/empty states, origin/auth and private caching. Type checks and targeted Biome checks pass.

The prove-it-works principle changed verification from test-only mocks to a real OpenAI/browser/video run. Foundational-thinking reused the existing eligible revision and permission model before adding the answer UI. Sequence-verifiable-units captured the missing method failure before implementation and checked each slice before integration.

Review outcome: choose candidate A with candidate B's strict generation eligibility and version/epoch fences. Independent review's unused hybrid allowance finding was fixed with per-attempt reservations. Its absolute revocation-before-network concern is resolved as an explicit authorization boundary, not a claim of external recall. No provider call is held inside a database transaction; the final guarded snapshot authorizes one attempt and later changes suppress delivery.

NOT VERIFIED for production deployment, real Clerk account provisioning, native PostgreSQL lock contention, large-corpus retrieval relevance, extraction accuracy on real feeds, multi-turn conversational memory or autonomous publication. Production activation was not performed. Local configuration contains the key, low-cost model selections and a 25-call allowance; DATASETS_ENABLED remains governed by the pre-existing deployment setup. This is a working bounded RAG assistant over the recording-based ingestion pipeline, not an X API crawler or a fine-tuned model.

Mechanical design detector warnings were assessed against the established visual authority. Inter and the existing workspace palette/typography are retained intentionally; no unrelated redesign or DESIGN.md change was made. The added textarea inherits the surface font and citation links open the referenced excerpt.
