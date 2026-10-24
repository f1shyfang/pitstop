# Brand UI independent code review

Gate: **CHANGES REQUIRED**. Reviewer `/root/ui_code_review`, dispatched `gpt-6.1-sol`, reasoning `medium`, independently of the UI author. Reviewed working tree on base `2c2942778dc8677e46ba41c8462d51193f33e45d`; backend files were concurrently under their owner's revision. Findings below concern stable UI files only. Author dispositions and re-review are pending.

Inputs: approved PRD, technical specification and implementation plan; `/workspace/scratch/5f6d83cf0414/shared-contracts.md`; `apps/web/AGENTS.md`; current client, domain DTO, route, service and repository source. No implementation edits made by reviewer.

## Findings

1. **P2 — Idempotency identity excludes part of the transmitted command.** `apps/web/src/modules/brand/client/brand-client.tsx:115–126` keys and completes an intent using `body`, but transmits `{expectedRevision: profile.revision, ...body}`. Repository receipts hash the revision too (`infrastructure/drizzle-brand-repository.ts:66–68`). If a product/offer save commits but its response is lost, then another successful local save advances the displayed revision, retrying the retained unchanged draft reuses the original key with a different revision. The server rejects every such retry as a different command. The error wording does not match the UI conflict regex either, so it offers no reload action. Retain the complete original command for ambiguous retries, and treat an explicitly rebased command as a new intent; include regression coverage across a revision change. **Disposition: pending UI author.**

2. **P2 — Async form completion can mutate a later workspace or draft.** `brand-client.tsx:125` returns `null` for an obsolete successful request, but callers (for example `:179–200`, `:720–731`) unconditionally close/reset forms and announce success. With the promised Identity helper rejecting obsolete requests, the product catch still writes the previous workspace's error into the current `formError`. Reproduction: submit product in A, switch to B, open its product draft, then settle/reject A's request. A's completion can close/erase B's form or put A's error into it. A similar same-workspace case exists because Cancel/close and Add product remain available while saving: close the submitted form, open another draft, then settle the first request. Scope caller-side success and error updates to both workspace generation and the submitted form instance, and require a committed non-stale result before success. **Disposition: pending UI author.**

## Agreements and blockers

- Current core UI payloads and response assumptions agree with inspected backend routes: scoped profile GET/PATCH with `patch`, rules, promotion, pronunciation PUT/POST confirmation, product creation/archive, and `{profile,result,replayed}` mutation results. Text values are rendered through React, without HTML insertion. Server remains responsible for validation, authorization and caps.
- Competitors and MediaUpload function bodies are unchanged from HEAD; only assigned Brand routing/profile/rules/products regions and necessary imports changed. Their existing fixture/media limitations are outside this UI worker's grant, so unchanged behavior is not evidence B9/B10 passed.
- Media/audio/extraction controls in the new core screens explicitly report unavailable dependencies. This is staged core work, not full B1–B10 completion.
- Workspace provider and request-helper runtime exports are absent upstream. Their imports follow the supplied integration target; this is an explicit integration blocker, not a request to duplicate or stub Identity. No browser persistence/switch/access verification or full runtime build can be claimed until the real integration is present.
- Promotion display currently uses browser UTC and hardcodes UTC; profile DTO has no workspace timezone/effective status. The backend context supports workspace timezone separately. Resolve this cross-owner DTO gap before claiming B3 for workspaces with supplied timezones; UTC fallback alone is currently represented.

## Verification

`pnpm --filter @repo/web test src/modules/brand/client/mutation-request.test.ts`: **3 passed**. These exercise helper key reuse/reset and request headers, not React journeys or the revision-changing retry in finding 1. Source comparison confirmed unchanged Competitors and MediaUpload bodies. No live provider, database, browser, full build or integration pass claimed.
