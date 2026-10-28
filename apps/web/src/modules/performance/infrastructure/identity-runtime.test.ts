import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import type { PerformanceActorContext } from "../domain/contracts";
import {
  createPerformanceWorkspaceRoute,
  currentPerformanceContext,
  currentPerformanceTransaction,
  performanceIdentityPort,
  runPerformanceHandlerInTransaction,
} from "./identity-runtime";
import { readAnalytics } from "./repository";

const authBoundary = vi.hoisted(() => ({
  actor: { userId: "performance-user" },
  role: "owner" as "owner" | "member",
  requireActor: vi.fn(),
  withWorkspaceMutation: vi.fn(),
}));

vi.mock("@/lib/auth/actor", () => ({
  requireActor: authBoundary.requireActor,
}));

vi.mock("@/lib/auth/workspace", () => ({
  withWorkspaceMutation: authBoundary.withWorkspaceMutation,
}));

vi.mock("./billing-entitlement", () => ({
  performanceBillingEntitlement: vi.fn(),
}));

const transaction = {
  select: vi.fn(() => ({
    from: vi.fn(() => ({
      where: vi.fn(() => ({
        limit: vi.fn(async () => [{ version: 12 }]),
      })),
    })),
  })),
};

const entitlement = async () => ({
  decision: "allowed" as const,
  reason: "included",
  policyVersion: "analytics-policy-v1",
  effectiveAt: "2026-01-01T00:00:00.000Z",
});

function nextWrapped(request: Request): Request {
  // Mirrors Next 16's route-handler proxy receiver behavior for private-slot
  // Request getters while remaining independent of Next's request internals.
  return new Proxy(request, {
    get(target, property) {
      return Reflect.get(target, property, target);
    },
  });
}

function appRequest(
  method: string,
  options: {
    body?: BodyInit;
    signal?: AbortSignal;
    headers?: HeadersInit;
  } = {},
) {
  const headers = new Headers(options.headers);
  headers.set("x-performance-workspace-id", "workspace-spoofed");
  return new Request(
    "https://slowlane.invalid/api/workspaces/workspace-spoofed/performance/summary?from=2026-01-01&to=2026-01-02&cursor=a%2Fb",
    {
      method,
      headers,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.body !== undefined
        ? { body: options.body, duplex: "half" as const }
        : {}),
    } as RequestInit,
  );
}

