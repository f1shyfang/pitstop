import type { ClerkMiddlewareAuth } from "@clerk/nextjs/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { config, handleProxyRequest } from "./proxy";

function makeAuth(userId: string | null, sessionId: string | null) {
  const auth = Object.assign(
    vi.fn(async () => ({ userId, sessionId })),
    { protect: vi.fn(async () => undefined) },
  );
  return auth as unknown as ClerkMiddlewareAuth & {
    mock: typeof auth.mock;
    protect: typeof auth.protect;
  };
}

function request(path: string, accept = "application/json") {
  return new NextRequest(`https://example.test${path}`, {
    headers: { accept, cookie: "__session=stale" },
  });
}

async function runProxy(
  path: string,
  auth: ReturnType<typeof makeAuth>,
  accept?: string,
) {
  return handleProxyRequest(auth, request(path, accept));
}

describe("Clerk proxy routing", () => {
  it.each([
    "/__clerk/npm/@clerk/clerk-js@6/dist/clerk.browser.js",
    "/__clerk/npm/@clerk/ui@1/dist/ui.browser.js",
    "/__clerk/npm/@clerk/ui@1/dist/ui.browser.js?version=1",
    "/__clerk/v1/client",
    "/sign-in",
    "/sign-up",
    "/api/identity/me",
    "/trpc/identity.me",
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

describe("Clerk proxy authentication boundary", () => {
  it.each(["GET", "HEAD"])(
    "lets exact provider-media %s reach its encrypted capability check without Clerk",
    async (method) => {
      const auth = makeAuth(null, null);
      const result = await handleProxyRequest(
        auth,
        new NextRequest(
          "https://example.test/api/creative/provider-media?t=untrusted",
          { method },
        ),
      );
      expect(result).toBeUndefined();
      expect(auth).not.toHaveBeenCalled();
      expect(auth.protect).not.toHaveBeenCalled();
    },
  );
  it.each([
    ["POST", "/api/creative/provider-media"],
    ["PUT", "/api/creative/provider-media"],
    ["DELETE", "/api/creative/provider-media"],
    ["OPTIONS", "/api/creative/provider-media"],
    ["GET", "/api/creative/provider-media/extra"],
    ["GET", "/api/creative/provider-media/"],
    ["GET", "/api/creative/provider-media-other"],
    ["GET", "/api/creative/provider-media%2fextra"],
  ])(
    "keeps Clerk protection for provider-media lookalike %s %s",
    async (method, path) => {
      const auth = makeAuth(null, null);
      expect(
        (
          await handleProxyRequest(
            auth,
            new NextRequest(`https://example.test${path}`, { method }),
          )
        )?.status,
      ).toBe(401);
      expect(auth).toHaveBeenCalledOnce();
    },
  );
  it.each(["application/json", "text/html"])(
    "returns a JSON 401 for signed-out API requests accepting %s",
    async (accept) => {
      const auth = makeAuth(null, null);
      const response = await runProxy("/api/identity/me", auth, accept);

      expect(response?.status).toBe(401);
      expect(response?.headers.get("location")).toBeNull();
      expect(response?.headers.get("content-type")).toContain(
        "application/json",
      );
      expect(response?.headers.get("cache-control")).toBe("private, no-store");
      expect(response?.headers.get("vary")).toBe("Cookie");
      const requestId = response?.headers.get("x-request-id");
      expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(await response?.json()).toEqual({
        error: {
          code: "UNAUTHENTICATED",
          message: "Sign in to continue.",
          requestId,
        },
      });
      expect(auth.protect).not.toHaveBeenCalled();
    },
  );

  it("runs Clerk protection for authenticated API requests", async () => {
    const auth = makeAuth("user_123", "sess_123");

    expect(await runProxy("/api/identity/me", auth)).toBeUndefined();
    expect(auth).toHaveBeenCalledOnce();
    expect(auth.protect).toHaveBeenCalledOnce();
  });

  it.each([
    ["missing user", null, "sess_123"],
    ["missing session", "user_123", null],
  ])(
    "requires both Clerk user and session state (%s)",
    async (_case, userId, sessionId) => {
      const auth = makeAuth(userId, sessionId);

      expect((await runProxy("/trpc/identity.me", auth))?.status).toBe(401);
      expect(auth.protect).not.toHaveBeenCalled();
    },
  );

  it.each([
    "/",
    "/blog",
    "/blog/a-pitstop-on-marketing",
    "/sign-in",
    "/sign-in/continue",
    "/sign-up",
    "/invitations/accept",
    "/api/internal/jobs/identity-invitations/run",
    "/api/internal/jobs/publishing/oauth-expiry",
    "/api/internal/jobs/publishing/run",
    "/api/billing/webhooks/stripe",
    "/api/performance/jobs",
    "/api/workspaces/10000000-0000-4000-8000-000000000001/performance/touchpoints/import",
    "/api/workspaces/10000000-0000-4000-8000-000000000001/performance/conversions/import",
    "/api/workspaces/10000000-0000-4000-8000-000000000001/performance/conversions/adjustments/import",
  ])("preserves the public or exact service exemption for %s", async (path) => {
    const auth = makeAuth(null, null);

    expect(await runProxy(path, auth)).toBeUndefined();
    expect(auth).not.toHaveBeenCalled();
    expect(auth.protect).not.toHaveBeenCalled();
  });

  it.each([
    "/api/internal/jobs/identity-invitations/run/extra",
    "/api/internal/jobs/publishing/oauth-expiry/extra",
    "/api/internal/jobs/publishing/run/extra",
    "/api/performance/jobs/extra",
    "/api/performance/touchpoints/import",
    "/api/performance/conversions/import",
    "/api/workspaces/not-a-uuid/performance/touchpoints/import",
    "/api/workspaces/10000000-0000-4000-8000-000000000001/performance/consent",
    "/api/workspaces/10000000-0000-4000-8000-000000000001/performance/conversions/adjustments/import/extra",
    "/blog-admin",
    "/apiary/identity/me",
    "/trpc-lookalike/call",
    "/invitations/accept/extra",
  ])("keeps protected route behavior for prefix lookalike %s", async (path) => {
    const auth = makeAuth("user_123", "sess_123");

    expect(await runProxy(path, auth)).toBeUndefined();
    expect(auth.protect).toHaveBeenCalledOnce();
  });

  it("keeps protected page behavior for signed-out HTML requests", async () => {
    const auth = makeAuth(null, null);

    expect(await runProxy("/settings", auth, "text/html")).toBeUndefined();
    expect(auth).not.toHaveBeenCalled();
    expect(auth.protect).toHaveBeenCalledOnce();
  });

  it("keeps invitation acceptance API authenticated while its page is public", async () => {
    const auth = makeAuth(null, null);

    const response = await runProxy("/api/identity/invitations/accept", auth);

    expect(response?.status).toBe(401);
    expect(response?.headers.get("location")).toBeNull();
    expect(auth).toHaveBeenCalledOnce();
    expect(auth.protect).not.toHaveBeenCalled();
  });
});
