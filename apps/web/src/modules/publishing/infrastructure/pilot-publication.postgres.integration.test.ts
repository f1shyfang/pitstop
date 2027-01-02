import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { appendAuditReturningId } from "@/lib/audit";
import type { AppDb } from "@/lib/db";
import type { ServiceCapability } from "@/lib/jobs/service";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { workspaceId } from "@/modules/identity/domain/ids";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  controlPublicationStorageTransport,
  seedPublicationCreative,
} from "./pilot-publication-native.test-fixture";
import { writePostOutcomeInTransaction } from "./pilot-publication-outcome";
import type { PostOperation } from "./pilot-publication-repository";
import { createPilotPublicationRuntime } from "./pilot-publication-runtime";

const state = vi.hoisted(() => ({ db: null as AppDb | null, clerkUserId: "" }));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!state.db) throw new Error("owned_db_required");
    return state.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: state.clerkUserId,
    sessionId: "controlled-publication-session",
  }),
}));
const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL,
  native = url ? describe : describe.skip,
  origin = "http://localhost:3107";
function request(path: string, body?: unknown) {
  return new Request(origin + path, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function data(response: Response) {
  const body = await response.json();
  if (!response.ok)
    throw new Error(`actual_route_${response.status}:${JSON.stringify(body)}`);
  return body.data;
}
native(
  "YouTube pilot publication on the full migration journal (controlled prerequisites)",
  () => {
    let h: ResearchFixture,
      subject: string,
      providerMode: "public" | "unknown_init" | "private" = "public",
      calls: Array<{ method: string; url: string; body: unknown }> = [],
      onInitialize: (() => Promise<Response>) | null = null,
      onVerify: (() => Promise<void>) | null = null;
    let uploadCompleted = false,
      lastPublicationSignal: AbortSignal | null = null;
    const objects = new Map<
      string,
      { workspaceId: string; bytes: Buffer; sha: string }
    >();
    beforeAll(async () => {
      if (!url) throw new Error("owned_database_required");
      const staged = readFileSync(
          new URL("./staging/0029_pilot_publishing_posts.sql", import.meta.url),
          "utf8",
        ),
        canonical = readFileSync(
          new URL(
            "../../../../drizzle/0029_pilot_publishing_posts.sql",
            import.meta.url,
          ),
          "utf8",
        );
      expect(canonical.split("\n").slice(1).join("\n")).toBe(
        staged.split("\n").slice(1).join("\n"),
      );
      h = await openResearchFixture(url);
      state.db = h.db;
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubEnv("GOOGLE_CLIENT_ID", "controlled-client");
      vi.stubEnv("GOOGLE_CLIENT_SECRET", "controlled-secret");
      vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "publication-v1");
      vi.stubEnv(
        "PUBLISHING_KEYRING_KEYS",
        JSON.stringify({
          "publication-v1": randomBytes(32).toString("base64"),
        }),
      );
      vi.stubEnv(
        "INTERNAL_JOB_SCOPES",
        "intelligence.jobs.run,publishing.jobs.run",
      );
      for (const [key, value] of Object.entries({
        CREATIVE_MEDIA_STORAGE_PROVIDER: "r2",
        CREATIVE_MEDIA_R2_ACCOUNT_ID: "a".repeat(32),
        CREATIVE_MEDIA_R2_BUCKET: "controlled-owned",
        CREATIVE_MEDIA_R2_ACCESS_KEY_ID: "controlled",
        CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY: "controlled-secret",
        CREATIVE_MEDIA_SESSION_SECRET: "controlled-session-secret".repeat(4),
      }))
        vi.stubEnv(key, value);
      controlPublicationStorageTransport(objects);
    }, 120000);
    afterAll(async () => {
      state.db = null;
      if (h) await h.close();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });
    beforeEach(() => {
      providerMode = "public";
      uploadCompleted = false;
      lastPublicationSignal = null;
      calls = [];
      onInitialize = null;
      onVerify = null;
      subject = `controlled-channel-${randomUUID()}`;
      vi.stubGlobal(
        "fetch",
        async (input: string | URL | Request, init?: RequestInit) => {
          const endpoint = new URL(
              input instanceof Request ? input.url : String(input),
            ),
            method = init?.method ?? "GET";
          calls.push({ method, url: endpoint.toString(), body: init?.body });
          if (
            endpoint.origin === "https://oauth2.googleapis.com" &&
            endpoint.pathname === "/token"
          )
            return Response.json({
              access_token: "controlled-private-token",
              expires_in: 3600,
              scope:
                "https://www.googleapis.com/auth/youtube.upload https://www.googleapis.com/auth/youtube.readonly",
            });
          if (endpoint.pathname === "/youtube/v3/channels")
            return Response.json({
              items: [
                { id: subject, snippet: { title: "Controlled channel" } },
              ],
            });
          if (
            endpoint.pathname === "/upload/youtube/v3/videos" &&
            method === "POST"
          ) {
            lastPublicationSignal = init?.signal ?? null;
            if (onInitialize) return onInitialize();
            if (providerMode === "unknown_init")
              throw new Error("controlled_connection_lost");
            return new Response(null, {
              status: 200,
              headers: {
                location:
                  "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=original",
              },
            });
          }
          if (
            endpoint.pathname === "/upload/youtube/v3/videos" &&
            method === "PUT"
          ) {
            const probe = new Headers(init?.headers)
              .get("content-range")
              ?.startsWith("bytes */");
            if (probe && !uploadCompleted)
              return new Response(null, { status: 308 });
            if (!probe) uploadCompleted = true;
            return Response.json({ id: "original-video" }, { status: 201 });
          }
          if (endpoint.pathname === "/youtube/v3/videos") {
            if (onVerify) await onVerify();
            return Response.json({
              items: [
                {
                  id: "original-video",
                  snippet: { channelId: subject },
                  status: {
                    privacyStatus:
                      providerMode === "private" ? "private" : "public",
                    uploadStatus: "processed",
                  },
                  processingDetails: { processingStatus: "succeeded" },
                },
              ],
            });
          }
          throw new Error("unowned_external_http_forbidden");
        },
      );
    });
    async function owner() {
      const f = await h.ownerFixture();
      state.clerkUserId = f.actor.clerkUserId;
      const { GET: opening, POST: recover } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/connection-capacity/route"
      );
      const initial = await data(
        await opening(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/connection-capacity`,
          ),
        ),
      );
      await data(
        await recover(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/connection-capacity`,
            {
              operationId: randomUUID(),
              expectedSnapshotSequence: initial.snapshotSequence,
              disclosureVersion: "current-publishing-connections-v1",
            },
          ),
        ),
      );
      const { POST: start } = await import(
          "@/app/api/publishing/workspaces/[workspaceId]/connections/[provider]/route"
        ),
        { GET: callback } = await import(
          "@/app/api/publishing/connections/youtube/callback/route"
        ),
        { GET: candidates } = await import(
          "@/app/api/publishing/oauth/[workspaceId]/[flowId]/route"
        ),
        { POST: select } = await import(
          "@/app/api/publishing/oauth/[workspaceId]/[flowId]/select/route"
        );
      const begun = await data(
        await start(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/connections/youtube`,
            { mode: "connect", requestKey: randomUUID() },
          ),
        ),
      );
      expect(
        (
          await callback(
            request(
              `/api/publishing/connections/youtube/callback?state=${new URL(begun.authorizationUrl).searchParams.get("state")}&code=controlled-code`,
            ),
          )
        ).status,
      ).toBe(303);
      const choices = await data(
        await candidates(
          request(`/api/publishing/oauth/${f.workspaceId}/${begun.flowId}`),
        ),
      );
      const account = await data(
        await select(
          request(
            `/api/publishing/oauth/${f.workspaceId}/${begun.flowId}/select`,
            {
              providerSubject: subject,
              expectedFlowRevision: choices.revision,
            },
          ),
        ),
      );
      const media = await seedPublicationCreative(h, f, objects);
      return { ...f, ...media, accountId: account.accountId };
    }
    async function removeOriginalMember(
      f: Awaited<ReturnType<typeof owner>>,
      revokeGrant = false,
    ) {
      const replacement = randomUUID();
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${replacement},${`controlled-replacement-${replacement}`})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${replacement})`;
        await tx`UPDATE identity_workspaces SET owner_user_id=${replacement} WHERE id=${f.workspaceId}`;
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${f.actor.userId}`;
        if (revokeGrant)
          await tx`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE workspace_id=${f.workspaceId}`;
      });
    }
    // Confirmation rechecks PostgreSQL time after review. Allow for a busy
    // runner and whole-second truncation, then wait for the approved instant.
    const reviewLeadMs = 7000;
    async function reviewResponse(
      f: Awaited<ReturnType<typeof owner>>,
      delayMs = reviewLeadMs,
      duplicateRiskAcknowledgement?: {
        warningDigest: string;
        acknowledged: true;
      },
      overrides: Record<string, unknown> = {},
    ) {
      const { POST } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
      );
      return POST(
        request(
          `/api/publishing/workspaces/${f.workspaceId}/placements/review`,
          {
            requestKey: randomUUID(),
            ...(duplicateRiskAcknowledgement
              ? { duplicateRiskAcknowledgement }
              : {}),
            creativeVersionId: f.variantId,
            mediaId: f.mediaId,
            assetVersion: "1",
            campaignId: null,
            accountId: f.accountId,
            mode: "youtube_shorts",
            caption: "Approved title\nApproved description",
            audience: "public",
            disclosures: ["synthetic_media"],
            providerOptions: { madeForKids: false, notifySubscribers: false },
            localDateTime: new Date(Date.now() + delayMs)
              .toISOString()
              .slice(0, 19),
            timeZone: "UTC",
            ...overrides,
          },
        ),
      );
    }
    async function review(
      f: Awaited<ReturnType<typeof owner>>,
      delayMs = reviewLeadMs,
      ack?: { warningDigest: string; acknowledged: true },
    ) {
      return data(await reviewResponse(f, delayMs, ack));
    }
    async function confirm(
      f: Awaited<ReturnType<typeof owner>>,
      reviewed: Awaited<ReturnType<typeof review>>,
    ) {
      const { POST } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
      );
      const input = {
        requestKey: randomUUID(),
        placementId: reviewed.placementId,
        expectedRevision: reviewed.revision,
        reviewDigest: reviewed.digest,
      };
      return {
        value: await data(
          await POST(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/placements/confirm`,
              input,
            ),
          ),
        ),
        input,
      };
    }
    async function usage(workspaceId: string) {
      const [u] =
        await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='publishing.posts'`;
      return u;
    }
    async function due(placementId: string) {
      const [s] =
        await h.client`SELECT scheduled_at FROM publishing_placement_snapshots WHERE placement_id=${placementId} ORDER BY revision DESC LIMIT 1`;
      const remaining = new Date(s?.scheduled_at).getTime() - Date.now();
      if (remaining > 0)
        await new Promise((resolve) => setTimeout(resolve, remaining + 10));
      // Advance only mutable worker retry timing. Original approved instant and
      // immutable protocol proofs are never rewritten by this fixture.
      await h.client`UPDATE publishing_jobs SET not_before=clock_timestamp() WHERE placement_id=${placementId} AND status='waiting'`;
    }
    async function drain(
      f: Awaited<ReturnType<typeof owner>>,
      placementId: string,
      count: number,
    ) {
      const cap = serviceCapabilityForCli("publishing.jobs.run"),
        run = createPilotPublicationRuntime(h.db);
      for (let i = 0; i < count; i++) {
        await due(placementId);
        await run(cap, { maxJobs: 1 });
      }
    }
    async function cancel(
      f: Awaited<ReturnType<typeof owner>>,
      placementId: string,
    ) {
      const { POST } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/cancel/route"
      );
      return POST(
        request(
          `/api/publishing/workspaces/${f.workspaceId}/placements/cancel`,
          { requestKey: randomUUID(), placementId, expectedRevision: 1 },
        ),
      );
    }
    it("applies the registered publication protocol DDL", async () => {
      const rows =
        await h.client`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname=current_schema() AND tablename LIKE 'publishing_pilot_post_%'`;
      expect(rows[0]?.n).toBe(3);
    });
    it("reviews without holds then publishes one exact original through real admission, storage, phases, public proof and settlement", async () => {
      const f = await owner(),
        reviewed = await review(f);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      const scheduled = await confirm(f, reviewed);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      // Controlled old confirmation clock: the observation window must derive
      // from fresh persisted dispatch, even when job birth predates it by days.
      await h.client`UPDATE publishing_jobs SET created_at=clock_timestamp()-interval '2 days' WHERE id=${scheduled.value.jobId}`;
      const run = createPilotPublicationRuntime(h.db),
        cap = serviceCapabilityForCli("publishing.jobs.run");
      const { POST: mounted } = await import(
        "@/app/api/internal/jobs/publishing/run/route"
      );
      const jobRequest = (
        body: unknown,
        token = process.env.INTERNAL_JOB_TOKEN,
      ) =>
        new Request(origin + "/api/internal/jobs/publishing/run", {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        });
      expect(
        (await mounted(jobRequest({ maxJobs: 1 }, "wrong".padEnd(64, "x"))))
          .status,
      ).toBe(401);
      expect(
        (await mounted(jobRequest({ maxJobs: 1, workspaceId: f.workspaceId })))
          .status,
      ).toBe(400);
      for (let i = 0; i < 3; i++) {
        await due(scheduled.value.placementId);
        if (i === 0)
          expect(
            await data(await mounted(jobRequest({ maxJobs: 1 }))),
          ).toMatchObject({ advanced: 1 });
        else await run(cap, { maxJobs: 1 });
      }
      expect(await usage(f.workspaceId)).toEqual({ used: "1", held: "0" });
      const [op] =
        await h.client`SELECT state,remote_id,final_outcome_id FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
      expect(op?.state).toBe("published");
      expect(op?.remote_id).toBe("original-video");
      expect(op?.final_outcome_id).toBeTruthy();
      expect(
        calls.filter(
          (c) =>
            new URL(c.url).pathname === "/upload/youtube/v3/videos" &&
            c.method === "POST",
        ),
      ).toHaveLength(1);
      expect(
        await h.client`SELECT reservation_id FROM billing_pilot_settlement_evidence WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(1);
    }, 30000);

    it("replays permanent confirmation before provider and storage configuration outages", async () => {
      const f = await owner(),
        r = await review(f, 60000),
        scheduled = await confirm(f, r),
        { POST } = await import(
          "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
        );
      const oldBucket = process.env.CREATIVE_MEDIA_R2_BUCKET!,
        oldClient = process.env.GOOGLE_CLIENT_ID!;
      try {
        vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", "");
        vi.stubEnv("GOOGLE_CLIENT_ID", "");
        expect(
          await data(
            await POST(
              request(
                `/api/publishing/workspaces/${f.workspaceId}/placements/confirm`,
                scheduled.input,
              ),
            ),
          ),
        ).toEqual(scheduled.value);
        expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      } finally {
        vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", oldBucket);
        vi.stubEnv("GOOGLE_CLIENT_ID", oldClient);
      }
      expect((await cancel(f, scheduled.value.placementId)).status).toBe(200);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
    }, 30000);
    it("holds unknown initialization without another create, blind cancellation or unsafe recheck", async () => {
      const f = await owner(),
        r = await review(f),
        s = await confirm(f, r);
      providerMode = "unknown_init";
      await drain(f, s.value.placementId, 1);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      await drain(f, s.value.placementId, 2);
      expect(
        calls.filter(
          (c) =>
            new URL(c.url).pathname === "/upload/youtube/v3/videos" &&
            c.method === "POST",
        ),
      ).toHaveLength(1);
      expect((await cancel(f, s.value.placementId)).status).toBe(409);
      const { GET } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/delivery/route"
      );
      const view = await data(
        await GET(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/${s.value.placementId}/delivery`,
          ),
        ),
      );
      expect(view.canRecheck).toBe(false);
      expect(view.state).toBe("outcome_unknown");
    }, 30000);
    it("binds explicit duplicate-risk consent to actual original facts and rechecks them before a new hold", async () => {
      const f = await owner(),
        original = await confirm(f, await review(f));
      providerMode = "unknown_init";
      await drain(f, original.value.placementId, 1);
      const initialUsage = await usage(f.workspaceId);
      const first = await reviewResponse(f, 3600000);
      expect(first.status).toBe(409);
      const warning = (await first.json()).error.fields;
      expect(warning).toMatchObject({
        duplicateRisk: "required",
        duplicateRiskCount: "1",
      });
      expect(warning.duplicateRiskDigest).toMatch(/^[a-f0-9]{64}$/u);
      expect(await usage(f.workspaceId)).toEqual(initialUsage);
      expect(
        (
          await reviewResponse(f, 3600000, {
            warningDigest: "0".repeat(64),
            acknowledged: true,
          })
        ).status,
      ).toBe(409);
      const ack = {
          warningDigest: warning.duplicateRiskDigest,
          acknowledged: true as const,
        },
        reviewed = await review(f, reviewLeadMs, ack);
      expect(reviewed.duplicateRiskWarning).toEqual({
        digest: ack.warningDigest,
        count: 1,
        priorPlacementIds: [original.value.placementId],
      });
      expect(
        JSON.parse(
          reviewed.snapshot.providerOptions._slowlane_duplicate_risk_v1,
        ),
      ).toMatchObject({
        actorId: f.actor.userId,
        accountId: f.accountId,
        acknowledged: true,
        prior: [{ placementId: original.value.placementId, state: "unknown" }],
      });
      expect(await usage(f.workspaceId)).toEqual(initialUsage);
      // The server-owned metadata is unavailable as a client-controlled option.
      expect(
        (
          await reviewResponse(f, 3600000, ack, {
            providerOptions: reviewed.snapshot.providerOptions,
          })
        ).status,
      ).toBe(400);
      // A genuine second command changes the inventory only after actual admission
      // and dispatch. No producer/operation rows are fabricated by this test.
      const second = await confirm(f, reviewed);
      const beforeChange = await review(f, 3600000, ack);
      await drain(f, second.value.placementId, 1);
      const { POST: confirmRoute } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
      );
      const changed = await confirmRoute(
        request(
          `/api/publishing/workspaces/${f.workspaceId}/placements/confirm`,
          {
            requestKey: randomUUID(),
            placementId: beforeChange.placementId,
            expectedRevision: beforeChange.revision,
            reviewDigest: beforeChange.digest,
          },
        ),
      );
      expect(changed.status).toBe(409);
      const changedWarning = (await changed.json()).error.fields;
      expect(changedWarning).toMatchObject({
        duplicateRisk: "required",
        duplicateRiskCount: "2",
      });
      expect(changedWarning.duplicateRiskDigest).not.toBe(ack.warningDigest);
      expect((await reviewResponse(f, 3600000, ack)).status).toBe(409);
      const fresh = await review(f, 3600000, {
        warningDigest: changedWarning.duplicateRiskDigest,
        acknowledged: true,
      });
      expect(fresh.duplicateRiskWarning.count).toBe(2);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "2" });
      expect(
        calls.filter(
          (c) =>
            c.method === "POST" &&
            new URL(c.url).pathname === "/upload/youtube/v3/videos",
        ),
      ).toHaveLength(2);
    }, 30000);
    it("rejects unsupported YouTube payloads before persisting a review or reserving quota", async () => {
      const f = await owner();
      for (const overrides of [
        { caption: "x".repeat(101) },
        { caption: "Valid title\n" + "😇".repeat(1250) },
        { caption: "Valid title\nDescription <forbidden>" },
        { providerOptions: { madeForKids: false } },
        { disclosures: ["synthetic_media", "unapproved_disclosure"] },
      ])
        expect(
          (await reviewResponse(f, 3600000, undefined, overrides)).status,
        ).toBe(400);
      expect(
        await h.client`SELECT id FROM publishing_placements WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
    });
    it("keeps a private or nonfinal provider result held and exposes a lookup-only recheck", async () => {
      const f = await owner(),
        r = await review(f),
        s = await confirm(f, r);
      providerMode = "private";
      await drain(f, s.value.placementId, 3);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      const [op] =
        await h.client`SELECT id,version::text FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
      const { POST } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/recheck/route"
      );
      const command = {
        operationId: op!.id,
        expectedVersion: op!.version,
        requestKey: randomUUID(),
      };
      expect(
        await data(
          await POST(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/placements/${s.value.placementId}/recheck`,
              command,
            ),
          ),
        ),
      ).toMatchObject({ queued: true, scope: "lookup_only" });
      providerMode = "public";
      await drain(f, s.value.placementId, 1);
      expect(await usage(f.workspaceId)).toEqual({ used: "1", held: "0" });
      expect(
        calls.filter(
          (c) =>
            new URL(c.url).pathname === "/upload/youtube/v3/videos" &&
            c.method === "POST",
        ),
      ).toHaveLength(1);
    }, 30000);
    it("settles actual public evidence after original membership and grant revocation without current-source authority", async () => {
      const f = await owner(),
        r = await review(f),
        s = await confirm(f, r);
      await drain(f, s.value.placementId, 2);
      onVerify = async () => {
        await removeOriginalMember(f, true);
      };
      await drain(f, s.value.placementId, 1);
      expect(await usage(f.workspaceId)).toEqual({ used: "1", held: "0" });
      expect(
        await h.client`SELECT reservation_id FROM billing_pilot_settlement_evidence WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(1);
    }, 30000);
    it("releases a genuinely never-claimed original after membership revocation with no provider call", async () => {
      const f = await owner(),
        r = await review(f, 60000),
        s = await confirm(f, r);
      await removeOriginalMember(f);
      await h.client`UPDATE publishing_jobs SET not_before=clock_timestamp() WHERE id=${s.value.jobId}`;
      const before = calls.length;
      await createPilotPublicationRuntime(h.db)(
        serviceCapabilityForCli("publishing.jobs.run"),
        { maxJobs: 1 },
      );
      expect(calls.length).toBe(before);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      const [op] =
        await h.client`SELECT state,final_outcome_id FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
      expect(op?.state).toBe("failed");
      expect(op?.final_outcome_id).toBeTruthy();
    }, 30000);
    it("recovers an actual late initialization acknowledgement under a fresh fence without creating again", async () => {
      const f = await owner(),
        r = await review(f),
        s = await confirm(f, r);
      await due(s.value.placementId);
      let acknowledge!: (response: Response) => void,
        reached!: (value?: unknown) => void;
      const reachedRequest = new Promise((resolve) => {
        reached = resolve;
      });
      onInitialize = () => {
        reached();
        return new Promise((resolve) => {
          acknowledge = resolve;
        });
      };
      const cap = serviceCapabilityForCli("publishing.jobs.run"),
        run = createPilotPublicationRuntime(h.db),
        first = run(cap, { maxJobs: 1 });
      await reachedRequest;
      await h.client`UPDATE publishing_jobs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${s.value.jobId}`;
      await run(cap, { maxJobs: 1 });
      acknowledge(
        new Response(null, {
          status: 200,
          headers: {
            location:
              "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=late-original",
          },
        }),
      );
      await first;
      onInitialize = null;
      expect(
        await h.client`SELECT id FROM publishing_evidence_inbox WHERE job_id=${s.value.jobId}`,
      ).toHaveLength(1);
      const [op] =
        await h.client`SELECT id,version::text FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
      const { POST } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/recheck/route"
      );
      await data(
        await POST(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/${s.value.placementId}/recheck`,
            {
              operationId: op!.id,
              expectedVersion: op!.version,
              requestKey: randomUUID(),
            },
          ),
        ),
      );
      const before = calls.length;
      await run(cap, { maxJobs: 1 });
      expect(calls.length).toBe(before);
      await drain(f, s.value.placementId, 1);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      const [known] =
        await h.client`SELECT id,version::text FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
      const { POST: resume } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/resume/route"
      );
      await data(
        await resume(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/${s.value.placementId}/resume`,
            {
              operationId: known!.id,
              expectedVersion: known!.version,
              requestKey: randomUUID(),
            },
          ),
        ),
      );
      await drain(f, s.value.placementId, 2);
      expect(await usage(f.workspaceId)).toEqual({ used: "1", held: "0" });
      expect(
        calls.filter(
          (c) =>
            new URL(c.url).pathname === "/upload/youtube/v3/videos" &&
            c.method === "POST",
        ),
      ).toHaveLength(1);
    }, 30000);
    it("reschedules a never-claimed placement under another genuine member's new review without duplicating the original unit", async () => {
      const f = await owner(),
        r = await review(f, 60000),
        s = await confirm(f, r),
        memberId = randomUUID(),
        clerk = `controlled-member-${memberId}`;
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${clerk})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${memberId})`;
      state.clerkUserId = clerk;
      vi.stubEnv("PUBLISHING_RESCHEDULE_ENABLED", "true");
      const { POST: reschedule } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/reschedule/review/route"
      );
      const next = await data(
        await reschedule(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/reschedule/review`,
            {
              requestKey: randomUUID(),
              placementId: s.value.placementId,
              expectedRevision: 1,
              localDateTime: new Date(Date.now() + 3600000)
                .toISOString()
                .slice(0, 19),
              timeZone: "UTC",
            },
          ),
        ),
      );
      expect(next.revision).toBe(2);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      await confirm(f, next);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      const rows =
        await h.client`SELECT placement_revision,initiator_user_id,state FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId} ORDER BY placement_revision`;
      expect(rows).toMatchObject([
        {
          placement_revision: 1,
          initiator_user_id: f.actor.userId,
          state: "cancelled",
        },
        { placement_revision: 2, initiator_user_id: memberId, state: "ready" },
      ]);
    }, 30000);
    it("rejects forged/wrong-purpose nonterminal writers and closed nullable outcomes without altering the original hold", async () => {
      const f = await owner(),
        r = await review(f),
        s = await confirm(f, r);
      onInitialize = async () => {
        const [o] =
          await h.client`SELECT *,version::text FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
        const [p] =
          await h.client`SELECT *,job_fence::text FROM publishing_pilot_post_phases WHERE workspace_id=${f.workspaceId}`;
        for (const cap of [
          { purpose: "publishing.jobs.run" } as ServiceCapability,
          serviceCapabilityForCli("intelligence.jobs.run"),
        ]) {
          await expect(
            h.db.transaction(async (tx) =>
              writePostOutcomeInTransaction(
                tx,
                cap,
                o as PostOperation,
                { id: p!.id, kind: "initialize", fence: Number(p!.job_fence) },
                { kind: "unknown", reason: "request_uncertain" },
              ),
            ),
          ).rejects.toThrow();
        }
        for (const bad of [
          {
            kind: "session",
            reason: null,
            sealed: Buffer.alloc(29),
            key: null,
          },
          {
            kind: "unknown",
            reason: "deadline_before_dispatch",
            sealed: null,
            key: null,
          },
        ]) {
          await expect(
            h.db.transaction(async (tx) => {
              const id = randomUUID(),
                audit = await appendAuditReturningId(tx, {
                  workspaceId: workspaceId(f.workspaceId),
                  actorUserId: null,
                  actorKind: "system",
                  action: "publishing.post.observed",
                  targetType: "publication_outcome",
                  targetId: id,
                  metadata: { kind: bad.kind },
                });
              await tx.execute(
                sql`INSERT INTO publishing_pilot_post_outcomes(id,workspace_id,operation_id,phase_id,producer_version,job_fence,kind,reason,sealed_session,session_key_id,audit_id,result_hash) VALUES(${id}::uuid,${f.workspaceId}::uuid,${o!.id}::uuid,${p!.id}::uuid,${String(BigInt(o!.version) + BigInt(1))}::bigint,${p!.job_fence}::bigint,${bad.kind},${bad.reason},${bad.sealed},${bad.key},${audit}::uuid,${"0".repeat(64)})`,
              );
            }),
          ).rejects.toMatchObject({ cause: { code: "23514" } });
        }
        return new Response(null, {
          status: 200,
          headers: {
            location:
              "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=owned-null-control",
          },
        });
      };
      await drain(f, s.value.placementId, 1);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      await h.client`UPDATE publishing_jobs SET not_before=clock_timestamp()+interval '1 day' WHERE id=${s.value.jobId}`;
    }, 30000);
    it("does not dispatch while an original workspace lock exhausts the live DB budget", async () => {
      const f = await owner(),
        r = await review(f),
        s = await confirm(f, r);
      await due(s.value.placementId);
      let release!: () => void, locked!: () => void;
      const gate = new Promise<void>((resolve) => {
          release = resolve;
        }),
        ready = new Promise<void>((resolve) => {
          locked = resolve;
        });
      const blocker = h.client.begin(async (tx) => {
        await tx`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId} FOR UPDATE`;
        locked();
        await gate;
      });
      await ready;
      const before = calls.length,
        result = await createPilotPublicationRuntime(h.db)(
          serviceCapabilityForCli("publishing.jobs.run"),
          { maxJobs: 1, maxRuntimeMs: 100 },
        );
      release();
      await blocker;
      expect(result.budgetExhausted).toBe(true);
      expect(calls.length).toBe(before);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      const [job] =
        await h.client`SELECT fence::text,attempts,effect_started_at FROM publishing_jobs WHERE id=${s.value.jobId}`;
      expect(job).toMatchObject({
        fence: "0",
        attempts: 0,
        effect_started_at: null,
      });
      expect((await cancel(f, s.value.placementId)).status).toBe(200);
    }, 30000);
    it("settles actual nonsubmission after a real committed claim acknowledgement arrives past its original deadline", async () => {
      const f = await owner(),
        r = await review(f),
        s = await confirm(f, r);
      await due(s.value.placementId);
      const original = h.db.transaction.bind(h.db);
      let delayed = false;
      h.db.transaction = (async (run: any) => {
        const value = await original(run);
        if (
          !delayed &&
          value &&
          typeof value === "object" &&
          "phase" in value &&
          (value as any).phase.kind === "initialize"
        ) {
          delayed = true;
          await new Promise((resolve) => setTimeout(resolve, 7100));
        }
        return value;
      }) as AppDb["transaction"];
      const before = calls.length;
      try {
        await createPilotPublicationRuntime(h.db)(
          serviceCapabilityForCli("publishing.jobs.run"),
          { maxJobs: 1, maxRuntimeMs: 7000 },
        );
      } finally {
        h.db.transaction = original;
      }
      expect(delayed).toBe(true);
      expect(calls.length).toBe(before);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      const [outcome] =
        await h.client`SELECT kind,reason FROM publishing_pilot_post_outcomes WHERE workspace_id=${f.workspaceId}`;
      expect(outcome).toMatchObject({
        kind: "nonsubmitted",
        reason: "deadline_before_dispatch",
      });
    }, 30000);

    it("propagates an in-flight caller abort to actual provider HTTP and preserves its unknown original hold", async () => {
      const f = await owner(),
        r = await review(f),
        s = await confirm(f, r);
      await due(s.value.placementId);
      const controller = new AbortController();
      onInitialize = async () => {
        controller.abort();
        throw new Error("controlled_provider_aborted");
      };
      await createPilotPublicationRuntime(h.db)(
        serviceCapabilityForCli("publishing.jobs.run"),
        { maxJobs: 1 },
        { signal: controller.signal },
      );
      expect(lastPublicationSignal?.aborted).toBe(true);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      await createPilotPublicationRuntime(h.db)(
        serviceCapabilityForCli("publishing.jobs.run"),
        { maxJobs: 1 },
      );
      expect(
        calls.filter(
          (c) =>
            new URL(c.url).pathname === "/upload/youtube/v3/videos" &&
            c.method === "POST",
        ),
      ).toHaveLength(1);
    }, 30000);
    it("serializes the actual fiftieth and fifty-first confirms against one finite lifetime allowance", async () => {
      const f = await owner();
      for (let i = 0; i < 49; i++) await confirm(f, await review(f, 3600000));
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "49" });
      const [a, b] = await Promise.all([
          review(f, 3600000),
          review(f, 3600000),
        ]),
        { POST } = await import(
          "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
        );
      const responses = await Promise.all(
        [a, b].map((reviewed) =>
          POST(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/placements/confirm`,
              {
                requestKey: randomUUID(),
                placementId: reviewed.placementId,
                expectedRevision: reviewed.revision,
                reviewDigest: reviewed.digest,
              },
            ),
          ),
        ),
      );
      expect(responses.map((response) => response.status).sort()).toEqual([
        200, 429,
      ]);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "50" });
      expect(
        await h.client`SELECT id FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(50);
      expect(await h.client`SELECT id FROM billing_subscriptions`).toHaveLength(
        0,
      );
    }, 60000);
    it("executes the actual standalone CLI with original unsent terminal authority and zero provider requests", async () => {
      const f = await owner(),
        r = await review(f, 60000),
        s = await confirm(f, r);
      await removeOriginalMember(f);
      await h.client`UPDATE publishing_jobs SET not_before=clock_timestamp() WHERE id=${s.value.jobId}`;
      if (!url) throw new Error("owned_url_required");
      const target = new URL(url);
      target.searchParams.set(
        "options",
        `-c search_path=${h.namespace},public`,
      );
      const directory = mkdtempSync(join(tmpdir(), "publication-cli-owned-")),
        guard = join(directory, "deny-provider.mjs");
      writeFileSync(
        guard,
        'let calls=0;globalThis.fetch=async()=>{calls++;throw new Error("provider_http_forbidden")};process.on("exit",()=>{if(calls)process.exitCode=91});',
      );
      try {
        const { stdout, stderr } = await promisify(execFile)(
          process.execPath,
          [
            "--conditions=react-server",
            "--import",
            guard,
            "--import",
            "tsx",
            "src/modules/publishing/publication-cli.ts",
            "--limit",
            "1",
            "--runtime-ms",
            "5000",
          ],
          {
            cwd: fileURLToPath(new URL("../../../../", import.meta.url)),
            env: {
              ...process.env,
              DATABASE_URL: target.toString(),
              DATABASE_URL_UNPOOLED: target.toString(),
            },
            timeout: 15000,
            maxBuffer: 32768,
          },
        );
        expect(stderr).toBe("");
        expect(JSON.parse(stdout)).toMatchObject({ advanced: 1 });
      } finally {
        rmSync(directory, { recursive: true, force: true });
      }
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      expect(
        await h.client`SELECT id FROM publishing_pilot_post_phases WHERE workspace_id=${f.workspaceId}`,
      ).toHaveLength(0);
    }, 30000);
  },
);
