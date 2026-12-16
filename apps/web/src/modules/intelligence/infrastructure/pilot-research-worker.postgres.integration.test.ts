import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import { parseResearchKeyring } from "../application/pilot-research-keyring";
import type { AppTxExecutor } from "./drizzle-repository";
import {
  admitPilotCompetitorResearch,
  admitPilotSourceResearch,
} from "./pilot-research-admission";
import {
  openResearchFixture,
  type ResearchFixture,
} from "./pilot-research-protocol.test-fixture";
import { runPilotSourceResearchBatch } from "./pilot-research-worker";

// Only configuration and HTTP transport are controlled. Discovery, real AppTx,
// Identity membership, execution, repository and Pilot verification stay mounted.
const configuration = vi.hoisted(() => ({
  competitor: vi.fn(),
  source: vi.fn(),
}));
vi.mock("./competitor-configuration", () => ({
  readCompetitorConfiguration: configuration.competitor,
}));
vi.mock("./public-source-configuration", () => ({
  readPublicSourceConfiguration: configuration.source,
}));
const url = process.env.PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL;
if (process.env.PILOT_RESEARCH_NATIVE_REQUIRED === "true" && !url)
  throw Error("PILOT_RESEARCH_PROTOCOL_TEST_DATABASE_URL_required");
const native = url ? describe : describe.skip;
const keyring = parseResearchKeyring(
  JSON.stringify({
    active: Buffer.alloc(32, 47).toString("base64url"),
    retained: [],
  }),
);
const revision = "c".repeat(64),
  sourceConfig = {
    metaReady: false,
    tavilyReady: true,
    analysisReady: false,
    workerReady: true,
    privacyReady: true,
    maxCompetitors: 10,
  },
  competitorConfig = { ...sourceConfig, metaReady: true, tavilyReady: false };

