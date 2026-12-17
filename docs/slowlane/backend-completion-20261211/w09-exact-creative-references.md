# Saved Creative references in workspace messages

A workspace message can include one to ten ordered `mediaRefs`, each with an existing Creative ID and its positive version. The request size limit still covers the whole body. Duplicate IDs, the old UUID-only input, additional brand or dataset context, and unsupported or generated media are unavailable for this path.

## What the message preserves

The server checks current membership and the intended thread. It locks ready, eligible versions in the same transaction as the message, links, sequence, audit, request and ordinary receipt. If one reference is stale or belongs to another workspace, none of the group is written. The command includes the ordered versions. A retry with the same body and key recovers the original result. Changing the text, dropping a reference or changing the order changes the command. A live receipt wins over an expired legacy alias when a thread ID uses different UUID casing.

The request records that media execution is unavailable. No media job, paid attempt or provider request begins. Workers exclude legacy media requests before their work limits. The text-only Pilot path excludes attached messages before its history limit. Unattached messages keep their existing policy.

Read access is checked again. The service pages visible messages before fetching links, verifies the linked versions in batches and returns only current safe display metadata. A missing version returns its original ID, version and an unavailable status. Legacy links have a null version. A reference neither reserves bytes nor authorizes reading a replacement. Private storage coordinates and integrity metadata stay off this response.

## Applying the change

Apply **0060_planning_message_media_versions before updating the application**. Update readers and workers before enabling writers. The 47th entry adds a nullable version and a positive-value check. SQL also prevents link edits and validates the new link against the ordered item on the originating unavailable workspace request. No version is inferred for older rows. The native upgrade regression exercises existing links at prefix 46 and the transition to 47.

Earlier migration and snapshot hashes match. The installed and model catalogs each have 248 relations. All 546 reported column differences are physical positions, with no failed statements or semantic differences. The SQL trigger has separate native assertions. Fresh installation, repeat migration, 47 historical prefixes and guarded generation without a migration passed. The first attempt to record a baseline rejected the raw incremental summary because it lacked a completed status. Each SQL file, snapshot, previous ID, applied timestamp, catalog report, table count and compressed artifact was verified before recording the completed summary. The raw result is retained.

- [Catalog](evidence/w09-exact-creative-references/parity-catalog-report.json.gz) and [compressed checksum](evidence/w09-exact-creative-references/parity.sha256)
- [Completed summary](evidence/w09-exact-creative-references/prefix-summary.json), [original summary](evidence/w09-exact-creative-references/prefix-summary.raw.json), [141 artifacts](evidence/w09-exact-creative-references/native-history-artifacts.tar.gz), [archive checksum](evidence/w09-exact-creative-references/history-archive.sha256) and [member hashes](evidence/w09-exact-creative-references/compression-manifest.json)

## Verification

[Source and 51 log pairs](evidence/w09-exact-creative-references) cover `9ceba66bb7456e02c039bda3135c922c672eb933` against `c5f7948874ac96d65b52b9d8ffd260152d0255ba`. Route type generation, TypeScript and scoped Biome passed. The portable set passed 141 tests in 19 files with one database-gated case. The 13 focused cases include a 52-message fixture with ten references per message, failed audit rollback, tenant isolation, withdrawal, actor-specific retries and a Pilot switch. Independent review reproduced two mixed-case receipt errors. A separate test caught mismatched response fields on replay. All seven independent checks passed after repair. Counts overlap.

Three PostgreSQL cases in two files passed including the upgrade, unavailable media under an active Pilot and dataset isolation. The historical relay fixture passed 12 cases separately after a duplicate timeout argument prevented the first invocation from running. The tests use controlled identity, storage metadata and provider boundaries. This change does not verify the composer, playback, real storage, provider operation or production rollout.
