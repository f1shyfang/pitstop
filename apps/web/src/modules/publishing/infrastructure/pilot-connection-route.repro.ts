import { afterEach, expect, it, vi } from "vitest";

const context = vi.hoisted(() => ({
  owner: {
    userId: "10000000-0000-4000-8000-000000000002",
    clerkUserId: "repro-owner",
    sessionId: "repro-session",
  },
  write: vi.fn(),
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => context.owner,
}));
vi.mock("@/lib/auth/workspace", () => ({
  withWorkspaceMutation: async (
    _actor: unknown,
    workspaceId: string,
    _role: string,
    run: (tx: unknown, current: unknown) => unknown,
  ) => run({}, { actor: context.owner, workspaceId, role: "owner" }),
}));
vi.mock("./repository", () => ({
  PublishingRepository: class {
    createOAuthFlow = context.write;
  },
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("the configured default connection route can start existing-account pilot OAuth", async () => {
  vi.stubEnv("APP_ORIGIN", "https://local.test");
  vi.stubEnv("GOOGLE_CLIENT_ID", "synthetic-client-id");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "synthetic-client-secret");
  vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "synthetic-key");
  vi.stubEnv(
    "PUBLISHING_KEYRING_KEYS",
    JSON.stringify({
      "synthetic-key": Buffer.alloc(32, 31).toString("base64"),
    }),
  );
  const fetcher = vi.fn(() => {
    throw new Error("no provider call permitted in route reproduction");
  });
  vi.stubGlobal("fetch", fetcher);
  const { POST } = await import(
    "@/app/api/publishing/workspaces/[workspaceId]/connections/[provider]/route"
  );
  const response = await POST(
    new Request(
      "https://local.test/api/publishing/workspaces/10000000-0000-4000-8000-000000000001/connections/youtube",
      {
        method: "POST",
        headers: {
          origin: "https://local.test",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: "{}",
      },
    ),
  );
  const body = await response.json();
  console.info(
    "PUBLISHING_DEFAULT_ROUTE_REPRO",
    JSON.stringify({
      status: response.status,
      error: body.error,
      flowWrites: context.write.mock.calls.length,
      providerCalls: fetcher.mock.calls.length,
    }),
  );
  expect(response.status).toBe(200);
});
