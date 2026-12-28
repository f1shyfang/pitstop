# Device theme and tour navigation

[Issue #370](https://github.com/f1shyfang/pitstop/issues/370) covers Settings-S05 and Settings-S06 in [#1](https://github.com/f1shyfang/pitstop/issues/1). **Both checks passed** on `8ac98ccb0cfd1410663ddaf753bd45352c365cc8`. The browser run used the unmodified tracked source.

## Setup and controls

- Ran `pnpm install --frozen-lockfile` with Node 24.22.1 and pnpm 12.14.0. All seven tests passed with `pnpm --filter @repo/web exec vitest run src/components/fastlane/settings-shell.test.tsx`.
- Launched the default verify-slowlane checkout with its own loopback PostgreSQL cluster. `python3 .cursor/skills/verify-slowlane/scripts/control.py doctor "$RUN_DIR/run.json"` returned `ready-public` with 52 migrations and zero workspaces. A read-only query found zero actors.
- Used two isolated Chromium 159.0.8154.6 browser contexts as device profiles A and B. Signed in through the development Clerk form in each. A created two workspaces in Settings → Workspaces and selected the second. B signed in afterward. Both bootstrap POSTs returned 200. The sessions were distinct, the Clerk user matched the sole database actor, and B saw both owner memberships and the same selected workspace.
- Extended the settings recipe with a private Playwright driver. All app changes used visible controls. The driver read the theme key, observed app responses and queried only the run database in read-only mode. No storage injection, mocked responses or extra provider profiles were used.

## Settings-S05 · Independent themes

At each checkpoint the shell's `dark-theme` class matched the rendered mode. On Settings and Home the **Light mode** switch was checked for light and unchecked for dark. The values below are reads of `localStorage["fastlane:dark"]`.

| Action | Result after navigation and reload | Other profile |
| --- | --- | --- |
| Open Settings in both profiles | Both started light with the key absent. | Same actor and workspace. |
| A switched to dark in Settings, reloaded, then opened and reloaded Home. | A stayed dark with `true`. | B stayed light in Settings before and after reload and on Home. Its key was still absent. |
| B switched to dark on Home and reloaded, opened Settings, switched back to light and reloaded, then reopened and reloaded Home. | B retained `true` through the move to Settings and `false` on return to Home. | A reloaded Home and still had dark mode and `true`. |
| A switched to light on Home, reloaded, opened Settings and switched back to dark. | A carried `false` to Settings and reloaded there with `true`. | B reloaded Home and still had light mode and `false`. |

## Settings-S06 · Tour

In A, **Replay the tour** opened step 1 with focus on Close. **Next** advanced through the numbered dialogs. At each step the title and **Open page** href matched the destination.

| Action | Observed result |
| --- | --- |
| Advance to step 5 and click **Done**. | The dialog closed and focus returned to Replay. |
| Replay, advance to step 2 and press Escape. | The dialog closed and focus returned to Replay. |
| Replay, advance to step 3 and reload Settings. | The dialog stayed closed. The next replay started at step 1. |

For each row below, replayed from Settings, advanced to the indicated step and clicked **Open page**. Checked the exact URL, visible level-one heading, selected workspace, dark theme and absence of the dialog both on arrival and after reload. Returned via the account menu to Settings after each visit. The tour stayed closed until replayed.

| Step | Destination | Heading on arrival and reload |
| --- | --- | --- |
| 1 | `/home` | Home |
| 2 | `/strategy` | Strategy |
| 3 | `/studio` | Studio |
| 4 | `/radar` | Radar |
| 5 | `/brand` | Brand |

**Workspace change during step 4.** With Radar's tour step open in A, B selected the first workspace through the sidebar. B showed the first workspace and remained light. A still showed the second workspace and step 4 before reconciliation. Taking A offline and back online triggered the app's own bootstrap without a document reload. It returned 200 with the first workspace. A showed that workspace in Settings, stayed dark and dropped the old dialog. Replay began at Home, step 1. After Escape and reloading both profiles, both showed the first workspace with A dark and B light.

## Persistence, limits and cleanup

Read-only SQL showed actor preference version 3 after setup, after the theme checks and after all five destinations. Both workspace and both member preference versions stayed at 1. Between setup and the deliberate workspace switch, the only non-GET app API traffic was bootstrap. The sidebar switch returned 200 on `PATCH /api/identity/me/preferences`. The selected workspace changed and actor version rose to 4, with all four other versions still at 1 after both final reloads.

There were no uncaught browser page errors. Both Radar page requests returned 200. One separate Radar manual-evidence GET returned 503 and the page indicated unavailable research features. This verifies navigation only. Research availability, live providers, physical devices and other browsers remain outside this check. No Relay generation, invitations or messages were attempted.

Closed both contexts and Chromium. Exact-owned Clerk cleanup deleted the disposable user. The organization helper returned no organization. Launcher cleanup stopped the app and database, marked the run cleaned and removed the scratch directory. Doctor, results, logs, network records, cleanup receipts and 79 screenshot/ARIA pairs survived outside the repository.
