# Verification skills and browser journeys

The project-local [verify-slowlane skill](../../.cursor/skills/verify-slowlane/SKILL.md) is the maintained entry point for exercising the real app. Ask your agent to load its `SKILL.md`, read the [feature map](../../.cursor/skills/verify-slowlane/features/README.md), and drive the relevant journeys. The skill and executable helpers are checked into the repository; personal skill installations are not required to read and follow them.

## Journey recipes

| Recipe | Observable proof |
| --- | --- |
| [Landing and auth](../../.cursor/skills/verify-slowlane/features/landing-auth.md) | Four public CTAs render auth forms; protected Home redirects to sign-in. |
| [Workspace identity](../../.cursor/skills/verify-slowlane/features/workspace-identity.md) | Create, rename and select a workspace through both switch entries. |
| [Relay chat](../../.cursor/skills/verify-slowlane/features/relay-chat.md) | Live reply completes and reopens; Stop persists partial output. |
| [Studio and Library](../../.cursor/skills/verify-slowlane/features/studio-library.md) | Discover formats, save a draft and reopen it in Library. |
| [Campaign planning](../../.cursor/skills/verify-slowlane/features/campaign-planning.md) | Audience and angles persist; review captures the current Brand reference and owner approval preserves the immutable brief. |
| [Publishing scheduling](../../.cursor/skills/verify-slowlane/features/publishing-scheduling.md) | Edit and re-review a placement, explicitly approve/schedule, reload Calendar and verify the future job, approval and media retention. |

## Setup

Run commands from the repository root. Follow the skill's dependency setup first: Node 24.22.1, pnpm 12.14.0, installed workspace dependencies, Python 3, PostgreSQL 17 binaries with `vector`, Playwright and Chromium. Authenticated runs also need the Clerk/Playwright tool packages described in the skill; populated producer fixtures need `ffmpeg` with `libx264`.

Configure Clerk in the ignored `apps/web/.env.local` or calling environment. Authenticated fixtures require development keys. The harness creates a disposable real Clerk user and organization, signs in through the normal form, and creates app workspaces through the UI. Configure `VERIFY_TOOLS_DIR`, `PLAYWRIGHT_MODULE` and `CHROMIUM_EXECUTABLE_PATH` as described in the skill when packages or browsers live outside their default locations.

The launcher creates a disposable checkout, PostgreSQL cluster and free loopback port. It applies the migration journal and checks the real landing page. It copies tracked source, including tracked local edits; stage intended new files before launching. It links installed dependencies and public assets, which the verification run must treat as read-only, and disables webpack disk caching only in the disposable configuration. Use this launcher rather than sharing the user's dev server or configured database.

## Anonymous navigation

Ensure Node 24.22.1 is on `PATH`, or export `VERIFY_NODE` to its executable before these examples; they preserve that override. Set `VERIFY_PGBIN` to the PostgreSQL binary directory for your machine. The latter defaults to `/opt/homebrew/opt/postgresql@17/bin`.

```sh
export VERIFY_NODE="${VERIFY_NODE:-$(command -v node)}"
export RUN_DIR="$(mktemp -d /tmp/slowlane-evidence-XXXXXX)"
python3 .cursor/skills/verify-slowlane/scripts/control.py launch "$RUN_DIR/run.json"
python3 .cursor/skills/verify-slowlane/scripts/control.py doctor "$RUN_DIR/run.json"
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/landing.mjs "$RUN_DIR/run.json"
python3 .cursor/skills/verify-slowlane/scripts/control.py cleanup "$RUN_DIR/run.json"
```

`ready-public` proves the owned app and migrations are ready. It does not prove a signed-in session or workspace. An empty migrated database contains no demo workspace, connected account, approved media or paid entitlement.

## Authenticated review, approval and scheduling

Use a new evidence directory for each launch. This focused run includes real authentication and workspace setup, Studio, campaign review/approval and placement scheduling. Relay is explicitly recorded as not run.

