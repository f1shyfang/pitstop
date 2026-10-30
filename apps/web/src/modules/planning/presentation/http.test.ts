import { describe, expect, it, vi } from "vitest";
import type { PlanningScope } from "../domain/contracts";
import { createPlanningHttpHandler, type PlanningHttpCommand } from "./http";

const scope: PlanningScope = {
  actorId: "actor-1",
  workspaceId: "workspace-1",
  role: "owner",
  timezone: "UTC",
  capabilities: new Set(["planning.read", "planning.edit", "planning.chat"]),
};

describe("Planning accounts HTTP adapter", () => {
  it("dispatches the allowlisted organic account read with its kind and workspace", async () => {
    const dispatch = vi.fn(async (_command: PlanningHttpCommand) => ({
      data: {
        available: true,
        items: [
          {
            id: "account-1",
            label: "Organic account",
            connected: true,
            usable: true,
            version: "test-source-v2",
          },
        ],
      },
    }));
    const handler = createPlanningHttpHandler({
      guardMutation: vi.fn(),
      resolveScope: vi.fn(async () => scope),
      dispatch,
    });

    const response = await handler(
      new Request(
        "https://app.test/api/planning/accounts?workspaceId=workspace-1&kind=organic",
      ),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        available: true,
        items: [
          {
            id: "account-1",
            label: "Organic account",
            usable: true,
            version: "test-source-v2",
          },
        ],
      },
    });
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "GET",
        segments: ["accounts"],
        scope,
        query: expect.any(URLSearchParams),
      }),
    );
    expect(dispatch.mock.calls[0]?.[0].query.get("kind")).toBe("organic");
  });

  it("does not dispatch unsupported account subroutes", async () => {
    const dispatch = vi.fn();
    const handler = createPlanningHttpHandler({
      guardMutation: vi.fn(),
      resolveScope: vi.fn(async () => scope),
      dispatch,
    });

    const response = await handler(
      new Request(
        "https://app.test/api/planning/accounts/paid?workspaceId=workspace-1",
      ),
    );

    expect(response.status).toBe(404);
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("maps unavailable dependencies to a safe provider-unavailable response", async () => {
    const dispatch = vi.fn(async () => {
      const { PlanningError } = await import("../domain/contracts");
      throw new PlanningError(
        "DEPENDENCY_UNAVAILABLE",
        "Paid account bindings are not available through Planning.",
        503,
      );
    });
    const handler = createPlanningHttpHandler({
      guardMutation: vi.fn(),
      resolveScope: vi.fn(async () => scope),
      dispatch,
    });

    const response = await handler(
      new Request(
        "https://app.test/api/planning/accounts?workspaceId=workspace-1&kind=paid",
      ),
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: {
        code: "PROVIDER_UNAVAILABLE",
        message: "Paid account bindings are not available through Planning.",
      },
    });
  });
});

describe("Planning angle lifecycle HTTP routes", () => {
  it.each([
    {
      method: "PATCH",
      path: "/api/planning/angles/30000000-0000-4000-8000-000000000001?workspaceId=workspace-1",
      body: { expectedVersion: 3, name: "Reframed", description: "New text" },
      segments: ["angles", "30000000-0000-4000-8000-000000000001"],
    },
    {
      method: "PATCH",
      path: "/api/planning/angles/30000000-0000-4000-8000-000000000001?workspaceId=workspace-1",
      body: { expectedVersion: 3, description: "Description only" },
      segments: ["angles", "30000000-0000-4000-8000-000000000001"],
    },
    {
      method: "POST",
      path: "/api/planning/angles/30000000-0000-4000-8000-000000000001/archive?workspaceId=workspace-1",
      body: { expectedVersion: 3 },
      segments: ["angles", "30000000-0000-4000-8000-000000000001", "archive"],
    },
  ])(
    "dispatches $method with the scoped lifecycle command and idempotency key",
    async ({ method, path, body, segments }) => {
      const dispatch = vi.fn(async (_command: PlanningHttpCommand) => ({
        data: { id: "30000000-0000-4000-8000-000000000001", version: 4 },
      }));
      const guardMutation = vi.fn();
      const handler = createPlanningHttpHandler({
        guardMutation,
        resolveScope: vi.fn(async () => scope),
        dispatch,
      });
      const response = await handler(
        new Request(`https://app.test${path}`, {
          method,
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": "40000000-0000-4000-8000-000000000001",
          },
          body: JSON.stringify(body),
        }),
      );

      expect(response.status).toBe(200);
      expect(guardMutation).toHaveBeenCalledOnce();
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({
          method,
          segments,
          body,
          scope,
          idempotencyKey: "40000000-0000-4000-8000-000000000001",
        }),
      );
    },
  );

  it("requires the standard idempotency key before dispatching lifecycle writes", async () => {
    const dispatch = vi.fn();
    const handler = createPlanningHttpHandler({
      guardMutation: vi.fn(),
      resolveScope: vi.fn(async () => scope),
      dispatch,
    });
    const response = await handler(
      new Request(
        "https://app.test/api/planning/angles/30000000-0000-4000-8000-000000000001/archive?workspaceId=workspace-1",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ expectedVersion: 3 }),
        },
      ),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
