import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  controlPublicationStorageTransport,
  seedPublicationCreative,
} from "./pilot-publication-native.test-fixture";
import { createPilotPublicationRuntime } from "./pilot-publication-runtime";

const current = vi.hoisted(() => ({
  db: null as AppDb | null,
  clerkUserId: "",
  sessionId: "controlled-tiktok-session",
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!current.db) throw new Error("owned_db_required");
    return current.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: current.clerkUserId,
    sessionId: current.sessionId,
  }),
}));
const databaseUrl = process.env.PILOT_CONNECTION_TEST_DATABASE_URL,
  draft = process.env.PILOT_PUBLISHING_V2_DRAFT_SQL,
  native = databaseUrl && draft ? describe : describe.skip,
  origin = "https://controlled-owned.example";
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
  const value = await response.json();
  if (!response.ok)
    throw new Error(
      `actual_tiktok_route_${response.status}:${JSON.stringify(value)}`,
    );
  return value.data;
}
native(
  "TikTok direct PULL original pilot route (controlled prerequisites; candidate32)",
  () => {
    let h: ResearchFixture,
      subject: string,
      statusReads = 0,
      creatorReads = 0,
      contentCreates = 0,
      pullBytes = 0,
      initializeUnknown = false;
    const objects = new Map<
      string,
      { workspaceId: string; bytes: Buffer; sha: string }
    >();
    beforeAll(async () => {
      if (!databaseUrl || !draft)
        throw new Error("explicit_owned_draft_required");
      h = await openResearchFixture(databaseUrl, 22);
      for (const statement of readFileSync(draft, "utf8")
        .split("--> statement-breakpoint")
        .map((value) => value.trim())
        .filter(Boolean))
        await h.client.unsafe(statement);
      current.db = h.db;
      subject = `controlled-tiktok-${randomUUID()}`;
      for (const [key, value] of Object.entries({
        APP_ORIGIN: origin,
        PUBLISHING_RESCHEDULE_ENABLED: "true",
        TIKTOK_CLIENT_KEY: "controlled-client",
        TIKTOK_CLIENT_SECRET: "controlled-secret",
        PUBLISHING_KEYRING_ACTIVE_ID: "tiktok.original-v1",
        PUBLISHING_KEYRING_KEYS: JSON.stringify({
          "tiktok.original-v1": randomBytes(32).toString("base64"),
        }),
        PUBLISHING_TIKTOK_DIRECT_AUDIT_SHA256: "a".repeat(64),
        PUBLISHING_TIKTOK_SCHEDULING_REVIEW_SHA256: "b".repeat(64),
        PUBLISHING_TIKTOK_URL_PROPERTY_SHA256: "c".repeat(64),
        INTERNAL_JOB_SCOPES: "intelligence.jobs.run,publishing.jobs.run",
        CREATIVE_MEDIA_STORAGE_PROVIDER: "r2",
        CREATIVE_MEDIA_R2_ACCOUNT_ID: "a".repeat(32),
        CREATIVE_MEDIA_R2_BUCKET: "controlled-owned",
        CREATIVE_MEDIA_R2_ACCESS_KEY_ID: "controlled",
        CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY: "controlled-secret",
        CREATIVE_MEDIA_SESSION_SECRET: "controlled-session-secret".repeat(4),
      }))
        vi.stubEnv(key, value);
      controlPublicationStorageTransport(objects);
      vi.stubGlobal(
        "fetch",
        async (input: string | URL | Request, init?: RequestInit) => {
          const endpoint = new URL(
            input instanceof Request ? input.url : String(input),
          );
          if (endpoint.origin !== "https://open.tiktokapis.com")
            throw new Error("unowned_external_http_forbidden");
          if (endpoint.pathname === "/v2/oauth/token/")
            return Response.json({
              access_token: "controlled-tiktok-token",
              expires_in: 3600,
              scope: "user.info.basic,video.publish,video.upload",
            });
          if (endpoint.pathname === "/v2/user/info/") {
            // Actual granted scopes do not include user.info.profile. A mock must not
            // silently grant the username field that the real API protects.
            if (
              endpoint.searchParams
                .get("fields")
                ?.split(",")
                .includes("username")
            )
              throw new Error("username_profile_scope_not_granted");
            return Response.json({
              error: { code: "ok" },
              data: {
                user: {
                  open_id: subject,
                  display_name: "Controlled TikTok creator",
                },
              },
            });
          }
          if (endpoint.pathname === "/v2/post/publish/creator_info/query/") {
            creatorReads++;
            return Response.json({
              error: { code: "ok" },
              data: {
                creator_username: "actual_creator",
                creator_nickname: "Actual creator",
                privacy_level_options: ["PUBLIC_TO_EVERYONE"],
                comment_disabled: false,
                duet_disabled: true,
                stitch_disabled: false,
                max_video_post_duration_sec: 60,
              },
            });
          }
          if (endpoint.pathname === "/v2/post/publish/video/init/") {
            const body = JSON.parse(String(init?.body));
            expect(body.source_info.source).toBe("PULL_FROM_URL");
            expect(body.post_info).toMatchObject({
              privacy_level: "PUBLIC_TO_EVERYONE",
              disable_comment: true,
              disable_duet: true,
              disable_stitch: true,
              is_aigc: true,
            });
            contentCreates++;
            if (initializeUnknown)
              throw new Error("controlled_uncertain_after_fetch_started");
            const { GET } = await import(
              "@/app/api/creative/provider-media/route"
            );
            const response = await GET(new Request(body.source_info.video_url));
            expect(response.status).toBe(200);
            expect(response.headers.get("cache-control")).toBe(
              "private, no-store",
            );
            const bytes = new Uint8Array(await response.arrayBuffer());
            pullBytes += bytes.byteLength;
            expect(Buffer.from(bytes).toString()).toBe(
              "owned-preverified-video-fixture",
            );
            return Response.json({
              error: { code: "ok" },
              data: { publish_id: "v_direct~original" },
            });
          }
          if (endpoint.pathname === "/v2/post/publish/status/fetch/") {
            expect(JSON.parse(String(init?.body))).toEqual({
              publish_id: "v_direct~original",
            });
            statusReads++;
            return Response.json({
              error: { code: "ok" },
              data:
                statusReads === 1
                  ? { status: "PROCESSING_DOWNLOAD", downloaded_bytes: 12 }
                  : {
                      status: "PUBLISH_COMPLETE",
                      publicaly_available_post_id: ["9007199254740993"],
                    },
            });
          }
          throw new Error("unowned_provider_endpoint_forbidden");
        },
      );
    }, 120000);
    afterAll(async () => {
      current.db = null;
      if (h) await h.close();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    });
    async function owner() {
      const f = await h.ownerFixture();
      current.clerkUserId = f.actor.clerkUserId;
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
          "@/app/api/publishing/connections/tiktok/callback/route"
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
            `/api/publishing/workspaces/${f.workspaceId}/connections/tiktok`,
            { mode: "connect", requestKey: randomUUID() },
          ),
        ),
      );
      expect(
        (
          await callback(
            request(
              `/api/publishing/connections/tiktok/callback?state=${new URL(begun.authorizationUrl).searchParams.get("state")}&code=controlled-code`,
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
    async function usage(workspaceId: string) {
      const [r] =
        await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='publishing.posts'`;
      return r;
    }
    async function schedule(
      f: Awaited<ReturnType<typeof owner>>,
      delayMs = 3000,
    ) {
      const { POST: creator } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/accounts/[accountId]/tiktok-creator-review/route"
      );
      const receipt = await data(
        await creator(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/accounts/${f.accountId}/tiktok-creator-review`,
            { requestKey: randomUUID(), expectedAccountRevision: "1" },
          ),
        ),
      );
      const { POST: review } = await import(
          "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
        ),
        { POST: confirm } = await import(
          "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
        );
      const reviewed = await data(
        await review(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/review`,
            {
              requestKey: randomUUID(),
              creativeVersionId: f.variantId,
              mediaId: f.mediaId,
              assetVersion: "1",
              campaignId: null,
              accountId: f.accountId,
              mode: "tiktok_direct",
              caption: "Approved editable TikTok caption",
              audience: "public",
              disclosures: ["synthetic_media"],
              providerOptions: {
                disableComments: true,
                disableDuet: true,
                disableStitch: true,
              },
              tiktokDirectConsent: {
                creatorReceiptId: receipt.receiptId,
                creatorReceiptDigest: receipt.digest,
                privacyLevel: "PUBLIC_TO_EVERYONE",
                allowComment: false,
                allowDuet: false,
                allowStitch: false,
                commercialContent: false,
                brandOrganic: false,
                brandContent: false,
                musicUsageConfirmed: true,
                brandedContentTermsConfirmed: false,
              },
              localDateTime: new Date(Date.now() + delayMs)
                .toISOString()
                .slice(0, 19),
              timeZone: "UTC",
            },
          ),
        ),
      );
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      const scheduled = await data(
        await confirm(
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
      );
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      return { reviewed, scheduled };
    }
    it("connects with actual basic grant, reviews without hold, then pulls exact media and captures only one public original", async () => {
      creatorReads = statusReads = contentCreates = pullBytes = 0;
      const f = await owner();
      const { reviewed, scheduled } = await schedule(f);
      await new Promise((done) =>
        setTimeout(
          done,
          Math.max(
            0,
            Date.parse(reviewed.snapshot.scheduledAt) - Date.now() + 10,
          ),
        ),
      );
      const run = createPilotPublicationRuntime(h.db),
        cap = serviceCapabilityForCli("publishing.jobs.run");
      for (let i = 0; i < 4; i++) {
        await h.client`UPDATE publishing_jobs SET not_before=clock_timestamp() WHERE id=${scheduled.jobId} AND status='waiting'`;
        const result = await run(cap, { maxJobs: 1 });
        if (result.advanced !== 1) {
          const state =
            await h.client`SELECT o.state,o.version::text,j.status,j.reason,j.fence::text,(SELECT count(*) FROM publishing_pilot_post_phases WHERE operation_id=o.id)::text AS phases FROM publishing_pilot_post_operations o JOIN publishing_jobs j ON j.id=o.job_id WHERE o.workspace_id=${f.workspaceId}`;
          throw new Error(JSON.stringify({ tick: i, result, state }));
        }
        expect(await usage(f.workspaceId)).toEqual(
          i === 3 ? { used: "1", held: "0" } : { used: "0", held: "1" },
        );
      }
      expect(creatorReads).toBe(2);
      expect(contentCreates).toBe(1);
      expect(statusReads).toBe(2);
      expect(pullBytes).toBe(f.bytes.byteLength);
      const [op] =
        await h.client`SELECT state,provider_operation_id,remote_id,final_outcome_id FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
      expect(op).toMatchObject({
        state: "published",
        provider_operation_id: "v_direct~original",
        remote_id: "9007199254740993",
      });
      expect(op?.final_outcome_id).toBeTruthy();
      expect(await h.client`SELECT id FROM billing_subscriptions`).toHaveLength(
        0,
      );
    }, 30000);
    it("cancels before any creator dispatch with original unit released", async () => {
      const f = await owner(),
        { scheduled } = await schedule(f, 60000);
      const { POST: cancel } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/cancel/route"
      );
      const response = await cancel(
        request(
          `/api/publishing/workspaces/${f.workspaceId}/placements/cancel`,
          {
            requestKey: randomUUID(),
            placementId: scheduled.placementId,
            expectedRevision: 1,
          },
        ),
      );
      expect(response.status).toBe(200);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      const [outcome] =
        await h.client`SELECT o.state,r.kind,r.reason FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_outcomes r ON r.id=o.final_outcome_id WHERE o.workspace_id=${f.workspaceId}`;
      expect(outcome).toMatchObject({
        state: "cancelled",
        kind: "cancelled",
        reason: "cancelled_before_content",
      });
    }, 30000);
    async function tick(jobId: string) {
      await h.client`UPDATE publishing_jobs SET not_before=clock_timestamp() WHERE id=${jobId} AND status='waiting'`;
      return createPilotPublicationRuntime(h.db)(
        serviceCapabilityForCli("publishing.jobs.run"),
        { maxJobs: 1 },
      );
    }
    async function due(reviewed: { snapshot: { scheduledAt: string } }) {
      await new Promise((done) =>
        setTimeout(
          done,
          Math.max(
            0,
            Date.parse(reviewed.snapshot.scheduledAt) - Date.now() + 10,
          ),
        ),
      );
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
    it("cancels after acknowledged creator-only reads without any content create", async () => {
      const initialCreates = contentCreates;
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f, 3000);
      await due(reviewed);
      expect((await tick(scheduled.jobId)).advanced).toBe(1);
      expect((await cancel(f, scheduled.placementId)).status).toBe(200);
      expect(contentCreates).toBe(initialCreates);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      const rows =
        await h.client`SELECT p.kind,r.kind AS outcome FROM publishing_pilot_post_phases p JOIN publishing_pilot_post_outcomes r ON r.phase_id=p.id WHERE p.workspace_id=${f.workspaceId}`;
      expect(rows).toEqual([{ kind: "creator_check", outcome: "creator" }]);
    }, 30000);
    it("releases the creator-only original when rescheduling then confirms a fresh review under the same finite meter", async () => {
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f, 3000);
      await due(reviewed);
      expect((await tick(scheduled.jobId)).advanced).toBe(1);
      const { POST: reschedule } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/reschedule/review/route"
      );
      const next = await data(
        await reschedule(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/reschedule/review`,
            {
              requestKey: randomUUID(),
              placementId: scheduled.placementId,
              expectedRevision: 1,
              localDateTime: new Date(Date.now() + 60000)
                .toISOString()
                .slice(0, 19),
              timeZone: "UTC",
              tiktokDirectConsent: JSON.parse(
                String(
                  reviewed.snapshot.providerOptions._slowlane_tiktok_direct_v1,
                ),
              ).consent,
            },
          ),
        ),
      );
      expect(next.revision).toBe(2);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      const { POST: confirm } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
      );
      await data(
        await confirm(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/confirm`,
            {
              requestKey: randomUUID(),
              placementId: next.placementId,
              expectedRevision: 2,
              reviewDigest: next.digest,
            },
          ),
        ),
      );
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
      const operations =
        await h.client`SELECT placement_revision,state FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId} ORDER BY placement_revision`;
      expect(operations).toEqual([
        { placement_revision: 1, state: "cancelled" },
        { placement_revision: 2, state: "ready" },
      ]);
    }, 30000);
    it("retains an unknown initialized original and refuses cancel without a second create", async () => {
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f, 3000);
      await due(reviewed);
      await tick(scheduled.jobId);
      const initialCreates = contentCreates;
      initializeUnknown = true;
      try {
        await tick(scheduled.jobId);
      } finally {
        initializeUnknown = false;
      }
      expect(contentCreates).toBe(initialCreates + 1);
      expect((await cancel(f, scheduled.placementId)).status).toBe(409);
      await tick(scheduled.jobId);
      expect(contentCreates).toBe(initialCreates + 1);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
    }, 30000);
    async function delivery(
      f: Awaited<ReturnType<typeof owner>>,
      placementId: string,
    ) {
      const { GET } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/delivery/route"
      );
      return data(
        await GET(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/${placementId}/delivery`,
          ),
        ),
      );
    }
    async function recheck(
      f: Awaited<ReturnType<typeof owner>>,
      placementId: string,
      view: { operationId: string; version: string },
    ) {
      const { POST } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/recheck/route"
      );
      return POST(
        request(
          `/api/publishing/workspaces/${f.workspaceId}/placements/${placementId}/recheck`,
          {
            operationId: view.operationId,
            expectedVersion: view.version,
            requestKey: randomUUID(),
          },
        ),
      );
    }
    const endpointOf = (input: string | URL | Request) =>
      new URL(input instanceof Request ? input.url : String(input));
    it("regression: multiple original public IDs preserve all IDs and hold without automatic initialize or capture", async () => {
      creatorReads = statusReads = contentCreates = pullBytes = 0;
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f, 3000),
        originalFetch = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        async (input: string | URL | Request, init?: RequestInit) =>
          endpointOf(input).pathname === "/v2/post/publish/status/fetch/"
            ? Response.json({
                error: { code: "ok" },
                data: {
                  status: "PUBLISH_COMPLETE",
                  publicaly_available_post_id: [
                    "9007199254740993",
                    "9007199254740995",
                  ],
                },
              })
            : originalFetch(input, init),
      );
      try {
        await due(reviewed);
        await tick(scheduled.jobId);
        await tick(scheduled.jobId);
        await tick(scheduled.jobId);
        expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
        const [op] =
          await h.client`SELECT state,final_outcome_id,remote_id FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
        expect(op).toMatchObject({
          state: "unknown",
          final_outcome_id: null,
          remote_id: null,
        });
        const [outcome] =
          await h.client`SELECT reason,provider_receipt->'publicIds' AS ids FROM publishing_pilot_post_outcomes WHERE workspace_id=${f.workspaceId} AND reason='public_cardinality_unavailable'`;
        expect(outcome).toEqual({
          reason: "public_cardinality_unavailable",
          ids: ["9007199254740993", "9007199254740995"],
        });
        await tick(scheduled.jobId);
        expect(contentCreates).toBe(1);
      } finally {
        vi.stubGlobal("fetch", originalFetch);
      }
    }, 30000);
    it("regression: original private pull capability is origin-bound and current-grant-bound after initialize", async () => {
      creatorReads = statusReads = contentCreates = pullBytes = 0;
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f, 3000),
        originalFetch = globalThis.fetch;
      let sourceUrl = "";
      vi.stubGlobal(
        "fetch",
        async (input: string | URL | Request, init?: RequestInit) => {
          if (endpointOf(input).pathname === "/v2/post/publish/video/init/")
            sourceUrl = JSON.parse(String(init?.body)).source_info.video_url;
          return originalFetch(input, init);
        },
      );
      try {
        await due(reviewed);
        await tick(scheduled.jobId);
        await tick(scheduled.jobId);
        expect(sourceUrl).toBeTruthy();
        const { GET } = await import("@/app/api/creative/provider-media/route");
        const valid = await GET(new Request(sourceUrl));
        expect(valid.status).toBe(200);
        expect(Buffer.from(await valid.arrayBuffer()).toString()).toBe(
          "owned-preverified-video-fixture",
        );
        const foreign = new URL(sourceUrl);
        foreign.hostname = "unapproved-alias.example";
        const outside = await GET(new Request(foreign));
        const outsideStatus = outside.status;
        await outside.arrayBuffer();
        await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE workspace_id=${f.workspaceId}`;
        const revoked = await GET(new Request(sourceUrl));
        expect(revoked.status).toBe(401);
        await revoked.arrayBuffer();
        console.info(
          "INDEPENDENT_FETCH_BOUNDARIES",
          JSON.stringify({
            valid: 200,
            foreign: outsideStatus,
            revoked: revoked.status,
          }),
        );
        expect(outsideStatus).toBe(401);
      } finally {
        vi.stubGlobal("fetch", originalFetch);
      }
    }, 30000);
    it("regression: genuine late V2 initialize session is reachable through actual delivery and recheck without reinitializing", async () => {
      creatorReads = statusReads = contentCreates = pullBytes = 0;
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f, 3000),
        originalFetch = globalThis.fetch;
      vi.stubGlobal(
        "fetch",
        async (input: string | URL | Request, init?: RequestInit) => {
          const response = await originalFetch(input, init);
          if (endpointOf(input).pathname === "/v2/post/publish/video/init/")
            await h.client`UPDATE publishing_jobs SET fence=fence+1,status='attention',lease_until=NULL,reason='controlled_superseded_original' WHERE id=${scheduled.jobId} AND status='leased'`;
          return response;
        },
      );
      try {
        await due(reviewed);
        await tick(scheduled.jobId);
        await tick(scheduled.jobId);
        const [late] =
          await h.client`SELECT redacted_evidence->>'protocol' AS protocol,redacted_evidence->'outcome'->>'kind' AS kind FROM publishing_evidence_inbox WHERE workspace_id=${f.workspaceId}`;
        expect(late).toEqual({
          protocol: "pilot_publication_late_v2",
          kind: "session",
        });
        expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
        const view = await delivery(f, scheduled.placementId),
          response = await recheck(f, scheduled.placementId, view),
          status = response.status;
        await response.arrayBuffer();
        console.info(
          "INDEPENDENT_LATE_SESSION_REACHABILITY",
          JSON.stringify({
            canRecheck: view.canRecheck,
            status,
            creates: contentCreates,
            view,
          }),
        );
        expect(status).toBe(200);
        expect(view.canRecheck).toBe(true);
        expect(contentCreates).toBe(1);
        await tick(scheduled.jobId);
        const [recovered] =
          await h.client`SELECT provider_operation_id,state FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
        expect(recovered).toEqual({
          provider_operation_id: "v_direct~original",
          state: "ready",
        });
        expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
        const observed = await delivery(f, scheduled.placementId);
        expect(observed.canResume).toBe(false);
        expect(contentCreates).toBe(1);
      } finally {
        vi.stubGlobal("fetch", originalFetch);
      }
    }, 30000);
    it("regression: known multi-ID late receipt can traverse closed V2 recover matrix and remain held", async () => {
      creatorReads = statusReads = contentCreates = pullBytes = 0;
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f, 3000),
        originalFetch = globalThis.fetch;
      try {
        await due(reviewed);
        await tick(scheduled.jobId);
        await tick(scheduled.jobId);
        vi.stubGlobal(
          "fetch",
          async (input: string | URL | Request, init?: RequestInit) => {
            if (endpointOf(input).pathname !== "/v2/post/publish/status/fetch/")
              return originalFetch(input, init);
            await h.client`UPDATE publishing_jobs SET fence=fence+1,status='attention',lease_until=NULL,reason='controlled_superseded_status' WHERE id=${scheduled.jobId} AND status='leased'`;
            return Response.json({
              error: { code: "ok" },
              data: {
                status: "PUBLISH_COMPLETE",
                publicaly_available_post_id: [
                  "9007199254740993",
                  "9007199254740995",
                ],
              },
            });
          },
        );
        await tick(scheduled.jobId);
        vi.stubGlobal("fetch", originalFetch);
        const [late] =
          await h.client`SELECT redacted_evidence->'outcome'->>'reason' AS reason FROM publishing_evidence_inbox WHERE workspace_id=${f.workspaceId}`;
        expect(late.reason).toBe("public_cardinality_unavailable");
        const view = await delivery(f, scheduled.placementId),
          response = await recheck(f, scheduled.placementId, view);
        expect(response.status).toBe(200);
        await response.arrayBuffer();
        let run: unknown;
        try {
          run = await tick(scheduled.jobId);
        } catch (error) {
          run = {
            error: error instanceof Error ? error.message : String(error),
          };
        }
        const [fact] =
          await h.client`SELECT count(*)::int AS n FROM publishing_pilot_post_outcomes WHERE workspace_id=${f.workspaceId} AND kind='unknown' AND reason='public_cardinality_unavailable'`;
        console.info(
          "INDEPENDENT_LATE_MULTI_RECOVERY",
          JSON.stringify({
            run,
            applied: fact.n,
            usage: await usage(f.workspaceId),
          }),
        );
        expect(fact.n).toBe(1);
        expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
        expect(contentCreates).toBe(1);
      } finally {
        vi.stubGlobal("fetch", originalFetch);
      }
    }, 30000);
    it("regression: creator review cannot mint a fresh receipt after original10s deadline through post-HTTP lock wait", async () => {
      const f = await owner(),
        originalFetch = globalThis.fetch;
      let lock: Promise<unknown> | undefined,
        timer: ReturnType<typeof setTimeout> | undefined;
      let release: () => void = () => {};
      vi.stubGlobal(
        "fetch",
        async (input: string | URL | Request, init?: RequestInit) => {
          if (
            endpointOf(input).pathname !==
            "/v2/post/publish/creator_info/query/"
          )
            return originalFetch(input, init);
          await new Promise((r) => setTimeout(r, 7600));
          let entered!: () => void;
          const ready = new Promise<void>((r) => {
              entered = r;
            }),
            held = new Promise<void>((r) => {
              release = r;
            });
          lock = h.client.begin(async (tx) => {
            await tx`SELECT id FROM identity_workspaces WHERE id=${f.workspaceId} FOR UPDATE`;
            entered();
            await held;
          });
          await ready;
          timer = setTimeout(release, 2700);
          return originalFetch(input, init);
        },
      );
      try {
        const { POST } = await import(
          "@/app/api/publishing/workspaces/[workspaceId]/accounts/[accountId]/tiktok-creator-review/route"
        );
        const started = Date.now();
        const response = await POST(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/accounts/${f.accountId}/tiktok-creator-review`,
            { requestKey: randomUUID(), expectedAccountRevision: "1" },
          ),
        );
        const elapsed = Date.now() - started,
          status = response.status;
        await response.arrayBuffer();
        await lock;
        const [rows] =
          await h.client`SELECT count(*)::int AS n FROM publishing_tiktok_creator_reviews WHERE workspace_id=${f.workspaceId}`;
        console.info(
          "INDEPENDENT_CREATOR_DEADLINE",
          JSON.stringify({ elapsed, status, receipts: rows.n }),
        );
        expect(elapsed).toBeLessThan(10700);
        expect(status).toBe(503);
        expect(rows.n).toBe(0);
      } finally {
        clearTimeout(timer);
        release();
        await lock;
        vi.stubGlobal("fetch", originalFetch);
      }
    }, 30000);
  },
);
