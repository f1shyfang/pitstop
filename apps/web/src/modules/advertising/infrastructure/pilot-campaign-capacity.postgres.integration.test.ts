import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PUT as putAd } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/ad-sets/[adSetId]/ads/[adId]/route";
import { POST as postAd } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/ad-sets/[adSetId]/ads/route";
import {
  PUT as putAdSet,
  DELETE as removeAdSet,
} from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/ad-sets/[adSetId]/route";
import { POST as postAdSet } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/ad-sets/route";
import { POST as cancelCampaign } from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/cancel/route";
import {
  DELETE as archiveCampaign,
  PUT as editCampaign,
  GET as readCampaign,
} from "@/app/api/advertising/[workspaceId]/campaigns/[campaignId]/route";
import { POST as createCampaign } from "@/app/api/advertising/[workspaceId]/campaigns/route";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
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
  key = randomUUID(),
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
      // RED on the original server: stale revision returns409 instead of the
      // exact immutable birth receipt and original server-assigned child ID.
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
  },
);
