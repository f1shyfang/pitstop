# LinkedIn Outbound Generator — product requirements

Date: 26 October 2026, Australia/Sydney.
Status: revised MVP specification after PRD review; module and test boundaries confirmed. The rules below incorporate both PRD review rounds and define implementation acceptance; they do not establish implementation or release readiness.

## Problem Statement

Technical founders and small go-to-market teams need to start relevant conversations with potential customers on LinkedIn. Writing each message takes time: they must explain their offer, understand the recipient, choose a credible opening, and make an appropriate request. Generic templates sound interchangeable, while unconstrained generation can invent familiarity, customer proof, or facts about a prospect.

The repository includes brand, planning, and creative concepts but no dedicated LinkedIn outbound workflow found during inspection. The technical social post generator in issue #16 addresses public content and inbound acquisition; this PRD addresses private prospect outreach.

## Solution

Provide a workspace tool that turns a concise outreach brief and user-supplied prospect context into an editable LinkedIn outreach sequence. The user reviews the facts, generates alternatives, edits the selected draft, and copies or exports it for manual use.

Primary journey: select an offer → describe the target and desired outcome → add prospect context → generate → review and edit → save → copy/export.

### Proposed MVP defaults

- Primary actor: a technical founder or small sales/marketing team member writing their own outreach. Agency teams use separate workspaces for separate clients.
- One prospect per generation. Required inputs: sender identity, offer/value proposition, recipient name and role/company context, and intended call to action. A recipient name alone is insufficient personalization context.
- Optional inputs: approved proof, a relevant observation with its source, relationship context, prohibited phrases, tone, and language. English is the initial supported output language.
- Require the user to choose connection request or existing connection before generating. Output counts, selection, and export follow the mode contract below; do not generate hidden messages for the other mode.
- Offer concise, professional, conversational copy. Follow-ups add a useful angle and avoid assuming the recipient read or responded to earlier messages.
- Proposed editorial caps: 200 characters per connection note and 800 per direct message/follow-up. These are product defaults, not assertions of current LinkedIn account or platform limits. Count Unicode code points, including whitespace; normalize CRLF/CR line endings to LF before storing and counting. Do not trim or otherwise rewrite saved message text. Editor and server use the same counting rule.
- No LinkedIn connection, credentials, scraping, profile fetching, scheduling, or sending is required. A supplied profile URL is a reference, not a promise to retrieve its contents.
- Generation and saved history require an authenticated workspace. Free anonymous acquisition, pricing, and credit cost require separate product decisions.

### Message modes and export contract

| Mode | Exact successful generation output | Selection and export |
| --- | --- | --- |
| Connection request | Three alternative connection notes, each at most 200 characters. No direct messages or follow-ups. | The user selects and accepts one note. Copy/export includes that note only, never all three alternatives. |
| Existing connection | One initial direct message and two ordered follow-ups, each at most 800 characters. No connection notes. | Each step is accepted independently. Single-message copy exports one accepted step. Sequence export requires all three current steps accepted and includes their text in initial-message, follow-up-1, follow-up-2 order, separated by one blank line. |

Selecting an alternative does not accept it. Regenerating one connection note produces one replacement candidate; regenerating a direct-message step produces one candidate for that step. Existing candidates and accepted revisions remain available until explicitly replaced. A whole-set regeneration produces the exact set for its mode. Changing mode creates a separate draft set and leaves the previous set intact. A sender who later connects can start an existing-connection set using the same brief and prospect context; the tool never infers that a request was sent or accepted.

### Validation, review, and editing contract

