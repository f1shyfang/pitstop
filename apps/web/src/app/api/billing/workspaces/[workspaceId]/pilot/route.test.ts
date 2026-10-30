import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ actor: vi.fn(), enroll: vi.fn() }));
vi.mock("@/lib/auth/actor", () => ({ requireActor: mocks.actor }));
vi.mock("@/lib/pilot-storage-composition", () => ({
  getPilotStorageComposition: vi.fn(),
}));
vi.mock("@/modules/billing/presentation/pilot-summary", () => ({
  getPilotSummary: vi.fn(),
}));
vi.mock("@/modules/identity/infrastructure/pilot-enrollment", () => ({
  enrollWorkspaceOwnerInFreePilot: mocks.enroll,
  parsePilotEnrollmentRequest: (value: unknown) => value,
  pilotEnrollmentError: (
    error: { status?: number; code?: string },
    requestId: string,
  ) =>
    Response.json(
      { error: { code: error.code, requestId } },
      { status: error.status ?? 500 },
    ),
}));

import { POST } from "./route";

const workspaceId = "20000000-0000-4000-8000-000000000001";
const operationId = "30000000-0000-4000-8000-000000000001";
function request(headers: Record<string, string> = {}) {
  return new Request(
    `https://slowlane.example/api/billing/workspaces/${workspaceId}/pilot`,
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
describe("pilot enrollment mutation boundary", () => {
  beforeEach(() => {
    vi.stubEnv("APP_ORIGIN", "https://slowlane.example");
    mocks.actor.mockResolvedValue({ userId: "owner" });
    mocks.enroll.mockResolvedValue({ state: "active" });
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
    "rejects unsafe mutation before actor or permanent enrollment %j",
    async (headers, status) => {
      const response = await POST(request(headers), {
        params: Promise.resolve({ workspaceId }),
      });
      expect(response.status).toBe(status);
      expect(mocks.actor).not.toHaveBeenCalled();
      expect(mocks.enroll).not.toHaveBeenCalled();
    },
  );
  it("passes a same-origin JSON mutation to authenticated enrollment", async () => {
    const response = await POST(request(), {
      params: Promise.resolve({ workspaceId }),
    });
    expect(response.status).toBe(200);
    expect(mocks.enroll).toHaveBeenCalledWith(
      { userId: "owner" },
      workspaceId,
      operationId,
    );
  });
});
