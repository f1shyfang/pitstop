# W05 | Page through the Studio library

A page could skip saved drafts whose creation times fell within the same millisecond. The database orders by timestamp and ID. The previous reader rounded the boundary to the time shown on screen, and decoding the next request rounded it again. At one item per page a controlled 28-item search returned only one ID. At the Library page size it returned 24.

## Contract

New continuations preserve six fractional digits in UTC and the final row's UUID. They carry a digest of the authorized workspace and the effective search, kind and format. Search text is omitted. The digest is a scope check. The server still checks current membership before reading. Page size can change. Display dates and the response shape remain unchanged.

A previously issued millisecond cursor is read at its original precision. The next continuation uses the new format. The missing fractional digits cannot be recovered from an old cursor. Refresh drafts from the beginning to include rows previously skipped.

**Retry more drafts** keeps already loaded rows and the failed continuation. **Refresh drafts** restarts the current search. A denied read withdraws the old rows, selection and cursor. A late reply cannot replace a newer search.

## Verification

The [evidence](evidence/w05-studio-library-pagination/) includes the initial failures and an early test-only TypeScript error. The controlled PGlite route and component run passed 70 cases. A separate PostgreSQL case created 29 drafts through the mounted workspace route. It set exact creation times, used equal timestamps and different microseconds, changed filters, granted and revoked access and verified the saved rows stayed unchanged. It failed before the repair. The targeted rerun passed one case with 18 unselected. All 19 passed in the full suite on the 46-entry journal at `d2bb902d67bbf6f6adbcee2b9e97e605d01171d0`.

The only subsequent change typed the test filter list as string parameters. At `296afa4c8974e30eade3e3b45b1dc984c7d3f994`, route generation, TypeScript, scoped Biome and 236 portable tests across 20 files passed. Biome reported 13 warnings. Independent checks included changed time zones and page sizes, and late success and denial after a new search. These overlap with the other counts. Identity and transport were controlled. No live provider, signed-in browser session, commercial action or generation was required.