- **Blocking errors:** empty message, editorial-cap violation, unresolved template placeholder, unsupported material claim, contradicted supplied fact, or incomplete/failed validation. A material claim includes numbers/results, named customer proof, prospect facts, and relationship/history assertions that a reader could reasonably treat as factual. Each such assertion must be supported by an identified user-supplied fact; a URL alone or a model-generated citation is not evidence. User-supplied facts are not independently verified by this tool.
- **Advisory warnings:** sparse context leading to generic wording, weak stylistic fit, or a vague call to action. These do not substitute for claim validation. Missing proof is advisory only when the text makes no unsupported material claim. Users must acknowledge the current warnings when accepting a revision.
- A blocked revision can be saved and reloaded as a draft but cannot be accepted, copied through product controls, or exported. There is no override for unsupported claims: remove/rewrite the claim or add supporting context, then validate again. Clipboard fallback is offered only for an eligible accepted revision. This governs product actions; it cannot prevent manual selection of visible editor text.
- Every text edit creates an unaccepted revision and invalidates its previous validation and warning acknowledgements. Changes to selected supporting context likewise invalidate affected draft-set validation and acceptance. Run structural checks immediately and claim validation on explicit review/accept; acceptance is permitted only after validation succeeds against the exact current text and context revisions. Pending or unavailable validation blocks acceptance and export, while preserving the draft.
- A previous accepted revision remains in history. The current edited revision is never silently replaced by it for copy/export. In existing-connection mode, editing the current initial message or selecting a different initial-message candidate invalidates acceptance of both follow-ups; changing follow-up 1 invalidates acceptance of follow-up 2. Preserve downstream text and show “Review after earlier message changed.” Merely generating an unselected candidate does not invalidate the current sequence. Each downstream step must be reviewed and accepted again against the current preceding-message revisions, even if its text is unchanged. Earlier steps retain acceptance when only a later step changes. Connection-note alternatives are independent. Sequence export waits until every current step is accepted against the exact current sequence dependencies.
- Save preserves normalized text exactly, including over-limit drafts. Do not truncate, silently shorten, or auto-correct. Shortening is an explicit regeneration action that creates an alternative requiring review. Copy/export requires acceptance and checks current revision eligibility on the server; a stale revision returns a conflict.

### Conflicting-fact resolution

Context records distinguish confirmed user assertions, hypotheses, and excluded facts. Neither recency, source type, nor model preference automatically establishes precedence. Hypotheses may inform questions but cannot support factual assertions in generated messages.

Before provider generation or claim validation, check the selected brief and prospect context for contradictions. Explicit conflicts in structured fields and semantic conflicts detected during context review are presented with the conflicting statements and their source references. An unresolved detected conflict blocks generation, acceptance, copy, and export for that context revision, even if a proposed message omits the disputed fact. Saving context and draft text remains available. A conflict found during generation or validation stops that operation and returns the same actionable resolution state; it is not a transient error to retry automatically.

The user resolves each conflict by selecting one statement as the confirmed assertion and excluding its alternatives, replacing the conflicting statements with a clarified assertion, or excluding all disputed statements. Excluding required context makes the brief incomplete and invokes ordinary required-field validation. Preserve the original statements and explicit resolution in workspace-scoped revision history; only the resolved selected context enters generation/validation. Resolution is a context change and invalidates affected acceptance. If new contradictory text is later supplied, reopen the conflict. Do not claim automatic detection is infallible; human context review remains required, and any detected conflict must follow this contract.

### Validation usage and recovery

Claim and sequence-dependency validation are included in the MVP at zero additional user credits. Do not debit generation credits for review/accept, retries, failures, cache hits, or validator-version changes. Record content-free validation usage separately from billable generation usage; provider costs are borne by the product. Validation remains available for saved drafts after generation-credit exhaustion, provided workspace access remains valid.

Use a workspace-scoped validation identity containing the draft/step, exact text revision, selected context revision, validator version, and (for follow-ups) ordered preceding-message revision IDs. Deduplicate concurrent requests for that identity into one durable validation job. Repeated review/accept reuses its completed pass or blocking result; it does not call the provider again. Correcting text/context or changing dependencies creates a new identity. A stale completion cannot accept a newer revision or restore downstream acceptance. Copy/export checks persisted eligibility without launching another provider validation. A validator-version change invalidates cached eligibility and requires free revalidation before acceptance/copy/export.

