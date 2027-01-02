# Product and service recovery in Brand

Refs #396 and #1 (Brand-B08 through B10). On [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b), the owner could recover from two rejected photo uploads by removing the selection and saving the product with text only. Both attempts stopped before Creative issued an upload session. Saved product editing and a successful photo retry through main-image fallback remain open.

## Authenticated checks

The [Brand recipe](../../../.agents/skills/verify-slowlane/features/brand.md) ran with a focused Playwright driver outside Git. It used the isolated launcher with Cloud proxy and CA settings for Clerk, loopback bypass, PostgreSQL 17.12 with pgvector, Node 24.22.1, pnpm 12.14.0 and Chromium. Doctor confirmed the owned listener, 52 migrations and zero workspaces at launch. Each test user signed in through the development Clerk form. No organization was required. The app bootstrapped the actor and created the selected workspace through Settings. No provider or worker opt-in was enabled.

The revision below is the Brand profile revision. Each checkpoint paired rendered controls with fresh read-only profile and product list GETs for the selected workspace.

| Action on Brand → Products | Observed result |
| --- | --- |
| Open the new workspace, select **A service**, enter a description, save and reload. | Products was initially selected at revision 0 with an empty list. Both profile PATCHes returned 200. The reloaded service field and profile agreed at revision 2. |
| Select **Products** and reload. Fill a new product name and description, cancel and reload. | Products was selected at revision 3. The stored service description survived. Cancel sent no product write, the list stayed empty and the revision stayed at 3. |
| Reopen Add product, enter a new name, description and display price, select an owned 640 × 480 PNG and choose Save product twice, waiting for the first error. | The isolated Next server log recorded two Creative upload POSTs returning 503. The browser network filter omitted this workspace route. Each ARIA alert reported SERVICE_UNAVAILABLE and said the file was not attached. The draft retained all three fields and one selected file. No product appeared and the revision stayed at 3. |
| Choose **Remove selected photos**, then save without a file and reload. | The pending selection and error disappeared without a write. The product POST returned 200. Revision 4 contained one active product with the entered text and price, no main image and no demo. |
| Open **Manage photos**. | The product image request returned 200. The manager showed no attached photos and disabled Save photo order. There was no image to move or make first. |

## Mode changes and archive in a fresh workspace

A separate user created a text product first and reloaded at profile revision 1. The owner switched to service, saved a description and reloaded at revision 3, then switched back to Products and reloaded at revision 4. The row remained visible in both modes. All three product reads returned the same ID and identical fields.

**Remove** sent DELETE for that ID and returned 200. After reload at revision 5 the row was absent, the active list was empty and the saved service description was unchanged. Read-only SQL found the same product at product revision 2 with an archive timestamp. The earlier upload-recovery product in its separate workspace remained active at product revision 1. Across the disposable cluster, Creative media, Creative media effects and Pilot storage effects each had zero rows.

## Outstanding checks and owners

- **Brand product owner** — The reloaded row exposed Manage photos, Manage demo video and Remove. There was no text editor. The [collection route](../../../apps/web/src/app/api/brand/%5BworkspaceId%5D/products/route.ts) implements GET and POST. The [item route](../../../apps/web/src/app/api/brand/%5BworkspaceId%5D/products/%5BproductId%5D/route.ts) implements DELETE. Add a revision-checked update and an Edit form for name, description and display price. Verify cancel, stale rejection and reload while preserving the product ID and media links.
- **Creative and the isolated environment owner** — [#394](https://github.com/f1shyfang/pitstop/issues/394) and [draft #506](https://github.com/f1shyfang/pitstop/pull/506) document the missing approved private R2 configuration and failed Bubblewrap decoder preflight. The unchanged app needs both, including upload-session and quota recovery configuration. No approved configuration was available. The two Brand 503s establish the point of failure only.
- **Brand verification owner** — Once #394 supplies a working isolated path, retry a failed upload successfully. Save multiple owned photos, verify their exact versions, move a photo, choose Make first, save and reload. Revoke that exact main revision, reload and check that its preview is inaccessible and the next ready photo is main in both UI and readback. Archive that product and verify disappearance. Only removal of an unsaved selection and text-only archive were exercised here.

[Merged #253](https://github.com/f1shyfang/pitstop/pull/253) covered prior service and text archive journeys. [#182](https://github.com/f1shyfang/pitstop/pull/182) covered association recovery and [#301](https://github.com/f1shyfang/pitstop/pull/301) covered controlled native fallback. None establishes a successful authenticated R2 upload here. The separate membership evidence in [#475](https://github.com/f1shyfang/pitstop/pull/475) leaves the integrated mode-change check across membership changes open. No multi-member opt-in ran here. All #1 deferrals remain.

## Run recovery and cleanup

Four disposable Clerk users shared the isolated cluster in sequence. The first workspace POST returned 401 after successful bootstrap. One intervening Doctor check timed out compiling the landing page and passed on retry before provisioning. The second user completed the upload-recovery checks. The driver then matched two Close buttons in Manage photos and stopped. A third run returned to “Sign in to continue” after the mode readback and timed out waiting for Add product. A Pilot status GET also returned 500 and a later read returned 200. The cause was not established. The fourth user completed the separate archive run without page errors.

Each run removed its exact Clerk user before local cleanup. Organizations were disabled. The launcher stopped the owned app and PostgreSQL and removed scratch. Doctor, network and action logs, screenshots, ARIA captures, scoped readbacks and cleanup records survived outside Git.

For the second user, compare the `upload`, `retry`, `removed`, `created` and `manager` captures with the matching readbacks and `next.log`. For the fourth, compare `created`, `restored`, `before-archive` and `archived` with `sql.txt`.

## Local verification

The required Brand media library suite passed 68 of 68 tests on the source revision above. The fast gate passed all five checks. The standard gate passed install, trust, policy, lint, types and build. All three web shards stopped at PostgreSQL readiness before running tests. The workspace check timed out in the Datasets corpus and scorecard cases. These are local gate failures. The draft PR tracks individual reruns and supplemental checks.
