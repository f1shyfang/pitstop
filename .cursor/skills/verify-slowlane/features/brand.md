# Brand CORE

An authenticated workspace owner edits Brand knowledge through the normal app UI. The proof covers an empty profile, cancel-without-write, saved profile text, pronunciation text confirmation and invalidation after pronunciation/name edits, service text, ordered voice rules and removal, promotion expiry/clear, a text-only product save/archive, separation between two workspaces, and a fresh Clerk sign-in reading the saved pronunciation.

## Driving it with Playwright

Use the isolated launcher and real Clerk development identity described in [Verify Slowlane](../SKILL.md). The Brand journey lives in `scripts/brand.mjs`:

```sh
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/brand.mjs "$RUN_DIR/run.json"
```

Set `VERIFY_TOOLS_DIR` to the installed package directory when the harness dependencies are outside the checkout. Provide only Clerk development credentials to the launcher; it rejects keys that are not `sk_test_` / `pk_test_`. The script creates one disposable `+clerk_test@example.com` identity and owned Clerk organization, signs in through the real Clerk form, creates both application workspaces through Settings, and removes its exact owned Clerk fixtures in `finally`.

The script records each UI action and its path, waits for Brand write responses and visible results, and requires saved content in the rendered UI after reload. Each profile-page capture waits out the real `Loading your brand profile…` state and requires the visible Name field, pronunciation section, and confirmation control. The pronunciation save, confirmation, invalidation, and second-session captures also assert the expected rendered name, pronunciation, and confirmation-button state. Read-only profile responses corroborate those UI states. Editing the pronunciation text and then the Brand name must each clear the confirmation, including after reload. The final Name and pronunciation are read in a second isolated browser context after signing in again as the same disposable Clerk test user; because restoring the Name is itself a profile edit, the final pronunciation must remain unconfirmed. This demonstrates second-session persistence for that account; it does not demonstrate access by a second member.

The second workspace must retain revision `0` and empty Brand fields/products. After switching back, the primary workspace must still show its saved service text. Text products are archived through the UI and must disappear from the active list after reload. Evidence includes hydrated screenshots and ARIA snapshots for pronunciation save, confirmation, invalidation, and the second session; `brand-network.json` records the corresponding UI write/read methods and statuses; `brand-persisted-read.json` and `brand-second-session-read.json` contain read-only profile state. Clerk fixtures are removed by the runner's `finally` cleanup.

The distinct-member revocation journey is not currently supported by this live UI path: the isolated launcher disables invitation delivery, and `/invitations/accept` is a static pilot-unavailable page. Do not create workspace membership with SQL, internal setters, or API fixture writes to bypass that gap. This recipe also does not exercise real Brand media uploads, storage providers, decoder/private-preview acceptance, pronunciation audio, website extraction, or worker jobs.