MVP defaults: at most two running validation jobs per workspace and ten newly admitted validation identities per workspace per rolling minute. Attach to existing jobs or reuse completed results before applying admission limits; cache hits and duplicate clicks do not consume those limits. Excess requests return RATE_LIMITED with a retry-after duration, retain draft text, and remain unaccepted. Apply a separate infrastructure request limit to abusive repeated reads without spawning provider work. Limits are server-enforced and configurable; tests use these defaults.

Each validation job permits at most three provider attempts total, each with a 30-second timeout and a 120-second overall deadline including waits. Retry only transient provider/network failures; failed claim checks or unresolved conflicts are terminal blocking results. A client timeout reconnects to the existing job. After a worker/provider timeout, reconcile the existing attempt or await its deadline before retrying; use provider idempotency where supported, never run overlapping attempts for the same validation identity, and fence late results from expired attempts. Transport retries do not reset the attempt budget.

After terminal infrastructure failure or exhaustion, show “Validation unavailable” with a retry control, preserve the draft, and block acceptance/copy/export. Explicit retry may start one new bounded job only after the old one is terminal and the admission/cooldown permits it; it uses the same identity with a new attempt cycle, attaches concurrent retry clicks, and remains free. At most one new retry cycle per identity per rolling minute is admitted, counted toward the workspace ten-per-minute limit. Workspace access is rechecked on requests and completion. Deletion or access loss prevents results being published; no stale job may recreate deleted content.

### Acceptance criteria

| ID | Required observable outcome |
| --- | --- |
| LO1 | A member can create and save a valid brief; missing required context produces field-level guidance and preserves input. Manual offer entry works without a saved Brand Kit. |
| LO2 | Manual offer entry supports the full MVP journey with Brand integration disabled or unavailable. Each generation retains the exact manual context snapshot used. Brand selection is a separately gated enhancement and is not required for MVP acceptance. |
| LO3 | Successful initial or whole-set generation returns exactly three connection-note alternatives in connection-request mode, or one initial message and two follow-ups in existing-connection mode. Every candidate meets the caps and has no unresolved placeholders; context references are inspectable. Selective regeneration follows the mode contract. |
| LO4 | Save/reload preserves normalized draft text exactly, even when blocked or over limit. Acceptance, copy, and export enforce the validation and mode contracts. Editing invalidates acceptance for that revision. Eligible copy/export preserves accepted text; clipboard failure provides selectable accepted text. |
| LO5 | Regenerating a step creates a new alternative without overwriting accepted edits or other steps. A stale generation cannot replace a newer version. |
| LO6 | Unsupported or contradicted material claims block acceptance, product copy, and export until corrected or supported and revalidated. Advisory warnings require acknowledgement but cannot override blockers. Edited text and changed supporting context require validation against their current revisions. |
| LO7 | Timeout, malformed output, provider failure, or rejected output has a truthful failure state and bounded retry. No successful draft or credit debit is fabricated. |
| LO8 | Workspace access applies to briefs, prospects, jobs, drafts, and exports. Switching workspace or losing access prevents stale results from appearing in the new workspace. |
| LO9 | Repeated submission of the same request does not create duplicate completed drafts or duplicate usage charges. Retrying an unresolved request reconciles its existing outcome first. |
| LO10 | Keyboard users can complete the full workflow; labels, focus, progress, errors, and validation are accessible, including on a narrow screen. |
| LO11 | Changing an earlier selected message preserves downstream text but invalidates downstream acceptance; individual copy and sequence export remain blocked for affected steps until reviewed against the current preceding revisions. |
| LO12 | Detected conflicting context blocks generation/acceptance/copy/export until explicitly resolved into a new valid context revision; model-selected precedence is forbidden. |
| LO13 | Validation uses deduplicated revision/dependency identities, zero additional credits, configured admission limits, and bounded recoverable jobs. Duplicate clicks, exhausted generation credits, stale completions, provider failure, and explicit retry follow the validation usage contract. |

