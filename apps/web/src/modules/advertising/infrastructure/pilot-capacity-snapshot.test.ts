import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { PilotOpeningScanPermit } from "@/modules/billing/application/pilot-ports";
import { createAdvertisingPilotCapacityCollector } from "./pilot-capacity-snapshot";

describe("Advertising pilot capacity snapshot", () => {
  it("requires the separately supplied source hash pin", () => {
    expect(() => createAdvertisingPilotCapacityCollector("bad-hash")).toThrow(
      "invalid_collector_source_hash",
    );
  });

  it("rejects a structurally forged scan permit before reading campaigns", async () => {
    const tx = { execute: vi.fn() } as unknown as AppTx;
    const collector = createAdvertisingPilotCapacityCollector("a".repeat(64));
    const permit = {
      protocol: "mvp-opening-v1",
      scanRunId: "00000000-0000-0000-0000-000000000001",
      workspaceId: "00000000-0000-0000-0000-000000000002",
      grantId: "00000000-0000-0000-0000-000000000003",
      headerId: "00000000-0000-0000-0000-000000000004",
      headerSequence: "1",
      cutoverAt: new Date(0).toISOString(),
      policyHash: "b".repeat(64),
      collectorId: collector.id,
      collectorSourceHash: collector.sourceHash,
      meter: collector.meter,
      pageSize: 200,
      maximumEntries: 10_000,
    } as PilotOpeningScanPermit;

    await expect(
      collector.readPageInTransaction(
        tx,
        permit,
        "advertising_campaign",
        null,
        200,
      ),
    ).rejects.toThrow();
    expect(tx.execute).not.toHaveBeenCalled();
  });
});
