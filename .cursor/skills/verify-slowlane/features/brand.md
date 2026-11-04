# Brand CORE

An authenticated workspace owner edits Brand knowledge through the normal app UI. The proof covers an empty profile, cancel-without-write, saved profile text, service text, ordered voice rules and removal, promotion expiry/clear, a text-only product save/archive, and separation between two workspaces.

## Driving it with Playwright

Use the isolated launcher and real Clerk development identity described in [Verify Slowlane](../SKILL.md). The Brand journey lives in `scripts/brand.mjs`:

```sh
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/brand.mjs "$RUN_DIR/run.json"
```

Set `VERIFY_TOOLS_DIR` to the installed package directory when the harness dependencies are outside the checkout. Provide only Clerk development credentials to the launcher; it rejects keys that are not `sk_test_` / `pk_test_`. The script creates one disposable `+clerk_test@example.com` identity and owned Clerk organization, signs in through the real Clerk form, creates both application workspaces through Settings, and removes its exact owned Clerk fixtures in `finally`.

The script records each UI action and its path, waits for write responses and visible results, and requires saved content in the rendered UI after reload. It corroborates Brand and workspace state through read-only APIs. It retains screenshots, ARIA snapshots, network statuses, browser errors, and persisted read responses in `RUN_DIR`. It uses no mocked identity, route interception, internal fixture writes, media/storage integration, provider credentials, or paid calls.

The second workspace must retain revision `0` and empty Brand fields/products. After switching back, the primary workspace must still show its saved service text. Text products are archived through the UI and must disappear from the active list after reload. This verifies Brand CORE UI behavior only; it does not exercise real Brand media uploads, storage providers, website extraction, pronunciation audio, or worker jobs.