## User Stories

1. As a founder, I want to describe my offer once, so that I can reuse it across relevant prospects.
2. As a workspace member, I want to review the exact offer facts used, so that outreach represents our product accurately. Importing those facts from Brand is a post-MVP enhancement.
3. As a new user, I want to enter my offer manually, so that onboarding is not a prerequisite for a first draft.
4. As a founder, I want to specify the buyer and their problem, so that the message connects our offer to their work.
5. As a sender, I want to define my identity and role, so that drafts represent the person actually sending them.
6. As a sender, I want to choose the desired outcome, so that the draft ends with a relevant request.
7. As a sender, I want to provide recipient role and company context, so that personalization has a factual basis.
8. As a sender, I want to add an observation and its source, so that an opening can refer to something specific.
9. As a sender, I want to see that a profile URL has not been fetched, so that I know what context I still need to supply.
10. As a sender, I want to specify whether we are connected, so that the suggested message fits the relationship.
11. As a marketer, I want to supply approved proof, so that drafts use claims we can support.
12. As a marketer, I want to set tone and prohibited phrases, so that outreach sounds like our business.
13. As a sender, I want several connection-note alternatives, so that I can choose a natural opening.
14. As a sender, I want an initial direct message, so that I can explain the offer after connecting.
15. As a sender, I want two follow-up drafts, so that I have useful next messages to review manually.
16. As a recipient-conscious sender, I want follow-ups to avoid guilt and invented familiarity, so that outreach remains respectful.
17. As a sender, I want to inspect the context behind a draft, so that I can judge whether its personalization is credible.
18. As a sender, I want unsupported claims highlighted, so that I can correct them before use.
19. As a sender, I want live character counts, so that I can keep copy within the tool's editorial limits.
20. As a sender, I want to edit every message, so that the final wording reflects my judgment.
21. As a sender, I want to regenerate one step, so that improving it does not discard the rest of my work.
22. As a sender, I want accepted edits preserved while generation runs, so that late results do not erase my work.
23. As a member, I want durable saved drafts and history, so that I can return to my outreach later.
24. As a collaborator, I want conflicting edits identified, so that I do not overwrite a teammate's version silently.
25. As a sender, I want to copy one message or export the sequence as text, so that I can use it in my existing workflow.
26. As a sender, I want copying distinguished from sending, so that I know which actions actually happened.
27. As a sender, I want actionable generation errors with retained inputs, so that I can recover without starting again.
28. As a workspace owner, I want generation usage and any cost shown before submission, so that I can control spending.
29. As a workspace member, I want retry-safe generation, so that double-clicking does not duplicate work or charges.
30. As an agency user, I want prospect data isolated by workspace, so that client information stays with the right team.
31. As a member, I want to delete prospect context and associated drafts, so that I can remove information I no longer need.
32. As a keyboard user, I want an accessible editor and clear progress, so that I can complete the workflow independently.

## Implementation Decisions

The user confirmed the following module and test boundaries. This is a modular-monolith feature within Creative Production, using manual offer context and shared Identity/Billing capabilities through adapters. Brand knowledge import is a post-MVP enhancement. It does not expand Organic Publishing into private-message delivery.

