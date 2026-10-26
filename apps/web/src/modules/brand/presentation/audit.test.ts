import { describe, expect, it, vi } from "vitest";
import type { registerAuditActions } from "@/lib/audit";
import { registerBrandAuditActionsForTests } from "./audit";

describe("Brand audit action registration lifecycle", () => {
  it("registers once per shared registry function, including a reloaded registry", () => {
    const firstRegistry = vi.fn() as unknown as typeof registerAuditActions;
    const secondRegistry = vi.fn() as unknown as typeof registerAuditActions;
    registerBrandAuditActionsForTests(firstRegistry);
    registerBrandAuditActionsForTests(firstRegistry);
    registerBrandAuditActionsForTests(secondRegistry);
    expect(firstRegistry).toHaveBeenCalledOnce();
    expect(secondRegistry).toHaveBeenCalledOnce();
    expect(firstRegistry).toHaveBeenCalledWith(
      "brand",
      expect.objectContaining({
        "profile.updated": expect.any(Object),
        "refresh.admission_cleanup": {
          targetType: "brand_profile",
          metadata: {
            reason: {
              kind: "enum",
              values: ["authorization_lost", "queue_expired"],
            },
          },
        },
      }),
    );
  });
});

