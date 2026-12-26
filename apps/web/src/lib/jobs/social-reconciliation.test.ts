import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import { requireServiceCapability, type ServiceCapability } from "./service";
import {
  assertSocialReconciliation,
  requireSocialReconciliationInTransaction,
} from "./social-reconciliation";

const token = randomUUID();
const request = new Request("https://app.test/internal", {
  headers: { authorization: `Bearer ${token}` },
});
const locator = {
  workspaceId: randomUUID(),
  actorId: randomUUID(),
  operationId: randomUUID(),
  reservationId: randomUUID(),
  evidenceId: randomUUID(),
};

describe("existing social effect authority", () => {
  beforeEach(() => {
    vi.stubEnv("INTERNAL_JOB_TOKEN", token);
    vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run,billing.jobs.run");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("requires authenticated, enabled Creative scope and valid identifiers before any read", async () => {
    const execute = vi.fn();
    const tx = { execute } as unknown as AppTx;
    expect(() =>
      requireServiceCapability(new Request(request.url), "creative.jobs.run"),
    ).toThrow(IdentityError);
    for (const service of [
      requireServiceCapability(request, "billing.jobs.run"),
      { purpose: "creative.jobs.run" } as ServiceCapability,
    ]) {
      await expect(
        requireSocialReconciliationInTransaction(tx, service, locator),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    const service = requireServiceCapability(request, "creative.jobs.run");
    await expect(
      requireSocialReconciliationInTransaction(tx, service, {
        ...locator,
        evidenceId: "",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(execute).not.toHaveBeenCalled();
  });

  it("issues no authority for a missing workspace or effect", async () => {
    const service = requireServiceCapability(request, "creative.jobs.run");
    const execute = vi.fn().mockResolvedValue([]);
    const tx = { execute } as unknown as AppTx;
    await expect(
      requireSocialReconciliationInTransaction(tx, service, locator),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(execute).toHaveBeenCalledTimes(1);
    execute.mockResolvedValueOnce([{ id: locator.workspaceId }]);
    await expect(
      requireSocialReconciliationInTransaction(tx, service, locator),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("rejects copies, another transaction, any retargeting or a disabled service", async () => {
    const tx = { execute: vi.fn().mockResolvedValue([{}]) } as unknown as AppTx;
    const service = requireServiceCapability(request, "creative.jobs.run");
    const context = await requireSocialReconciliationInTransaction(
      tx,
      service,
      locator,
    );
    expect(Object.isFrozen(context)).toBe(true);
    expect(Object.keys(context)).toEqual(Object.keys(locator));
    expect(() =>
      assertSocialReconciliation(tx, context, locator),
    ).not.toThrow();
    expect(() =>
      assertSocialReconciliation(tx, { ...context }, locator),
    ).toThrow(IdentityError);
    expect(() =>
      assertSocialReconciliation({} as AppTx, context, locator),
    ).toThrow(IdentityError);
    for (const key of Object.keys(locator)) {
      expect(() =>
        assertSocialReconciliation(tx, context, {
          ...locator,
          [key]: randomUUID(),
        }),
      ).toThrow(IdentityError);
    }
    vi.stubEnv("INTERNAL_JOB_SCOPES", "billing.jobs.run");
    expect(() => assertSocialReconciliation(tx, context, locator)).toThrow(
      IdentityError,
    );
  });
});
