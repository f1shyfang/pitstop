# W03 | Private insight history

Members can review earlier customer insights or trend hypotheses without mixing the two lists. The opt-in query defaults to 25 records and accepts at most 100. A continuation is bound to the workspace, actor, insight kind, requested page size, precise timestamp and ID. Unauthorized or invalid continuations cannot substitute a different page. The original collection still returns an array, and existing detail reads remain available.

## Editing an older result

A refresh can move a selected record off the first page. The editor checks its exact ID before allowing changes. An unavailable, changed, expired or missing result cannot be replaced silently with another item. Pending operations keep their original identity and require an explicit retry. Expired details follow the [retention policy](w03-expired-citation-visibility.md).

When the server confirms that the history signing key is unavailable, the member can explicitly choose a limited recent view. That view suspends writes, archive and retries until a fresh signed read succeeds. An ordinary failed request cannot select this fallback. This applies to initial and later pages. A superseded read or a previous actor's response cannot change the current editor. Trend paging respects the existing capability gate.

## Results and limits

The [evidence](evidence/w03-private-insight-history/) includes failures for editing beyond page one, late responses, unsupported trends and a missing key while requesting another page. Independent review on `57f0578e7df37acd7a5c8acc711db55eb7849d3f` against `02b7a88dd313e351a4356503103d13060b82412a` passed 157 tests and 28 additional controls. These overlap with the integrated run.

On `f1855dda5b779d40684800f459170964fbe2d858` the original patch applied to `ac5dd1a278b24f357ecaadc70d950dbb31a9c2e8` in a separate Git index and reproduced tree `e577a8b44140375dad4ba4c4015282c3718a5c3c`. The shared page test retains the Analytics session fixture and answers both opt-in history reads. Route generation, TypeScript, scoped Biome and 383 portable tests across 26 files passed. The PostgreSQL route run passed all 36 tests using the 46-entry journal. It covers a mixed collection beyond 100 items, fresh installation and repeat migration. Cleanup found zero extra sessions and zero private schemas.

These are controlled component, route and database checks. They do not demonstrate a live provider, deployed keys or cross-workspace sharing. No worker, licensing decision or cleanup schedule changed.
