import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { GET, POST } from "./route";

const { actor, tx, requireActor, change, inspect } = vi.hoisted(() => ({
  actor: { userId: "owner", clerkUserId: "user_owner", sessionId: "session" },
  tx: {},
  requireActor: vi.fn(),
  change: vi.fn(),
  inspect: vi.fn(),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run(tx),
  }),
}));
vi.mock("@/lib/auth/actor", () => ({ requireActor }));
vi.mock("@/modules/identity/application/social-access", () => ({
  setSocialPermissionsInTransaction: change,
  readSocialPermissionsInTransaction: inspect,
}));

const origin = "https://app.example";
const workspaceId = randomUUID();
const url = `${origin}/api/identity/social-permissions?workspaceId=${workspaceId}`;
const body = {
  actorId: randomUUID(),
  expectedVersion: 2,
  read: true,
  write: false,
  generate: false,
};
const get = () => GET(new Request(`${url}&actorId=${body.actorId}`));
function post(
  value: unknown = body,
  headers: Record<string, string> = {},
  suffix = "",
) {
  return POST(
    new Request(url + suffix, {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        ...headers,
      },
      body: typeof value === "string" ? value : JSON.stringify(value),
    }),
  );
}

beforeEach(() => {
  vi.stubEnv("APP_ORIGIN", origin);
  requireActor.mockResolvedValue(actor);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("uses only the authenticated owner and the caller transaction", async () => {
  change.mockResolvedValue({ version: 3 });
  const result = await post();
  expect(result.status).toBe(200);
  expect(result.headers.get("Cache-Control")).toBe("private, no-store");
  expect(result.headers.get("Vary")).toBe("Cookie");
  expect((await result.json()).data).toEqual({ version: 3 });
  expect(requireActor).toHaveBeenCalledWith({ tx });
  expect(change).toHaveBeenCalledWith(tx, { actor, workspaceId }, body);
  const grants = { read: true, write: false, generate: false, version: 3 };
  inspect.mockResolvedValue(grants);
  const response = await get();
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect((await response.json()).data).toEqual(grants);
  expect(inspect).toHaveBeenCalledWith(
    tx,
    { actor, workspaceId },
    body.actorId,
  );
});

it("rejects unauthenticated requests and preserves owner and version errors", async () => {
  requireActor.mockRejectedValue(
    new IdentityError("UNAUTHENTICATED", "Sign in"),
  );
  expect((await get()).status).toBe(401);
  expect((await post()).status).toBe(401);
  expect(change).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();
  requireActor.mockResolvedValue(actor);
  change
    .mockRejectedValueOnce(new IdentityError("FORBIDDEN", "Denied"))
    .mockRejectedValueOnce(new IdentityError("CONFLICT", "Refresh"));
  expect((await post()).status).toBe(403);
  expect((await post()).status).toBe(409);
});

it("rejects foreign origins, invalid media types and oversized streamed requests", async () => {
  expect((await post(body, { origin: "https://foreign.example" })).status).toBe(
    403,
  );
  expect((await post(body, { "sec-fetch-site": "same-site" })).status).toBe(
    403,
  );
  expect((await post(body, { "content-type": "text/plain" })).status).toBe(415);
  expect((await post("a".repeat(16385))).status).toBe(413);
  expect(change).not.toHaveBeenCalled();
});

it("rejects ambiguous scope, forged approvers and non-boolean grants", async () => {
  for (const change of [
    { actor },
    { workspaceId },
    { ownerUserId: actor.userId },
    { clerkUserId: actor.clerkUserId },
    { actorId: "bad" },
    { read: "true" },
    { write: undefined },
    { expectedVersion: -1 },
    { expectedVersion: 2147483647 },
  ])
    expect((await post({ ...body, ...change })).status).toBe(400);
  expect((await post("{")).status).toBe(400);
  expect((await post(body, {}, `&workspaceId=${randomUUID()}`)).status).toBe(
    400,
  );
  expect((await GET(new Request(url))).status).toBe(400);
  expect(
    (
      await GET(
        new Request(`${url}&actorId=${body.actorId}&actorId=${randomUUID()}`),
      )
    ).status,
  ).toBe(400);
  expect(change).not.toHaveBeenCalled();
  expect(inspect).not.toHaveBeenCalled();
});
