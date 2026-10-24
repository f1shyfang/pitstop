# Independent identity specification review

Verdict: REQUEST CHANGES. Resolve SPEC-SOL-01 and SPEC-SOL-02 before the specification gate passes or the implementation plan is authored. No implementation GO.

## Exact input and provenance

Input: `/workspace/scratch/7d1c383ce568/tech-spec-sol.md`.
SHA256: `240e138b744924447d1b8516460c76777303498c0ab612ebc674feb12a49ae17`.
Accepted PRD SHA256: `1895f09b1361c2e522b9d877bb7d167d5d9ae97ff86ced3e2cd3279af77d74a3`.
Reviewer `identity_sol_review` is independent of author `identity_sol_planner`. Requested routing: `gpt-6.1-sol`, reasoning `medium`; coordinator reports routing accepted. Underlying model runtime cannot be independently attested. Historical Luna drafts are not the reviewed artifacts.

Review uses the independently inspected program/domain brief/AGENTS, actual app.tsx/settings.tsx and existing users/auth/database/API/config source evidence recorded in the PRD review. This is a specification review, with no repository writes or implementation authorship.

## Findings requiring disposition

| ID | Severity | Location | Finding and required resolution | Disposition |
|---|---|---|---|---|
| SPEC-SOL-01 | Medium | Data model; ActorDto, members and audit DTOs; frontend account/greeting/avatar integration | DisplayName and imageUrl are required by public DTOs, roster/audit output and UI but no persisted trusted projection or per-read resolution contract exists. The users schema adds only subject and email, while provider profile lookup is limited to first provisioning/bootstrap/acceptance. Define the actual source/storage for display fields, when refreshed, null/failure behavior, and whether audit actor names resolve current projection rather than storing profile history. Keep these mirrors separate from identity/authorization. | OPEN. Author independently noticed the same gap after submitting the exact input; that acknowledgement is not a revision of the reviewed file. |
| SPEC-SOL-02 | Medium | HTTP contract pagination and validation | The universal cursor is `(createdAt,id)`, but workspace membership ordering is by joinedAt and membership schema has joined_at rather than created_at. Member DTO also omits createdAt; workspace fallback uses earliest joined ordering and summary has no page key beyond joinedAt. Define each list's SQL order and matching stable cursor tuple, including workspace/member tie-breaker, direction, and selected-workspace inclusion alongside pagination. This avoids implementers inventing incompatible export/API behavior or skipping records. | OPEN. |

## Checks with no blocking finding

- Legacy unique-email collision is resolved by nullable/nonunique email and a unique nullable Clerk subject; no email claim/legacy merge. Bootstrap is actor-authenticated and independent of selected workspace; legacy arbitrary-email POST is explicitly retired behind authentication/origin protection.
- Workspace lock followed by transactional role/membership recheck serializes removal/transfer with mutations. Single owner pointer plus deferred composite owner-membership constraint supplies a database invariant. Business writes inherit the same protocol and scoped reference rules. This is coherent as specified.
- Cookie mutation protection uses exact configured Origin, JSON media/body limits and cross-site rejection; authenticated reads/results use no-store/private/Vary Cookie and avoid global auth/tenant caches. Frontend generation/actor/workspace guards, aborts and subtree keys address stale response isolation.
- Invitation single-use consent, exact application expiry, matching current verified claims, same-actor replay after removal, and acceptance/revoke serialization are specified. Delivery releases locks during provider calls, reacquires them for outcome-only completion, tracks attempt order and cannot change terminal state or membership. Configured Clerk delivery remains disabled until controlled capability proof; no fabricated live success.
- Tenant-linked records are required to use composite `(workspace_id,parent_id)` references. This rule must concretely include identity_delivery_attempts -> identity_invitations (and corresponding workspace/invitation unique key) when 0002 is authored; separate workspace and invitation foreign keys alone would violate the specified invariant.
- UI scope maps the current real selector/settings/account/member/activity surfaces and replaces misleading unavailable controls and fixture identity data. Shared-file ownership remains coordinator-gated. Mutation success/status overrides and typed ApiClientError behavior must follow the stated DTO/status contracts even though the illustrative route signature omits response options.

## Evidence limits and next gate

No rendered UI, live Clerk session/profile/invitation flow, runtime credentials, isolated PostgreSQL migration or concurrency tests were verified. The report does not attest provider adapter compatibility or completed acceptance criteria. Production migration is prohibited; reservation is 0002. Author should revise only the specification, record explicit dispositions for both findings and submit a new exact SHA256 for rereview. The reviewer does not author an implementation plan, and only the coordinator can issue implementation GO.
