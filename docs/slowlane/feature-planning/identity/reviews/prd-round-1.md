# Independent PRD review — round 1

Reviewer: `/root/identity_prd_review`, independent of author. Requested/default inherited agent route; no explicit model/effort override was supplied for this assignment. Underlying runtime identity is not independently introspectable. Planning review only; no implementation/provider/database tests executed.

Reviewed PRD SHA-256: `33f9575fd8459c22e24548b23b843c2f9f272149e42cc7dadf9ae93c8a39375a`.
Reviewed coverage SHA-256: `5b8b6e9cb4de015ff43b074579e1a09cf6cb325de7de381a05222fb097f1a331`.

Read complete actual PRD and coverage, recovery shared contracts, identity contracts, service/actor implementations, invitations listing authorization, current recovery integration verification chronology, PRODUCT/AGENTS and inherited inspected main JSX/code. Recovery evidence is immutable `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`; main baseline `61486fb99e470f2a72a39458cdc6be040989d7d4`.

Result: **CHANGES REQUIRED — 3 actionable findings**. No approval or gate closure claimed.

## F1 — Reconcile current recovery exports, not only historical blocked draft (P2)

Coverage calls additive service/audit APIs historically blocked and says to inspect actual exports later. R12 similarly relies on future intake verification. The actual pinned recovery source already exports `requireServiceWorkspaceInTransaction` in `src/lib/jobs/service.ts` and `appendAuditReturningId` in `src/lib/audit.ts`; `service.test.ts` line 96 already has `async` on the formerly defective callback. `docs/slowlane/verification/draft-integration.md`, “Identity service workspace ancestry adoption” records approved production `95d1a2bb3bcea23b0c9a6ba60efb79a58a013ab9` and test checkpoint `684ed34e9814579c8f63f56a60e9f59212c2cb19`, then confirms these files still byte-match at the later request-scope merge. Historical `c302c961`/`dc38a64` status is accurate for those objects, but is not the current recovery implementation status.

Action: add these newer source/test pins and actual inspected export availability to coverage; retain original HOLD as history. R12 should distinguish already-published recovery implementation requiring integration acceptance from genuinely missing work. Do not claim new native/live tests from the historical records.

## F2 — Latest signed-in browser blocker is stale in source ledger (P2)

Coverage says current integrated real-Clerk journeys were blocked by Publishing routing. That happened historically, but later same pinned `draft-integration.md` records Publishing callback routes present, current real-browser setup passed, and first workspace creation failed because account menu overlaps create button (one setup pass, one failure, three not run). Reviewed UI recovery commit `1872ca540cdfa7aa2a1657e2b804f7b024afb166` covers synthetic pointer geometry only; fresh signed-in browser rerun remains pending. Latest recovery source `385d07d4fdd50d714aa4347400fdffe77394f78a` reports 534 tests passed/69 skipped plus typecheck/build, explicitly not browser/native proof.

Action: record the later blocker and current source-level UI fix status, making old route failure historical. Tie R3/R11 acceptance to verifying create/additional-workspace pointer accessibility in real signed-in desktop/mobile journeys, rather than planning against an already-resolved route blocker.

## F3 — Invitation read/list permission is unspecified (P2)

R6 enumerates owner invite/resend/revoke and member roster/activity reads but never states who can read pending/terminal invitation recipients/delivery status or whether list pagination is required. Existing recovery `application/invitations.ts:listInvitationsWithDb` requires current owner and returns paginated invitation DTOs including email. R7/R8 require owner status visibility, but do not prohibit disclosure to regular members or pre-acceptance recipients. R10 excludes emails only from audit, which does not settle invitation DTO access.

Action: explicitly require owner-only paginated workspace invitation listing/details (recipient email, lifecycle/delivery status, safe timestamps), deny members/nonmembers using shared role/isolation semantics, and state unauthenticated/pre-acceptance capability holders receive no workspace invitation list/tenant details. Acceptance should test owner/member/foreign actor and paging. This preserves current code contract without expanding scope.

Full review also considered subject identity vs email, legacy data, role/last-owner integrity, acceptance races/replay, delivery uncertainty, selection/actor fences, disabled providers, shared foundation ownership, preferences, audit, boundaries and planning-only stopping point. No additional actionable PRD findings were identified in this round.
