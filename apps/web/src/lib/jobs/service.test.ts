import { afterEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import {
  assertServiceCapability,
  assertServiceWorkspaceSettlementContext,
  requireServiceCapability,
  requireServiceWorkspaceInTransaction,
  requireServiceWorkspaceSettlementInTransaction,
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "./service";

const priorToken = process.env.INTERNAL_JOB_TOKEN,
  priorScopes = process.env.INTERNAL_JOB_SCOPES;
const validToken = "synthetic-test-token-0123456789abcdef";
const settlementLocator = {
  workspaceId: "10000000-0000-4000-8000-000000000001",
  initiatorUserId: "20000000-0000-4000-8000-000000000002",
  operationId: "30000000-0000-4000-8000-000000000003",
  requestId: "40000000-0000-4000-8000-000000000004",
  attemptId: "50000000-0000-4000-8000-000000000005",
  outboxId: "60000000-0000-4000-8000-000000000006",
} as const;
afterEach(() => {
  if (priorToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
  else process.env.INTERNAL_JOB_TOKEN = priorToken;
  if (priorScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
  else process.env.INTERNAL_JOB_SCOPES = priorScopes;
});
describe("purpose-scoped service capabilities", () => {
  it("issues a capability only for an authenticated enabled purpose", () => {
    process.env.INTERNAL_JOB_TOKEN = validToken;
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const request = new Request("https://app.test/api/internal", {
      headers: { authorization: `Bearer ${validToken}` },
    });
    expect(requireServiceCapability(request, "identity.jobs.run").purpose).toBe(
      "identity.jobs.run",
    );
    expect(() =>
      requireServiceCapability(
        new Request("https://app.test/api/internal"),
        "identity.jobs.run",
      ),
    ).toThrowError(IdentityError);
    expect(() =>
      requireServiceCapability(request, "billing.jobs.run"),
    ).toThrowError(IdentityError);
    expect(() =>
      requireServiceCapability(
        new Request("https://app.test/api/internal", {
          headers: { authorization: validToken },
        }),
        "identity.jobs.run",
      ),
    ).toThrowError(IdentityError);
    process.env.INTERNAL_JOB_TOKEN = "short";
    expect(() =>
      requireServiceCapability(request, "identity.jobs.run"),
    ).toThrowError(IdentityError);
  });
  it("locks the workspace first and derives role from current transaction rows", async () => {
    process.env.INTERNAL_JOB_TOKEN = validToken;
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const capability = serviceCapabilityForCli("identity.jobs.run");
    const events: string[] = [];
    const rows = [
      [{ ownerUserId: "owner-current" }],
      [{ userId: "owner-current" }],
    ];
    let selectIndex = 0;
    const tx = {
      execute: vi.fn(async () => {
        events.push("workspace-lock");
      }),
      select: vi.fn(() => {
        const index = selectIndex++;
        return {
          from: () => ({
            where: () => ({
              limit: async () => {
                events.push(index === 0 ? "workspace-read" : "membership-read");
                return rows[index];
              },
            }),
          }),
        };
      }),
    };

    const context = await requireServiceWorkspaceInTransaction(
      tx as never,
      capability,
      { workspaceId: "workspace-id", initiatorUserId: "owner-current" },
      "owner",
    );
    expect(events).toEqual([
      "workspace-lock",
      "workspace-read",
      "membership-read",
    ]);
    expect(context.role).toBe("owner");
    expect(context.service).toBe(capability);
  });

  it("permits trusted CLI construction and rejects structural forgery before database access", async () => {
    process.env.INTERNAL_JOB_TOKEN = validToken;
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const genuine = serviceCapabilityForCli("identity.jobs.run");
    expect(genuine.purpose).toBe("identity.jobs.run");
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run,billing.jobs.run";
    expect(() =>
      assertServiceCapability(genuine, "billing.jobs.run"),
    ).toThrowError(IdentityError);
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    const forged = { purpose: "identity.jobs.run" } as Parameters<
      typeof withServiceWorkspaceMutation
    >[0];
    expect(() =>
      withServiceWorkspaceMutation(
        forged,
        { workspaceId: "x", initiatorUserId: "y" },
        "owner",
        async () => undefined,
      ),
    ).toThrowError(IdentityError);
    const execute = vi.fn();
    const tx = { execute } as never;
    await expect(
      requireServiceWorkspaceInTransaction(
        tx,
        forged,
        { workspaceId: "x", initiatorUserId: "y" },
        "owner",
      ),
    ).rejects.toThrowError(IdentityError);
    expect(execute).not.toHaveBeenCalled();
  });

  it("issues a distinct existing-effect context under the planning purpose without checking membership", async () => {
    process.env.INTERNAL_JOB_TOKEN = validToken;
    process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
    const capability = serviceCapabilityForCli("planning.jobs.run");
    const events: string[] = [];
    const tx = {
      execute: vi.fn(async () => {
        events.push("workspace-lock");
      }),
      select: vi.fn(() => ({
        from: () => ({
          where: () => ({
            limit: async () => {
              events.push("workspace-read");
              return [{ id: settlementLocator.workspaceId }];
            },
          }),
        }),
      })),
    };

    const mutableLocator = { ...settlementLocator };
    const context = await requireServiceWorkspaceSettlementInTransaction(
      tx as never,
      capability,
      mutableLocator,
    );
    mutableLocator.operationId = "30000000-0000-4000-8000-000000000099";

    expect(events).toEqual(["workspace-lock", "workspace-read"]);
    expect(context).toMatchObject({
      authority: "planning-existing-effect-settlement-v1",
      ...settlementLocator,
      service: capability,
    });
    expect(Object.isFrozen(context)).toBe(true);
    expect("role" in context).toBe(false);
    expect(tx.select).toHaveBeenCalledTimes(1);
    assertServiceWorkspaceSettlementContext(
      tx as never,
      context,
      settlementLocator,
    );
  });

  it("rejects copied, cross-transaction, altered, malformed, and wrong-purpose settlement contexts", async () => {
    process.env.INTERNAL_JOB_TOKEN = validToken;
    process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run,identity.jobs.run";
    const capability = serviceCapabilityForCli("planning.jobs.run");
    const tx = {
      execute: vi.fn(async () => undefined),
      select: vi.fn(() => ({
        from: () => ({
          where: () => ({
            limit: async () => [{ id: settlementLocator.workspaceId }],
          }),
        }),
      })),
    };
    const noDbTx = { execute: vi.fn(), select: vi.fn() };
    const context = await requireServiceWorkspaceSettlementInTransaction(
      tx as never,
      capability,
      settlementLocator,
    );

    expect(() =>
      assertServiceWorkspaceSettlementContext(
        { ...tx } as never,
        context,
        settlementLocator,
      ),
    ).toThrowError(IdentityError);
    expect(() =>
      assertServiceWorkspaceSettlementContext(
        tx as never,
        { ...context } as never,
        settlementLocator,
      ),
    ).toThrowError(IdentityError);
    expect(() =>
      assertServiceWorkspaceSettlementContext(
        tx as never,
        {
          authority: "planning-existing-effect-settlement-v1",
          ...settlementLocator,
          service: capability,
        } as never,
        settlementLocator,
      ),
    ).toThrowError(IdentityError);
    expect(() =>
      assertServiceWorkspaceSettlementContext(tx as never, context, {
        ...settlementLocator,
        operationId: "30000000-0000-4000-8000-000000000099",
      }),
    ).toThrowError(IdentityError);
    await expect(
      requireServiceWorkspaceSettlementInTransaction(
        noDbTx as never,
        capability,
        {
          ...settlementLocator,
          outboxId: "not-a-uuid",
        },
      ),
    ).rejects.toThrowError(IdentityError);
    await expect(
      requireServiceWorkspaceSettlementInTransaction(
        noDbTx as never,
        { purpose: "planning.jobs.run" } as never,
        settlementLocator,
      ),
    ).rejects.toThrowError(IdentityError);
    const identityCapability = serviceCapabilityForCli("identity.jobs.run");
    await expect(
      requireServiceWorkspaceSettlementInTransaction(
        noDbTx as never,
        identityCapability,
        settlementLocator,
      ),
    ).rejects.toThrowError(IdentityError);
    expect(noDbTx.execute).not.toHaveBeenCalled();
    expect(noDbTx.select).not.toHaveBeenCalled();
    process.env.INTERNAL_JOB_SCOPES = "identity.jobs.run";
    expect(() =>
      assertServiceWorkspaceSettlementContext(
        tx as never,
        context,
        settlementLocator,
      ),
    ).toThrowError(IdentityError);
  });

  it("rejects settlement when the workspace no longer exists", async () => {
    process.env.INTERNAL_JOB_TOKEN = validToken;
    process.env.INTERNAL_JOB_SCOPES = "planning.jobs.run";
    const capability = serviceCapabilityForCli("planning.jobs.run");
    const tx = {
      execute: vi.fn(async () => undefined),
      select: vi.fn(() => ({
        from: () => ({ where: () => ({ limit: async () => [] }) }),
      })),
    };
    await expect(
      requireServiceWorkspaceSettlementInTransaction(
        tx as never,
        capability,
        settlementLocator,
      ),
    ).rejects.toThrowError(IdentityError);
  });
});
