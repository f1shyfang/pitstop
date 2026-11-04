# OAuth onboarding to Relay

The auth provider defaults sign-in and sign-up to `/home/new`, and both public registration links request the same destination. Signed-in users without a workspace get the existing workspace creation form directly on that route. Successful creation, identity refresh and workspace selection reveal the Relay console on the same URL. Creation errors keep setup visible. Existing workspaces and explicit auth return links retain their current behavior.

Component regression verification passed 23 tests across the app shell, workspace settings and workspace provider. Coverage includes first-workspace creation, waiting for bootstrap readiness, displaying Relay after selection, and retaining setup on creation failure. Scoped Biome and patch checks passed.

A clean browser against a disposable checkout reached the real Clerk sign-up form and Google sign-in from “Start with Relay.” The isolated pgvector/PostgreSQL 16 database applied all 13 migration records on the tested base. Google rejected sign-in before the OAuth callback. The complete Google OAuth → workspace setup → Relay journey, including reload persistence, remains unverified. No authenticated workspace was created in this browser attempt. No application auth responses were mocked.

The task-owned browser, app process, database container and scratch checkout were cleaned up. Raw browser evidence is retained locally and excluded from the PR because provider diagnostics can contain account and authorization data.