```sh
export VERIFY_NODE="${VERIFY_NODE:-$(command -v node)}"
export RUN_DIR="$(mktemp -d /tmp/slowlane-evidence-XXXXXX)"
VERIFY_POPULATED_PRODUCERS=1 python3 .cursor/skills/verify-slowlane/scripts/control.py launch "$RUN_DIR/run.json"
VERIFY_FOCUS=studio,planning,publishing "$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/authenticated.mjs "$RUN_DIR/run.json"
python3 .cursor/skills/verify-slowlane/scripts/control.py cleanup "$RUN_DIR/run.json"
```

`VERIFY_POPULATED_PRODUCERS=1` supplies synthetic external account, paid Billing entitlement and ready-video prerequisites in the owned database. Production credential-vault, account-capability, hashing, storage and entitlement contracts execute, with simulated external object-store responses. The standalone Billing setup supplies the attested workspace owner's actor outside a Next request; browser mutations use real Clerk request authentication. The fixture helper never creates the campaign, brief, campaign approval, placement, Publishing review or Publishing job under test. Those records must result from normal browser controls.

This proves downstream review, approval and durable scheduling. It does not prove real OAuth, purchases, paid media generation, object upload, worker execution or live social publication. Workers are disabled; no social post is sent.

## Include live Relay

After the user authorizes reuse of an existing OpenAI key, reuse the Node/browser setup above, launch a new run with both opt-ins and omit `VERIFY_FOCUS`:

```sh
export RUN_DIR="$(mktemp -d /tmp/slowlane-evidence-XXXXXX)"
VERIFY_LIVE_RELAY=1 VERIFY_POPULATED_PRODUCERS=1 python3 .cursor/skills/verify-slowlane/scripts/control.py launch "$RUN_DIR/run.json"
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/authenticated.mjs "$RUN_DIR/run.json"
python3 .cursor/skills/verify-slowlane/scripts/control.py cleanup "$RUN_DIR/run.json"
```

The launcher reads the existing `OPENAI_API_KEY` and optional `CHAT_MODEL` privately; never paste a key into a command or evidence. This opt-in makes live model requests and covers reply completion/reopening and Stop after partial text. Without it, a full authenticated run reports Relay's missing precondition. A focused run records excluded journeys as not run; it does not certify the whole map.

## Evidence and cleanup

Keep `RUN_DIR` outside disposable scratch. It retains the source/run manifest, Doctor result, migration/server logs, screenshots, ARIA snapshots, action/network records, per-journey results and scoped persisted-state proof. The authenticated harness deletes its owned Clerk fixtures in `finally` and records `auth-cleanup.json`. Check actual results and side effects; a toast or HTTP 200 alone is insufficient.

Run cleanup after failures too. If an authenticated run was interrupted or its Clerk cleanup failed, recover the exact owned fixtures before local teardown:

```sh
"$VERIFY_NODE" .cursor/skills/verify-slowlane/scripts/authenticated.mjs "$RUN_DIR/run.json" --cleanup-auth
python3 .cursor/skills/verify-slowlane/scripts/control.py cleanup "$RUN_DIR/run.json"
```

Local cleanup refuses to delete scratch while Clerk fixture recovery is pending. It stops only the recorded app process group and owned PostgreSQL cluster, removes scratch and marks `run.json` as cleaned. Confirm the evidence still exists after teardown. Never kill processes by name or delete the evidence directory as cleanup.

## Component tests, CI and maintenance

The [Identity UI browser harness](../../apps/web/test-harness/README.md) uses mocked Clerk and fetch for deterministic component/layout regressions. Use it alongside the real-session skill. `pnpm lint`, `pnpm typecheck`, `pnpm test` and `pnpm build` remain separate quality checks; a successful local Next development journey does not certify a production build or deployment.

When routes, controls, prerequisites or observable outcomes change, update the skill and its feature recipes together. Add unmapped journeys before claiming coverage for them. Keep historical reports distinct from current proof; the [review/approval/scheduling report](2026-10-30-review-approval-scheduling.md) records the initial integration runs and their synthetic producer boundaries.
