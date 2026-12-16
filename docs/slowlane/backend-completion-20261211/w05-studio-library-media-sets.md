# Choose verified media and edit Studio sets

Studio now pages through the workspace's ready media and complete ordered sets. Both the library and draft builder can recover a failed page without replacing already loaded choices. Exact timestamps retain microseconds and the cursor uses the ID as a tiebreaker. Set pagination selects parents before joining ordered members.

Members can create, inspect, rename, reorder or archive a set with version checks. An uncertain create retains its exact request and UUID for retry in the mounted workspace. An optional creation key derives the set ID from a separate domain, workspace and actor. The insert, validation and audit share the workspace transaction. Concurrent identical creates yield one set and one audit. Replaying that request returns the unchanged version-one set. Reuse with a different selection, after an edit or after archive returns a conflict. Unkeyed callers remain supported. A failed edit requires reloading the saved version.

Draft selections use exact ready, completed and committed media in the same workspace. A set must match its current version, order, members, media type and member versions. Draft insertion holds the relevant row locks through the transaction. Missing media is still valid in an incomplete draft. Empty selected sets, duplicate or overlapping assets and unsupported combinations are rejected. After a conflict, users can refresh choices, preserve their other draft inputs and select the current files explicitly. Variant, quote and retry requests have bounded space for the maximum supported selection.

## Verification

On `8852db679b7ac3f09e19c0f006efee950a33633a` against `9ceb75311f20b1fc45a6ede975ba2b82ebfb9955`, 116 focused cases passed across 13 suites. The PostgreSQL 17 suite passed all 14 cases with registered migration SQL in its isolated fixture. It covers concurrent key use, rollback on invalid media, version and workspace fences, ordered paging, persisted variant selections, reordering and archive. Route generation and TypeScript passed. Scoped Biome reported 46 warnings, one informational diagnostic and zero errors.

The [evidence directory](evidence/w05-studio-library-media-sets) records failing reproductions and overlapping reruns with source and log hashes. Component requests and external identity, storage and decoder boundaries are controlled. No live media storage, browser, paid rendering or provider acceptance is claimed. No database migration, generation capability or activation policy changed.

## Review corrections

An initial list error no longer hides subsequently uploaded selections. Explicit retries explain and clear the selection before reloading. Uploads in the library are serialized through the refresh so a late batch cannot reset a selection in an open set picker. A differently capitalized workspace UUID now identifies the same set creation intent. The existing upload key derivation is unchanged.

On `b737b934c962906503b5c3fc1efeebd0859c69bc` against `ff219c9388b018e066b24f3b39c20230d2745864` the 13 suites passed all 121 cases. All 14 PostgreSQL cases passed, including one creation, one audit and a replay across differently capitalized workspace IDs. Route generation and TypeScript passed. Scoped Biome reported the same 46 warnings and one informational diagnostic.

## Integration with current main

Checked source `220df140da67c92332f4a9081ccc7ff49e0bc35b` against `d344534d18f93074c51a89c2fbc643e92655e48b`. All 121 focused tests and 14 PostgreSQL cases passed. Route generation and TypeScript passed. Scoped Biome reported 46 warnings, one informational diagnostic and no errors. The integrated rerun covers the same cases as the focused results above.
