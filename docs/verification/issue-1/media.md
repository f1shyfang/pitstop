# Custom uploads and private media in Studio

Refs #394 and #1. This covers the upload and preview portions of Creative-C04, Creative-C05, Creative-F08 and CREATIVE-AC12 at [15e891c2](https://github.com/f1shyfang/pitstop/commit/15e891c239538d241191e8dbadada2243ed7f8e1). The evidence is local. Live storage acceptance remains open.

## Setup for other media consumers

Use the [isolated launcher](../../../.agents/skills/verify-slowlane/SKILL.md) and the [Studio recipe](../../../.agents/skills/verify-slowlane/features/studio-library.md). Doctor verified the owned listener, 52 migrations and zero initial workspaces on PostgreSQL 17.12. The test used Node 24.22.1, pnpm 12.14.0, Chromium, development Clerk form sign-in and the app's own bootstrap. Keep the existing Cloud proxy for Clerk in Next and Playwright. Exclude loopback and fixture storage from proxying.

The populated producer profile supplies dummy R2 settings, an SDK transport and a network guard. Its stock SDK and browser fixtures only read known producer bytes. Neither accepts the multipart writes required by the upload client. No producer seed, generated output, paid catalog, model, publishing runner or live storage credential was used here.

For this disposable run only, a temporary filesystem transport handled serialized SDK requests at the existing S3 request handler boundary. Chromium routed the all-zero fixture host to a loopback TLS listener using a disposable certificate pin. Other R2 hosts remained blocked. The app issued no upload sessions or private URLs. The listener was configured to check owned paths and multipart IDs and store incoming PUT bodies. It did not validate cloud signatures or enforce provider expiry. The adapter was outside Git and is not installed by the launcher.

## Storage diagnostic, separate from the app

The [private storage adapter](../../../apps/web/src/modules/creative/infrastructure/media/s3-private-storage.ts) ran in a standalone Node process with its own empty directory and unrelated random identifiers. For each file it began a one-part session. A Node client sent the signed path and query to the loopback listener, which deliberately failed the first PUT with 503. Repeating the PUT succeeded with 200. The adapter listed the part, checked the ETag and byte count, completed it and read it back. It refused to sign the object claim for a different workspace. A GET through its signed read path returned 200. Both the sealed bytes and downloaded bytes matched the original.

| Locally created input | Bytes | SHA-256 of input and retrieval |
| --- | ---: | --- |
| 640 × 480 gradient PNG | 6,252 | `cf5cb0b180e7e0e9a655f5023ff1b794ca0bf67042638e44f5d83a263decd0c2` |
| 640 × 480 H.264 MP4, four seconds | 452,040 | `44656b3930ac0a26b56ae56a16df1db410b6275fb8d7ea81f583139c3c69232c` |

This exercise produced no application media, user upload, quota capture or ready version. It cannot certify browser CORS, application retry, a Download control, provider authorization or immutable preview.

## Browser and persistence evidence

| Action | Result |
| --- | --- |
| Sign in, create an owner workspace, rename it and reload. Create a second workspace and switch via both sidebar and Settings. | Bootstrap returned 200. The selected name survived reload and the workspace list confirmed the rename. Both switch entries passed. |
| In Library select text, a PNG padded to 10 MiB plus one byte and an MP4 padded to 50 MiB plus one byte. | The UI showed the supported formats, 10 MiB image limit and 50 MiB video limit respectively. Only GETs followed. No upload session started. These are client rejection checks. |
| Select the original PNG and MP4 in Library, then reload. | Both POSTs to `creative/media/uploads` returned 503 with “Private media upload is not configured.” No storage request or finalize followed. Library showed no verified media and its list GET returned an empty array. |
| In Custom, enter an image title and select the PNG. Clear and reselect it. Switch to video, change the title and select the MP4. | All three selections showed the local file and “Workspace context changed.” Save draft stayed disabled. No upload POST occurred. This is a separate failure before the Library configuration gate. |
| Switch to the second workspace with the video still selected. | The local file disappeared and the title reset to “Custom draft”. Save stayed disabled. This checks unsaved selection state only. |
| Read both `preview` and `access` for an identifier from the standalone diagnostic that has no database row. | Version 1 returned 400 `NOT_READY` in each workspace. Omitting version gave 400 `INVALID_INPUT`. A clean anonymous context received 401 `UNAUTHENTICATED`. All eight responses used no-store and returned neither a redirect nor an access URL. Both workspaces belonged to the same actor. |

Selecting the PNG in the second workspace reproduced the same context error. Its media list was also empty. Read-only SQL across the owned cluster counted zero rows in each of `creative_media`, `creative_media_effects`, `creative_variants` and `billing_pilot_storage_effects`. The final browser session recorded no page errors.

## What still blocks acceptance

The [configured local probe](../../../apps/web/src/modules/creative/infrastructure/media/decoded-media-probe.ts) reported unavailable. With the production preflight limits, Bubblewrap could not create a namespace under the shared user. A separate mount diagnostic found the required `/etc/ImageMagick-6` absent on this ImageMagick 7 host. The [runtime](../../../apps/web/src/modules/creative/infrastructure/media/media-runtime.ts) also requires storage, request quota and Billing recovery. A 503 alone cannot distinguish these dependencies. No decoder limit or runtime gate was disabled.

- Rerun on an isolated host that passes the complete production sandbox preflight and decoding under the existing process limits, with compatible ImageMagick paths, FFmpeg and FFprobe. Supply approved private multipart storage with browser PUT, exposed ETag, controlled GET and deletion. The stock fixture alone is insufficient. Check Pilot reservation, commit, release and quota exhaustion there.
- Investigate the Custom session guard on a stable selected workspace in Next development mode. Check the captured signal in `sessionBoundApi` across effect replay. The observed error does not establish its cause.
- Still unverified are malformed-content rejection by the real decoder, inclusive limits, application retry and cleanup, ready version and wrong-version rejection, saving and editing revisions, reloaded draft and downstream preview, playback, user download, and stale access after membership removal. The Library media card exposes Preview. The separate Download output link is for generated results. No ready Custom download was demonstrated.
- Creative, Brand and Planning can reuse the setup and negative checks. They still need their own UI-created ready assets and exact references. No member removal or multi-member invitation profile ran. No provider, publication, spending or deferred scope is accepted.

## Recovery and evidence

The initial launch encountered Clerk connectivity failures. On the second launch a missing installed dependency caused a 500 during the first empty-Home read. A frozen install restored the locked packages and Doctor passed again. An initial workspace switch wait expired. The final user started with an empty workspace list on that same isolated cluster, with two workspaces belonging to the prior test actor. A longer wait allowed both real controls to complete. No app data was inserted or edited directly.

All four attempts recorded deletion of their exact owned Clerk fixtures before local cleanup. Both disposable clusters and checkouts were removed. Doctor records, screenshots, ARIA snapshots, network status logs, readbacks, byte comparisons and cleanup records remain outside Git.
