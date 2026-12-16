# W03 | Find and review earlier manual evidence

An owner could lose access to the correction and redaction controls after 100 newer evidence records arrived. The mixed list was limited before the client filtered it for manual entries. This increment covers the historical record path for Intelligence I08, AC5 and AC7. Other evidence and insight lists keep their existing behavior.

## Route and interaction

The collection GET accepts `view=manual`, an optional limit from 1 to 100 (default 25) and an optional cursor. The result contains `items` and `nextCursor`. The ordinary list still returns its array. A scoped transaction joins each unredacted manual record to its current revision before applying the limit. Sorting by creation time at PostgreSQL microsecond precision, then ID, allows the next page to continue even if the previous anchor was redacted. This is a sequence of live reads. Refresh to pick up new entries.

The signed continuation binds its purpose, workspace, actor, page size and position to the existing Intelligence idempotency key. Key rotation can require a fresh first page. Current authorization applies on every request. Research execution, provider credentials and price configuration are unnecessary for the manual list. Adding or correcting still requires the existing privacy checks. Removing a record still requires the erasure service and its configured key material.

Owners can load older records and retry a failed continuation. Redaction shows the current excerpt, ID, revision, version, times and any safe reference before confirmation, with a warning if the selected row has changed. A refresh retires an unsubmitted redaction. A lost mutation reply keeps its original command and request key for deliberate retry within the current scope.

## Verification

The [evidence](evidence/w03-manual-evidence-history-and-redaction) includes the failing 105-row scenario, the first fixture failure and correction to use a permitted synthetic provider version, a TypeScript narrowing correction, and independent findings about confirming a newer version or a row hidden after refresh. Three failing interaction tests preceded the confirmation fix.

At `e5d3e870cfc6c3f34ec1a18ede79e7b4787bf8de` against `d2f9471f55e2e9674690877071138485cdd72b4c`, route generation, TypeScript and scoped Biome passed with one informational diagnostic. The broader run passed 325 tests across 16 files. It skipped three database-gated collector cases, which passed separately. All 26 route integration cases passed in a separate isolated PostgreSQL run, including manual history behind 105 synthetic records and actual correction and erasure paths. An initial collector cleanup check saw one closing connection. Rechecking and repeating in isolation confirmed zero remaining connections or test schemas. Independent verification passed 103 tests and four additional interaction checks. These runs overlap.

This evidence uses controlled requests, private test schemas and synthetic provenance. It does not establish live provider behavior, signed-in browser behavior, a frozen historical snapshot or full completion of Radar.