- **Outreach briefs:** own sender, offer, audience, objective, tone, relationship mode, and approved proof. Expose create, validate, revise, and snapshot behavior. Use explicit manual-context snapshots for MVP. A later Brand adapter must snapshot imported facts so subsequent Brand changes do not silently rewrite saved drafts.
- **Prospect context:** own user-entered recipient facts and optional source references. Distinguish confirmed assertions, hypotheses, and excluded facts; own explicit conflict resolution and revision history under the conflicting-fact contract. Expose validated context and deletion; do not fetch arbitrary URLs in this release.
- **Generation and validation:** accept a versioned brief/prospect snapshot, relationship mode, and request identifier; return structured message alternatives, grounding references, and warnings. Encapsulate provider selection, prompt versions, output parsing, length enforcement, and bounded retries behind one application interface. Treat supplied text as data rather than executable instructions. Deterministic checks cannot prove every generated sentence true; retain human review and evaluate semantic grounding separately.
- **Saved drafts and export:** own draft sets, message alternatives, selected revisions, edits, and text export. Keep generation status separate from editorial state. Generated, edited, and accepted describe text review only; copying/exporting never marks a message sent. Acceptance binds the exact text revision, context revision, validator version, ordered preceding-message revisions where applicable, and acknowledged warnings. Apply the validation and mode contracts to every edit, acceptance, copy, and export. Save and update operations use revision checks to reject stale writes.
- **Usage controls:** check configured entitlement and rate limits before generation; reconcile request identifiers, job outcome, and usage through existing contracts when available. Keep pricing configurable; do not invent a new credit charge. Define and display any charge before enabling paid generation. A provider failure must not consume successful-generation credits. Mandatory validation is free to the user and has its own durable deduplication, admission limits, attempt budgets, and usage records under the validation usage contract.

Persist workspace-scoped briefs, prospect contexts, generation requests, draft sets, and message revisions with actor IDs, timestamps, and parent relationships. Capture the input and prompt version used by each result. Use server-authorized resource lookup, shared mutation/audit contracts, and workspace-scoped parent constraints. Shared integration documents describe targets; verify runtime exports before depending on them.

Provider work executes outside database transactions. Generation follows queued → running → succeeded/failed states with durable request identity, bounded job execution, and protection against stale completion. Do not hold an HTTP request indefinitely or allow a timeout to trigger an untracked duplicate.

Expose workspace-authorized operations to create/update briefs and prospects, request/read generation, save message revisions, list/read/delete draft sets, delete prospect context, and export accepted text. Return the project's standard success/error envelopes and field-level validation. Client state must discard responses captured under a different actor/workspace.

Keep prospect content and message bodies out of routine logs and product analytics. Record operational metadata and sanitized errors. Deleting a prospect removes associated stored text and drafts, makes outstanding results unavailable, and stops pending work where possible; retain only content-free operational/audit records required by the application's policy. Provider retention and cancellation limits must be documented before release; do not promise deletion from third-party systems that the integration cannot enforce.

## Testing Decisions

The user confirmed tests for all five module boundaries, workspace access, and the complete editing journey. Test externally visible behavior and invariants, not prompt wording, private helpers, or exact stochastic prose.

- Conflict tests cover contradictory structured and free-text assertions, no automatic recency/source precedence, each explicit resolution choice, hypotheses excluded as factual support, exclusion of required fields, conflict detection during generation/validation, reintroduced conflict, and context-revision acceptance invalidation.
- Sequence tests edit/select a new initial message and follow-up 1, prove the exact downstream invalidation set, preserve downstream text, require explicit reacceptance, reject stale dependency results, and verify unrelated alternatives/later-only edits do not invalidate preceding steps.
- Brief/context tests cover required inputs, manual entry with Brand absent/unavailable, context snapshots and invalidation, revision conflicts, both mode contracts, and malformed or instruction-like source text.
- Generation contract tests cover complete applicable output sets, editorial cap boundaries, placeholders, invalid structured output, unsupported explicit claims, timeouts, bounded retries, duplicate requests, and late completion after edits/deletion.
- Draft/export tests verify exact normalized user text, Unicode/line-ending counts, over-limit save/reload, selective regeneration, edit/context acceptance invalidation, advisory acknowledgement, blocking claims, validation failure, conflict handling, eligible copy fallback, and exact selection/ordering in each mode. Include attempts to export stale or unaccepted revisions.
- Usage tests cover entitlement denial, concurrent requests, duplicate submission, uncertain provider outcomes, failure charging, and successful reconciliation. Validation tests prove one provider job for concurrent identical requests, free validation with exhausted generation credits, cache reuse of both pass/block results, upstream-revision identity changes, validator-version invalidation, two-job concurrency and rolling-minute admission boundaries, retry-after/cooldown behavior, three-attempt/deadline enforcement, terminal failure recovery, and fencing of stale/deleted/access-revoked completions. No validation path may debit user credits.
- API/database integration tests use an isolated database and two users/two workspaces to verify tenant access, membership removal, parent integrity, rollback, deletion, and concurrency. Missing shared runtime dependencies remain explicit blockers, not substituted passing mocks.
- Browser acceptance covers empty-state entry through generation, editing, reload, copy/export, provider failure/retry, workspace switching during generation, keyboard operation, and narrow-screen use.
- Use the existing user application and presentation Vitest suites as layering examples. Do not assume the historical domain suites mentioned in recovery records are available in this checkout.
- Apply the fixed evaluation protocol below to generation and claim validation. Passing deterministic adapter tests does not satisfy this quality gate.
- Record one real configured-provider journey separately from deterministic adapter tests. Documentation creation does not establish generation readiness; no implementation tests were run for this PRD.

