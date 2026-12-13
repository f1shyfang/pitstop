import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { encodePublishingCalendarCursor } from "@/modules/publishing/application/calendar";

const state = vi.hoisted(() => ({
  actorId: "20000000-0000-4000-8000-000000000001",
  allowed: true,
  preference: { timezone: "Australia/Sydney", preferenceVersion: 7 },
  tx: {},
  preferenceRead: vi.fn(),
  projection: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => ({ userId: state.actorId }),
}));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspace: async (_actor: unknown, workspaceId: string) => {
    if (!state.allowed)
      throw Object.assign(new Error("Membership required"), { status: 403 });
    return { workspaceId, role: "member" };
  },
  withWorkspaceMutation: async (
    _actor: unknown,
    workspaceId: string,
    _role: unknown,
    run: (tx: unknown, context: unknown) => Promise<unknown>,
  ) => {
    if (!state.allowed)
      throw Object.assign(new Error("Membership required"), { status: 403 });
    return run(state.tx, {
      workspaceId,
      role: "member",
      actor: { userId: state.actorId },
    });
  },
}));
vi.mock("@/modules/identity/application/actor-timezone", () => ({
  readActorTimeZonePreference: (...args: unknown[]) =>
    state.preferenceRead(...args),
}));
vi.mock(
  "@/modules/publishing/infrastructure/planning-calendar-projection",
  () => ({
    readPlanningCalendarProjection: (...args: unknown[]) =>
      state.projection(...args),
  }),
);

import { GET } from "@/app/api/planning/[...segments]/route";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const secret = "owned-planning-calendar-signing-key-atleast32chars";
beforeEach(() => {
  state.actorId = "20000000-0000-4000-8000-000000000001";
  state.allowed = true;
  state.preference = { timezone: "Australia/Sydney", preferenceVersion: 7 };
  state.preferenceRead.mockImplementation(async () => state.preference);
  state.projection.mockImplementation(async (_tx, input) => ({
    items: [
      {
        source: "publishing",
        id: "30000000-0000-4000-8000-000000000001",
        scheduledAt: input.from,
      },
    ],
    nextCursor: input.cursor
      ? null
      : encodePublishingCalendarCursor(input, {
          scheduledAt: input.from,
          placementId: "30000000-0000-4000-8000-000000000001",
        }),
  }));
  vi.stubEnv("PLANNING_CURSOR_SECRET", secret);
});
afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
async function request(query = "month=2026-03", workspace = workspaceId) {
  const response = await GET(
    new Request(
      `https://app.test/api/planning/calendar?workspaceId=${workspace}&${query}`,
    ),
  );
  return { status: response.status, body: await response.json() };
}
async function data(query = "month=2026-03") {
  const result = await request(query);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  return result.body.data;
}
describe("Planning mounted month delegation scope", () => {
  it("closes query/month/page bounds and rejects invalid stored timezone or revoked membership", async () => {
    for (const query of [
      "",
      "month=1999-12",
      "month=2101-01",
      "month=2026-13",
      "month=2026-3",
      "month=2026-03&pageSize=101",
      "month=2026-03&pageSize=0",
      "month=2026-03&timezone=UTC",
      "month=2026-03&month=2026-03",
      "month=2026-03&from=2026-01-01",
    ])
      expect((await request(query)).status).toBe(422);
    expect(state.projection).not.toHaveBeenCalled();
    state.preference = { timezone: "broken-zone", preferenceVersion: 7 };
    expect((await request()).status).toBe(503);
    state.allowed = false;
    expect((await request()).status).toBe(403);
    expect(state.projection).not.toHaveBeenCalled();
  });
  it("keeps source failure distinct from successful empty coverage and accepts both month boundaries", async () => {
    state.projection.mockResolvedValue({ items: [], nextCursor: null });
    expect(await data("month=2000-01")).toMatchObject({
      items: [],
      nextCursor: null,
      coverage: { publishing: "available" },
    });
    expect(state.projection).toHaveBeenCalledWith(
      state.tx,
      expect.objectContaining({ limit: 25, month: "2000-01" }),
    );
    expect((await request("month=2100-12")).status).toBe(200);
    state.projection.mockRejectedValue(new Error("source unavailable"));
    expect((await request()).status).toBe(503);
  });
});
