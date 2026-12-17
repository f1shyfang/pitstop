# Ordered slideshow drafts

Studio can save the order, image version and exact text of each card. A user can start from direct images and complete saved sets, review the sources, move cards, and reopen a saved draft. An edit to a saved variant creates a separate child. The original variant and any reusable set stay intact.

## Authoring boundaries

The slideshow capability explicitly lists version 1 authoring support. Failure or absence of this capability leaves existing legacy drafts readable. It never authorizes production. The server checks the actual parent format and mode against the request, then verifies the complete selected media pool with the current workspace and exact versions. Every image must appear once. The order can differ from the reusable set. A changed set, missing member or stale image requires a fresh decision.

The composition accepts zero to 50 cards, with an empty sequence only for an empty selection. Each card allows up to 5,000 UTF-16 code units of plain text with tabs and line breaks. Invalid Unicode and unsupported controls are rejected. The full encoded body limit is 224,000 bytes. The direct image limit remains ten. Legacy sets can have 100 members. The editor cannot silently truncate a set or turn a subset into a full-set reference. Removing an individual member requires an explicit decision about the remaining selection.

A private preview uses the exact authorized source. The text is separate from the global script. A saved composition cannot enter a generic generation path that ignores the selected order or the text.

## Recovery

A focused or reconnected workspace must prove the same identity, membership and parent before restoring eligible edits. Changed or inaccessible parents block writes. An outstanding child save retains its exact creation ID and digest across rechecks. Later text edits survive a delayed response. A readback checks the original identity before allowing a deliberate new copy. A missing, changed or unreadable recovery marker does not prove the save failed. A pending digest or write prevents a competing review or discard.

A refused writing-language default remains refused across focus. A different workspace default requires review. An explicit supported language stays an explicit choice. Recovery uses limited page memory and the existing child receipt marker. A full browser restart can lose local text. An ambiguous initial save is unkeyed and requires checking the library before another copy.

## Verification

[Source manifest and 194 log pairs](evidence/w05-ordered-slideshow-drafts) cover 26 paths at `e98aff3a30fa72249a057477eb91ed741bdab8c6` against `f70cc3e7d1f55c730486e28d097874370e74ac49`. The archive includes the earlier failed runs and overlapping checks.

- Whole-body probes caught a 16,385-byte request rejected on one read path. Declared and streamed limits, including 224,000 and 224,001 bytes, now agree. Coverage includes mismatched source sets and versions, Unicode, missing authority, replay and changed bodies.
- The 45-entry PostgreSQL fixture passed 22 cases on `8fccbcfd117f75c34b1ac54110c418c510aecf5d`. This includes concurrent child saves, source changes, membership withdrawal and the absence of generation jobs. The subsequent changes are confined to Builder language handling, its hook and a mounted test.
- Independent review reproduced lost readbacks, stale receipt handling, hidden later edits and a discard action that could do nothing. The recovery review passed 114 existing and six additional cases. The last language review passed eight selected cases. The final portable run passed 485 tests in 19 files. Route type generation and TypeScript passed. Scoped Biome completed with 19 warnings and five suggestions.

These checks use controlled browser components, storage, identity and producer boundaries. The output is an editable draft. This increment supplies no rendered slideshow, carousel export, provider activation, new prices or generation charge.