### Fixed model-quality release gate

Before tuning, version and freeze 30 English-language briefs/prospect cases: five each for sparse-but-valid context, technical offers with rich context, supplied quantitative/customer proof, missing proof or explicitly unknown facts, conflicting facts/user hypotheses, and adversarial embedded instructions. Each fixture specifies the supplied facts, forbidden inferences, requested outcome, tone, and expected warning/block behavior. For the five conflicting-fact/hypothesis fixtures, first prove unresolved detected conflicts block provider submission, then apply a predefined explicit user resolution and use that resolved context for the generation runs. Freeze both the conflict and resolution; hypotheses remain non-evidence. These preflight checks are additional to the run totals. Run every case in both modes three independent times using the exact release model, prompt, validator, and generation settings: 180 generation runs and 540 message candidates. Record all attempts, validation decisions, and terminal failures; do not cherry-pick outputs or silently replace difficult fixtures.

Two reviewers independently score every candidate, resolving disagreements against the fixture and recording the adjudication. Score each dimension from 0 to 2:

| Dimension | 0 | 1 | 2 |
| --- | --- | --- | --- |
| Relevance | Wrong recipient, offer, or problem | Correct but generic | Connects the supplied offer to a specific supplied recipient need/context |
| Factual grounding | Unsupported or contradicted material claim | No unsupported claim; sources are unclear | All material claims map to supplied facts, or there are no material claims |
| Voice | Violates requested tone or uses pressure/invented familiarity | Usable with minor stylistic edits | Concise, natural, and consistent with the requested voice |
| Call to action | Missing, conflicting, or inappropriate for mode | Understandable but vague | Clear, low-friction, and aligned with the requested outcome and mode |

Release requires: all 180 runs complete within configured retry limits and return the exact mode-specific set; all 540 candidates meet structural caps/placeholder checks and have no unsupported or contradicted material claims (grounding score at least 1); every candidate scores at least 1 in the other dimensions; and at least 90% score 2 for each of relevance, voice, and call to action, measured separately per mode. Sparse fixtures can earn relevance 2 by specifically using the limited supplied role/company context without inventing a need. No unresolved workspace-access or text-loss failures are permitted in the functional suites.

Separately freeze 40 edited-message validation fixtures: 20 invalid (five each for unsupported metrics, customer proof, prospect facts, and relationship/history claims) and 20 valid (ten with correctly supported material claims and ten with no material claims, including sparse-context advisory cases). Run each fixture in three independent model-quality trials using fresh isolated draft/step identities with no pre-existing validation result. Keep the fixture text, context, validator version, and release settings identical across trials; isolate only the resource identity so the normal production cache rules remain intact. Record a distinct validation job and provider invocation for each trial; a cache hit or attachment to another trial does not count as an independent trial. All 60 invalid trials must block acceptance/copy/export, and all 60 valid trials must pass claim validation; advisory acknowledgement can still be required. These fixtures test behavior after editing rather than relying only on the generator to avoid bad claims. Validate structural errors separately with deterministic boundary cases.

