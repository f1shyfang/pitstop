# W07 | Recovering offline child creation in Settings

The owner can create an ad set under a campaign or an ad under an active set. Each explicit create has one key, one initial campaign revision and one command. A lost reply does not authorize a second create. Settings checks the [original receipt](w07-offline-child-creation-recovery.md) and verifies that the exact child is present in the current hierarchy. Acknowledged requests cannot be retired as missing or silently assigned to a different child.

An explicit retry uses the original body. After a remount the user can re-enter the original details for verification. Retiring a stale request requires the original command, two confirmed missing receipt reads and an advanced hierarchy. If the last set is archived, those recovery fields remain accessible. A new ad still needs an active set. An initial definitive refusal permits correction. An uncertain result or unrelated conflict remains unresolved.

The tab stores scoped identifiers, revision, digest and receipt metadata. It does not store copy, names, URLs or other private form values. When a device record is unavailable, bounded page memory can protect the same membership through focus and network refresh. If cleanup of a definitive refusal is interrupted, only the identical record in that scope can be removed on a later read. A different record is preserved. Clearing storage and losing page memory together can lose the recovery key. This is not a cross-device lock.

## Verification

The [test records](evidence/w07-offline-settings-creation-recovery/) include failures before each repair and overlapping reruns.

- The initial failure followed an accepted POST with a dropped reply. Using the actual workspace provider then exposed a remount that discarded later edits on a missing receipt. The receipt read now rechecks membership without resetting an unchanged workspace. Withdrawal still closes access.
- Eight independent cases reproduced last-set archive, size and capacity refusals, lost storage during focus and contradictory receipt handling. Two contradictory inputs were synthetic. They checked how the UI responds if readback disagrees with an acknowledgement.
- On `64351601fe9137d39646dab37f4426251249f8ec`, 528 portable tests passed. Further controls reproduced three lost acknowledgements after storage was restored and two duplicate submissions on a later focus refresh. Both recovery paths now adopt and remember the same marker. The membership tests explicitly remove the marker before refreshing. A separate interrupted-cleanup group reproduced three failures including a component remount.
- On `9cd7b673b2dce231c22bc3327ba2cb3f078392f9`, route generation, TypeScript, scoped Biome and all 547 portable tests in 44 suites passed. The scoped check retained one pre-existing warning in time zone conversion. Independent review passed all 164 focused cases and eight additional controls for capacity, timing, corrected commands, replacement and authority.

These component checks use controlled network and identity responses. The service evidence covers PostgreSQL separately. A signed browser, live account changes, payment, spending and external activation were outside this check.
