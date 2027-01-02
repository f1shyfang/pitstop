# Support links, local drafts and Changelog

On 28 December 2026, all 27 browser checkpoints for [#371](https://github.com/f1shyfang/pitstop/issues/371)
passed on [`8ac98ccb`](https://github.com/f1shyfang/pitstop/commit/8ac98ccb0cfd1410663ddaf753bd45352c365cc8).
The saved draft survived sign-out on the same device. The UI scoped it to the
signed-in actor and selected workspace. Anyone with access to the browser's
origin storage could still read the saved bytes.

## Setup and access (Support-S01)

A private Playwright driver extended the verify-slowlane Support recipe with
the repository's Clerk form helper, two tabs and separate sign-ins. The default
isolated Next development launch used Node 24.22.1 and PostgreSQL 17.12.
`python3 .cursor/skills/verify-slowlane/scripts/control.py doctor "$RUN_DIR/run.json"`
reported `ready-public`, 52 migrations and zero workspaces. No optional provider,
producer, membership or worker profile was enabled.

| Action | Observed result |
| --- | --- |
| Open `/support` anonymously | The browser reached the Clerk email form. A read-only `GET /api/identity/workspaces` returned 401 `UNAUTHENTICATED`. Neither contact link nor the editor was present. |
| Sign in through development Clerk and select Support before creating a workspace | The app's bootstrap POST returned 200 with an actor and zero workspaces. “Choose a workspace” replaced the panel. Both contact actions and the editor were absent. |
| Create A and B through Workspaces, switch to A in Settings and follow the sidebar Support link | The workspace list GET confirmed owner access. The sidebar and a read-only query of the actor's `identity_preferences.selected_workspace_id` agreed. The panel opened at `/support`. |
| Inspect both contact links by accessible name and focus each | “Open support Discord” pointed to `https://discord.gg/aaAQ9VzQ6j`. “Draft an email” pointed to `mailto:hello@usefastlane.ai` and the address was visible. Both links accepted focus, had tab index zero and specified no new window. |

Neither contact action was activated. No requests to the advertised contact
hosts or Support, feedback or Changelog APIs were observed. The run makes no
claim about Discord availability, a mail handler, delivery or response time.

## Feedback and session boundaries (Support-S02)

The driver read the browser's version 1 local storage entry for each actual
actor and workspace pair. All changes used visible controls. Comparisons below
used the full serialized value or the saved kind, text, draft ID and timestamp.

| Action | Result and negative control |
| --- | --- |
| Start in A with both keys absent, try blank and whitespace-only input, then save a padded Idea | Save stayed disabled for both empty cases. The textarea exposed a 4,000-character limit. Save reported “Draft saved on this device. No message sent.” Reload restored one Idea with trimmed text and identical stored bytes. |
| Open a second tab on A and begin a Bug edit. Save a Question over the Idea in the first tab | The stored record retained its ID, advanced its timestamp and contained the new kind and text. |
| Try Save and then Remove from the stale tab | The device-change warning appeared. Save kept the unsaved Bug text and selection without a success toast. Neither action changed the newer bytes. Reload removed the warning and displayed the Question with an empty editor. |
| Cancel an edit, start another, then switch to B from the sidebar | Cancel left A unchanged. B had a blank editor, no article and no saved key. The sidebar selection matched the database. |
| Save a Bug in B, reload and switch back to A | Only B's trimmed Bug appeared after reload. A's Question was unchanged and the unsaved edit was gone. Switching to Changelog and back also restored the saved Question. |
| Sign the same owner into a fresh browser context | A distinct Clerk session bootstrapped the same actor and selected A. Neither storage key existed in this context and no draft appeared. |
| Sign out in the original browser with an edit open, then reopen `/support` | The editor and saved article disappeared. The signed-out shell offered “Sign in to continue” and a working sign-in link. The workspace GET immediately returned 401. Both saved values remained byte-for-byte intact. |
| Sign the owner back in on that device, then remove B's draft | A new session restored A's saved Question without the abandoned edit. B still showed its Bug. Removing it and reloading left an empty list in B and preserved A. A second sign-out again gated Support and returned 401 on the workspace GET. |
| After deleting the first Clerk fixture, sign in as an unrelated actor in the same browser | The new actor saw the workspace gate, then an empty editor in its own newly created workspace. Its key was absent while A's saved bytes remained. The two actors shared no membership. |

## Changelog and navigation (Support-S03)

From Feedback, pressing Enter on Changelog switched the pressed states and
hid the editor. “Welcome to the new Pitstop” was dated 24 October 2026.
Enter on “Read details” expanded an inline description of Home, Strategy,
Studio, Radar and Brand, including the supplier purchasing deferral. Space
collapsed it. The main panel contained no link to `/home/welcome`.

Returning to Feedback and reopening the details kept `/support` and the same
history length. Back returned to Workspaces with A selected. Forward returned
to Support on Feedback. Reload from expanded Changelog also started on Feedback.

## Checks and cleanup

- `pnpm install --frozen-lockfile` passed with pnpm 12.14.0.
- `pnpm --filter @repo/web exec vitest run src/components/fastlane/support-panel.test.tsx`
  passed all 26 tests. Denied storage, malformed data, reset races and storage
  caps were component coverage only. The browser run used ordinary device storage.
- The first run stopped after 20 checkpoints because the driver waited for a
  redirect after sign-out. The shell showed the signed-out prompt instead.
  The fresh run checked the prompt, sign-in form and API denial directly.
  It recorded zero page errors and retained 35 screenshots with matching ARIA
  snapshots, action records, storage observations and network evidence outside Git.
- On both runs, the helper deleted each owned Clerk organization before its
  test user. Three cleanup receipts passed across the two runs. Local cleanup
  stopped the owned Next and PostgreSQL instances. Both manifests marked
  cleanup complete, both disposable directories were absent and evidence survived.

## Local PR checks

Both `./tools/ci/pr.sh --fast` (70 seconds) and `./tools/ci/pr.sh` (482 seconds)
passed. The standard run passed install, trust, policy, lint, types, all three
web shards, workspace tests and build. Web lint reported 1,010 warnings.

| Standard suite | Passed | Skipped | TODO |
| --- | ---: | ---: | ---: |
| Web 1 | 1,931 | 338 | 0 |
| Web 2 | 2,055 | 412 | 0 |
| Web 3 | 2,032 | 396 | 1 |
| Workspace packages | 117 | 6 | 0 |

Of 1,146 web skips, 1,001 were in `*.postgres.integration.test.ts` files
and 145 were in other suites. The TODO concerns Meta callback approval.
The six package skips were Dataset history tests gated by
`DATASETS_HISTORY_TEST_DATABASE_URL`. None of these count as verified.
The separate native and worker profiles were outside this documentation check.
