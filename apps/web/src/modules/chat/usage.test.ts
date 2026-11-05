import { describe, expect, it, vi } from "vitest";
import { createUsageHandler } from "./usage";

describe("Guido allowance read", () => {
  it("rejects anonymous reads before accessing the library", async () => {
    const usage = vi.fn();
    const response = await createUsageHandler({
      user: async () => null,
      usage,
    })();
    expect(response.status).toBe(401);
    expect(usage).not.toHaveBeenCalled();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
  it("returns only the signed-in user's authorized allowance without caching", async () => {
    const value = {
      used: 24,
      limit: 250,
      remaining: 226,
      workspaceName: "Library",
    };
    const usage = vi.fn(async () => value);
    const response = await createUsageHandler({
      user: async () => "owner",
      usage,
    })();
    expect(usage).toHaveBeenCalledWith("owner");
    expect(await response.json()).toEqual({ usage: value });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });
  it("does not expose internal errors or pretend unavailable usage is zero", async () => {
    const response = await createUsageHandler({
      user: async () => "owner",
      usage: async () => {
        throw new Error("secret database detail");
      },
    })();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("secret");
  });
});
