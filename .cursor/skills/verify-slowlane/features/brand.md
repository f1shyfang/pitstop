# Brand CORE

An authenticated workspace owner edits Brand knowledge through the normal app UI. The proof covers an empty profile, cancel-without-write, saved profile text, pronunciation text confirmation and invalidation after pronunciation/name edits, service text, ordered Do and Don’t rules, duplicate handling, capacity and removal, active and expired promotions and clearing an offer, a text-only product save/archive, separation between two workspaces, and a fresh Clerk sign-in reading the saved pronunciation.

## Driving it with Playwright

Use the isolated launcher and real Clerk development identity described in [Verify Slowlane](../SKILL.md). The Brand journey lives in `scripts/brand.mjs`:

```sh
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/brand.mjs "$RUN_DIR/run.json"
```

Set `VERIFY_TOOLS_DIR` to the installed package directory when the harness dependencies are outside the checkout. Provide only Clerk development credentials to the launcher; it rejects keys that are not `sk_test_` / `pk_test_`. The script creates one disposable `+clerk_test@example.com` identity and owned Clerk organization, signs in through the real Clerk form, creates both application workspaces through Settings, and removes its exact owned Clerk fixtures in `finally`.

The script records each UI action and its path, waits for Brand write responses and visible results, and requires saved content in the rendered UI after reload. Clerk sign-in state polls allow up to 45 seconds for the real browser flow while keeping their success conditions unchanged. If setup fails before a workspace exists, the runner still captures `brand-setup-failure.png` and `brand-setup-failure.aria.txt` when a page is available. Each profile-page capture waits out the real `Loading your brand profile…` state and requires the visible Name field, pronunciation section, and confirmation control. It saves a dedicated `${capture-name}-pronunciation.png` element screenshot so the pronunciation state remains visible even when the page uses an inner scroll container. The pronunciation save, confirmation, invalidation, and second-session captures also assert the expected rendered name, pronunciation, and confirmation-button state. Read-only profile responses corroborate those UI states. Editing the pronunciation text and then the Brand name must each clear the confirmation, including after reload. The final Name and pronunciation are read in a second isolated browser context after signing in again as the same disposable Clerk test user; because restoring the Name is itself a profile edit, the final pronunciation must remain unconfirmed. This demonstrates second-session persistence for that account; it does not demonstrate access by a second member.

The second workspace must retain revision `0` and empty Brand fields/products. After switching back, the primary workspace must still show its saved service text. Text products are archived through the UI and must disappear from the active list after reload. Evidence includes hydrated screenshots and ARIA snapshots for pronunciation save, confirmation, invalidation, and the second session; `brand-network.json` records the corresponding UI write/read methods and statuses; `brand-persisted-read.json` and `brand-second-session-read.json` contain read-only profile state. Clerk fixtures are removed by the runner's `finally` cleanup.

The pronunciation section's current accessible heading is `How Guido says your
names`. Keep the verifier aligned with the actual rendered heading; a stale
selector can also prevent its hydrated failure capture.

### Guidance and promotion evidence

The CORE run adds both kinds of voice rule through the UI. A case and spacing variant must retain the original rule ID and text. Each list reaches ten entries, disables Add for a nonempty eleventh draft and persists its order on reload. Removing the first entry must preserve the remaining IDs, close the ordinal gap and allow another entry. After editing Don’t, the final reload checks both rendered lists and compares every retained rule ID, text and ordinal against the earlier profile reads. This tests the UI limit. The Brand service tests separately cover rejection above capacity.

The offer test saves the same exact wording with a future date (2099-12-31) and a past date (2000-01-01), then clears it. It reads the rendered state and persisted date after each reload using the app’s current clock. The script also checks the UTC fallback label and the active, expired and cleared states returned by the context API. It compares the two Clerk session IDs in memory and records only the result.

Run the controlled-clock checks separately from the live browser journey. The PGlite test reads the saved offer one millisecond before expiry and at the boundary in UTC, New York on a daylight-saving transition, and Kathmandu. The mounted Brand page checks that expiry triggers a context read and preserves the unsaved draft.

```sh
pnpm --dir apps/web exec vitest run src/modules/brand/client/brand-client.test.tsx src/modules/brand/infrastructure/drizzle-brand-repository-receipt.pglite.test.ts -t 'Brand promotion expiry|Stored promotions'
```

### Optional complete text-field controls

To repeat just this matrix in a fresh instance, set `VERIFY_BRAND_FIELDS=only` on the drive. It creates a new workspace and checks the empty profile, then runs the field and concurrency cases. It omits CORE and the second sign-in.

Set `VERIFY_BRAND_FIELDS=1` on the `brand.mjs` drive to add all15 text-field
save/cancel/oversize-rejection checks and an actual concurrent-tab stale/rebase
journey after CORE/second-session setup. The flag does not configure any provider
or worker. The verifier waits for the real reload GET/new revision and rendered
concurrent field before retrying its preserved draft; a visible old draft alone
does not prove reload finished. Require readonly persisted proof and retain
failed runs. Logo/Assets text does not establish media upload.

### Distinct-member access and revocation

Run this focused journey in a new isolated instance after enabling the disposable invitation signing key:

```sh
export VERIFY_NODE=/Users/mf/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node
export VERIFY_MULTI_MEMBER=1
export RUN_DIR="$(mktemp -d /tmp/slowlane-evidence-XXXXXX)"
python3 .cursor/skills/verify-slowlane/scripts/control.py launch "$RUN_DIR/run.json"
VERIFY_TOOLS_DIR=/path/to/installed/e2e-tools \
CHROMIUM_EXECUTABLE_PATH=/path/to/chrome \
  "$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/brand-multimember.mjs "$RUN_DIR/run.json"
