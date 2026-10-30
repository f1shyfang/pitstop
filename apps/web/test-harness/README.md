# Identity UI browser harness

For real Clerk sign-in and end-to-end workspace, Relay, Studio, campaign review/approval and scheduling journeys, use the project [verify-slowlane skill](../../../.cursor/skills/verify-slowlane/SKILL.md) and [verification guide](../../../docs/verification/README.md). The harness below remains useful for deterministic component and layout regressions.

Run from `apps/web` with `node test-harness/identity-provider-browser.mjs`. The harness bundles the production workspace provider, API client, identity settings components, and Slowlane shell, then supplies a deterministic fetch mock and mocked Clerk module in a standalone browser page. It loads the app's actual `src/app/globals.css` and serves local font files from `public/fonts` through the test-only Playwright route. It does not add an auth bypass or a fixture route to the app. It expects Playwright to be installed in the app/workspace; esbuild is resolved from the workspace pnpm installation.

By default, Playwright locates its own Chromium. Set `PLAYWRIGHT_MODULE` to a Playwright package location when it is installed outside normal Node module resolution. For an external browser runtime, set `CHROMIUM_EXECUTABLE_PATH` to its executable; set `CHROMIUM_RUNTIME_DIR` to the directory containing its shared libraries and `fonts` folder when needed. Set `IDENTITY_EVIDENCE_DIR` to choose where screenshots are written; the default `test-harness/artifacts` directory is ignored by git.

The fixture data and screenshots are test evidence only. This harness does not verify a live Clerk session or production API credentials.

Run the long-identity workspace pointer regression with `WORKSPACE_LAYOUT_REGRESSION=1 node test-harness/identity-provider-browser.mjs` from `apps/web`. It uses the production shell and styles with mocked Clerk and fetch, checks the submit button hit target at desktop, tablet, and mobile widths, and performs a normal click at the default desktop size. Set `PLAYWRIGHT_MODULE` when Playwright is installed outside the workspace.
