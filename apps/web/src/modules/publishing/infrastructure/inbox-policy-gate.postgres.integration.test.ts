import { randomBytes, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  controlPublicationStorageTransport,
  seedPublicationCreative,
} from "./pilot-publication-native.test-fixture";

const boundary = vi.hoisted(() => {
  const state = {
    db: null as AppDb | null,
    clerkUserId: "",
    transport: null as typeof fetch | null,
  };
  vi.stubGlobal(
    "fetch",
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (!state.transport) throw new Error("uncontrolled_HTTP_forbidden");
      return state.transport(input, init);
    },
  );
  return state;
});
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!boundary.db) throw new Error("owned_database_required");
    return boundary.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: boundary.clerkUserId,
    sessionId: "owned-inbox-gate-session",
  }),
}));

const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL;
if (process.env.PILOT_CONNECTION_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_CONNECTION_TEST_DATABASE_URL_required");
const origin = "https://controlled-inbox-gate.example";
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
  expect(response.status, JSON.stringify(body)).toBeLessThan(300);
  return body.data;
}

describe.skipIf(!url)(
  "actual default Inbox gate preserves Direct with genuine OAuth grants",
  () => {
    let h: ResearchFixture;
    let subject = "",
      grantedScopes: string[] = [],
      contentCalls = 0;
    const objects = new Map<
      string,
      { workspaceId: string; bytes: Buffer; sha: string }
    >();
    beforeAll(async () => {
      if (!url) throw new Error("explicit_owned_database_required");
      h = await openResearchFixture(url);
      boundary.db = h.db;
      for (const [key, value] of Object.entries({
        APP_ORIGIN: origin,
        TIKTOK_CLIENT_KEY: "controlled-inbox-gate-client",
        TIKTOK_CLIENT_SECRET: "controlled-inbox-gate-secret",
        PUBLISHING_KEYRING_ACTIVE_ID: "inbox-gate-v1",
        PUBLISHING_KEYRING_KEYS: JSON.stringify({
          "inbox-gate-v1": randomBytes(32).toString("base64"),
        }),
        PUBLISHING_TIKTOK_DIRECT_AUDIT_SHA256: "a".repeat(64),
        PUBLISHING_TIKTOK_SCHEDULING_REVIEW_SHA256: "b".repeat(64),
        PUBLISHING_TIKTOK_URL_PROPERTY_SHA256: "c".repeat(64),
        INTERNAL_JOB_TOKEN: "owned-inbox-gate-service-token-000000000000",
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
      boundary.transport = async (input, init) => {
        const endpoint = new URL(
          input instanceof Request ? input.url : String(input),
        );
        if (endpoint.origin !== "https://open.tiktokapis.com")
          throw new Error("external_HTTP_forbidden");
        if (endpoint.pathname === "/v2/oauth/token/") {
          expect(init?.method).toBe("POST");
          return Response.json({
            access_token: "owned-controlled-TikTok-token",
            expires_in: 3600,
            scope: grantedScopes.join(","),
          });
        }
        if (endpoint.pathname === "/v2/user/info/") {
          expect(endpoint.searchParams.get("fields")).toBe(
            "open_id,display_name",
          );
          return Response.json({
            error: { code: "ok" },
            data: {
              user: {
                open_id: subject,
                display_name: "Owned controlled creator",
              },
            },
          });
        }
        contentCalls++;
        throw new Error("publication_or_creator_HTTP_forbidden_by_test");
      };
    }, 120_000);
    afterAll(async () => {
      boundary.db = null;
      boundary.transport = null;
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      if (h) await h.close();
    });

    for (const hasInboxGrant of [false, true]) {
      it(`keeps Inbox unavailable with video.upload ${hasInboxGrant ? "present" : "absent"} while genuine Direct is ready`, async () => {
        const [
          { GET: callback },
          { GET: accountsRoute },
          { GET: candidates },
          { POST: select },
          { GET: opening, POST: recover },
          { POST: start },
          { POST: confirm },
          { GET: options },
          { POST: review },
        ] = await Promise.all([
          import("@/app/api/publishing/connections/tiktok/callback/route"),
          import(
            "@/app/api/publishing/workspaces/[workspaceId]/accounts/route"
          ),
          import("@/app/api/publishing/oauth/[workspaceId]/[flowId]/route"),
          import(
            "@/app/api/publishing/oauth/[workspaceId]/[flowId]/select/route"
          ),
          import(
            "@/app/api/publishing/workspaces/[workspaceId]/connection-capacity/route"
          ),
          import(
            "@/app/api/publishing/workspaces/[workspaceId]/connections/[provider]/route"
          ),
          import(
            "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
          ),
          import(
            "@/app/api/publishing/workspaces/[workspaceId]/placements/options/route"
          ),
          import(
            "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
          ),
        ]);
        const f = await h.ownerFixture();
        boundary.clerkUserId = f.actor.clerkUserId;
        subject = `owned-inbox-gate-${randomUUID()}`;
        grantedScopes = [
          "user.info.basic",
          "video.publish",
          ...(hasInboxGrant ? ["video.upload"] : []),
        ];
        contentCalls = 0;
        const first = await data(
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
                expectedSnapshotSequence: first.snapshotSequence,
                disclosureVersion: "current-publishing-connections-v1",
              },
            ),
          ),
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
                `/api/publishing/connections/tiktok/callback?state=${new URL(begun.authorizationUrl).searchParams.get("state")}&code=owned-code`,
              ),
            )
          ).status,
        ).toBe(303);
        const offered = await data(
          await candidates(
            request(`/api/publishing/oauth/${f.workspaceId}/${begun.flowId}`),
          ),
        );
        const connected = await data(
          await select(
            request(
              `/api/publishing/oauth/${f.workspaceId}/${begun.flowId}/select`,
              {
                providerSubject: subject,
                expectedFlowRevision: offered.revision,
              },
            ),
          ),
        );
        const [actual] =
          await h.client`SELECT granted_scopes,mode_capabilities FROM publishing_accounts WHERE workspace_id=${f.workspaceId} AND id=${connected.accountId}`;
        expect(actual.granted_scopes).toEqual(grantedScopes);
        expect(actual.mode_capabilities).toMatchObject({
          tiktok_direct: true,
          tiktok_inbox: hasInboxGrant,
        });
        const publicAccounts = await data(
          await accountsRoute(
            request(`/api/publishing/workspaces/${f.workspaceId}/accounts`),
          ),
        );
        const publicAccount = publicAccounts.items.find(
          (item: { id: string }) => item.id === connected.accountId,
        );
        expect(publicAccount.capabilities).toContainEqual(
          expect.objectContaining({ mode: "tiktok_direct", available: true }),
        );
        expect(publicAccount.capabilities).toContainEqual(
          expect.objectContaining({ mode: "tiktok_inbox", available: false }),
        );
        const media = await seedPublicationCreative(h, f, objects);
        const listed = await data(
          await options(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/placements/options?creativeVersionId=${media.variantId}`,
            ),
          ),
        );
        const account = listed.accounts.find(
          (item: { id: string }) => item.id === connected.accountId,
        );
        expect(account.capabilities).toContainEqual(
          expect.objectContaining({ mode: "tiktok_direct", available: true }),
        );
        expect(account.capabilities).toContainEqual(
          expect.objectContaining({
            mode: "tiktok_inbox",
            available: false,
            reason: "unsupported",
          }),
        );
        const postingBefore =
          await h.client`SELECT to_jsonb(u) AS value FROM billing_pilot_usage u WHERE workspace_id=${f.workspaceId} AND meter='publishing.posts'`;
        const reservationsBefore =
          await h.client`SELECT id,state FROM billing_pilot_reservations WHERE workspace_id=${f.workspaceId} ORDER BY id`;
        for (const audience of ["inbox_user_choice", "public"]) {
          const response = await review(
            request(
              `/api/publishing/workspaces/${f.workspaceId}/placements/review`,
              {
                requestKey: randomUUID(),
                creativeVersionId: media.variantId,
                mediaId: media.mediaId,
                assetVersion: "1",
                campaignId: null,
                accountId: connected.accountId,
                mode: "tiktok_inbox",
                caption: "Approved inbox intent",
                audience,
                disclosures: [],
                providerOptions: {},
                localDateTime: new Date(Date.now() + 60_000)
                  .toISOString()
                  .slice(0, 19),
                timeZone: "UTC",
              },
            ),
          );
          expect(response.status).toBe(409);
          expect((await response.json()).error.message).toMatch(
            /supports this mode/,
          );
        }
        const invalidConfirm = await confirm(
          request(
            `/api/publishing/workspaces/${f.workspaceId}/placements/confirm`,
            {
              requestKey: randomUUID(),
              placementId: randomUUID(),
              expectedRevision: 1,
              reviewDigest: "a".repeat(64),
              mode: "tiktok_inbox",
              audience: "inbox_user_choice",
            },
          ),
        );
        expect(invalidConfirm.status).toBe(400);
        expect(contentCalls).toBe(0);
        expect(
          await h.client`SELECT placement_id FROM publishing_placement_snapshots WHERE workspace_id=${f.workspaceId}`,
        ).toHaveLength(0);
        expect(
          await h.client`SELECT id FROM publishing_jobs WHERE workspace_id=${f.workspaceId}`,
        ).toHaveLength(0);
        expect(
          await h.client`SELECT id FROM publishing_pilot_post_operations WHERE workspace_id=${f.workspaceId}`,
        ).toHaveLength(0);
        expect(
          await h.client`SELECT to_jsonb(u) AS value FROM billing_pilot_usage u WHERE workspace_id=${f.workspaceId} AND meter='publishing.posts'`,
        ).toEqual(postingBefore);
        expect(
          await h.client`SELECT id,state FROM billing_pilot_reservations WHERE workspace_id=${f.workspaceId} ORDER BY id`,
        ).toEqual(reservationsBefore);
      });
    }
  },
);
