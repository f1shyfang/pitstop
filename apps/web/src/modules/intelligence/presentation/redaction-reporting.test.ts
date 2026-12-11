import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { Receipt } from "../application/idempotency";
import {
  createIntelligenceHandlers,
  type IntelligenceRuntime,
} from "./handlers";

it("reports committed local scrub and recomputes pending destinations on the same-key replay", async () => {
  const workspaceId = randomUUID(),
    actorId = randomUUID(),
    evidenceId = randomUUID();
  let receipt: Receipt | null = null;
  let destinations = ["planning"];
  const tx = {};
  const scrubEvidence = vi.fn(async () => ({ version: 2 }));
  const pendingEvidenceInvalidationDestinations = vi.fn(
    async (actualTx, ws, id) => {
      expect(actualTx).toBe(tx);
      expect([ws, id]).toEqual([workspaceId, evidenceId]);
      return destinations;
    },
  );
  const repository = {
    lockReceiptScope: vi.fn(),
    findReceipt: async () => receipt,
    saveReceipt: async (_tx: unknown, value: Receipt) => {
      receipt = value;
    },
    saveReceiptSources: vi.fn(),
    scrubEvidence,
    pendingEvidenceInvalidationDestinations,
  };
  const handlers = createIntelligenceHandlers({
    repository,
    idempotencySecret: "controlled-redaction-reporting-secret".padEnd(40, "x"),
    guardMutation: vi.fn(),
    requireActor: async () => ({
      userId: actorId,
      clerkUserId: "controlled",
      sessionId: "controlled",
    }),
    withWorkspace: async (
      _actor: unknown,
      _ws: unknown,
      _role: unknown,
      work: (...args: unknown[]) => unknown,
    ) => work({ workspaceId }, tx),
    appendAudit: vi.fn(),
  } as unknown as IntelligenceRuntime);
  const request = () =>
    new Request("https://local.test/evidence", {
      method: "DELETE",
      headers: {
        "content-type": "application/json",
        "idempotency-key": "controlled-redaction-key",
      },
      body: JSON.stringify({ expectedVersion: 1 }),
    });
  const first = await handlers.evidence(request(), workspaceId, evidenceId);
  expect(first.status).toBe(200);
  expect((await first.json()).data).toMatchObject({
    id: evidenceId,
    redacted: true,
    localComplete: true,
    pendingDestinations: ["planning"],
  });
  destinations = [];
  const replay = await handlers.evidence(request(), workspaceId, evidenceId);
  expect(replay.status).toBe(200);
  expect((await replay.json()).data).toMatchObject({
    id: evidenceId,
    redacted: true,
    localComplete: true,
    pendingDestinations: [],
  });
  expect(scrubEvidence).toHaveBeenCalledOnce();
  expect(pendingEvidenceInvalidationDestinations).toHaveBeenCalledTimes(2);
});
