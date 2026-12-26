# W03 | Cite older manual evidence

An owner editing an insight can browse earlier manual customer evidence and, when available, trend observations. The existing signed history endpoint returns up to 25 items per picker page. Opening a page does not select a citation. Review reads the selected ID again and shows the exact revision before the owner chooses it. A manual trend needs a valid observation window and limitations. An insight can contain up to 100 distinct citations.

## Keeping the draft consistent

A correction learned through a list, history page or individual read invalidates older selections, even when an unrelated item on that page has expired. An older reply cannot reverse the correction. Choosing the new revision through either control preserves citation order. Changes need deliberate review. An uncertain command retains its original payload and key for an explicit retry.

Expired or removed sources are withdrawn from the other open view. If the selected source is gone, dependent private content is cleared. A missing unrelated source triggers a membership recheck so an unchanged member can keep an unrelated draft. This behavior is limited to the exact source read returning 404. Access denial still refreshes the workspace. A changed role, session or membership cannot inherit the editor. If the signing key is unavailable, the typed failure prevents further edits until history can be verified again.

## Verification and limits

The [evidence](evidence/w03-older-manual-citations/) preserves the early failures and checksums for 12 files. A mounted workspace-provider check reproduced draft loss on a missing source despite a passing isolated transport test. The corrected provider cases cover access loss, membership changes and unaffected drafts. Further tests reproduced a reordered citation, mixed-expiry pages and stale reads after a confirmed correction. The server already rejected stale source revisions.

On `37ed5e2bdc4d5f95756bc0d6bc7c03406811e1e8`, route generation, TypeScript, scoped Biome and 511 portable tests across 31 suites passed. Biome reported three warnings. Independent review reran 267 committed cases and 11 extra controls. The local PostgreSQL route suite passed 36 cases at `3d2d894e3d904c1b97c33382b0c3508aa62d1818` on the same server code, with fresh and repeat installation of the 46-entry journal. Cleanup verified zero extra sessions and private schemas. Subsequent changes were confined to the citation and insight components and their tests. Counts overlap.

On `370150678acd425e357cc3d1ce4f96332ce888f8`, the shared insight suite retains the three insertion points from the read-only corrections and all four insertion points from this change. Reapplying the rest of the citation patch to `7081002298a258c2d7bfaff8028d4065f5ea4c72` and combining those insertions in a separate index reproduced tree `c14893335b3ad9b9df1e98abad2c529841e91618`. Type generation, TypeScript, scoped Biome and 513 portable tests in 31 suites passed together, including enriched and expired records with signed history disabled. The scoped check retained three warnings.

A follow-up review reproduced a blocked save after rereading an already selected, unchanged citation. A verified exact match now restores the existing selection without a second click. A changed revision still requires explicit selection, and inconsistent content at the same revision keeps saving disabled. Both regression cases passed in a local run of 666 portable tests across 31 suites. The source checksums include this fix. Archived logs describe the earlier runs above.

The tests used controlled authentication and network boundaries. They do not prove live providers, deployed signing keys, removal from backups or new sharing. The existing retention and capability gates still apply.