```

The runner creates two verified disposable Clerk development users, each with its own organization. The workspace, Brand profile, invitation, acceptance, Brand edit draft, member removal, and access checks use the real browser UI and production application routes. It confirms distinct application actor IDs for the two Clerk users, the member's read of the owner's Brand, and a held Brand edit returning 404/403 after owner removal. A second member read is denied, and the owner profile revision and fields remain unchanged. Exact owned Clerk IDs are retained in the scratch recovery manifest until cleanup succeeds.

This opt-in still disables Clerk invitation delivery. It runs the production delivery lease and reconciliation service against the isolated database, while replacing only the external Clerk email provider with an in-memory capture that returns the generated link to the harness. No Clerk invitation API request or email is sent. The bearer link stays in process memory and is excluded from screenshots, URLs in evidence, manifests, and logs. The launcher creates a random invitation signing key in mode-0600 scratch storage for this run and removes it with the disposable instance. Report the provider boundary with the evidence; this proves local app delivery state and acceptance, not Clerk email delivery.

After a browser failure or interruption, recover only the exact owned Clerk fixtures before stopping the app:

```sh
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/brand-multimember.mjs "$RUN_DIR/run.json" --cleanup-auth
python3 .cursor/skills/verify-slowlane/scripts/control.py cleanup "$RUN_DIR/run.json"
```

The default Brand recipe still does not exercise real Brand media uploads, storage providers, decoder/private-preview acceptance, pronunciation audio, or worker jobs.

### Optional real website refresh

The refresh journey is opt-in and uses the same authenticated Brand browser run:

```sh
VERIFY_BRAND_REFRESH=1 python3 .cursor/skills/verify-slowlane/scripts/control.py launch "$RUN_DIR/run.json"
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/brand.mjs "$RUN_DIR/run.json"
```

This mode creates a per-run internal job token in memory, grants only `brand.jobs.run` in the isolated app, and starts an owned local scheduler that invokes the existing one-job runner against the run's loopback endpoint every 10 seconds. Doctor checks the scheduler PID/start time and process group; cleanup stops that scheduler before Next and PostgreSQL. The token is never written to the manifest or logs. The mode sets `BRAND_REFRESH_SCHEDULE_CONFIGURED` only inside this isolated run because its local scheduler is active. Evidence represents a local scheduled invocation through the production route and extractor; it does not represent a deployed production schedule. Evidence records the scheduler mode and process metadata, never the credential.

The browser saves `https://example.com` through the Brand UI, enqueues refresh, and waits for the sourced result. While the first result is open in one signed-in UI session, a second signed-in browser session edits `What you do`. The original session records one of three stale-review outcomes: the review is visibly discarded when its workspace generation changes; Apply remains visible but disabled with the suggestion selected; or Apply returns HTTP 409 with the visible conflict message. Read-only profile and job checks verify that the concurrent edit and original name remain saved and the stale job was not applied. The browser reloads, waits out the real admission cooldown if needed, requests another refresh through the UI, selects only the new Brand name suggestion, applies it, reloads, and confirms the concurrent `What you do` value and pronunciation remain intact. Both refreshes make real bounded public HTTPS requests through the production safe extractor; neither calls a paid model or provider. No API mutation is used to create the stale revision. The journey records UI request methods/statuses, hydrated suggestion, conflict/guard and reload screenshots/ARIA, and read-only job/profile state.