beforeEach(() => {
  authBoundary.role = "owner";
  authBoundary.requireActor.mockResolvedValue(authBoundary.actor);
  authBoundary.withWorkspaceMutation.mockImplementation(
    async (
      actor: typeof authBoundary.actor,
      workspaceId: string,
      required: "member" | "owner",
      run: (
        tx: typeof transaction,
        workspace: {
          workspaceId: string;
          actor: typeof authBoundary.actor;
          role: "owner" | "member";
        },
      ) => Promise<Response>,
    ) => {
      if (required === "owner" && authBoundary.role !== "owner")
        throw new IdentityError(
          "FORBIDDEN",
          "Workspace owner access required.",
        );
      return run(transaction, {
        workspaceId,
        actor,
        role: authBoundary.role,
      });
    },
  );
  vi.stubEnv("APP_ORIGIN", "https://slowlane.invalid");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Performance Identity transaction binding", () => {
  it("keeps the locked Identity AppTx through handler resolution and repository reads", async () => {
    const transaction = { execute: vi.fn(async () => []) };
    const request = new Request(
      "https://slowlane.invalid/api/workspaces/test/performance/summary",
    );
    const context: PerformanceActorContext = {
      actorId: randomUUID(),
      workspaceId: randomUUID(),
      permissions: new Set(["performance:read", "performance:write"]),
      analyticsEntitled: true,
      entitlementVersion:
        "consumer-contract-approved@2026-01-01T00:00:00.000Z/2026-02-01T00:00:00.000Z",
      membershipVersion: 1,
      transaction: transaction as unknown as AppTx,
    };
    const data = await runPerformanceHandlerInTransaction(
      request,
      transaction as unknown as AppTx,
      context,
      async (scopedRequest) => {
        const resolved = await performanceIdentityPort.resolve(
          scopedRequest,
          "performance:read",
        );
        return Response.json(
          await readAnalytics(resolved, {
            from: new Date("2026-01-01Z"),
            to: new Date("2026-01-02Z"),
          }),
        );
      },
    );
    expect((data as { completeness: string }).completeness).toBe("partial");
    expect(transaction.execute).toHaveBeenCalledTimes(1);
  });

  it("adapts a Next-style proxied GET without private Request slot access", async () => {
    const signal = new AbortController();
    const incoming = nextWrapped(
      appRequest("GET", {
        signal: signal.signal,
        headers: { "x-request-trace": "trace-17" },
      }),
    );

    expect(
      () => new Request(incoming, { headers: new Headers(incoming.headers) }),
    ).toThrow(/private member #state/i);

    let handledRequest: Request | undefined;
    const route = createPerformanceWorkspaceRoute({
      mutation: false,
      entitlement,
      handler: async (request) => {
        handledRequest = request;
        const context = await performanceIdentityPort.resolve(
          request,
          "performance:read",
        );
        expect(context.workspaceId).toBe("workspace-authorized");
        expect(context.transaction).toBe(transaction);
        expect(currentPerformanceTransaction()).toBe(transaction);
        expect(currentPerformanceContext()).toBe(context);
        return Response.json({ ok: true });
      },
    });

    const response = await route(incoming, "workspace-authorized");
    expect(response.status).toBe(200);
    expect(handledRequest?.url).toBe(
      "https://slowlane.invalid/api/workspaces/workspace-spoofed/performance/summary?from=2026-01-01&to=2026-01-02&cursor=a%2Fb",
    );
    expect(handledRequest?.method).toBe("GET");
    expect(handledRequest?.headers.get("x-request-trace")).toBe("trace-17");
    expect(handledRequest?.headers.get("x-performance-workspace-id")).toBe(
      "workspace-authorized",
    );
    expect(handledRequest?.body).toBeNull();
    expect(handledRequest?.signal.aborted).toBe(false);
    signal.abort();
    expect(handledRequest?.signal.aborted).toBe(true);
  });

  it.each(["POST", "PATCH"])(
    "preserves raw %s bytes and same-origin mutation headers",
    async (method) => {
      const raw = '{ "value" : " preserve whitespace\\n\\t" }';
      const incoming = nextWrapped(
        appRequest(method, {
          body: raw,
          headers: {
            origin: "https://slowlane.invalid",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json; charset=utf-8",
          },
        }),
      );
      let observed: {
        body: string;
        contentType: string | null;
        origin: string | null;
        workspaceId: string | null;
      } | null = null;
      const route = createPerformanceWorkspaceRoute({
        mutation: true,
        entitlement,
        handler: async (request) => {
          observed = {
            body: await request.text(),
            contentType: request.headers.get("content-type"),
            origin: request.headers.get("origin"),
            workspaceId: request.headers.get("x-performance-workspace-id"),
          };
          return Response.json({ ok: true });
        },
      });

      const response = await route(incoming, "workspace-authorized");
      expect(response.status).toBe(200);
      expect(observed).toEqual({
        body: raw,
        contentType: "application/json; charset=utf-8",
        origin: "https://slowlane.invalid",
        workspaceId: "workspace-authorized",
      });
      expect(authBoundary.withWorkspaceMutation).toHaveBeenCalledWith(
        authBoundary.actor,
        "workspace-authorized",
        "owner",
        expect.any(Function),
      );
    },
  );

  it("retains the owner-only mutation guard for members", async () => {
    authBoundary.role = "member";
    const handler = vi.fn(async () => Response.json({ ok: true }));
    const route = createPerformanceWorkspaceRoute({
      mutation: true,
      entitlement,
      handler,
    });
    const response = await route(
      nextWrapped(
        appRequest("PATCH", {
          body: "{}",
          headers: {
            origin: "https://slowlane.invalid",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
        }),
      ),
      "workspace-authorized",
    );

    expect(response.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });
});
