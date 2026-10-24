import { afterEach, describe, expect, it } from "vitest";
import { IdentityError } from "./errors";
import { guardMutation, identityRoute } from "./route";

const priorOrigin = process.env.APP_ORIGIN;
afterEach(() => {
  if (priorOrigin === undefined) delete process.env.APP_ORIGIN;
  else process.env.APP_ORIGIN = priorOrigin;
});
describe("identity route boundary", () => {
  it("returns the stable success envelope and private no-store headers", async () => {
    const response = await identityRoute(async () => ({ ok: true }))(
      new Request("https://app.test/api/identity/me"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({
      data: { ok: true },
      meta: { requestId: expect.any(String) },
    });
  });
  it("sanitizes typed errors without leaking arbitrary exception messages", async () => {
    const typed = await identityRoute(async () => {
      throw new IdentityError("FORBIDDEN", "No access.");
    })(new Request("https://app.test/api"));
    expect(typed.status).toBe(403);
    expect(await typed.json()).toMatchObject({
      error: { code: "FORBIDDEN", message: "No access." },
    });
    const unexpected = await identityRoute(async () => {
      throw new Error("postgres://secret");
    })(new Request("https://app.test/api"));
    expect(unexpected.status).toBe(500);
    expect(await unexpected.json()).toMatchObject({
      error: {
        code: "INTERNAL_ERROR",
        message: "The request could not be completed.",
      },
    });
  });
  it("requires the configured exact origin and rejects cross-site mutations", () => {
    process.env.APP_ORIGIN = "https://slowlane.example";
    const req = (origin: string, site = "same-origin") =>
      new Request("https://slowlane.example/api/identity", {
        method: "POST",
        headers: {
          origin,
          "sec-fetch-site": site,
          "content-type": "application/json",
        },
      });
    expect(() => guardMutation(req("https://slowlane.example"))).not.toThrow();
    expect(() => guardMutation(req("https://attacker.example"))).toThrowError(
      IdentityError,
    );
    expect(() =>
      guardMutation(req("https://slowlane.example", "cross-site")),
    ).toThrowError(IdentityError);
  });
});
