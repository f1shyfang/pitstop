import { describe, expect, it, vi } from "vitest";
import type { AuditInput } from "@/lib/audit";
import {
  appendAudit,
  appendAuditReturningId,
  registerAuditActions,
} from "@/lib/audit";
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

const receiptId = "50000000-0000-4000-8000-000000000001";

function transactionSpy() {
  const returning = vi.fn().mockResolvedValue([{ id: receiptId }]);
  const values = vi.fn(() => ({ returning }));
  const insert = vi.fn(() => ({ values }));
  return { tx: { insert } as never, insert, values, returning };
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
    await expect(
      appendAudit(tx, {
        ...base,
        metadata: { outcome: "created".repeat(300) },
      }),
    ).rejects.toThrow("Invalid audit event");
    expect(insert).toHaveBeenCalledOnce();
  });

  it("returns the database receipt while retaining the void compatibility API", async () => {
    const { tx, insert, values, returning } = transactionSpy();
    await expect(appendAuditReturningId(tx, base)).resolves.toBe(receiptId);
    await expect(appendAudit(tx, base)).resolves.toBeUndefined();
    expect(insert).toHaveBeenCalledTimes(2);
    expect(values).toHaveBeenCalledTimes(2);
    expect(returning).toHaveBeenCalledTimes(2);

    await expect(
      appendAuditReturningId(tx, {
        ...base,
        action: "identity.workspace.unknown",
      }),
    ).rejects.toThrow("Invalid audit event");
    expect(insert).toHaveBeenCalledTimes(2);
    expect(values).toHaveBeenCalledTimes(2);
    expect(returning).toHaveBeenCalledTimes(2);
  });

  it("lets domain modules register typed, prefix-scoped, constrained action definitions", async () => {
    const definitions = {
      "asset.updated": {
        targetType: "asset",
        metadata: {
          result: { kind: "enum", values: ["updated", "unchanged"] },
          changed: { kind: "fields", values: ["label", "color"] },
        },
      },
    } as const;
    registerAuditActions("brand", definitions);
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
    expect(() => registerAuditActions("brand", definitions)).not.toThrow();
    expect(() =>
      registerAuditActions("brand", {
        "asset.updated": {
          targetType: "other",
          metadata: definitions["asset.updated"].metadata,
        },
      }),
    ).toThrow("Conflicting audit action registration");
    expect(() =>
      registerAuditActions("brand", {
        "user.changed": {
          targetType: "user",
          metadata: { email: { kind: "enum", values: ["safe"] } },
        },
      }),
    ).toThrow("Unsafe audit metadata registration");
  });

  it("supports UUID related-resource evidence and bounded safe integers", async () => {
    const definitions = {
      "relation.created": {
        targetType: "resource",
        metadata: {
          related_resource: { kind: "uuid" },
          revision: { kind: "integer", min: 1, max: 99 },
        },
      },
    } as const;
    registerAuditActions("planning", definitions);
    const { tx, insert } = transactionSpy();
    const event = {
      ...base,
      action: "planning.relation.created",
      targetType: "resource",
      metadata: {
        related_resource: "40000000-0000-4000-8000-000000000001",
        revision: 42,
      },
    };
    await appendAudit(tx, event);
    expect(insert).toHaveBeenCalledOnce();
    await expect(
      appendAudit(tx, {
        ...event,
        metadata: { related_resource: "not-uuid", revision: 42 },
      }),
    ).rejects.toThrow("Invalid audit event");
    await expect(
      appendAudit(tx, {
        ...event,
        metadata: {
          related_resource: "40000000-0000-4000-8000-000000000001",
          revision: 100,
        },
      }),
    ).rejects.toThrow("Invalid audit event");
  });
});
