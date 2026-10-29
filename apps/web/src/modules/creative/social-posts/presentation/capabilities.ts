import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";

// Readiness requires the real dual-domain workspace binding. Even a valid
// binding cannot enable generation without the other owner integrations.
export function createSocialCapabilities(
  user: () => Promise<string | null>,
  bridge?: (workspaceId: string) => Promise<void>,
) {
  return async (request?: Request) => {
    try {
      const signedIn = await user();
      let identityReady = false;
      if (signedIn && bridge) {
        const workspace = z
          .uuid()
          .safeParse(
            request
              ? new URL(request.url).searchParams.get("workspaceId")
              : undefined,
          );
        if (!workspace.success)
          return Response.json(
            {
              error: {
                code: "VALIDATION_ERROR",
                message: "A workspace ID is required.",
              },
            },
            { status: 400, headers: { "Cache-Control": "private, no-store" } },
          );
        await bridge(workspace.data);
        identityReady = true;
      }
      return Response.json(
        signedIn
          ? {
              available: false,
              code: "FOUNDATION_UNAVAILABLE",
              missing: [
                ...(!identityReady ? ["identity_workspace_bridge"] : []),
                "brand_confirmed_purposes",
                "creative_text_runner",
                "billing_social_actions",
              ],
              modes: [],
            }
          : {
              error: {
                code: "UNAUTHENTICATED",
                message: "Sign in to access creative capabilities.",
              },
            },
        {
          status: signedIn ? 503 : 401,
          headers: {
            "Cache-Control": "private, no-store",
            "X-Content-Type-Options": "nosniff",
          },
        },
      );
    } catch (error) {
      if (error instanceof IdentityError)
        return Response.json(
          { error: { code: error.code, message: error.message } },
          {
            status: error.status,
            headers: { "Cache-Control": "private, no-store" },
          },
        );
      return Response.json(
        { available: false, code: "FOUNDATION_UNAVAILABLE" },
        { status: 503, headers: { "Cache-Control": "private, no-store" } },
      );
    }
  };
}
