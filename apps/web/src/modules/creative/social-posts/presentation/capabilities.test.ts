import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "@/app/api/creative/social-posts/capabilities/route";
import { IdentityError } from "@/lib/api/errors";
import type { Actor } from "@/lib/auth/actor";

import * as capabilities from "./capabilities";

const { user, requireActor, transaction, resolveBinding } = vi.hoisted(() => ({
  user: vi.fn(),
  requireActor: vi.fn(),
  transaction: vi.fn(),
  resolveBinding: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: await user() }),
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor }));
vi.mock("@/lib/db", () => ({ getDb: () => ({ transaction }) }));
vi.mock("@/modules/identity/application/social-access", () => ({
  socialIdentity: { authorize: resolveBinding },
}));

const workspaceId = "20000000-0000-4000-8000-000000000001";
const datasetWorkspaceId = "20000000-0000-4000-8000-000000000002";
const actor = { userId: "actor", clerkUserId: "user" } as Actor;
const url = "https://app.test/api/creative/social-posts/capabilities";
const request = new Request(`${url}?workspaceId=${workspaceId}`);
const tx = { execute: vi.fn(), select: vi.fn() };
const owners = [
  "brand_confirmed_purposes",
  "creative_text_runner",
  "billing_social_actions",
] as const;

function ready() {
  const both = async () => ["rag", "brand_only"] as const;
  const ports = {
    brand_confirmed_purposes: vi.fn(both),
    creative_text_runner: vi.fn(both),
    billing_social_actions: vi.fn(both),
    canRetrieve: vi.fn(async () => true),
  };
  return {
    ports,
    get: capabilities.createSocialCapabilities(user, () => ports),
  };
}

async function expectUnavailable(
  response: Response,
  missing: readonly string[],
) {
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.json()).toEqual({
    available: false,
    code: "FOUNDATION_UNAVAILABLE",
    modes: [],
    missing,
  });
}

