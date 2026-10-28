import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import {
  userId as asUserId,
  workspaceId as asWorkspaceId,
} from "@/modules/identity/domain/ids";

const registrationKey = Symbol.for(
  "slowlane.creative.audit-actions.registered",
);
const legacyRegistrationKey = "__slowlaneCreativeAuditRegistered";
const workspaceId = "00000000-0000-4000-8000-000000000002";
const actorId = "00000000-0000-4000-8000-000000000001";
const targetId = "00000000-0000-4000-8000-000000000003";
let previousRegistration: PropertyDescriptor | undefined;
let previousLegacyRegistration: PropertyDescriptor | undefined;

function createFakeAuditTx() {
  const returning = vi.fn().mockResolvedValue([{ id: targetId }]);
  const values = vi.fn(() => ({ returning }));
  const insert = vi.fn(() => ({ values }));
  return {
    tx: { insert } as unknown as AppTx,
    insert,
    values,
    returning,
  };
}

describe("Creative audit action registration lifecycle", () => {
  beforeEach(() => {
    previousRegistration = Object.getOwnPropertyDescriptor(
      globalThis,
      registrationKey,
    );
    previousLegacyRegistration = Object.getOwnPropertyDescriptor(
      globalThis,
      legacyRegistrationKey,
    );
  });

  afterEach(async () => {
    await vi.resetModules();
    if (previousRegistration) {
      Object.defineProperty(globalThis, registrationKey, previousRegistration);
    } else {
      Reflect.deleteProperty(globalThis, registrationKey);
    }
    if (previousLegacyRegistration) {
      Object.defineProperty(
        globalThis,
        legacyRegistrationKey,
        previousLegacyRegistration,
      );
    } else {
      Reflect.deleteProperty(globalThis, legacyRegistrationKey);
    }
  });

  it("registers with the reloaded shared registry despite retained globals", async () => {
    // Simulate Next retaining Creative's old process-global registration marker
    // while resetting the shared audit module and its module-local action map.
    Object.assign(globalThis, { [legacyRegistrationKey]: true });
    await vi.resetModules();

    const fakeTx = createFakeAuditTx();
    const reloadedSharedAudit = await import("@/lib/audit");
    const event = {
      workspaceId: asWorkspaceId(workspaceId),
      actorUserId: asUserId(actorId),
      actorKind: "user" as const,
      action: "creative.created",
      targetType: "creative",
      targetId,
      metadata: {},
    };

    await expect(
      reloadedSharedAudit.appendAudit(fakeTx.tx, event),
    ).rejects.toThrow("Invalid audit event");

    const { appendCreativeAudit } = await import("./audit");
    await appendCreativeAudit(fakeTx.tx, {
      workspaceId,
      actorId,
      action: "created",
      targetType: "creative",
      targetId,
    });

    expect(fakeTx.insert).toHaveBeenCalledOnce();
    expect(fakeTx.values).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "creative.created",
        actorUserId: actorId,
        workspaceId,
      }),
    );
    expect(fakeTx.returning).toHaveBeenCalledOnce();
  });
});
