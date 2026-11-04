# Account summary verification

Status: baseline and scope approved; populated runtime reproduction and fix pending. PR74 quality CI remains pending; no merge yet.

The public account-list composition currently spreads an internal repository row. That returns raw modeCapabilities and credentialKeyId/ExpiresAt/RevokedAt beyond the existing AccountSummary contract. This is vault metadata exposure, not evidence that token bytes are returned. The correction will explicitly project id/provider/displayName/handle/status/grantedScopes/capabilities and retain the existing array and capability calculation. Internal repository/scheduling/Planning data remains available to its trusted consumers.

The independent reviewer approved a mechanical correction within the existing composition function. No new API contract or architecture is designed. Paginating accounts is a separate planned increment requiring ConnectionsClient continuation behavior; it is deliberately not bundled with this privacy correction.

Baseline at1832ff6f:228 passed,15 skipped,4 todo. Independent PR74 shipping rerun:8bound route tests passed, product unchanged from reviewed source. Existing types of tests use actual database-backed Identity admission with an external Clerk stub; this does not establish live authentication/browser/provider acceptance.

Verification will retain an actual failing populated route test before the fix, final route/capability results, root affected regression/type/lint logs, and an independent source/evidence audit. No new native test is required for a JavaScript response projection. No production deploy/provider action is planned. The original dirty checkout remains untouched; sparse worktrees and existing linked dependencies avoid installs. New-head canonical CI/build remains required before any later merge.

A raw conversation transcript artifact is unavailable. Source, retained logs and tool observations support the append-only decisions.tsv trail.
