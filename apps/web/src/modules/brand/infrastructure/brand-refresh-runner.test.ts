import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import {
  type BrandRefreshRunnerAuth,
  DurableBrandRefreshRunner,
} from "./brand-refresh-runner";
import type { BrandRefreshJobs, RefreshJobRecord } from "./refresh-jobs";

const candidate = {
  id: "00000000-0000-4000-8000-000000000301",
  workspaceId: "00000000-0000-4000-8000-000000000302",
  initiatorUserId: "00000000-0000-4000-8000-000000000303",
};
const record: RefreshJobRecord = {
  id: candidate.id,
  workspaceId: candidate.workspaceId,
  initiatedBy: candidate.initiatorUserId,
  profileId: "00000000-0000-4000-8000-000000000304",
  websiteSnapshot: "https://example.com/",
  baseKnowledgeRevision: 1,
  jobRevision: 2,
  status: "running",
  attemptCount: 1,
  claimToken: "00000000-0000-4000-8000-000000000305",
  leaseExpiresAt: new Date(Date.now() + 60_000),
};
const extraction: import("./safe-website-extractor").WebsiteExtraction = {
  adapterVersion: "test",
  sourceUrl: "https://example.com/",
  retrievedAt: new Date().toISOString(),
  suggestions: [],
};

function setup(
  options: {
    authorized?: boolean;
    revokeInExtract?: boolean;
    complete?: boolean;
    now?: () => number;
  } = {},
) {
  let authorized = options.authorized ?? true;
  const jobs = {
    queueMetrics: vi.fn(async () => ({
      active: 1,
      runnable: 1,
      delayed: 0,
      oldestRunnableMs: 1,
    })),
    candidates: vi.fn(async () => [candidate]),
    claimInTransaction: vi.fn(async () => ({ job: record, expired: false })),
    completeInTransaction: vi.fn(async () => options.complete ?? true),
    failInTransaction: vi.fn(async () => true),
  } as unknown as BrandRefreshJobs;
  const auth: BrandRefreshRunnerAuth = {
    requireCapability: vi.fn(
      () => ({ purpose: "brand.jobs.run" }) as ServiceCapability,
    ),
    withWorkspaceMutation: vi.fn(async (_capability, scopedJob, _role, run) => {
      if (
        !authorized ||
        scopedJob.workspaceId !== candidate.workspaceId ||
        scopedJob.initiatorUserId !== candidate.initiatorUserId
      )
        throw new Error("membership revoked");
      return run({} as AppTx);
    }),
  };
  const extract = vi.fn(async () => {
    if (options.revokeInExtract) authorized = false;
    return extraction;
  });
  return {
    runner: new DurableBrandRefreshRunner(
      jobs,
      extract,
      options.now ?? (() => 0),
      auth,
      async () => undefined,
    ),
    jobs,
    auth,
    extract,
  };
}

