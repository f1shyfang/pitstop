# Brand media replacement and attachment recovery

A Brand association links an exact file version to a purpose. Removing an association does not delete Creative media. Replacing one requires a current original link and an eligible replacement with the reviewed purpose.

## Read and write ordering

- A write supersedes earlier library reads. A late page cannot restore a detached file, preview or error. The editor rejects a read below the acknowledged revision and keeps a visible refresh action.
- A lost attachment response keeps its original command, key, target and selection. Only the original receipt identifies the created link. Before detaching an original after recovery, the editor checks the full current list, including exact links, versions, usage and file readiness. An absent original or unverified replacement leaves the old deletion unsent.
- If the user stops a replacement or removes its pending selection, the retired attachment command cannot capture a later choice of that file. A deliberate new save uses the current revision and a fresh key. Recovering without exiting keeps the original command.
- An ordinary historical attachment receipt requires a current read before success. Unavailable, missing and changed associations remain visible for review. Partial results preserve outstanding selections and pause before further writes. Scope changes discard stale responses.

## Verification

Source `bccec03dfd1f9e01db9a4d8274461f9a549a68d9` on `dc4325a6d3f8dc8c3616cc8c9c38fe22c8ecf594` passed route generation, TypeScript, scoped Biome and 221 tests in nine files. The final independent run passed 213 checks, including 42 retained independent cases, plus 14 ordinary attachment cases. Counts overlap. [Archived evidence](evidence/w02-brand-library-replacement-recovery) verifies 56 original and compressed log pairs and hashes both changed files.

The archive keeps the initial six ordering failures and subsequent groups of seven replacement, three replay, five missing-original and four abandoned-selection failures. The final group selected seven cases, leaving 60 unselected. Earlier runs include a fixture that kept returning revision 7 after revision 8 was acknowledged and an independent check for an idle label during an active save. Corrected runs exercise both cases with the actual state transitions.

Controlled component tests used real hooks with local workspace, media, upload and transport fixtures. They cover client behavior only. No live storage, signed-in browser, provider, permission, server or migration change is claimed. Recovery remains local to the mounted editor. Rich Brand Kit work stays separate.
