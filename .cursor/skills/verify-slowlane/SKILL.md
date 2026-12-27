---
name: verify-slowlane
description: Launch an isolated Slowlane web app, drive real browser journeys, and retain evidence when verifying landing/auth, workspace identity, Relay, Studio/Library, campaign planning, or review/approval/scheduling changes.
---

# Verify Slowlane

Read [features/README.md](features/README.md) first, then the relevant feature recipe. The primary surface is Next.js with Clerk and PostgreSQL. Workers, internal job APIs and dataset CLIs are secondary surfaces; this skill does not prove their execution. Run commands from the repository root.

## Launch

Prerequisites: installed workspace dependencies (`pnpm install`), Python 3, Node 24.22.1, pnpm 12.14.0, PostgreSQL 17 binaries with the `vector` extension, Playwright and its Chromium runtime. The normal dev command is `pnpm dev`; **do not use the user's running instance for verification**. Both instances would otherwise share `.next` and configured databases.

The helper copies current tracked file contents into a disposable checkout, links installed dependencies, initializes its own PostgreSQL cluster, applies all journaled migrations using Drizzle's PostgreSQL migrator, and launches the real app with `next dev --webpack` on a free loopback port. This is a local Next development run, not a production-build or deployment proof. The disposable `next.config.ts` disables webpack disk caching to limit scratch disk use; the source configuration is unchanged. Static `apps/web/public` assets and installed dependencies are symlinked from the checkout and must be treated as read-only. Untracked source additions are not copied: track intended additions first or report the gap; do not claim they were exercised.

By default only Clerk configuration is loaded from the calling environment and ignored `apps/web/.env.local`. No source DB URLs, AI keys, storage keys or worker credentials are copied. Never print those files. Clerk must be configured for local development. It is a real external auth boundary: even opening a sign-in form can contact Clerk. No users, messages or invitations are created by the anonymous proof.

Select Node 24.22.1 with your version manager before launching. Set `VERIFY_PGBIN` to the directory containing the PostgreSQL 17 server tools. The example below uses Debian or Ubuntu, including WSL. On Apple Silicon with Homebrew, use `$(brew --prefix postgresql@17)/bin` instead. On other installations, use the actual binary directory and check `pg_ctl --version` there. Doctor needs `ps` and `ss` on Linux, or `ps` and `lsof` on macOS.

```sh
export VERIFY_NODE="$(command -v node)"
export VERIFY_PGBIN=/usr/lib/postgresql/17/bin
"$VERIFY_NODE" --version
"$VERIFY_PGBIN/pg_ctl" --version
export RUN_DIR="$(mktemp -d /tmp/slowlane-evidence-XXXXXX)"
python3 .cursor/skills/verify-slowlane/scripts/control.py launch "$RUN_DIR/run.json"
```

`RUN_DIR` holds retained evidence, separate from disposable state. A permanent evidence directory outside the checkout is also supported; each launch requires a new `run.json`. Set `VERIFY_NODE` to the absolute path of a Node 24.22.1 executable if the shell's default differs.

Ready means the owned port serves the real landing heading and the isolated DB has every journaled migration. The helper prints `ready-public`. An empty DB needs no seed for anonymous navigation. This is **not authenticated workspace readiness**: sign in with a designated test account and create a workspace through Settings → Workspaces → New workspace for private journeys. The old README's `harbourhack`, 610 credits and 24-post fixture are not current seed data. Never substitute mocked identity or seeded internal setters to make a journey pass.

Multiple runs use separate checkouts, browser contexts, ports and database clusters. Ports are allocated dynamically; a bind collision fails launch and triggers cleanup. Never attach to or take over the colliding listener. A Clerk account remains shared external identity even with isolated local data; use designated test accounts for account-changing journeys.

## Doctor

Run this read-only check before driving, and again whenever the instance seems wrong:

```sh
python3 .cursor/skills/verify-slowlane/scripts/control.py doctor "$RUN_DIR/run.json"
```

