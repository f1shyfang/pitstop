# Private manual trends and customer evidence

A manual observation records what a member observed, when it applies and what limits the conclusion. Trend observations and insights require the observation period and limitations. Customer evidence supports the richer fields without changing historical customer commands. A correction that omits optional customer details preserves them. Explicit nulls can remove them. Counts are bounded and a customer sample count needs a method.

## Reads, edits and removal

History is separate for trend and customer material. Its cursor is scoped to the selected workspace and view. Creating, correcting, reviewing or accepting a trend requires support from the current server, the existing privacy capability and current authority. Exact cited revisions matter. Stale evidence requires review again. Reselecting a history or pressing Add cannot silently discard an edit.

The original receipt is checked before interpreting new defaults. A lost removal response can still be recovered when fresh authoring becomes unavailable. Changed or removed citations cannot reveal superseded content through an old command receipt. A scrubbed receipt returns a conflict, while a removed record remains absent from the read endpoint. Erasure clears all retained observation fields and derived content, preserves suppression evidence and does not imply that external destinations or backups have been cleared.

The production privacy gate remains closed. This change creates no external research, scraping, funding, sharing or provider path. A test fixture explicitly enables the private authoring conditions.

## Migration order

Apply **0059_private_research_observations before this application version**. Migration 46 adds eight nullable columns and consistency checks. Earlier SQL, snapshots, journal entries and canonical source hashes are unchanged. The production repository requires the new schema. A fixture handles explicitly verified historical prefixes for compatibility and upgrade rehearsals. A partial layout is rejected. The prefix 33 to 34 erasure rehearsal verifies that coverage and both suppression tokens survive upgrade to 46.

Fresh canonical and model databases reached 248 relations each, with no failed statements or semantic differences. All 546 reported column differences are physical positions. Both negative controls detected their deliberate changes. A fresh install, no-op migration, all 46 historical prefixes and guarded generation with no additional migration passed. New scratch schema names change some native artifact digests even when their projected definitions compare equally.

- [Native catalog report](evidence/w03-private-research-observations/parity-catalog-report.json.gz) and [compressed checksum](evidence/w03-private-research-observations/parity.sha256)
- [Verified prefix summary](evidence/w03-private-research-observations/prefix-summary.json), [original report](evidence/w03-private-research-observations/prefix-summary.raw.json), [138 artifacts](evidence/w03-private-research-observations/native-history-artifacts.tar.gz), [archive checksum](evidence/w03-private-research-observations/history-archive.sha256) and [raw and compressed hashes](evidence/w03-private-research-observations/compression-manifest.json)

## Checks and earlier failures

Source `263dc9533bf6c9ec022778f11100adda8971b4a0` compared with manual authoring readiness `9f4b669ef11485f22b6856549174f443a54bd0e7`. [Evidence](evidence/w03-private-research-observations) binds 107 log pairs and all 28 changed paths. Existing service, provider, session, time and identity fixtures remain controlled.

- Route generation, TypeScript and scoped Biome passed. The portable run passed 773 checks across 49 files. Four tests in two additional files were gated. Three capacity checks ran in the research database set. The remaining historical bound-route case belongs to the separate membership fixture repair and is excluded from this total.
- PostgreSQL passed 137 research cases in seven files, 65 Planning cases in six and 50 retention cases in four. All used the exclusive test lease. Two earlier retention runs passed their assertions but still observed a connection at immediate cleanup. They were checked again after quiescence. The final run checked the same database identity and zero extra sessions and private schemas before and after testing.
- Earlier failures include all three new native scenarios against the previous code, historical Planning and retention fixtures without the eight fields, outdated receipt and coverage assumptions and a pre-existing competitor form timing failure during a workspace switch. The later suite passed with the competitor form unchanged. Its independent startup repair is tracked separately. Earlier independent checks exposed stale receipts, historical projection, lost removal, mixed source support and editor state issues. The last independent runs passed 270 and 29 checks, including controlled UI, embedded database and historical prefix cases. Totals overlap.

No live provider, deployment or signed-in browser result is claimed. The historical membership repair, competitor startup, audience recovery and any future external trend gathering remain separate changes.
