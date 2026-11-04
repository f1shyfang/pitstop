# Independent review of large-inventory SQL optimization plan

Verdict: **PLAN PASS, bounded to the stated design.** This is permission to evaluate the narrow candidate, not implementation approval, a measured performance result or feature acceptance. No live database, source, index or provider/external writes were made. Only this report was written.

Reviewed `/tmp/mvp-recovery-large-inventory-validation-plan-20261105.md` and the actual b335 current-protocol entry/completeness functions, existing trigger registrations, snapshot/entry immutability, composite snapshot FK, ordinal PK, ordinal range constraint and creation-transaction stamping. The previous full SQL review remains in force only for its original scope.

## Why the optimization preserves the entry completeness invariant

Every new recovery header and snapshot schedules its own full check. Those checks cannot pass until immutable entry_count, all actual entries/ordinals, full hashes/source coverage, active births and adopted projection agree. The last ordinal's trigger is an additional full check; it is not the sole completeness witness. Omission of the last entry, any earlier entry or all entries from a nonempty manifest therefore still fails a header/snapshot check. A genuine empty manifest is checked by those two events without needing an entry event.

After a full check passes, uniqueness on `(header_id,meter,entry_ordinal)` plus the proposed immediate bound `0 <= ordinal < entry_count` means every permitted ordinal is already occupied. No late entry can be added: an in-range ordinal collides with the PK, and an out-of-range ordinal fails immediately. UPDATE/DELETE/TRUNCATE of header/snapshot/entries is already rejected. A later-transaction current_inventory entry also fails the existing exact `creation_transaction_id = txid_current()` check. There is no user-settable validation cache or session state to forge.

SET CONSTRAINTS does not defeat this argument. Forcing header/snapshot checks before completion rejects the incomplete state. Forcing them after completion establishes a saturated immutable ordinal set. Changing constraint mode cannot create an unused valid ordinal afterward. Entry-only SET CONSTRAINTS may skip non-final events, but always-scheduled header/snapshot checks remain deferred and must pass at final COMMIT; the last event remains full. If constraints are immediate from the beginning, the ordinary multi-statement creation can fail early, as it already does; this is fail-closed behavior, not an acceptance bypass.

## Requirements for the actual delta

1. Determine shortcut eligibility from the real exact header protocol, not caller/backing-kind claims. Apply the immediate ordinal bound to **every entry attached to a current-protocol header**, even an invalid alternative backing kind. Keep all existing immediate tenant/source/provenance/hash-related validation. Scope lookup to exact header/workspace/grant/meter; a missing snapshot must reject, never take a NULL-dependent early-return path.
2. Skip only the non-final **entry INSERT** completeness event, with a real matching immutable snapshot and exact current protocol. Header and snapshot events always run the entire existing validator. Legacy/v1 events execute their previous behavior without the shortcut. Preserve all current full checks for manifest, complete-field backing hashes, exact current source/version/fingerprint, births, archived no-birth and projection.
3. Keep snapshot/entry immutability, ordinal PK, immediate lower/upper bound and creation-transaction checks intact. No alteration of the manifest count after a check, early source cardinality-only acceptance, deferred admission side effect, GUC, cache or manual mark-valid mechanism.

These are precise readings of the proposed plan rather than an alternative broader optimization. No safer additional mechanism is necessary if these conditions hold.

## Verification before accepting an implementation

Inspect the exact SQL plus standalone installer mirror and test: nonempty omission of last/earlier entry; zero-entry control; missing/wrong snapshot and extra ordinal; duplicate in-range ordinal after successful full check; invalid alternative backing kind on a recovery header; later-transaction append; and accepted-complete-state SET CONSTRAINTS followed by attempted late entry. Force constraints while incomplete and prove rejection/full rollback. Retain full native forgery/source/birth/projection and deferred-COMMIT checks, original v1 regression controls, and the 3,641 archived-row recovery through actual command/driver. Preserve ordinary finite timeout and report actual backend phase/timings; this plan cannot guarantee that reducing repeated checks alone meets the performance budget. Other full-query complexity or immediate checks may still dominate and require separately justified changes.

The confirmed original single-INSERT P2 remains open until the chunking delta and native regression pass. The suspected quadratic validation cost has not been independently reproduced by this review; root/core timing and phase evidence are still required before describing it as a second confirmed defect.

Plan SHA256: `2c0fe9f2c66c5b21a731f245ab0b8b5728af6b019eb8769e370e33efbeee93c3`.
Pinned SQL SHA256 (b335): `e7f9666f17778ad9f66316831160175db4e8398df0695cb93ec5db67166d895b`.