It checks the recorded process start time, listener process group, actual Slowlane HTML and migration count. It records revision, Node version and workspace count in `doctor.json`. The revision identifies HEAD; the copied tracked files may include local edits. Check the source diff when attributing a result. For signed-in work additionally require visible workspace identity, a successful bootstrap and the intended workspace; `ready-public` alone proves none of those.

## Drive

Run the landing journey against the live isolated instance:

```sh
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/landing.mjs "$RUN_DIR/run.json"
```

`PLAYWRIGHT_MODULE` is optional when `playwright` resolves normally. Otherwise set it to the absolute path to the installed Playwright module entry point. Install matching Chromium with that package's CLI (`"$VERIFY_NODE" /path/to/playwright/cli.js install chromium`) if needed, or set `CHROMIUM_EXECUTABLE_PATH` to a Chromium executable for the host running the harness. Under WSL, use Linux Node and Chromium.

The helper clicks all four CTA links, requires a rendered auth textbox after each click, and opens `/home` anonymously to require the real sign-in redirect. It uses a fresh browser context, no route interception and no auth bypass. A navigation that ends at a loading spinner fails.

For the mapped authenticated journeys use the executable harness:

```sh
# Use VERIFY_NODE and RUN_DIR from the launch step above.
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/authenticated.mjs "$RUN_DIR/run.json"
```

For live Relay, launch a new instance with `VERIFY_LIVE_RELAY=1` only after the user authorizes reuse of the existing OpenAI key. That opt-in adds only `OPENAI_API_KEY` and `CHAT_MODEL` to the launcher's allowlist; it writes neither secret to the manifest. Without it, private non-AI journeys still run and the live Relay journey reports a missing precondition. It does not enable media providers, social connections or workers.

The authenticated harness uses `@clerk/backend`, `@clerk/testing/playwright` and `@playwright/test` from this repo's existing ignored `.slowlane/e2e-tools/node_modules`. Override `VERIFY_TOOLS_DIR` with an absolute package directory when using another installed tool environment. For a clean machine, install `@clerk/backend@2.33.8`, `@clerk/testing@2.2.50` and `@playwright/test@1.64.1` into an isolated tools directory using `npm install --prefix /tmp/slowlane-verify-tools @clerk/backend@2.33.8 @clerk/testing@2.2.50 @playwright/test@1.64.1`, then export `VERIFY_TOOLS_DIR=/tmp/slowlane-verify-tools`. Set `CHROMIUM_EXECUTABLE_PATH` as above if the installed browser revision differs. The authenticated script requires Node 24 for its environment-file loader.

