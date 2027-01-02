# Brand demo videos and photos

Partial evidence for [#397](https://github.com/f1shyfang/pitstop/issues/397) · Brand-B11 and Brand-B12 · [#1](https://github.com/f1shyfang/pitstop/issues/1)

**Blocked on [#394](https://github.com/f1shyfang/pitstop/issues/394).** Tested [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b). No ready Brand demo or photo was established. Playback, classification, correction and loss of access to actual bytes remain open.

## Owner readback

The [Brand recipe](../../../.cursor/skills/verify-slowlane/features/brand.md) ran with a private Playwright extension, PostgreSQL 17.12, Node 24.22.1 and pnpm 12.14.0. Doctor verified 52 migrations and zero workspaces. The initial public-only instance was cleaned up. A fresh launch passed the existing Cloud proxy and CA settings to Next and Chromium for development Clerk, keeping loopback local. Sign-in and the app bootstrap succeeded. In Settings the user created a workspace. The selected ID from Identity matched the workspaces GET with role `owner`.

| Brand tab | File input | Brand list GET | Existing Creative media GET |
| --- | --- | --- | --- |
| [Demo videos](../../../apps/web/src/modules/brand/client/brand-media-library.tsx) · `/brand/demo-videos` | MP4, QuickTime | `productId=null&limit=50&usage=demo` | `context=demo_video&limit=50` |
| Photos and videos · `/brand/photos` | JPEG, PNG, WebP, MP4, QuickTime | `productId=null&limit=50` | `context=library&limit=50` |

Both tabs rendered an enabled chooser and an empty list. **Browse existing Creative media** returned 200 with zero ready items and no next page in each context. Selecting a text file in each chooser displayed “That file type cannot use the selected media purpose.” Reload restored the empty view. Uncached GETs of `/api/brand/{workspaceId}/media` before and after returned zero items and no next page. A fresh anonymous context returned 401 for each exact list query.

A separate Pilot status GET returned 500 and a subsequent read returned 200. No quota acceptance is claimed. After these checks, creation of a second workspace returned 401. This attempt did not prove workspace switching. Exact-owned Clerk cleanup passed before local cleanup.

## Membership changes with both tabs open

A fresh [two-user run](../../../.cursor/skills/verify-slowlane/features/brand.md#distinct-member-access-and-revocation) enabled only `VERIFY_MULTI_MEMBER=1`. The initial Doctor check passed with 52 migrations and no workspaces. Two disposable development Clerk users signed in through the form in separate Chromium contexts. App bootstrap returned 200 and their actor IDs differed. The owner created a workspace and invited the second user through Members. One delivery attempt ran through the application lease and reconciliation logic with local in-memory capture. Clerk email delivery stayed disabled.

| Browser action | Workspaces GET for the actor | Demo list | Photo list |
| --- | --- | --- | --- |
| Owner opened Demo videos | One, owner | 200, empty | 200, empty |
| Invitee signed in before acceptance | None | 404 | 404 |
| Invitee accepted in the UI (200) and opened each tab | One, member | 200, empty | 200, empty |
| Owner removed that member in Settings (200). Former member read again | None | 404 | 404 |
| Former member reloaded both tabs | None | 404 | 404 |
| Owner read again | One, owner | 200, empty | 200, empty |

All table reads used the original workspace ID for gallery queries and returned `private, no-store`. Denials exposed no redirect or media URL. Immediately after removal, both held pages still displayed their file chooser and empty list. After trying **Refresh library**, both showed **No workspace** with no chooser. Reload preserved that result. No separate media response was captured for the refresh buttons. The 404s above came from independent, uncached GETs.

The final Doctor check found one workspace. Read-only SQL confirmed one workspace, one membership and zero rows in each of `brand_media_links`, `creative_media` and `billing_pilot_storage_effects`. This proves loss of list access. It leaves the behavior of an already rendered asset open.

Earlier attempts stopped at an invitation 401 and two Doctor failures during landing page recompilation. The successful run warmed the landing page and passed Doctor before local delivery. Every two-user attempt recorded deletion of both owned Clerk users before stopping its app and cluster. All disposable checkout and database directories were confirmed absent. Raw captures, ARIA snapshots, network records and readbacks stayed outside Git.

## Shared evidence and its limits

- [#452](https://github.com/f1shyfang/pitstop/pull/452) closed #363 with real development Clerk session and expiry checks. [#456](https://github.com/f1shyfang/pitstop/pull/456) demonstrated denial after membership removal for Brand text. Neither exercised a populated gallery.
- The [#506 draft](https://github.com/f1shyfang/pitstop/pull/506) for #394 ([report at 631d4170](https://github.com/f1shyfang/pitstop/blob/631d4170c2709e475bed9a9d133782c50dfc80cf/docs/verification/issue-1/media.md)) tested 15e891c2. Both Library uploads returned 503 before storage. A separate loopback transport round-tripped bytes without creating app assets. The local decoder failed sandbox preflight. [#495](https://github.com/f1shyfang/pitstop/pull/495) changed provisioning preflight and tests. It supplies no successful runtime decode for this host. The separate [Studio change](https://github.com/f1shyfang/pitstop/commit/c3433abc5f7f26781a6a17f7c0eac3cdd36351a7) reads the current abort signal after effect replay. Its owner retains the builder retest. No shared upload matrix was repeated here.
- [#301](https://github.com/f1shyfang/pitstop/pull/301) decoded generated media and checked private reads with controlled storage, session and decoder adapters. It covers application contracts but cannot establish real object URL expiry or browser cache behavior.

## Local regression checks

The required `creative-media-upload.test.ts` passed 9/9. Additional focused Brand and Creative suites passed 150 tests covering saved purpose, context, version and workspace guards, late reads after detach and the preview redirect. Five database cases initially skipped without `TEST_DATABASE_URL`. The complete Brand media repository file then passed 6/6 on its own disposable PostgreSQL 17 cluster, including those five cases. The cluster was stopped and removed. These checks are separate from browser evidence.

## Remaining live checks

The #394 Creative verification owner needs an approved isolated multipart store with public access disabled, exact-origin PUT/GET/HEAD, Content-Type, exposed ETag and deletion, a passing sandbox decoder, working quota and owned media. Record a successful upload through the app with an immutable version. Keep the existing provider restrictions and epic deferrals.

1. In an owner workspace, upload an owned short MP4 through **Demo videos** and an image through **Photos and videos**. For each file use **Upload and verify selected files**, then **Save 1 Brand association**. Match the Brand link, Creative asset, version and usage before and after reload. Require advancing private playback and a decoded image. Save a photo purpose, correct it and verify the same link after reload. Check demo use separately.
2. With a new approved two-user run, verify a second actor can read the linked assets. Check anonymous and foreign workspace denial. Revoke membership while a preview is open, then refresh the library, navigate back and reload. Before changing either link, replay the member’s versioned app path and previously issued storage URL immediately and after 120 seconds. Confirm the owner still sees both assets.
3. Remove each association and verify both lists again. Brand removal keeps the Creative file. Check the removed link and the retained file separately, then confirm the authorized cleanup path with the #394 owner. The [Creative media DELETE route](../../../apps/web/src/app/api/workspaces/%5BworkspaceId%5D/creative/media/%5BmediaId%5D/route.ts) dispatches generated-output deletion. A supported teardown for ready custom uploads was not established. Replay the original versioned app paths and any previously issued storage URLs immediately and after the 120-second signature lifetime. Check both warm and fresh contexts for exposed bytes, redirects or stale previews. Keep URLs out of the report.
4. Record persisted state, exact-key deletion receipts, absence and quota reconciliation, delete exact owned Clerk fixtures, then clean up the isolated app and database.
