# Independent review of planner-authored intelligence PRD

Review date: 2026-10-25 Australia/Sydney. Reviewer: `/root/sol_prd_review`, independent of PRD author `/root/sol_planner`. Requested model `gpt-6.1-sol`, reasoning effort `medium`; the spawning tool accepted the requested route. Actual backend model identity/settings are not introspectable, so this records requested/accepted routing only.

Reviewed source: `docs/slowlane/domains/intelligence/prd.md`, SHA-256 `9f708ffa85c36901a2945d5d3ee3997bf9cfb2f401432da8865f9e3f1ac53d16`. This report replaces the historical coordinator-review report. It reviews the planner-authored rewrite independently; neither the old review nor the existing coordinator-authored technical specification is treated as final approval.

## Scope and evidence

Read the full PRD and `inspection.md` against `docs/slowlane/program.md`, `docs/slowlane/domain-brief.md`, `apps/web/AGENTS.md`, and the actual Competitors implementation in `brand.tsx`, audience drawer and route resolution in `strategy.tsx`, Radar in `extras.tsx`, and relevant `data.ts` fixtures. No implementation, browser session, migration, database test or provider request was performed. Only this owned review document was changed. The checked-out program predates the model correction described by the planner; requested/accepted routing above follows the coordinator task and is not independent verification of a remote program revision.

The source journeys are accurate: Competitors requires a name and preserves description, Radar shares its drawer while hardcoding the count/empty state, and Strategy edits a global string collection with positional route resolution and first-audience fallback. The PRD correctly requires durable workspace-scoped records, transactional audience drafts, stable IDs, explicit unavailable research states and shared-file assignment. It respects the intelligence/brand/planning/creative boundaries and the modular-monolith stack.

## Findings

No P0 or P1 findings. One P2 closure item; no additional P3 findings.

| ID | Priority | Finding and impact | Requested fix | Author disposition |
|---|---|---|---|---|
| INT-PRD-01 | P2 | INT-08 records input/evidence versions, but neither it nor INT-02/05 specifies what happens when a competitor's website changes or the competitor is archived during research, or when cited evidence is corrected after an insight is derived. Redaction fencing is explicit; ordinary changes are not. A completion or derived claim could therefore remain presented as current for a different website or superseded evidence without violating the literal requirements. | State the product policy for changed/archived research inputs and superseded evidence. For example, reject or mark superseded completions against changed input versions; exclude archived targets from current Radar results while retaining attributable history; and invalidate or visibly mark derived claims whose cited evidence version has changed. Add acceptance checks for edit/archive during execution and evidence correction after derivation. Exact transaction/fencing mechanics belong in the specification. | Pending author disposition. |

This is a policy/acceptance clarification, not a request to add a new editor or enable live research. An explicitly versioned historical result is acceptable if it is distinguishable from current research and remains subject to redaction.

## Verdict

**Approve the PRD to proceed to planner-authored technical specification, with INT-PRD-01 pending author disposition.** Resolve the finding in the PRD or document a concrete accepted product policy before final specification approval. No technical-specification, implementation or completion approval is given.

The rewrite substantively closes the historical review concerns: redaction includes copied content, receipts, caches and in-flight work with consumer acknowledgements; conditional research requires authorized activation, genuine configuration, bounded durable execution and terminal recovery. Provider-dependent acceptance remains correctly blocked until a real adapter/runtime/access are verified. Baseline acceptance still requires supported UI integration and meaningful isolated-PostgreSQL verification, not CRUD endpoints alone.
