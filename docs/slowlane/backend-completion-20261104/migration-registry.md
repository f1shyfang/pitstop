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


## Competitor capacity reservation, 5 November2026

Fresh origin/main6825373b inventory ends at0019_generated_output_capacity and journalidx13. Root reserves **0020_pilot_competitor_archive_lineage.sql**, journalidx14, for the independently reviewed revision1 competitor capacity plan. This is a forward replacement of billing_pilot_validate_capacity_effect only; no applied migration bytes or table/model shape changes. Worker owns the newSQL and only that function region in the existing pilot-schema.sql mirror. Root owns final journal/snapshot integration. Current other Brand terminal lane changes generated-output regions of pilot-schema.sql/ts; preserve those changes and reconcile before merge. If another new canonical migration lands first, re-inventory and renumber only this unapplied candidate. No production migration is authorized.
