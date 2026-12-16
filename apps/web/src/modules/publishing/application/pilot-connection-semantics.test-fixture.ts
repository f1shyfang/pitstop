/** Independent policy truth table, exercised against both DTO parsing and the
 * native CHECK function. Controlled hashes represent observed producer facts. */
const legal = new Set<string>();
const key = (
  kind: string,
  reason: string,
  phase: string | null,
  evidence: string,
) => JSON.stringify([kind, reason, phase, evidence]);
for (const [kind, reason] of [
  ["attach", "connected"],
  ["restore", "restored"],
  ["refresh", "refreshed"],
])
  legal.add(key(kind, reason, "selecting", "known"));
for (const reason of ["local_disconnected", "known_cleanup"])
  legal.add(key("disconnect", reason, null, "absent"));
for (const kind of ["fail", "refresh_failed"]) {
  for (const reason of ["user_denied", "pending_expired", "known_cleanup"])
    legal.add(key(kind, reason, "pending", "absent"));
  for (const phase of ["exchanging", "exchange_unknown"])
    for (const reason of ["provider_rejected", "no_accounts", "known_cleanup"])
      legal.add(key(kind, reason, phase, "known"));
  for (const reason of ["selection_expired", "known_cleanup"])
    legal.add(key(kind, reason, "selecting", "known"));
}

export const pilotConnectionSemanticsCases = [
  "attach",
  "restore",
  "refresh",
  "fail",
  "disconnect",
  "refresh_failed",
].flatMap((kind) =>
  [
    "connected",
    "restored",
    "refreshed",
    "provider_rejected",
    "no_accounts",
    "user_denied",
    "pending_expired",
    "selection_expired",
    "local_disconnected",
    "known_cleanup",
  ].flatMap((reason) =>
    [null, "pending", "exchanging", "exchange_unknown", "selecting"].flatMap(
      (sourceFlowStatus) =>
        ["absent", "known", "fence_only", "hash_only"].map((evidence) => ({
          kind,
          reason,
          sourceFlowStatus,
          exchangeFence:
            evidence === "known" || evidence === "fence_only"
              ? "10000000-0000-4000-8000-000000000001"
              : null,
          providerOutcomeHash:
            evidence === "known" || evidence === "hash_only"
              ? "b".repeat(64)
              : null,
          expected: legal.has(key(kind, reason, sourceFlowStatus, evidence)),
        })),
    ),
  ),
);
