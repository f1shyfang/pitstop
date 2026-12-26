import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { socialCommand } from "./commands";

const mock = vi.hoisted(() => ({ actor: vi.fn(), run: vi.fn() }));
vi.mock("@/lib/db", () => ({
  getDb: () => ({ transaction: (f: (tx: unknown) => unknown) => f({}) }),
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor: mock.actor }));
vi.mock("../application/commands", async (orig) => ({
  ...(await orig<typeof import("../application/commands")>()),
  executeSocialCommand: mock.run,
}));
const workspaceId = crypto.randomUUID();
const input = {
  workspaceId,
  operationId: crypto.randomUUID(),
  quoteId: crypto.randomUUID(),
  consent: true,
};
const context = { params: Promise.resolve({ id: "id" }) };
const origin = "https://app.test";
const request = (body: unknown, site = "same-origin") =>
  new Request(origin, {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      origin,
      "sec-fetch-site": site,
      "content-type": "application/json",
    },
  });
beforeEach(() => {
  vi.stubEnv("APP_ORIGIN", origin);
  vi.resetAllMocks();
});
afterEach(() => vi.unstubAllEnvs());
it("rejects cross-origin, oversized and unknown mutation properties", async () => {
  for (const [req, status] of [
    [request(input, "cross-site"), 403],
    [request("a".repeat(20000)), 413],
    [request({ ...input, credits: 0 }), 400],
  ] as const) {
    expect((await socialCommand("run")(req, context)).status).toBe(status);
  }
  expect(mock.run).not.toHaveBeenCalled();
});
it("requires the session and keeps error details private", async () => {
  mock.actor.mockRejectedValueOnce(
    new IdentityError("UNAUTHENTICATED", "Sign in"),
  );
  expect((await socialCommand("run")(request(input), context)).status).toBe(
    401,
  );
  mock.run.mockRejectedValue(new Error("secret"));
  const response = await socialCommand("run")(request(input), context);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret");
});
it("allows only the scoped read query and returns no-store status", async () => {
  mock.run.mockResolvedValue({ phase: "queued" });
  const get = socialCommand("status");
  expect(
    (
      await get(
        new Request(`${origin}?workspaceId=${workspaceId}&consent=true`),
        context,
      )
    ).status,
  ).toBe(400);
  const res = await get(
    new Request(`${origin}?workspaceId=${workspaceId}`),
    context,
  );
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(await res.json()).toEqual({ phase: "queued" });
});
