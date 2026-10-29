import { describe, expect, it, vi } from "vitest";
import { createHttpSupplierAdapter, supplierFromEnvironment } from "./supplier";

describe("HTTP supplier adapter", () => {
  it("sends a stable idempotency key and validates real provider evidence", async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        operationId: "operation-1",
        status: "accepted",
        externalReference: "supplier-42",
        sourceVersion: "8",
      }),
    );
    const adapter = createHttpSupplierAdapter({
      baseUrl: "https://supplier.example/api/",
      apiKey: "secret",
      fetcher,
    });

    const result = await adapter.submitOrder({
      operationId: "operation-1",
      workspaceOrderId: "order-1",
      offerId: "offer-1",
      offerVersion: 3,
      platform: "tiktok",
      quotedPriceMinor: 1250,
      currency: "USD",
      billingAuthorizationRef: "billing-auth-1",
    });

    expect(result.status).toBe("accepted");
    const [url, init] = fetcher.mock.calls[0] ?? [];
    expect(String(url)).toBe("https://supplier.example/v1/provisioning/orders");
    expect(new Headers(init?.headers).get("idempotency-key")).toBe(
      "operation-1",
    );
    expect(new Headers(init?.headers).get("authorization")).toBe(
      "Bearer secret",
    );
  });

  it("keeps transport uncertainty unknown instead of reporting success", async () => {
    const adapter = createHttpSupplierAdapter({
      baseUrl: "https://supplier.example",
      apiKey: "secret",
      fetcher: vi
        .fn<typeof fetch>()
        .mockRejectedValue(new Error("socket closed")),
    });
    const result = await adapter.lookup({ operationId: "operation-1" });
    expect(result.status).toBe("unknown");
  });

  it("rejects malformed provider success responses", async () => {
    const adapter = createHttpSupplierAdapter({
      baseUrl: "https://supplier.example",
      apiKey: "secret",
      fetcher: vi
        .fn<typeof fetch>()
        .mockResolvedValue(Response.json({ success: true })),
    });
    await expect(
      adapter.lookup({ operationId: "operation-1" }),
    ).rejects.toMatchObject({
      code: "provider_unavailable",
      status: 503,
    });
  });

  it("fails closed when environment configuration is missing", () => {
    expect(() => supplierFromEnvironment({} as NodeJS.ProcessEnv)).toThrowError(
      /No supplier is configured/,
    );
  });
});
