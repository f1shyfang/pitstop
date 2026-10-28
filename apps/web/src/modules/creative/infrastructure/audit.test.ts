import { describe, expect, it, vi } from "vitest";
import type { registerAuditActions } from "@/lib/audit";
import { registerCreativeAuditActionsForTests } from "./audit";

describe("Creative audit action registration lifecycle", () => {
  it("registers actions once for each loaded shared audit registry", () => {
    const firstRegistry = vi.fn() as unknown as typeof registerAuditActions;
    const reloadedRegistry = vi.fn() as unknown as typeof registerAuditActions;

    registerCreativeAuditActionsForTests(firstRegistry);
    registerCreativeAuditActionsForTests(firstRegistry);
    registerCreativeAuditActionsForTests(reloadedRegistry);

    expect(firstRegistry).toHaveBeenCalledOnce();
    expect(reloadedRegistry).toHaveBeenCalledOnce();
    expect(firstRegistry).toHaveBeenCalledWith(
      "creative",
      expect.objectContaining({ created: expect.any(Object) }),
    );
  });
});
