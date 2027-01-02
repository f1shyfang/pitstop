# Workspace rename after demotion and removal

On 28 December 2026, the owner saved one new name. The server rejected
two later saves made from previously authorized forms. The stored name
survived both attempts. This covers Settings-S01 / IDENTITY-11 in
[#367](https://github.com/f1shyfang/pitstop/issues/367) for
[epic #1](https://github.com/f1shyfang/pitstop/issues/1) at
[`8ac98ccb0cfd1410663ddaf753bd45352c365cc8`](https://github.com/f1shyfang/pitstop/commit/8ac98ccb0cfd1410663ddaf753bd45352c365cc8).

## Run and controls

The isolated Next.js development app used PostgreSQL 17.12 and the
[workspace identity recipe](../../../.cursor/skills/verify-slowlane/features/workspace-identity.md)
with `VERIFY_MULTI_MEMBER=1`. Doctor reported `ready-public`, 52 migrations
and zero workspaces. Two disposable development Clerk users signed in
through the real form in separate Chromium contexts. Each app bootstrap
returned 200 with an empty workspace list. The app reported distinct actors.

A private Playwright driver extended the recipe for keyboard input and
request timing. The initial owner, A, created one workspace in Settings.
All writes came from UI controls. Each stored value below came from an
uncached, authenticated GET of `/api/identity/workspaces/{id}` for that same
workspace. “Original” and “Saved” stand for two distinct generated names.

## Owner at 390 × 844 CSS pixels

| Action | Visible result and persisted state |
| --- | --- |
| Open Workspaces and use Tab and Enter on Rename | A was the owner. The field contained Original at version 1. Save name was disabled for the unchanged value. |
| Type spaces, then 80 and 81 ASCII letters | Spaces and 81 letters showed the 1–80 character alert. Save was disabled and Enter left each draft open. Both reads still showed Original at version 1. At 80, the alert cleared and Save was enabled. |
| Type a different valid draft, Tab to Cancel and press Enter | The field disappeared. Reload and the full detail read matched the initial state. No rename PATCH occurred during validation or Cancel. |
| Reopen with the keyboard, type Saved, Tab to Save name and press Enter | PATCH returned 200 for the same workspace at version 2. After reload, Saved appeared in the current workspace row, details and opened mobile menu. The owner GET confirmed Saved at version 2. Desktop reload also showed Saved. |

## Changes in authority

A invited B through Members. The isolated delivery runner claimed and
reconciled one attempt using the recipe’s in-memory email adapter. The link
stayed in memory. No Clerk invitation API or outbound email was used.
Before accepting, B received 404 `NOT_FOUND` with no data. After accepting
through the UI, B read Saved at version 2 as a member and saw the owner-only
notice with no Rename control.

For each case the acting owner used Tab and Enter to submit a distinct draft
at 390 × 844. Playwright paused the outgoing PATCH **before forwarding it**,
checked the draft and version, and let the role changes finish in another
tab. It then continued the original request unmodified. The current owner's
complete detail response was equal immediately before and after each
rejected request.

| Held save and intervening UI actions | Server and UI outcome | Current owner's read before → after |
| --- | --- | --- |
| A submitted at version 2. A transferred ownership to B (200). | A's PATCH returned 403 `FORBIDDEN`, requiring owner access. The editor disappeared. A saw the member notice without Rename, including after reload. | B read Saved v3 → Saved v3. |
| B submitted at version 3. B returned ownership to A (200), then A removed B (200). | B's PATCH returned 404 `NOT_FOUND`. The editor disappeared. B saw “No workspaces” before and after reload. A fresh GET by B also returned 404 with no data. | A read Saved v4 → Saved v4. |

Only three rename PATCH responses occurred, in order 200, 403 and 404.
Each transfer advanced the version once. A's final reload showed Saved
in details and the sidebar, and the owner GET still returned version 4.
No uncaught page errors were recorded.

## Evidence and limits

An earlier attempt stopped after successful bootstrap on `/home/new` while
waiting for a link on `/home`. The fresh run opened `/home` explicitly and
completed all rows above. Both runs closed browser contexts and deleted
their two owned Clerk users each before local cleanup. Neither created a
Clerk organization. Cleanup stopped each owned app and PostgreSQL instance
and confirmed the disposable directories were gone. Doctor, action and
network records, cleanup receipts and the successful run's 21 screenshot
and ARIA pairs remain outside Git.

This check covers rename only. Workspace switching, competing owner edits,
other #274 journeys, live invitation delivery, Relay and production were
outside the run.

## Local checks on the tested revision

| Command | Result |
| --- | --- |
| `pnpm install --frozen-lockfile` | Passed with Node 24.22.1 and pnpm 12.14.0. |
| `pnpm --filter @repo/web exec vitest run src/modules/identity/client/workspace-rename.test.tsx` | All 20 passed, also covered in the web shards. |
| `./tools/ci/pr.sh --fast` | All five checks passed in 66 s. |
| `./tools/ci/pr.sh` | All ten checks passed in 633 s, including the production build. Web lint reported 1,010 warnings and 167 informational diagnostics. |

Web shards 1–3 passed 1,931 / 2,055 / 2,032 tests and skipped
338 / 412 / 396 respectively. Of the 1,146 skips, 1,066 were in
`.postgres.` test files. The other 80 covered additional database and
schema checks (73), social browser modes (3), PDF checks (2), S3 (1)
and public website extraction (1). The one TODO concerns approval for
the Meta callback. Non-web packages passed 117 tests and skipped six
Dataset history cases without the dedicated PostgreSQL target.
