# Brand CORE

An authenticated workspace owner edits Brand knowledge through the normal app UI. The proof covers an empty profile, cancel-without-write, saved profile text, pronunciation text confirmation and invalidation after pronunciation/name edits, service text, ordered voice rules and removal, promotion expiry/clear, a text-only product save/archive, separation between two workspaces, and a fresh Clerk sign-in reading the saved pronunciation.

## Driving it with Playwright

Use the isolated launcher and real Clerk development identity described in [Verify Slowlane](../SKILL.md). The Brand journey lives in `scripts/brand.mjs`:

```sh
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/brand.mjs "$RUN_DIR/run.json"
```

Set `VERIFY_TOOLS_DIR` to the installed package directory when the harness dependencies are outside the checkout. Provide only Clerk development credentials to the launcher; it rejects keys that are not `sk_test_` / `pk_test_`. The script creates one disposable `+clerk_test@example.com` identity and owned Clerk organization, signs in through the real Clerk form, creates both application workspaces through Settings, and removes its exact owned Clerk fixtures in `finally`.

The script records each UI action and its path, waits for Brand write responses and visible results, and requires saved content in the rendered UI after reload. Clerk sign-in state polls allow up to 45 seconds for the real browser flow while keeping their success conditions unchanged. If setup fails before a workspace exists, the runner still captures `brand-setup-failure.png` and `brand-setup-failure.aria.txt` when a page is available. Each profile-page capture waits out the real `Loading your brand profile…` state and requires the visible Name field, pronunciation section, and confirmation control. It saves a dedicated `${capture-name}-pronunciation.png` element screenshot so the pronunciation state remains visible even when the page uses an inner scroll container. The pronunciation save, confirmation, invalidation, and second-session captures also assert the expected rendered name, pronunciation, and confirmation-button state. Read-only profile responses corroborate those UI states. Editing the pronunciation text and then the Brand name must each clear the confirmation, including after reload. The final Name and pronunciation are read in a second isolated browser context after signing in again as the same disposable Clerk test user; because restoring the Name is itself a profile edit, the final pronunciation must remain unconfirmed. This demonstrates second-session persistence for that account; it does not demonstrate access by a second member.

The second workspace must retain revision `0` and empty Brand fields/products. After switching back, the primary workspace must still show its saved service text. Text products are archived through the UI and must disappear from the active list after reload. Evidence includes hydrated screenshots and ARIA snapshots for pronunciation save, confirmation, invalidation, and the second session; `brand-network.json` records the corresponding UI write/read methods and statuses; `brand-persisted-read.json` and `brand-second-session-read.json` contain read-only profile state. Clerk fixtures are removed by the runner's `finally` cleanup.

The distinct-member revocation journey is not currently supported by this live UI path: the isolated launcher disables invitation delivery, and `/invitations/accept` is a static pilot-unavailable page. Do not create workspace membership with SQL, internal setters, or API fixture writes to bypass that gap. The default recipe does not exercise real Brand media uploads, storage providers, decoder/private-preview acceptance, pronunciation audio, or worker jobs.

### Optional real website refresh

The refresh journey is opt-in and uses the same authenticated Brand browser run:

```sh
VERIFY_BRAND_REFRESH=1 python3 .cursor/skills/verify-slowlane/scripts/control.py launch "$RUN_DIR/run.json"
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/brand.mjs "$RUN_DIR/run.json"
```

This mode creates a per-run internal job token in memory, grants only `brand.jobs.run` in the isolated app, and starts an owned local scheduler that invokes the existing one-job runner against the run's loopback endpoint every 10 seconds. Doctor checks the scheduler PID/start time and process group; cleanup stops that scheduler before Next and PostgreSQL. The token is never written to the manifest or logs. The mode sets `BRAND_REFRESH_SCHEDULE_CONFIGURED` only inside this isolated run because its local scheduler is active. Evidence represents a local scheduled invocation through the production route and extractor; it does not represent a deployed production schedule. Evidence records the scheduler mode and process metadata, never the credential.

The browser saves `https://example.com` through the Brand UI, enqueues refresh, and waits for the sourced result. While the first result is open in one signed-in UI session, a second signed-in browser session edits `What you do`. The original session records one of three stale-review outcomes: the review is visibly discarded when its workspace generation changes; Apply remains visible but disabled with the suggestion selected; or Apply returns HTTP 409 with the visible conflict message. Read-only profile and job checks verify that the concurrent edit and original name remain saved and the stale job was not applied. The browser reloads, waits out the real admission cooldown if needed, requests another refresh through the UI, selects only the new Brand name suggestion, applies it, reloads, and confirms the concurrent `What you do` value and pronunciation remain intact. Both refreshes make real bounded public HTTPS requests through the production safe extractor; neither calls a paid model or provider. No API mutation is used to create the stale revision. The journey records UI request methods/statuses, hydrated suggestion, conflict/guard and reload screenshots/ARIA, and read-only job/profile state. The separate distinct-member revocation journey remains unsupported by this live UI path because invitation delivery is disabled and `/invitations/accept` is a static pilot-unavailable page.
