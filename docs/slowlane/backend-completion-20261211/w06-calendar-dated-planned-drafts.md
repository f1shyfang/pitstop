# Dated planned drafts in Strategy Calendar

Publishing P3 calls for dated drafts to appear separately from placements with a publication state. Unscheduled drafts stay in Studio Library. Publishing already reads the current snapshot within the selected range, and a successful review writes an authoritative date into that snapshot while the placement remains a draft.

Calendar reports that it covers dated current draft snapshots. The month and day views identify those rows as planned drafts and say they still require approval. The UI still accepts an older source response that reports draft coverage as unavailable. Planning's undated campaign review queue and the Library remain available.

## Verification

- A mounted Calendar integration test reproduced the inaccurate unavailable coverage before the change. The focused server run passed 33 tests across Calendar query, mounted Publishing and Planning projections, and reschedule route behavior.
- The focused client run passed 50 tests. It covers a dated draft alongside an ordinary placement, a separate day label, the Library link, and no mutation from viewing the Calendar.
- A guarded native PostgreSQL case used the current registered chain and a genuine Pilot generated source with controlled transport. Mounted review created a dated draft. Mounted draft save created a separate unscheduled draft. Mounted Calendar returned only the reviewed placement at its exact saved revision and instant. The read left zero publishing jobs and zero used or held publishing-post units. Identity, connections to the test database, and namespace cleanup were attested.

The new native assertion covers initial review. Existing reschedule route regressions cover their own behavior. Browser, live provider delivery and operational scheduling were outside this run. No provider or deployment settings changed.
