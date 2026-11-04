# Migration coordination registry

Read at main4eb13517 (5 November2026 Sydney). Canonical SQL files currently extend through0017_relay_spending.sql. Earlier duplicate numeric prefixes are existing history; do not renumber applied history. Journal metadata must be inspected independently of filename numbers.

Open claims, not admitted migrations:

| PR | Inspected head | SQL claim | Metadata claim | State |
|---|---|---|---|---|
|64|9246d0fe|0018_generated_output_capacity.sql|0012 snapshot/journal|Active independently owned Brand/Creative work; pending review/CI|
|77|04c889a0434a472d3dcfe5e8417b2652d9098f43|0018_relay_pricing_validation.sql|0012 snapshot/journal|Collision with64; must reconcile before second integration|

No new migration allocated by backend completion program. Before allocating or merging schema work, refresh main and both PR heads, inspect journal order and dependency graph, serialize next reservation, regenerate only unapplied metadata, and rehearse populated upgrade plus fresh database. Neither claimant is accepted merely by this inventory. Preserve other active chats and PR ownership. Current Publishing feed PR79 is schema-free.

## Main advancement (5 November2026)

PR77merged18020e5a and nowcanonical0018_relay_pricing_validation.sql+meta0012;latestmainadae660c. PR64unmergedclaimmustreconciletoanewunappliednumber/snapshot beforeadmission;refreshitscurrentheadfirst. No newprogramreservationallocated. Preservecanonical0018history.

## Collision resolved on current main

PR64 merged as da84cfe5 with0019_generated_output_capacity.sql and metadata0013, following canonical0018Relay. Main1823004c includes both. No new backend-program reservation exists; refresh latest main before allocating0020 or later.
