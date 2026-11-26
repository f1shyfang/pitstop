import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  connect,
  DatasetService,
  importCorpus,
  localStore,
  updateMembership,
} from "@repo/datasets-infrastructure";
import { expect, it, vi } from "vitest";
import { requireActor } from "@/lib/auth/actor";
import { bindDatasetWorkspaceWithDb } from "@/modules/identity/application/dataset-bindings";
import { openResearchFixture } from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  assertPilotRelayDatasetSourcesCurrentInTransaction,
  collectPilotRelayDatasetContextInTransaction,
  type PilotRelayDatasetReceipt,
} from "./pilot-relay-dataset-context";

import {
  collectPilotRelayDatasetLineageInTransaction,
  isPilotRelayDatasetScopeCurrent,
} from "./pilot-relay-lineage";

const session = vi.hoisted(() => ({ clerkId: "" }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: session.clerkId,
    sessionId: "owned-guido-source",
  }),
}));

const url = process.env.PLANNING_PILOT_SOURCE_TEST_DATABASE_URL;
const body = "A useful writing lesson with concrete examples.";
const sample = {
  postId: randomUUID(),
  sourceRecording: "fixture.mp4",
  reviewState: "approved",
  observed: {
    platform: "x",
    postType: "text",
    platformId: null,
    author: "Author",
    handle: null,
    body,
    publicationLabel: null,
    hashtags: [],
    links: [],
    metrics: [],
    mediaType: "none",
    completeness: "complete",
    incompleteReasons: [],
    threadComplete: null,
    relationship: null,
    evidence: [{ frameId: "f0", field: "body", confidence: null, box: null }],
  },
  patterns: {
    hook: null,
    topic: "writing",
    niche: null,
    audience: null,
    tone: null,
    narrative: null,
    emotion: null,
    cta: null,
    format: null,
    persuasion: null,
    explanation: "A writing example.",
  },
  modelVersions: { vision: "controlled/vision" },
  evidence: [{ frames: [{ key: "original/private/frame", timestampMs: 0 }] }],
};

