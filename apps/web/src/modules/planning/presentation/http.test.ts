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
