# Editing a saved ad set or ad

An owner can open an existing offline campaign and edit a saved ad set or individual ad. The editor reads the current hierarchy, binds the edit to the chosen child and sends the reviewed campaign revision to the existing update route. It checks the identity and version of a selected image. A stale or unavailable image returns an actionable validation error. A reload that does not prove a current child leaves the save unresolved.

## What the owner reviews

A child read also updates campaign details. A newer server value must not silently replace an unsaved name, budget, timezone or date. Changed groups require the owner to keep staged edits at the current revision or choose current values. Either decision is local. A later save is deliberate. A change in the budget or its account basis invalidates an earlier budget-clear acknowledgement.

A field changed while an update is pending may end up exactly where it started. That is still a later edit. The editor tracks submitted values until it reads a newer campaign revision, even if the first read failed or returned an older revision. At most one update can win a given revision. Two distinct values per field let the editor preserve a later choice through repeated ambiguous replies without retaining an unbounded history. Changing campaign or authenticated scope clears the local editor. This is in-page recovery only.

An untouched schedule instant stays untouched in SQL. Saving a name, changing a display timezone or editing the other endpoint must preserve stored submillisecond precision. An explicit clear still sends null.

## Evidence

The [source manifest](evidence/w07-edit-saved-advertising-drafts/source-sha256.json) pins seven files at `c99f5e65bab49cd6d2d95f12149694fb7821d4a5` against `776ff9de0644efead7c02243a9d889b016ffc6e6`, which includes the eligible-image picker. The [run archive](evidence/w07-edit-saved-advertising-drafts/log-sha256.json) retains failures and overlapping reruns.

- The first native edit case returned an internal error for a stale image. The corrected rejection and successful updates exercise the existing identifiers, unrelated fields, current authority and local capacity. A separate precision test initially compared different representations of a revision. After fixing that assertion it reproduced loss of microseconds on a name-only save. All eight cases in the full PostgreSQL 17 suite passed with the 45-entry schema. The native workflow now includes the suite.
- Component tests and independent review exposed stale reads, time conversion, lost edits during delayed saves, failed initial reads and further unconfirmed retries. A typed test fixture also required a nullable end date. The last two failure groups reproduced eight failed readbacks and six repeated-save failures before repair. The final parent editor run passed all 86 tests.
- Route type generation and TypeScript passed. Scoped Biome reported two warnings and eight suggestions. The portable run passed 207 tests in 13 suites. Independent review passed 157 cases plus four further repeated-save controls. These are controlled transports and component tests, with separate PostgreSQL evidence.

The change creates no remote ad, payment, activation or new budget authority. No live Advertising connection, spend, signed-in browser or production rollout is claimed.
