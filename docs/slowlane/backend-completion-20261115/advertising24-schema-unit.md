# Registered Advertising remote-pause migration

The local chain has 24 entries and 219 public tables through
`0031_advertising_remote_pause`. The prior 23 SQL files and snapshots remain
byte exact; reserved 0024–25 are unchanged. The canonical file contains the
reviewed candidate body verbatim after a registration comment.

Canonical SQL SHA-256 is
`9ab183940fbbe4c97f88a69c2c7bd9222fa4b51496a1c25d5f85cec2fa3da728`;
the reviewed staging body remains
`f1511c02eae2b95a309b0e2a17b4f9250fb66e8780b0effbbd9535ae18f889f4`.
The genuine normal-CLI snapshot ID is
`9f850d3c-4aa9-422d-971c-22c07b75c18e`, SHA-256
`c5d27e9d3b126dd1696a313f01e83c7c5aaf06a795d3b0143f67c97b36cb4cd2`.

Actual guarded CLI fresh application and rerun passed. A separate populated
23→24 guarded CLI upgrade and rerun preserved every original field across
213 old tables, including four illustrative legacy Advertising rows and the
eight earlier Performance rows. Campaign stop state defaulted to `none` with no
current stop. The legacy unknown step retained a NULL dispatch reservation:
no original transport or completion proof was fabricated. All six new tables
remained empty. These are valid raw migration fixtures, not provider acceptance.
No guard was disabled. The first verification runner used an incorrect name
for the observations table after both CLI runs had succeeded; the retained
failure and read-only final verification are explicitly distinguished.

The current native/typed catalog matched 219 tables, 2558 columns,
1375 constraints, 586 indexes, four enums and one sequence. All 24 stored
historical prefixes passed with zero semantic differences or failed statements.
The guarded generation baseline was recorded and the actual `db:generate`
command reported no schema changes.

After the independently reproduced SQL deadline failure was corrected, root
reviewed the repair and reran 28 native cases against registered 23 plus the
candidate. A further 26-case run passed without skips against actual registered
24, with no candidate reapplication. Genuine Meta and YouTube OAuth through
default Metrics configuration, sync, worker and Analytics also passed all
19 cases on registered 24. See the separate OAuth-flow receipt for exact scope.

Compact receipts are `verification/advertising24-*`; raw evidence is retained
in persistent local storage. The native catalog inventories 58 deferred
constraints, 112 routines and 172 triggers. Those counts do not certify every
SQL-only behavior. Remote pause confirmation remains bounded by all known
original completions and a subsequent exact-target read; stopped delivery or
spend is never asserted. Browser/live-provider and whole-backend acceptance
remain separate. No production migration, merge or deployment occurred.