describe("social-post production composition gate", () => {
  beforeEach(() => {
    user.mockResolvedValue(actor.clerkUserId);
    requireActor.mockResolvedValue(actor);
    transaction.mockImplementation((run) => run(tx));
    resolveBinding.mockImplementation(async (_tx, _scope, permission) => ({
      workspaceId,
      datasetWorkspaceId,
      actor,
      permission,
      bindingVersion: 1,
      membershipVersion: 1,
    }));
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.unstubAllEnvs();
  });

  it("rejects an unauthenticated request before looking up a workspace", async () => {
    user.mockResolvedValue(null);
    const response = await GET(new Request(url));
    expect(response.status).toBe(401);
    expect((await response.json()).error.code).toBe("UNAUTHENTICATED");
    expect(transaction).not.toHaveBeenCalled();
  });

  it("does not leak authentication failures", async () => {
    user.mockRejectedValue(new Error("private credential"));
    await expectUnavailable(await GET(request), []);
  });

  it("retains validation and Identity errors before invoking any probe", async () => {
    const { get, ports } = ready();
    expect((await get(new Request(url))).status).toBe(400);
    expect((await get(new Request(`${url}?workspaceId=invalid`))).status).toBe(
      400,
    );
    expect(transaction).not.toHaveBeenCalled();
    resolveBinding.mockRejectedValue(
      new IdentityError("NOT_FOUND", "Not found."),
    );
    expect((await get(request)).status).toBe(404);
    expect(resolveBinding).toHaveBeenCalledWith(
      tx,
      { actor, workspaceId },
      "generate",
    );
    for (const owner of owners) expect(ports[owner]).not.toHaveBeenCalled();
  });

  it("refuses an actor change or mismatched workspace before probing", async () => {
    const { get, ports } = ready();
    user.mockResolvedValueOnce("another-session-user");
    expect((await get(request)).status).toBe(401);
    expect(resolveBinding).not.toHaveBeenCalled();
    resolveBinding.mockResolvedValueOnce({
      actor,
      permission: "generate",
      workspaceId: datasetWorkspaceId,
      datasetWorkspaceId,
    });
    await expectUnavailable(await get(request), ["identity_workspace_bridge"]);
    for (const owner of owners) expect(ports[owner]).not.toHaveBeenCalled();
  });

  it("requires preview access before advertising paid preparation", async () => {
    const { get, ports } = ready();
    resolveBinding
      .mockResolvedValueOnce({
        actor,
        workspaceId,
        datasetWorkspaceId,
        permission: "generate",
      })
      .mockRejectedValueOnce(new IdentityError("FORBIDDEN", "No read grant."));
    expect((await get(request)).status).toBe(403);
    expect(resolveBinding).toHaveBeenLastCalledWith(
      tx,
      { actor, workspaceId },
      "read",
    );
    for (const owner of owners) expect(ports[owner]).not.toHaveBeenCalled();
  });

  it("rejects missing selection even with a valid Identity binding", async () => {
    await expectUnavailable(
      await capabilities.createSocialCapabilities(
        user,
        async () => null,
      )(request),
      ["brand_confirmed_purposes"],
    );
    expect(resolveBinding).toHaveBeenCalledWith(
      tx,
      { actor, workspaceId },
      "generate",
    );
  });

  it.each(owners)("fails closed when %s is missing", async (owner) => {
    const { ports } = ready();
    const get = capabilities.createSocialCapabilities(user, () => ({
      ...ports,
      [owner]: undefined,
    }));
    await expectUnavailable(await get(request), [owner]);
    expect(ports.canRetrieve).not.toHaveBeenCalled();
  });

  it.each(owners)(
    "rejects empty support and sanitizes failures from %s",
    async (owner) => {
      const { ports } = ready();
      const empty = capabilities.createSocialCapabilities(user, () => ({
        ...ports,
        [owner]: async () => [],
      }));
      await expectUnavailable(await empty(request), [owner]);
      ports[owner].mockRejectedValue(new Error("private provider details"));
      const failed = capabilities.createSocialCapabilities(user, () => ports);
      await expectUnavailable(await failed(request), [owner]);
    },
  );

  it("intersects modes in the authorized transaction and cannot upgrade a workspace from request flags", async () => {
    const { ports } = ready();
    const get = capabilities.createSocialCapabilities(user, () => ({
      ...ports,
      billing_social_actions: async () => ["brand_only"],
    }));
    const response = await get(
      new Request(`${request.url}&mode=rag&available=true`),
    );
    expect(await response.json()).toEqual({
      available: true,
      modes: ["brand_only"],
    });
    expect(ports.creative_text_runner).toHaveBeenCalledWith(tx, {
      actor,
      workspaceId,
    });
    expect(ports.canRetrieve).not.toHaveBeenCalled();
  });

  it("withholds rag without Dataset rights and rejects disjoint support", async () => {
    const { ports, get } = ready();
    ports.canRetrieve.mockResolvedValue(false);
    expect(await (await get(request)).json()).toEqual({
      available: true,
      modes: ["brand_only"],
    });
    const ragOnly = capabilities.createSocialCapabilities(user, () => ({
      ...ports,
      brand_confirmed_purposes: async () => ["rag"],
    }));
    await expectUnavailable(await ragOnly(request), []);
    const disjoint = capabilities.createSocialCapabilities(user, () => ({
      ...ports,
      brand_confirmed_purposes: async () => ["rag"],
      creative_text_runner: async () => ["brand_only"],
    }));
    await expectUnavailable(await disjoint(request), []);
    ports.canRetrieve.mockRejectedValue(new Error("private dataset details"));
    await expectUnavailable(await get(request), []);
  });

  it("rejects unknown modes and a revoked grant on the next request", async () => {
    const { get, ports } = ready();
    ports.creative_text_runner.mockResolvedValueOnce(["future"] as never);
    await expectUnavailable(await get(request), ["creative_text_runner"]);
    expect((await get(request)).status).toBe(200);
    resolveBinding.mockRejectedValueOnce(
      new IdentityError("FORBIDDEN", "Revoked"),
    );
    expect((await get(request)).status).toBe(403);
  });
  it("returns a private read-only intersection with only generate and read", async () => {
    const fetch = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("unexpected network"));
    const { get } = ready();
    const response = await get(request);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      available: true,
      modes: ["brand_only", "rag"],
    });
    expect(resolveBinding.mock.calls.map((call) => call[2])).toEqual([
      "generate",
      "read",
    ]);
    expect(fetch).not.toHaveBeenCalled();
    expect(tx.execute).not.toHaveBeenCalled();
  });
  it.each([
    { permission: "write" },
    { bindingVersion: 2 },
    { membershipVersion: 2 },
    { datasetWorkspaceId: workspaceId },
    { workspaceId: datasetWorkspaceId },
    { actor: { ...actor, userId: "other" } },
  ])("does not combine unrelated grants %o", async (change) => {
    const { get, ports } = ready();
    const access = {
      actor,
      workspaceId,
      datasetWorkspaceId,
      bindingVersion: 1,
      membershipVersion: 1,
    };
    resolveBinding
      .mockResolvedValueOnce({ ...access, permission: "generate" })
      .mockResolvedValueOnce({ ...access, permission: "read", ...change });
    await expectUnavailable(await get(request), ["identity_workspace_bridge"]);
    for (const owner of owners) expect(ports[owner]).not.toHaveBeenCalled();
  });
});
