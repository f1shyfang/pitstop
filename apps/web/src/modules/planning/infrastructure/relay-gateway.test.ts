import { describe, expect, it, vi } from "vitest";
import { createRelayGateway, RelayGatewayError } from "./relay-gateway";

const config = {
  endpoint: "https://gateway.example.test",
  credential: "server-secret",
  model: "configured-model",
  timeoutMs: 20,
};
function requireGateway(fetcher?: typeof fetch) {
  const gateway = createRelayGateway(config, fetcher);
  if (!gateway) throw new Error("Configured test gateway was unavailable.");
  return gateway;
}

describe("configurable Guido gateway contract", () => {
  it("is unavailable until a configured HTTPS endpoint, credential and model exist", () => {
    expect(createRelayGateway(undefined)).toBeNull();
    expect(() =>
      createRelayGateway({ ...config, endpoint: "http://relay.example.test" }),
    ).toThrow("HTTPS");
  });

  it("sends the stable idempotency key and validates billable completion", async () => {
    const fetcher = vi.fn(
      async (_url: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        expect(headers.get("idempotency-key")).toBe("attempt-key");
        expect(headers.get("authorization")).toBe("Bearer server-secret");
        const body = JSON.parse(String(init?.body));
        expect(body.model).toBe("configured-model");
        return Response.json({
          operationId: "remote-1",
          state: "completed",
          output: { text: "A real adapter result" },
          billableDelivery: { reference: "receipt-1", units: 1 },
        });
      },
    );
    const gateway = requireGateway(fetcher);
    await expect(
      gateway.dispatch({
        requestId: "r1",
        attemptId: "a1",
        kind: "chat",
        input: { messageId: "m1" },
        idempotencyKey: "attempt-key",
      }),
    ).resolves.toMatchObject({
      operationId: "remote-1",
      state: "completed",
      billableDelivery: { units: 1 },
    });
  });

  it("keeps non-success, malformed, and lost responses ambiguous after dispatch", async () => {
    const nonSuccess = requireGateway(
      async () => new Response("no", { status: 502 }),
    );
    await expect(
      nonSuccess.dispatch({
        requestId: "r",
        attemptId: "a",
        kind: "chat",
        input: {},
        idempotencyKey: "k",
      }),
    ).rejects.toMatchObject({ evidence: "unknown", statusCode: 502 });
    const malformed = requireGateway(
      async () => new Response("{", { status: 200 }),
    );
    await expect(
      malformed.dispatch({
        requestId: "r",
        attemptId: "a",
        kind: "chat",
        input: {},
        idempotencyKey: "k",
      }),
    ).rejects.toMatchObject({ evidence: "unknown" });
    const lost = requireGateway(async () => {
      throw new TypeError("socket closed");
    });
    await expect(
      lost.dispatch({
        requestId: "r",
        attemptId: "a",
        kind: "chat",
        input: {},
        idempotencyKey: "k",
      }),
    ).rejects.toBeInstanceOf(RelayGatewayError);
  });
});
