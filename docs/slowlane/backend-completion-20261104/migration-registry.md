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

PR64 merged as da84cfe5 with 0019_generated_output_capacity.sql and metadata 0013, following canonical 0018 Relay. Main1823004c includes both. No new reservation existed at that checkpoint.

## Competitor capacity reservation, 5 November 2026

Fresh origin/main91d97a85 inventory ends at 0019_generated_output_capacity and journal index13. Root reserves **0020_pilot_competitor_archive_lineage.sql**, journal index14, for the independently reviewed revision1 competitor capacity plan. This replaces only billing_pilot_validate_capacity_effect; applied migrations and table/model shapes remain intact. The worker owns the new SQL and that function region in the pilot-schema.sql mirror. Root owns final journal/snapshot integration. The independent Brand terminal work owns other generated-output schema regions; preserve and reconcile them before merge. If another canonical migration lands first, re-inventory and renumber only this unapplied candidate. No production migration is authorized.


PR95 merged972bbe4158b536bee2a90175852b7e16b679079f with0020_generated_output_terminal/index14/snapshot0014. The unapplied competitor function migration is now0021_pilot_competitor_archive_lineage/index15/snapshot0015. Terminal snapshot0014 is preserved byte-for-byte; successor0015 changes only identity/ancestry, preserving the terminal logical shape. Combined fresh/upgrade/native verification remains required before PR97 merge. Dedicated old candidate test DB44704 retains earlier installed function as historical fixture; no applied production history was rewritten.
