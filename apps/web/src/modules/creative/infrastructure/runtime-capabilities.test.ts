import { afterEach, expect, it, vi } from "vitest";
import { getCreativeRuntime } from "./runtime";

const { query, transport } = vi.hoisted(() => ({
  query: vi.fn(() => {
    throw new Error("Capability reads must not query the test database");
  }),
  transport: vi.fn(() => {
    throw new Error("Capability reads must not contact a provider");
  }),
}));
vi.mock("@/lib/db", () => ({
  getDb: () => ({ execute: query, transaction: query }),
}));
vi.mock("./shared-identity", () => ({
  sharedCreativeIdentity: {
    withWorkspaceRead: async (
      _request: Request,
      run: (principal: unknown, tx: unknown) => Promise<unknown>,
    ) =>
      run(
        {
          workspaceId: "checked-workspace",
          actorId: "checked-member",
          permissions: new Set(["read"]),
        },
        {},
      ),
  },
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("reports the default composition's disabled Wall of Text capability as a static image", async () => {
  // Actual default composition and mounted capability handler; Identity and
  // database access are controlled boundary seams. No adapter executes I/O.
  vi.stubEnv(
    "DATABASE_URL",
    "postgres://unused.invalid/test_capability_metadata",
  );
  vi.stubEnv("INTERNAL_JOB_TOKEN", "");
  vi.stubGlobal("fetch", transport);
  const runtime = getCreativeRuntime();
  if (!runtime) throw new Error("Default Creative composition is unavailable");
  const response = await runtime.generation.GETCapabilities(
    new Request("https://slowlane.invalid/api/creative/capabilities"),
  );
  expect(response.status).toBe(200);
  const capabilities = (await response.json()).data.capabilities;
  expect(
    capabilities.filter(
      (item: { formatKey: string }) => item.formatKey === "wall-of-text",
    ),
  ).toEqual([
    expect.objectContaining({
      formatKey: "wall-of-text",
      modeKey: "image",
      available: false,
      reason:
        "Wall of Text static image composition is unavailable. You can save an image draft; generation is not enabled.",
    }),
  ]);
  expect(query).not.toHaveBeenCalled();
  expect(transport).not.toHaveBeenCalled();
});
