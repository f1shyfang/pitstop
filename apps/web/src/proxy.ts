import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
import { isServiceRoute } from "@/lib/auth/service-route";

const isPublicRoute = createRouteMatcher([
  "/",
  "/blog",
  "/blog/(.*)",
  "/sign-in(.*)",
  "/sign-up(.*)",
]);

export default clerkMiddleware(async (auth, request) => {
  if (!isPublicRoute(request) && !isServiceRoute(request.nextUrl.pathname))
    await auth.protect();
});

export const config = {
  matcher: [
    // Clerk serves JavaScript and other assets through its Frontend API proxy.
    // Include them before the general static-file exclusion below.
    "/__clerk(.*)",
    "/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)",
    "/(api|trpc)(.*)",
  ],
};
