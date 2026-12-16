# W03 | Recovering staged audience changes

The audience drawer in Strategy now handles ordering, descriptions, conflicts and an interrupted save as one change to the workspace audience set. This covers the client portion of Intelligence journey 5 and AC3 and AC11. It uses the existing authenticated list and replacement routes. The request still names the expected version of the set and carries stable IDs for saved rows.

## Save and recovery

A failed first read leaves saving disabled. The owner can stage changes, then choose Done once to submit the complete ordered set. The drawer checks for duplicate names using the server's normalization rules and measures the whole serialized request in UTF-8 against the 16 KiB HTTP limit. A size or validation refusal keeps the fields editable.

Only one save runs at a time. If its response is lost, Retry Done sends the same key and bytes. A version conflict keeps the submitted edits visible. An acknowledged replay can also return a later owner's list. If its version exceeds the expected next version, the drawer keeps the submitted edits and offers a deliberate reload. The owner can review their staged edits before replacing them with the current list. A failed reload keeps the prior state. There is no automatic merge or background resubmission.

Escape, Close and dialog dismissal all protect unsaved edits and a pending request. Delayed responses from a different actor, workspace, role or workspace generation cannot replace the current draft. The draft and retry key live in memory while the drawer remains mounted. A full page reload can discard them.

## Verification

[Evidence](evidence/w03-radar-audience-edit-recovery) includes the original four failing interaction cases, dismissal and strict mount regressions, failed intermediate runs, and the subsequent fixes. The expanded run also encountered an unrelated competitor read timing failure. The full current suites passed on repeat. Independent checks exposed the normalized-name and serialized-size paths. Four further tests initially failed, including the race with a later owner's change.

At `4c6f43efdd7ba38644ea3874d43c63c326290865` against `f87f338b0b1a02446d60036028de850e8a7c93ba`, route generation, TypeScript and scoped Biome passed. All 195 portable tests across eight files passed. Independent review passed 55 tests across four files, including additional controls through the mounted modal. The runs overlap.

## Mounted audience replacement

The branch integrated main at `cda039122d08fc6033cd6d603c875c8bafd2436b` with the same four client deltas. At `f52e501ce9b09651cf4b727f6a22bfff621b6608`, route generation, TypeScript, scoped Biome and 211 portable cases across nine suites passed. The [source manifest](evidence/w03-radar-audience-edit-recovery/source-sha256.json) also includes the new native route cases.

Two selected PostgreSQL 17 cases passed with the 45-entry journal and verified cleanup. The other 26 cases were outside that run. The mounted routes swap names and positions in one transaction, reload the original IDs, check version increments and replay the exact request. Rejected duplicates, stale sets and a foreign ID leave the saved rows, audit, receipts and invalidation events intact. Member read access and owner write access are checked again after revocation. Research accounting and provider requests remain unchanged. Independent review inspected the added tests.

Client tests use controlled responses. Mounted database tests use controlled session identity. They do not establish signed-in browser behavior or concurrent device persistence. This change includes no server migration, provider or access policy change.
