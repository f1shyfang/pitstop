import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { PilotPreparedOwnerCapacityView } from "@/modules/billing/application/pilot-ports";
import {
  createIntelligencePilotCapacityCollector,
  readIntelligencePilotCapacityEvidenceInTransaction,
} from "./pilot-capacity-evidence";

const HASH = "a".repeat(64);
const UUID = "00000000-0000-0000-0000-000000000001";
const fakeTx = { execute: vi.fn() } as unknown as AppTx;
const prepared = {
  domainOperation: "intelligence.competitor.create",
  requestKey: "request-key-00001",
  requestDigest: HASH,
  grantId: UUID,
  allocationId: UUID,
  lifecycleGeneration: "1",
  resourceId: UUID,
  operationId: UUID,
  reservationId: UUID,
  openingManifestId: null,
  openingEntryOrdinal: null,
  backing: "pilot_reservation",
} as PilotPreparedOwnerCapacityView;

describe("Intelligence pilot capacity source", () => {
  it("requires a trusted static SHA256 source pin", () => {
    expect(() => createIntelligencePilotCapacityCollector("not-a-hash")).toThrow(
      "invalid_collector_source_hash",
    );
  });

  it("rejects source evidence requests from nonowners before querying owner tables", async () => {
    await expect(
      readIntelligencePilotCapacityEvidenceInTransaction(
        fakeTx,
        {
          workspaceId: UUID as never,
          role: "member",
          actor: { userId: UUID as never } as never,
        },
        prepared,
      ),
    ).rejects.toThrow("invalid_intelligence_prepared_capacity_scope");
    expect(fakeTx.execute).not.toHaveBeenCalled();
  });

  it("accepts the actual composite-key receipt and returns only its canonical locator", async () => {
    const tx = {
      execute: vi.fn().mockResolvedValue({
        rows: [
          {
            resource_version: "1",
            archived_at: null,
            receipt_state: "committed",
            receipt_input_digest: HASH,
            receipt_resource_id: UUID,
            receipt_outcome: "created",
            receipt_resource_version: "1",
            receipt_current: true,
          },
        ],
      }),
    } as unknown as AppTx;
    const evidence = await readIntelligencePilotCapacityEvidenceInTransaction(
      tx,
      {
        workspaceId: UUID as never,
        role: "owner",
        actor: { userId: UUID as never } as never,
      },
      prepared,
    );

    expect(evidence).toMatchObject({
      resourceId: UUID,
      currentResourceVersion: 1,
      active: true,
    });
    expect(evidence.domainReceiptId).toMatch(/^imr1;/);
    expect(evidence.domainReceiptId).not.toContain(UUID);
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the actual composite-key receipt does not match the prepared digest", async () => {
    const tx = {
      execute: vi.fn().mockResolvedValue({
        rows: [
          {
            resource_version: "1",
            archived_at: null,
            receipt_state: "committed",
            receipt_input_digest: "different-request-digest",
            receipt_resource_id: UUID,
            receipt_outcome: "created",
            receipt_resource_version: "1",
            receipt_current: true,
          },
        ],
      }),
    } as unknown as AppTx;
    await expect(
      readIntelligencePilotCapacityEvidenceInTransaction(
        tx,
        {
          workspaceId: UUID as never,
          role: "owner",
          actor: { userId: UUID as never } as never,
        },
        prepared,
      ),
    ).rejects.toThrow("intelligence_capacity_receipt_mismatch");
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });
});
