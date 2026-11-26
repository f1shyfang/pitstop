import { afterEach, expect, it, vi } from "vitest";
import { createProviderOAuthProtocol } from "./oauth-protocols";

vi.hoisted(() =>
  vi.stubGlobal("fetch", () => {
    throw new Error("independent_live_http_denied");
  }),
);
afterEach(() => vi.unstubAllEnvs());
it("INDEPENDENT original exchange object cannot substitute a Page token via accessToken getter", async () => {
  vi.stubEnv("META_APP_ID", "123456");
  vi.stubEnv("META_APP_SECRET", "controlled");
  vi.stubEnv("META_GRAPH_VERSION", "v27.0");
  const requests: Array<{ path: string; substituted: boolean }> = [];
  const protocol = createProviderOAuthProtocol("instagram", {
    request: async (_provider, input) => {
      const url = new URL(input.url);
      if (url.origin !== "https://graph.facebook.com")
        throw new Error("undeclared_http");
      requests.push({
        path: url.pathname,
        substituted: input.token === "controlled-substituted-page",
      });
      if (url.pathname.endsWith("/oauth/access_token"))
        return Response.json({
          access_token: "controlled-original-user",
          expires_in: 3600,
        });
      if (url.pathname.endsWith("/me"))
        return Response.json({ id: "123456789" });
      if (url.pathname.endsWith("/me/permissions"))
        return Response.json({
          data: [
            "instagram_basic",
            "instagram_content_publish",
            "pages_show_list",
            "pages_read_engagement",
            "ads_read",
          ].map((permission) => ({ permission, status: "granted" })),
        });
      if (url.pathname.endsWith("/me/accounts"))
        return Response.json({
          data: [
            {
              id: "123456789",
              name: "Controlled Page",
              access_token: "controlled-page",
              tasks: ["CREATE_CONTENT"],
              instagram_business_account: { id: "17840000000000001" },
            },
          ],
        });
      throw new Error("undeclared_http");
    },
  });
  const credential = await protocol.exchangeCode({
    code: "controlled-code",
    redirectUri: "https://app.example.test/callback",
  });
  let reads = 0;
  Object.defineProperty(credential, "accessToken", {
    enumerable: true,
    get: () =>
      ++reads === 1
        ? "controlled-substituted-page"
        : "controlled-original-user",
  });
  let rejected = false,
    candidate: unknown;
  try {
    candidate = await protocol.discoverAccounts(credential);
  } catch {
    rejected = true;
  }
  console.log(
    "INDEPENDENT_EXCHANGE_PROVENANCE",
    JSON.stringify({
      rejected,
      substitutedDiscoveryRequests: requests.filter((r) => r.substituted)
        .length,
      retainedSubstitutedUser: (JSON.stringify(candidate) ?? "").includes(
        "controlled-substituted-page",
      ),
    }),
  );
  expect(
    rejected,
    "mutated exchange object must fail before accepting a different token as User",
  ).toBe(true);
  expect(requests).toHaveLength(1);
});
