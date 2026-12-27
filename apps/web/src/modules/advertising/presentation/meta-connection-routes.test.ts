import { describe, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import {
  getMetaOAuthCallback,
  parseConnectionQuery,
  parsePendingQuery,
  parseStartMode,
} from "./meta-connection-routes";

vi.mock("@/lib/auth/actor", () => ({ requireActor: async () => ({}) }));
vi.mock("../infrastructure/meta-connection-runtime", () => ({
  findMetaCallbackWorkspace: async () => "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
  createMetaConnectionRuntime: () => ({
    callback: async () => {
      throw new IdentityError("INTERNAL_ERROR", "private detail", 504, {
        outcome: "unknown",
      });
    },
  }),
}));

describe("Meta connection HTTP contracts", () => {
  it("redirects an unconfirmed commit to Settings without exposing the code, state or error", async () => {
    vi.stubEnv("APP_ORIGIN", "https://app.example.test");
    try {
      const response = await getMetaOAuthCallback(
        new Request(
          "https://app.example.test/api/advertising/oauth/meta/callback?code=private-code&state=opaque",
        ),
      );
      expect(response.status).toBe(303);
      expect(response.headers.get("Location")).toBe(
        "https://app.example.test/settings/integrations/ad-account?meta_status=unknown&workspaceId=aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa",
      );
      expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("accepts only bounded flat connection and account pages", () => {
    expect(
      parseConnectionQuery(
        new URLSearchParams(
          "kind=accounts&limit=100&connectionId=00000000-0000-4000-8000-000000000001",
        ),
      ),
    ).toMatchObject({ kind: "accounts", limit: 100, cursor: null });
    expect(() =>
      parseConnectionQuery(new URLSearchParams("kind=accounts&limit=101")),
    ).toThrow(IdentityError);
    expect(() =>
      parseConnectionQuery(
        new URLSearchParams("kind=accounts&kind=connections"),
      ),
    ).toThrow(IdentityError);
    expect(() =>
      parseConnectionQuery(
        new URLSearchParams("kind=accounts&secretRef=private"),
      ),
    ).toThrow(IdentityError);
    expect(() =>
      parseConnectionQuery(
        new URLSearchParams(
          "kind=connections&connectionId=00000000-0000-4000-8000-000000000001",
        ),
      ),
    ).toThrow(IdentityError);
  });

  it("bounds recoverable-selection pages and binds their cursor as an opaque token", () => {
    expect(
      parsePendingQuery(new URLSearchParams("limit=25&cursor=opaque-token"))
        .limit,
    ).toBe(25);
    expect(() => parsePendingQuery(new URLSearchParams(`limit=101`))).toThrow(
      IdentityError,
    );
    expect(() =>
      parsePendingQuery(new URLSearchParams(`cursor=${"x".repeat(513)}`)),
    ).toThrow(IdentityError);
  });

  it("accepts only closed connect and revision-fenced reconnect bodies", () => {
    expect(parseStartMode({ mode: "connect" })).toEqual({ mode: "connect" });
    expect(
      parseStartMode({
        mode: "reconnect",
        connectionId: "00000000-0000-4000-8000-000000000001",
        expectedRevision: 3,
      }),
    ).toMatchObject({ mode: "reconnect", expectedRevision: 3 });
    expect(() =>
      parseStartMode({
        mode: "connect",
        connectionId: "00000000-0000-4000-8000-000000000001",
      }),
    ).toThrow();
    expect(() =>
      parseStartMode({
        mode: "reconnect",
        connectionId: "00000000-0000-4000-8000-000000000001",
        expectedRevision: 0,
      }),
    ).toThrow();
    expect(() =>
      parseStartMode({
        mode: "reconnect",
        connectionId: "00000000-0000-4000-8000-000000000001",
        expectedRevision: 3,
        subject: "caller-controlled",
      }),
    ).toThrow();
  });
});