describe("DurableBrandRefreshRunner authorization and fencing", () => {
  afterEach(() => vi.restoreAllMocks());
  it("reports offered counts only on a committed completion and survives a failed queue observation", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    for (const complete of [true, false]) {
      const { runner, extract, jobs } = setup({ complete });
      vi.mocked(jobs.queueMetrics).mockRejectedValueOnce(new Error("secret"));
      extract.mockResolvedValueOnce({
        ...extraction,
        suggestions: [
          {
            field: "name",
            value: "secret",
            id: candidate.id,
            sourceUrl: "https://secret.test",
            retrievedAt: extraction.retrievedAt,
          },
        ],
      });
      await runner.run(new Request("https://internal.test"), 1);
    }
    const events = log.mock.calls.map(([line]) => JSON.parse(line));
    expect(events).toMatchObject([
      { event: "refresh_queue_unavailable" },
      { event: "refresh_sweep", succeeded: 1, offeredSuggestionCount: 1 },
      { event: "refresh_queue_unavailable" },
      { event: "refresh_sweep", fenced: 1 },
    ]);
    expect(events[3]).not.toHaveProperty("offeredSuggestionCount");
    expect(JSON.stringify(events)).not.toContain("secret");
  });

  it("processes work while a queue sample stalls and bounds outstanding samples across sweeps", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { jobs, runner } = setup();
    const request = new Request("https://internal.test");
    const held =
      Promise.withResolvers<
        Awaited<ReturnType<BrandRefreshJobs["queueMetrics"]>>
      >();
    vi.mocked(jobs.queueMetrics).mockReturnValueOnce(held.promise);
    vi.useFakeTimers();
    try {
      const first = runner.run(request, 1);
      await vi.advanceTimersByTimeAsync(0);
      expect(jobs.completeInTransaction).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1000);
      await expect(first).resolves.toMatchObject({ succeeded: 1 });
      await expect(runner.run(request, 1)).resolves.toMatchObject({
        succeeded: 1,
      });
      expect(jobs.queueMetrics).toHaveBeenCalledOnce();
      held.reject(new Error("late failure"));
      await vi.advanceTimersByTimeAsync(0);
      await runner.run(request, 1);
      expect(jobs.queueMetrics).toHaveBeenCalledTimes(2);
      const events = log.mock.calls.map(([line]) => JSON.parse(line));
      expect(
        events.filter(({ event }) => event === "refresh_queue_unavailable"),
      ).toHaveLength(2);
      expect(
        events.filter(({ event }) => event === "refresh_queue"),
      ).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("reports an unavailable sweep when candidate lookup exhausts the work budget", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    let time = 0;
    const { jobs, runner } = setup({ now: () => time });
    vi.mocked(jobs.candidates).mockImplementationOnce(async () => {
      time += 18_000;
      return [candidate];
    });
    await expect(
      runner.run(new Request("https://internal.test"), 1),
    ).rejects.toMatchObject({
      status: 503,
    });
    expect(jobs.claimInTransaction).not.toHaveBeenCalled();
    const sweeps = log.mock.calls
      .map(([line]) => JSON.parse(line))
      .filter(({ event }) => event === "refresh_sweep");
    expect(sweeps).toMatchObject([{ outcome: "unavailable", claimed: 0 }]);
  });

  it("rejects capability failure before looking up or mutating jobs", async () => {
    const setupValue = setup();
    vi.mocked(setupValue.auth.requireCapability).mockImplementation(() => {
      throw new Error("service capability denied");
    });
    await expect(
      setupValue.runner.run(new Request("https://internal.test"), 1),
    ).rejects.toThrow("service capability denied");
    expect(setupValue.jobs.queueMetrics).not.toHaveBeenCalled();
    expect(setupValue.jobs.candidates).not.toHaveBeenCalled();
    expect(setupValue.jobs.claimInTransaction).not.toHaveBeenCalled();
  });

  it("rechecks membership after provider work and fences revoked initiators", async () => {
    const setupValue = setup({ revokeInExtract: true });
    const result = await setupValue.runner.run(
      new Request("https://internal.test"),
      1,
    );
    expect(result).toEqual({ claimed: 1, succeeded: 0, failed: 0, fenced: 1 });
    expect(setupValue.extract).toHaveBeenCalledOnce();
    expect(setupValue.jobs.completeInTransaction).not.toHaveBeenCalled();
  });

  it("does not publish a stale completion after the lease fencing token loses", async () => {
    const setupValue = setup({ complete: false });
    const result = await setupValue.runner.run(
      new Request("https://internal.test"),
      1,
    );
    expect(result).toEqual({ claimed: 1, succeeded: 0, failed: 0, fenced: 1 });
    expect(setupValue.jobs.completeInTransaction).toHaveBeenCalledOnce();
  });

  it("does not call the extractor when membership is already revoked", async () => {
    const setupValue = setup({ authorized: false });
    const result = await setupValue.runner.run(
      new Request("https://internal.test"),
      1,
    );
    expect(result).toMatchObject({
      claimed: 0,
      succeeded: 0,
      failed: 0,
      fenced: 1,
    });
    expect(setupValue.extract).not.toHaveBeenCalled();
  });

  it("limits every invocation to one candidate even when a larger batch is requested", async () => {
    const setupValue = setup();
    vi.mocked(setupValue.jobs.candidates).mockResolvedValue([
      candidate,
      { ...candidate, id: "00000000-0000-4000-8000-000000000399" },
    ]);

    await setupValue.runner.run(new Request("https://internal.test"), 10);

    expect(setupValue.jobs.candidates).toHaveBeenCalledWith(1);
    expect(setupValue.jobs.claimInTransaction).toHaveBeenCalledOnce();
    expect(setupValue.extract).toHaveBeenCalledOnce();
  });
});