native(
  "actual Pilot worker discovery across source and competitor families",
  () => {
    let h: ResearchFixture;
    const sends: string[] = [];
    let unknownPage: string | null = null;
    let nextPage = 100000;
    let adRevision = 1;
    const fetcher: typeof fetch = async (url, init) => {
      const target = new URL(String(url));
      if (target.hostname === "graph.facebook.com") {
        const page = target.searchParams.get("search_page_ids") ?? "";
        sends.push(`meta:${page}`);
        if (page === unknownPage)
          throw Error("controlled unknown native provider result");
        return new Response(
          JSON.stringify({
            data: [
              {
                id: `ad-${page}`,
                ad_snapshot_url: `https://example.test/ad/${page}`,
                ad_creative_bodies: [
                  `Worker observation ${page} revision ${adRevision}`,
                ],
              },
            ],
          }),
        );
      }
      if (target.hostname !== "api.tavily.com")
        throw Error("unexpected provider target");
      const command = JSON.parse(String(init?.body));
      sends.push(`source:${command.query}`);
      return new Response(
        JSON.stringify({
          results: [
            {
              title: "Worker source",
              url: "https://example.test/worker-source",
              content: "Usable controlled worker source",
            },
          ],
        }),
      );
    };
    beforeAll(async () => {
      if (!url) throw Error("explicit canonical URL required");
      h = await openResearchFixture(url);
      vi.stubEnv("TAVILY_API_KEY", "controlled-worker-native-key");
      vi.stubEnv(
        "INTELLIGENCE_IDEMPOTENCY_HMAC_KEY",
        "controlled-worker-native-digest".padEnd(32, "x"),
      );
      vi.stubGlobal("fetch", fetcher);
      configuration.competitor.mockImplementation(() => ({
        ready: true,
        unavailableReasons: [],
        revision,
        keyring,
        config: competitorConfig,
        meta: {
          accessToken: "controlled-worker-native-token",
          apiVersion: "v23.0",
          countries: ["AU"],
          rightsConfirmed: true,
          fetch: fetcher,
          timeoutMs: 1000,
        },
      }));
      configuration.source.mockImplementation(() => ({
        ready: true,
        unavailableReasons: [],
        revision,
        keyring,
        config: sourceConfig,
      }));
    }, 120000);
    afterAll(async () => {
      if (h) await h.close();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });
    async function competitor(count = 2) {
      const owner = await h.ownerFixture(),
        ids = Array.from({ length: count }, () => randomUUID()).sort(),
        pages = ids.map(() => String(nextPage++));
      for (const [index, id] of ids.entries())
        await h.client`INSERT INTO intelligence_competitors(workspace_id,id,name,meta_page_id) VALUES(${owner.workspaceId},${id},'Worker competitor',${pages[index]})`;
      const job = await h.db.transaction((tx) =>
        admitPilotCompetitorResearch({
          tx,
          current: owner.owner,
          keyring,
          ports: h.runtime,
          command: { type: "competitor_ads", competitorIds: ids },
          requestKey: randomUUID(),
          config: competitorConfig,
          configRevision: revision,
          apiVersion: "v23.0",
          countries: ["AU"],
          repository: h.repo,
        }),
      );
      return { ...owner, ids, pages, jobId: job.id };
    }
    async function source() {
      const owner = await h.ownerFixture(),
        query = `Worker source ${randomUUID()}`;
      const job = await h.db.transaction((tx) =>
        admitPilotSourceResearch({
          tx,
          current: owner.owner,
          keyring,
          ports: h.runtime,
          command: { type: "customer_sources", query },
          requestKey: randomUUID(),
          config: sourceConfig,
          configRevision: revision,
          repository: h.repo,
        }),
      );
      return { ...owner, query, jobId: job.id };
    }
    async function run(maxJobs = 1) {
      return runPilotSourceResearchBatch(
        h.cap,
        {
          maxJobs,
          deadline: Date.now() + 10000,
          signal: new AbortController().signal,
        },
        h.db,
      );
    }
    async function cancel(f: Awaited<ReturnType<typeof competitor>>) {
      await h.db.transaction(async (tx) => {
        await requireWorkspaceInTransaction(
          tx,
          f.actor as Actor,
          f.workspaceId,
          "owner",
        );
        await tx.execute(
          sql`UPDATE intelligence_pilot_research_operations SET cancel_requested_at=clock_timestamp() WHERE workspace_id=${f.workspaceId}::uuid AND job_id=${f.jobId}::uuid AND final_revision_id IS NULL`,
        );
      });
    }
    async function line(f: { workspaceId: string; jobId: string }) {
      const [result] =
        await h.client`SELECT l.requested::text,l.committed::text,l.held::text,l.released::text FROM billing_pilot_reservation_lines l JOIN intelligence_pilot_research_operations o ON o.reservation_id=l.reservation_id WHERE o.workspace_id=${f.workspaceId} AND o.job_id=${f.jobId}`;
      return result;
    }

    it("runs at most one new child per family and gives untouched source work its turn", async () => {
      const a = await competitor(),
        b = await source();
      const start = sends.length;
      expect(await run()).toEqual({
        jobsConsidered: 1,
        jobsClaimed: 1,
        jobsFinished: 0,
        continuation: true,
      });
      expect(sends.slice(start)).toEqual([`meta:${a.pages[0]}`]);
      expect(await run()).toEqual({
        jobsConsidered: 1,
        jobsClaimed: 1,
        jobsFinished: 1,
        continuation: true,
      });
      expect(sends.at(-1)).toBe(`source:${b.query}`);
      expect(await run()).toEqual({
        jobsConsidered: 1,
        jobsClaimed: 0,
        jobsFinished: 1,
        continuation: false,
      });
      expect(sends.at(-1)).toBe(`meta:${a.pages[1]}`);
      expect(await line(a)).toEqual({
        requested: "1",
        committed: "1",
        held: "0",
        released: "0",
      });
      expect(await line(b)).toEqual({
        requested: "1",
        committed: "1",
        held: "0",
        released: "0",
      });
    });
    it("continues a repeated refresh after child0 corrects its own evidence generation", async () => {
      const a = await competitor();
      await run();
      expect((await run()).jobsFinished).toBe(1);
      const job = await h.db.transaction((tx) =>
        admitPilotCompetitorResearch({
          tx,
          current: a.owner,
          keyring,
          ports: h.runtime,
          command: {
            type: "competitor_ads",
            competitorIds: [...a.ids].reverse(),
          },
          requestKey: randomUUID(),
          config: competitorConfig,
          configRevision: revision,
          apiVersion: "v23.0",
          countries: ["AU"],
          repository: h.repo,
        }),
      );
      const current = { ...a, jobId: job.id };
      const [before] =
        await h.client`SELECT generation FROM intelligence_workspace_state WHERE workspace_id=${a.workspaceId}`;
      const start = sends.length;
      adRevision = 2;
      try {
        expect(await run()).toEqual({
          jobsConsidered: 1,
          jobsClaimed: 1,
          jobsFinished: 0,
          continuation: true,
        });
        const [after] =
          await h.client`SELECT generation FROM intelligence_workspace_state WHERE workspace_id=${a.workspaceId}`;
        expect(after.generation).toBeGreaterThan(before.generation);
        expect(await run()).toEqual({
          jobsConsidered: 1,
          jobsClaimed: 0,
          jobsFinished: 1,
          continuation: false,
        });
        expect(sends.slice(start)).toEqual([
          `meta:${a.pages[0]}`,
          `meta:${a.pages[1]}`,
        ]);
        expect(await line(current)).toEqual({
          requested: "1",
          committed: "1",
          held: "0",
          released: "0",
        });
        const children =
          await h.client`SELECT child_ordinal,count(*)::int AS count FROM intelligence_research_authorizations WHERE workspace_id=${a.workspaceId} AND job_id=${job.id} GROUP BY child_ordinal ORDER BY child_ordinal`;
        expect([...children]).toEqual([
          { child_ordinal: 0, count: 1 },
          { child_ordinal: 1, count: 1 },
        ]);
      } finally {
        adRevision = 1;
      }
    });

    it("filters an older unknown-only job and never repeats its authorized request", async () => {
      const a = await competitor(1);
      unknownPage = a.pages[0] ?? null;
      const start = sends.length;
      try {
        expect(await run()).toEqual({
          jobsConsidered: 1,
          jobsClaimed: 1,
          jobsFinished: 0,
          continuation: false,
        });
      } finally {
        unknownPage = null;
      }
      const b = await source();
      expect(await run()).toEqual({
        jobsConsidered: 1,
        jobsClaimed: 1,
        jobsFinished: 1,
        continuation: false,
      });
      expect(sends.slice(start)).toEqual([
        `meta:${a.pages[0]}`,
        `source:${b.query}`,
      ]);
      expect(await line(a)).toEqual({
        requested: "1",
        committed: "0",
        held: "1",
        released: "0",
      });
    });
    it("continues remaining children after an unknown lease expires and leaves the unit held", async () => {
      const a = await competitor();
      unknownPage = a.pages[0] ?? null;
      const start = sends.length;
      try {
        expect((await run()).jobsConsidered).toBe(1);
      } finally {
        unknownPage = null;
      }
      expect(await run()).toEqual({
        jobsConsidered: 0,
        jobsClaimed: 0,
        jobsFinished: 0,
        continuation: false,
      });
      await h.client`UPDATE intelligence_research_jobs SET lease_until='2000-01-01' WHERE workspace_id=${a.workspaceId} AND id=${a.jobId}`;
      expect(await run()).toEqual({
        jobsConsidered: 1,
        jobsClaimed: 0,
        jobsFinished: 0,
        continuation: false,
      });
      expect(sends.slice(start)).toEqual([
        `meta:${a.pages[0]}`,
        `meta:${a.pages[1]}`,
      ]);
      expect(await line(a)).toEqual({
        requested: "1",
        committed: "0",
        held: "1",
        released: "0",
      });
    });
    it("cancels without a provider or content configuration and excludes unknown-only cancellation thereafter", async () => {
      const a = await competitor();
      await cancel(a);
      const start = sends.length;
      configuration.competitor.mockImplementationOnce(() => {
        throw Error("configuration must stay lazy");
      });
      const reads = configuration.competitor.mock.calls.length;
      expect(await run()).toEqual({
        jobsConsidered: 1,
        jobsClaimed: 0,
        jobsFinished: 1,
        continuation: false,
      });
      expect(configuration.competitor.mock.calls.length).toBe(reads);
      expect(sends.length).toBe(start);
      expect(await line(a)).toEqual({
        requested: "1",
        committed: "0",
        held: "0",
        released: "1",
      });
      // Remove the deliberately unused once override for subsequent independent cases.
      configuration.competitor.mockReset();
      configuration.competitor.mockImplementation(() => ({
        ready: true,
        unavailableReasons: [],
        revision,
        keyring,
        config: competitorConfig,
        meta: {
          accessToken: "controlled-worker-native-token",
          apiVersion: "v23.0",
          countries: ["AU"],
          rightsConfirmed: true,
          fetch: fetcher,
          timeoutMs: 1000,
        },
      }));
      const b = await competitor(1);
      unknownPage = b.pages[0] ?? null;
      try {
        await run();
      } finally {
        unknownPage = null;
      }
      await cancel(b);
      const after = sends.length;
      expect(await run()).toEqual({
        jobsConsidered: 1,
        jobsClaimed: 0,
        jobsFinished: 0,
        continuation: false,
      });
      const [recorded] =
        await h.client`SELECT state,billing_state FROM intelligence_research_jobs WHERE workspace_id=${b.workspaceId} AND id=${b.jobId}`;
      expect(recorded).toEqual({
        state: "cancelled",
        billing_state: "unknown",
      });
      expect(await run()).toEqual({
        jobsConsidered: 0,
        jobsClaimed: 0,
        jobsFinished: 0,
        continuation: false,
      });
      expect(sends.length).toBe(after);
      expect(await line(b)).toEqual({
        requested: "1",
        committed: "0",
        held: "1",
        released: "0",
      });
    });
    it("finishes recorded cancellation after grant revocation, membership loss and outside generation change", async () => {
      const a = await competitor();
      await cancel(a);
      await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=now() WHERE workspace_id=${a.workspaceId}`;
      const successor = randomUUID();
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${successor},${"replacement-" + successor})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${a.workspaceId},${successor})`;
        await tx`UPDATE identity_workspaces SET owner_user_id=${successor},version=version+1
            WHERE id=${a.workspaceId} AND owner_user_id=${a.actor.userId}`;
        expect(
          await tx`DELETE FROM identity_memberships WHERE workspace_id=${a.workspaceId} AND user_id=${a.actor.userId} RETURNING user_id`,
        ).toEqual([{ user_id: a.actor.userId }]);
      });
      await h.client`UPDATE intelligence_workspace_state SET generation=generation+1 WHERE workspace_id=${a.workspaceId}`;
      await h.client`UPDATE intelligence_research_jobs SET state='cancelled',finished_at=clock_timestamp(),billing_state='unknown' WHERE workspace_id=${a.workspaceId} AND id=${a.jobId}`;
      const start = sends.length,
        reads = configuration.competitor.mock.calls.length;
      const original = configuration.competitor.getMockImplementation();
      configuration.competitor.mockImplementation(() => {
        throw Error("provider unavailable during original accounting");
      });
      try {
        expect(await run()).toEqual({
          jobsConsidered: 1,
          jobsClaimed: 0,
          jobsFinished: 1,
          continuation: false,
        });
        expect(configuration.competitor.mock.calls.length).toBe(reads);
        expect(sends.length).toBe(start);
        expect(await line(a)).toEqual({
          requested: "1",
          committed: "0",
          held: "0",
          released: "1",
        });
        expect(await run()).toEqual({
          jobsConsidered: 0,
          jobsClaimed: 0,
          jobsFinished: 0,
          continuation: false,
        });
      } finally {
        if (original) configuration.competitor.mockImplementation(original);
      }
    });

    it("filters a stale mapped family before LIMIT so another ready job progresses", async () => {
      const a = await competitor(),
        b = await source();
      await h.client`UPDATE intelligence_competitors SET version=version+1,meta_page_id='9999' WHERE workspace_id=${a.workspaceId} AND id=${a.ids[0]}`;
      const start = sends.length;
      expect(await run()).toEqual({
        jobsConsidered: 1,
        jobsClaimed: 1,
        jobsFinished: 1,
        continuation: false,
      });
      expect(sends.slice(start)).toEqual([`source:${b.query}`]);
      expect(await line(a)).toEqual({
        requested: "1",
        committed: "0",
        held: "1",
        released: "0",
      });
      await cancel(a);
      await run();
    });
    it("skips a workspace missing a retained erasure key so an independent ready source progresses", async () => {
      const a = await competitor();
      await run();
      await run();
      const [evidence] =
        await h.client`SELECT id,version FROM intelligence_evidence WHERE workspace_id=${a.workspaceId} ORDER BY id LIMIT 1`;
      await h.db.transaction(async (tx) => {
        await requireWorkspaceInTransaction(
          tx,
          a.actor as Actor,
          a.workspaceId,
          "owner",
        );
        await h.repo.scrubEvidence(
          tx as unknown as AppTxExecutor,
          a.workspaceId,
          String(evidence.id),
          Number(evidence.version),
        );
      });
      const job = await h.db.transaction((tx) =>
        admitPilotCompetitorResearch({
          tx,
          current: a.owner,
          keyring,
          ports: h.runtime,
          command: { type: "competitor_ads", competitorIds: a.ids },
          requestKey: randomUUID(),
          config: competitorConfig,
          configRevision: revision,
          apiVersion: "v23.0",
          countries: ["AU"],
          repository: h.repo,
        }),
      );
      const pending = { ...a, jobId: job.id };
      const saved = process.env.INTELLIGENCE_ERASURE_HMAC_KEYRING;
      vi.stubEnv(
        "INTELLIGENCE_ERASURE_HMAC_KEYRING",
        JSON.stringify({
          active: Buffer.alloc(32, 53).toString("base64url"),
          retained: [],
        }),
      );
      try {
        const b = await source(),
          start = sends.length;
        expect(await run()).toEqual({
          jobsConsidered: 1,
          jobsClaimed: 1,
          jobsFinished: 1,
          continuation: false,
        });
        expect(sends.slice(start)).toEqual([`source:${b.query}`]);
        expect(await line(pending)).toEqual({
          requested: "1",
          committed: "0",
          held: "1",
          released: "0",
        });
      } finally {
        vi.stubEnv("INTELLIGENCE_ERASURE_HMAC_KEYRING", saved);
      }
      await cancel(pending);
      await run();
    });

    it("filters unavailable competitor configuration while allowing an independent source family", async () => {
      const a = await competitor(),
        b = await source(),
        start = sends.length;
      configuration.competitor.mockImplementationOnce(() => ({
        ready: false,
        unavailableReasons: ["competitor_policy_not_configured"],
        revision,
        keyring,
        config: { ...competitorConfig, privacyReady: false },
        meta: {},
      }));
      expect(await run()).toEqual({
        jobsConsidered: 1,
        jobsClaimed: 1,
        jobsFinished: 1,
        continuation: false,
      });
      expect(sends.slice(start)).toEqual([`source:${b.query}`]);
      await cancel(a);
      await run();
    });
  },
);
