# Identity UI browser harness

Run from `apps/web` with `node test-harness/identity-provider-browser.mjs`. The harness bundles the production workspace provider, API client, identity settings components, and Pitstop shell, then supplies a deterministic fetch mock and mocked Clerk module in a standalone browser page. It loads the app's actual `src/app/globals.css` and serves local font files from `public/fonts` through the test-only Playwright route. It does not add an auth bypass or a fixture route to the app. It expects Playwright to be installed in the app/workspace; esbuild is resolved from the workspace pnpm installation.

By default, Playwright locates its own Chromium. Set `PLAYWRIGHT_MODULE` to a Playwright package location when it is installed outside normal Node module resolution. For an external browser runtime, set `CHROMIUM_EXECUTABLE_PATH` to its executable; set `CHROMIUM_RUNTIME_DIR` to the directory containing its shared libraries and `fonts` folder when needed. Set `IDENTITY_EVIDENCE_DIR` to choose where screenshots are written; the default `test-harness/artifacts` directory is ignored by git.

The fixture data and screenshots are test evidence only. This harness does not verify a live Clerk session or production API credentials.

Run the long-identity workspace pointer regression with `WORKSPACE_LAYOUT_REGRESSION=1 node test-harness/identity-provider-browser.mjs` from `apps/web`. It uses the production shell and styles with mocked Clerk and fetch, checks the submit button hit target at desktop, tablet, and mobile widths, and performs a normal click at the default desktop size. Set `PLAYWRIGHT_MODULE` when Playwright is installed outside the workspace.

## X post drafting through chat

From `apps/web`, run `POST_DRAFTING_CHAT=1 pnpm dataset:post-drafting-browser`. Set `POST_DRAFTING_EVIDENCE_DIR` to retain screenshots/results separately. `PLAYWRIGHT_MODULE` and `CHROMIUM_EXECUTABLE_PATH` support an existing local browser runtime. Without `POST_DRAFTING_CHAT`, the existing standalone drafting regression still runs.

Chat mode drives the actual ChatThread composer, X post search, cited source selection, full-reference authorization endpoint, company confirmation, three alternatives, edit/validate/accept/download, and reopening saved drafts after reload. It also dismisses discard confirmations to check that a partial brief and an unsaved alternative survive closing attempts. The chat/history HTTP handlers and SDK transport execute; the chat repository, Clerk identity, workspace provider, library answer and model responses are deterministic fixtures. Dataset authorization, source eligibility, drafting handlers, SQL persistence and the worker execute against isolated PGlite. This establishes neither live Clerk nor model quality nor live X publication. The harness closes its browser/server/database and removes temporary bundles in `finally`.
