import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import { requireServiceCapability, type ServiceCapability } from "./service";
import {
  assertSocialReconciliation,
  findPendingSocialEffect,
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
  it("never broadens a late-proof lookup to another version or service", async () => {
    const execute = vi.fn().mockResolvedValue([]);
    const tx = { execute } as unknown as AppTx;
    const service = requireServiceCapability(request, "creative.jobs.run");
    const { reservationId, evidenceId, ...id } = locator;
    const key = { ...id, operationVersion: 4 };
    await expect(
      findPendingSocialEffect(
        tx,
        requireServiceCapability(request, "billing.jobs.run"),
        key,
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    for (const invalid of [
      { ...key, operationVersion: 0 },
      { ...locator, operationVersion: 4 },
      { ...key, actorId: "" },
    ])
      await expect(
        findPendingSocialEffect(tx, service, invalid),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(execute).not.toHaveBeenCalled();
    const row = {
      reservationId,
      evidenceId,
      platform: "x",
      modelVersion: "v1",
      planVersion: "social-text-v1",
      settlementVersion: "original",
    };
    for (const rows of [[], [row, row]]) {
      execute.mockResolvedValueOnce([{}]).mockResolvedValueOnce(rows);
      await expect(
        findPendingSocialEffect(tx, service, key),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    execute.mockResolvedValueOnce([{}]).mockResolvedValueOnce([row]);
    expect(await findPendingSocialEffect(tx, service, key)).toEqual({
      locator,
      platform: "x",
      modelVersion: "v1",
      planVersion: "social-text-v1",
      settlementVersion: "original",
    });
  });
});
