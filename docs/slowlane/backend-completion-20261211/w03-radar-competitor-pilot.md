# Radar competitor research under the existing Pilot

This increment covers the competitor research portion of Intelligence-I04 and I05. It connects the existing owner command, reservation, worker, adapter and read model. The [source manifest](evidence/w03-radar-competitor-pilot/source-sha256.json) pins 42 files at `4811c8713d49f066fc5773aedcd4c9ceb42785d5` relative to `da9bb35ca0a0e92f978c1e01281ac2c12e595f54`. The feature requires separate rights, policy, provider, worker, digest and erasure configuration. Missing prerequisites keep research unavailable. No provider credentials or activation settings are supplied.

## A reviewed refresh

An owner selects one to ten mapped competitors. The reviewed command binds the exact current workspace, target IDs and versions in a deterministic order. A changed mapping, version, archived target, role or policy can prevent admission or dispatch. The prior public-source and private-claim settings do not confer permission to retrieve competitor ads.

A refresh holds one Pilot research unit. Each planned competitor has a distinct child and at most one committed dispatch authorization. One authorization allows one bounded HTTP request for that target. A lost commit acknowledgement cannot authorize another attempt. If the result is unknown the unit stays held until the whole job can be reconciled. Known children may be processed while other outcomes remain unresolved. Cancellation records intent and fences later work. It cannot revoke a call already in progress.

Results distinguish returned observations, available copy and usable delivered evidence. A child can deliver at most 100 results. The job can deliver more than 100 across children. Only complete, attributable outcomes can settle the reservation. At least one usable delivery consumes the unit, including a verified delivery before cancellation. Otherwise the unit is released after the required terminal evidence exists. Ad copy that is missing, erased or no longer authorized cannot silently replace usable evidence.

## Results and recovery

Radar shows the current research state and pages of authorized deliveries. It checks the current target list, revisions and generation before showing a result. Older reads cannot dismiss a newer acknowledgement. If a different job appears first, the client reads the accepted job by ID and checks Radar again. It keeps a pending cancellation separate from a later job. Read errors and missing confirmation require recovery before a new start. Retrying a request with an uncertain response uses the same command.

## Database and migration evidence

Migration 0058 is entry 45 at index 44. It binds delivery batches to individual children and associates a correction and its generation with the batch that produced it. A different refresh that happens to observe the same ad cannot borrow that correction. Earlier single-batch history remains representable. The database checks creation and immutability of the new associations. The derived result generation does not rewrite the original authorization or outcome hashes.

The unpublished earlier migration experiment used a shorter history. It was retired when the integrated history advanced. All 44 previously registered migrations, snapshots, journal entries and canonical SQL receipts match the integrated parent byte for byte or, for structured entries, by exact value. PostgreSQL 17 applied the full history on a fresh allocation and again as a no-op. The final model and native catalogs matched across 248 relations. The generator guard recorded the current baseline and found no further changes.

The first recording attempt rejected the incremental summary because it lacked an aggregate completion status. A later invocation also lacked its path argument. Both failures are retained. Each prefix was then checked against its SQL, original snapshot, catalog, ledger timestamps and both compressed and raw hashes. No failed model statement or semantic difference remained. The complete summary was supplied to the existing recording guard along with the underlying reports.

- [Original incremental summary](evidence/w03-radar-competitor-pilot/prefix-summary.raw.json) and [verified 45-prefix summary](evidence/w03-radar-competitor-pilot/prefix-summary.json)
- [Archive of 135 artifacts](evidence/w03-radar-competitor-pilot/native-history-artifacts.tar.gz), [archive checksum](evidence/w03-radar-competitor-pilot/history-archive.sha256) and [per-file hashes](evidence/w03-radar-competitor-pilot/compression-manifest.json)

## Runtime checks and limits

The [log manifest](evidence/w03-radar-competitor-pilot/log-sha256.json) includes earlier experiments, filtered and failing runs, updated controls, independent probes and integrated checks. The evidence includes the failures for cross-job corrections, absent copy, stale target versions, partial cancellation, concurrent reads and superseded acknowledgements. Historical 38- and 39-entry runs apply only to their original inputs.

- Route generation and TypeScript passed. Scoped Biome reported fifteen informational diagnostics. Actionlint passed on the integrated workflow.
- The portable run passed 663 tests across 42 suites. The three collector tests were skipped without a native selector. The collector now uses the verified research fixture, full migrations, real Pilot enrollment and checked cleanup. The legacy selector retains its original target restriction. The three cases passed on the current fixture, including 205-row pagination, tenant separation and driver-shape rejection.
- The complete seven-suite PostgreSQL run passed all 131 tests, including those three. It covers the protocol, admission, route, source and competitor execution, worker and collector. A preliminary attempt detected an extra database session and stopped before launch. The next preflight and the complete run verified the expected allocation and returned it to zero extra clients and zero private test schemas. The native CI job now includes competitor execution, worker and collector tests.
- The tests use controlled transport and identity boundaries. They do not verify a live Meta request, external account rights, production worker operation, deployment, new sharing or an entire end-to-end Intelligence journey.
