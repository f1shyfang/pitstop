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


## New competing terminal migration — integration hold

PR95 now open atc5276a4ca882893a3c8cd39f6353a1767ac99395, independently owned Brand/Creative terminal work, claims0020_generated_output_terminal.sql +snapshot0014/journalidx14. Its checkout has further mainintegratione87fe688. Preserve its source and metadata. Our competitor function candidate0020 has only been installed in explicitly disposable local testfixtures; it is NOT applied canonicalmain/prod. Currentmain2bc2c0b6 still ends0019.

Root will serialize adoption, preferring terminal0020 then renumbering only our unapplied function candidate to0021 and regenerating its no-shape-delta successor metadata from the adopted terminal snapshot (expected0015/idx15). Do not copy oldsnapshot0013 across terminal tablechanges, edit prior appliedmigrations, or merge either conflictingmetadata blindly. Rehearse fullcombined freshchain and populatedupgrade/storage-generatedregressions afteradoption. Current native proofs pin exact competitor functionbody026ed852...f1484991; they do not by themselves prove the new combinedchain. Recovery design has NO nextnumber reserved.


AfterPR97mergedc933d5b6f81a90b1ca4620385da56f145ebf8954, actualcanonicaljournalends0021/index15/snapshot0015. Rootreserves **0022_pilot_competitor_recovery.sql/index16/snapshot0016** forreviewedcurrent-observation recovery inMichaelF/backend-mvp-grant-recovery-20261105. Coreworkerowns0022SQL+mirrors, rootjournal/snapshotgeneration. No productionmigrationauthorized. Existingheader/projection/generation+IdentityintentpermanenceSQLchanges must beadditiveforward, preservingv1semanticsandappliedhistory.