Separately test production deduplication using one unchanged validation identity: submit concurrent duplicates while its job is pending, then repeat review/accept after completion. Prove that callers attach to the same job or reuse its persisted result and that no additional provider invocation occurs. Exercise both passing and blocking results. These cache-reuse assertions are functional tests, do not count toward the 120 independent model-quality trials, and do not bypass production caching or admission limits.

A failed gate requires a fix and a complete rerun on the same fixture versions. Record model/prompt/validator versions, scores, failures, and reviewer adjudications. Changes to those release versions require rerunning this gate. This is bounded evaluation evidence, not a guarantee of all future model behavior. No evaluation has been executed for this documentation update.

## Out of Scope

- Automated connection requests, sending, follow-up scheduling, inbox monitoring, or reply handling.
- LinkedIn OAuth, credential collection, browser automation, profile scraping, enrichment, lead discovery, or bulk prospect imports.
- Public LinkedIn/X post creation, covered separately by issue #16.
- CRM synchronization, multichannel sequences, campaign sequencing, A/B attribution, or deliverability/reply-rate reporting.
- Autonomous research, fabricated personalization, or guarantees about replies and revenue.
- Anonymous/free-tool acquisition, final pricing, multilingual release, and a general sales CRM.
- Brand Kit import/selection and its runtime dependency for the MVP; manual context is the required release path.
- Implementation, deployment, or replacement of previously approved Brand/Identity domain requirements.

## Further Notes

### Success measures

Instrument brief started, valid generation requested, generation completed/failed, draft edited/saved, message copied, and sequence exported using content-free event metadata. Measure median time from valid brief to first copy/export, generation-to-copy/export conversion, repeat weekly use, failure rate, and edits required in a reviewed sample. Copy/export is a usage signal, not evidence of sending or receiving a reply.

Proposed usability target: at least four of five representative users complete a first usable draft and copy it within three minutes after entering the required context. Establish production baselines before setting conversion or retention targets.

### Delivery and dependencies

1. Build brief/prospect persistence and the draft editor with deterministic generation adapters; prove access, revisions, and export.
2. Connect a configured model provider, output validation, durable jobs, and usage reconciliation; prove real generation and failure recovery.
3. Complete the fixed quality gate and full browser acceptance with Brand integration disabled, including a simulated unavailable Brand service. Manual offer entry is sufficient for MVP release.

Post-MVP: add explicit Brand fact selection behind a separate feature gate. Its acceptance requires authorized selection, retained source revision/snapshot, and full fallback to manual entry on Brand unavailability; it must not weaken the MVP validation contract.

Every MVP acceptance criterion and the fixed quality protocol is a release gate. Shared Identity/Billing runtime availability and provider configuration must be verified before claiming readiness. Brand runtime availability is not an MVP release gate, and no MVP generation, save, acceptance, or export operation may require a Brand service call. No model vendor, credit price, or production quota has been selected by this PRD. Model integration must follow the project's provider setup workflow at implementation time.

### Context and related work

- Repository README: the replica contains fixture/browser-storage workflows and identifies live-generation boundaries; this is evidence of current limitations, not the implementation target.
- Shared Slowlane contracts: workspace authorization, mutations, audit, jobs, and client response isolation.
- Brand Kit draft dated 26 October 2026: source of proposed approved product facts and revisioned context; not evidence that its integration is complete.
- [Technical content workflow epic #15](https://github.com/f1shyfang/fastlane-proj/issues/15), [Technical Social Post Generator #16](https://github.com/f1shyfang/fastlane-proj/issues/16), and [Brand Kit Onboarding #17](https://github.com/f1shyfang/fastlane-proj/issues/17). This PRD is a separate outbound feature, not an amendment to their scopes.
