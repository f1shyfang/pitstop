import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { PilotPersistenceError } from "@/modules/billing/infrastructure/pilot-repository";

const { createWorkspace, requireActor } = vi.hoisted(() => ({
  createWorkspace: vi.fn(),
  requireActor: vi.fn(),
}));
const originalAppOrigin = process.env.APP_ORIGIN;

vi.mock("@/modules/identity/application/core", () => ({
  createWorkspace,
  listWorkspaces: vi.fn(),
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor }));

import { POST } from "./route";

describe("POST /api/identity/workspaces", () => {
  afterAll(() => {
    if (originalAppOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = originalAppOrigin;
  });

  beforeEach(() => {
    process.env.APP_ORIGIN = "http://localhost:3000";
    requireActor.mockResolvedValue({
      userId: "10000000-0000-4000-8000-000000000001",
      clerkUserId: "user_test",
      sessionId: "session_test",
    });
    createWorkspace.mockReset();
  });

  it("maps pilot persistence unavailability to a retryable no-store 503", async () => {
    createWorkspace.mockRejectedValue(
      new PilotPersistenceError(
        "PILOT_BASELINE_UNAVAILABLE",
        "private persistence detail",
      ),
    );
    const response = await POST(
      new Request("http://localhost/api/identity/workspaces", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "Retry safely",
          operationId: crypto.randomUUID(),
        }),
      }),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-request-id")).toBeTruthy();
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "PROVIDER_UNAVAILABLE",
        message: "Pilot storage is unavailable.",
      },
    });
    expect(createWorkspace).toHaveBeenCalledOnce();
  });

  it("preserves Identity conflict semantics for exhausted workspace slots", async () => {
    createWorkspace.mockRejectedValue(
      new IdentityError(
        "CONFLICT",
        "This actor has used both free pilot workspace slots.",
      ),
    );
    const response = await POST(
      new Request("http://localhost/api/identity/workspaces", {
        method: "POST",
        headers: {
          origin: "http://localhost:3000",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          name: "No third workspace",
          operationId: crypto.randomUUID(),
        }),
      }),
    );
    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: "CONFLICT",
        message: "This actor has used both free pilot workspace slots.",
      },
    });
  });
});
