import { randomUUID } from "node:crypto";
import type { ClerkMiddlewareAuth } from "@clerk/nextjs/server";
import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { type NextRequest, NextResponse } from "next/server";
import type { ApiFailure } from "@/lib/api/contracts";
import { isProviderMediaRoute, isServiceRoute } from "@/lib/auth/service-route";

const isPublicRoute = createRouteMatcher([
  "/",
  "/blog",
  "/blog/(.*)",
  "/sign-in(.*)",
  "/sign-up(.*)",
  "/invitations/accept",
]);

function isApiRoute(pathname: string): boolean {
  return ["/api", "/trpc"].some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

export async function handleProxyRequest(
  auth: ClerkMiddlewareAuth,
  request: NextRequest,
): Promise<Response | undefined> {
  const pathname = request.nextUrl.pathname;
  if (
    isPublicRoute(request) ||
    isServiceRoute(pathname) ||
    isProviderMediaRoute(pathname, request.method)
  )
    return;

  if (isApiRoute(pathname)) {
    const { userId, sessionId } = await auth();
    if (!userId || !sessionId) {
      const requestId = randomUUID();
      const body: ApiFailure = {
        error: {
          code: "UNAUTHENTICATED",
          message: "Sign in to continue.",
          requestId,
        },
      };
      return NextResponse.json(body, {
        status: 401,
        headers: {
          "Cache-Control": "private, no-store",
          Vary: "Cookie",
          "X-Request-Id": requestId,
        },
      });
    }
  }

  await auth.protect();
}

export default clerkMiddleware(handleProxyRequest);

export const config = {
  matcher: [
    // Clerk serves JavaScript and other assets through its Frontend API proxy.
    // Include them before the general static-file exclusion below.
    "/__clerk(.*)",
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
