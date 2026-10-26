import { describe, expect, it, vi } from "vitest";
import type {
  CreativeIdentityPort,
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";
import { createGenerationHandlers } from "./generation-handlers";

const workspaceId = "60000000-0000-4000-8000-000000000001";
const actorId = "60000000-0000-4000-8000-000000000002";
const principal: CreativePrincipal = {
  workspaceId,
  actorId,
  permissions: new Set(["read", "write", "generate", "archive"]),
};
const tx = {} as CreativeTransaction;
const requestBody = {
  operation: "image",
  formatKey: "ai",
  modeKey: "ai:image",
  model: "image-v1",
  prompt: "A safe prompt",
  options: {},
  brandRef: { id: workspaceId, version: "9" },
  inspiration: [],
  media: [],
  sets: [],
};

function request(
  headers: Record<string, string> = { "Idempotency-Key": "brand-intent-0001" },
) {
  return new Request(
    `https://app.test/api/workspaces/${workspaceId}/creative/quotes`,
    {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(requestBody),
    },
  );
}

function makeHandler(input: { order: string[]; idempotencyKey?: string }) {
  const identity: CreativeIdentityPort = {
    guardMutation: vi.fn(),
    withWorkspaceRead: vi.fn(async (_request, run) => run(principal, tx)),
    withWorkspaceMutation: vi.fn(async (_request, _required, run) => {
      input.order.push("finalize-tx");
      return run(principal, tx);
    }),
    withWorkspaceSnapshot: vi.fn(async (_request, run) => {
      input.order.push("snapshot-tx");
      return run(principal, tx);
    }),
  };
  const prepared = {
    workspaceId,
    actorId,
    request: requestBody,
    snapshot: {
      operation: "image",
      references: { brand: { schemaVersion: 2 } },
    },
    inputHash: "b".repeat(64),
    capabilityVersion: "cap-v1",
    preparationId: "70000000-0000-4000-8000-000000000001",
    requestHash: "a".repeat(64),
  };
  const service = {
    prepareQuote: vi.fn(async () => prepared),
    issueQuote: vi.fn(async () => {
      input.order.push("billing");
      return {
        prepared,
        billingQuote: {
          quoteId: "bill-1",
          price: { cents: 50 },
          expiresAt: new Date("2027-01-01T00:00:00Z"),
        },
      };
    }),
    persistQuote: vi.fn(async () => {
      input.order.push("quote-finalized");
      return {
        quoteId: "80000000-0000-4000-8000-000000000001",
        price: { cents: 50 },
        expiresAt: "2027-01-01T00:00:00.000Z",
        inputHash: prepared.inputHash,
      };
    }),
    failBrandPreparation: vi.fn(),
  };
  return {
    handler: createGenerationHandlers({ identity, service: service as never }),
    identity,
    service,
  };
}

describe("Brand quote handler", () => {
  it("persists preparation before Billing and finalizes the same quote in a fresh authorized transaction", async () => {
    const order: string[] = [];
    const { handler, service } = makeHandler({ order });
    const response = await handler.POSTQuote(request());
    expect(response.status).toBe(201);
    expect(order).toEqual([
      "snapshot-tx",
      "billing",
      "snapshot-tx",
      "quote-finalized",
    ]);
    expect(service.prepareQuote).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "brand-intent-0001" }),
    );
  });

  it("requires a stable idempotency key for Brand capture before opening a transaction", async () => {
    const order: string[] = [];
    const { handler, identity, service } = makeHandler({ order });
    const response = await handler.POSTQuote(request({}));
    expect(response.status).toBe(400);
    expect(identity.withWorkspaceSnapshot).not.toHaveBeenCalled();
    expect(service.issueQuote).not.toHaveBeenCalled();
  });
});
