import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";
import { revisionCommand } from "./revision-commands";

vi.mock("@/lib/db", () => ({
  getDb: () => ({
    transaction: async (run: (tx: unknown) => Promise<unknown>) => run({}),
  }),
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => {
    throw new IdentityError("UNAUTHENTICATED", "Sign in.");
  },
}));
const ctx = { params: Promise.resolve({ id: "id" }) };
const origin = "https://studio.example";
const url = `${origin}/api/creative/social-posts/revisions/id/accept`;
const headers = {
  origin,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const data = {
  workspaceId: randomUUID(),
  operationId: randomUUID(),
  expectedSelectionVersion: 1,
  acknowledgements: [],
};
beforeEach(() => {
  vi.stubEnv("APP_ORIGIN", origin);
});
afterEach(() => vi.unstubAllEnvs());
it("rejects cross-origin commands before touching the database", async () => {
  const result = await revisionCommand("accept")(
    new Request(url, {
      method: "POST",
      headers: { ...headers, origin: "https://foreign.example" },
      body: JSON.stringify(data),
    }),
    ctx,
  );
  expect(result.status).toBe(403);
  expect(result.headers.get("Cache-Control")).toBe("private, no-store");
});
it("rejects signed-out reads and writes without leaking the source", async () => {
  for (const result of [
    await revisionCommand("read")(
      new Request(`${url}?workspaceId=${data.workspaceId}`),
      ctx,
    ),
    await revisionCommand("accept")(
      new Request(url, { method: "POST", headers, body: JSON.stringify(data) }),
      ctx,
    ),
  ]) {
    expect(result.status).toBe(401);
    expect(await result.json()).toEqual({ error: { code: "UNAUTHENTICATED" } });
  }
});
it("refuses repeated workspace queries and oversized bodies", async () => {
  expect(
    (
      await revisionCommand("read")(
        new Request(`${url}?workspaceId=a&workspaceId=b`),
        ctx,
      )
    ).status,
  ).toBe(400);
  expect(
    (
      await revisionCommand("edit")(
        new Request(url, {
          method: "PATCH",
          headers,
          body: "a".repeat(131073),
        }),
        ctx,
      )
    ).status,
  ).toBe(413);
});
