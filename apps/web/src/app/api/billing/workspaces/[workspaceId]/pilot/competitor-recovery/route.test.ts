import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ actor: vi.fn(), recover: vi.fn() }));
vi.mock("@/lib/auth/actor", () => ({ requireActor: mocks.actor }));
vi.mock("@/modules/identity/infrastructure/pilot-recovery", () => ({
  recoverPilotCompetitorCapacity: mocks.recover,
  parsePilotCompetitorRecoveryRequest: (value: unknown) => value,
  pilotCompetitorRecoveryError: (
    error: { status?: number; code?: string },
    requestId: string,
  ) =>
    Response.json(
      { error: { code: error.code, requestId } },
      {
        status: error.status ?? 500,
        headers: { "cache-control": "private, no-store" },
      },
    ),
}));

import { POST } from "./route";

const workspaceId = "20000000-0000-4000-8000-000000000001";
const operationId = "30000000-0000-4000-8000-000000000001";
function request(headers: Record<string, string> = {}) {
  return new Request(
    `https://slowlane.example/api/billing/workspaces/${workspaceId}/pilot/competitor-recovery`,
    {
      method: "POST",
      headers: {
        origin: "https://slowlane.example",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        ...headers,
      },
      body: JSON.stringify({ operationId }),
    },
  );
}

describe("pilot competitor recovery mutation boundary", () => {
  beforeEach(() => {
    vi.stubEnv("APP_ORIGIN", "https://slowlane.example");
    mocks.actor.mockResolvedValue({ userId: "owner" });
    mocks.recover.mockResolvedValue({
      delivery: "accepted",
      receipt: {
        evidenceId: "evidence",
        workspaceId,
        grantId: "grant",
        observedAt: "2026-11-05T00:00:00.000Z",
        activeCompetitors: "2",
        archivedCompetitors: "1",
      },
    });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it.each([
    [{ origin: "https://other.example" }, 403],
    [{ "sec-fetch-site": "same-site" }, 403],
    [{ "content-type": "text/plain" }, 415],
    [{ "content-length": "16385" }, 413],
  ] as const)(
    "rejects unsafe mutations before actor resolution %j",
    async (headers, status) => {
      const response = await POST(request(headers), {
        params: Promise.resolve({ workspaceId }),
      });
      expect(response.status).toBe(status);
      expect(mocks.actor).not.toHaveBeenCalled();
      expect(mocks.recover).not.toHaveBeenCalled();
    },
  );

  it("returns the immutable accepted observation with private no-store headers", async () => {
    const response = await POST(request(), {
      params: Promise.resolve({ workspaceId }),
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({
      data: { delivery: "accepted", receipt: { evidenceId: "evidence" } },
    });
    expect(mocks.recover).toHaveBeenCalledWith(
      { userId: "owner" },
      workspaceId,
      operationId,
    );
  });
});
