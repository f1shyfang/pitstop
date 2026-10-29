import { describe, expect, it } from "vitest";
import { IdentityError } from "@/lib/api/errors";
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
  it("checks the requested workspace through the owner binding before reporting it ready", async () => {
    const request = new Request(
      "https://app.test/api/creative/social-posts/capabilities?workspaceId=20000000-0000-4000-8000-000000000001",
    );
    const ready = createSocialCapabilities(
      async () => "user",
      async (workspace) => {
        expect(workspace).toBe("20000000-0000-4000-8000-000000000001");
      },
    );
    const response = await ready(request);
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body.available).toBe(false);
    expect(body.missing).not.toContain("identity_workspace_bridge");
    expect(body.missing).toContain("billing_social_actions");
    expect(
      (
        await ready(
          new Request(
            "https://app.test/api/creative/social-posts/capabilities",
          ),
        )
      ).status,
    ).toBe(400);
    const denied = createSocialCapabilities(
      async () => "user",
      async () => {
        throw new IdentityError("NOT_FOUND", "Not found.");
      },
    );
    expect((await denied(request)).status).toBe(404);
  });
});
