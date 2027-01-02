# Notification preferences across sessions and membership changes

[Issue #369](https://github.com/f1shyfang/pitstop/issues/369) covers Settings-S03 and Settings-S04 in [#1](https://github.com/f1shyfang/pitstop/issues/1). Tested [`8ac98ccb`](https://github.com/f1shyfang/pitstop/commit/8ac98ccb0cfd1410663ddaf753bd45352c365cc8) on 28 December 2026.

**Both first-save races had one winner.** Each losing session showed the unconfirmed choice, disabled editing and required a fresh read before retry. Demotion and removal stopped previously authorized saves. On rejoin, a matching version alone could still apply an old choice to the new membership. The server rejected that same choice when the current UI sent the old membership ID.

## Run conditions

- The multi-member launcher started an isolated Next development app and PostgreSQL 17.12. Doctor reported the tested revision, Node 24.22.1, all 52 migrations and zero workspaces. The tracked source was clean.
- Two Chromium contexts signed in through development Clerk as A. The session IDs differed and the Clerk user matched. A third context signed in as B, a distinct app actor. Each sign-in produced an HTTP 200 bootstrap. A created the primary workspace through Settings.
- Both joins used the documented disposable signing key, Members UI and acceptance page. The production delivery runner claimed one attempt per join. Its external email adapter captured the link in memory. No Clerk invitation or email went out.
- The manual Playwright extension clicked the actual switches in Settings → Notifications. It checked the outgoing version and membership ID, rendered values, uncached authenticated preferences GETs and read-only SQL against the run database. Only the two legacy controls below changed the request shape. No app response was substituted.

## Settings-S03 · Workspace intent

| Action | Result and persisted control |
| --- | --- |
| Open both owner sessions | All notification email, Failed posts and Disclosure review were on at workspace version 1. SQL showed a version 1 row and zero preference updates. |
| Click All notification email off in A’s first session and Failed posts off in the second concurrently | Both sent `workspaceVersion: 1`. Failed posts returned 200 and persisted off at version 2. All notification email returned 409 and remained on. SQL showed one update. |
| Click Reload current preferences, review, then explicitly switch All notification email off | The reload displayed the winning value and the previous choice. SQL still showed one update. The version 2 retry returned 200 and advanced to 3. |
| Turn Disclosure review off and reload both sessions | The version 3 save returned 200. Both sessions read all three off at version 4. A’s personal settings remained at version 1. |
| Check B before and after joining | Before acceptance B’s GET returned 404 without data. After joining, B read workspace version 4 and saw three Owner only labels. B enabled personal Usage cap and reloaded at personal version 2. A’s personal settings stayed at defaults. |
| Transfer ownership to B and use A’s still-open All notification email switch | Transfer returned 200. A’s attempt to turn email back on returned 403. A’s three workspace switches disappeared and the six personal switches remained available. B reloaded as owner. SQL showed workspace version 4, both personal rows unchanged and four preference updates before and after denial. |

## Settings-S04 · Personal intent

A’s two sessions now had member access. Successful personal changes advanced only the acting user’s version in that workspace.

| Action | Result and persisted control |
| --- | --- |
| Race Content ready to review off against Daily digest off at `memberVersion: 1` | Daily digest won with 200 at version 2. Content ready to review returned 409. Reload current preferences showed the winning change with five primary-workspace updates both before and after reload. Explicitly retrying Content ready to review returned 200 at version 3. |
| Turn off Urgent decisions, enable Unfinished work and Usage cap, then turn off Social accounts | Four 200s advanced A through versions 4–7. Both sessions reloaded with only Unfinished work and Usage cap on. B retained personal version 2. SQL showed ten preference updates. |
| B removes A while old controls remain open | Removal returned 200. SQL showed A’s personal row gone. A’s held Daily digest and earlier owner Failed posts saves both returned 404. Fresh GETs in both tabs returned 404 without data. B’s row, workspace settings and update count were unchanged. |
| B adds A again through the isolated fixture | A reloaded as a member with a different membership ID. Personal version 1 had Content ready to review, Daily digest, Urgent decisions and Social accounts on. The other two were off. Workspace version 4 and B’s version 2 survived. |

### Old tabs after rejoin

Each test clicked Daily digest in a tab opened under A’s previous membership. For the two legacy requests Playwright removed only `membershipId` from the outgoing UI PATCH and forwarded it to the real route.

| Request | Result |
| --- | --- |
| Original membership ID, version 1, off | HTTP 409 reported a membership change despite the matching version. Reload current preferences prompted Refresh workspace. Refresh showed the new membership’s defaults. |
| No ID, version 7, on | HTTP 409. SQL still showed the new row at version 1 and ten preference updates after both rejected requests. |
| No ID, version 1, off | HTTP 200. A fresh read and reload showed Daily digest off on the **replacement membership** at version 2. |

This is the [version-only compatibility limit documented in #1](https://github.com/f1shyfang/pitstop/issues/1#issuecomment-8101194545). A legacy caller cannot distinguish two memberships at the same version. Only the membership-aware request detected the replacement at version 1.

### Readback and isolation

A enabled Unfinished work with the new membership ID at version 2. Both sessions reloaded at version 3 with Daily digest and Usage cap off and all four other personal switches on. SQL showed 12 primary-workspace preference updates. B remained at personal version 2 with only Unfinished work off.

A created a second workspace, saw both scopes at version 1, turned off Social accounts and reloaded at personal version 2. B’s GET there returned 404. Switching back via the sidebar and reloading recovered A’s primary member values at version 3. Switching via Settings → Workspaces restored the second workspace’s owner controls and Social accounts off. Final primary SQL matched both rows and the 12-update count from before the switch.

## Limits and cleanup

The UI described saved intent and conditional delivery. Browser notification permission remained `default` at every recorded readback. No notification delivery, live Relay, other provider integration or deferred invitation feature was tested for acceptance.

The driver recorded no page errors. It closed the browser contexts and deleted both owned Clerk test users. No Clerk organizations were created. Local cleanup stopped the owned app and database and removed the disposable checkout, database and signing key. The cleaned manifest, Doctor, action and network records, cleanup receipt and 51 screenshot/ARIA pairs survived outside Git.