it.skipIf(!url)(
  "collects approved Dataset source receipts and rechecks binding, membership, revision and model permissions",
  async () => {
    if (!url) throw new Error("Explicit owned source database required.");
    const owned = await openResearchFixture(url, 34);
    const scoped = new URL(url);
    scoped.searchParams.set(
      "options",
      `-c search_path=${owned.namespace},public`,
    );
    const connection = connect(scoped.toString());
    let directory: string | undefined;
    try {
      directory = await mkdtemp(join(tmpdir(), "guido-dataset-context-"));
      const provider = vi.fn(async () => {
        throw new Error("Guido source collection must never call Dataset AI.");
      });
      const datasets = new DatasetService(
        connection.db,
        localStore(directory),
        {
          extract: provider,
          classify: provider,
          embed: provider,
          answer: provider,
        },
        "",
        0,
      );
      vi.stubEnv("DATASETS_ENABLED", "true");
      const workspaceId = randomUUID();
      const datasetWorkspaceId = randomUUID();
      const otherDatasetId = randomUUID();
      const ownerId = randomUUID();
      const viewerId = randomUUID();
      const ownerClerk = `guido-owner-${randomUUID()}`;
      const viewerClerk = `guido-viewer-${randomUUID()}`;
      await owned.client.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${ownerId},${ownerClerk}),(${viewerId},${viewerClerk})`;
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Guido source test',${ownerId})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${ownerId}),(${workspaceId},${viewerId})`;
        await tx`INSERT INTO dataset_workspaces(id,name) VALUES(${datasetWorkspaceId},'Guido sources'),(${otherDatasetId},'Other sources')`;
        await tx`INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES
          (${datasetWorkspaceId},${ownerClerk},'administrator'),(${otherDatasetId},${ownerClerk},'administrator')`;
      });
      session.clerkId = ownerClerk;
      const owner = await owned.db.transaction((tx) => requireActor({ tx }));
      const input = { datasetWorkspaceId, expectedVersion: 0, enabled: true };
      await bindDatasetWorkspaceWithDb(owned.db, owner, workspaceId, input);
      const corpus = {
        key: "controlled-writing-examples",
        sourceRef: "fixture:owned-generation-source",
        text: JSON.stringify(sample),
        declaration: "Approved controlled research material.",
        admit: true as const,
      };
      const imported = await importCorpus(datasets, ownerClerk, {
        ...corpus,
        workspaceId: datasetWorkspaceId,
      });
      await importCorpus(datasets, ownerClerk, {
        ...corpus,
        workspaceId: otherDatasetId,
      });
      const collect = (clerkId: string, query = "writing lesson") => {
        session.clerkId = clerkId;
        return owned.db.transaction(async (tx) =>
          collectPilotRelayDatasetContextInTransaction(
            tx,
            await requireActor({ tx }),
            { workspaceId, query },
          ),
        );
      };
      const verify = (clerkId: string, receipt: PilotRelayDatasetReceipt) => {
        session.clerkId = clerkId;
        return owned.db.transaction(async (tx) =>
          assertPilotRelayDatasetSourcesCurrentInTransaction(
            tx,
            await requireActor({ tx }),
            workspaceId,
            receipt,
          ),
        );
      };
      const { context, receipt } = await collect(ownerClerk);
      const lineage = await owned.db.transaction((tx) =>
        collectPilotRelayDatasetLineageInTransaction(tx, owner, {
          workspaceId,
          historyMessageIds: [],
          direct: receipt,
        }),
      );
      expect(lineage).toEqual({
        membershipVersion: 1,
        direct: receipt,
        ancestors: [],
      });
      const nativeAllows = (actorId: string, execution: boolean) =>
        owned.db.transaction((tx) =>
          isPilotRelayDatasetScopeCurrent(tx, {
            workspaceId,
            actorId,
            scope: lineage,
            execution,
          }),
        );
      await expect(nativeAllows(ownerId, true)).resolves.toBe(true);
      await expect(nativeAllows(viewerId, false)).resolves.toBe(false);
      expect(context).toHaveLength(1);
      expect(context[0]).toMatchObject({ kind: "library", text: body });
      expect(receipt).toMatchObject({
        workspaceId,
        datasetWorkspaceId,
        bindingVersion: 1,
        sources: [
          {
            postId: context[0]?.sourceId,
            revisionId: context[0]?.sourceVersion,
            excerptSha256: createHash("sha256").update(body).digest("hex"),
            evidence: [
              {
                evidenceId: expect.any(String),
                evidenceGeneration: 1,
                recordingId: imported.sourceId,
                recordingGeneration: 1,
                permissionVersion: 1,
              },
            ],
          },
        ],
      });
      await expect(collect(ownerClerk, "unmatched")).rejects.toMatchObject({
        code: "CONFLICT",
      });
      await expect(collect(viewerClerk)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(verify(viewerClerk, receipt)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const membership = {
        role: "consumer" as const,
        enabled: true,
        expectedVersion: 0,
      };
      await updateMembership(
        datasets,
        ownerClerk,
        datasetWorkspaceId,
        viewerClerk,
        membership,
      );
      await expect(verify(viewerClerk, receipt)).resolves.toBe(1);
      await expect(nativeAllows(viewerId, false)).resolves.toBe(true);
      await updateMembership(
        datasets,
        ownerClerk,
        datasetWorkspaceId,
        viewerClerk,
        {
          ...membership,
          enabled: false,
          expectedVersion: 1,
        },
      );
      await expect(verify(viewerClerk, receipt)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });

      const permissions = {
        internalReview: "allowed",
        downstreamUse: "allowed",
        externalModel: "allowed",
      };
      await datasets.permissions(ownerClerk, imported.sourceId, {
        expectedVersion: 1,
        permissions: { ...permissions, externalModel: "denied" },
        reason: "Block use of this source by a model.",
      });
      await expect(nativeAllows(ownerId, true)).resolves.toBe(false);
      await expect(collect(ownerClerk)).rejects.toMatchObject({
        code: "CONFLICT",
      });
      await expect(verify(ownerClerk, receipt)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      await expect(
        datasets.search(ownerClerk, {
          workspaceId: datasetWorkspaceId,
          query: "writing lesson",
          mode: "keyword",
        }),
      ).resolves.toMatchObject({
        items: [expect.objectContaining({ id: context[0]?.sourceId })],
      });
      await datasets.permissions(ownerClerk, imported.sourceId, {
        expectedVersion: 2,
        permissions,
        reason: "Reapprove the source for future selection.",
      });
      await expect(verify(ownerClerk, receipt)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const fresh = await collect(ownerClerk);
      await expect(verify(ownerClerk, fresh.receipt)).resolves.toBe(1);
      const [post] = fresh.receipt.sources;
      if (!post) throw new Error("Expected a selected post.");
      await datasets.review(ownerClerk, post.postId, {
        expectedRevision: post.revisionId,
        action: "reopen",
        reason: "The reviewed source needs another look.",
      });
      await expect(verify(ownerClerk, fresh.receipt)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });

      const amended = await datasets.patch(ownerClerk, post.postId, {
        expectedRevision: post.revisionId,
        observed: { ...sample.observed, body: "A revised writing lesson." },
        patterns: sample.patterns,
      });
      await datasets.review(ownerClerk, post.postId, {
        expectedRevision: amended.revisionId,
        action: "approve",
        reason: "Approved the corrected source with its actual new revision.",
      });
      await expect(verify(ownerClerk, fresh.receipt)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const revised = await collect(ownerClerk);
      expect(revised.context[0]).toMatchObject({
        sourceId: post.postId,
        sourceVersion: amended.revisionId,
        text: "A revised writing lesson.",
      });
      await expect(verify(ownerClerk, revised.receipt)).resolves.toBe(1);

      await bindDatasetWorkspaceWithDb(owned.db, owner, workspaceId, {
        datasetWorkspaceId: otherDatasetId,
        expectedVersion: 1,
        enabled: true,
      });
      await expect(verify(ownerClerk, revised.receipt)).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      const rebound = await collect(ownerClerk);
      expect(rebound.receipt.datasetWorkspaceId).toBe(otherDatasetId);
      expect(rebound.receipt.sources[0]?.postId).not.toBe(post.postId);
      vi.stubEnv("DATASETS_ENABLED", "false");
      await expect(verify(ownerClerk, rebound.receipt)).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
      });
      expect(provider).not.toHaveBeenCalled();
    } finally {
      await connection.close();
      if (directory) await rm(directory, { recursive: true, force: true });
      await owned.close();
      vi.unstubAllEnvs();
    }
  },
  120_000,
);
