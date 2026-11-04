# Brand existing Creative media picker: browser verification plan

Status: plan only. No app launched, no Clerk calls made, no files changed in either worktree. This plan recommends an honest empty-picker browser check plus the completed native journey evidence. It does not claim a full browser association pass.

## Relevant current contracts

- `verify-slowlane` requires a new isolated run, `doctor`, real Clerk sign-in and workspace creation through the UI, persisted/read-only corroboration, retained evidence, and exact owned-fixture cleanup. It forbids mocked auth, internal UI setters, and using the current app instance.
- The Brand recipe is `scripts/brand.mjs` and covers Brand CORE only. It explicitly does not cover media. Do not rewrite or broaden that other-owned helper; add a separately named focused helper if approved.
- The picker is on `/brand/photos` and exposes **Browse existing Creative media**, **Refresh ready media**, and **Close existing media picker**. The empty state is **No ready Creative media can be attached to this Brand library.** A page with items exposes a versioned **Select …** button; selection alone says it does not upload or reserve storage. Saving uses Brand's normal association API.
- The launcher copies tracked source into a disposable checkout, links dependencies/public assets, creates a fresh local PostgreSQL cluster, and loads Clerk configuration only. It does not provision a media storage adapter or media producer fixture by default. Its `VERIFY_POPULATED_PRODUCERS=1` path is out of scope: it deliberately supplies synthetic YouTube/keyring/paid Billing state and inserts a ready Creative result through a producer-baseline helper.

## Why a full browser ready-media fixture is not safe with current helpers

There is no current path that combines real browser Clerk authorization with the allowed deterministic storage/probe boundary:

- The native Creative pilot integration harness does actual owner enrollment and actual upload/finalize handlers with real PostgreSQL, but its Clerk module is mocked and its storage/probe ports are test-local. It is native evidence, not an authenticated browser fixture producer.
- The existing Slowlane producer helper is intentionally rejected for this task. Besides synthetic paid/commercial producer records, it inserts `creative_media` directly; that would not prove the actual upload/finalize route and would violate the requested no-baseline/no-ready-row-fabrication boundary.
- The normal app runtime composes its storage and decoder from environment configuration. The Slowlane launcher's only synthetic storage configuration is coupled to the disallowed producer-baseline opt-in. The existing launcher has no independently guarded local storage/probe fixture boundary that can serve an actual authenticated browser upload.
- Calling the current native handlers from a standalone producer helper would require bypassing the real request identity context or reusing the harness's Clerk mock. Either would make the planned browser proof misleading.

Therefore do not seed a ready row, call a direct fixture writer, reuse the paid producer mode, or use live storage/provider credentials. A full selection-and-association browser journey has a missing precondition: a separately approved, tightly scoped fixture path for actual authenticated upload/finalize using deterministic storage/probe adapters at the external boundary.

If that precondition is later approved, the smallest acceptable addition is a separately named fixture helper and opt-in, never changes to `brand.mjs` or the general authenticated harness. It must send real browser-authenticated upload/finalize requests through the app, execute actual owner pilot enrollment/quota, and replace only storage/probe external adapters. Before mutation it must attest that `run.json` belongs to the current launch, the database is that run's loopback cluster, the selected UI workspace belongs to the signed-in Clerk user, and the workspace has no preexisting Creative ready media or pilot enrollment. It must refuse duplicate/ambiguous state, never write `creative_media` directly, and record exact created IDs for cleanup. This addition needs a separate root GO and review; it is not part of this plan's current run.

## Bounded browser check to run now, after root GO

Use a new, isolated `RUN_DIR`; never attach to the user's running instance. The helper should be a new `scripts/brand-existing-media-empty.mjs`, leaving `scripts/brand.mjs` unchanged. Reuse the established real Clerk development sign-in and UI workspace creation behavior, with exact owned Clerk user/organization IDs retained in the existing mode-0600 manifest pattern. Create only one app workspace through Settings → Workspaces and verify the selected workspace identity visibly and through the read-only Identity API.

