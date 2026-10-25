import { describe, expect, it } from "vitest";
import {
  AdvertisingDependencyUnavailableError,
  AdvertisingValidationError,
} from "../domain/advertising";
import type {
  ExpectedRemoteHierarchy,
  RemoteHierarchyInspection,
} from "../domain/provider";
import {
  type ActivationEligibility,
  confirmActivation,
  createActivationReview,
} from "./activation";

const now = new Date("2030-04-01T00:00:00.000Z");
const expected: ExpectedRemoteHierarchy = {
  accountLocalId: "00000000-0000-4000-8000-000000000003",
  accountId: "act_123456",
  campaignId: "100001",
  campaignObjective: "OUTCOME_TRAFFIC",
  timezone: "UTC",
  budgetMode: "daily",
  amountMinor: "10000",
  currency: "USD",
  startsAt: "2030-05-01T00:00:00.000Z",
  endsAt: "2030-05-07T00:00:00.000Z",
  dependencyVersions: {},
  adSets: [
    {
      id: "200001",
      startsAt: "2030-05-01T00:00:00.000Z",
      endsAt: "2030-05-07T00:00:00.000Z",
      optimizationGoal: "LINK_CLICKS",
      billingEvent: "IMPRESSIONS",
      promotedObject: null,
      providerTargeting: {},
      ads: [
        {
          id: "300001",
          creativeId: "400001",
          creative: {
            name: "Primary",
            pageId: "page-1",
            imageHash: "image-1",
            message: "Approved",
            destinationUrl: "https://example.com",
            creativeReference: null,
            creativeVersion: null,
          },
        },
      ],
    },
  ],
};
const eligibility: ActivationEligibility = {
  workspaceId: "00000000-0000-4000-8000-000000000001",
  actorId: "00000000-0000-4000-8000-000000000002",
  campaign: {
    id: "00000000-0000-4000-8000-000000000004",
    workspaceId: "00000000-0000-4000-8000-000000000001",
    accountId: "00000000-0000-4000-8000-000000000003",
    name: "Spring sale",
    objective: "OUTCOME_TRAFFIC",
    lifecycle: "accepted",
    revision: 4,
    budgetMode: "daily",
    amountMinor: "10000",
    currency: "USD",
    startsAt: "2030-05-01T00:00:00.000Z",
    endsAt: "2030-05-07T00:00:00.000Z",
    timezone: "UTC",
  },
  creationOperationId: "00000000-0000-4000-8000-000000000005",
  creationOperationState: "accepted",
  activationState: "not_requested",
  accountRevision: 2,
  connectionRevision: 3,
  connectionReady: true,
  dependenciesReady: true,
  dependencyVersions: {},
  now,
};
const inspection: RemoteHierarchyInspection = {
  complete: true,
  observedAt: "2030-04-01T00:00:00.000Z",
  fingerprint: "a".repeat(64),
  campaignStatus: "PAUSED",
  blockers: [],
  membership: { adSetIds: ["200001"], adIds: ["300001"] },
};

function expectCode(run: () => unknown, code: string) {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(AdvertisingValidationError);
    expect((error as AdvertisingValidationError).issues[0]?.code).toBe(code);
    return;
  }
  throw new Error("Expected activation command to fail with " + code);
}

