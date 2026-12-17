# Radar manual authoring and privacy readiness

The server now checks the configured privacy decision before an owner can create or correct manual evidence, create or edit an insight, or accept it. A disabled or missing decision returns an unavailable response before a new write, receipt or audit. The runtime still defaults to disabled. The decision covers the manual portion of Intelligence I07 and its privacy prerequisites.

## Recovery and removal

Authentication, current workspace membership and owner authority still apply. An exact retry can recover the original result after a configuration change. A changed command or a scrubbed key still conflicts. An expired ordinary key cannot create new content while readiness is unavailable. Owners can continue to remove evidence or archive an insight. Reads, historical provider reconciliation and retention keep their own admission rules.

The native route fixture explicitly enables readiness for controlled manual requests. The retention suites temporarily allow a single creation request and restore the real runtime before cleanup. All erasure key and history checks remain active. This change does not enable ingestion in production, switch on private sharing or establish backup restoration and erasure policy.

## Verification

[Source commitments](evidence/w03-manual-authoring-readiness/source-sha256.json) identify eight files at `f8b7877ec590e1a2cb3e7d0159521f6f4f17a30d` against `a13dfbb43d1b1ee2e4fe7e5b29c2f4611e412b57`. The [test archive](evidence/w03-manual-authoring-readiness/log-sha256.json) retains failures as well as the passing runs. Runs overlap.

- An initial filter found no tests and provides no evidence. The corrected reproduction failed 16 of 19 portable cases. Both selected mounted PostgreSQL cases failed on the original handlers. The other 26 were outside that selection.
- The repaired route suite passed all 28 cases against the 45-entry PostgreSQL 17 journal. This included real database transactions with controlled session identity, a default-disabled runtime, a deliberate readiness change, rollback, replay and no additional research or accounting activity. Three opt-in collector cases passed separately.
- The first privacy gate prevented seven retention tests from creating their controlled source records. All seven passed with per-request readiness. The first post-run check saw one remaining client and the next check verified zero. Both full retention and erasure suites then passed all 29 cases, including historical migrations, with no extra sessions or private test schemas at cleanup.
- Route generation, TypeScript and scoped Biome passed. The final portable run passed 374 cases with the three opt-in cases excluded. Independent review passed 117 cases at `a8345cffa8ce8683028f2f9bffd5a747cc741e40`, before the changes confined to the retention fixtures. Review of those four test files passed a separate 39 cases, including five checks of restoration and unavailable configurations.

## Historical fixture limit

The optional database test that installs only migration 0004 failed at the first competitor creation on both the unchanged base and the initial candidate. It expected 201 and received 503 before reaching any manual records. Its setup lacks the current Pilot owner binding, current workspace context and returning audit adapter. The current source classification and erasure tables are also absent. That file remains identical to main. No legacy assumption about recycling competitor keys is applied to Pilot commands.
