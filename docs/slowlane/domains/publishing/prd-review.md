# Publishing PRD — independent review

Current gate outcome: **PASS — PRD only**, after independent re-review below. No remaining blocking PRD findings. Technical-specification and implementation-plan reviews remain separate gates under root's conditional GO.

Initial gate outcome (preserved): **CHANGES REQUIRED**. PUB-PRD-01 was blocking. Original findings below retain their initial pending dispositions; the later re-review table records their verified closure.

## Provenance and reviewed evidence

- Reviewer assignment: **GPT-6.1 Sol, medium reasoning**, independently assigned by the coordinator, separate from the PRD author. This records the coordinator's model/reasoning routing; no separate runtime model-introspection evidence was available to the reviewer.
- Review date: **2026-10-25 Australia/Sydney** (2026-10-24 UTC session).
- Working branch assignment: `MichaelF/slowlane-publishing`; source base supplied by coordinator: `bc2f4426d7b55172766a30c00f1feadcfa938357`.
- Reviewed artifact: `docs/slowlane/domains/publishing/prd.md`; SHA-256 `0a2e1603238467f09ca6d8fc43b7ba8d4b458305261b091ca48535ade6d63bd3`.
- Direct reads: `docs/slowlane/program.md`, `docs/slowlane/domain-brief.md`, `apps/web/AGENTS.md`, PRD, and actual Integrations/Agent/PostLabels in `apps/web/src/components/fastlane/settings.tsx`, Calendar/Planner in `strategy.tsx`, and Library/PostGrid/PostDetail in `studio.tsx`.
- Evidence is source inspection only. No runtime UI, provider documentation, credential, database, migration, publication or provider-success verification is claimed. Only this review file was written; the PRD and implementation were not changed.

## Findings

### PUB-PRD-01 — P1 / blocking: unattended approval has two incompatible interpretations

**Evidence:** PRD lines 48 and 83 require manual confirmation of a destination snapshot, including the scheduled instant, and renewed approval after any snapshot change. The same line 48 describes Relay eligibility as approved creative plus account/mode automation authority while prohibiting Relay from approving its own work. The Agent source (`settings.tsx:452–455`) promises that enabling automation posts approved work without asking again. The root request at PRD line 98 asks for delegation evidence but does not decide what the human actually approves for this journey.

**Impact:** An implementation could either silently treat creative approval and a broad toggle as approval for arbitrary captions/times/placements, or require manual confirmation of every placement and fail the Agent promise. A technical delegation contract cannot by itself resolve that product authorization choice.

**Required action:** Define the human authorization unit for automation. Either require a preapproved immutable placement for every automated dispatch, with automation merely executing it, or define a separately approved bounded plan/delegation that specifies which snapshot fields Relay may choose, constraints, scope, expiry and revocation. State that generated choices outside those bounds require human approval, and add acceptance scenarios for changed caption, account, mode, disclosure and scheduled time. Preserve the prohibition on Relay creating its own authority. Identity/root can then choose evidence representation in the specification.

**Disposition:** Pending planner.

### PUB-PRD-02 — P2: publication review omits audience/visibility

**Evidence:** PRD lines 48 and 83 enumerate the approved snapshot/review fields but omit publication audience or visibility. Provider capability validation is required at lines 38 and 52, without a requirement to reveal any provider-selected visibility/default to the approver. Current PostDetail (`studio.tsx:379–446`) has no destination review controls, so the new review flow must establish this behavior.

**Impact:** A review can display exactly the listed fields while leaving a material external reach decision to an adapter default. “Published” also specifically means public publication at line 63, leaving non-public provider outcomes undefined if supported later.

**Required action:** Require the review to disclose and snapshot effective visibility/audience for supported modes, including a fixed provider-controlled value where no selection is available. State whether this release supports public publication only; unsupported or indeterminate audience must produce an actionable block. Do not invent provider-specific options before verifying official documentation.

**Disposition:** Pending planner.

### PUB-PRD-03 — P2: unresolved remote outcomes need a user-facing stopping rule

**Evidence:** Lines 66, 73 and 75 correctly retain unknown outcomes and quota reservations and prohibit blind retries. However, no explicit product rule covers a provider that cannot supply conclusive reconciliation evidence. The root execution request mentions operator recovery at line 103 without limiting what that recovery may authorize.

**Impact:** Reconciliation may remain pending indefinitely, or an implementation may add a generic retry/reset control that causes duplicate publication and releases an allowance whose external effect is still unknown.

**Required action:** Specify that bounded reconciliation can end in an unresolved attention state, never inferred failure/success. Describe safe operator/user choices and what evidence can clear the uncertainty. Acknowledge that remote absence may be unprovable; any separately authorized new publication must warn about duplicate risk and must not rewrite original evidence or silently release its reservation.

