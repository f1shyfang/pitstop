import { describe, expect, it } from "vitest";
import { advertisingCampaignPublicView } from "./campaign-public-view";

describe("campaign view private-column boundary", () => {
  it("keeps existing editable/cancellation fields while omitting native proof/credential/fence growth", () => {
    const data = advertisingCampaignPublicView({
      id: "actual-local-id",
      name: "My draft",
      revision: 7,
      intentGeneration: 2,
      cancellationState: "local_cancelled",
      remoteStopRequired: true,
      amountMinor: BigInt(123),
      createdAt: new Date("2026-11-17T00:00:00Z"),
      capacityCreateRequestId: "PRIVATE-create",
      capacityArchiveRequestId: "PRIVATE-archive",
      secretRef: "PRIVATE-vault",
      sealedPayload: "PRIVATE-payload",
      sessionId: "PRIVATE-session",
      fence: 99,
    });
    expect(data).toEqual({
      id: "actual-local-id",
      name: "My draft",
      revision: 7,
      intentGeneration: 2,
      cancellationState: "local_cancelled",
      remoteStopRequired: true,
      amountMinor: "123",
      createdAt: "2026-11-17T00:00:00.000Z",
    });
    expect(JSON.stringify(data)).not.toContain("PRIVATE");
  });
});
