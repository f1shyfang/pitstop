import { afterEach, describe, expect, it, vi } from "vitest";
import { performanceSignedImportRoute } from "./signed-import-route";

afterEach(() => vi.unstubAllEnvs());

describe("signed Performance import request boundary", () => {
  it.each(["touchpoints", "conversions", "adjustments"] as const)(
    "authenticates %s using the original wrapped request",
    async (operation) => {
      vi.stubEnv("INTERNAL_JOB_TOKEN", "");
      const original = new Request("https://example.test/import", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      const request = new Proxy(original, {
        get(target, property) {
          const value = Reflect.get(target, property, target);
          return typeof value === "function" ? value.bind(target) : value;
        },
      });
      const handler = vi.fn();
      const response = await performanceSignedImportRoute(handler, operation)(
        request,
        {
          params: Promise.resolve({
            workspaceId: "10000000-0000-4000-8000-000000000001",
          }),
        },
      );
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        error: {
          code: "UNAUTHENTICATED",
          message: "Service authentication required.",
        },
      });
      expect(handler).not.toHaveBeenCalled();
      expect(original.bodyUsed).toBe(false);
    },
  );
});
