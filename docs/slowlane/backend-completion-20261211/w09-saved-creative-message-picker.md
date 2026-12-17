# Attach selected Creative versions to a workspace conversation

## User behavior

On Home or in an existing workspace conversation, choose **Attach saved media**. The picker requests 24 items at a time and retains the selection when the page changes. It offers supported saved images and videos. Generated outputs require separate provenance and cannot be selected here. Pick up to ten distinct assets, remove or reorder them, and check the versions before sending. A newer version on the next page cannot replace the selected one.

The composer checks the complete encoded message against the 16 KiB limit before starting a new thread. It sends ordered references to the [versioned message routes](w09-exact-creative-references.md). An attachment message cannot start AI processing or a delivery. The conversation names a ready or unavailable reference. A deliberate preview requests the exact version through the private route. An older record without a version stays unavailable.

## Interrupted saves and access changes

Page memory holds one draft while the workspace reloads. Restoration requires a matching subject, session, actor, workspace, role, membership start and route. A temporary identity service failure keeps the draft hidden. Removing membership, rejoining, signing out or changing the session or role invalidates it. A denied media request also withdraws stale choices. Failed pagination can be retried.

The 15-minute draft recovery window starts on detachment. It does not evict a live editor. A send with an unknown outcome preserves the original text, intent, ordered versions, thread checkpoint and keys. Recovery uses the original 24-hour message receipt window. The user can inspect history and explicitly retry or start a separate message after a duplicate warning. No automatic resubmission occurs. The browser does not persist the body. A full page reload or tab closure can lose it.

## Evidence

- Early tests caught lost edits and retry state during refresh, stale preview, version and access issues. Additional independent checks found loss after a bootstrap interruption, expiry while the editor was still active and failure to explain uncertainty after a pending send. Those checks passed after the fixes.
- A pre-existing cancellation test rejected a held promise before the restored request observed it. The test now waits for the status request before rejecting. The four-file check then passed twice with 193 cases each. The fixture also travels with the upstream conversation recovery change.
- Independent review of `aed86862accbb3c9b70da4af7f08210b1f5197ea` against `8ac6f90fb7bdaa0b2f74faaf58e2d3eb2b9a73d2` passed 177 focused cases and two groups of eight controls. The [archive](evidence/w09-saved-creative-message-picker/) retains earlier failed runs and the [affected source hashes](evidence/w09-saved-creative-message-picker/source-sha256.json). Counts overlap.
- On `aed86862accbb3c9b70da4af7f08210b1f5197ea`, route type generation, TypeScript and scoped Biome passed. The 44-file portable run passed 527 cases with one PostgreSQL relay case gated. The source manifest describes the reviewed seven-path candidate, including the upstream cancellation fixture.
- The 47-entry PostgreSQL run passed four cases across two suites. The separate historical relay fixture passed 12. These exercise message persistence and access using controlled boundaries.
- The components run with controlled browser APIs and identity. A synthetic focus event in jsdom emitted a timer warning during the 24-hour test. These results do not establish live media playback, real storage, provider operation or a deployed migration.