Then:

1. Visit `/brand/photos`; wait for Brand media loading to finish and record the selected workspace name.
2. Click **Browse existing Creative media**. Wait for the real Creative media list GET for that workspace to finish.
3. Require the empty-ready state text, no picker rows, no selected media, and disabled upload/save actions. Require that browsing caused no POST/DELETE to Brand media and no Creative upload/finalize mutation.
4. Read Brand media and profile through existing read-only API paths before/after. Confirm the saved media list remains empty and the profile revision did not advance. Keep this read-only; do not use SQL or mutate Brand through script-side API calls.
5. Save one screenshot, ARIA snapshot, UI action/result record, API network status summary, browser error list, and the read-only resulting-state JSON under `RUN_DIR`. Label the result `empty-picker-only`; report full ready selection, association and reload as `not run / blocked by fixture precondition`.

This uses real Clerk auth and UI-created workspace state but no storage provider, AI, or commercial baseline. It verifies only that the new picker opens, reports the real empty state, and causes no write. It does not pass the existing-ready media recovery journey.

## Independent existing evidence to pair with it

The native test in `apps/web/src/modules/creative/infrastructure/media/brand-ready-media-native.postgres.integration.test.ts` is pinned at commit `73a5fa81` (integrated into the media worktree). It passed against the dedicated authorized local PostgreSQL fixture and exercises actual owner pilot enrollment, upload/finalize, Creative list handler/default repository, Brand route attach/replay/reload, exact-version private preview, stale-version rejection, member removal/foreign-workspace denial, and unchanged quota usage/effect counts. Its explicit substitutions are Clerk auth plus deterministic storage/probe. Keep this separately labeled native evidence; it is not browser evidence and does not supply a READY asset to the isolated browser database.

The concurrent Brand client tests cover the picker selection/attach/reload component sequence. They are component evidence, not proof of a real browser/API session.

## Isolation, attestation, disk and cleanup

- Before any future launch, use Node 24.22.1, installed Playwright tools, and only development Clerk keys. Do not set `VERIFY_POPULATED_PRODUCERS`, `VERIFY_LIVE_RELAY`, storage credentials, model keys, or external database URLs.
- Run `control.py launch` with a fresh `run.json`, then `control.py doctor`. Confirm the manifest's isolated loopback URL/database, owned process start identity and migration count. Any future fixture helper must independently assert the same manifest-owned PostgreSQL process/data directory/port, selected workspace ID, and that its owner `clerk_user_id` equals the active real Clerk principal before any write.
- On the inspected machine, `/tmp` had about 670 MiB free and the launcher would copy about 37.9 MiB of tracked non-public files; dependencies/public are symlinked and webpack disk cache is disabled. This is not ample headroom for Next caches. Recheck free space immediately before launch and do not launch if available space is falling or the user-owned instance would be affected.
- Close browser contexts; delete only the exact Clerk fixtures written by the new helper's own `clerk-fixtures.json`; run `control.py cleanup` for that run; verify `run.json` is cleaned and scratch is removed while evidence remains. Do not kill processes by name or delete evidence. On a failure, retain evidence and execute cleanup before retrying.

## Commands (future, after approval)

Run from the media worktree root with the runtime/tool paths from `SKILL.md`:

```sh
export VERIFY_NODE=/Users/mf/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node
export RUN_DIR="$(mktemp -d /tmp/slowlane-evidence-XXXXXX)"
python3 .cursor/skills/verify-slowlane/scripts/control.py launch "$RUN_DIR/run.json"
python3 .cursor/skills/verify-slowlane/scripts/control.py doctor "$RUN_DIR/run.json"
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/brand-existing-media-empty.mjs "$RUN_DIR/run.json"
python3 .cursor/skills/verify-slowlane/scripts/control.py cleanup "$RUN_DIR/run.json"
```

This plan has no executable helper yet. Root should approve the empty-picker-only run, or separately approve the missing deterministic authenticated-upload fixture work before requesting a full browser journey.
