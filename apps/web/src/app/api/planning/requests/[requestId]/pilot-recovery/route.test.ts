import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { IdentityError } from "@/lib/api/errors";

const mocks = vi.hoisted(() => ({
  actor: vi.fn(),
  workspace: vi.fn(),
  recover: vi.fn(),
}));

vi.mock("@/lib/auth/actor", () => ({ requireActor: mocks.actor }));
vi.mock("@/lib/auth/workspace", () => ({ requireWorkspace: mocks.workspace }));
vi.mock(
  "@/modules/planning/infrastructure/pilot-relay-executor",
  async (original) => ({
    ...(await original<object>()),
    createPilotPlanningRelayExecutor: () => ({
      reconcileOriginalAsCurrentOwner: mocks.recover,
    }),
  }),
);

import { POST } from "./route";

const origin = "https://slowlane.example";
const workspaceId = "20000000-0000-4000-8000-000000000001";
const requestId = "30000000-0000-4000-8000-000000000001";

function recover(
  body: unknown = { mode: "status", expectedAttempt: 1 },
  callerOrigin = origin,
) {
  return POST(
    new Request(
      `${origin}/api/planning/requests/${requestId}/pilot-recovery?workspaceId=${workspaceId}`,
      {
        method: "POST",
        headers: {
          origin: callerOrigin,
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
    ),
    { params: Promise.resolve({ requestId }) },
  );
}

beforeEach(() => {
  vi.stubEnv("APP_ORIGIN", origin);
  vi.stubEnv("INTERNAL_JOB_TOKEN", "controlled-planning-runner-token-012345");
  vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
  mocks.actor.mockResolvedValue({ userId: "owner" });
  mocks.workspace.mockResolvedValue({ role: "owner" });
  mocks.recover.mockResolvedValue({
    kind: "completion_observed",
    observationId: "internal-observation",
  });
});

afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
});

it("keeps cross-origin requests outside the recovery path", async () => {
  expect((await recover(undefined, "https://another.example")).status).toBe(
    403,
  );
  expect(mocks.actor).not.toHaveBeenCalled();
  expect(mocks.recover).not.toHaveBeenCalled();
});

it("checks owner authorization before using runner configuration", async () => {
  vi.stubEnv("INTERNAL_JOB_TOKEN", undefined);
  mocks.workspace.mockRejectedValue(
    new IdentityError("FORBIDDEN", "Owner required."),
  );
  expect((await recover()).status).toBe(403);
  expect(mocks.workspace).toHaveBeenCalledWith(
    { userId: "owner" },
    workspaceId,
    "owner",
  );
  expect(mocks.recover).not.toHaveBeenCalled();
});

it.each([
  { mode: "prepare", expectedAttempt: 1 },
  { mode: "status" },
  { mode: "seal", expectedAttempt: 2, operationId: requestId },
])("rejects invalid recovery input %j", async (body) => {
  expect((await recover(body)).status).toBe(400);
  expect(mocks.recover).not.toHaveBeenCalled();
});

it("passes the exact request attempt to recovery and returns only its disposition", async () => {
  const response = await recover({ mode: "status", expectedAttempt: 2 });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect((await response.json()).data).toEqual({ kind: "completion_observed" });
  expect(mocks.recover).toHaveBeenCalledWith({
    workspaceId,
    requestId,
    mode: "status",
    expectedAttempt: 2,
  });
});
