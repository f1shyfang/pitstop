import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { describe, expect, it } from "vitest";
import { config } from "./proxy";

describe("Clerk proxy routing", () => {
  it.each([
    "/__clerk/npm/@clerk/clerk-js@6/dist/clerk.browser.js",
    "/__clerk/npm/@clerk/ui@1/dist/ui.browser.js",
    "/__clerk/npm/@clerk/ui@1/dist/ui.browser.js?version=1",
    "/__clerk/v1/client",
    "/sign-in",
    "/sign-up",
    "/api/identity/me",
  ])("runs the proxy for %s", (url) => {
    expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })).toBe(
      true,
    );
  });

  it.each(["/_next/static/chunks/app.js", "/icon.svg", "/image.png"])(
    "continues to skip unrelated static assets: %s",
    (url) => {
      expect(
        unstable_doesMiddlewareMatch({ config, nextConfig: {}, url }),
      ).toBe(false);
    },
  );
});
