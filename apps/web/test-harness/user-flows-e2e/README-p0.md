# P0 user-flow browser runner

`p0-journeys.mjs` exercises the local Next application through its real UI and same-origin APIs. Root owns the app, database, and browser run; this runner must not be used to provision rows, inspect the database, or obtain invitation signing material.

The runner expects the separately guarded local test adapter to interpret `sl_user_flows_subject=owner`, `member`, and `outsider`. Unknown or missing values must resolve to the normal signed-out state. This cookie is a local test fixture only and is not an application authentication mechanism. If the adapter is unavailable, the report must say `blocked` rather than count authenticated flows as passed.

Run it only after Root has prepared the disposable database and launched the real Next app with webpack at `http://127.0.0.1:3210`:

```sh
SLOWLANE_USER_FLOWS_OUTPUT_DIR=/absolute/private/root-owned/path \
  node apps/web/test-harness/user-flows-e2e/p0-journeys.mjs
```

The harness resolves the existing Playwright installation from `/opt/codex/cua_node/lib/node_modules/playwright/package.json` and launches `/usr/bin/chromium` headlessly. It aborts requests whose origin is not the fixed loopback origin, blocks service workers and downloads, emits no screenshots/traces/video, runs sequentially, and applies 45-second per-flow and eight-minute overall limits. Reports are JSON files in the supplied directory, created with owner-only directory/file permissions; stdout contains only the report path, result names/statuses, and aggregate browser-error counters. Do not put that directory inside the repository.

The runner starts with missing/unknown-cookie controls, then creates a clean owner's workspaces through the UI, persists a selection and preference, creates a pending member invitation and a second invitation that it revokes, and signs out. It keeps the first workspace selected for the next campaign and leaves one active Brand product there; it archives only the extra product created for the test. It records workspace, invitation, Brand, Creative, and persona IDs for Root's independent read-only database verification.

For a Root-authorized rerun of post-Identity journeys against an existing owner workspace, set `SLOWLANE_USER_FLOWS_SCOPE` to `brand`, `creative`, `outsider`, or `independent` and provide that UUID as `SLOWLANE_USER_FLOWS_RESUME_WORKSPACE_ID`. `independent` runs Brand, Creative, and outsider journeys. The runner verifies ownership through the authenticated Identity API and selects the workspace through the UI when needed. Resume reports mark Identity bootstrap as skipped and leave the original report untouched; they do not claim to rerun bootstrap. The default `all` scope retains the clean-subject precondition.

Invitation acceptance and the active-member owner-only 403 remain `blocked` until Root supplies the pending invitation through its private helper. The runner itself never reads the database or signing keys and never seeds membership. Outsider access is checked against the actual workspace GET and must return 404. Brand checks profile/rule/product persistence, workspace isolation, and stale-revision handling. Creative checks offline draft/script revision/persona persistence and library reads; it never requests a quote, generation, upload, or charge. The current persona UI exposes create/read but no update/delete control, which is recorded as a limitation rather than simulated.

A flow failure is reported with a sanitized reason and does not dump page bodies, response bodies, cookies, or arbitrary browser errors. A flow timeout closes active contexts and stops later journeys so timed-out UI work cannot overlap with new cases. Root should independently inspect the JSON evidence and verify the recorded IDs and affected row families against the disposable database.