It runs Doctor before provisioning fixtures, then refuses production Clerk keys, creates one unique `+clerk_test@example.com` user and its owned organization through the real development Backend API, signs in through the real Clerk form, handles test OTP and organization selection, and creates app workspaces/audience/angles/drafts through UI controls. The Clerk organization satisfies Clerk's sign-in task; it is not an app workspace. Credentials remain in memory; exact owned fixture IDs go in a mode-0600 scratch manifest for recovery. No cookies, JWTs, passwords or auth storage-state files go in evidence. Clerk testing tokens bypass bot detection; no app routes or API responses are mocked. See [Clerk's Playwright setup](https://clerk.com/docs/guides/development/testing/playwright/overview) and [test email/OTP rules](https://clerk.com/docs/guides/development/testing/test-emails-and-phones).

The harness covers empty authenticated Home, workspace creation/rename and both switch entries, Studio catalog and AI-image draft/Library, campaign audience creation and five angles, incomplete drafts, brief review/approval, placement review/confirmation/Calendar, and optionally live Relay completion/reopening and Stop after partial text. Review reads `/api/brand/:workspaceId/profile` immediately before submission and sends its validated `revision` as `brandRef.expectedKnowledgeRevision` with `kind: current`; the proof asserts the actual request payload. The production Planning reference adapters now validate current scoped audience, angles, account fingerprints and frozen brief context. Studio exposes scheduling controls backed by real options, review and confirm APIs. Empty migrations still lack the connected account, ready approved media and Billing entitlement required to finish these journeys.

To verify consent withdrawal through completed erasure, launch a fresh instance with only `VERIFY_PERFORMANCE_JOBS=1`, then drive with `VERIFY_FOCUS=performance`. The [consent recipe](features/performance-consent.md) runs the app's local job endpoint once using a disposable service credential. It verifies both workspaces' retention outcomes and explicit owner re-enablement. The default run stops at pending erasure. No live collection or provider is configured.

For the complete local review → approval → scheduling proof, launch a **new** instance with the explicit producer-fixture opt-in, then drive the focused journey:

```sh
export RUN_DIR="$(mktemp -d /tmp/slowlane-evidence-XXXXXX)"
VERIFY_POPULATED_PRODUCERS=1 python3 .cursor/skills/verify-slowlane/scripts/control.py launch "$RUN_DIR/run.json"
VERIFY_FOCUS=studio,planning,publishing "$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/authenticated.mjs "$RUN_DIR/run.json"
```

This opt-in adds only known dummy YouTube/keyring/R2 configuration, recorded as `synthetic_producer_environment` in the manifest. It does not reuse real social or storage credentials. After real Clerk sign-in and UI workspace creation, `workspace-producer-baseline` invokes `seed-producer-fixtures.mjs` against the manifest-owned loopback PostgreSQL cluster. The helper attests process identity, data directory, port and migration readiness before writing. It supplies one synthetic connected YouTube account with upload/read grants and a credential round-tripped through the production encrypted vault, an approved synthetic paid Billing baseline checked by the production entitlement runtime, and one ready Creative video produced through actual quote/approve/runner/quota/receipt contracts. The draft and annotation are setup inputs; ready output, job and quota transitions are produced by those contracts. `ffmpeg` with `libx264` is an additional prerequisite. The production generation service/runner, original credit settlement and Pilot storage hold/capture execute with controlled Replicate and R2 transports. The MP4 is locally encoded and decoded; browser interception serves it only at the fixed all-zero fixture R2 account host. The isolated server aliases only the AWS SDK client transport, retaining actual SDK serialization/deserialization and serving HEAD/GET from an owned immutable byte manifest. The populated browser denies all R2 host resolution with direct networking and uses raw CDP Fetch interception for the actual redirected R2 target, since ordinary Playwright routes do not cover that redirect hop. Unknown storage paths are blocked; only the exact owned bytes/hash may be fulfilled. A separate preload blocks live R2 HTTPS/fetch if that alias is absent or wrong. The synthetic paid catalog and credit lot are setup prerequisites, not free-pilot generation or production pricing acceptance. The populated instance also creates its own temporary `publishing.jobs.run` credential for the actual private confirmation factory; no Publishing runner or cron starts, and the secret is removed with scratch state. The final read-only proof checks one original held unit of the lifetime50 meter.

These fixtures represent external producer outputs. They do **not** prove real YouTube OAuth, purchasing, paid generation or an object-store upload. They never create the campaign, immutable brief, campaign approval, placement snapshot, Publishing approval or Publishing job being tested. Those records must result from the browser controls. Production authorization, reference validation, provenance, entitlement, snapshot/digest, expiry, retention and scheduling code all execute. The proof edits the reviewed caption, requires a fresh review, explicitly approves and schedules, reloads Calendar, then checks one future job, one approval and retained immutable media in the run's DB. Scheduling proof ends at durable future work and Calendar; no social post is sent and worker execution/provider acceptance remains unverified.

For a separate schedule editing run, add `VERIFY_PUBLISHING_RESCHEDULE=1` to the populated YouTube launch command above. The isolated app enables `PUBLISHING_RESCHEDULE_ENABLED`. The same focused drive challenges a superseded approval, approves the replacement brief, checks Calendar navigation and DST, reschedules and cancels the owned future placement, then archives the campaign. Evidence of the original held unit precedes those edits. This option excludes Instagram, Relay, multi-member and worker profiles.

The producer helper runs outside Next's compiler with `server-runtime.mjs`, a Node module hook that replaces the `server-only` marker package and, only for authenticated producer setup, supplies the verified Clerk Backend SDK session adapter. Standalone setup has no Next request store. The browser supplies its actual session JWT only in the child process environment; a fixture-only adapter authenticates it with the Clerk Backend SDK, checks the current active session, and then calls unchanged production `requireActor`. Invalid-signature and wrong-authorized-party controls must reject. No Actor or pilot grant is fabricated and no session token is retained. This standalone SDK authentication remains distinct from normal Next request authentication. The browser scheduling journey separately uses the normal production Clerk actor composition and authorized routes. The harness supplies the manifest's dummy environment and its isolated DB URLs automatically. Prefer the harness over manually seeding. The default empty-fixture run must report missing account/media/entitlement prerequisites for dependent journeys rather than claiming success; paid media generation remains separate. Historical reports from before these adapters existed document their then-current blockers, not the status of the current implementation. Only a retained result from a new run can certify the new journey.

For a focused rerun use `VERIFY_FOCUS=planning` (or `studio`, `publishing`, `relay`, or a comma-separated list); authentication and workspace setup still run, and the result explicitly names its focus. Do not treat omitted features as verified. For additional journeys reuse the same Playwright locators. API diagnostics are read-only: `/api/identity/workspaces` is GET, `/api/identity/bootstrap` is POST and must be observed from normal app traffic rather than called as a read-only probe. Planning GETs need `?workspaceId=<selected workspace UUID>`. Relay's legacy chat API takes the selected workspace **name** as its `workspace` query, not the identity UUID. UI mutations must remain UI-driven.

## Controlled Instagram connection and scheduling

The optional [Instagram recipe](features/instagram-scheduling.md) uses the real
Clerk development sign-in, owner connection UI, signed OAuth state/callback,
professional-account selection, Planning approval and Studio copy/scheduling
controls. Enable it only in a new disposable instance:

```sh
VERIFY_POPULATED_PRODUCERS=1 VERIFY_CONTROLLED_INSTAGRAM=1 python3 .cursor/skills/verify-slowlane/scripts/control.py launch "$RUN_DIR/run.json"
VERIFY_FOCUS=studio,planning,instagram "$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/authenticated.mjs "$RUN_DIR/run.json"
```

This profile rejects live Relay and Brand worker opt-ins. It supplies only dummy
Meta/keyring/storage configuration and a controlled external consent/Graph
boundary; production app APIs and authorization remain real. It requires the
exact registered26 migration chain and owned database attestation before its
preload can run. The app URL uses literal `localhost`, which the production OAuth
validator permits for HTTP, after requiring loopback-only DNS; the owned listener
and database still bind127.0.0.1. The default profile keeps its original origin
and behavior. Both browser DNS and server HTTP guards deny live Meta/R2 access.

No synthetic YouTube account is supplied. The generation baseline still uses the
explicit synthetic paid catalog/credits and actual generation contracts; it does
not prove free Pilot generation. Its locally encoded source is3.2seconds so the
actual Instagram normalizer can produce a new compatible copy. The browser plays
that new copy, approves it separately (HTTP201), selects the actual existing
`#existing` tag and creates/reloads one future placement. No Publishing worker
runs. Controlled consent is not Meta login, App Review, business verification or
operator approval. This local HTTP origin does not prove public HTTPS media
fetch; the production fetch policy is unchanged. Normal exact-owned Clerk and
instance cleanup applies after failures too.

## Evidence

Keep `run.json`, `doctor.json`, migration/server logs, screenshots, ARIA snapshots, action/result records and browser/network errors in `RUN_DIR`. The authenticated helper writes `authenticated-result.json`, `authenticated-network.json`, `authenticated-browser-errors.json`, per-journey screenshots/ARIA snapshots, read-only persisted-state JSON, and `auth-cleanup.json`. Its result lists each journey independently and exits nonzero for any failure or blocker. The landing helper writes `result.json`, `network.json`, `browser-errors.json`, `landing-before.png`, and one screenshot/snapshot per entry point. Network evidence contains methods, origins, paths and statuses, not bodies or authorization headers.

Proof must record the real user action and resulting state. For mutations, reopen through another UI view or reload, and corroborate persisted state with read-only API/SQL evidence scoped to this run's DB. A toast, network 200, or final screenshot alone does not prove persistence. Never use internal state setters or test-only endpoints as user-path proof. Mocks are permissible only at an existing external production adapter, and such proof must say which boundary was replaced. `apps/web/test-harness/identity-provider-browser.mjs` mocks Clerk and fetch: useful component regression evidence, insufficient live app proof.

Record failed or blocked entry points explicitly. Missing credentials, audiences, media, provider quotes or connected accounts fail the dependent journey; don't replace it with a simpler passing journey. When exercising test/dry-run behavior, observe files, DB changes, network calls and Git refs; never infer absence of side effects from its name. This launcher disables workers and omits real media/social provider keys. Its producer opt-in supplies only dummy external-producer configuration; its separate live-Relay opt-in includes the authorized model key. It still contacts Clerk and serves normal Next browser requests.

## Cleanup

Always execute after a drive failure as well as success; launch failures attempt this automatically:

```sh
# The authenticated harness normally deletes its owned Clerk fixtures in finally.
# After interruption or auth-cleanup failure, recover exact owned fixture IDs FIRST:
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/authenticated.mjs "$RUN_DIR/run.json" --cleanup-auth
python3 .cursor/skills/verify-slowlane/scripts/control.py cleanup "$RUN_DIR/run.json"
python3 -c 'import json, pathlib, sys; p=pathlib.Path(sys.argv[1]); s=json.loads((p/"run.json").read_text()); assert s["cleaned"] and not pathlib.Path(s["scratch"]).exists(); assert (p/"doctor.json").is_file() and any((p/n).is_file() for n in ("result.json", "authenticated-result.json")); print("Evidence survives cleanup:", p)' "$RUN_DIR"
```

Local cleanup refuses to delete scratch state while the Clerk fixture manifest still exists, preserving exact IDs for recovery. The helper terminates its recorded Next process group after checking process start time, stops its own PostgreSQL data directory, and deletes only the disposable checkout/cluster. Never kill by process name or delete evidence. If cleanup reports an error, inspect the recorded PIDs/ports and retry the owned instance's cleanup before starting another run. Close browser contexts you created. A failed startup may not have `doctor.json`/`result.json`; retain its logs and mark it failed rather than claiming the final evidence check passed.

## Helpers

- `python3 .cursor/skills/verify-slowlane/scripts/control.py {launch,doctor,cleanup} "$RUN_DIR/run.json"`: lifecycle and read-only health check. Use one subcommand at a time.
- `"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/authenticated.mjs "$RUN_DIR/run.json" [--cleanup-auth]`: real test-user UI journeys, or exact-owned Clerk cleanup recovery.
- `"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/landing.mjs "$RUN_DIR/run.json"`: mapped anonymous browser journey and evidence capture.
- `seed-producer-fixtures.mjs` is invoked automatically by the authenticated harness for `VERIFY_POPULATED_PRODUCERS=1` runs. Its exact standalone invocation, from `apps/web` with the manifest's `synthetic_producer_environment`, `APP_ORIGIN`, `DATABASE_URL`, `DATABASE_URL_UNPOOLED`, resolved `VERIFY_TOOLS_DIR` and the fresh actual browser `VERIFY_PRODUCER_SESSION_TOKEN` supplied only in its environment, is `"$VERIFY_NODE" --import "$VERIFY_ROOT/.cursor/skills/verify-slowlane/scripts/server-runtime.mjs" --import tsx "$VERIFY_ROOT/.cursor/skills/verify-slowlane/scripts/seed-producer-fixtures.mjs" "$RUN_DIR/run.json" "$UI_WORKSPACE_ID"`, where `VERIFY_ROOT` is the absolute repository root and the workspace was just created through the UI. It permits pre-existing UI creative drafts but refuses duplicate connected accounts, ready-media/billing producer baselines; never rerun it to overwrite application state. It writes `producer-fixtures.json` and the local MP4 belongs to disposable scratch.
- `server-runtime.mjs` is a loader helper, invoked by the preceding `--import`; do not run it as a separate proof.

For upkeep as the app changes, use `/maintain-verification-skill`.
