import { createHash, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUT as putAd } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/ad-sets/[adSetId]/ads/[adId]/route";
import {
  POST as postAd,
  GET as readAdCreation,
} from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/ad-sets/[adSetId]/ads/route";
import {
  PUT as putAdSet,
  DELETE as removeAdSet,
} from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/ad-sets/[adSetId]/route";
import {
  POST as postAdSet,
  GET as readAdSetCreation,
} from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/ad-sets/route";
import { POST as cancelCampaign } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/cancel/route";
import {
  DELETE as archiveCampaign,
  PUT as editCampaign,
  GET as readCampaign,
} from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/route";
import { POST as createCampaign } from "@/app/api/advertising/[workspaceId]/campaigns/route";
import { appendAuditReturningId } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import { resolveCampaignDraftMaterialInTransaction } from "@/modules/advertising/infrastructure/repository";
import {
  type AdvertisingCapacityCommandPorts,
  type AdvertisingCapacityPreparation,
  withAdvertisingCapacityCommandInTransaction,
} from "@/modules/billing/infrastructure/pilot-advertising-capacity";
import { transferOwnershipWithDb } from "@/modules/identity/application/workspaces";
import { enrollWorkspaceOwnerInFreePilot } from "@/modules/identity/infrastructure/pilot-enrollment";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

const bound = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkUserId: "",
  sessionId: "",
}));
vi.mock("@/lib/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/db")>()),
  getDb() {
    if (!bound.db) throw new Error("owned_ads_native_fixture_not_open");
    return bound.db;
  },
}));
// Only Clerk's controlled session transport is replaced. The actual requireActor
// still reads the persisted user through the actual current bounded AppTx.
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ userId: bound.clerkUserId, sessionId: bound.sessionId }),
  currentUser: async () => {
    throw new Error("unexpected_profile_provisioning");
  },
}));

const databaseUrl = process.env.ADVERTISING_CAPACITY_TEST_DATABASE_URL;
const origin = "https://ads-native.invalid";
let h: ResearchFixture;
let cleanup: ResearchFixture | undefined;
let workspaceId: string;
let ownerId: string;

