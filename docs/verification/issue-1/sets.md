# Ordered media sets and saved draft versions

[Creative-C07 · #399](https://github.com/f1shyfang/pitstop/issues/399) remains blocked on [#394](https://github.com/f1shyfang/pitstop/issues/394). The checks below target [92c6030b](https://github.com/f1shyfang/pitstop/commit/92c6030b11e3281636199aeff78d332b4ff4c92b) with Node 24.22.1 and pnpm 12.14.0.

[Login verification](login.md) established development sign-in for #363. [#159](https://github.com/f1shyfang/pitstop/pull/159) and [#200](https://github.com/f1shyfang/pitstop/pull/200) covered set selection and ordered inputs under controlled conditions. [#446](https://github.com/f1shyfang/pitstop/pull/446) checked renderer selections with a mocked workspace client. None supplies the approved private upload and decoder setup or a two-tab run with owned media.

## Private media handoff

[Draft #506](https://github.com/f1shyfang/pitstop/pull/506) records the #394 run on `15e891c2` and report head `631d4170`. Library returned 503 before storage. Custom rejected both selections with “Workspace context changed.” Neither path created a ready asset. The standalone adapter round trip supplies no selectable ID or version. Open [builder fix #513](https://github.com/f1shyfang/pitstop/pull/513) reports 79 passing focused tests and a completed Codex review without findings at `c3433abc`. The regression used controlled Identity to test selection, retry and cancellation on workspace switch. It was absent from tested main and from `64a3d344`, which added reports and a Publishing test change.

Leave the upload matrix and builder retest to #394 and the fix owner. The storage owner must authorize an isolated private store with public access disabled, exact-origin CORS and exposed ETag. #394 also needs a working sandboxed decoder, compatible ImageMagick paths, quota and recovery. Resume C07 with ready owned same-kind assets in the actual run workspace and verified IDs and versions. Never reuse IDs from a cleaned run. The original and replacement selections below use three images to distinguish removal from reorder.

## Isolated regression evidence

The required `creative-service.test.ts` passed 3/3. It does not exercise the set journey. Across `media-persistence.test.ts`, `studio-builder.test.tsx`, `studio.test.tsx` and `format-input.test.ts`, 98/100 passed initially. The 100-member UI limit passed on retry with a 90-second timeout. PGlite timed out again at 90 seconds and passed alone with a 300-second limit. A final serial run with default limits passed 99/100. PGlite again exceeded 15 seconds (16.45 seconds), so the longer-timeout pass is diagnostic only. In the completed run it preserved member versions 2 and 4 in order, denied foreign access, renamed and removed a member at version 2, then rejected the stale version 1 edit.

A separate disposable PostgreSQL 17.12 cluster ran the three set cases in [pilot-storage-runtime.postgres.integration.test.ts](../../../apps/web/src/modules/creative/infrastructure/media/pilot-storage-runtime.postgres.integration.test.ts) with a 90-second test timeout. All three passed. The name filter excluded 17 unrelated cases. The suite used mounted routes, mocked Clerk and controlled uploads. The cluster stopped and its data directory was removed.

| Exercise | Observed result |
| --- | --- |
| Retry an uncertain creation and page active sets | Replay required the same scoped key and unchanged ordered selection. Paging returned complete sets, including tied timestamps. |
| Rename and reverse the members, then try stale edits and archive | Detail returned version 2. Stale writes returned 409. Current archive returned 200, detail returned 404 and the active list omitted the set. |
| Save B, A at version 1 and reorder to A, B at version 2 | Stale version, stale order, truncation, wrong media version, unknown set and incompatible type returned 409. Malformed inputs returned 400. Variant, script, annotation revision, annotation head and variant audit counts stayed at two each. |
| Save the current snapshot and archive | Each count rose to three. Both subsequent archived-set saves returned 409 without changing counts. The original variant ID, stored input and input hash matched the pre-edit row exactly. |

## Browser attempts and cleanup

Both fresh launches passed Doctor on the tested SHA with 52 migrations, PostgreSQL 17.12, pgvector 0.8.0 and zero workspaces. The Studio focus used Chromium and real development Clerk. No producer, provider or worker opt-in was enabled.

| Attempt | Observed boundary |
| --- | --- |
| First launch | Next logged refused Clerk handshake connections. Navigation timed out before any bootstrap response. |
| Second launch with the existing Cloud proxy and CA settings passed to Next | The first sign-in wait expired at 45 seconds. A 240-second harness retry timed out loading Home. Neither recorded a bootstrap response. |
| Retry with 600-second browser waits | The browser recorded bootstrap POST statuses 401, 200, 401. Home showed “Workspace identity could not be loaded.” The workspace creation link, catalog and draft controls were unavailable. |
| Final retry with compiled routes and 90-second waits | All three observed bootstraps returned 401. Workspace creation and selection, catalog discovery and draft save remained blocked. The unrelated controlled video preview lacked its producer fixture. |

The retries changed waits in memory only. The Clerk testing helper logged refused frontend API connections. The cause of the 401s is unresolved. The Cloud verification owner should check that the browser and testing helper can reach development Clerk and repeat bootstrap through the UI before starting set work.

Final Doctor and read-only SQL in the second owned cluster found zero workspaces. SQL counted two actor rows and zero media, sets and variants. No shared upload cases ran. All five attempts recorded successful deletion of their exact Clerk organization and user before local teardown. Both launch manifests reported cleanup and both scratch directories were absent. Raw logs, screenshots and ARIA captures stayed outside Git.

## Local gates

The Cloud wrapper ran `tools/ci/pr.sh` on the source above while this report was being prepared. Fast passed all five checks in 2,093 seconds. Standard failed in 3,294 seconds despite passing install, trust, policy, lint, types and build. Native failed in 3,621 seconds with install, Biome and web types passing. Each failed job ran again with `--only` and its original limits.

| Job | First failure | Individual rerun |
| --- | --- | --- |
| web-1 | PostgreSQL host readiness | Failed. 2,033 passed, 13 failed, 347 skipped. Relay could not find the private account option. Multiple database tests timed out. |
| web-2 | PostgreSQL host readiness | Passed. 2,264 passed, 413 skipped. |
| web-3 | PostgreSQL container readiness | Failed. 2,242 passed, 5 failed, 396 skipped, 1 todo. Media persistence exceeded 15 seconds. Publishing also reported an existing retention relation after a timeout. |
| workspace | Two dataset timeouts | Failed. 184 passed, 1 reindex timeout, 6 skipped. |
| core | Brand upgrade statement timeout | Same failure before Creative set cases. |
| creative-deletion | Lease recovery setup timeout | Same hook timeout. |
| research | Pilot enrollment and recovery group exited early | Failed in the same group before completion. |
| linked-draft | PostgreSQL container readiness | Failed host readiness. |
| parity | Statement and test timeouts | Passed. |
| social | PostgreSQL container readiness | Failed. Receipts setup and two editor tests timed out. 237 passed, 2 failed, 14 skipped. |

Skipped, todo and unreached cases remain unverified. The local CI owner should confirm disposable database readiness and reproduce the remaining failures with the relevant suite owners. These checks do not clear the merge gate.

## Outstanding browser checks

These steps extend the [Studio and Library recipe](../../../.cursor/skills/verify-slowlane/features/studio-library.md). All rows are pending. Start a fresh [isolated run](../../../.cursor/skills/verify-slowlane/SKILL.md), pass Doctor, sign in through development Clerk and create a workspace through Settings. Verify bootstrap and workspace identity in both tabs. Use the approved upload path to obtain three distinct ready images A, B and C in this workspace. Record each actual asset ID and version privately.

| UI action | Required readback and negative control |
| --- | --- |
| In Media choose New set, enter a name, choose Images, select A then B, create and open Edit set. | Compare the ordered list with the workspace set GET. Require version 1, positions 0 and 1, and the exact A and B versions. Reload and reopen. |
| Rename, move B up and save both changes together. | Reopen the same ID at version 2 with the new name and order B, A. Compare each media version, including the member that moved down. |
| In the builder tab select the set in a slideshow builder and save a uniquely titled draft. Leave the selection open. | Capture the variant ID. Compare the save payload and variants GET `input.sets` with version 2 and the ordered asset/version pairs B, A. Retain the original stored input and its hash from the owned database. |
| In a second tab replace image A with C and save. In the builder tab choose Save a new draft revision without refreshing or changing the title. | Require version 3 with B, C in the editor. Check that the builder still submitted version 2 with B, A and received 409 CONFLICT on the variants POST. Check saving is disabled until reload. Compare variant, script, annotation and audit counts before and after rejection. Fail on a silent replacement or any extra write. |
| Choose Reload media choices in the builder, check the old choice cleared, explicitly select version 3 and save. In the second tab reopen Edit set, choose Archive set and confirm. | Check the new variant separately for B, C at version 3. Reload both tabs. Require absence from active sets and fresh builder choices, a missing active detail and continued access to the underlying media. |
| Reopen the original draft in Library after reload. | Use Saved variant to select the original ID. Compare the preview and persisted values, including its version 2 snapshot, B, A order, media versions and unchanged input hash. Verify the later variant still holds B, C. |

Keep screenshots, ARIA snapshots, request statuses and scoped readbacks outside Git. Make changes through the UI only. Avoid generation, quotes and publication. Close contexts, perform the approved owned-media cleanup, verify exact owned Clerk fixture deletion before launcher cleanup, then check scratch removal and retained evidence.
