import { describe, expect, it, vi } from "vitest";
import type { AuditInput } from "@/lib/audit";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import { userId, workspaceId } from "@/modules/identity/domain/ids";

const base = {
  workspaceId: workspaceId("10000000-0000-4000-8000-000000000001"),
  actorUserId: userId("10000000-0000-4000-8000-000000000002"),
  actorKind: "user",
  action: "identity.invitation.created",
  targetType: "invitation",
  targetId: "provider_opaque:abc-123",
  metadata: { outcome: "created" },
} satisfies AuditInput;

function transactionSpy() {
  const values = vi.fn().mockResolvedValue(undefined);
  const insert = vi.fn(() => ({ values }));
  return { tx: { insert } as never, insert, values };
}

describe("server audit registry", () => {
  it("validates registered action target and exact metadata schema before inserting", async () => {
    const { tx, insert, values } = transactionSpy();
    await appendAudit(tx, base);
    expect(insert).toHaveBeenCalledOnce();
    expect(values).toHaveBeenCalledOnce();

    await expect(
      appendAudit(tx, { ...base, metadata: { outcome: "some@email.test" } }),
    ).rejects.toThrow("Invalid audit event");
    await expect(
      appendAudit(tx, {
        ...base,
        metadata: { outcome: "created", email: "x" },
      }),
    ).rejects.toThrow("Invalid audit event");
    await expect(
      appendAudit(tx, { ...base, targetType: "workspace" }),
    ).rejects.toThrow("Invalid audit event");
    await expect(
      appendAudit(tx, { ...base, actorKind: "system" }),
    ).rejects.toThrow("Invalid audit event");
    await expect(
      appendAudit(tx, { ...base, targetId: "x".repeat(121) }),
    ).rejects.toThrow("Invalid audit event");
    expect(insert).toHaveBeenCalledOnce();
  });

  it("lets domain modules register typed, prefix-scoped, constrained action definitions", async () => {
    registerAuditActions("brand", {
      "asset.updated": {
        targetType: "asset",
        metadata: {
          result: { kind: "enum", values: ["updated", "unchanged"] },
          changed: { kind: "fields", values: ["label", "color"] },
        },
      },
    });
    const { tx, insert } = transactionSpy();
    await appendAudit(tx, {
      ...base,
      action: "brand.asset.updated",
      targetType: "asset",
      metadata: { result: "updated", changed: ["color", "label"] },
    });
    expect(insert).toHaveBeenCalledOnce();
    await expect(
      appendAudit(tx, {
        ...base,
        action: "brand.asset.updated",
        targetType: "asset",
        metadata: { result: "updated", changed: ["label", "label"] },
      }),
    ).rejects.toThrow("Invalid audit event");
    expect(() =>
      registerAuditActions("brand", {
        "asset.updated": { targetType: "asset", metadata: {} },
      }),
    ).toThrow("Invalid or duplicate audit action registration");
    expect(() =>
      registerAuditActions("brand", {
        "user.changed": {
          targetType: "user",
          metadata: { email: { kind: "enum", values: ["safe"] } },
        },
      }),
    ).toThrow("Unsafe audit metadata registration");
  });
});
