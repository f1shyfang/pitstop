import { describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import {
  BillingError,
  type BillingErrorCode,
} from "@/modules/billing/domain/contracts";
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
  it.each([
    ["INSUFFICIENT_CREDITS", 409],
    ["ENTITLEMENT_DENIED", 409],
    ["CONFIGURATION_UNAVAILABLE", 503],
    ["RECONCILIATION_PENDING", 409],
    ["IDEMPOTENCY_CONFLICT", 409],
    ["INVALID_INPUT", 400],
    ["FORBIDDEN", 403],
    ["UNAUTHENTICATED", 401],
  ] as const)(
    "preserves Billing %s at both quote and approval boundaries",
    async (code: BillingErrorCode, status) => {
      const { handler, service, identity } = makeHandler({ order: [] });
      const failure = new BillingError(code, "Actionable billing reason");
      service.issueQuote.mockRejectedValueOnce(failure);
      const quoted = await handler.POSTQuote(request());
      expect(quoted.status).toBe(status);
      expect((await quoted.json()).error).toMatchObject({
        code,
        message: failure.message,
      });
      expect(service.persistQuote).not.toHaveBeenCalled();
      const approve = vi.fn().mockRejectedValueOnce(failure);
      const approvalHandler = createGenerationHandlers({
        identity,
        service: { ...service, approve } as never,
      });
      const approved = await approvalHandler.POSTJob(
        new Request(
          `https://app.test/api/workspaces/${workspaceId}/creative/jobs`,
          {
            method: "POST",
            headers: { "Idempotency-Key": "billing-denial-approval" },
            body: JSON.stringify({
              quoteId: "80000000-0000-4000-8000-000000000001",
              approved: true,
            }),
          },
        ),
      );
      expect(approve).toHaveBeenCalledOnce();
      expect(approved.status).toBe(status);
      expect((await approved.json()).error).toMatchObject({
        code,
        message: failure.message,
      });
    },
  );
  it("persists preparation before Billing and finalizes the same quote in a fresh authorized transaction", async () => {
    const order: string[] = [];
    const { handler, service } = makeHandler({ order });
    const response = await handler.POSTQuote(request());
    expect(response.status).toBe(201);
    expect(order).toEqual([
      "snapshot-tx",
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

  it("issues a retry quote inside a fresh member transaction after rechecking the failed job", async () => {
    const txs: CreativeTransaction[] = [];
    const identity: CreativeIdentityPort = {
      guardMutation: vi.fn(),
      withWorkspaceRead: vi.fn(async (_request, run) => {
        const fresh = {
          sequence: txs.length + 1,
        } as unknown as CreativeTransaction;
        txs.push(fresh);
        return run(principal, fresh);
      }),
      withWorkspaceMutation: vi.fn(async (_request, _required, run) =>
        run(principal, {
          sequence: txs.length + 1,
        } as unknown as CreativeTransaction),
      ),
      withWorkspaceSnapshot: vi.fn(async (_request, run) => {
        const fresh = {
          sequence: txs.length + 1,
        } as unknown as CreativeTransaction;
        txs.push(fresh);
        return run(principal, fresh);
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
      inputHash: "c".repeat(64),
      capabilityVersion: "cap-v2",
      preparationId: "70000000-0000-4000-8000-000000000002",
      preparationKey: "brand-retry-key-0001",
      requestHash: "d".repeat(64),
    };
    const service = {
      getJob: vi.fn(async () => ({
        id: "70000000-0000-4000-8000-000000000003",
        executionState: "failed_definitive",
        settlementState: "released",
      })),
      prepareQuote: vi.fn(async () => prepared),
      issueQuote: vi.fn(
        async (_prepared: typeof prepared, tx: CreativeTransaction) => ({
          prepared,
          billingQuote: {
            quoteId: "bill-retry-1",
            price: { units: "catalog-configured" },
            expiresAt: new Date("2027-01-01T00:00:00Z"),
          },
          tx,
        }),
      ),
      persistQuote: vi.fn(async () => ({
        quoteId: "80000000-0000-4000-8000-000000000002",
        price: { units: "catalog-configured" },
        expiresAt: "2027-01-01T00:00:00.000Z",
        inputHash: prepared.inputHash,
      })),
      failBrandPreparation: vi.fn(),
    };
    const handler = createGenerationHandlers({
      identity,
      service: service as never,
    });
    const retryRequest = new Request(
      `https://app.test/api/workspaces/${workspaceId}/creative/jobs/70000000-0000-4000-8000-000000000003/retry`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "brand-retry-key-0001",
        },
        body: JSON.stringify(requestBody),
      },
    );
    const response = await handler.POSTRetryJob(retryRequest, {
      params: Promise.resolve({
        jobId: "70000000-0000-4000-8000-000000000003",
      }),
    });
    expect(response.status).toBe(201);
    expect(txs).toHaveLength(3);
    expect(service.issueQuote).toHaveBeenCalledWith(prepared, txs[1]);
    expect(service.persistQuote).toHaveBeenCalledWith(
      txs[2],
      expect.objectContaining({ prepared }),
    );
  });
});

it.each(["missing", "empty"])(
  "retains the exact disabled catalog when discovery is %s",
  async (kind) => {
    const { handler, service, identity } = makeHandler({ order: [] });
    const selected =
      kind === "missing"
        ? handler
        : createGenerationHandlers({
            identity,
            service: { ...service, listCapabilities: async () => [] } as never,
          });
    const response = await selected.GETCapabilities(
      new Request(
        "https://app.test/api/workspaces/" +
          workspaceId +
          "/creative/capabilities",
      ),
    );
    expect(response.status).toBe(200);
    expect(identity.withWorkspaceRead).toHaveBeenCalledTimes(1);
    const items = (await response.json()).data.capabilities;
    expect(items).toHaveLength(46);
    expect(
      items
        .filter((entry: { formatKey: string }) => entry.formatKey === "ai")
        .map((entry: { modeKey: string }) => entry.modeKey),
    ).toEqual(["ai:image", "ai:video"]);
    expect(items).toContainEqual(
      expect.objectContaining({ formatKey: "wall-of-text", modeKey: "image" }),
    );
    for (const entry of items)
      expect(entry).toMatchObject({
        available: false,
        models: [],
        options: [],
        reason: expect.any(String),
      });
    expect(service.issueQuote).not.toHaveBeenCalled();
  },
);

describe("read-only reviewed Brand input handler", () => {
  it("uses current authorized snapshot scope and never quote/approval mutation paths", async () => {
    const { identity, service } = makeHandler({ order: [] });
    const result = {
      eligible: true,
      requirement: { kind: "brand_image" },
      image: { assetId: workspaceId, version: "1" },
    };
    const reviewBrandInput = vi.fn(async () => result);
    const handler = createGenerationHandlers({
      identity,
      service: { ...service, reviewBrandInput } as never,
    });
    const response = await handler.GETBrandReference(
      new Request(
        `https://app.test/api/workspaces/${workspaceId}/creative/brand-reference?model=openai-brand-image`,
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect((await response.json()).data).toEqual(result);
    expect(reviewBrandInput).toHaveBeenCalledWith({
      tx,
      workspaceId,
      actorId,
      model: "openai-brand-image",
    });
    expect(identity.withWorkspaceSnapshot).toHaveBeenCalledOnce();
    expect(identity.guardMutation).not.toHaveBeenCalled();
    expect(identity.withWorkspaceMutation).not.toHaveBeenCalled();
    expect(service.prepareQuote).not.toHaveBeenCalled();
    expect(service.issueQuote).not.toHaveBeenCalled();
  });
  it.each([
    "",
    "?model=",
    "?model=one&model=two",
    "?model=one&workspaceId=foreign",
    "?model=one&modeKey=video",
  ])("rejects malformed read query after authentication: %s", async (query) => {
    const { identity, service } = makeHandler({ order: [] });
    const reviewBrandInput = vi.fn();
    const handler = createGenerationHandlers({
      identity,
      service: { ...service, reviewBrandInput } as never,
    });
    const response = await handler.GETBrandReference(
      new Request(
        `https://app.test/api/workspaces/${workspaceId}/creative/brand-reference${query}`,
      ),
    );
    expect(response.status).toBe(400);
    expect(identity.withWorkspaceSnapshot).toHaveBeenCalledOnce();
    expect(reviewBrandInput).not.toHaveBeenCalled();
  });
});

describe("Brand input review authority and strict commands", () => {
  it.each([
    ["UNAUTHENTICATED", 401],
    ["FORBIDDEN", 403],
    ["NOT_FOUND", 404],
  ] as const)(
    "preserves current Identity denial %s without private read",
    async (code, status) => {
      const { identity, service } = makeHandler({ order: [] });
      const reviewBrandInput = vi.fn();
      const handler = createGenerationHandlers({
        identity: {
          ...identity,
          withWorkspaceSnapshot: async () => {
            throw new IdentityError(code, "Access unavailable");
          },
        },
        service: { ...service, reviewBrandInput } as never,
      });
      const response = await handler.GETBrandReference(
        new Request(
          `https://app.test/api/workspaces/${workspaceId}/creative/brand-reference?model=one`,
        ),
      );
      expect(response.status).toBe(status);
      expect(reviewBrandInput).not.toHaveBeenCalled();
    },
  );
  it("requires snapshot support after ordinary authorization rather than weakening read isolation", async () => {
    const { identity, service } = makeHandler({ order: [] });
    const reviewBrandInput = vi.fn();
    const handler = createGenerationHandlers({
      identity: { ...identity, withWorkspaceSnapshot: undefined },
      service: { ...service, reviewBrandInput } as never,
    });
    const response = await handler.GETBrandReference(
      new Request(
        `https://app.test/api/workspaces/${workspaceId}/creative/brand-reference?model=one`,
      ),
    );
    expect(response.status).toBe(503);
    expect(identity.withWorkspaceRead).toHaveBeenCalledOnce();
    expect(reviewBrandInput).not.toHaveBeenCalled();
  });
  it("does not expose a dependency exception as an empty eligible review", async () => {
    const { identity, service } = makeHandler({ order: [] });
    const handler = createGenerationHandlers({
      identity,
      service: {
        ...service,
        reviewBrandInput: vi.fn(async () => {
          throw Error("private database diagnostic");
        }),
      } as never,
    });
    const response = await handler.GETBrandReference(
      new Request(
        `https://app.test/api/workspaces/${workspaceId}/creative/brand-reference?model=one`,
      ),
    );
    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toMatch(
      /private database|eligible/,
    );
  });
  it.each([null, "", "A".repeat(64), "x".repeat(64), "f".repeat(63)])(
    "rejects malformed reviewed hash %s before preparation",
    async (contentHash) => {
      const { handler, service } = makeHandler({ order: [] });
      const response = await handler.POSTQuote(
        new Request(
          `https://app.test/api/workspaces/${workspaceId}/creative/quotes`,
          {
            method: "POST",
            headers: { "Idempotency-Key": "reviewed-malformed-key" },
            body: JSON.stringify({
              ...requestBody,
              brandRef: { ...requestBody.brandRef, contentHash },
            }),
          },
        ),
      );
      expect(response.status).toBe(400);
      expect(service.prepareQuote).not.toHaveBeenCalled();
    },
  );
});

it.each(["missing", "empty", "discovered"])(
  "advertises the strict draft protocol with %s producer discovery without enabling rendering",
  async (kind) => {
    const { handler, service, identity } = makeHandler({ order: [] });
    const discovered = {
      formatKey: "slideshow",
      modeKey: "slideshow",
      available: false,
      reason: "Rendering unavailable",
      models: [],
      options: [],
    };
    const selected =
      kind === "missing"
        ? handler
        : createGenerationHandlers({
            identity,
            service: {
              ...service,
              listCapabilities: async () =>
                kind === "empty"
                  ? []
                  : [
                      discovered,
                      {
                        ...discovered,
                        formatKey: "wall-of-text",
                        modeKey: "image",
                      },
                    ],
            } as never,
          });
    const response = await selected.GETCapabilities(
      new Request(
        `https://app.test/api/workspaces/${workspaceId}/creative/capabilities`,
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const rows = (await response.json()).data.capabilities;
    expect(
      rows.find((row: { formatKey: string }) => row.formatKey === "slideshow"),
    ).toMatchObject({
      available: false,
      models: [],
      options: [],
      draftInput: {
        slideComposition: { version: 1, maxSlides: 50, maxTextLength: 5000 },
      },
    });
    if (kind === "discovered") expect(rows[0]).toMatchObject(discovered);
    expect(
      rows.find(
        (row: { formatKey: string }) => row.formatKey === "wall-of-text",
      ),
    ).toMatchObject({
      available: false,
      models: [],
      options: [],
      draftInput: {
        staticTextComposition: {
          version: 1,
          maxTextLength: 10000,
          textStyles: [
            "tiktok_classic",
            "bold_impact",
            "snapchat",
            "white_box",
            "yellow_pop",
            "clean_karaoke",
            "script_playful",
          ],
        },
      },
    });
    expect(service.prepareQuote).not.toHaveBeenCalled();
    expect(service.issueQuote).not.toHaveBeenCalled();
    expect(service.persistQuote).not.toHaveBeenCalled();
  },
);
