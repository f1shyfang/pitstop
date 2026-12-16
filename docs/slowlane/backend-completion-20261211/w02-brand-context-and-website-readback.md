# Recover current Brand context, edits and website refreshes

A failed context request can be retried without reloading the profile or clearing a draft. Current profile and context revisions must agree before media and confirmation are shown as current. A known newer revision prevents fresh writes. Text, website, offer and service edits keep the original reviewed revision until the editor has seen the changed value and chooses to apply the draft. A product or demo dialog can reload without closing. The demo flow checks the current product and its saved attachment again before replacement or removal.

The website flow reads an existing refresh job without starting another. A fresh apply uses reviewed job order and binds the selected IDs and revision. After a lost reply, the same mounted client can retry the exact command. A saved receipt without a profile is acknowledged separately from the subsequent profile read. Retry of that read cannot reapply the change. A definite conflict retires the corresponding attempt. An unrelated form reload leaves uncertain commands intact.

## Verification

The first two regressions reproduced missing context and job recovery. Independent interaction tests then exposed receipt shape, reverse selection order, stale version and conflicting command problems. Further tests exercised uploads, a stale context arriving during edits, late acknowledgments, focus-trapping dialogs and changes to saved demo attachments. Failed runs and fixture corrections are preserved in the [evidence](evidence/w02-brand-context-and-website-readback). Run counts overlap.

At `912745d8cc3d1e6d8575094ac52c656e6db05a3f` against `e81ff455a77f4315de920819592ca12af7aa4415`, route generation, TypeScript and scoped Biome passed. The broader run passed 250 portable tests across 22 files. Thirteen database-gated cases were skipped in that run. Running both isolated repository suites against PostgreSQL passed all 14 cases, including one overlapping portable control. These use the Brand fixture migration and private test schemas. The focused UI and command run passed 94 cases. Independent verification passed 138 checks across seven files, including the actual modal and button components with controlled requests.

This change does not introduce persistence of pending client commands across a full browser restart. The server's recorded result remains authoritative. No signed-in browser, live website extraction, external storage operation, additional Brand Kit capabilities or provider activation is claimed.
