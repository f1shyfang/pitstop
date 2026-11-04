import { afterEach, describe, expect, it, vi } from "vitest";

const dependencies = vi.hoisted(() => ({
  requireActor: vi.fn(),
  withWorkspaceMutation: vi.fn(),
  createPublishingMediaPort: vi.fn(),
  createSchedulingService: vi.fn(),
  reviewReschedule: vi.fn(),
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: dependencies.requireActor,
}));
vi.mock("@/lib/auth/workspace", () => ({
  withWorkspaceMutation: dependencies.withWorkspaceMutation,
}));
vi.mock("@/modules/creative/infrastructure/publishing-media", () => ({
  createPublishingMediaPort: dependencies.createPublishingMediaPort,
  distributionDisclosurePolicy: { mandatory: [] },
}));
vi.mock("@/modules/creative/infrastructure/distribution-media", () => ({
  releasePublishingDistributionRetention: vi.fn(),
}));
vi.mock("@/modules/billing/infrastructure/consumer-runtime", () => ({
  createBillingConsumerRuntime: () => ({
    publishing: { requireEntitlement: vi.fn() },
  }),
}));
vi.mock("@/modules/planning/infrastructure/campaign-review-references", () => ({
  createPlanningReviewReferences: vi.fn(),
}));
vi.mock("@/modules/planning/infrastructure/planning-sql-connection", () => ({
  rowsFromExecution: vi.fn(),
}));
vi.mock("./application/scheduling", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("./application/scheduling")>();
  return {
    ...original,
    createSchedulingService: dependencies.createSchedulingService,
  };
});

import { reviewPlacementReschedule } from "./scheduling-composition";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const actor = {
  userId: "10000000-0000-4000-8000-000000000001",
  kind: "user" as const,
};
const context = { workspaceId, actor, role: "member" };
const input = {
  requestKey: "20000000-0000-4000-8000-000000000001",
  placementId: "30000000-0000-4000-8000-000000000001",
  expectedRevision: 2,
  localDateTime: "2026-11-10T10:30",
  timeZone: "Australia/Sydney",
};
const originalFlag = process.env.PUBLISHING_RESCHEDULE_ENABLED;

afterEach(() => {
  vi.clearAllMocks();
  if (originalFlag === undefined)
    delete process.env.PUBLISHING_RESCHEDULE_ENABLED;
  else process.env.PUBLISHING_RESCHEDULE_ENABLED = originalFlag;
});

describe("Publishing reschedule composition rollout guard", () => {
  it("defaults disabled after fresh member authorization", async () => {
    delete process.env.PUBLISHING_RESCHEDULE_ENABLED;
    dependencies.requireActor.mockResolvedValue(actor);
    dependencies.withWorkspaceMutation.mockImplementation(
      async (_actor, _workspaceId, role, run) => {
        expect(role).toBe("member");
        return run({}, context);
      },
    );
    await expect(
      reviewPlacementReschedule(workspaceId, input),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    expect(dependencies.requireActor).toHaveBeenCalledOnce();
    expect(dependencies.createSchedulingService).not.toHaveBeenCalled();
  });

  it("routes enabled requests through current member authorization and the service", async () => {
    process.env.PUBLISHING_RESCHEDULE_ENABLED = "true";
    dependencies.requireActor.mockResolvedValue(actor);
    dependencies.withWorkspaceMutation.mockImplementation(
      async (_actor, _workspaceId, _role, run) => run({}, context),
    );
    dependencies.createPublishingMediaPort.mockReturnValue({
      release: vi.fn(),
    });
    dependencies.createSchedulingService.mockReturnValue({
      reviewReschedule: dependencies.reviewReschedule,
    });
    dependencies.reviewReschedule.mockResolvedValue({ state: "draft" });
    await expect(
      reviewPlacementReschedule(workspaceId, input),
    ).resolves.toEqual({
      state: "draft",
    });
    expect(dependencies.withWorkspaceMutation).toHaveBeenCalledOnce();
    expect(dependencies.reviewReschedule).toHaveBeenCalledWith(
      {},
      context,
      input,
    );
  });

  it("authorizes each replay before consulting the command receipt", async () => {
    process.env.PUBLISHING_RESCHEDULE_ENABLED = "true";
    dependencies.requireActor.mockResolvedValue(actor);
    dependencies.withWorkspaceMutation.mockRejectedValue(
      Object.assign(new Error("Current member access required"), {
        code: "NOT_FOUND",
      }),
    );
    await expect(
      reviewPlacementReschedule(workspaceId, input),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(dependencies.createSchedulingService).not.toHaveBeenCalled();
  });
});
