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
      pullBytes = 0;
    const objects = new Map<
      string,
      { workspaceId: string; bytes: Buffer; sha: string }
    >();
    beforeAll(async () => {
      if (!databaseUrl || !draft)
        throw new Error("explicit_owned_draft_required");
      h = await openResearchFixture(databaseUrl);
      for (const statement of readFileSync(draft, "utf8")
        .split("--> statement-breakpoint")
        .map((value) => value.trim())
        .filter(Boolean))
        await h.client.unsafe(statement);
      current.db = h.db;
      subject = `controlled-tiktok-${randomUUID()}`;
      for (const [key, value] of Object.entries({
        APP_ORIGIN: origin,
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
    it("connects with actual basic grant, reviews without hold, then pulls exact media and captures only one public original", async () => {
      const f = await owner();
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
              localDateTime: new Date(Date.now() + 3000)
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
      const errors: unknown[] = [];
      const originalTransaction = h.db.transaction.bind(h.db);
      h.db.transaction = (async (callback: any, ...args: any[]) => {
        try {
          return await (originalTransaction as any)(callback, ...args);
        } catch (error) {
          const e = error as {
            message?: string;
            cause?: { message?: string; code?: string };
          };
          errors.push({
            message: e.message,
            cause: e.cause?.message,
            code: e.cause?.code,
          });
          throw error;
        }
      }) as typeof h.db.transaction;
      for (let i = 0; i < 4; i++) {
        await h.client`UPDATE publishing_jobs SET not_before=clock_timestamp() WHERE id=${scheduled.jobId} AND status='waiting'`;
        const result = await run(cap, { maxJobs: 1 });
        if (result.advanced !== 1) {
          const state =
            await h.client`SELECT o.state,o.version::text,j.status,j.reason,j.fence::text,(SELECT count(*) FROM publishing_pilot_post_phases WHERE operation_id=o.id)::text AS phases FROM publishing_pilot_post_operations o JOIN publishing_jobs j ON j.id=o.job_id WHERE o.workspace_id=${f.workspaceId}`;
          throw new Error(JSON.stringify({ tick: i, result, state, errors }));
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
  },
);
