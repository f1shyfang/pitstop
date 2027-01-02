import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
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
  journal = JSON.parse(
    readFileSync(
      new URL("../../../../drizzle/meta/_journal.json", import.meta.url),
      "utf8",
    ),
  ) as { entries: Array<{ tag: string }> },
  protocolEntries = journal.entries.filter((entry) =>
    entry.tag.startsWith("0032_"),
  ),
  native =
    databaseUrl && (protocolEntries.length > 0 || draft)
      ? describe
      : describe.skip,
  reviewedDraftHash =
    "560da4518bad8a72e0c8bb56a3e7a8a5f575ee8b4b508b8e939f010ae293114d",
  origin = "https://controlled-owned.example";
// Only leading migration comments may differ when the reviewed draft is registered.
function migrationBody(source: string) {
  return source.replace(/^(?:\s|--[^\n]*(?:\n|$))*/u, "");
}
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
  `TikTok direct PULL original pilot route (controlled prerequisites; ${protocolEntries.length > 0 ? "registered protocol" : "explicit candidate32"})`,
  () => {
    let h: ResearchFixture,
      subject: string,
      statusReads = 0,
      creatorReads = 0,
      contentCreates = 0,
      pullBytes = 0,
      initializeUnknown = false;
    let fixtureOpen = false;
    const objects = new Map<
      string,
      { workspaceId: string; bytes: Buffer; sha: string }
    >();
    beforeEach(async () => {
      fixtureOpen = false;
      objects.clear();
      statusReads = creatorReads = contentCreates = pullBytes = 0;
      initializeUnknown = false;
      current.sessionId = "controlled-tiktok-session";
      if (!databaseUrl) throw new Error("explicit_owned_database_required");
      expect(protocolEntries.length).toBeLessThanOrEqual(1);
      const reviewed = readFileSync(
        new URL(
          "./staging/0032_provider_aware_publication_v2.sql",
          import.meta.url,
        ),
        "utf8",
      );
      expect(createHash("sha256").update(reviewed).digest("hex")).toBe(
        reviewedDraftHash,
      );
      const registered = protocolEntries[0];
      if (registered) {
        expect(registered.tag).toMatch(/^0032_[a-z0-9_]+$/u);
        const canonical = readFileSync(
          new URL(`../../../../drizzle/${registered.tag}.sql`, import.meta.url),
          "utf8",
        );
        expect(migrationBody(canonical)).toBe(migrationBody(reviewed));
        // The fixture replays the actual complete journal; never reapply the draft.
        h = await openResearchFixture(databaseUrl);
        fixtureOpen = true;
      } else {
        if (!draft) throw new Error("explicit_owned_draft_required");
        const candidate = readFileSync(draft, "utf8");
        expect(createHash("sha256").update(candidate).digest("hex")).toBe(
          reviewedDraftHash,
        );
        h = await openResearchFixture(databaseUrl, 22);
        fixtureOpen = true;
        await h.client.begin(async (tx) => {
          for (const statement of candidate
            .split("--> statement-breakpoint")
            .map((value) => value.trim())
            .filter(Boolean))
            await tx.unsafe(statement);
        });
      }
      const [creatorTable] = await h.client`
        SELECT to_regclass(${`${h.namespace}.publishing_tiktok_creator_reviews`}) IS NOT NULL AS present`;
      expect(creatorTable?.present).toBe(true);
      const protocolColumns = await h.client`
        SELECT table_name,column_name FROM information_schema.columns
        WHERE table_schema=${h.namespace}
          AND (table_name,column_name) IN (
            ('publishing_pilot_post_operations','provider'),
            ('publishing_pilot_post_operations','provider_operation_id'),
            ('publishing_pilot_post_operations','creator_receipt_id'),
            ('publishing_pilot_post_phases','protocol'),
            ('publishing_pilot_post_phases','fetch_token_hash'),
            ('publishing_pilot_post_phases','fetch_expires_at'),
            ('publishing_pilot_post_outcomes','protocol'),
            ('publishing_pilot_post_outcomes','provider_receipt'))`;
      expect(protocolColumns).toHaveLength(8);
      console.info(
        "TIKTOK_NATIVE_BOOTSTRAP",
        JSON.stringify({
          mode: registered
            ? "registered full journal"
            : "explicit prefix22 plus candidate32",
          selectedPrefixLength: registered ? journal.entries.length : 22,
          reviewedDraftHash,
          manualDraftApplied: !registered,
        }),
      );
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
    }, 120000);
    beforeAll(async () => {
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
    afterEach(async () => {
      current.db = null;
      if (fixtureOpen) {
        fixtureOpen = false;
        await h.close();
      }
      objects.clear();
    });
    afterAll(async () => {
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
    // Confirmation rechecks PostgreSQL time after review. Allow for a busy
    // runner and whole-second truncation, then wait for the approved instant.
    async function schedule(
      f: Awaited<ReturnType<typeof owner>>,
      delayMs = 7000,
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
        { reviewed, scheduled } = await schedule(f);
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
        { reviewed, scheduled } = await schedule(f);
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
              localDateTime: new Date(Date.now() + 3600000)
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
        { reviewed, scheduled } = await schedule(f);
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
        { reviewed, scheduled } = await schedule(f),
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
        { reviewed, scheduled } = await schedule(f),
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
        { reviewed, scheduled } = await schedule(f),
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
        { reviewed, scheduled } = await schedule(f),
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

    async function editor(
      f: Awaited<ReturnType<typeof owner>>,
      placementId: string,
    ) {
      const { GET } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/editor/route"
      );
      return GET(
        request(
          `/api/publishing/workspaces/${f.workspaceId}/placements/${placementId}/editor`,
        ),
      );
    }
    it("mounted editor reads genuine saved account/media and new consent drives reschedule-confirm-cancel with no read mutations", async () => {
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f, 3600000),
        initialCreates = contentCreates;
      const counts = () => h.client`SELECT encode(digest(jsonb_build_object(
        'usage',(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM billing_pilot_usage t WHERE workspace_id=${f.workspaceId}),
        'grants',(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM billing_pilot_grants t WHERE workspace_id=${f.workspaceId}),
        'reservations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM billing_pilot_reservations t WHERE workspace_id=${f.workspaceId}),
        'lines',(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM billing_pilot_reservation_lines t WHERE workspace_id=${f.workspaceId}),
        'retentions',(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM creative_distribution_retentions t WHERE workspace_id=${f.workspaceId}),
        'audits',(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM identity_audit_events t WHERE workspace_id=${f.workspaceId}),
        'commands',(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM publishing_commands t WHERE workspace_id=${f.workspaceId}),
        'operations',(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM publishing_pilot_post_operations t WHERE workspace_id=${f.workspaceId}),
        'jobs',(SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM publishing_jobs t WHERE workspace_id=${f.workspaceId})
      )::text,'sha256'),'hex') AS unchanged`;
      const before = await counts(),
        response = await editor(f, scheduled.placementId),
        context = await data(response);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(await counts()).toEqual(before);
      expect(context).toMatchObject({
        workspaceId: f.workspaceId,
        placementId: scheduled.placementId,
        revision: 1,
        canCancel: true,
        canReschedule: true,
        account: { id: f.accountId, revision: "1" },
        media: { id: f.mediaId, assetVersion: "1" },
      });
      expect(context.media.durationMs).toBeGreaterThan(0);
      expect(context.media.previewPath).toContain(
        `/creative/media/${f.mediaId}/preview?version=1`,
      );
      const keys = (value: unknown): string[] =>
        value && typeof value === "object"
          ? Object.entries(value).flatMap(([k, v]) => [k, ...keys(v)])
          : [];
      expect(
        keys(context).filter((k) =>
          /credential|object|session|fence|token|providerOptions/iu.test(k),
        ),
      ).toEqual([]);
      const { POST: creator } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/accounts/[accountId]/tiktok-creator-review/route"
      );
      const receipt = await data(
        await creator(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/accounts/${f.accountId}/tiktok-creator-review`,
            {
              requestKey: randomUUID(),
              expectedAccountRevision: context.account.revision,
            },
          ),
        ),
      );
      const original = JSON.parse(
        String(reviewed.snapshot.providerOptions._slowlane_tiktok_direct_v1),
      ).consent;
      const { POST: reschedule } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/reschedule/review/route"
      );
      const next = await data(
        await reschedule(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/reschedule/review`,
            {
              requestKey: randomUUID(),
              placementId: context.placementId,
              expectedRevision: context.revision,
              localDateTime: new Date(Date.now() + 7200000)
                .toISOString()
                .slice(0, 19),
              timeZone: "UTC",
              tiktokDirectConsent: {
                ...original,
                creatorReceiptId: receipt.receiptId,
                creatorReceiptDigest: receipt.digest,
              },
            },
          ),
        ),
      );
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      expect(await data(await editor(f, scheduled.placementId))).toMatchObject({
        revision: 2,
        state: "draft",
        canCancel: true,
      });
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
              expectedRevision: next.revision,
              reviewDigest: next.digest,
            },
          ),
        ),
      );
      const actual = await data(await editor(f, scheduled.placementId));
      expect(actual).toMatchObject({
        revision: 2,
        state: "scheduled",
        canCancel: true,
      });
      const { POST: cancel } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/cancel/route"
      );
      expect(
        (
          await cancel(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/placements/cancel`,
              {
                requestKey: randomUUID(),
                placementId: actual.placementId,
                expectedRevision: actual.revision,
              },
            ),
          )
        ).status,
      ).toBe(200);
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "0" });
      expect(contentCreates).toBe(initialCreates);
    }, 30000);
    it("mounted editor denies missing/foreign identity, preserves local cancellation without provider config and blocks unknown content", async () => {
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f),
        clerk = current.clerkUserId;
      current.sessionId = "";
      try {
        expect((await editor(f, scheduled.placementId)).status).toBe(401);
      } finally {
        current.sessionId = "controlled-tiktok-session";
      }
      const memberId = randomUUID(),
        memberClerk = `controlled-editor-member-${memberId}`;
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${memberClerk})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${memberId})`;
      current.clerkUserId = memberClerk;
      try {
        expect(
          await data(await editor(f, scheduled.placementId)),
        ).toMatchObject({ canCancel: true, canReschedule: true });
      } finally {
        current.clerkUserId = clerk;
      }
      const other = await h.ownerFixture();
      current.clerkUserId = other.actor.clerkUserId;
      try {
        expect((await editor(f, scheduled.placementId)).status).toBe(404);
      } finally {
        current.clerkUserId = clerk;
      }
      const original = process.env.TIKTOK_CLIENT_KEY;
      vi.stubEnv("TIKTOK_CLIENT_KEY", "");
      try {
        expect(
          await data(await editor(f, scheduled.placementId)),
        ).toMatchObject({ canCancel: true, canReschedule: false });
      } finally {
        vi.stubEnv("TIKTOK_CLIENT_KEY", original);
      }
      await due(reviewed);
      await tick(scheduled.jobId);
      initializeUnknown = true;
      try {
        await tick(scheduled.jobId);
      } finally {
        initializeUnknown = false;
      }
      expect(await data(await editor(f, scheduled.placementId))).toMatchObject({
        canCancel: false,
        canReschedule: false,
      });
    }, 30000);
    it("mounted public evidence pages preserve every lossless original ID and reject stale ID-set cursors after real late evidence", async () => {
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f),
        originalFetch = globalThis.fetch,
        initialCreates = contentCreates;
      let ids = Array.from({ length: 100 }, (_, i) =>
        String(BigInt("1000000000000000000") + BigInt(i)),
      );
      let entered: () => void = () => {},
        release: () => void = () => {};
      let paused = false;
      vi.stubGlobal(
        "fetch",
        async (input: string | URL | Request, init?: RequestInit) => {
          if (endpointOf(input).pathname !== "/v2/post/publish/status/fetch/")
            return originalFetch(input, init);
          if (paused) {
            entered();
            await new Promise<void>((r) => {
              release = r;
            });
            await h.client`UPDATE publishing_jobs SET fence=fence+1,status='attention',lease_until=NULL WHERE id=${scheduled.jobId} AND status='leased'`;
          }
          return Response.json({
            error: { code: "ok" },
            data: {
              status: "PUBLISH_COMPLETE",
              publicaly_available_post_id: ids,
            },
          });
        },
      );
      try {
        await due(reviewed);
        await tick(scheduled.jobId);
        await tick(scheduled.jobId);
        await tick(scheduled.jobId);
        let view = await delivery(f, scheduled.placementId);
        expect(view.publicEvidence.page.publicIds).toEqual(ids);
        expect((await recheck(f, scheduled.placementId, view)).status).toBe(
          200,
        );
        const second = Array.from({ length: 100 }, (_, i) =>
          String(BigInt("2000000000000000000") + BigInt(i)),
        );
        ids = second;
        await tick(scheduled.jobId);
        view = await delivery(f, scheduled.placementId);
        expect(view.publicEvidence.page.publicIds).toHaveLength(100);
        expect(view.publicEvidence.nextCursor).toBeTruthy();
        expect(view.publicEvidence.page.cardinalityAttention).toBe(true);
        const { GET } = await import(
          "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/delivery/evidence/route"
        );
        const page = await data(
          await GET(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/placements/${scheduled.placementId}/delivery/evidence?${new URLSearchParams({ cursor: view.publicEvidence.nextCursor })}`,
            ),
          ),
        );
        expect(page.page.publicIds).toEqual(second);
        expect(page.nextCursor).toBeNull();
        expect((await recheck(f, scheduled.placementId, view)).status).toBe(
          200,
        );
        paused = true;
        const ready = new Promise<void>((r) => {
          entered = r;
        });
        const pending = tick(scheduled.jobId);
        await ready;
        const during = await delivery(f, scheduled.placementId);
        ids = ["3000000000000000000"];
        release();
        await pending;
        paused = false;
        expect(
          (
            await GET(
              request(
                `/api/publishing/workspaces/${f.workspaceId}/placements/${scheduled.placementId}/delivery/evidence?${new URLSearchParams({ cursor: during.publicEvidence.nextCursor })}`,
              ),
            )
          ).status,
        ).toBe(409);
        const fresh = await delivery(f, scheduled.placementId);
        expect(fresh.version).toBe(during.version);
        expect(fresh.publicEvidence.page.cardinalityAttention).toBe(true);
        expect(fresh.canResume).toBe(false);
        expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "1" });
        expect(contentCreates).toBe(initialCreates + 1);
      } finally {
        release();
        vi.stubGlobal("fetch", originalFetch);
      }
    }, 30000);
    async function prepareReviewOnly(
      f: Awaited<ReturnType<typeof owner>>,
      delayMs = 10000,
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
      return reviewed;
    }

    it("cardinality: two genuine single-ID originals block new confirmation when their IDs differ", async () => {
      creatorReads = statusReads = contentCreates = pullBytes = 0;
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f, 10000);
      const originalFetch = globalThis.fetch;
      await due(reviewed);
      await tick(scheduled.jobId);
      await tick(scheduled.jobId);
      const [operation] =
        await h.client`SELECT id,reservation_id FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
      let ready!: () => void, release!: () => void;
      const entered = new Promise<void>((r) => {
          ready = r;
        }),
        held = new Promise<void>((r) => {
          release = r;
        });
      let statusCalls = 0,
        oldWorker: Promise<unknown> | undefined;
      const response = (id: string) =>
        Response.json({
          error: { code: "ok" },
          data: {
            status: "PUBLISH_COMPLETE",
            publicaly_available_post_id: [id],
          },
        });
      vi.stubGlobal(
        "fetch",
        async (input: string | URL | Request, init?: RequestInit) => {
          const endpoint = new URL(
            input instanceof Request ? input.url : String(input),
          );
          if (endpoint.pathname !== "/v2/post/publish/status/fetch/")
            return originalFetch(input, init);
          statusCalls++;
          if (statusCalls === 1) {
            await h.client`UPDATE publishing_jobs SET fence=fence+1,status='attention',lease_until=NULL,reason='controlled_original_status_fence_loss' WHERE id=${scheduled.jobId} AND status='leased'`;
            ready();
            await held;
            return response("9007199254740995");
          }
          return response("9007199254740993");
        },
      );
      try {
        oldWorker = tick(scheduled.jobId);
        await entered;
        const view = await delivery(f, scheduled.placementId),
          rechecked = await recheck(f, scheduled.placementId, view);
        expect(rechecked.status).toBe(200);
        await rechecked.arrayBuffer();
        const winningRun = await tick(scheduled.jobId);
        const afterWinner = await usage(f.workspaceId);
        const [winner] =
          await h.client`SELECT r.kind,r.remote_id,o.state FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_outcomes r ON r.id=o.final_outcome_id WHERE o.id=${operation.id}`;
        expect(winner).toMatchObject({
          kind: "public",
          remote_id: "9007199254740993",
          state: "published",
        });
        expect(afterWinner).toEqual({ used: "1", held: "0" });
        // Review before the late result can change admission, without spending
        // the confirmation window waiting for the first publication.
        const nextReview = await prepareReviewOnly(f);
        release();
        const lateRun = await oldWorker;
        const known = await h.client`SELECT DISTINCT id FROM (
          SELECT jsonb_array_elements_text(r.provider_receipt->'publicIds') AS id FROM publishing_pilot_post_outcomes r WHERE r.workspace_id=${f.workspaceId} AND r.operation_id=${operation.id}
          UNION ALL
          SELECT jsonb_array_elements_text(e.redacted_evidence->'outcome'->'providerReceipt'->'publicIds') AS id FROM publishing_evidence_inbox e WHERE e.workspace_id=${f.workspaceId} AND e.job_id=${scheduled.jobId} AND e.redacted_evidence->>'protocol'='pilot_publication_late_v2'
        ) known ORDER BY id`;
        expect(known.map((r) => r.id)).toEqual([
          "9007199254740993",
          "9007199254740995",
        ]);
        const late =
          await h.client`SELECT redacted_evidence->>'protocol' AS protocol,redacted_evidence->'outcome'->>'kind' AS kind,redacted_evidence->'outcome'->>'remoteId' AS remote_id FROM publishing_evidence_inbox WHERE workspace_id=${f.workspaceId} AND job_id=${scheduled.jobId}`;
        expect(late).toEqual([
          {
            protocol: "pilot_publication_late_v2",
            kind: "public",
            remote_id: "9007199254740995",
          },
        ]);
        expect(await usage(f.workspaceId)).toEqual({ used: "1", held: "0" });
        const [nativeAnomaly] =
          await h.client`SELECT publishing_post_has_operation_cardinality_anomaly(${f.workspaceId}::uuid,${operation.id}::uuid) AS operation,publishing_post_has_cardinality_anomaly(${f.workspaceId}::uuid) AS workspace`;
        const { publicationCardinalityAnomaly } = await import(
          "@/modules/publishing/infrastructure/publication-cardinality"
        );
        const applicationAnomaly = await h.db.transaction((tx) =>
          publicationCardinalityAnomaly(tx, f.workspaceId, operation.id),
        );
        const { POST: confirm } = await import(
          "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
        );
        const confirmed = await confirm(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/confirm`,
            {
              requestKey: randomUUID(),
              placementId: nextReview.placementId,
              expectedRevision: nextReview.revision,
              reviewDigest: nextReview.digest,
            },
          ),
        );
        const confirmationStatus = confirmed.status,
          confirmedBody = await confirmed.json();
        if (confirmed.ok) {
          await due(nextReview);
          await tick(confirmedBody.data.jobId);
          await tick(confirmedBody.data.jobId);
        }
        const [originalReservation] =
          await h.client`SELECT state FROM billing_pilot_reservations WHERE id=${operation.reservation_id}`;
        const [originalPublicFacts] =
          await h.client`SELECT count(*)::int AS n FROM publishing_pilot_post_outcomes WHERE operation_id=${operation.id} AND kind='public'`;
        console.info(
          "INDEPENDENT_UNION_CARDINALITY",
          JSON.stringify({
            statusCalls,
            winningRun,
            lateRun,
            knownIds: known.map((r) => r.id),
            late,
            nativeAnomaly,
            applicationAnomaly,
            confirmationStatus,
            confirmedBody,
            contentCreates,
            usage: await usage(f.workspaceId),
            originalReservation,
            originalPublicFacts: originalPublicFacts.n,
          }),
        );
        expect(originalReservation.state).toBe("captured");
        expect(originalPublicFacts.n).toBe(1);
        expect(nativeAnomaly).toEqual({ operation: true, workspace: true });
        expect(applicationAnomaly).toBe(true);
        expect(confirmationStatus).toBe(409);
        expect(contentCreates).toBe(1);
      } finally {
        release();
        await oldWorker;
        vi.stubGlobal("fetch", originalFetch);
      }
    }, 30000);
    it("cardinality: a repeated same public ID across winning and late originals preserves admission", async () => {
      creatorReads = statusReads = contentCreates = pullBytes = 0;
      const f = await owner(),
        { reviewed, scheduled } = await schedule(f, 10000);
      const originalFetch = globalThis.fetch;
      await due(reviewed);
      await tick(scheduled.jobId);
      await tick(scheduled.jobId);
      const [operation] =
        await h.client`SELECT id,reservation_id FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`;
      let ready!: () => void, release!: () => void;
      const entered = new Promise<void>((r) => {
          ready = r;
        }),
        held = new Promise<void>((r) => {
          release = r;
        });
      let statusCalls = 0,
        oldWorker: Promise<unknown> | undefined;
      const response = (id: string) =>
        Response.json({
          error: { code: "ok" },
          data: {
            status: "PUBLISH_COMPLETE",
            publicaly_available_post_id: [id],
          },
        });
      vi.stubGlobal(
        "fetch",
        async (input: string | URL | Request, init?: RequestInit) => {
          const endpoint = new URL(
            input instanceof Request ? input.url : String(input),
          );
          if (endpoint.pathname !== "/v2/post/publish/status/fetch/")
            return originalFetch(input, init);
          statusCalls++;
          if (statusCalls === 1) {
            await h.client`UPDATE publishing_jobs SET fence=fence+1,status='attention',lease_until=NULL,reason='controlled_original_status_fence_loss' WHERE id=${scheduled.jobId} AND status='leased'`;
            ready();
            await held;
            return response("9007199254740993");
          }
          return response("9007199254740993");
        },
      );
      try {
        oldWorker = tick(scheduled.jobId);
        await entered;
        const view = await delivery(f, scheduled.placementId),
          rechecked = await recheck(f, scheduled.placementId, view);
        expect(rechecked.status).toBe(200);
        await rechecked.arrayBuffer();
        const winningRun = await tick(scheduled.jobId);
        const afterWinner = await usage(f.workspaceId);
        const [winner] =
          await h.client`SELECT r.kind,r.remote_id,o.state FROM publishing_pilot_post_operations o JOIN publishing_pilot_post_outcomes r ON r.id=o.final_outcome_id WHERE o.id=${operation.id}`;
        expect(winner).toMatchObject({
          kind: "public",
          remote_id: "9007199254740993",
          state: "published",
        });
        expect(afterWinner).toEqual({ used: "1", held: "0" });
        // Review before the late result can change admission, without spending
        // the confirmation window waiting for the first publication.
        const nextReview = await prepareReviewOnly(f);
        release();
        const lateRun = await oldWorker;
        const known = await h.client`SELECT DISTINCT id FROM (
          SELECT jsonb_array_elements_text(r.provider_receipt->'publicIds') AS id FROM publishing_pilot_post_outcomes r WHERE r.workspace_id=${f.workspaceId} AND r.operation_id=${operation.id}
          UNION ALL
          SELECT jsonb_array_elements_text(e.redacted_evidence->'outcome'->'providerReceipt'->'publicIds') AS id FROM publishing_evidence_inbox e WHERE e.workspace_id=${f.workspaceId} AND e.job_id=${scheduled.jobId} AND e.redacted_evidence->>'protocol'='pilot_publication_late_v2'
        ) known ORDER BY id`;
        expect(known.map((r) => r.id)).toEqual(["9007199254740993"]);
        const late =
          await h.client`SELECT redacted_evidence->>'protocol' AS protocol,redacted_evidence->'outcome'->>'kind' AS kind,redacted_evidence->'outcome'->>'remoteId' AS remote_id FROM publishing_evidence_inbox WHERE workspace_id=${f.workspaceId} AND job_id=${scheduled.jobId}`;
        expect(late).toEqual([
          {
            protocol: "pilot_publication_late_v2",
            kind: "public",
            remote_id: "9007199254740993",
          },
        ]);
        expect(await usage(f.workspaceId)).toEqual({ used: "1", held: "0" });
        const [nativeAnomaly] =
          await h.client`SELECT publishing_post_has_operation_cardinality_anomaly(${f.workspaceId}::uuid,${operation.id}::uuid) AS operation,publishing_post_has_cardinality_anomaly(${f.workspaceId}::uuid) AS workspace`;
        const { publicationCardinalityAnomaly } = await import(
          "@/modules/publishing/infrastructure/publication-cardinality"
        );
        const applicationAnomaly = await h.db.transaction((tx) =>
          publicationCardinalityAnomaly(tx, f.workspaceId, operation.id),
        );
        const { POST: confirm } = await import(
          "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
        );
        const confirmed = await confirm(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/confirm`,
            {
              requestKey: randomUUID(),
              placementId: nextReview.placementId,
              expectedRevision: nextReview.revision,
              reviewDigest: nextReview.digest,
            },
          ),
        );
        const confirmationStatus = confirmed.status,
          confirmedBody = await confirmed.json();
        if (confirmed.ok) {
          await due(nextReview);
          await tick(confirmedBody.data.jobId);
          await tick(confirmedBody.data.jobId);
        }
        const [originalReservation] =
          await h.client`SELECT state FROM billing_pilot_reservations WHERE id=${operation.reservation_id}`;
        const [originalPublicFacts] =
          await h.client`SELECT count(*)::int AS n FROM publishing_pilot_post_outcomes WHERE operation_id=${operation.id} AND kind='public'`;
        console.info(
          "REPEATED_ORIGINAL_ID_CARDINALITY",
          JSON.stringify({
            statusCalls,
            winningRun,
            lateRun,
            knownIds: known.map((r) => r.id),
            late,
            nativeAnomaly,
            applicationAnomaly,
            confirmationStatus,
            confirmedBody,
            contentCreates,
            usage: await usage(f.workspaceId),
            originalReservation,
            originalPublicFacts: originalPublicFacts.n,
          }),
        );
        expect(originalReservation.state).toBe("captured");
        expect(originalPublicFacts.n).toBe(1);
        expect(nativeAnomaly).toEqual({ operation: false, workspace: false });
        expect(applicationAnomaly).toBe(false);
        expect(confirmationStatus).toBe(200);
        expect(contentCreates).toBe(2);
      } finally {
        release();
        await oldWorker;
        vi.stubGlobal("fetch", originalFetch);
      }
    }, 30000);

    it("cardinality: different single public IDs on separate original operations do not block another confirmation", async () => {
      const f = await owner(),
        first = await schedule(f),
        next = await prepareReviewOnly(f),
        third = await prepareReviewOnly(f, 60000);
      const { POST: confirm } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
      );
      const confirmReview = (reviewed: typeof next) =>
        confirm(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/confirm`,
            {
              requestKey: randomUUID(),
              placementId: reviewed.placementId,
              expectedRevision: reviewed.revision,
              reviewDigest: reviewed.digest,
            },
          ),
        );
      const second = await data(await confirmReview(next));
      expect(await usage(f.workspaceId)).toEqual({ used: "0", held: "2" });
      const originalFetch = globalThis.fetch;
      let initialized = 0,
        statusCalls = 0;
      vi.stubGlobal(
        "fetch",
        async (input: string | URL | Request, init?: RequestInit) => {
          const path = endpointOf(input).pathname;
          if (path === "/v2/post/publish/video/init/") {
            const result = await originalFetch(input, init),
              body = await result.json();
            initialized++;
            return Response.json({
              ...body,
              data: { ...body.data, publish_id: `v_distinct~${initialized}` },
            });
          }
          if (path === "/v2/post/publish/status/fetch/") {
            const id = JSON.parse(String(init?.body)).publish_id;
            if (!["v_distinct~1", "v_distinct~2"].includes(id))
              throw new Error("unexpected_controlled_original_locator");
            statusCalls++;
            return Response.json({
              error: { code: "ok" },
              data: {
                status: "PUBLISH_COMPLETE",
                publicaly_available_post_id: [
                  id === "v_distinct~1"
                    ? "9007199254740993"
                    : "9007199254740995",
                ],
              },
            });
          }
          return originalFetch(input, init);
        },
      );
      try {
        await due(first.reviewed);
        await tick(first.scheduled.jobId);
        await tick(first.scheduled.jobId);
        await tick(first.scheduled.jobId);
        expect(await usage(f.workspaceId)).toEqual({ used: "1", held: "1" });
        await due(next);
        await tick(second.jobId);
        await tick(second.jobId);
        await tick(second.jobId);
        expect(await usage(f.workspaceId)).toEqual({ used: "2", held: "0" });
        const originals =
          await h.client`SELECT o.id,o.provider_operation_id,o.remote_id,publishing_post_has_operation_cardinality_anomaly(o.workspace_id,o.id) AS anomaly FROM publishing_pilot_post_operations o WHERE o.workspace_id=${f.workspaceId} ORDER BY o.remote_id`;
        expect(originals.map((row) => row.remote_id)).toEqual([
          "9007199254740993",
          "9007199254740995",
        ]);
        expect(originals.every((row) => row.anomaly === false)).toBe(true);
        const [workspace] =
          await h.client`SELECT publishing_post_has_cardinality_anomaly(${f.workspaceId}::uuid) AS anomaly`;
        const { publicationCardinalityAnomaly } = await import(
          "@/modules/publishing/infrastructure/publication-cardinality"
        );
        const application = await h.db.transaction((tx) =>
          publicationCardinalityAnomaly(tx, f.workspaceId),
        );
        expect(workspace.anomaly).toBe(false);
        expect(application).toBe(false);
        const confirmed = await confirmReview(third);
        expect(confirmed.status).toBe(200);
        await confirmed.arrayBuffer();
        expect(await usage(f.workspaceId)).toEqual({ used: "2", held: "1" });
        expect(initialized).toBe(2);
        expect(contentCreates).toBe(2);
        expect(statusCalls).toBe(2);
        console.info(
          "SEPARATE_ORIGINALS_CARDINALITY",
          JSON.stringify({
            originals,
            workspace,
            application,
            confirmationStatus: 200,
            initialized,
            statusCalls,
            usage: await usage(f.workspaceId),
          }),
        );
      } finally {
        vi.stubGlobal("fetch", originalFetch);
      }
    }, 30000);
  },
);
