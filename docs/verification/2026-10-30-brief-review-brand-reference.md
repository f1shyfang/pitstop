# Brief review Brand reference fix — 30 October 2026

## Application change

`apps/web/src/components/fastlane/strategy.tsx` now reads the selected workspace's current Brand profile after saving the campaign draft. It submits `{ kind: "current", expectedKnowledgeRevision: profile.revision }` as `brandRef`, alongside the saved campaign version. It rejects invalid revisions and mismatched workspace profiles, suppresses results after a workspace change/unmount, and guards concurrent transition submissions. Revision zero remains valid for an empty Brand kit. Brand read failures are shown without submitting review; retries read the current revision again. The server continues to enforce revision conflicts; the UI does not silently retry a rejected intent.

Regression tests cover nonzero and zero revisions, failed reads and explicit retry, invalid/mismatched profiles, and a late read after switching workspaces.

## Checks

- `pnpm --filter @repo/web typecheck`: passed.
- Focused Vitest run: **75 tests passed across 8 files**, including Strategy UI, Planning Brand reference/review service and real Brand capture integration, Publishing approval authorization/lifecycle rules, bound Publishing routes and route inventory.
- Biome checks for the changed component, regression tests and authenticated harness: passed.
- Skill frontmatter validation and `git diff --check`: passed.

Those service/domain tests do not establish successful production approval or scheduling. The browser outcomes below are the production-boundary evidence.

## Live browser rerun

Evidence: `/Users/mf/.codex/verification/slowlane/20261030-brand-review-fixed/`.

The run uses real Clerk development sign-in, a disposable test user/organization, a fresh PostgreSQL cluster with all eight migrations, and the actual modified Next.js app. The baseline revision is `09e0c257c1f51bdac34d308fdd2097bb0e9f7f25` plus the local application/test changes retained in `source-diff.patch`. It runs `VERIFY_FOCUS=studio,planning,publishing`; Relay/provider generation is excluded and no OpenAI key is passed to this instance. App records are prepared through UI controls, with no injected review or approval state.

The actual review POST includes a valid Brand reference from the current profile. In this empty-kit run it is `{kind: "current", expectedKnowledgeRevision: 0}`. The missing-reference 422 is resolved. Request/response evidence is retained in `planning-review-response.json` and the current profile in `brand-profile-before-review.json`.

Three existing implementation boundaries prevent a successful full workflow:

1. **Review:** production `createVerifiedSnapshot` in `apps/web/src/modules/planning/infrastructure/identity-runtime.ts` returns `null`. The correctly formed request now returns HTTP 503, public code `PROVIDER_UNAVAILABLE` (mapped from internal `DEPENDENCY_UNAVAILABLE`), with `Current audience, angle, and Publishing account validation is unavailable.` The campaign remains draft, confirmed by `planning-review-state.json` and screenshot/ARIA evidence.
2. **Approval:** no immutable reviewed brief exists, so `Approve brief` is absent. The production `verifyApproval` implementation also returns `unavailable`. The harness records this prerequisite blocker in `approval-precondition.json`; it does not invent a brief ID or manufacture review state to claim approval works.
3. **Scheduling:** Studio's `Schedule post` control is hard-coded disabled, and the actual Publishing route inventory contains no scheduling mutation endpoint. `scheduling-control.json` records the disabled control and its reason; `publishing-drafts-before.json` and `publishing-drafts-after.json` confirm no placement was added or changed.

The maintained skill now asserts the actual Brand request body and reports review, approval and scheduling blockers separately. A dependency failure exits nonzero; it is never represented as successful review or approval. Completing these workflows requires implementing the production reference adapters and scheduling mutation/UI, then satisfying their real account/media prerequisites. Credentials alone cannot enable the current stubbed paths.

`authenticated-result.json` contains per-journey results, `authenticated-network.json` records app request metadata, and per-journey PNG/ARIA files record the user actions and resulting states. `auth-cleanup.json` and `cleanup-check.json` record cleanup of exact-owned Clerk fixtures, local processes and scratch state while retaining evidence.
