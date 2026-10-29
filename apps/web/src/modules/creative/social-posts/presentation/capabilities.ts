// Main has not integrated Identity/Brand/Creative/Billing owner foundations.
// This composition gate cannot be bypassed by a client flag or an API key.
export function createSocialCapabilities(user: () => Promise<string | null>) {
  return async () => {
    try {
      const signedIn = await user();
      return Response.json(
        signedIn
          ? {
              available: false,
              code: "FOUNDATION_UNAVAILABLE",
              missing: [
                "identity_workspace_bridge",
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
    } catch {
      return Response.json(
        { available: false, code: "AUTHENTICATION_UNAVAILABLE" },
        { status: 503, headers: { "Cache-Control": "private, no-store" } },
      );
    }
  };
}
