# Research→Planning schema integration handoff
Canonical base main2b883ab0. No commit, DB, provider or browser effects. Owned conflicts resolved and staged.
## Changes
- Preserved canonical main schema including Intelligence outbox primary key, ACK check, workspace/evidence/insight foreign keys and pending partial index, and every Planning preexisting constraint. Added reviewed outbox protocol/audience/opportunity columns, tenant event uniqueness, protocol/locator checks and scoped foreign keys; extended supported event kinds to invalidated.
- Added campaign nonnegative research epoch and server transaction marker, plus schema exports for five reviewed tables. New audience/research-use schema modules unchanged from candidate.
- Renamed old0024 to0044; preserved its459-line SQL body byte exact. Includes legacy-event backfill then new-protocol default, existing brief no-link markers, immutable source/use/brief history, transaction prefix locks and deferred validation/receipt-ACK triggers.
- Real guarded CLI generated0030_snapshot with240 tables in isolated scratch. Reserved journal idx30 tag0044; prior30 entries and every prior SQL/snapshot byte exact to main. Snapshot adds exactly5 tables and changes only existing outbox/campaigns.
## Verification
Normal baseline guard admitted exact registered main baseline without override/waiver and CLI generated/verified actual source model. Command: Node24 --import tsx src/lib/db/schema-parity-generation-guard.ts --name=research_planning_use, scratch apps/web; placeholder local DATABASE_URL only for configuration parsing, no DB connection. CLI initially chose SQL tag0030; only journal new entry tag relabeled0044, snapshot is direct CLI artifact.
Biome check/write on owned2 schemas passed. Focused guard/input suites14/14 passed with TMPDIR=/private/tmp. Initial13/14 retained: one path alias assertion expected/var but realpath returned/private/var. No test changes.
Native registered-chain application/upgrade and representable parity remain root-owned and not claimed. Tracked baseline intentionally still represents prior30 chain until actual native proof supplies refresh.
Scratch: /var/folders/hb/92cf0p_53v9738hl37gjw85h0000gn/T/research-schema-generation-47cozee9
## SHA256
- apps/web/src/modules/intelligence/infrastructure/schema.ts: a081f0d8612434ec5f13254907fb30bcb90587c7a20af197b58068e91e5e69a9
- apps/web/src/modules/planning/infrastructure/schema.ts: a0eaf0d9b5d8bd171a46f8dcb52b4aa06694b797658192990e43c90c40f7b7c3
- apps/web/drizzle/0044_research_planning_use.sql: c09529668e9841606dfe5a13be7be44af29af977d5fc3b4ee2d857a9a446f54d
- apps/web/drizzle/meta/0030_snapshot.json: 8a703b5bd05c000a6d3a5b2cce359c8dc5b721313df008b326702106bf1b1a80
- apps/web/drizzle/meta/_journal.json: 875687796d366be90ac46f19d7ccae3fa6bbe69a76cf0aea2d438b6a4b8c9834
