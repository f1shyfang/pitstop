import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import {
  type WorkspaceContext,
  withWorkspaceMutationInDb,
} from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import { setupPgliteTestPool } from "@/test/pglite-pool";
import { applyPublishingConnectionComponentColumns } from "../infrastructure/component-connection-columns.test-fixture";
import { applyPublishingSnapshotComponentColumns } from "../infrastructure/component-publication-tables.test-fixture";
import { PublishingRepository } from "../infrastructure/repository";
import type { PlacementReviewRequest } from "../scheduling-contracts";
import { createLinkedDraft, editLinkedDraft } from "./linked-drafts";
import type { CreativePort, CreativeReadyMedia } from "./ports";
import { createSchedulingService } from "./scheduling";

const databases = setupPgliteTestPool();
const workspaceId = "00000000-0000-4000-8000-000000000001",
  actorId = "00000000-0000-4000-8000-000000000002",
  accountId = "10000000-0000-4000-8000-000000000001";
const actor = {
  userId: actorId,
  clerkUserId: "owned-owner",
  sessionId: "owned-session",
} as Actor;
const a = {
  creativeVersionId: "20000000-0000-4000-8000-000000000001",
  mediaId: "30000000-0000-4000-8000-000000000001",
  assetVersion: "1",
  caption: "Original A",
};
const b = {
  creativeVersionId: "20000000-0000-4000-8000-000000000002",
  mediaId: "30000000-0000-4000-8000-000000000002",
  assetVersion: "2",
  caption: "Original B",
};
async function setup() {
  const client = await databases.acquire();
  await client.exec(`
    CREATE TABLE users(id uuid PRIMARY KEY,clerk_user_id text UNIQUE);
    CREATE TABLE identity_workspaces(id uuid PRIMARY KEY,owner_user_id uuid NOT NULL);
    CREATE TABLE identity_memberships(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,user_id uuid NOT NULL,UNIQUE(workspace_id,user_id));
    CREATE TABLE identity_audit_events(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),workspace_id uuid NOT NULL,actor_user_id uuid,actor_kind text NOT NULL,action text NOT NULL,target_type text NOT NULL,target_id text NOT NULL,metadata jsonb NOT NULL,created_at timestamptz NOT NULL DEFAULT now());
    INSERT INTO users VALUES('${actorId}','owned-owner');
    INSERT INTO identity_workspaces VALUES('${workspaceId}','${actorId}');
    INSERT INTO identity_memberships(workspace_id,user_id) VALUES('${workspaceId}','${actorId}');
  `);
  for (const name of [
    "0007_publishing.sql",
    "0015_publishing_scheduling.sql",
    "0016_publishing_review_authors.sql",
  ])
    await client.exec(
      await readFile(
        fileURLToPath(new URL(`../../../../drizzle/${name}`, import.meta.url)),
        "utf8",
      ),
    );
  await applyPublishingConnectionComponentColumns(client);
  await applyPublishingSnapshotComponentColumns(client);
  await client.exec(
    `INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name) VALUES('${accountId}','${workspaceId}','youtube','component-channel','Owned channel')`,
  );
  const db = drizzle(client) as unknown as AppDb;
  const mutate = <T>(
    run: (tx: AppTx, context: WorkspaceContext) => Promise<T>,
  ) => withWorkspaceMutationInDb(db, actor, workspaceId, "member", run);
  let available = true;
  // Component port only: the native W06 suite proves actual producer/capture/provenance.
  const creative: CreativePort = {
    loadReadyVersion: vi.fn(
      async (_tx, _context, input): Promise<CreativeReadyMedia> => {
        const source = [a, b].find(
          (entry) =>
            entry.mediaId === input.assetId &&
            entry.creativeVersionId === input.creativeVersionId &&
            entry.assetVersion === input.assetVersion,
        );
        if (!available || !source)
          throw new Error("component source unavailable");
        return {
          workspaceId,
          creativeVersionId: source.creativeVersionId,
          mediaId: source.mediaId,
          assetVersion: source.assetVersion,
          originalCaption: source.caption,
          sha256: "a".repeat(64),
          byteLength: 16,
          contentType: "video/mp4",
          sourceRevision: 1,
          mandatoryDisclosures: [],
          disclosurePolicyRevision: 1,
          executionApprovalId: "50000000-0000-4000-8000-000000000001",
          immutableObjectVersion: "owned-object",
          provenance: {
            sourceId: "40000000-0000-4000-8000-000000000001",
            sourceRevision: 1,
            approvalId: "50000000-0000-4000-8000-000000000001",
            approvalDigest: "b".repeat(64),
          },
        };
      },
    ),
    retain: vi.fn(async () => {}),
    release: vi.fn(async () => {}),
    openMediaRange: vi.fn(async () => {
      throw new Error("must not read storage");
    }),
  };
  const service = createSchedulingService({
    creative,
    accounts: async () => [
      {
        id: accountId,
        provider: "youtube",
        displayName: "Owned channel",
        handle: null,
        status: "connected",
        grantedScopes: ["youtube.upload"],
        capabilities: [
          { mode: "youtube_shorts", available: true, reason: "ready" },
        ],
        sourceVersion: "owned-connection-v1",
      },
    ],
    campaign: async () => {
      throw new Error("no campaign requested");
    },
    requireEntitlement: async () => {},
  });
  const review = (
    source: typeof a,
    draft?: { id: string; expectedRevision: number },
  ): PlacementReviewRequest => ({
    requestKey: randomUUID(),
    ...(draft ? { draft } : {}),
    ...source,
    accountId,
    campaignId: null,
    mode: "youtube_shorts",
    audience: "public",
    disclosures: [],
    providerOptions: { madeForKids: false, notifySubscribers: false },
    localDateTime: new Date(Date.now() + 3_600_000).toISOString().slice(0, 19),
    timeZone: "UTC",
  });
  return {
    client,
    mutate,
    creative,
    service,
    review,
    unavailable: () => {
      available = false;
    },
  };
}
describe("generated-source linked drafts on supplied transactions", () => {
  it("attaches a source under CAS while keeping caption-only review unavailable", async () => {
    const f = await setup();
    const draftPayload = {
      caption: "Unlinked working note",
      creativeVersionId: null,
      mediaId: null,
    };
    const plain = await f.mutate((tx, context) =>
      new PublishingRepository(tx, context.workspaceId).createDraft({
        requestKey: randomUUID(),
        requestDigest: createHash("sha256")
          .update(JSON.stringify(draftPayload))
          .digest("hex"),
        draftPayload,
        actorUserId: context.actor.userId,
      }),
    );
    await expect(
      f.mutate((tx, context) =>
        f.service.review(
          tx,
          context,
          f.review(a, { id: plain.id, expectedRevision: 1 }),
        ),
      ),
    ).rejects.toThrow("immutable publishing history");
    expect(f.creative.loadReadyVersion).not.toHaveBeenCalled();
    const input = { requestKey: randomUUID(), ...a };
    await expect(
      f.mutate((tx, context) =>
        editLinkedDraft(
          tx,
          context,
          plain.id,
          1,
          { ...input, caption: "Unapproved override" },
          f.creative,
        ),
      ),
    ).rejects.toThrow("original caption");
    expect(
      await f.mutate((tx) =>
        new PublishingRepository(tx, workspaceId).getDraftDetail(plain.id),
      ),
    ).toMatchObject({ caption: draftPayload.caption, revision: 1 });
    const attached = await f.mutate((tx, context) =>
      editLinkedDraft(tx, context, plain.id, 1, input, f.creative),
    );
    expect(attached).toEqual({ id: plain.id, state: "draft", revision: 2 });
    expect(
      await f.mutate((tx) =>
        new PublishingRepository(tx, workspaceId).getDraftDetail(plain.id),
      ),
    ).toMatchObject({
      caption: a.caption,
      revision: 2,
      source: {
        creativeVersionId: a.creativeVersionId,
        mediaId: a.mediaId,
        assetVersion: a.assetVersion,
      },
    });
    f.unavailable();
    expect(
      await f.mutate((tx, context) =>
        editLinkedDraft(tx, context, plain.id, 1, input, f.creative),
      ),
    ).toEqual(attached);
    await expect(
      f.mutate((tx, context) =>
        editLinkedDraft(
          tx,
          context,
          plain.id,
          1,
          { ...input, caption: "Changed same key" },
          f.creative,
        ),
      ),
    ).rejects.toThrow("immutable publishing history");
  });

  it("rolls back caption-only attachment and its receipt when the actual audit insert fails", async () => {
    const f = await setup();
    const draftPayload = {
      caption: "Unlinked note",
      creativeVersionId: null,
      mediaId: null,
    };
    const plain = await f.mutate((tx, context) =>
      new PublishingRepository(tx, context.workspaceId).createDraft({
        requestKey: randomUUID(),
        requestDigest: createHash("sha256")
          .update(JSON.stringify(draftPayload))
          .digest("hex"),
        draftPayload,
        actorUserId: context.actor.userId,
      }),
    );
    await f.client.exec(
      `CREATE FUNCTION deny_attach_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled attachment audit failure'; END $$; CREATE TRIGGER deny_attach_audit BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION deny_attach_audit()`,
    );
    const input = { requestKey: randomUUID(), ...a };
    await expect(
      f.mutate((tx, context) =>
        editLinkedDraft(tx, context, plain.id, 1, input, f.creative),
      ),
    ).rejects.toMatchObject({
      cause: { message: "controlled attachment audit failure" },
    });
    expect(
      await f.mutate((tx) =>
        new PublishingRepository(tx, workspaceId).getDraftDetail(plain.id),
      ),
    ).toMatchObject({ caption: draftPayload.caption, revision: 1 });
    expect(
      (
        await f.client.query(
          "SELECT command_key FROM publishing_commands WHERE workspace_id=$1",
          [workspaceId],
        )
      ).rows,
    ).toHaveLength(0);
    await f.client.exec(
      "DROP TRIGGER deny_attach_audit ON identity_audit_events; DROP FUNCTION deny_attach_audit()",
    );
    expect(
      await f.mutate((tx, context) =>
        editLinkedDraft(tx, context, plain.id, 1, input, f.creative),
      ),
    ).toEqual({ id: plain.id, state: "draft", revision: 2 });
  });

  it("binds a selected content revision through edit, reload, review and fresh confirmation", async () => {
    const f = await setup();
    const base = await f.creative.loadReadyVersion({} as AppTx, {} as never, {
      creativeVersionId: a.creativeVersionId,
      assetId: a.mediaId,
      assetVersion: a.assetVersion,
      requiredUsage: "publishing_video",
    });
    const distributionRevisionId = "60000000-0000-4000-8000-000000000001";
    const selected = {
      ...a,
      caption: "Selected same-source caption",
      distributionRevisionId,
    };
    vi.mocked(f.creative.loadReadyVersion).mockImplementation(
      async (_tx, _context, input) => ({
        ...base,
        ...(input.distributionRevisionId === distributionRevisionId
          ? {
              distributionRevision: {
                id: distributionRevisionId,
                contentDigest: "c".repeat(64),
                annotationRevisionId: "70000000-0000-4000-8000-000000000001",
                caption: selected.caption,
                mandatoryFacts: { generated: true, syntheticMedia: true },
                policyRevision: 1,
              },
            }
          : {}),
      }),
    );
    const created = await f.mutate((tx, context) =>
      createLinkedDraft(
        tx,
        context,
        { requestKey: randomUUID(), ...a },
        f.creative,
      ),
    );
    await f.mutate((tx, context) =>
      editLinkedDraft(
        tx,
        context,
        created.id,
        1,
        { requestKey: randomUUID(), ...selected },
        f.creative,
      ),
    );
    expect(
      await f.mutate((tx) =>
        new PublishingRepository(tx, workspaceId).getDraftDetail(created.id),
      ),
    ).toMatchObject({
      caption: selected.caption,
      source: {
        distributionRevisionId,
        distributionContentDigest: "c".repeat(64),
      },
    });
    const review = await f.mutate((tx, context) =>
      f.service.review(tx, context, {
        ...f.review(selected, { id: created.id, expectedRevision: 2 }),
        distributionRevisionId,
      }),
    );
    await f.mutate((tx, context) =>
      f.service.confirm(tx, context, {
        requestKey: randomUUID(),
        placementId: created.id,
        expectedRevision: review.revision,
        reviewDigest: review.digest,
      }),
    );
    expect(f.creative.retain).toHaveBeenCalled();
  });
  it("replaces source under CAS, reloads exact source and replays original commands before readiness", async () => {
    const f = await setup(),
      first = { requestKey: randomUUID(), ...a },
      replacement = { requestKey: randomUUID(), ...b };
    const created = await f.mutate((tx, context) =>
      createLinkedDraft(tx, context, first, f.creative),
    );
    const edited = await f.mutate((tx, context) =>
      editLinkedDraft(tx, context, created.id, 1, replacement, f.creative),
    );
    expect(edited).toEqual({ id: created.id, state: "draft", revision: 2 });
    expect(
      await f.mutate((tx) =>
        new PublishingRepository(tx, workspaceId).getDraftDetail(created.id),
      ),
    ).toMatchObject({
      caption: b.caption,
      revision: 2,
      source: {
        creativeVersionId: b.creativeVersionId,
        mediaId: b.mediaId,
        assetVersion: b.assetVersion,
      },
    });
    f.unavailable();
    const reads = vi.mocked(f.creative.loadReadyVersion).mock.calls.length;
    expect(
      await f.mutate((tx, context) =>
        createLinkedDraft(tx, context, first, f.creative),
      ),
    ).toEqual(created);
    expect(
      await f.mutate((tx, context) =>
        editLinkedDraft(tx, context, created.id, 1, replacement, f.creative),
      ),
    ).toEqual(edited);
    expect(vi.mocked(f.creative.loadReadyVersion).mock.calls).toHaveLength(
      reads,
    );
    await expect(
      f.mutate((tx, context) =>
        editLinkedDraft(
          tx,
          context,
          created.id,
          1,
          { ...replacement, requestKey: randomUUID() },
          f.creative,
        ),
      ),
    ).rejects.toThrow("changed");
    await f.client.exec(
      `DELETE FROM identity_memberships WHERE workspace_id='${workspaceId}' AND user_id='${actorId}'`,
    );
    await expect(
      f.mutate((tx, context) =>
        createLinkedDraft(tx, context, first, f.creative),
      ),
    ).rejects.toThrow();
  });
  it("reviews the same UUID at a successor revision without reopening immutable history", async () => {
    const f = await setup(),
      created = await f.mutate((tx, context) =>
        createLinkedDraft(
          tx,
          context,
          { requestKey: randomUUID(), ...a },
          f.creative,
        ),
      );
    await expect(
      f.mutate((tx, context) =>
        f.service.review(
          tx,
          context,
          f.review(b, { id: created.id, expectedRevision: 1 }),
        ),
      ),
    ).rejects.toThrow("exact source");
    const request = f.review(a, { id: created.id, expectedRevision: 1 });
    const result = await f.mutate((tx, context) =>
      f.service.review(tx, context, request),
    );
    expect(result).toMatchObject({
      placementId: created.id,
      revision: 2,
      snapshot: { caption: a.caption },
    });
    const confirmed = await f.mutate((tx, context) =>
      f.service.confirm(tx, context, {
        requestKey: randomUUID(),
        placementId: result.placementId,
        expectedRevision: result.revision,
        reviewDigest: result.digest,
      }),
    );
    expect(confirmed).toMatchObject({
      placementId: created.id,
      revision: 2,
      state: "scheduled",
    });
    const direct = await f.mutate((tx, context) =>
      f.service.review(tx, context, f.review(a)),
    );
    expect(direct.revision).toBe(1);
    expect(direct.placementId).not.toBe(created.id);
    f.unavailable();
    expect(
      await f.mutate((tx, context) => f.service.review(tx, context, request)),
    ).toEqual(result);
    await expect(
      f.mutate((tx, context) =>
        editLinkedDraft(
          tx,
          context,
          created.id,
          2,
          { requestKey: randomUUID(), ...b },
          f.creative,
        ),
      ),
    ).rejects.toThrow("history");
    expect(
      (
        await f.client.query(
          `SELECT count(*)::int n FROM publishing_placement_snapshots WHERE placement_id=$1`,
          [created.id],
        )
      ).rows,
    ).toEqual([{ n: 1 }]);
  });
  it("does not admit a protocol-tagged first review with prior history or a mismatched retention", async () => {
    const f = await setup();
    const created = await f.mutate((tx, context) =>
      createLinkedDraft(
        tx,
        context,
        { requestKey: randomUUID(), ...a },
        f.creative,
      ),
    );
    const reviewed = await f.mutate((tx, context) =>
      f.service.review(
        tx,
        context,
        f.review(a, { id: created.id, expectedRevision: 1 }),
      ),
    );
    const confirm = () =>
      f.mutate((tx, context) =>
        f.service.confirm(tx, context, {
          requestKey: randomUUID(),
          placementId: created.id,
          expectedRevision: 2,
          reviewDigest: reviewed.digest,
        }),
      );
    await f.client.query(
      `UPDATE publishing_placements SET automation_requested=true WHERE id=$1`,
      [created.id],
    );
    await expect(confirm()).rejects.toThrow("Automated placements");
    await f.client.query(
      `UPDATE publishing_placements SET automation_requested=false WHERE id=$1`,
      [created.id],
    );
    // Corrupted earlier snapshot is a negative fixture, never positive financial proof.
    await f.client.query(
      `INSERT INTO publishing_placement_snapshots SELECT workspace_id,placement_id,1,creative_version_id,media_id,media_sha256,media_bytes,media_content_type,account_id,mode,caption,audience,disclosures,disclosure_policy_revision,source_revision,provider_options,scheduled_at,time_zone,chosen_offset,snapshot_digest,created_at,asset_version,immutable_object_version,execution_approval_id,provenance_source_id,provenance_approval_digest,account_source_version,campaign_id,campaign_version,campaign_brief_id,review_expires_at,review_author_user_id,instagram_review_id FROM publishing_placement_snapshots WHERE placement_id=$1 AND revision=2`,
      [created.id],
    );
    await expect(confirm()).rejects.toThrow("manual reschedule");
    await f.client.query(
      `DELETE FROM publishing_placement_snapshots WHERE placement_id=$1 AND revision=1`,
      [created.id],
    );
    await f.client.query(
      `UPDATE publishing_review_retentions SET media_id=$2 WHERE placement_id=$1`,
      [created.id, b.mediaId],
    );
    await expect(confirm()).rejects.toThrow("retention changed");
    expect(
      (await f.client.query(`SELECT count(*)::int n FROM publishing_jobs`))
        .rows,
    ).toEqual([{ n: 0 }]);
    expect(
      (await f.client.query(`SELECT count(*)::int n FROM publishing_reviews`))
        .rows,
    ).toEqual([{ n: 0 }]);
  });

  it("rolls back same-draft review revision and temporary hold when its audit fails", async () => {
    const f = await setup();
    const created = await f.mutate((tx, context) =>
      createLinkedDraft(
        tx,
        context,
        { requestKey: randomUUID(), ...a },
        f.creative,
      ),
    );
    const request = f.review(a, { id: created.id, expectedRevision: 1 });
    await f.client.exec(
      `CREATE FUNCTION deny_review_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled review audit failure'; END $$; CREATE TRIGGER deny_review_audit BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION deny_review_audit()`,
    );
    await expect(
      f.mutate((tx, context) => f.service.review(tx, context, request)),
    ).rejects.toThrow();
    expect(
      (
        await f.client.query(
          `SELECT current_revision FROM publishing_placements WHERE id=$1`,
          [created.id],
        )
      ).rows,
    ).toEqual([{ current_revision: 1 }]);
    expect(
      (
        await f.client.query(
          `SELECT (SELECT count(*)::int FROM publishing_placement_snapshots) snapshots,(SELECT count(*)::int FROM publishing_review_retentions) holds,(SELECT count(*)::int FROM publishing_commands WHERE command_key=$1) commands`,
          [request.requestKey],
        )
      ).rows,
    ).toEqual([{ snapshots: 0, holds: 0, commands: 0 }]);
  });

  it("rejects caption overrides and rolls back source/CAS/commands on audit failure", async () => {
    const f = await setup();
    await expect(
      f.mutate((tx, context) =>
        createLinkedDraft(
          tx,
          context,
          { requestKey: randomUUID(), ...a, caption: "Free override" },
          f.creative,
        ),
      ),
    ).rejects.toThrow("original caption");
    const created = await f.mutate((tx, context) =>
      createLinkedDraft(
        tx,
        context,
        { requestKey: randomUUID(), ...a },
        f.creative,
      ),
    );
    await expect(
      f.mutate((tx, context) =>
        editLinkedDraft(
          tx,
          context,
          created.id,
          1,
          { requestKey: randomUUID(), ...a, caption: "Changed" },
          f.creative,
        ),
      ),
    ).rejects.toThrow("original caption");
    await f.client.exec(
      `CREATE FUNCTION deny_linked_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'controlled linked audit failure'; END $$; CREATE TRIGGER deny_linked_audit BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION deny_linked_audit()`,
    );
    const input = { requestKey: randomUUID(), ...b };
    await expect(
      f.mutate((tx, context) =>
        editLinkedDraft(tx, context, created.id, 1, input, f.creative),
      ),
    ).rejects.toThrow();
    expect(
      await f.mutate((tx) =>
        new PublishingRepository(tx, workspaceId).getDraftDetail(created.id),
      ),
    ).toMatchObject({ caption: a.caption, revision: 1 });
    expect(
      (
        await f.client.query(
          `SELECT count(*)::int n FROM publishing_commands WHERE command_key=$1`,
          [input.requestKey],
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
    await f.client.exec(
      `DROP TRIGGER deny_linked_audit ON identity_audit_events`,
    );
    expect(
      await f.mutate((tx, context) =>
        editLinkedDraft(tx, context, created.id, 1, input, f.creative),
      ),
    ).toMatchObject({ revision: 2 });
  });
});
