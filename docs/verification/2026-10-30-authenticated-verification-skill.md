# Authenticated verification skill proof — 30 October 2026

The final combined run completed **10 journeys successfully and recorded 1 blocked journey** against a real isolated Next.js app and fresh PostgreSQL cluster with all eight migrations. App source revision: `09e0c257c1f51bdac34d308fdd2097bb0e9f7f25`. Node: 24.22.1. The browser used installed Chromium, real Clerk development authentication and the existing OpenAI key with explicit user authorization. No app API responses were mocked and no application records were prepared with internal setters.

| Journey | Result |
| --- | --- |
| Real Clerk UI sign-in and empty authenticated Home | Passed |
| UI workspace creation, owner rename and reload persistence | Passed |
| Workspace selection through sidebar and Settings, including reload | Passed |
| Studio catalog and overview format-card entry points | Passed |
| AI Images draft, Library search/filter/empty state, both Library links and persisted prompt readback | Passed |
| UI workspace goal, audience creation and campaign creation | Passed |
| Five distinct selected angles persisted in campaign detail | Passed |
| Full brief review submission | Blocked by application integration |
| Audience planner entry, incomplete draft, list reopening and Calendar navigation | Passed |
| Home Relay send, live reply, reload and recent-chat reopening | Passed |
| Sidebar new-chat entry, Stop after nonempty partial output, persisted partial reply and header New chat | Passed |

## Review blocker

The UI's `mutateTransition` in `apps/web/src/components/fastlane/strategy.tsx` sends `expectedVersion` for review but omits `brandRef`. `apps/web/src/modules/planning/application/brand-snapshot.ts` requires `{ kind: "current", expectedKnowledgeRevision }`. The real review request returned HTTP 422 with `Provide the current Brand kit and its expected knowledge revision.` The screenshot/ARIA alert and read-only campaign detail confirm the campaign remained a draft.

The harness reports this as **blocked** and exits 1. It does not inject the missing field to make the user journey pass. Review, approval and scheduled campaign output remain unverified. External media generation and social publication were not exercised. The application implementation was not changed by this verification task.

## Skill corrections

The skill now ships executable authenticated journeys and focused reruns, disposable Clerk fixture setup/deletion, an ownership Doctor before provisioning, an explicit live-Relay launcher flag, exact-owned recovery cleanup, and a local cleanup guard that preserves pending fixture IDs.

The feature recipes now use GET `/api/identity/workspaces` rather than POST-only bootstrap for readback, workspace UUID query parameters for Planning, workspace names for legacy Relay chat URLs, AI Studio tab queries, composite Library button names, modal reopening after reload, `variants[].input.prompt` for stored prompt evidence, and nonempty stream content plus server persistence before certifying cancellation. The map preserves the actual review blocker.

## Evidence and cleanup

Final evidence directory: `/Users/mf/.codex/verification/slowlane/20261030-auth-final/`.

- `authenticated-result.json`: all eleven journey outcomes and action records.
- `authenticated-network.json`, `authenticated-browser-errors.json`: app request metadata and browser runtime errors (none).
- Per-journey PNG and ARIA files: filled inputs, user actions and resulting screens.
- `creative-variants.json`, `campaign-five-angles.json`, `relay-saved.json`, `relay-stopped-saved.json`: independent persisted-state readbacks.
- `planning-review-response.json`, `planning-review-state.json`: exact blocked review response and retained draft.
- `auth-cleanup.json`, `cleanup-check.json`: disposable Clerk user/organization deleted; local process and DB ports closed; scratch checkout/database removed; evidence retained.

Earlier failed harness iterations also retained evidence and were cleaned before retrying. The verification is a local development proof, not a deployed-production or worker-execution proof.
