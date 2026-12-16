# Reopen the inputs of a saved Studio variant

An ordinary saved variant can be inspected and copied into a new child. The draft shows the original ordered media, set members and versions, script and supported options. Metadata and previews require workspace access. Unavailable or changed inputs stay unavailable. An audio source uses its protected, type-checked preview. A new child leaves the original and any approved content unchanged. Custom attachments have their own existing path.

When a save response is lost, the user can reload variants and review candidates by their displayed variant number and ID. Acknowledged children that are missing from the latest list remain visible in the warning. Multiple independent pending outcomes survive drawer navigation. The user must review an uncertain outcome before deliberately starting another parent copy. A full app reload can lose the client guard. Creating a child does not yet use a durable request key, so there is still a risk of duplicate copies across reload.

## Verification

Initial client and metadata checks failed on the missing behavior. Six further review cases and five receipt cases exposed issues with changing inputs, recovery and overlapping reads. A separate failure showed that the earlier review list could not identify the corresponding option by number. All are covered by the final suites. Independent review at `c3e0a12dc4cfa1ed54281d60de538b5ed9b313ab` passed 27 selected tests, eight additional mounted probes and eight metadata and preview cases. Two selected runs omitted other cases by design. Earlier failures and a timeout remain in the [hashed evidence](evidence/w05-reopen-saved-variant-sources).

Integration with Studio personas retained both sets of tests. Biome caught an import order issue in the merged native suite. After that fix and the ordinal regression, `a325fede84c535c821d7e71386e75a0f45fca89f` on `46de2349f6c88bb51ac43d58154ea48e2863c180` passed route generation, TypeScript and scoped Biome with eight warnings and one informational diagnostic. All 204 tests in 15 portable suites passed using a 30-second test timeout. All 18 cases in the creative storage PostgreSQL suite passed on the 44-entry canonical history. Counts across runs overlap.

The native case checks exact media metadata, parent and child persistence, ordered input and current workspace access. Authentication and storage boundaries are controlled. These results do not verify an interactive signed-in browser, an actual provider, a live media service, or the full set of generation formats.