**Disposition:** Pending planner.

### PUB-PRD-04 — P2: make existing settings copy changes an explicit acceptance item

**Evidence:** Actual PostLabels (`settings.tsx:409–438`) says every label starts off, “Relay never turns a label on,” and campaign posts can differ. The PRD correctly requires mandatory disclosures that cannot be disabled at lines 30 and 77, but acceptance currently tests dispatch behavior without explicitly testing that these existing descriptions/toggles convey the new distinction. Agent currently exposes a 1–10 input (`settings.tsx:482–490`); the PRD records that UI range but does not explicitly require a server-validated product range or chosen replacement.

**Impact:** A backend could enforce correct rules while the preserved UI still implies that a mandatory disclosure is optional. An unbounded or invalid daily-limit request could also be accepted despite the visible limit.

**Required action:** Add acceptance for truthful mandatory/default/unsupported label copy and disabled mandatory controls, plus server-side rejection of invalid/non-integer/out-of-range automation limits using a stated product bound. Retain campaign override behavior only for optional labels within approved policy.

**Disposition:** Pending planner.

## Coverage assessment

The source mapping is substantially accurate: Integrations contains the fixture account, false plan restriction and fixed LinkedIn expiry text; Agent stores mode toggles/limits in the browser; PostLabels stores optional flags; Library combines creative and publishing status; PostGrid hard-codes channel/date; PostDetail scheduling/editing opens a Notice; Calendar uses a fixed October/Today and plan-ended banner; Planner has the checked fixture TikTok account. The PRD assigns persistent replacements and explicitly preserves Creative/Planning ownership of adjacent actions. Request-a-platform persistence and exclusion of unrelated Ads/website integration behavior are correctly scoped.

Workspace isolation, nested references, callback replay, credential redaction/encryption, membership rechecks, entitlement fail-closed behavior, immutable evidence, independent destinations, claim/cancel/reschedule races, idempotency, safe transient retry and no blind retry after uncertain submission are strong requirements. Provider processing and inbox handoff are correctly distinct from Published. Concurrency tests against isolated PostgreSQL are appropriate and materially stronger than CRUD-only acceptance.

## Root decisions and prerequisites — not additional PRD defects

The following are explicitly disclosed dependencies, not claims of completed integration and not reasons to demand invented implementation details in a PRD:

| Dependency | Gate consequence |
| --- | --- |
| Initial provider/mode coverage, official capability verification and safe evidence | Root must name release coverage before the specification closes. Live acceptance remains blocked where credentials/permissions/evidence are missing. Non-public verification restrictions must remain intact. |
| Identity permissions and unattended execution evidence | Final contracts must support the product authorization decision from PUB-PRD-01, current membership/revocation and workspace-safe service execution. |
| Secret/key storage, OAuth registrations and verified account grants | Prerequisites for real connection/dispatch. An adapter interface cannot satisfy them. |
| Creative immutable media/approval/provenance and retention; Planning requests; Billing limits | Resolve cross-domain contracts before implementation; do not duplicate ownership or invent billable credit charges. |
| Durable scheduler/service hosting, overdue window and recovery | Must be settled before implementation closes; a request timer does not satisfy durable execution. Recovery must preserve uncertainty and approval constraints. |
| Shared UI write authority and migration integration | Coordinator must assign the actual shared component edits and serialize schema/journal integration. |
| Verified non-production PostgreSQL | Required for migration and integration evidence. Existing production configuration is not test authorization. |

## Re-review gate

The planner should disposition each finding explicitly and revise the PRD where accepted. Re-review must verify PUB-PRD-01 before passing this gate and assess the other dispositions against the updated artifact. No implementation GO is granted here. The final release must still report provider-dependent acceptance as unmet when only local workflow or mocked evidence exists.

## Planner dispositions — 2026-10-25 Australia/Sydney

Authored by the coordinator-assigned GPT-6.1 Sol medium Publishing planner, separate from the reviewer-authored findings above. These are proposed dispositions awaiting independent verification; the original CHANGES REQUIRED outcome and finding text are preserved.

