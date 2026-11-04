# Account summary boundary correction

- [x] Read operating principles and ground the next backend gap.
- [x] Capture baseline and independently approve the existing AccountSummary contract.
- [x] Reproduce the populated account response leak through the real bound route.
- [x] Replace the composition spread with the explicit seven-field projection.
- [x] Independently verify capability reasons, tenant admission, privacy and read-only behavior.
- [x] Merge74 only after exact-head CI passes; rebase this increment onto confirmed main.
- [x] Run integrated regressions, types and lint.
- [x] Complete independent evidence audit and publish PR76.

Predicate: authenticated account-list responses contain exactly id/provider/displayName/handle/status/grantedScopes/capabilities, with no modeCapabilities or vault key/expiry/revocation metadata. Existing capabilities, array contract, current-member admission and internal scheduling/Planning consumers remain valid. No new storage effects. No pagination/UI/schema/provider changes.

Moderate implementation scope (one composition function), high privacy verification. Existing AccountSummary is the approved contract; this is a mechanical correction at an existing boundary, so no new architecture or alternate-interface arena is warranted. Pagination was considered but deferred because ConnectionsClient needs an intentional continuation contract; it must not be bundled with this redaction correction.

Throughput checkpoint: failing bound-route regression precedes the fix; implementation owns composition.ts only, independent tests own one file in a separate worktree; root owns integration, docs and merge. One implementation writer avoids shared-source changes. No native concurrency/precision test is required for a response projection. Existing dependencies/directNode24 only, no installs. Rebased from1832ff6f onto confirmed74merge4505b6b5; original dirty checkout remains untouched.
