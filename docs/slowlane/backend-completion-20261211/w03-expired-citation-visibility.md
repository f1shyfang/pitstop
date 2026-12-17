# W03 | Radar content at the retention deadline

## What a member sees

A due evidence item can still be identified for removal. Its excerpt, URL, provider details and observation fields are withheld. A due insight has an expired label, an empty body and no sources. New corrections, citations, acceptance and opportunity work that require this content are refused. A current sibling remains usable. Removal and archive retries with matching receipts return only the checked ID, version and archived outcome. Historical extra fields stay private.

The database applies the same 365-day boundary as retention cleanup, including equality at the transaction clock. A newer revision cannot extend the lifetime of earlier evidence. An insight is due at its own deadline or when one of its evidence sources is due. This check works before the cleanup job has run. It neither extends retention nor proves physical deletion.

When a response identifies expiry, an open editor and related citation views stop displaying the affected content. The shared notice carries identifiers within the current panel. A slower earlier read cannot restore a stale summary. If the client cannot verify which titles are current, it explains the omission until a fresh list succeeds. A failed read is distinct from an empty result. A pending command with an uncertain outcome keeps its original retry identity.

## Verification

- The [archived checks](evidence/w03-expired-citation-visibility/) cover early failures for expiry, historical receipt responses, held reads, open editors, multiple citations and the missing explanation for withheld summaries. One older retention fixture attempted to create a new acceptance after the deadline. It now creates the acceptance first and ages that record. Separate controls still exercise refusal of a fresh expired acceptance.
- Independent review of `02b7a88dd313e351a4356503103d13060b82412a` against `b2db17e2ad33bafe7737a7b65eb13d7a4fd089bb` passed 43 overlapping mounted checks, including 22 additional cases. The 18-file change on `501b9dcab22c7c9a78e009fb25ff29785fa09e56` against `3b399baa2de1f9bab3062adffc2e3c156a3950d6` has the same full binary diff digest `b443e9ae6b62814f13d840b7b73bb1a88853c6d3909b995b32cc126e1b22485e`.
- The focused portable run passed 271 tests across 22 files. The combined 36-suite run initially passed 430 of 431. The shared page test required a signed-in Clerk fixture for Analytics. With the upstream fixture correction, route generation, TypeScript, scoped Biome and all 431 tests passed.
- The four PostgreSQL runs on `556ca434c6b98dae0a836c055cc8bb7eccbc30e2` passed 141 collector, 76 Planning, 40 current-research and 51 retention cases. The last change after these runs only affected the notice and its test. The combined route run passed 35 cases. These runs used the 46-entry journal and ended with zero extra sessions or private schemas. Counts overlap and are not additive.

The first hosted quality run for #192 failed three manual classification cases. Both database jobs and the build passed. A fixture matched the revision table inside a nested retention check, so the manual record query received the provider fixture. The focused run reproduced all three failures. Commit `673e7e217cbf64a9d205e5c39a1a9d41ce26b15d` distinguishes the outer query and checks the exact reasons for rejecting incompatible classes and expired records. This correction changes tests only. All 29 classification cases then passed. The final ten-file check passed 276 tests together with route generation, TypeScript and scoped Biome.

The UI tests use controlled inputs. No live provider, deployed retention task, new sharing permission, backup restoration or production erasure was exercised.
