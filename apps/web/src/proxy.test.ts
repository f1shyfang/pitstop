import { createRequire } from "node:module";
import {
  type ClerkMiddlewareAuth,
  clerkMiddleware,
} from "@clerk/nextjs/server";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { config, handleProxyRequest } from "./proxy";

vi.mock("@clerk/nextjs/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@clerk/nextjs/server")>();
  return { ...actual, clerkMiddleware: vi.fn(actual.clerkMiddleware) };
});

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
  it("configures middleware's own local sign-in/up destinations", () => {
    expect(clerkMiddleware).toHaveBeenCalledWith(handleProxyRequest, {
      signInUrl: "/sign-in",
      signUpUrl: "/sign-up",
    });
  });
  it("actual installed redirect builder uses hosted fallback only when local routes are absent", () => {
    // Resolve the SDK's own transitive backend; this URL builder performs no IO.
    const require = createRequire(import.meta.url);
    const sdkRequire = createRequire(require.resolve("@clerk/nextjs/server"));
    const { createRedirect } = sdkRequire("@clerk/backend/internal") as {
      createRedirect: (input: {
        publishableKey: string;
        baseUrl: string;
        signInUrl?: string;
        signUpUrl?: string;
        redirectAdapter: (url: string) => string;
      }) => {
        redirectToSignIn: (input?: { returnBackUrl: string }) => string;
        redirectToSignUp: (input?: { returnBackUrl: string }) => string;
      };
    };
    const baseUrl = "https://owned-app.example";
    const input = {
      publishableKey: `pk_test_${Buffer.from("synthetic.clerk.accounts.dev$").toString("base64")}`,
      baseUrl,
      redirectAdapter: (url: string) => url,
    };
    const fallback = new URL(createRedirect(input).redirectToSignIn());
    expect(fallback.origin).not.toBe(baseUrl);
    expect(fallback.pathname).toBe("/sign-in");
    const local = createRedirect({
      ...input,
      signInUrl: "/sign-in",
      signUpUrl: "/sign-up",
    });
    const signin = new URL(
      local.redirectToSignIn({
        returnBackUrl: `${baseUrl}/settings/workspaces`,
      }),
    );
    expect(signin.origin).toBe(baseUrl);
    expect(signin.pathname).toBe("/sign-in");
    expect(signin.searchParams.get("redirect_url")).toBe(
      `${baseUrl}/settings/workspaces`,
    );
    expect(new URL(local.redirectToSignUp()).origin).toBe(baseUrl);
    expect(new URL(local.redirectToSignUp()).pathname).toBe("/sign-up");
  });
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
    "/sign-in",
    "/sign-in/continue",
    "/sign-up",
    "/invitations/accept",
    "/api/internal/jobs/identity-invitations/run",
    "/api/billing/webhooks/stripe",
  ])("preserves the public or exact service exemption for %s", async (path) => {
    const auth = makeAuth(null, null);

    expect(await runProxy(path, auth)).toBeUndefined();
    expect(auth).not.toHaveBeenCalled();
    expect(auth.protect).not.toHaveBeenCalled();
  });

  it.each([
    "/api/internal/jobs/identity-invitations/run/extra",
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
