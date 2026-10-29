import { describe, expect, it } from "vitest";
import { createSocialCapabilities } from "./capabilities";

describe("social-post production composition gate", () => {
  it("requires authentication and never exposes an enabled fixture-backed capability", async () => {
    const unauthenticated = await createSocialCapabilities(async () => null)();
    expect(unauthenticated.status).toBe(401);
    const authenticated = await createSocialCapabilities(
      async () => "user_real",
    )();
    expect(authenticated.status).toBe(503);
    expect(await authenticated.json()).toMatchObject({
      available: false,
      code: "FOUNDATION_UNAVAILABLE",
      modes: [],
    });
    expect(authenticated.headers.get("cache-control")).toBe(
      "private, no-store",
    );
  });
  it("does not leak errors from authentication infrastructure", async () => {
    const response = await createSocialCapabilities(async () => {
      throw new Error("private credential");
    })();
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("private credential");
  });
});