describe("separately confirmed activation", () => {
  it("creates an actor-bound short-lived review from a complete paused hierarchy", () => {
    const review = createActivationReview({
      eligibility,
      expected,
      inspection,
      reviewId: "review-1",
    });
    expect(review.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
    expect(review.actorId).toBe(eligibility.actorId);
    expect(review.creationOperationId).toBe(eligibility.creationOperationId);
    expect(review.expiresAt).toBe("2030-04-01T00:10:00.000Z");
    expect(review.inventory).toEqual(inspection.membership);
  });

  it("queues an independent activate operation only after a fresh exact hierarchy check", () => {
    const review = createActivationReview({
      eligibility,
      expected,
      inspection,
      reviewId: "review-1",
    });
    const operation = confirmActivation({
      review,
      eligibility,
      expected,
      freshInspection: {
        ...inspection,
        observedAt: "2030-04-01T00:01:00.000Z",
      },
      requestKey: "activation-request-key-001",
      operationId: "operation-1",
    });
    expect(operation).toMatchObject({
      kind: "activate",
      state: "queued",
      creationOperationId: eligibility.creationOperationId,
      reviewId: "review-1",
    });
    expect(operation.snapshotHash).toBe(review.snapshotHash);
    expect(operation.requestHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("blocks activation without accepted paused creation, with stale status, or incomplete pages", () => {
    expectCode(
      () =>
        createActivationReview({
          eligibility: { ...eligibility, creationOperationState: "pending" },
          expected,
          inspection,
          reviewId: "review-1",
        }),
      "paused_creation_required",
    );
    expectCode(
      () =>
        createActivationReview({
          eligibility,
          expected,
          inspection: { ...inspection, campaignStatus: "ACTIVE" },
          reviewId: "review-1",
        }),
      "campaign_not_paused",
    );
    expectCode(
      () =>
        createActivationReview({
          eligibility,
          expected,
          inspection: { ...inspection, complete: false, membership: null },
          reviewId: "review-1",
        }),
      "provider_verification_incomplete",
    );
  });

  it("requires the reviewed interval and dependency versions to match accepted creation", () => {
    expectCode(
      () =>
        createActivationReview({
          eligibility,
          expected: { ...expected, startsAt: "2030-05-02T00:00:00.000Z" },
          inspection,
          reviewId: "review-1",
        }),
      "schedule_snapshot_mismatch",
    );
    expectCode(
      () =>
        createActivationReview({
          eligibility: {
            ...eligibility,
            dependencyVersions: { creative: "old" },
          },
          expected: {
            ...expected,
            dependencyVersions: { creative: "current" },
          },
          inspection,
          reviewId: "review-1",
        }),
      "dependency_version_mismatch",
    );
  });

  it("rejects changed provider membership, revision, actor, expired review, or a reused activation", () => {
    const review = createActivationReview({
      eligibility,
      expected,
      inspection,
      reviewId: "review-1",
    });
    expectCode(
      () =>
        confirmActivation({
          review,
          eligibility,
          expected,
          freshInspection: { ...inspection, fingerprint: "b".repeat(64) },
          requestKey: "activation-request-key-001",
          operationId: "operation-2",
        }),
      "provider_hierarchy_changed",
    );
    expectCode(
      () =>
        confirmActivation({
          review,
          eligibility: { ...eligibility, actorId: "other-actor" },
          expected,
          freshInspection: inspection,
          requestKey: "activation-request-key-001",
          operationId: "operation-2",
        }),
      "review_binding_mismatch",
    );
    expectCode(
      () =>
        confirmActivation({
          review,
          eligibility: {
            ...eligibility,
            now: new Date("2030-04-01T00:11:00.000Z"),
          },
          expected,
          freshInspection: inspection,
          requestKey: "activation-request-key-001",
          operationId: "operation-2",
        }),
      "review_expired",
    );
    expectCode(
      () =>
        createActivationReview({
          eligibility: { ...eligibility, activationState: "accepted" },
          expected,
          inspection,
          reviewId: "review-2",
        }),
      "already_activated",
    );
  });

  it("rejects an elapsed or offsetless campaign schedule and unavailable owner checks", () => {
    expectCode(
      () =>
        createActivationReview({
          eligibility: {
            ...eligibility,
            campaign: {
              ...eligibility.campaign,
              startsAt: "2030-03-31T12:00:00",
              endsAt: "2030-05-07T00:00:00Z",
            },
          },
          expected,
          inspection,
          reviewId: "review-1",
        }),
      "schedule_expired",
    );
    expect(() =>
      createActivationReview({
        eligibility: { ...eligibility, dependenciesReady: false },
        expected,
        inspection,
        reviewId: "review-1",
      }),
    ).toThrow(AdvertisingDependencyUnavailableError);
  });
});
