import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import {
  assertServiceWorkspaceReconciliationContext,
  type PlanningReconciliationLocator,
  requireServiceWorkspaceReconciliationInTransaction,
} from "./planning-reconciliation";
import { assertServiceCapability, serviceCapabilityForCli } from "./service";

const locator: PlanningReconciliationLocator = {
  workspaceId: "10000000-0000-4000-8000-000000000001",
  initiatorUserId: "20000000-0000-4000-8000-000000000002",
  operationId: "30000000-0000-4000-8000-000000000003",
  requestId: "40000000-0000-4000-8000-000000000004",
  attemptId: "50000000-0000-4000-8000-000000000005",
  providerOperationId: "provider-op-123",
};

function makeTx(workspaceExists = true) {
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
            return workspaceExists ? [{ id: locator.workspaceId }] : [];
          },
        }),
      }),
    })),
  };
  return { tx: tx as unknown as AppTx, raw: tx, events };
}

beforeEach(() => {
  vi.stubEnv(
    "INTERNAL_JOB_TOKEN",
    "synthetic-reconciliation-test-token-0123456789",
  );
  vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
});

afterEach(() => vi.unstubAllEnvs());

describe("Planning existing-effect reconciliation Identity context", () => {
  it("locks and reads the workspace in the supplied transaction without reading membership", async () => {
    const capability = serviceCapabilityForCli("planning.jobs.run");
    const { tx, raw, events } = makeTx();
    const mutableLocator = { ...locator };
    const context = await requireServiceWorkspaceReconciliationInTransaction(
      tx,
      capability,
      mutableLocator,
    );
    mutableLocator.providerOperationId = "changed-after-issue";

    expect(events).toEqual(["workspace-lock", "workspace-read"]);
    expect(raw.execute).toHaveBeenCalledOnce();
    expect(raw.select).toHaveBeenCalledOnce();
    expect(context).toMatchObject({
      authority: "planning-existing-effect-reconciliation-v1",
      ...locator,
    });
    expect(Object.isFrozen(context)).toBe(true);
    expect("role" in context).toBe(false);
    expect("service" in context).toBe(false);
    assertServiceWorkspaceReconciliationContext(tx, context, locator);
  });

  it("rejects cloned, forged, cross-transaction, and mismatched-tuple contexts", async () => {
    const capability = serviceCapabilityForCli("planning.jobs.run");
    const { tx } = makeTx();
    const { tx: otherTx } = makeTx();
    const context = await requireServiceWorkspaceReconciliationInTransaction(
      tx,
      capability,
      locator,
    );

    expect(() =>
      assertServiceWorkspaceReconciliationContext(tx, { ...context }, locator),
    ).toThrowError(IdentityError);
    expect(() =>
      assertServiceWorkspaceReconciliationContext(
        tx,
        {
          authority: "planning-existing-effect-reconciliation-v1",
          ...locator,
        } as never,
        locator,
      ),
    ).toThrowError(IdentityError);
    expect(() =>
      assertServiceWorkspaceReconciliationContext(otherTx, context, locator),
    ).toThrowError(IdentityError);
    expect(() =>
      assertServiceWorkspaceReconciliationContext(tx, context, {
        ...locator,
        providerOperationId: "different-provider-effect",
      }),
    ).toThrowError(IdentityError);
    expect(() =>
      assertServiceWorkspaceReconciliationContext(tx, context, {
        ...locator,
        attemptId: "50000000-0000-4000-8000-000000000099",
      }),
    ).toThrowError(IdentityError);
  });

  it("rejects invalid locators and a missing workspace before issuing context", async () => {
    const capability = serviceCapabilityForCli("planning.jobs.run");
    const { tx, raw } = makeTx();
    await expect(
      requireServiceWorkspaceReconciliationInTransaction(tx, capability, {
        ...locator,
        providerOperationId: "  ",
      }),
    ).rejects.toThrowError(IdentityError);
    await expect(
      requireServiceWorkspaceReconciliationInTransaction(tx, capability, {
        ...locator,
        providerOperationId: "x".repeat(201),
      }),
    ).rejects.toThrowError(IdentityError);
    await expect(
      requireServiceWorkspaceReconciliationInTransaction(tx, capability, {
        ...locator,
        attemptId: "not-a-uuid",
      }),
    ).rejects.toThrowError(IdentityError);
    expect(raw.execute).not.toHaveBeenCalled();
    expect(raw.select).not.toHaveBeenCalled();

    const missing = makeTx(false);
    await expect(
      requireServiceWorkspaceReconciliationInTransaction(
        missing.tx,
        capability,
        locator,
      ),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("requires a genuine enabled planning runner capability", async () => {
    const fakeTx = makeTx();
    await expect(
      requireServiceWorkspaceReconciliationInTransaction(
        fakeTx.tx,
        { purpose: "planning.jobs.run" } as never,
        locator,
      ),
    ).rejects.toThrowError(IdentityError);
    const identityCapability = serviceCapabilityForCli("planning.jobs.run");
    expect(() =>
      assertServiceCapability(identityCapability, "planning.jobs.run"),
    ).not.toThrow();
    vi.stubEnv("INTERNAL_JOB_SCOPES", "identity.jobs.run");
    await expect(
      requireServiceWorkspaceReconciliationInTransaction(
        fakeTx.tx,
        identityCapability,
        locator,
      ),
    ).rejects.toThrowError(IdentityError);
    expect(fakeTx.raw.execute).not.toHaveBeenCalled();
  });
});
