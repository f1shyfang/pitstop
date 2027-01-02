# Planning to Studio handoff

[#389](https://github.com/f1shyfang/pitstop/issues/389) · Planning-P12 and Creative-C03 in [#1](https://github.com/f1shyfang/pitstop/issues/1) · 28 December 2026

**Partial on [f69434d2](https://github.com/f1shyfang/pitstop/commit/f69434d2a327ce4c27ece487040d6ec8b9d2b123).** Approval and standalone drafting worked. The approved campaign exposed no action to create a Studio draft. The Library had no authorized Inspiration source. Neither source could be remixed into a linked variant, so the effect of revocation on a linked read remains unverified.

## Setup

I used a fresh checkout and the [Slowlane launcher](https://github.com/f1shyfang/pitstop/blob/f69434d2a327ce4c27ece487040d6ec8b9d2b123/.cursor/skills/verify-slowlane/SKILL.md). The initial `python3 .cursor/skills/verify-slowlane/scripts/control.py doctor "$RUN_DIR/run.json"` reported ready-public on Node 24.22.1 with 52 migrations and zero workspaces. A private Playwright extension signed in through development Clerk, created two workspaces through Settings, switched back and reloaded. The populated producer fixture supplied a synthetic account, billing state and video with controlled object storage. No live generation, uploads to external storage, charges or posts were attempted.

## Browser observations and persisted results

| Action | Result after reading the saved state |
| --- | --- |
| Save a standalone image draft from Studio, search by title, try an absent title, then reopen and reload | The absent search showed no drafts. The workspace creative list contained the saved title in `ai:image` mode. The variant read returned the original prompt. |
| Set the Brand name and add a Do rule. Create a manual audience and campaign, choose five angles and the fixture account, save at Review and resume | The resumed campaign retained the selections. Submitting version 7 for review pinned Brand revision 2, including the name and rule, in immutable brief revision 1. |
| Approve and reload the campaign | Approval returned HTTP 200. Campaign version 9 was approved and retained the same brief ID. The main region offered Strategy, Refresh research, Revise and Archive. There was no handoff to Studio. |
| Inspect Studio Library for an authorized source and follow the catalog to look for remix | The saved Library accessibility tree showed “Inspiration is unavailable” and no connected, authorized Intelligence sources. The catalog listed formats. A separate assertion expected the competitor empty state on the Create page and timed out. The [Studio component](https://github.com/f1shyfang/pitstop/blob/f69434d2a327ce4c27ece487040d6ec8b9d2b123/apps/web/src/components/fastlane/studio.tsx) renders that copy on a different branch. The assertion is a driver error and the browser run exited nonzero. |
| Open the standalone variant in two tabs. Enter different captions before saving either tab. Save both and reopen from Library | Both requests used expected version 1. The first returned HTTP 200. The stale write returned HTTP 409 `CONFLICT`. The reopened editor showed the first caption at revision 2. The complete variant read equalled the read immediately after the first save. |
| Correct the Brand name, reload and read the profile, brief and variant. Remove the original rule and repeat | Profile revision 3 had the corrected name and one rule. Revision 4 had no rules. Both brief reads equalled the original response including the frozen name, rule, revision and hash. Both reads of the independent variant remained unchanged. Removing a rule tests snapshot retention only. |

## Controlled authorization checks

The [generation access adapter](https://github.com/f1shyfang/pitstop/blob/f69434d2a327ce4c27ece487040d6ec8b9d2b123/apps/web/src/modules/creative/infrastructure/generation-access.ts) explicitly rejects a brief reference or nonempty inspiration list. A synthetic source or a copied prompt would bypass the missing handoff.

- `pnpm --filter @repo/web exec vitest run src/modules/creative/infrastructure/brand-consumer.test.ts` passed all seven capture checks.
- `pnpm --filter @repo/web exec vitest run src/modules/creative/infrastructure/generation-access.test.ts` passed all five PGlite checks. They include rejection of both source types and a foreign Brand reference. With the same frozen snapshot, the dispatch read accepted ready media and rejected it after the fixture marked it rejected. An expired promotion also failed.

The dispatch checks used fixture data. The signed-in browser never read a linked variant after revocation.

## Outstanding acceptance for #389

Keep #389 open. For both an approved brief and authorized Inspiration, create a linked draft, remix it, edit the variant in two tabs and reopen it after a stale save. Then correct and revoke the same live reference and compare the frozen source with current authorization at the downstream Creative read. The HTTP 409 above covers only the standalone draft.

## Cleanup

The authenticated helper closed the browser and confirmed cleanup of the owned development user and organization. I rechecked auth cleanup before the launcher stopped the isolated services and removed the owned scratch directory. I verified the directory was absent. Screenshots, accessibility trees and raw responses stayed outside the repository.
