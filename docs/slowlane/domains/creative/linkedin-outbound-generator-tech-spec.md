# LinkedIn Outbound Generator — technical specification

Date: 26 October 2026, Australia/Sydney. Status: draft for technical review; no implementation or release claim.

Authority: [product requirements](linkedin-outbound-generator-prd.md), also published as [GitHub issue #23](https://github.com/f1shyfang/fastlane-proj/issues/23). This specification preserves its reviewed scope and LO1–LO13 acceptance criteria. Where this document supplies limits or implementation details absent from the PRD, they are proposed technical defaults.

## 1. Scope and observed baseline

Implement authenticated, workspace-scoped, single-prospect LinkedIn message generation inside Creative Production. Connection-request mode returns three note alternatives; existing-connection mode returns an initial message and two ordered follow-ups. Users review, edit, accept, copy, and export. No LinkedIn account integration, URL retrieval, sending, Brand import, or CRM is required.

Inspected checkout evidence:

- The web application uses Next.js App Router, TypeScript, React, Zod, Drizzle/PostgreSQL, and Vitest. Versions are governed by the repository manifests/lockfile, not this document.
- The users module demonstrates domain/application/infrastructure/presentation layers and dependency injection. Its legacy email identity and response shape are not authority for workspace access.
- The catch-all page renders the Slowlane shell, which dispatches `/studio` paths to Studio. Studio currently uses fixture/browser-storage content. Outbound must use server persistence and must not import those fixtures.
- The current module tree contains only users. [Shared foundation contracts](../../shared-contracts.md) and [Identity contracts](../identity/contracts.md) specify the intended actor, workspace, database, audit, client, and service interfaces. Their existence in documentation does not establish runtime availability.
- Billing recovery documents describe separate branch work and unresolved integration. No usable generation reservation API was verified in this checkout. The billing port below is a required adapter design, not an existing export.

Implementation must first inspect the integrated base and reconcile these facts. Read the installed Next.js guides before writing application code, as required by the web AGENTS instructions. Do not cherry-pick historical domain branches or modify shared ownership as part of this specification.

## 2. Architecture and ownership

Add an `outbound` submodule under Creative, with pure domain policies, application use cases, repository/provider ports, infrastructure adapters, HTTP handlers, and client components. Keep it a modular monolith using the shared database and service capability `creative.jobs.run`.

| Boundary | Responsibilities and narrow interface |
| --- | --- |
| Briefs | Create/revise reusable sender, offer, audience, CTA, voice, and proof; return immutable revisions. |
| Context | Combine brief/prospect facts into a reviewed immutable context snapshot; detect, record, and explicitly resolve conflicts. |
| Drafts | Manage mode-specific slots, candidates, immutable text revisions, current selection, downstream dependencies, and acceptance. |
| Generation/validation | Request durable work; parse structured output; enforce shape, length, claim grounding, warnings, and sequence checks. |
| Usage | Authorize generation, coordinate reservations/settlement, deduplicate requests, and enforce free-validation admission limits. |

Pure domain code must not import React, HTTP, database clients, or model SDKs. Application dependencies include a clock, ID source, transaction-scoped repositories, generation provider, semantic reviewer, job repository, and billing adapter. Provider calls happen outside database transactions. Concrete adapters are composed server-side; never expose credentials or provider configuration to the client.

Proposed use cases: `saveBrief`, `saveProspect`, `createContextRevision`, `requestContextReview`, `resolveConflict`, `createDraftSet`, `requestGeneration`, `saveTextRevision`, `selectCandidate`, `requestValidation`, `acceptRevision`, `exportAccepted`, and `deleteProspect`. Context review uses the same free-validation runner and limits as claim review; it must not become an unmetered auxiliary model path.

## 3. Data model and database invariants

Use UUID primary keys, canonical `workspace_id`, UTC timestamps, and actor provenance. Every tenant table has a unique `(workspace_id,id)` key; all parent references use composite tenant foreign keys. JSON documents are strictly schema-validated on write and read. Immutable snapshots contain content; content-free audit records contain IDs, action, and safe status metadata only.

| Proposed table | Essential fields and constraints |
| --- | --- |
| `outbound_briefs`, `outbound_brief_revisions` | Parent ID, head revision/version; immutable sender, offer, CTA, tone, proof facts, creator. Optimistic head update. |
| `outbound_prospects`, `outbound_prospect_revisions` | Parent ID, head/version, recipient name, role/company, profile reference, fact records. No fetched profile contents. |
| `outbound_contexts` | Brief/prospect revision references, immutable combined facts, content digest, review status/version, human confirmation, deletion parent. Draft-specific snapshot identity. |
| `outbound_context_conflicts` | Context ID, conflicting fact IDs, review version, resolution state; resolution points to a new context, never silently rewrites history. |
| `outbound_draft_sets` | Prospect, context ID, mode, version, current slots and creator. Mode immutable. Context adoption requires an explicit versioned mutation and an exact prospect-identity match. |
| `outbound_candidates`, `outbound_message_revisions` | Draft set, slot, candidate identity, immutable normalized text, code-point count, provenance and generation ID; selected revision references constrained to the same draft/slot. |
| `outbound_acceptances` | Selected text/context revisions, preceding selected revision IDs, validator version, validation ID, acknowledged warning IDs, actor, accepted time. Historical records remain; eligibility is derived, not a sticky boolean. |
| `outbound_jobs`, `outbound_attempts` | Kind, initiator, request/validation identity, cycle, state, attempt count, deadline, lease/fence, provider request key, evidence, available-at. Unique attempt ordinal per cycle. |
| `outbound_validations` | Unique canonical validation identity, latest terminal result or active cycle, findings, source mappings and review version. A failed infrastructure cycle may be retried; completed pass/block results are reused. |
| `outbound_usage_events` | Admission timestamps, job/cycle IDs, generation reservation reference and settlement state, validation counters; no message bodies. |

### Same-prospect context boundary

Persist `prospect_id` on contexts and draft sets. A context references its prospect revision through `(workspace_id, prospect_id, prospect_revision_id)` to a unique `(workspace_id, prospect_id, id)` revision key. A draft references its context through `(workspace_id, prospect_id, context_id)` to a unique `(workspace_id, prospect_id, id)` context key. These constraints prevent same-workspace cross-prospect associations as well as cross-workspace associations. Context resolution produces a new context with the same immutable prospect ID; adopting context cannot change a draft's prospect ID. New recipients require new prospects/draft sets.

Context creation, draft creation, context adoption, and generation admission must verify these identities under the authorized workspace transaction before starting review, reserving credits, or creating jobs. A same-workspace prospect mismatch returns VALIDATION_ERROR with a context field error and no side effects; an inaccessible context returns NOT_FOUND. Composite foreign keys remain the backstop for direct writes. Brief revisions are reusable across prospects and need only match workspace; prospect-specific context never becomes reusable brief data implicitly. Deletion traverses the prospect boundary through these constrained relationships.

Facts have stable IDs, subject, optional structured attribute, value/text, classification (`confirmed`, `hypothesis`, `excluded`), and optional user-supplied source label/URL. Only selected confirmed assertions can support factual claims. Store original conflict statements with their classifications in context history; exclude discarded statements from model evidence.

Input budgets: JSON mutation body at most 16 KiB; names at most 200 code points; fact text at most 1,000; reference URLs at most 2,048; at most 20 facts and 8,000 total context code points. A request may hit the aggregate body limit before per-field limits. Message drafts may be saved up to 10,000 code points to preserve ordinary over-limit edits; larger submissions return field errors while the editor retains unsaved text. Export eligibility still uses 200/800 caps. All strings normalize CRLF/CR to LF; never trim or truncate message text. Reject whitespace-only messages for acceptance. Count Unicode code points consistently with the shared pure policy, including whitespace and combining marks separately.

Connection-request draft sets contain one logical note slot with three initial candidates. Existing-connection sets contain exactly `initial`, `follow_up_1`, `follow_up_2`, initially one candidate each. A whole-set job commits all three outputs atomically or none. Selective regeneration appends one candidate to the requested slot. Never auto-select generated replacements over existing selected text. Initial candidates may be displayed as current drafts, but remain unaccepted until reviewed.

## 4. Context review and conflict resolution

Saving a brief/prospect revision does not silently update existing draft sets. Starting a draft captures their revisions; adopting newer context explicitly creates a new context snapshot and invalidates that draft's acceptance. The UI must surface this distinction.

1. Validate required fields, fact classifications, and aggregate budgets. Deterministically detect contradictory values for the same selected subject/attribute.
2. Request semantic context review under a key containing context identity, digest, and reviewer version. Until it completes, generation is blocked. Review output is either clear or a list of conflicts referencing existing selected fact IDs. Unknown references, malformed output, or provider failure fail closed.
3. Present all detected conflicts and require an explicit user resolution: choose one confirmed assertion, replace with a clarification, or exclude all disputed assertions. No automatic precedence by source, timestamp, or model preference.
4. Resolution creates a new context snapshot retaining resolution provenance. Re-run context checks; required-field removal returns an incomplete state. User confirms the reviewed snapshot before generation.
5. Discovery of a conflict during later generation/validation marks that context blocked under the workspace lock, increments its review version, and immediately invalidates eligibility of every draft that references it. No message may export merely because it was accepted before conflict discovery.

Use context review status/version in every eligibility check, including export. Hypotheses can guide questions but cannot be promoted into claims. Automated semantic review is fallible; the product must show the user's context confirmation and must not imply independent verification.

## 5. Message revisions, acceptance, and export

Text revisions are immutable. Saving/selecting uses `expectedDraftVersion`; changes under the workspace transaction increment that version and invalidate affected acceptance atomically.

- Changing the selected initial revision invalidates that slot and both follow-ups; changing follow-up 1 invalidates that slot and follow-up 2; changing follow-up 2 affects only itself.
- Appending an unselected generated alternative changes candidate history but not the selected dependency chain. Connection-note alternatives have no cross-candidate dependencies.
- An acceptance requires exact current text revision, context identity/review version, active validator version, ordered preceding selected revision IDs, a passing validation result, and acknowledgement of all current advisory warnings.
- Follow-up validation receives actual preceding selected texts for coherence checking. Those texts are conversation context, not evidence that messages were sent, read, or answered; they cannot establish factual claims missing from confirmed context.
- Reaccepting downstream text requires explicit user review. It may reuse a passing result only if its complete dependency identity is unchanged. A completed background validation never accepts text on the user's behalf.

Blocking findings: empty/over-limit text, unresolved placeholders, unsupported/contradicted claims, conflicting context, incoherent references to the selected preceding messages, and incomplete/failed validation. Advisory findings cover generic personalization, stylistic weakness, and vague CTA. Source mappings must point to known confirmed facts; the semantic reviewer must assess whether those facts actually support the claim, not just whether a citation exists.

Export rechecks membership, current revisions, context status/review version, validator version, warnings, and acceptance in one authorized transaction. Single-note export uses only the selected accepted note; single-step copy requires that step's current acceptance. Sequence export requires all three current accepted steps and joins their exact stored text with `\n\n`, in slot order. Return export text through a JSON success envelope; client builds the plain-text download or writes to the clipboard. Fallback selectable text is exposed only from the same eligible response. Copy/export emits usage metadata but never creates a sent state. Previously copied/downloaded text cannot be revoked.

## 6. HTTP contracts

Base: `/api/workspaces/:workspaceId/creative/outbound`. Use the shared success/error envelope, `identityRoute`, `guardMutation`, and bounded strict Zod bodies. Reads join current membership and workspace scope with resource lookup; writes use `withWorkspaceMutation` and its supplied transaction. Owner and member can operate on all workspace outbound resources. Inaccessible objects return NOT_FOUND; role/origin failures follow shared policy.

| Method/path | Contract |
| --- | --- |
| POST `/briefs`, `/prospects` | Create parent and first immutable revision. Returns resource/head version, 201. |
| GET `/briefs`, `/prospects`, `/drafts` | Workspace cursor page, default 20/max 50; deterministic created-at/ID ordering. |
| GET/PATCH `/briefs/:id`, `/prospects/:id` | Read or append revision using expected head version. No implicit draft-context adoption. |
| POST `/contexts` | Capture explicit brief/prospect revisions and selected facts; return context/review state, 201. |
| POST `/contexts/:id/reviews` | Start/attach free context review, 202, or return cached terminal result, 200. |
| POST `/contexts/:id/resolutions` | Expected review version plus explicit resolutions; return new context, 201. |
| POST `/contexts/:id/confirmations` | Confirm exact clear context/review version; 200. |
| POST `/drafts` | Prospect ID, matching context ID, confirmed review version, mode; enforce same-prospect constraint; return new draft, 201. |
| PATCH `/drafts/:id/context` | Explicit new confirmed context ID for the draft's immutable prospect plus expected draft version; reject prospect mismatch before side effects, invalidate acceptance, 200. |
| GET `/drafts/:id` | Current selected text, context state, findings, eligibility, active jobs, and draft version. History paginated separately. |
| POST `/drafts/:id/generations` | Idempotency key, expected version, operation `whole_set` or `slot`, target slot, confirmed context ID, quote token. Return job, 202. |
| POST `/drafts/:id/slots/:slot/revisions` | Candidate ID, expected draft version, text; append/select edited revision, 201. |
| POST `/drafts/:id/slots/:slot/selection` | Candidate revision ID and expected version; explicit selection, 200. |
| POST `/drafts/:id/slots/:slot/validations` | Expected text/context/dependency revisions; request or attach, 202; cached terminal result, 200. |
| POST `/validations/:id/retries` | Expected failed cycle; explicit infrastructure retry only; 202 or attach active cycle. |
| POST `/drafts/:id/slots/:slot/acceptances` | Expected revisions, validation ID, warning acknowledgements; requires terminal pass, 200. |
| POST `/drafts/:id/exports` | Expected version, scope `selected_note`, `step`, or `sequence`; return eligible exact text, 200. |
| GET `/jobs/:id`, `/validations/:id` | Authorized current status/result; no provider secrets or raw errors. |
| GET `/drafts/:id/history` | Cursor page of revisions/candidates/acceptance history. |
| DELETE `/drafts/:id`, `/prospects/:id` | Version-checked deletion; return deleted ID in standard envelope, 200. |

POST `/generation-quotes` accepts mode and operation and returns configured cost, entitlement state, expiry, and opaque quote token before submission (200). Default no configured billing policy means generation unavailable, not free or unlimited. The quote is bound to workspace, operation/mode, and policy version; submission rechecks it. Validation never requires generation credit or a quote.

New-resource creates and provider-work requests accept client-generated idempotency keys scoped to workspace/actor/operation. Persist a canonical body digest: same key/same body returns original result; same key/different body returns CONFLICT. Revisioned writes use expected versions rather than silently replaying changed bodies.

Use VALIDATION_ERROR/400 for malformed input; CONFLICT/409 for stale revisions, unresolved context, validation pending/blocked, or ineligible export, with safe field details. RATE_LIMITED/429 includes the `Retry-After` header. PROVIDER_UNAVAILABLE/503 covers configuration/infrastructure failure. Valid job reads return 200 with domain status even when their work failed. No raw domain code is added to the shared error union without coordinated changes. All responses are private/no-store.

## 7. Durable work and provider ports

Provider-neutral ports: generation accepts a frozen context, mode, requested slots, prior selected texts, prompt/schema version, and stable attempt key; returns structured candidates plus provider request evidence. Semantic review accepts context and optional text/dependencies; returns conflicts, claim-to-fact mappings, blockers, and advisory findings. Treat all inputs as untrusted data, disable model tools/URL access, and parse bounded JSON strictly. Prompt instructions are defense in depth, not the authorization boundary.

Choose an actual provider/model only after configured access, output-format support, cancellation/reconciliation behavior, retention, and evaluation are verified. This document does not assume a vendor SDK or an existing model integration. Keep model/generator/reviewer/settings versions in persisted evidence. Validator version includes prompt, schema, model, settings, and deterministic policy versions; changing any invalidates prior eligibility.

Jobs transition `queued → running → settling → succeeded` for billable generation, or `queued → running → succeeded` for free review, with `blocked | failed | cancelled` terminal alternatives; attempts additionally track `unknown` when dispatch may have occurred without trustworthy completion. Generation is publicly succeeded only after complete valid output, usage settlement, and the authorized publication transaction. Discarded output remains nonterminal `settling` while release/reversal is unresolved, then records its specified terminal outcome; the 120-second provider deadline does not abandon financial reconciliation. Blocked context is actionable, not infrastructure retry. Failed infrastructure validation is distinct from a completed blocking verdict.

Runner entry: a trusted CLI or authenticated internal route under Creative, accepting only bounded controls (max two jobs per invocation), not caller-selected actor/workspace/provider commands. Load job provenance from storage. Use the shared service capability and `withServiceWorkspaceMutation` before model dispatch and content publication. Financial cleanup after membership loss uses only the narrow reconciliation contract in section 9; it does not use a fabricated actor or weaken this content-publication check. Runner startup and scheduler configuration are delivery dependencies; do not rely on user browser polling to execute work.

Lock order: workspace first, then job/draft/resource rows in stable ID order. Candidate discovery may read runnable IDs without locking, but claiming occurs only after acquiring the workspace lock. Store lease token, monotonically increasing fence, attempt key, dispatch state, and deadline. Renew leases during bounded calls. External I/O happens after commit; completion verifies current fence, membership, deletion state, and the precise generation dependency fingerprint below before publishing; unrelated draft-version changes alone do not make output stale. A crash before dispatch can safely retry; a crash after possible dispatch first reconciles stored provider evidence or waits until the attempt deadline. No concurrent locally active dispatch for one identity. Providers may continue remote computation after cancellation; discard late results and do not claim global exactly-once remote execution.

Validation defaults follow the PRD: two running jobs/workspace, ten new identities or explicit retry cycles/rolling minute, at most three provider attempts/cycle, 30 seconds/attempt, 120 seconds/cycle including waits. Context-review jobs share these limits. Admission is transactional under the workspace lock using timestamped usage events; cached pass/block or active duplicates attach before consuming capacity. Reject excess admission with calculated retry-after; no unbounded queue. Acquire an execution slot at admission, release at terminal/expired state, and count expired workers conservatively until fencing/reconciliation permits reuse.

Generation proposed defaults: two active jobs/workspace, five new generation operations/rolling minute, three attempts, 30 seconds/attempt, 120 seconds total. Configurable and separate from validation counters. Automatic retries use bounded backoff within deadline. Structural/semantic output rejection may consume a generation attempt for one corrective re-request, within the same overall three-attempt budget; transport failures share that budget. Context conflicts terminate immediately. Generation output remains unaccepted and must pass user-triggered review before use.

### Generation obsolescence and completion policy

At admission, persist a dependency fingerprint: draft/prospect ID, mode, context snapshot and review version, generator version, requested slot(s), selected revision IDs in those slots, and selected preceding revisions supplied to the provider. Capture a monotonically increasing generation-context epoch on the draft, advanced on every context adoption (including switching back), so changing context cannot revive an older job. For whole-set generation, include all current selected revisions. For first generation, use explicit empty-slot markers. Compare these dependencies under the workspace lock at dispatch and at publication. A generic draft version is only an admission concurrency check, not a completion validity test.

| Change before publication | Required outcome | User charge |
| --- | --- | --- |
| No relevant dependency changed; only acceptance, warning acknowledgement, history, or an unselected alternative changed | Finalize normally. Append candidates without overwriting existing selected text or acceptance. | Settle the quoted successful-generation cost once. |
| Current target text/selection or a supplied preceding-message revision changed | Mark disposition `discard_obsolete_text`; discard all outputs for this job, preserve current edits/acceptance, terminal job `cancelled` after reservation release/reversal is confirmed. | Zero; release reservation or reverse any unsettled-publication debit. |
| Context adopted, its review version changed, or generator version is no longer active | Mark `discard_obsolete_context`; discard outputs, terminal `cancelled` after financial reconciliation. A newly detected unresolved conflict instead records `blocked` with its resolution reason after release. | Zero; release/reverse. |
| Draft/prospect deleted, or initiating member lost access | Mark `discard_deleted` or `discard_access_revoked`; fence publication and cancel remaining model attempts. Retain only content-free reconciliation evidence. | Zero for work not yet published; release/reverse. |
| Output rejected or provider attempts exhausted | Terminal `failed` (or `blocked` for context conflicts); no candidate publication. | Zero; release/reverse. |

Never automatically regenerate an obsolete request: the user must request a new operation against current context and a new quote/idempotency key. The original idempotency key replays the same job and terminal disposition. An unrelated slot edit only invalidates a selective job if that slot was a captured target or preceding dependency. Whole-set output is accepted/discarded as a unit. A dependency edit detected while work is running can mark cancellation requested immediately; bounded provider reconciliation and financial cleanup still finish even if remote cancellation is unavailable.

The publication transaction is the linearization point: under the workspace lock, recheck dependencies/access/deletion, verify acknowledged settlement, atomically expose all candidates and mark `succeeded`. Before that point, staging output is inaccessible from every client read/history/export. Concurrent edits/adoption/deletion/removal serialize with publication under the same workspace lock. If they win, apply the discard policy; if publication wins, the operation was delivered and its successful charge stands. Later edits, membership removal, or deletion do not retroactively refund already published generation. Model provider expenses for discarded work are borne by the product.

## 8. Validation identity and recovery

Canonical identity is a server-computed digest of workspace, draft/slot, text revision, context snapshot/review version, ordered preceding selected revisions, and active validator version. Context-only review uses context identity/digest plus reviewer version. Persist canonical fields as well as digest; never trust a client-supplied digest. Unique identity rows serialize deduplication. Job cycles are separate from results: infrastructure failure permits a new bounded cycle; a completed pass/block result is reused until its identity changes.

At most one explicit retry cycle per identity/rolling minute, counted toward workspace admission. Under the workspace lock, concurrent retry clicks attach to the same new cycle. Client polling/reconnection never resets attempts. Recheck active identity on acceptance and export, not just at validation completion. Rate-limited or unavailable validation retains drafts and stays unaccepted. Deletion or access revocation prevents late work from restoring records.

## 9. Billing integration and failure atomicity

Required billing adapter, to be mapped to the integrated Billing authority before implementation acceptance:

- Quote configured generation price/entitlement without provider effects.
- Reserve capacity/credits under the workspace transaction with stable generation request identity.
- Settle a successful generation exactly once by that identity, or release a failed/cancelled reservation; reconcile unknown outcomes.

These are proposed semantic operations, not verified function names. If Billing requires its own outbox, persist a creative settlement intent in the same transaction as candidates and let an idempotent adapter reconcile it; keep the job in a settling state projected as running, with candidate payloads private staging data until the publication transaction succeeds. Recheck obsolescence after settlement acknowledgement; a debit alone never authorizes publication. If Billing supports the supplied AppTx, candidate persistence and settlement may be atomic. Choose and document the actual binding before enabling generation. Do not debit from a browser balance or invent a second credit ledger.

If provider succeeded but finalization crashed, recover stored evidence/reservation before dispatching again. If settlement is uncertain, do not publish success or enqueue another paid request for the same identity. Failed/rejected/obsolete unpublished generation releases reservations or reverses a debit that raced cancellation; operational provider costs are not user success charges. Validation admission, cache reuse, retries, acceptance, and validator upgrades never debit user credits. Existing saved drafts remain reviewable with zero generation balance.

### Membership-independent financial reconciliation

Introduce a narrow server-only settlement-reconciliation capability owned jointly by Identity/Billing, separate from ordinary `withServiceWorkspaceMutation`. This is a proposed shared-contract extension, not an existing export or permission to bypass membership with the current helper. Its integration and negative authorization tests are required before generation is enabled. Ordinary content creation, provider generation, and candidate publication retain active initiator membership checks.

The reconciler may only load an existing persisted generation obligation, its immutable workspace/reservation/request IDs, settlement evidence, fence, and discard/publication disposition. Trusted entry points accept bounded runner controls, not caller-supplied workspace, user, reservation, price, or model commands. Validate a dedicated purpose allowlist and service credential; acquire the workspace lock before obligation rows and write sanitized system audit metadata in the same transaction. Retain content-free obligation records even after deleting domain content. No ownership transfer, replacement initiator, or fabricated user session is allowed.

Permitted operations are restricted to: query/reconcile an already issued billing command; complete its previously authorized amount at most once; release its existing reservation; reverse that exact debit when an unpublished result has become undeliverable; record terminal cleanup and free execution capacity. It may inspect membership/deletion/dependency metadata to select release/reversal, but cannot read prompt/message payloads, call the model, reserve new credits, change amounts, adopt context, accept messages, or publish candidates. Settling a pre-existing debit after a crash may be needed to learn the financial outcome; if publication is now forbidden, reverse it instead of treating it as delivered.

Persist one obligation with a unique generation request ID, original reservation/quoted amount/policy version, commanded action, billing action keys, acknowledged state, and publication/discard disposition. Reserve/settle/release/reverse use stable, separate idempotency keys derived from that obligation. If a settle command is in flight when cancellation wins, mark compensation required, reconcile settle first, then release if not debited or reverse exactly that debit if debited. Do not independently issue release and settle concurrently or infer a refund from a timeout. Retain an unresolved obligation and alert on age until Billing confirms the terminal financial state; never mark a free cancellation complete while credits remain held/debited.

Membership loss or deletion may therefore prevent all content work while the system still closes the existing financial obligation. The reconciler can mark an undeliverable job cancelled/blocked/failed after cleanup, but only an authorized content finalizer can publish a still-deliverable staged result. A successful published obligation cannot later be reversed by this cancellation path. Native race tests must establish both orderings of publication versus cancellation and debit acknowledgement versus reversal. If the integrated Billing authority lacks idempotent release/reversal or the restricted reconciliation capability, generation remains disabled until the binding is implemented; an active owner is not required to recover a former member's reservation.

## 10. Client integration

Add `/studio/outbound` and `/studio/outbound/:draftId` handling within the existing Studio-owned region before its generic branches. Extract components/hooks into the outbound client module. Preserve the existing shell and design system; do not add a second workspace selector or reuse fixture `useStored` for content.

Use shared `useWorkspace`/`useWorkspaceApi` when available, key local state by actor/workspace generation, abort pending requests on switch, and suppress stale success toasts. Keep unsaved text in component memory and warn before intentional navigation; do not persist prospect text in localStorage. Save is explicit. Use cursor lists and bounded polling with backoff for job progress; stop on terminal state, unmount, or access loss.

Render required inputs, context review/conflict panel, mode selector, applicable message slots, character counts, candidate selection, revision status, findings, warning acknowledgements, save/review/accept controls, and eligible copy/export. Disable acceptance while exact-revision validation is pending. On 409 preserve local text, reload current version, and let the user explicitly reconcile; never overwrite another member's work. Expose downstream-review reasons and validation retry-after. Announce progress/errors with accessible status regions, preserve focus, and support keyboard/narrow-screen completion.

## 11. Security, deletion, and observability

Follow exact-origin/Fetch-Metadata protections, strict JSON limits, same-origin credentials, and standard shared authorization. Service capabilities do not bypass membership. No URL fetch, HTML rendering of provider text, arbitrary provider parameters, or user-specified callbacks. Source links are display references with safe protocols only. Logs/analytics exclude prospect text, prompts, generated messages, and raw provider payloads.

Deleting a prospect atomically tombstones its deletion boundary, cancels active eligibility, and removes associated content: context and conflict histories, drafts/candidates/revisions, validation findings, prompt snapshots, and provider response payloads. Shared reusable brief facts remain only if independently saved as business context; do not copy prospect-derived text into shared briefs automatically. Jobs/usage/audit may retain content-free identifiers/status for reconciliation. Workers check the boundary before dispatch/publication; cleanup also removes staging payloads so late results cannot recreate deleted text. Provider-side retention/cancellation and backup retention must be documented against actual infrastructure before release; do not promise retroactive deletion from downloads or unconfigured third-party systems.

Metrics: generation/validation request and completion counts, latency, cache/duplicate attachment, admission denial, retries, stale fenced completion, settlement age, and content-free product funnel events. Alert on growing queued/settling age, repeated validation infrastructure failures, and deletion cleanup failure. Record request/job IDs and version metadata for diagnostics. Never treat copy/export as sent/replied conversion.

## 12. Migration, verification, and delivery

Generate migrations against the current integrated Drizzle schema/journal; reserve the next free migration identifier with the integration owner. Do not hard-code an occupied historical domain number or modify applied migrations. Add schema/repository integration only after Identity workspace keys exist. Feature remains disabled until dependencies, migrations, runner, billing policy, and providers are configured. Rollback disables new admission while retaining fenced recovery/settlement and authorized read/delete capabilities; do not destructively drop user data to roll back UI.

| PRD criteria | Required proof |
| --- | --- |
| LO1–LO2 | Saved manual context, reload, valid/incomplete input, and full journey with Brand disabled/unavailable. |
| LO3 | Exact per-mode and selective generation shape; atomic candidate publication; code-point caps/placeholders. |
| LO4–LO5 | Exact normalized text round-trip, blocked draft saves, revision conflict, unselected alternatives, and each stale-generation outcome/charge from the completion matrix; unrelated changes do not discard valid jobs. |
| LO6, LO12 | Semantic fixtures, explicit conflict resolutions, hypothesis exclusion, claim evidence, context-block invalidation, and no override. |
| LO7, LO9, LO13 | Native concurrent deduplication/admission, attempt/fence/deadline behavior, unknown outcomes, free review and settlement reconciliation. |
| LO8 | Two users/two workspaces; foreign parents and same-workspace cross-prospect context creation/adoption (API and direct database rejection); membership removal during admission/dispatch/completion/export; deletion races. |
| LO10–LO11 | Signed-in keyboard/mobile journey plus downstream invalidation and current-chain export checks. |

Use Vitest for pure policies/application adapters and handler behavior; use the existing users tests as layering examples only. Use isolated native PostgreSQL connections to prove composite constraints, lock ordering, duplicate requests, rate boundaries, revision races, rollback, and settlement/deletion fences. Include native race/crash tests for membership removal or deletion with a held reservation, settle-in-flight cancellation, idempotent release/reversal, retained content-free obligations after deletion, no publication or model dispatch via reconciliation capability, and publication winning versus cancellation winning. Verify reconciliation cannot accept arbitrary IDs/amounts or create new charges. In-memory tests cannot establish concurrency correctness. Browser acceptance and configured-provider acceptance are separate evidence; no test runs are implied by this specification.

The fixed PRD quality gate is authoritative: 30 frozen contexts × two modes × three independent generation runs = 180 runs/540 candidates; two-reviewer scoring with its stated thresholds. Resolve the designated conflict fixtures explicitly before generation. Run 40 edited-message fixtures × three isolated fresh validation identities = 120 independent trials, with actual distinct provider invocations. Separately prove cache reuse and concurrent attachment for unchanged identities, for pass and block results. Preserve production limits, space test admissions appropriately, record versions and all failures, and rerun the full gate after changes as the PRD requires.

Delivery order: (1) verify shared runtime bindings and implement schema/pure context/draft policies; (2) authorized persistence/API/editor and deterministic workers; (3) provider adapters, semantic review, durable execution and Billing reconciliation; (4) real provider/evaluation/native concurrency/browser evidence and gated rollout. A deterministic editor prototype is not the complete feature.

Before implementation release, resolve actual Identity/AppTx/audit/client integration availability; the Billing adapter's transaction/outbox contract, idempotent release/reversal and restricted membership-independent reconciliation extension, and configured generation price; the provider/model and retention policy; and a deployed runner with sufficient execution budget. These are explicit integration/configuration gates, not grounds to weaken product acceptance or make Brand a prerequisite.
