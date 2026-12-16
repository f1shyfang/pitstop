import { describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import { IntelligenceError } from "../domain/errors";
import type { AppTxExecutor } from "../infrastructure/drizzle-repository";
import {
  createAudienceOpportunityService,
  type OpportunityReference,
  type OpportunityRepository,
} from "./audience-opportunities";

const tx = {} as AppTxExecutor;
const current = {
  workspaceId: "10000000-0000-4000-8000-000000000001",
  actor: { userId: "10000000-0000-4000-8000-000000000002" },
  role: "owner",
} as WorkspaceContext;
const input = {
  audienceId: "10000000-0000-4000-8000-000000000003",
  expectedAudienceVersion: 1,
  insightId: "10000000-0000-4000-8000-000000000004",
  expectedInsightVersion: 2,
};
const ref: OpportunityReference = {
  id: "10000000-0000-4000-8000-000000000005",
  version: 1,
  status: "active",
  audienceId: input.audienceId,
  audienceVersion: 1,
  insightId: input.insightId,
  insightVersion: 2,
};
function fixture() {
  const order: string[] = [];
  const repository: OpportunityRepository = {
    lockWorkspace: vi.fn(async () => {
      order.push("fence");
    }),
    requireDestinationDrained: vi.fn(async () => {
      order.push("pending");
    }),
    resolveProducers: vi.fn(async () => {
      order.push("producers");
      return {
        audienceId: ref.audienceId,
        audienceVersion: 1,
        insightId: ref.insightId,
        insightVersion: 2,
        generation: 4,
        sources: [
          { evidenceId: "10000000-0000-4000-8000-000000000006", revision: 1 },
        ],
      };
    }),
    read: vi.fn(async () => ref),
    list: vi.fn(async () => [ref]),
    write: vi.fn(async () => {
      order.push("write");
      return ref;
    }),
    archive: vi.fn(async () => ({ ...ref, status: "archived" as const })),
  };
  const readiness = {
    requireReady: vi.fn(async () => {
      order.push("readiness");
    }),
  };
  return {
    repository,
    readiness,
    order,
    service: createAudienceOpportunityService(repository, readiness),
  };
}
describe("audience opportunity private contract", () => {
  it("defaults to unavailable before creating", async () => {
    const f = fixture();
    await expect(
      createAudienceOpportunityService(f.repository).linkAudienceOpportunity(
        tx,
        current,
        input,
      ),
    ).rejects.toMatchObject({ reason: "planning_consumer_unbound" });
    expect(f.repository.write).not.toHaveBeenCalled();
  });
  it("orders fence readiness pending producers write", async () => {
    const f = fixture();
    expect(await f.service.linkAudienceOpportunity(tx, current, input)).toEqual(
      ref,
    );
    expect(f.order).toEqual([
      "fence",
      "readiness",
      "pending",
      "producers",
      "write",
    ]);
  });
  it("pending destination cannot be waived", async () => {
    const f = fixture();
    vi.mocked(f.repository.requireDestinationDrained).mockRejectedValue(
      new IntelligenceError("unavailable", "planning_invalidation_pending"),
    );
    await expect(
      f.service.linkAudienceOpportunity(tx, current, input),
    ).rejects.toMatchObject({ reason: "planning_invalidation_pending" });
    expect(f.repository.write).not.toHaveBeenCalled();
  });
  for (const operation of ["link", "revalidate", "archive"])
    it(`member cannot ${operation}`, async () => {
      const f = fixture();
      const member = { ...current, role: "member" } as WorkspaceContext;
      const call =
        operation === "link"
          ? f.service.linkAudienceOpportunity(tx, member, input)
          : operation === "revalidate"
            ? f.service.revalidateAudienceOpportunity(tx, member, {
                ...input,
                opportunityId: ref.id,
                expectedVersion: 1,
              })
            : f.service.archiveAudienceOpportunity(tx, member, {
                opportunityId: ref.id,
                expectedVersion: 1,
              });
      await expect(call).rejects.toMatchObject({ reason: "owner_required" });
      expect(f.repository.lockWorkspace).not.toHaveBeenCalled();
    });
  it("passes exact expected version on revalidation", async () => {
    const f = fixture();
    await f.service.revalidateAudienceOpportunity(tx, current, {
      ...input,
      opportunityId: ref.id,
      expectedVersion: 7,
    });
    expect(f.repository.write).toHaveBeenCalledWith(
      tx,
      current.workspaceId,
      current.actor.userId,
      expect.objectContaining(input),
      { id: ref.id, version: 7 },
    );
  });
  it("archive does not require consumer readiness", async () => {
    const f = fixture();
    await createAudienceOpportunityService(
      f.repository,
    ).archiveAudienceOpportunity(tx, current, {
      opportunityId: ref.id,
      expectedVersion: 1,
    });
    expect(f.repository.archive).toHaveBeenCalled();
    expect(f.readiness.requireReady).not.toHaveBeenCalled();
  });
  for (const status of ["stale", "archived"] as const)
    it(`does not resolve ${status}`, async () => {
      const f = fixture();
      vi.mocked(f.repository.read).mockResolvedValue({ ...ref, status });
      await expect(
        f.service.resolveAudienceOpportunity(tx, current, {
          id: ref.id,
          version: 1,
          destination: "planning",
        }),
      ).rejects.toMatchObject({ reason: "opportunity_not_current" });
      expect(f.repository.resolveProducers).not.toHaveBeenCalled();
    });
  it("does not resolve old opportunity version", async () => {
    const f = fixture();
    await expect(
      f.service.resolveAudienceOpportunity(tx, current, {
        id: ref.id,
        version: 2,
        destination: "planning",
      }),
    ).rejects.toMatchObject({ reason: "opportunity_not_current" });
  });
  it("returns only identity lineage", async () => {
    const f = fixture();
    const resolved = await f.service.resolveAudienceOpportunity(tx, current, {
      id: ref.id,
      version: 1,
      destination: "planning",
    });
    expect(Object.keys(resolved).sort()).toEqual([
      "audienceId",
      "audienceVersion",
      "generation",
      "insightId",
      "insightVersion",
      "opportunityId",
      "opportunityVersion",
      "sources",
    ]);
  });
  it("preserves readable metadata with unbound availability false", async () => {
    const f = fixture();
    expect(
      await createAudienceOpportunityService(f.repository).read(
        tx,
        current,
        ref.id,
      ),
    ).toEqual({ ...ref, available: false });
  });
  it("does not hide infrastructure failure", async () => {
    const f = fixture();
    vi.mocked(f.repository.resolveProducers).mockRejectedValue(
      new Error("db connection"),
    );
    await expect(f.service.read(tx, current, ref.id)).rejects.toThrow(
      "db connection",
    );
  });
});
