# Creative script and annotation recovery

[Issue #400](https://github.com/f1shyfang/pitstop/issues/400) covers Creative-C08 in [#1](https://github.com/f1shyfang/pitstop/issues/1). Tested [`a690fb5e774fbfd78a5d665c41d355b249c8fae6`](https://github.com/f1shyfang/pitstop/commit/a690fb5e774fbfd78a5d665c41d355b249c8fae6) on 28 December 2026 AEDT.

**Partial. An open tab could still change the caption and feedback after archive.** The script save from that tab returned 409, but the annotation save returned 200 and advanced the stored head from 5 to 6. The archived creative disappeared from Library in both tabs. There is also a script recovery gap. The new revisions persisted, but the editor reopened the variant’s original text every time.

**Outstanding acceptance for #400.** Verify that both tabs can recover the latest accepted script after reload, that an open dialog cannot change an archived creative’s caption or feedback, and that a supported style applies to Creative content. These observations describe the revision above. Merging this report leaves Creative-C08 open.

## Test boundary

Doctor passed on the isolated Next development app with Node 24.22.1, PostgreSQL 17.12, all 52 migrations and zero workspaces. The tracked source was clean. Two Chromium tabs in separate contexts signed in through the real development Clerk form as the same disposable user. Both bootstraps returned 200. The sessions differed and mapped to one app actor. A created the workspace in Settings and B saw the same selection.

A manual Playwright extension used the verification skill’s sign-in helper and ordinary UI controls. It observed requests and responses, reopened Library cards after reload and compared uncached GETs with read-only SQL on the owned database. No app responses were simulated. The separate Social editor, generation, rendering, Relay, publication and external media providers were excluded.

## Language and style choices

- In Settings → Language, A chose Spanish from 16 entries. The PATCH returned 200. Reload and the workspace preference read agreed on Spanish at version 2.
- In Settings → Post choices, A changed Classic to Outline, Yellow pop, Off, Classic and Headline in turn. Five successful PATCHes produced Planning versions 1–5. A added TikTok classic, Bold impact, Snapchat, White box, Yellow pop, Clean karaoke and Script playful, one per save at versions 6–12. SQL matched each step. Reload showed Headline and all seven text styles selected.
- A opened AI Studio Videos and Talking Head UGC. Both reported no configured generation options. Zero of 47 capability entries advertised `captionStyle`. Neither builder offered the selector. Talking Head UGC offered the workspace language and explicit English, Spanish, French and German.
- A saved a Talking Head UGC draft with the workspace default. The 201 response and stored draft showed Spanish from workspace version 2, empty options and no style snapshot. A then changed the workspace to Japanese (version 3) and spoken captions to Outline (Planning version 13). The original draft stayed Spanish. **Only preference persistence was verified for styles.** This run cannot establish use of those preferences in a Creative revision or rendered output.

## Two-tab revision history

A and B opened the same draft in Library. Both dialogs showed the same saved variant. Its initial annotation was empty. Whitespace alone disabled Save new revision. With the Japanese default, saving `No fallback` returned 400 and prompted a choice of English, Spanish, French or German. The text and selection remained editable. SQL showed no change. A then chose French explicitly.

Each row below pairs two independent version sequences. The initial draft created both first revisions. Subsequent **New script revision** saves returned 201 and incremented the creative version. **Save caption and feedback** returned 200 and advanced the annotation head independently. The caption in row 2 contains a line break.

| Revision | Tab | Script text | Language source | Caption | Feedback |
| --- | --- | --- | --- | --- | --- |
| 1 | A | El tren sale al amanecer. | Spanish, workspace v2 | Empty | None |
| 2 | A | Le train part à six heures. | French, explicit | Gare du Nord<br>Voie 2 | Good |
| 3 | B | Der Zug fährt um sieben. | German, explicit | Gleis 3 | Not for us |
| 4 | A | The train leaves at eight. | English, explicit | Platform 4 | None |
| 5 | B | El tren sale a las nueve. | Spanish, explicit | Andén 5 | Good |

For the script and annotation chains, the driver matched accepted IDs in order to the rows for the same creative or variant and workspace. Exact-revision GETs matched SQL and the submitted text, language and provenance, caption and feedback. SQL attributed every row to the signed-in actor. The annotation GET reports the **current** head version even for older revisions. The check used revision IDs and numbers to distinguish historical values and verified the head pointer separately.

### Competing updates and recovery

1. B prepared `Old branch` in German at creative version 1. After A saved script 2, B submitted the stale edit and confirmed an archive at version 1. Both returned 409. The script conflict asked B to reload and preserved the typed text and language. Neither request changed stored state.
2. B prepared `Wrong platform` with Not for us at annotation head 1. A saved annotation 2. B’s PATCH with expected version 1 returned 409, requested a reload and kept B’s unsaved choices visible. SQL still showed only the first two annotations with A’s revision current.
3. Both tabs reloaded Library and reopened the card. Each showed creative version 2 and A’s multiline caption, Good and annotation revision 2. In both tabs, the exact GET for script 2 returned the accepted French text. **New script revision** opened Spanish revision 1 in both tabs. B entered a fresh German revision and changed the caption and feedback. A reloaded and saw annotation 3, then saved pair 4. B reloaded and saw the cleared feedback before saving pair 5.
4. With no session, the creative, variants, exact script 5 and exact annotation 5 GETs each returned 401 without data. A created a second owned workspace through Settings. Its Library was empty and the same four reads scoped to that workspace returned 404. A switched back via the sidebar.
5. After both tabs reloaded and reopened, each showed version 5, `Andén 5` and Good. Both exact script 5 reads returned `El tren sale a las nueve.` but the editor still opened `El tren sale al amanecer.` The variant remained at version 2 with unchanged input and a reference to script 1. The [variant read](https://github.com/f1shyfang/pitstop/blob/a690fb5e774fbfd78a5d665c41d355b249c8fae6/apps/web/src/modules/creative/infrastructure/postgres-creative-repository.ts#L334-L340) joins that reference. [Appending a script](https://github.com/f1shyfang/pitstop/blob/a690fb5e774fbfd78a5d665c41d355b249c8fae6/apps/web/src/modules/creative/infrastructure/postgres-script-repository.ts#L27-L60) increments the creative version. The Library dialog offered no way to select an appended script.

### Archive and the still-open tab

| Action | Observed outcome |
| --- | --- |
| A chose Archive → Keep creative | Confirmation closed. SQL matched the pre-cancel snapshot. |
| B prepared `Closed script` and `Closed annotation` with Not for us. A chose Archive → Confirm archive at version 5. | DELETE returned 200. A’s card disappeared. SQL showed the archive timestamp set, creative version 6, the draft variant retained, five scripts and five annotations. Both histories matched the pre-archive values. |
| B saved the script from the open dialog at creative version 5 | POST returned 409. The error requested reload. The stored state was unchanged. |
| B saved the caption and feedback from the same dialog at annotation head 5 | **PATCH returned 200.** B saw annotation revision 6. The new head stored `Closed annotation` and Not for us. The creative remained archived at version 6. |
| Both tabs reloaded and searched for the title | Both showed No saved drafts. Both lists were empty and the detail and variants GETs returned 404. Exact GETs in both tabs still matched all five scripts and six annotations in SQL. The variant remained a draft and the workspace had zero Creative jobs. |

The [archive operation](https://github.com/f1shyfang/pitstop/blob/a690fb5e774fbfd78a5d665c41d355b249c8fae6/apps/web/src/modules/creative/infrastructure/postgres-creative-repository.ts#L242-L254) updates the parent. The [annotation insert](https://github.com/f1shyfang/pitstop/blob/a690fb5e774fbfd78a5d665c41d355b249c8fae6/apps/web/src/modules/creative/infrastructure/postgres-annotation-repository.ts#L34-L70) checks the head version and variant lifecycle. The retained draft still met those conditions. The open tab could still write because the parent archive left the variant in draft and the annotation head at version 5.

## Local checks at the observed revision

- Frozen install passed. The focused Studio builder suite passed all 27 tests. The worktree’s fast run passed install, trust, policy, lint and types in 106 seconds. Lint reported warnings.
- The shared standard run tested the same application and CI inputs at the pinned SHA, excluding this report and generated hooks. Install, trust, policy, lint, types, web shards 1 and 2, workspace suites and build passed. Shard 3 exceeded the 22-second actor-provisioning dependency scan deadline. Its targeted retry passed with the original limit.
- Counting the retry once, the web suites had 6,094 passes, 1,157 skips and one TODO for the approved Meta callback. Workspace packages had 117 passes and six skips in the separately configured Dataset history PostgreSQL suite. No skipped case counts as browser evidence.

## Evidence and cleanup

Three preliminary runs stopped at the session comparison, an editor closed during a page refresh and a locator matching duplicate validation messages. Each was cleaned up before a fresh launch. The completed run waited for both Clerk sessions, reopened the card after a refresh and checked the displayed validation message. It recorded zero page errors.

Across all four runs the driver closed the browser contexts and removed each owned development Clerk user. No organization was created. Each Clerk cleanup finished before the local instance was removed. All four manifests recorded cleanup and the disposable checkouts and database directories were gone. Doctor results, action and network records, SQL comparisons, cleanup receipts and screenshots with ARIA snapshots stayed outside Git. The completed run retained 70 screenshot and ARIA pairs.
