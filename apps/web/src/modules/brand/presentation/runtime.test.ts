import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";

describe("Brand composition audit registration", () => {
  it("registers actions in a reloaded audit registry when the composition is cached", async () => {
    vi.resetModules();
    const originalRuntime = await import("./runtime");
    originalRuntime.installBrandCompositionForTests(
      {} as unknown as import("./runtime").BrandComposition,
    );

    // Model Next's module reload: the process-global composition survives,
    // while the shared audit module and its action map are loaded again.
    vi.resetModules();
    const runtime = await import("./runtime");
    const audit = await import("./audit");
    expect(runtime.getBrandComposition()).toBeDefined();

    const returning = vi.fn().mockResolvedValue([{ id: randomUUID() }]);
    const values = vi.fn().mockReturnValue({ returning });
    const insert = vi.fn().mockReturnValue({ values });
    await audit.appendBrandUserAudit({ insert } as unknown as AppTx, {
      workspaceId: randomUUID(),
      actorId: randomUUID(),
      action: "profile.updated",
    });

    expect(insert).toHaveBeenCalledOnce();
    expect(values).toHaveBeenCalledWith(
      expect.objectContaining({ action: "brand.profile.updated" }),
    );
    runtime.resetBrandCompositionForTests();
  });
});