function url(id?: string, suffix = "") {
  return `${origin}/api/advertising/${workspaceId}/campaigns${id ? `/${id}` : ""}${suffix}`;
}
function request(
  method: string,
  body: unknown,
  id?: string,
  key: string = randomUUID(),
  suffix = "",
) {
  return new Request(url(id, suffix), {
    method,
    headers: {
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });
}
async function create(name: string, key = randomUUID()) {
  const response = await createCampaign(
    request("POST", { name }, undefined, key),
  );
  const result = await response.json();
  return { response, result, key };
}
async function detail(id: string) {
  const response = await readCampaign(new Request(url(id)));
  const result = await response.json();
  expect(response.status).toBe(200);
  return result.data;
}
async function usage() {
  const [row] =
    await h.client`SELECT used::text,held::text,version::text,totals_state FROM billing_pilot_usage WHERE workspace_id=${workspaceId} AND meter='advertising.campaigns'`;
  if (!row) throw new Error("actual_Ads_usage_missing");
  return row;
}
async function counts() {
  const [row] =
    await h.client`SELECT (SELECT count(*)::int FROM advertising_campaigns WHERE workspace_id=${workspaceId}) AS campaigns,(SELECT count(*)::int FROM advertising_campaign_capacity_requests WHERE workspace_id=${workspaceId}) AS requests,(SELECT count(*)::int FROM advertising_campaign_capacity_receipts WHERE workspace_id=${workspaceId}) AS receipts,(SELECT count(*)::int FROM billing_pilot_resource_allocations WHERE workspace_id=${workspaceId} AND meter='advertising.campaigns') AS allocations,(SELECT count(*)::int FROM billing_pilot_reservations WHERE workspace_id=${workspaceId} AND producer='advertising') AS reservations`;
  return row;
}
async function archive(
  id: string,
  revision: number,
  intentGeneration: number,
  key = randomUUID(),
) {
  const response = await archiveCampaign(
    request(
      "DELETE",
      {
        expectedRevision: revision,
        expectedIntentGeneration: intentGeneration,
      },
      id,
      key,
    ),
  );
  return { response, result: await response.json(), key };
}

describe.skipIf(!databaseUrl)(
  "Default Advertising Pilot campaign capacity",
  () => {
    beforeEach(async () => {
      if (!databaseUrl)
        throw new Error("Explicit owned Advertising test database required");
      h = await openResearchFixture(databaseUrl);
      cleanup = h;
      bound.db = h.db;
      ownerId = randomUUID();
      workspaceId = randomUUID();
      bound.clerkUserId = `ads-capacity-native-${randomUUID()}`;
      bound.sessionId = `ads-capacity-session-${randomUUID()}`;
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${ownerId},${bound.clerkUserId})`;
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Actual Ads owner capacity fixture',${ownerId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${ownerId})`;
      });
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => {
          throw new Error("Ads_capacity_unit_has_no_provider_transport");
        }),
      );
      const actor = await requireActor();
      expect(actor.userId).toBe(ownerId);
      const enrolled = await enrollWorkspaceOwnerInFreePilot(
        actor,
        workspaceId,
        randomUUID(),
      );
      expect(enrolled.meters["advertising.campaigns"]).toMatchObject({
        totals: { state: "verified", used: "0", held: "0" },
        remaining: "10",
        mutationBindingReady: true,
      });
    }, 60_000);
    afterEach(async () => {
      bound.db = undefined;
      const current = cleanup;
      cleanup = undefined;
      if (current) await current.close();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    });

    it("owns one local identity through ordinary edits and cancel, then releases only actual safe archive and replays exact stored outcomes", async () => {
      const first = await create("An actual local draft");
      expect(first.response.status).toBe(200);
      const id = first.result.data.id;
      expect(first.result.data).toMatchObject({
        workspaceId,
        name: "An actual local draft",
        lifecycle: "draft",
        revision: 1,
        intentGeneration: 1,
      });
      expect(first.result.data).not.toHaveProperty("capacityCreateRequestId");
      expect(first.result.data).not.toHaveProperty(
        "capacity_create_request_id",
      );
      expect(await usage()).toMatchObject({
        used: "1",
        held: "0",
        totals_state: "verified",
      });
      const edited = await editCampaign(
        request(
          "PUT",
          { expectedRevision: 1, campaign: { name: "Edited actual draft" } },
          id,
        ),
      );
      expect(edited.status).toBe(200);
      const current = (await edited.json()).data;
      expect(current.name).toBe("Edited actual draft");
      expect(await usage()).toMatchObject({ used: "1", held: "0" });
      const cancelled = await cancelCampaign(
        request(
          "POST",
          {
            expectedRevision: current.revision,
            expectedIntentGeneration: current.intentGeneration,
            requestKey: randomUUID(),
          },
          id,
          randomUUID(),
          "/cancel",
        ),
      );
      expect(cancelled.status).toBe(200);
      expect((await cancelled.json()).data).toMatchObject({
        cancellationState: "local_cancelled",
        remotePaused: false,
      });
      expect(await usage()).toMatchObject({ used: "1", held: "0" });
      const beforeRead = await counts(),
        beforeUsage = await usage();
      const view = await detail(id);
      expect(view.capacityLifecycle).toMatchObject({
        canArchive: true,
        reason: "ready",
      });
      expect(await counts()).toEqual(beforeRead);
      expect(await usage()).toEqual(beforeUsage);
      const removed = await archive(id, view.revision, view.intentGeneration);
      expect(removed.response.status).toBe(200);
      expect(removed.result.data).toMatchObject({ id, lifecycle: "archived" });
      expect(await usage()).toMatchObject({ used: "0", held: "0" });
      const after = await counts();
      const replayArchive = await archive(
        id,
        view.revision,
        view.intentGeneration,
        removed.key,
      );
      expect(replayArchive.response.status).toBe(200);
      expect(replayArchive.result.data).toEqual(removed.result.data);
      const replayCreate = await create("An actual local draft", first.key);
      expect(replayCreate.response.status).toBe(200);
      expect(replayCreate.result.data).toEqual(first.result.data);
      expect(await counts()).toEqual(after);
      expect(await usage()).toMatchObject({ used: "0", held: "0" });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);

    it("preserves omitted campaign instants at database precision and changes only submitted times", async () => {
      const created = await create("Exact draft schedule");
      expect(created.response.status).toBe(200);
      const id = created.result.data.id;
      const edit = (
        expectedRevision: number,
        campaign: Record<string, unknown>,
      ) => editCampaign(request("PUT", { expectedRevision, campaign }, id));
      const times = async () => {
        const [row] = await h.client`SELECT revision::int AS revision,
          to_char(starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS start,
          to_char(ends_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS finish
          FROM advertising_campaigns WHERE workspace_id=${workspaceId} AND id=${id}`;
        return row;
      };
      expect(
        (
          await edit(1, {
            startsAt: "2028-01-02T06:00:37.123Z",
            endsAt: "2028-01-03T06:00:52.986Z",
          })
        ).status,
      ).toBe(200);
      expect(await times()).toEqual({
        revision: 2,
        start: "2028-01-02T06:00:37.123000Z",
        finish: "2028-01-03T06:00:52.986000Z",
      });
      // The API accepts milliseconds. A stored timestamp can be more precise.
      await h.client`UPDATE advertising_campaigns SET starts_at=starts_at+interval '456 microseconds',ends_at=ends_at+interval '543 microseconds' WHERE workspace_id=${workspaceId} AND id=${id}`;
      const prior = await times();
      expect(prior).toEqual({
        revision: 2,
        start: "2028-01-02T06:00:37.123456Z",
        finish: "2028-01-03T06:00:52.986543Z",
      });
      expect((await edit(2, { name: "Rename only" })).status).toBe(200);
      expect(await times()).toEqual({ ...prior, revision: 3 });
      expect((await edit(3, { timezone: "Europe/Paris" })).status).toBe(200);
      expect(await times()).toEqual({ ...prior, revision: 4 });
      expect(
        (await edit(4, { endsAt: "2028-01-04T08:00:53.111+02:00" })).status,
      ).toBe(200);
      const after = {
        ...prior,
        revision: 5,
        finish: "2028-01-04T06:00:53.111000Z",
      };
      expect(await times()).toEqual(after);
      expect((await edit(4, { startsAt: null })).status).toBe(409);
      expect(await times()).toEqual(after);
      expect((await edit(5, { startsAt: null })).status).toBe(200);
      expect(await times()).toEqual({ ...after, revision: 6, start: null });
      expect(await usage()).toMatchObject({
        used: "1",
        held: "0",
        totals_state: "verified",
      });
    }, 30000);
    it("edits existing offline ad sets and ads without creating identities or replacing unrelated fields", async () => {
      const created = await create("Editable offline campaign");
      expect(created.response.status).toBe(200);
      const campaign = created.result.data.id;
      const before = await counts();
      const capacity = await usage();

      // Controlled ready-image metadata. The routes still lock and validate the
      // actual workspace, version, status and image constraints in PostgreSQL.
      const assetId = randomUUID();
      const [asset] = await h.client`INSERT INTO creative_media
        (id,workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,expires_at)
        VALUES(${assetId},${workspaceId},${ownerId},${"creative/private/" + workspaceId + "/uploads/" + assetId},'offline-fixture','library',10,10,'image/png',repeat('a',64),2,2,'ready','complete','committed',now()+interval '1 day')
        RETURNING version::text AS version`;
      const set = {
        name: "Reach",
        targeting: { countries: ["AU", "NZ"], ages: { min: 25, max: 50 } },
        placements: { feeds: ["primary", "partner"], automatic: false },
        startsAt: "2027-07-14T03:45:00.000Z",
        endsAt: "2027-07-19T05:30:00.000Z",
      };
      const ad = {
        name: "First title",
        message: "Original campaign copy",
        destinationUrl: "https://example.invalid/original",
        pageId: "preserve-page-id",
        creativeReference: assetId,
        creativeVersion: asset.version,
      };
      const firstSet = await postAdSet(
        request(
          "POST",
          { expectedRevision: 1, adSet: set },
          campaign,
          randomUUID(),
          "/ad-sets",
        ),
      );
      expect(
        firstSet.status,
        JSON.stringify(await firstSet.clone().json()),
      ).toBe(200);
      const setId = (await firstSet.json()).data.id;
      const setPath = "/ad-sets/" + setId;
      const firstAd = await postAd(
        request(
          "POST",
          { expectedRevision: 2, ad },
          campaign,
          randomUUID(),
          setPath + "/ads",
        ),
      );
      expect(firstAd.status, JSON.stringify(await firstAd.clone().json())).toBe(
        200,
      );
      const adId = (await firstAd.json()).data.id;
      const adPath = setPath + "/ads/" + adId;
      expect(await detail(campaign)).toMatchObject({
        revision: 3,
        adSets: [{ ...set, id: setId, ads: [{ ...ad, id: adId }] }],
      });
      const renamed = { ...set, name: "New set name" };
      const revised = {
        ...ad,
        name: "New title",
        message: "Corrected text",
        destinationUrl: "https://example.invalid/revised?q=one",
      };
      const editSet = (revision: number, input: unknown = renamed) =>
        putAdSet(
          request(
            "PUT",
            { expectedRevision: revision, adSet: input },
            campaign,
            randomUUID(),
            setPath,
          ),
        );
      const editAd = (
        revision: number,
        input: unknown = revised,
        path = adPath,
      ) =>
        putAd(
          request(
            "PUT",
            { expectedRevision: revision, ad: input },
            campaign,
            randomUUID(),
            path,
          ),
        );
      const owner = bound.clerkUserId;
      const memberId = randomUUID();
      const member = "ads-member-" + randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${member})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${memberId})`;
      bound.clerkUserId = member;
      expect((await editSet(3)).status).toBe(403);
      expect((await editAd(3)).status).toBe(403);
      bound.clerkUserId = owner;
      expect((await editSet(3, { name: "Incomplete" })).status).toBe(400);
      expect((await editAd(3, { message: "Incomplete" })).status).toBe(400);
      expect(
        (await editAd(3, revised, "/ad-sets/" + randomUUID() + "/ads/" + adId))
          .status,
      ).toBe(404);
      expect(
        (await editAd(3, { ...ad, destinationUrl: "http://example.invalid" }))
          .status,
      ).toBe(400);
      const accepted = await editSet(3);
      expect(accepted.status).toBe(200);
      expect((await accepted.json()).data).toMatchObject({
        ...renamed,
        id: setId,
        campaignId: campaign,
      });
      expect((await editAd(3)).status).toBe(409);
      const attempts = await Promise.all([editAd(4), editAd(4)]);
      expect(attempts.map((response) => response.status).sort()).toEqual([
        200, 409,
      ]);
      const changed = attempts.find((response) => response.ok);
      if (!changed) throw Error("No saved ad edit.");
      expect((await changed.json()).data).toMatchObject({
        ...revised,
        id: adId,
        adSetId: setId,
        campaignId: campaign,
        providerImageHash: null,
      });
      expect((await editAd(4)).status).toBe(409);
      const saved = await detail(campaign);
      expect(saved).toMatchObject({
        id: campaign,
        revision: 5,
        lifecycle: "draft",
        adSets: [{ ...renamed, id: setId, ads: [{ ...revised, id: adId }] }],
      });
      const otherWorkspace = randomUUID(),
        foreignAsset = randomUUID();
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${otherWorkspace},'Unrelated workspace',${memberId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${otherWorkspace},${memberId})`;
        await tx`INSERT INTO creative_media
          (id,workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,expires_at)
          SELECT ${foreignAsset},${otherWorkspace},${memberId},${"creative/private/" + otherWorkspace + "/uploads/" + foreignAsset},storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,expires_at FROM creative_media WHERE id=${assetId}`;
      });
      for (const invalid of [
        { ...revised, creativeReference: foreignAsset },
        { ...revised, creativeVersion: String(Number(asset.version) + 1) },
        { ...revised, creativeReference: randomUUID() },
      ]) {
        const denied = await editAd(5, invalid);
        expect(denied.status).toBe(400);
        expect((await denied.json()).error).toMatchObject({
          code: "VALIDATION_ERROR",
          fields: { creativeReference: expect.stringMatching(/image/i) },
        });
      }
      const invalidCreate = await postAd(
        request(
          "POST",
          {
            expectedRevision: 5,
            ad: { ...ad, creativeReference: foreignAsset },
          },
          campaign,
          randomUUID(),
          setPath + "/ads",
        ),
      );
      expect(invalidCreate.status).toBe(400);
      const refusal = await invalidCreate.json();
      expect(refusal.error.fields.creativeReference).toMatch(/image/i);
      expect(JSON.stringify(refusal)).not.toContain(otherWorkspace);
      expect(JSON.stringify(refusal)).not.toContain(foreignAsset);
      expect(await detail(campaign)).toEqual(saved);
      expect(
        await h.client`SELECT action,target_id FROM identity_audit_events WHERE workspace_id=${workspaceId}
        AND action IN ('advertising.adset.updated','advertising.ad.updated') ORDER BY action COLLATE "C"`,
      ).toEqual([
        { action: "advertising.ad.updated", target_id: adId },
        { action: "advertising.adset.updated", target_id: setId },
      ]);
      expect(
        (
          await removeAdSet(
            request(
              "DELETE",
              { expectedRevision: 5 },
              campaign,
              randomUUID(),
              setPath,
            ),
          )
        ).status,
      ).toBe(200);
      expect((await editAd(6)).status).toBe(404);
      expect((await editSet(6)).status).toBe(404);
      expect(await detail(campaign)).toMatchObject({
        revision: 6,
        adSets: [
          {
            id: setId,
            archivedAt: expect.any(String),
            ads: [{ id: adId, archivedAt: expect.any(String) }],
          },
        ],
      });
      expect(
        await h.client`SELECT id FROM advertising_operations WHERE workspace_id=${workspaceId}`,
      ).toEqual([]);
      expect(await counts()).toEqual(before);
      expect(await usage()).toEqual(capacity);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60000);

    it("preserves capacity timestamps ahead of the database clock on draft and archive", async () => {
      const future = "2099-01-01T00:00:00.123456Z";
      await h.client`
        UPDATE billing_pilot_usage
        SET updated_at=${future}::timestamptz,version=version+1
        WHERE workspace_id=${workspaceId} AND meter='advertising.campaigns'
      `;
      async function projection() {
        const [row] = await h.client`
          SELECT used::text,held::text,updated_at=${future}::timestamptz AS timestamp_preserved
          FROM billing_pilot_usage
          WHERE workspace_id=${workspaceId} AND meter='advertising.campaigns'
        `;
        return row;
      }

      const draft = await create("Clock rollback draft");
      expect(draft.response.status).toBe(200);
      expect(await projection()).toEqual({
        used: "1",
        held: "0",
        timestamp_preserved: true,
      });
      const { id, revision, intentGeneration } = draft.result.data;
      const archived = await archive(id, revision, intentGeneration);
      expect(archived.response.status).toBe(200);
      expect(await projection()).toEqual({
        used: "0",
        held: "0",
        timestamp_preserved: true,
      });
    }, 60_000);

    it("admits exactly the tenth of two concurrent original local identities and never charges a replay or an extra submit slot", async () => {
      const originals = [];
      for (let i = 0; i < 9; i++) {
        const item = await create(`Actual draft ${i}`);
        expect(item.response.status).toBe(200);
        originals.push(item.result.data);
      }
      expect(await usage()).toMatchObject({ used: "9", held: "0" });
      const keys = [randomUUID(), randomUUID()];
      const results = await Promise.all([
        create("Race draft A", keys[0]),
        create("Race draft B", keys[1]),
      ]);
      expect(results.map((r) => r.response.status).sort()).toEqual([200, 429]);
      const winner = results.find((r) => r.response.status === 200),
        denied = results.find((r) => r.response.status === 429);
      if (!winner || !denied)
        throw new Error("one_actual_admission_winner_required");
      expect(denied.result).toMatchObject({
        error: {
          code: "RATE_LIMITED",
          fields: { adsCampaignCreate: "fresh_request_required" },
        },
      });
      expect(await counts()).toMatchObject({
        campaigns: 10,
        requests: 10,
        receipts: 10,
        allocations: 10,
        reservations: 10,
      });
      expect(await usage()).toMatchObject({ used: "10", held: "0" });
      const name = winner.key === keys[0] ? "Race draft A" : "Race draft B";
      const before = await counts();
      expect((await create(name, winner.key)).response.status).toBe(200);
      expect(await counts()).toEqual(before);
      const first = originals[0];
      if (!first) throw new Error("actual_original_required");
      expect(
        (await archive(first.id, first.revision, first.intentGeneration))
          .response.status,
      ).toBe(200);
      expect(await usage()).toMatchObject({ used: "9", held: "0" });
      const deniedName =
        denied.key === keys[0] ? "Race draft A" : "Race draft B";
      expect((await create(deniedName, denied.key)).response.status).toBe(200);
      expect(await usage()).toMatchObject({ used: "10", held: "0" });
      expect(await counts()).toMatchObject({
        campaigns: 11,
        requests: 12,
        receipts: 12,
        allocations: 11,
        reservations: 11,
      });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);

    it("denies new capacity after genuine original grant revocation but still releases the exact safe original without regrant or redispatch", async () => {
      const first = await create("Original before revocation");
      expect(first.response.status).toBe(200);
      const original = first.result.data;
      // Explicit administrative revocation is lifecycle input, not a seeded grant,
      // reservation, usage total, native receipt or fabricated domain terminal.
      await h.client`UPDATE billing_pilot_grants SET state='revoked',revoked_at=clock_timestamp() WHERE workspace_id=${workspaceId} AND state='active'`;
      const before = await counts();
      const denied = await create("New content must be denied");
      expect(denied.response.status).toBe(503);
      expect(await counts()).toEqual(before);
      expect(await usage()).toMatchObject({ used: "1", held: "0" });
      const removed = await archive(
        original.id,
        original.revision,
        original.intentGeneration,
      );
      expect(removed.response.status).toBe(200);
      expect(await usage()).toMatchObject({ used: "0", held: "0" });
      const after = await counts();
      const replay = await create("Original before revocation", first.key);
      expect(replay.response.status).toBe(200);
      expect(replay.result.data).toEqual(first.result.data);
      expect(await counts()).toEqual(after);
      expect(
        await h.client`SELECT state FROM billing_pilot_grants WHERE workspace_id=${workspaceId}`,
      ).toEqual([{ state: "revoked" }]);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);
    it("rolls back an actual incomplete preparation and denies every escaped original port after its real transaction ends", async () => {
      const before = await counts(),
        beforeUsage = await usage();
      const actor = await requireActor();
      let saved: AdvertisingCapacityCommandPorts | undefined;
      let prepared: AdvertisingCapacityPreparation | undefined;
      await expect(
        h.db.transaction(async (tx) => {
          const current = await requireWorkspaceInTransaction(
            tx,
            actor,
            workspaceId,
            "owner",
          );
          await withAdvertisingCapacityCommandInTransaction(
            tx,
            current,
            randomUUID(),
            {
              operation: "advertising.campaign.create",
              input: { name: "Incomplete real original" },
            },
            async (ports) => {
              saved = ports;
              const material = await resolveCampaignDraftMaterialInTransaction(
                tx,
                workspaceId,
                { name: "Incomplete real original" },
              );
              prepared = await ports.prepare({
                ...material,
                planningReference: null,
                planningVersion: null,
                amountMinor: material.amountMinor?.toString() ?? null,
                startsAt: material.startsAt?.toISOString() ?? null,
                endsAt: material.endsAt?.toISOString() ?? null,
              });
              expect(ports.readPrepared(prepared).resourceId).toMatch(
                /^[0-9a-f-]{36}$/u,
              );
              // An ordinary successful callback return cannot stand in for the actual
              // domain mutation/audit/native receipt/Billing effect and mapping.
            },
          );
        }),
      ).rejects.toThrow("did not settle its exact original effect");
      expect(await counts()).toEqual(before);
      expect(await usage()).toEqual(beforeUsage);
      if (!saved || !prepared)
        throw new Error("actual_prepared_scope_required");
      const actualPorts = saved,
        actualPrepared = prepared;
      expect(() => actualPorts.readPrepared(actualPrepared)).toThrow(
        "no longer live",
      );
      await expect(saved.prepare()).rejects.toThrow("no longer live");
      expect(await counts()).toEqual(before);
      expect(await usage()).toEqual(beforeUsage);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);

    it("rejects changed-key bodies, stale CAS and member writes, then safely archives under the actual successor owner without new enrollment", async () => {
      const original = await create("Owned original");
      expect(original.response.status).toBe(200);
      const data = original.result.data,
        before = await counts();
      const conflict = await create("Changed same-key input", original.key);
      expect(conflict.response.status).toBe(409);
      const stale = await archive(
        data.id,
        data.revision + 1,
        data.intentGeneration,
      );
      expect(stale.response.status).toBe(409);
      expect(stale.result).toMatchObject({
        error: { fields: { adsCampaignArchive: "fresh_review_required" } },
      });
      expect(await counts()).toEqual(before);
      expect(await usage()).toMatchObject({ used: "1", held: "0" });
      const ownerActor = await requireActor(),
        ownerClerkId = bound.clerkUserId;
      const successorId = randomUUID(),
        successorClerkId = `ads-successor-${randomUUID()}`;
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${successorId},${successorClerkId})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${successorId})`;
      bound.clerkUserId = successorClerkId;
      const memberView = await detail(data.id);
      expect(memberView.capacityLifecycle).toMatchObject({
        canArchive: false,
        reason: "owner_required",
      });
      expect(
        (await archive(data.id, data.revision, data.intentGeneration)).response
          .status,
      ).toBe(403);
      expect((await create("Member cannot create")).response.status).toBe(403);
      expect(await counts()).toEqual(before);
      bound.clerkUserId = ownerClerkId;
      const [ws] =
        await h.client`SELECT version FROM identity_workspaces WHERE id=${workspaceId}`;
      if (!ws) throw new Error("actual_workspace_required");
      await transferOwnershipWithDb(
        h.db,
        ownerActor,
        workspaceId,
        successorId,
        ws.version,
      );
      expect(
        (await create("Owned original", original.key)).response.status,
      ).toBe(403);
      expect(
        (await archive(data.id, data.revision, data.intentGeneration)).response
          .status,
      ).toBe(403);
      bound.clerkUserId = successorClerkId;
      expect((await requireActor()).userId).toBe(successorId);
      const successorView = await detail(data.id);
      expect(successorView.capacityLifecycle).toMatchObject({
        canArchive: true,
        reason: "ready",
      });
      const released = await archive(
        data.id,
        data.revision,
        data.intentGeneration,
      );
      expect(released.response.status).toBe(200);
      expect(await usage()).toMatchObject({ used: "0", held: "0" });
      expect(
        await h.client`SELECT issued_by,state FROM billing_pilot_grants WHERE workspace_id=${workspaceId}`,
      ).toEqual([{ issued_by: ownerId, state: "active" }]);
      expect(
        await h.client`SELECT count(*)::int AS n FROM billing_pilot_actor_slots WHERE actor_id=${successorId}`,
      ).toEqual([{ n: 0 }]);
      expect(await counts()).toMatchObject({
        campaigns: 1,
        requests: 2,
        receipts: 2,
        allocations: 1,
        reservations: 1,
      });
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);
    it("recovers the originally assigned ad set after its committed create reply is lost without a second effect", async () => {
      const created = await create("Lost child reply");
      expect(created.response.status).toBe(200);
      const campaign = created.result.data.id;
      const capacityBefore = await counts();
      const usageBefore = await usage();
      const key = randomUUID();
      const body = {
        expectedRevision: 1,
        adSet: {
          name: "Original offline audience",
          targeting: { countries: ["AU", "NZ"] },
          placements: { feeds: ["primary"] },
        },
      };
      const send = () =>
        postAdSet(request("POST", body, campaign, key, "/ad-sets"));

      // The first transaction commits, but its child DTO is unavailable to the
      // caller. Read the assigned ID only as the independent database oracle.
      const lost = await send();
      expect(lost.status).toBe(200);
      const [original] = await h.client`
        SELECT id FROM advertising_ad_sets
        WHERE workspace_id=${workspaceId} AND campaign_id=${campaign}`;
      if (!original) throw new Error("original_child_commit_required");
      const retried = await send();
      const replay = await retried.json();

      expect(
        await h.client`SELECT id FROM advertising_ad_sets
          WHERE workspace_id=${workspaceId} AND campaign_id=${campaign}`,
      ).toEqual([{ id: original.id }]);
      expect((await detail(campaign)).revision).toBe(2);
      expect(
        await h.client`SELECT action,target_id,metadata FROM identity_audit_events
          WHERE workspace_id=${workspaceId} AND action='advertising.adset.created'`,
      ).toEqual([
        {
          action: "advertising.adset.created",
          target_id: original.id,
          metadata: {},
        },
      ]);
      expect(await counts()).toEqual(capacityBefore);
      expect(await usage()).toEqual(usageBefore);
      expect(globalThis.fetch).not.toHaveBeenCalled();
      // Reconcile by the original command identity, never by matching a name
      // or substituting today's campaign revision.
      expect(retried.status).toBe(200);
      expect(replay.data).toMatchObject({
        id: original.id,
        replayed: true,
        creationReceipt: {
          protocol: "advertising.child-create.v1",
          operation: "adset.create",
          requestKey: key,
          childId: original.id,
          campaignId: campaign,
          adSetId: original.id,
          campaignRevisionAfterCreate: 2,
        },
      });
    }, 60_000);

    type ChildKind = "adset.create" | "ad.create";
    function stableChildJson(value: unknown): string {
      if (value === null || typeof value !== "object")
        return JSON.stringify(value);
      if (Array.isArray(value))
        return `[${value.map(stableChildJson).join(",")}]`;
      const object = value as Record<string, unknown>;
      return `{${Object.keys(object)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${stableChildJson(object[key])}`)
        .join(",")}}`;
    }
    function childHash(
      operation: ChildKind,
      campaignId: string,
      adSetId: string | null,
      body: unknown,
    ) {
      return createHash("sha256")
        .update(
          stableChildJson({
            protocol: "advertising.child-create.v1",
            operation,
            workspaceId: workspaceId.toLowerCase(),
            actorId: ownerId.toLowerCase(),
            campaignId: campaignId.toLowerCase(),
            adSetId: adSetId?.toLowerCase() ?? null,
            body,
          }),
        )
        .digest("hex");
    }
    function childPath(setId?: string) {
      return setId ? `/ad-sets/${setId}/ads` : "/ad-sets";
    }
    async function childPost(
      campaign: string,
      body: unknown,
      key: string | null,
      setId?: string,
    ) {
      const input = request(
        "POST",
        body,
        campaign,
        key ?? randomUUID(),
        childPath(setId),
      );
      if (key === null) input.headers.delete("Idempotency-Key");
      return (setId ? postAd : postAdSet)(input);
    }
    async function childGet(
      campaign: string,
      key: string | null,
      setId?: string,
      query = "",
    ) {
      return (setId ? readAdCreation : readAdSetCreation)(
        new Request(url(campaign, childPath(setId)) + query, {
          headers: key === null ? {} : { "Idempotency-Key": key },
        }),
      );
    }
    async function childData(response: Response, status = 200) {
      expect(response.status).toBe(status);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      expect(response.headers.get("vary")).toBe("Cookie");
      return (await response.json()).data;
    }
    async function childEffects(campaign: string) {
      const [row] = await h.client`SELECT
        (SELECT revision::text FROM advertising_campaigns WHERE workspace_id=${workspaceId} AND id=${campaign}) AS revision,
        (SELECT count(*)::int FROM advertising_ad_sets WHERE workspace_id=${workspaceId} AND campaign_id=${campaign}) AS sets,
        (SELECT count(*)::int FROM advertising_ads WHERE workspace_id=${workspaceId} AND campaign_id=${campaign}) AS ads,
        (SELECT count(*)::int FROM advertising_child_create_receipts WHERE workspace_id=${workspaceId} AND campaign_id=${campaign}) AS births,
        (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${workspaceId} AND action IN ('advertising.adset.created','advertising.ad.created')) AS audits,
        (SELECT count(*)::int FROM advertising_reviews WHERE workspace_id=${workspaceId}) AS reviews,
        (SELECT count(*)::int FROM advertising_operations WHERE workspace_id=${workspaceId}) AS operations,
        (SELECT count(*)::int FROM advertising_operation_steps WHERE workspace_id=${workspaceId}) AS steps`;
      return row;
    }
    function assertChildReceipt(
      receipt: Record<string, unknown>,
      expected: {
        operation: ChildKind;
        requestKey: string;
        commandHash: string;
        childId: string;
        campaignId: string;
        adSetId: string;
        campaignRevisionAfterCreate: number;
      },
    ) {
      expect(Object.keys(receipt).sort()).toEqual(
        [
          "protocol",
          "operation",
          "requestKey",
          "commandHash",
          "childId",
          "campaignId",
          "adSetId",
          "campaignRevisionAfterCreate",
        ].sort(),
      );
      expect(receipt).toEqual({
        protocol: "advertising.child-create.v1",
        ...expected,
      });
    }

    it("binds keyed and keyless child routes to exact births, header-only reads and concurrent original commands", async () => {
      const made = await create("Keyed local hierarchy");
      expect(made.response.status).toBe(200);
      const campaign = made.result.data.id;
      const originalCapacity = await counts(),
        originalUsage = await usage(),
        key = randomUUID();
      const setBody = {
        expectedRevision: 1,
        adSet: {
          name: "Private audience choice",
          targeting: { countries: ["AU", "NZ"] },
          placements: { feeds: ["primary", "partner"] },
          startsAt: "2028-07-14T03:45:00.000+02:00",
          endsAt: null,
        },
      };
      const set = await childData(await childPost(campaign, setBody, key));
      expect(set.replayed).toBe(false);
      const setReceipt = {
        operation: "adset.create" as const,
        requestKey: key,
        commandHash: childHash("adset.create", campaign, null, setBody),
        childId: set.id,
        campaignId: campaign,
        adSetId: set.id,
        campaignRevisionAfterCreate: 2,
      };
      assertChildReceipt(set.creationReceipt, setReceipt);
      assertChildReceipt(
        await childData(await childGet(campaign, key)),
        setReceipt,
      );
      // The existing API permits an incomplete ad without an image. No ready
      // media or provider/account authority is invented for this positive path.
      const adBody = {
        expectedRevision: 2,
        ad: { name: "Incomplete ad", message: "Private original copy" },
      };
      const ad = await childData(
        await childPost(campaign, adBody, key, set.id),
      );
      expect(ad.replayed).toBe(false);
      expect(ad.creativeReference).toBeNull();
      const adReceipt = {
        operation: "ad.create" as const,
        requestKey: key,
        commandHash: childHash("ad.create", campaign, set.id, adBody),
        childId: ad.id,
        campaignId: campaign,
        adSetId: set.id,
        campaignRevisionAfterCreate: 3,
      };
      assertChildReceipt(ad.creationReceipt, adReceipt);
      assertChildReceipt(
        await childData(await childGet(campaign, key, set.id)),
        adReceipt,
      );
      expect(set.creationReceipt.commandHash).not.toBe(
        ad.creationReceipt.commandHash,
      );
      expect(
        (await childData(await childPost(campaign, setBody, key))).id,
      ).toBe(set.id);
      expect(
        (await childData(await childPost(campaign, adBody, key, set.id))).id,
      ).toBe(ad.id);
      const unchanged = await childEffects(campaign);
      for (const changed of [
        { ...setBody, expectedRevision: 2 },
        { ...setBody, adSet: { ...setBody.adSet, name: "Different audience" } },
        {
          ...setBody,
          adSet: { ...setBody.adSet, targeting: { countries: ["NZ", "AU"] } },
        },
        {
          ...setBody,
          adSet: { ...setBody.adSet, startsAt: "2028-07-14T01:45:00.000Z" },
        },
        {
          expectedRevision: 1,
          adSet: {
            name: setBody.adSet.name,
            targeting: setBody.adSet.targeting,
            placements: setBody.adSet.placements,
            startsAt: setBody.adSet.startsAt,
          },
        },
      ])
        expect((await childPost(campaign, changed, key)).status).toBe(409);
      expect(await childEffects(campaign)).toEqual(unchanged);
      const parallelKey = randomUUID(),
        parallelBody = {
          expectedRevision: 3,
          adSet: { name: "One concurrent set" },
        };
      const pair = await Promise.all([
        childPost(campaign, parallelBody, parallelKey),
        childPost(campaign, parallelBody, parallelKey),
      ]);
      const sets = await Promise.all(pair.map((result) => childData(result)));
      expect(sets[0].id).toBe(sets[1].id);
      expect(sets.map((row) => row.replayed).sort()).toEqual([false, true]);
      const parallelAdKey = randomUUID(),
        parallelAdBody = {
          expectedRevision: 4,
          ad: { name: "One concurrent ad" },
        };
      const adPair = await Promise.all([
        childPost(campaign, parallelAdBody, parallelAdKey, sets[0].id),
        childPost(campaign, parallelAdBody, parallelAdKey, sets[0].id),
      ]);
      const ads = await Promise.all(adPair.map((result) => childData(result)));
      expect(ads[0].id).toBe(ads[1].id);
      expect(ads.map((row) => row.replayed).sort()).toEqual([false, true]);
      const legacySet = await childData(
        await childPost(
          campaign,
          { expectedRevision: 5, adSet: { name: "Legacy keyless set" } },
          null,
        ),
      );
      expect(legacySet).not.toHaveProperty("creationReceipt");
      expect(legacySet).not.toHaveProperty("replayed");
      const legacyAd = await childData(
        await childPost(
          campaign,
          { expectedRevision: 6, ad: { name: "Legacy keyless ad" } },
          null,
          legacySet.id,
        ),
      );
      expect(legacyAd).not.toHaveProperty("creationReceipt");
      expect(legacyAd).not.toHaveProperty("replayed");
      const contenders = await Promise.all([
        childPost(
          campaign,
          { expectedRevision: 7, adSet: { name: "Distinct first" } },
          randomUUID(),
        ),
        childPost(
          campaign,
          { expectedRevision: 7, adSet: { name: "Distinct second" } },
          randomUUID(),
        ),
      ]);
      expect(contenders.map((result) => result.status).sort()).toEqual([
        200, 409,
      ]);
      expect(await childEffects(campaign)).toMatchObject({
        revision: "8",
        sets: 4,
        ads: 3,
        births: 5,
        audits: 7,
        reviews: 0,
        operations: 0,
        steps: 0,
      });
      expect(await counts()).toEqual(originalCapacity);
      expect(await usage()).toEqual(originalUsage);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);

    it("replays immutable child birth receipts after real edits, source withdrawal, archive and cancellation without authorizing new effects", async () => {
      const made = await create("Readback survives later local state");
      expect(made.response.status).toBe(200);
      const campaign = made.result.data.id;
      const capacity = await counts(),
        beforeUsage = await usage(),
        setKey = randomUUID(),
        adKey = randomUUID();
      const setInput = {
        name: "Original set",
        targeting: { countries: ["AU"] },
        placements: { feeds: ["primary"] },
        startsAt: null,
        endsAt: null,
      };
      const setBody = { expectedRevision: 1, adSet: setInput };
      const set = await childData(await childPost(campaign, setBody, setKey));
      // Controlled current-ready metadata, as in the existing edit fixture.
      // This proves actual route/source readiness checks, not upload/decoder bytes.
      const assetId = randomUUID();
      const [asset] =
        await h.client`INSERT INTO creative_media (id,workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,expires_at)
        VALUES(${assetId},${workspaceId},${ownerId},${`creative/private/${workspaceId}/uploads/${assetId}`},'child-create-controlled','library',10,10,'image/png',repeat('a',64),2,2,'ready','complete','committed',now()+interval '1 day') RETURNING version::text AS version`;
      const adInput = {
        name: "Original ad",
        message: "Original private copy",
        creativeReference: assetId,
        creativeVersion: asset.version,
        pageId: null,
        destinationUrl: null,
      };
      const adBody = { expectedRevision: 2, ad: adInput };
      const ad = await childData(
        await childPost(campaign, adBody, adKey, set.id),
      );
      expect(
        (
          await putAdSet(
            request(
              "PUT",
              {
                expectedRevision: 3,
                adSet: { ...setInput, name: "Edited set" },
              },
              campaign,
              randomUUID(),
              `/ad-sets/${set.id}`,
            ),
          )
        ).status,
      ).toBe(200);
      expect(
        (
          await putAd(
            request(
              "PUT",
              {
                expectedRevision: 4,
                ad: {
                  ...adInput,
                  name: "Edited ad",
                  message: "Later private copy",
                },
              },
              campaign,
              randomUUID(),
              `/ad-sets/${set.id}/ads/${ad.id}`,
            ),
          )
        ).status,
      ).toBe(200);
      // Archive only the controlled metadata row; no physical object deletion
      // or new media-retention authority is claimed by this native case.
      await h.client`UPDATE creative_media SET status='archived',version=version+1 WHERE workspace_id=${workspaceId} AND id=${assetId}`;
      const atFive = await childEffects(campaign);
      const afterEdit = await childData(
        await childPost(campaign, adBody, adKey, set.id),
      );
      expect(afterEdit).toMatchObject({
        id: ad.id,
        name: "Edited ad",
        message: "Later private copy",
        replayed: true,
        creationReceipt: ad.creationReceipt,
      });
      expect(
        (
          await childPost(
            campaign,
            {
              expectedRevision: 5,
              ad: { ...adInput, name: "New use of withdrawn image" },
            },
            randomUUID(),
            set.id,
          )
        ).status,
      ).toBe(400);
      expect(await childEffects(campaign)).toEqual(atFive);
      expect(
        (
          await removeAdSet(
            request(
              "DELETE",
              { expectedRevision: 5 },
              campaign,
              randomUUID(),
              `/ad-sets/${set.id}`,
            ),
          )
        ).status,
      ).toBe(200);
      const archivedSet = await childData(
        await childPost(campaign, setBody, setKey),
      );
      const archivedAd = await childData(
        await childPost(campaign, adBody, adKey, set.id),
      );
      expect(archivedSet).toMatchObject({
        id: set.id,
        name: "Edited set",
        replayed: true,
        creationReceipt: set.creationReceipt,
      });
      expect(typeof archivedSet.archivedAt).toBe("string");
      expect(Number.isFinite(Date.parse(archivedSet.archivedAt))).toBe(true);
      expect(typeof archivedAd.archivedAt).toBe("string");
      expect(Number.isFinite(Date.parse(archivedAd.archivedAt))).toBe(true);
      expect(archivedAd.creationReceipt).toEqual(ad.creationReceipt);
      assertChildReceipt(
        await childData(await childGet(campaign, setKey)),
        set.creationReceipt,
      );
      assertChildReceipt(
        await childData(await childGet(campaign, adKey, set.id)),
        ad.creationReceipt,
      );
      const current = await detail(campaign);
      expect(
        (
          await cancelCampaign(
            request(
              "POST",
              {
                expectedRevision: current.revision,
                expectedIntentGeneration: current.intentGeneration,
                requestKey: randomUUID(),
              },
              campaign,
              randomUUID(),
              "/cancel",
            ),
          )
        ).status,
      ).toBe(200);
      const cancelled = await detail(campaign);
      expect(cancelled).toMatchObject({
        cancellationState: "local_cancelled",
        activationState: "not_requested",
        acceptedOperationId: null,
        acceptedActivationOperationId: null,
      });
      const terminal = await childEffects(campaign);
      expect(
        (await childData(await childPost(campaign, setBody, setKey)))
          .creationReceipt,
      ).toEqual(set.creationReceipt);
      expect(
        (await childData(await childPost(campaign, adBody, adKey, set.id)))
          .creationReceipt,
      ).toEqual(ad.creationReceipt);
      assertChildReceipt(
        await childData(await childGet(campaign, setKey)),
        set.creationReceipt,
      );
      assertChildReceipt(
        await childData(await childGet(campaign, adKey, set.id)),
        ad.creationReceipt,
      );
      expect(
        (
          await childPost(
            campaign,
            {
              expectedRevision: cancelled.revision,
              adSet: { name: "Cannot reopen cancelled campaign" },
            },
            randomUUID(),
          )
        ).status,
      ).toBe(409);
      expect(await childEffects(campaign)).toEqual(terminal);
      expect(terminal).toMatchObject({
        sets: 1,
        ads: 1,
        births: 2,
        reviews: 0,
        operations: 0,
        steps: 0,
      });
      expect(await counts()).toEqual(capacity);
      expect(await usage()).toEqual(beforeUsage);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);

    it("keeps child receipt inspection header-only and scoped to the original current owner and complete parent path", async () => {
      const made = await create("Private receipt hierarchy");
      const campaign = made.result.data.id;
      const key = randomUUID(),
        body = { expectedRevision: 1, adSet: { name: "Private receipt set" } };
      const set = await childData(await childPost(campaign, body, key));
      const second = await create("Other current campaign");
      expect(second.response.status).toBe(200);
      const other = second.result.data.id;
      const next = await childData(
        await childPost(
          other,
          { expectedRevision: 1, adSet: { name: "Other parent set" } },
          randomUUID(),
        ),
      );
      const adBody = {
          expectedRevision: 2,
          ad: {
            name: "Private receipt ad",
            message: "Do not put this copy in the receipt",
          },
        },
        adKey = randomUUID();
      const ad = await childData(
        await childPost(campaign, adBody, adKey, set.id),
      );
      const before = await childEffects(campaign),
        beforeCapacity = await counts(),
        beforeUsage = await usage();
      const read = await childData(await childGet(campaign, adKey, set.id));
      assertChildReceipt(read, ad.creationReceipt);
      expect(JSON.stringify(read)).not.toContain(adBody.ad.message);
      for (const missing of [
        null,
        "",
        "short",
        "bad key with spaces",
        "x".repeat(129),
      ]) {
        expect((await childGet(campaign, missing)).status).toBe(400);
        expect((await childGet(campaign, missing, set.id)).status).toBe(400);
        if (missing !== null) {
          expect(
            (
              await childPost(
                campaign,
                { expectedRevision: 3, adSet: { name: "Refused key" } },
                missing,
              )
            ).status,
          ).toBe(400);
          expect(
            (
              await childPost(
                campaign,
                { expectedRevision: 3, ad: { name: "Refused ad key" } },
                missing,
                set.id,
              )
            ).status,
          ).toBe(400);
        }
      }
      for (const query of [
        `?creationKey=${key}`,
        "?limit=25",
        "?id=anything",
      ]) {
        expect((await childGet(campaign, key, undefined, query)).status).toBe(
          400,
        );
        expect((await childGet(campaign, adKey, set.id, query)).status).toBe(
          400,
        );
      }
      expect((await childGet(campaign, randomUUID())).status).toBe(404);
      expect((await childGet(other, key)).status).toBe(404);
      expect((await childGet(campaign, adKey, next.id)).status).toBe(404);
      expect((await childGet(other, adKey, next.id)).status).toBe(404);
      expect((await childPost(other, body, key)).status).toBe(409);
      expect((await childPost(campaign, adBody, adKey, next.id)).status).toBe(
        409,
      );
      expect(
        (
          await childPost(
            campaign,
            { expectedRevision: 3, ad: { name: "Foreign parent new command" } },
            randomUUID(),
            next.id,
          )
        ).status,
      ).toBe(404);
      for (const expectedRevision of [0, 9_000_000_000_000_000])
        expect(
          (
            await childPost(
              campaign,
              { expectedRevision, adSet: { name: "Invalid revision" } },
              randomUUID(),
            )
          ).status,
        ).toBe(400);
      const foreignWorkspace = randomUUID(),
        foreignOwner = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${foreignOwner},${`foreign-child-owner-${foreignOwner}`})`;
      await h.client.begin(async (tx) => {
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${foreignWorkspace},'Unrelated receipt workspace',${foreignOwner})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${foreignWorkspace},${foreignOwner})`;
      });
      for (const [reader, suffix, receiptKey] of [
        [readAdSetCreation, childPath(), key],
        [readAdCreation, childPath(set.id), adKey],
      ] as const) {
        const response = await reader(
          new Request(
            url(campaign, suffix).replace(workspaceId, foreignWorkspace),
            { headers: { "Idempotency-Key": receiptKey } },
          ),
        );
        expect(response.status).toBe(404);
        expect(await response.json()).not.toHaveProperty("data");
      }
      const memberId = randomUUID(),
        memberClerk = `child-receipt-member-${randomUUID()}`,
        ownerClerk = bound.clerkUserId;
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${memberId},${memberClerk})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${memberId})`;
      bound.clerkUserId = memberClerk;
      expect((await childGet(campaign, key)).status).toBe(403);
      expect((await childGet(campaign, adKey, set.id)).status).toBe(403);
      expect((await childPost(campaign, body, key)).status).toBe(403);
      bound.clerkUserId = ownerClerk;
      const actor = await requireActor();
      const [ws] =
        await h.client`SELECT version FROM identity_workspaces WHERE id=${workspaceId}`;
      await transferOwnershipWithDb(
        h.db,
        actor,
        workspaceId,
        memberId,
        ws.version,
      );
      expect((await childGet(campaign, key)).status).toBe(403);
      expect((await childPost(campaign, body, key)).status).toBe(403);
      bound.clerkUserId = memberClerk;
      expect((await childGet(campaign, key)).status).toBe(404);
      expect((await childGet(campaign, adKey, set.id)).status).toBe(404);
      bound.clerkUserId = ownerClerk;
      await h.client`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${ownerId}`;
      expect((await childGet(campaign, key)).status).toBe(404);
      expect((await childPost(campaign, body, key)).status).toBe(404);
      expect(await childEffects(campaign)).toEqual(before);
      expect(await counts()).toEqual(beforeCapacity);
      expect(await usage()).toEqual(beforeUsage);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);

    it("admits one child at a revision and rechecks queued reads and writes after the original owner leaves", async () => {
      const campaign = (await create("Two offline authors")).result.data.id;
      const beforeUsage = await usage();
      const beforeCapacity = await counts();
      const commands = ["First set", "Other set"].map((name) => ({
        key: randomUUID(),
        body: { expectedRevision: 1, adSet: { name } },
      }));
      const attempts = await Promise.all(
        commands.map(({ body, key }) => childPost(campaign, body, key)),
      );
      expect(attempts.map(({ status }) => status).sort()).toEqual([200, 409]);
      const winner = attempts.findIndex(({ status }) => status === 200);
      const original = commands[winner];
      const created = await childData(attempts[winner]);
      expect(created.replayed).toBe(false);
      expect(created.name).toBe(original.body.adSet.name);
      expect(await childData(await childGet(campaign, original.key))).toEqual(
        created.creationReceipt,
      );
      expect((await childGet(campaign, commands[1 - winner].key)).status).toBe(
        404,
      );
      const effects = await childEffects(campaign);
      expect(effects).toMatchObject({
        revision: "2",
        sets: 1,
        ads: 0,
        births: 1,
        audits: 1,
        reviews: 0,
        operations: 0,
        steps: 0,
      });

      const successor = randomUUID();
      const clerk = `child-successor-${randomUUID()}`;
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${successor},${clerk})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${successor})`;
      const fresh = randomUUID();
      const queued: Promise<Response>[] = [];
      let blocked = 0;
      // Control the ownership transition directly to hold its lock until all
      // three real route transactions have reached the workspace check.
      try {
        await h.client.begin(async (tx) => {
          const [lock] =
            await tx`SELECT pg_backend_pid() AS pid FROM identity_workspaces WHERE id=${workspaceId} FOR UPDATE`;
          await tx`UPDATE identity_workspaces SET owner_user_id=${successor},version=version+1 WHERE id=${workspaceId}`;
          await tx`DELETE FROM identity_memberships WHERE workspace_id=${workspaceId} AND user_id=${ownerId}`;
          queued.push(
            childGet(campaign, original.key),
            childPost(campaign, original.body, original.key),
            childPost(
              campaign,
              { expectedRevision: 2, ad: { name: "Must stay absent" } },
              fresh,
              created.id,
            ),
          );
          // A later waiter can be blocked by a tuple-lock waiter. Count
          // only the lock chain rooted in our transaction, not other suites.
          const deadline = Date.now() + 2000;
          do {
            const [row] = await h.client`
              WITH RECURSIVE held(pid) AS (
                SELECT ${lock.pid}::integer
                UNION
                SELECT a.pid FROM pg_stat_activity a JOIN held h ON h.pid=ANY(pg_blocking_pids(a.pid))
                WHERE a.datname=current_database() AND a.wait_event_type='Lock'
                  AND a.query ILIKE '%identity_workspaces%for update%'
              )
              SELECT count(*)::int-1 AS blocked FROM held`;
            blocked = row.blocked;
            if (blocked === 3) break;
            await new Promise((resolve) => setTimeout(resolve, 10));
          } while (Date.now() < deadline);
        });
      } finally {
        await Promise.allSettled(queued);
      }
      expect(blocked).toBe(3);
      expect(queued).toHaveLength(3);
      for (const response of await Promise.all(queued)) {
        expect(response.status).toBe(404);
        const denied = await response.text();
        expect(denied).not.toContain(original.key);
        expect(denied).not.toContain(created.id);
        expect(denied).not.toContain(created.name);
      }
      bound.clerkUserId = clerk;
      expect((await childGet(campaign, original.key)).status).toBe(404);
      expect((await childGet(campaign, fresh, created.id)).status).toBe(404);
      expect(await childEffects(campaign)).toEqual(effects);
      expect(await counts()).toEqual(beforeCapacity);
      expect(await usage()).toEqual(beforeUsage);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);

    it("enforces child birth before insertion with a same-transaction audit, deferred real row and revision, and permanent immutable facts", async () => {
      const made = await create("SQL child birth guards");
      const campaign = made.result.data.id;
      const otherMade = await create("Other actual child parent");
      expect(otherMade.response.status).toBe(200);
      const otherCampaign = otherMade.result.data.id;
      const member = randomUUID();
      await h.client`INSERT INTO users(id,clerk_user_id) VALUES(${member},${`sql-birth-member-${member}`})`;
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${member})`;
      const originalCapacity = await counts(),
        originalUsage = await usage();
      const actor = await requireActor();
      const own = async (tx: AppTx) =>
        requireWorkspaceInTransaction(tx, actor, workspaceId, "owner");
      const audit = async (
        tx: AppTx,
        target: string,
        action = "advertising.adset.created",
        targetType = "ad_set",
      ) => {
        const ctx = await own(tx);
        return appendAuditReturningId(tx, {
          workspaceId: ctx.workspaceId,
          actorUserId: actor.userId,
          actorKind: "user",
          action,
          targetType,
          targetId: target,
          metadata: {},
        });
      };
      const insertReceipt = async (
        tx: AppTx,
        input: {
          target: string;
          key: string;
          auditId: string;
          actorId?: string;
          revision?: number;
          campaignId?: string;
          commandHash?: string;
        },
      ) => {
        const revision = input.revision ?? 1;
        await tx.execute(sql`INSERT INTO advertising_child_create_receipts
          (workspace_id,actor_id,operation,request_key,command_hash,campaign_id,ad_set_id,ad_id,expected_revision,campaign_revision_after_create,audit_id)
          VALUES(${workspaceId}::uuid,${input.actorId ?? ownerId}::uuid,'adset.create',${input.key},${input.commandHash ?? childHash("adset.create", campaign, null, { expectedRevision: revision, adSet: { name: "SQL birth control" } })},${input.campaignId ?? campaign}::uuid,${input.target}::uuid,NULL,${revision},${revision + 1},${input.auditId}::uuid)`);
      };
      const insertSet = async (tx: AppTx, target: string, parent = campaign) =>
        tx.execute(
          sql`INSERT INTO advertising_ad_sets(id,workspace_id,campaign_id,name) VALUES(${target}::uuid,${workspaceId}::uuid,${parent}::uuid,'SQL birth control')`,
        );
      const baseline = await childEffects(campaign);
      // Drizzle wraps statement errors. Deferred commit failures come from
      // PostgreSQL directly, after the transaction body has returned.
      const refusedAtInsert = (message: string) => ({
        cause: { code: "23514", message },
      });
      const invalidColumn = (constraint_name: string) => ({
        cause: { code: "23514", constraint_name },
      });
      const invalidAudit = refusedAtInsert(
        "advertising_child_original_audit_required",
      );
      const missingSet = {
        code: "23503",
        constraint_name: "advertising_child_create_set_fk",
      };
      const incomplete = {
        code: "23514",
        message: "advertising_child_creation_incomplete",
      };
      const expectRefused = async (
        reason: object,
        run: (tx: AppTx) => Promise<void>,
      ) => {
        let completed = false;
        await expect(
          h.db.transaction(async (tx) => {
            await own(tx);
            await run(tx);
            completed = true;
          }),
        ).rejects.toMatchObject(reason);
        expect(completed).toBe(!("cause" in reason));
        expect(await childEffects(campaign)).toEqual(baseline);
      };
      await expectRefused(invalidAudit, async (tx) => {
        await insertReceipt(tx, {
          target: randomUUID(),
          key: randomUUID(),
          auditId: randomUUID(),
        });
      });
      await expectRefused(invalidAudit, async (tx) => {
        const target = randomUUID();
        const auditId = await audit(tx, randomUUID());
        await insertReceipt(tx, { target, key: randomUUID(), auditId });
      });
      await expectRefused(invalidAudit, async (tx) => {
        const target = randomUUID();
        const auditId = await audit(tx, target, "advertising.ad.created", "ad");
        await insertReceipt(tx, { target, key: randomUUID(), auditId });
      });
      await expectRefused(
        refusedAtInsert("advertising_child_owner_required"),
        async (tx) => {
          const target = randomUUID();
          const auditId = await audit(tx, target);
          await insertReceipt(tx, {
            target,
            key: randomUUID(),
            auditId,
            actorId: member,
          });
        },
      );
      await expectRefused(
        invalidColumn("advertising_child_create_key_ck"),
        async (tx) => {
          const target = randomUUID();
          await insertReceipt(tx, {
            target,
            key: "short",
            auditId: await audit(tx, target),
          });
        },
      );
      await expectRefused(
        invalidColumn("advertising_child_create_hash_ck"),
        async (tx) => {
          const target = randomUUID();
          await insertReceipt(tx, {
            target,
            key: randomUUID(),
            auditId: await audit(tx, target),
            commandHash: "not-a-sha256",
          });
        },
      );
      // Receipt/FK may be deferred, but the complete transaction cannot commit
      // without its actual new child and exactly one parent revision bump.
      await expectRefused(missingSet, async (tx) => {
        const target = randomUUID();
        await insertReceipt(tx, {
          target,
          key: randomUUID(),
          auditId: await audit(tx, target),
        });
      });
      await expectRefused(incomplete, async (tx) => {
        const target = randomUUID();
        await insertReceipt(tx, {
          target,
          key: randomUUID(),
          auditId: await audit(tx, target),
        });
        await insertSet(tx, target);
      });
      await expectRefused(incomplete, async (tx) => {
        const target = randomUUID();
        await insertReceipt(tx, {
          target,
          key: randomUUID(),
          auditId: await audit(tx, target),
        });
        await insertSet(tx, target);
        await tx.execute(
          sql`UPDATE advertising_campaigns SET revision=revision+2 WHERE workspace_id=${workspaceId} AND id=${campaign}`,
        );
      });
      await expectRefused(
        refusedAtInsert("advertising_child_set_already_exists"),
        async (tx) => {
          const target = randomUUID();
          await insertSet(tx, target);
          await insertReceipt(tx, {
            target,
            key: randomUUID(),
            auditId: await audit(tx, target),
          });
          await tx.execute(
            sql`UPDATE advertising_campaigns SET revision=revision+1 WHERE workspace_id=${workspaceId} AND id=${campaign}`,
          );
        },
      );
      await expectRefused(missingSet, async (tx) => {
        const target = randomUUID();
        await insertReceipt(tx, {
          target,
          key: randomUUID(),
          auditId: await audit(tx, target),
        });
        await insertSet(tx, target, otherCampaign);
        await tx.execute(
          sql`UPDATE advertising_campaigns SET revision=revision+1 WHERE workspace_id=${workspaceId} AND id=${campaign}`,
        );
      });
      await expectRefused(
        refusedAtInsert("advertising_child_current_draft_required"),
        async (tx) => {
          const target = randomUUID();
          await insertReceipt(tx, {
            target,
            key: randomUUID(),
            auditId: await audit(tx, target),
            revision: 2,
          });
          await insertSet(tx, target);
          await tx.execute(
            sql`UPDATE advertising_campaigns SET revision=3 WHERE workspace_id=${workspaceId} AND id=${campaign}`,
          );
        },
      );
      const historicalTarget = randomUUID();
      const historicalAudit = await h.db.transaction((tx) =>
        audit(tx, historicalTarget),
      );
      const afterHistorical = await childEffects(campaign);
      await expect(
        h.db.transaction(async (tx) => {
          await own(tx);
          await insertReceipt(tx, {
            target: historicalTarget,
            key: randomUUID(),
            auditId: historicalAudit,
          });
          await insertSet(tx, historicalTarget);
          await tx.execute(
            sql`UPDATE advertising_campaigns SET revision=revision+1 WHERE workspace_id=${workspaceId} AND id=${campaign}`,
          );
        }),
      ).rejects.toMatchObject(invalidAudit);
      expect(await childEffects(campaign)).toEqual(afterHistorical);
      // Force a late real mounted child INSERT failure after its audit/receipt
      // preparation. Everything in that attempted public command must roll back.
      await h.client.unsafe(`CREATE FUNCTION fixture_refuse_child_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled_child_insert_refused'; END; $$;
        CREATE TRIGGER fixture_refuse_child_insert BEFORE INSERT ON advertising_ad_sets FOR EACH ROW EXECUTE FUNCTION fixture_refuse_child_insert()`);
      try {
        const refused = await childPost(
          campaign,
          {
            expectedRevision: 1,
            adSet: { name: "Late refused public command" },
          },
          randomUUID(),
        );
        expect(refused.status).toBe(500);
        expect(await childEffects(campaign)).toEqual(afterHistorical);
      } finally {
        await h.client.unsafe(
          "DROP TRIGGER fixture_refuse_child_insert ON advertising_ad_sets; DROP FUNCTION fixture_refuse_child_insert()",
        );
      }
      // A valid control uses current real owner, registered audit and required
      // order. It creates no provider/capacity evidence and stores no ad body.
      const controlId = randomUUID(),
        controlKey = randomUUID();
      await h.db.transaction(async (tx) => {
        await own(tx);
        await insertReceipt(tx, {
          target: controlId,
          key: controlKey,
          auditId: await audit(tx, controlId),
        });
        await insertSet(tx, controlId);
        await tx.execute(
          sql`UPDATE advertising_campaigns SET revision=revision+1 WHERE workspace_id=${workspaceId} AND id=${campaign}`,
        );
      });
      const confirmed = await childEffects(campaign);
      expect(confirmed).toMatchObject({
        revision: "2",
        sets: 1,
        ads: 0,
        births: 1,
      });
      expect(
        (await childData(await childGet(campaign, controlKey))).childId,
      ).toBe(controlId);
      await expect(
        h.client`UPDATE advertising_child_create_receipts SET command_hash=repeat('b',64) WHERE workspace_id=${workspaceId} AND request_key=${controlKey}`,
      ).rejects.toMatchObject({
        code: "55000",
        message: "advertising_child_creation_immutable",
      });
      await expect(
        h.client`DELETE FROM advertising_child_create_receipts WHERE workspace_id=${workspaceId} AND request_key=${controlKey}`,
      ).rejects.toMatchObject({
        code: "55000",
        message: "advertising_child_creation_immutable",
      });
      await expect(
        h.client`TRUNCATE advertising_child_create_receipts`,
      ).rejects.toMatchObject({
        code: "55000",
        message: "advertising_child_creation_immutable",
      });
      expect(await childEffects(campaign)).toEqual(confirmed);
      const beforeStop = await detail(campaign);
      expect(
        (
          await cancelCampaign(
            request(
              "POST",
              {
                expectedRevision: beforeStop.revision,
                expectedIntentGeneration: beforeStop.intentGeneration,
                requestKey: randomUUID(),
              },
              campaign,
              randomUUID(),
              "/cancel",
            ),
          )
        ).status,
      ).toBe(200);
      const stopped = await detail(campaign),
        afterStop = await childEffects(campaign);
      await expect(
        h.db.transaction(async (tx) => {
          await own(tx);
          const target = randomUUID();
          await insertReceipt(tx, {
            target,
            key: randomUUID(),
            auditId: await audit(tx, target),
            revision: stopped.revision,
          });
          await insertSet(tx, target);
          await tx.execute(
            sql`UPDATE advertising_campaigns SET revision=revision+1 WHERE workspace_id=${workspaceId} AND id=${campaign}`,
          );
        }),
      ).rejects.toMatchObject(
        refusedAtInsert("advertising_child_current_draft_required"),
      );
      expect(await childEffects(campaign)).toEqual(afterStop);
      expect(await counts()).toEqual(originalCapacity);
      expect(await usage()).toEqual(originalUsage);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);

    it("keeps original child receipts recoverable at historical hierarchy limits while new keyed and keyless commands stay refused", async () => {
      const made = await create("Historical child count boundary");
      expect(made.response.status).toBe(200);
      const campaign = made.result.data.id;
      const capacity = await counts(),
        beforeUsage = await usage(),
        setKey = randomUUID(),
        adKey = randomUUID();
      const setBody = {
        expectedRevision: 1,
        adSet: { name: "Original limited set" },
      };
      const set = await childData(await childPost(campaign, setBody, setKey));
      const adBody = {
        expectedRevision: 2,
        ad: { name: "Original limited ad" },
      };
      const ad = await childData(
        await childPost(campaign, adBody, adKey, set.id),
      );
      // Explicit historical boundary rows only: no invented key, audit, source
      // readiness or provider receipt. New commands below use mounted routes.
      await h.client`INSERT INTO advertising_ad_sets(workspace_id,campaign_id,name)
        SELECT ${workspaceId},${campaign},'Historical boundary set '||g FROM generate_series(1,99) g`;
      await h.client`INSERT INTO advertising_ads(workspace_id,campaign_id,ad_set_id,name)
        SELECT ${workspaceId},${campaign},${set.id},'Historical original set ad '||g FROM generate_series(1,99) g`;
      const parents =
        await h.client`SELECT id FROM advertising_ad_sets WHERE workspace_id=${workspaceId} AND campaign_id=${campaign} AND id<>${set.id} ORDER BY id LIMIT 5`;
      expect(parents).toHaveLength(5);
      for (const parent of parents.slice(0, 4))
        await h.client`INSERT INTO advertising_ads(workspace_id,campaign_id,ad_set_id,name)
        SELECT ${workspaceId},${campaign},${parent.id},'Historical campaign boundary ad '||g FROM generate_series(1,100) g`;
      await h.client`UPDATE advertising_campaigns SET revision=1000 WHERE workspace_id=${workspaceId} AND id=${campaign}`;
      const full = await childEffects(campaign);
      expect(full).toMatchObject({
        revision: "1000",
        sets: 100,
        ads: 500,
        births: 2,
        audits: 2,
      });
      expect(
        (await childData(await childPost(campaign, setBody, setKey)))
          .creationReceipt,
      ).toEqual(set.creationReceipt);
      expect(
        (await childData(await childPost(campaign, adBody, adKey, set.id)))
          .creationReceipt,
      ).toEqual(ad.creationReceipt);
      assertChildReceipt(
        await childData(await childGet(campaign, setKey)),
        set.creationReceipt,
      );
      assertChildReceipt(
        await childData(await childGet(campaign, adKey, set.id)),
        ad.creationReceipt,
      );
      for (const key of [randomUUID(), null]) {
        expect(
          (
            await childPost(
              campaign,
              {
                expectedRevision: 1000,
                adSet: { name: "Cannot exceed 100 sets" },
              },
              key,
            )
          ).status,
        ).toBe(409);
        expect(
          (
            await childPost(
              campaign,
              {
                expectedRevision: 1000,
                ad: { name: "Cannot exceed 100 ads in set" },
              },
              key,
              set.id,
            )
          ).status,
        ).toBe(409);
        expect(
          (
            await childPost(
              campaign,
              {
                expectedRevision: 1000,
                ad: { name: "Cannot exceed 500 ads in campaign" },
              },
              key,
              parents[4].id,
            )
          ).status,
        ).toBe(409);
      }
      expect(await childEffects(campaign)).toEqual(full);
      expect(await counts()).toEqual(capacity);
      expect(await usage()).toEqual(beforeUsage);
      expect(globalThis.fetch).not.toHaveBeenCalled();
    }, 60_000);
  },
);