| Finding | Planner disposition | Revised requirement / verification requested |
| --- | --- | --- |
| PUB-PRD-01 | Accepted; substantively revised | Automation executes individually preapproved immutable placements, optionally approved in a fully specified batch. Toggle and creative approval cannot authorize new choices. Caption/account/mode/audience/disclosure/time changes require renewed human approval. Agent copy and acceptance explicitly state this scope. Identity chooses representation, not product authority. |
| PUB-PRD-02 | Accepted; substantively revised | Direct modes are public-only this release; effective audience is disclosed and frozen, fixed provider-controlled values included. Unknown/non-public direct audience blocks scheduling. Inbox is a distinct handoff with user-controlled eventual audience and no implied publication. |
| PUB-PRD-03 | Accepted; substantively revised | Bounded reconciliation ends in unresolved attention without inferred outcome or released reservation. Evidence inspection/rechecks are safe; reset/retry forbidden. Separately approved new placement warns about duplicates and preserves original history/reservation. |
| PUB-PRD-04 | Accepted; substantively revised | Server validates integer daily allowance 1–10. Acceptance requires truthful mandatory/optional/unsupported label controls/copy and bounded optional campaign overrides. Root has not granted Agent/PostLabels edits; their integration remains an explicit assigned-owner acceptance dependency. |

Additional coordinator steering incorporated into the PRD: client date correction; conditional GO only after all planning reviews including plan review; exact UI ownership; PostgreSQL job/outbox runner default; reserve/capture/reconcile billing default with distinct inbox-delivery semantics; real configurable adapters required, deterministic adapters confined to testing. Program commit c6c6c8204e50ac79b8537e776e559247db851347 is coordinator-reported: no direct read of its contents is claimed because the local object/path lookup was unavailable. No implementation or Git mutations occurred.

## Independent re-review — 2026-10-25 Australia/Sydney

Reviewer routing remains **GPT-6.1 Sol, medium reasoning**, separately assigned from the planner, with the same provenance limitation recorded above. Directly reread the complete revised PRD and planner dispositions. Fresh reviewed PRD SHA-256: `e26516ae26e2540b44c215d63061742c2384254f13215b5da1fc67fffd66643d`.

Also directly read coordinator-supplied authoritative snapshots `/workspace/scratch/3658eeba0e3f/program-current.md` and `/workspace/scratch/3658eeba0e3f/ui-ownership-current.md`. These confirm conditional autonomous implementation authorization only after reviewed planning, real configurable adapters for implemented scope, durable PostgreSQL workers with authenticated service context, and actual shared UI ownership. This re-review does not claim to have read the unavailable Git commit referenced by the planner.

| Finding | Verified disposition | Evidence in revised PRD |
| --- | --- | --- |
| PUB-PRD-01 | **Resolved** | Access/approvals now explicitly selects an individually approved immutable placement or fully specified batch as the authorization unit. Toggle is execution permission only; creative approval is insufficient. Caption/account/mode/audience/disclosure/time changes require renewed human approval. Agent copy and acceptance item 3 enforce that scope. Evidence representation remains a legitimate Identity contract decision. |
| PUB-PRD-02 | **Resolved** | Scheduling now limits direct modes to public publication and requires reviewed, frozen effective audience, including fixed provider-controlled values; unknown/non-public audiences block. Inbox explicitly leaves final posting/audience to the user. Acceptance item 3 covers these distinctions. |
| PUB-PRD-03 | **Resolved** | Execution now bounds reconciliation and preserves unresolved attention, original evidence and reservations without generic retry/reset. Safe evidence checks are distinguished from a separately approved new placement with duplicate warning and new identity. Acceptance item 6 exercises exhaustion and recovery. |
| PUB-PRD-04 | **Resolved** | Daily limits are server-validated integers 1–10 with invalid-enable handling. Label copy/controls must distinguish mandatory, optional and unsupported labels; mandatory controls cannot disable disclosure. Acceptance item 10 includes direct API rejection and explicitly leaves shared UI acceptance unmet until its owner integrates and verifies it. |

**Final decision: PASS for the PRD gate.** The blocking authorization ambiguity is resolved; all four findings are accepted and verified closed at the requirements level. No implementation or live-provider acceptance is inferred.

For subsequent specification/plan review, apply the authoritative UI allocation: Publishing owns Calendar and Integrations social/website connection regions; Planning owns Agent/PostLabels/Planner; Creative owns Studio integration. The PRD's remaining request for integration coordination does not grant Publishing those other regions. Their observable behavior remains a cross-domain acceptance dependency, not an excuse to omit the journey. Performance owns website tracking/consent behavior even where Publishing edits the containing connections region.

Root's real-adapter requirement is retained: unavailable-only stubs cannot complete implemented provider scope; credentials may block live verification but do not excuse omitting implementable protocol code. Final adapter coverage, bounded execution/reconciliation policy, Identity/Creative/Billing contracts, safe database evidence and provider configuration still need their later-stage resolution. Existing root conditional GO remains conditioned on the separate specification and implementation-plan reviews; this PRD pass alone does not satisfy it. Only this review file was modified during re-review.
