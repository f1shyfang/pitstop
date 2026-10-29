# Independent review of intelligence implementation plan

Reviewer: `/root/sol_plan_review`, independent of plan author `/root/sol_planner`. Requested/accepted route: `gpt-6.1-sol`, reasoning `medium`, as conveyed by the coordinator. Actual backend model identity/settings cannot be independently introspected. Review date: 2026-10-24 UTC / 2026-10-25 Australia/Sydney.

Reviewed plan: `docs/slowlane/domains/intelligence/implementation-plan.md`, SHA-256 `e8d0d10a3bbb63c78811e708f8fed40e329387d7cc9ab19c6af5feefb8fe6056`.

## Scope and evidence

Read the plan, complete approved technical specification, PRD, all existing review/disposition records, checked-out program and `apps/web/AGENTS.md`. Reinspected actual Brand Competitors, Extras Radar and Strategy stable-ID integration gaps. The approved specification's immutable batch memberships and fail-closed scrubbed receipts are carried into concrete persistence and regression-test milestones. Only this review document was written; no implementation, database, browser or provider execution occurred.

The checked-out program is older than the coordinator-reported current commit `ebe02377f5025c217556674ea261c468a9fac717`. During this review the coordinator explicitly clarified that the current program requires an authenticated internal worker route **plus** the server-only runner/CLI. This is coordinator-supplied current-contract evidence, not my independent retrieval of that remote commit. Exact Brand Competitors and Extras Radar grants, no Strategy grant, UID0 native-PostgreSQL limitation, and root native integration responsibilities are treated as binding task constraints.

## Findings

No P0/P1 findings. One P2 plan correction remains.

### INT-PLAN-01 — Explicit authenticated internal worker route is missing (P2)

**Locations:** milestone 3, lines 47–49; milestone 4, line 55; acceptance table, line 88.

The plan schedules a bounded internal CLI, runner and generic worker guards, but never explicitly schedules the authenticated internal worker HTTP route required by the coordinator's current program contract. “No public completion/runner endpoint” is compatible with rejecting unauthenticated access, but alongside the CLI-only file/deliverable lists it leaves the required authenticated operational entry point unassigned and untested. An implementer could complete every named deliverable and still omit it.

**Required correction:** add the internal worker route to the route/file and runner milestones and handoff evidence. Resolve a trusted service/operator context through the finalized Identity contract; default to unavailable when unwired and deny untrusted callers before claiming jobs, dispatching providers or delivering outbox work. Bound its batch/time input, invoke the same server-only durable runner used by the CLI, reauthorize persisted requesters, and retain all claim/commit fences. The route must not accept arbitrary browser actor/workspace authority or provider completion payloads. Add tests for unauthorized/missing-context requests producing no work, valid bounded invocation, invalid/oversized bounds, and delegation to the same guarded runner. Clarify that the prohibition concerns unauthenticated/public completion access, rather than forbidding the required authenticated internal route. Root still owns scheduler deployment and final Identity wiring.

**Author disposition:** pending planner correction and independent closure review.

## Assessment and verdict

The remaining plan is suitable for bounded implementation. It requires real Meta/Tavily transport code and local HTTP tests, durable jobs/outbox/reconciliation, Billing reservation and uncertainty handling, transactional provenance/privacy invariants, fail-closed shared ports, and assigned UI integration. It distinguishes PGlite SQL/constraint evidence from native multi-session verification and does not promise live provider/authentication acceptance from scaffolding. Planning's audience integration, shared migrations and production effects remain correctly outside this writer's grant.

**Request changes before implementation-plan approval:** resolve INT-PLAN-01, record the planner disposition and obtain closure on the revised plan hash. No additional user confirmation is requested; coordinator conditional GO can take effect after this planning gate passes and the single implementation writer is assigned. This review is not implementation, live-provider, migration or deployment approval.

## Independent closure and Identity compatibility addendum review

Re-reviewed the revised plan and planner dispositions in the same independent review role and requested/accepted route. The preceding findings/verdict record the original plan hash; this closure supersedes that verdict for the hashes below.

- Revised plan SHA-256: `10ae11068e938d9d3cda91c372fe6ede4fdec056933888a1bea33c97d776c1f5`.
- Revised specification SHA-256: `83b5cb99f37364a43b5d80a310fc7bce6ee21ca85d0371b58d4af49507fdf3cb`.
- Supplied complete `shared-contracts-input.md` SHA-256: `e9650b9540dde02c2bb5b2988b37cd6faaf4c11325011065340fe8582470c725` (coordinator identifies upstream blob `d3b147d6bb8af1629c0f3beca75027b51b073622`). I read the complete supplied contract directly; this is not verification of runtime exports or independent retrieval of its remote source.

**INT-PLAN-01 closed.** Both the internal authenticated worker route and CLI now explicitly invoke the same server-only guarded durable runner. The route has exact bounded controls/body size/deadline behavior, safe output, no browser authority/completion payload, and required denial-before-work/bounds/delegation tests. Missing composition stays unavailable. Scheduler deployment remains root-owned.

**Identity compatibility addendum approved as design.** This review explicitly covers the specification's post-approval Trusted context/HTTP/service mappings, shared-before-domain lock order, owner permission substitutions, workspace resource prefix and frontend helper mapping, together with corresponding plan changes. It does not pretend the earlier specification hash approved these changes. Members read and owners mutate; membership and resource access share the supplied transaction. Claim/commit acquire Identity's workspace lock before the intelligence fence and use persisted tenant/initiator identities with `withServiceWorkspaceMutation`. The exact shared success/failure/page envelopes, mutation protections and `CONFLICT` redacted-receipt discriminator preserve the earlier protocol's fail-closed behavior. Workspace-prefixed routes match the `useWorkspaceApi` placeholder contract and generation suppression without duplicating global context.

During closure I identified over-specified JWT issuer/audience/expiry and token workspace-scope assumptions absent from the supplied Identity contract. The planner removed them from plan, specification and disposition before these final hashes. Service verification now delegates the configured bearer token and `intelligence.jobs.run` purpose allowlist exclusively to Identity exports. Tenant/requester authority comes from durable records and transactional owner revalidation. No second token verifier or fabricated session is planned. Runtime signatures/exports still require implementation-time confirmation; missing exports remain explicit blocked composition rather than a reason to invent substitutes.

**Final verdict: approve the revised implementation plan and the specified Identity compatibility/internal-route addendum. No unresolved review findings remain. The independent planning gate for root's conditional domain-private implementation GO has passed.** Root may assign the authorized single implementation writer without another user permission stop. This grants no additional shared UI ownership or external effects and does not waive finalized Identity/migration integration, native multi-session tests, real authenticated UI/Planning verification, Billing/consumer contracts, scheduler configuration or actual provider activation/acceptance gaps. PGlite and local transport tests must retain their stated evidence limits.
