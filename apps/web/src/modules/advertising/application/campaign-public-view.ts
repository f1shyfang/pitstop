/** Explicit campaign DTO. Adding private native proof columns must not make
 * them appear in ordinary existing list/detail/update responses. */
const campaignFields = [
  "id",
  "workspaceId",
  "accountId",
  "planningReference",
  "planningVersion",
  "name",
  "objective",
  "lifecycle",
  "revision",
  "intentGeneration",
  "cancellationState",
  "cancelledAt",
  "remoteStopRequired",
  "budgetMode",
  "amountMinor",
  "currency",
  "startsAt",
  "endsAt",
  "displayTimezone",
  "acceptedOperationId",
  "activationState",
  "acceptedActivationOperationId",
  "archivedAt",
  "createdAt",
  "updatedAt",
  "stopState",
  "currentStopId",
  "account",
] as const;
export function advertisingCampaignPublicView(row: Record<string, unknown>) {
  return Object.fromEntries(
    campaignFields.flatMap((key) => {
      if (!Object.hasOwn(row, key)) return [];
      const value = row[key];
      return [
        [
          key,
          typeof value === "bigint"
            ? value.toString()
            : value instanceof Date
              ? value.toISOString()
              : value,
        ],
      ];
    }),
  );
}
