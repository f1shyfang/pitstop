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
import { PATCH as patchBrand } from "@/app/api/brand/[workspaceId]/profile/route";
import { POST } from "@/app/api/planning/[...segments]/route";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import {
  beginPilotEnrollmentInTransaction,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/application/pilot-service";
import { grantPilotWorkspaceInTransaction } from "@/modules/billing/infrastructure/pilot-repository";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import { bindDatasetWorkspaceWithDb } from "@/modules/identity/application/dataset-bindings";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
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

const session = vi.hoisted(() => ({
  clerkId: "",
  db: null as AppDb | null,
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: session.clerkId,
    sessionId: "owned-guido-source",
  }),
}));

vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!session.db) throw new Error("Owned Guido source database required.");
    return session.db;
  },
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
  "admits explicit Dataset selection through send and retry and rechecks current source access",
  async () => {
    if (!url) throw new Error("Explicit owned source database required.");
    const owned = await openResearchFixture(url, 36);
    session.db = owned.db;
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
      const origin = "http://localhost:3107";
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubEnv(
        "PLANNING_CURSOR_SECRET",
        "controlled-guido-source-session-key-0123456789",
      );
      vi.stubEnv(
        "PLANNING_RELAY_GATEWAY_URL",
        "https://owned-guido-source.invalid",
      );
      vi.stubEnv("PLANNING_RELAY_GATEWAY_MODEL", "controlled-model");
      vi.stubEnv(
        "PLANNING_RELAY_GATEWAY_TOKEN",
        "controlled-guido-source-token-0123456789",
      );
      vi.stubEnv(
        "INTERNAL_JOB_TOKEN",
        "controlled-guido-source-runner-0123456789",
      );
      vi.stubEnv("INTERNAL_JOB_SCOPES", "planning.jobs.run");
      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "false");
      vi.stubEnv("DATASETS_ENABLED", "true");
      vi.stubGlobal("fetch", provider);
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
      await owned.db.transaction(async (tx) => {
        const enrollment = await beginPilotEnrollmentInTransaction(tx, owner);
        const workspace = await requireWorkspaceInTransaction(
          tx,
          owner,
          workspaceId,
          "owner",
        );
        const operationId = randomUUID();
        await recordPilotOwnerEnrollmentIntentInTransaction(
          tx,
          owner,
          workspaceId,
          operationId,
          {
            policyVersion: PILOT_POLICY_VERSION,
            policyHash: PILOT_POLICY_HASH,
            disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
          },
        );
        await grantPilotWorkspaceInTransaction(
          tx,
          workspace,
          { source: "owner_enrollment", operationId },
          enrollment,
          { "storage.bytes": createCreativePilotStorageOpeningCollector() },
        );
      });
      const route = (path: string, body: unknown, key: string = randomUUID()) =>
        POST(
          new Request(
            `${origin}/api/planning/${path}?workspaceId=${workspaceId}`,
            {
              method: "POST",
              headers: {
                origin,
                "sec-fetch-site": "same-origin",
                "content-type": "application/json",
                "Idempotency-Key": key,
              },
              body: JSON.stringify(body),
            },
          ),
        );
      const created = await route("threads", {
        title: "Selected Dataset sources",
      });
      expect(created.status).toBe(200);
      const threadId = (await created.json()).data.id;
      const selection = {
        text: "Explain the technique in the matching source.",
        intent: "general",
        datasetQuery: "  writing lesson  ",
      };
      const send = (body: unknown, key?: string) =>
        route(`threads/${threadId}/messages`, body, key);
      const key = randomUUID();
      const disabled = await send(selection, key);
      expect(disabled.status).toBe(202);
      const saved = (await disabled.json()).data;
      expect(saved.request).toMatchObject({
        state: "unavailable",
        error_code: "RUNNER_UNAVAILABLE",
      });

      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "true");
      expect((await send({ ...selection, intent: "campaign" })).status).toBe(
        422,
      );
      expect((await send({ ...selection, brandRef: {} })).status).toBe(422);
      for (const invalid of [null, " ", "a".repeat(2001), "a\0b", "\ud800"]) {
        expect(
          (await send({ ...selection, datasetQuery: invalid })).status,
        ).toBe(422);
      }
      const usage = () =>
        owned.client`SELECT used::text,held::text FROM billing_pilot_usage
          WHERE workspace_id=${workspaceId} AND meter='planning.relay'`;
      const retryKey = randomUUID();
      const retry = () =>
        route(`requests/${saved.request.id}/retry`, {}, retryKey);
      expect((await retry()).status).toBe(503);
      const empty = await send(selection);
      expect(empty.status).toBe(202);
      expect((await empty.json()).data.request).toMatchObject({
        state: "unavailable",
        error_code: "PILOT_CONTEXT_UNAVAILABLE",
      });
      expect(await usage()).toEqual([{ used: "0", held: "0" }]);
      expect(
        (await send({ ...selection, datasetQuery: "unmatched" }, key)).status,
      ).toBe(409);
      const replay = await send(
        { ...selection, datasetQuery: "writing lesson" },
        key,
      );
      expect((await replay.json()).data).toEqual({ ...saved, changed: false });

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
      const retried = await retry();
      expect(retried.status).toBe(202);
      const acknowledgement = (await retried.json()).data;
      expect(acknowledgement).toMatchObject({
        id: saved.request.id,
        state: "pending",
        attempt: 2,
      });
      expect((await (await retry()).json()).data).toEqual(acknowledgement);
      const [original] =
        await owned.client`SELECT q.input,o.prompt_text::jsonb AS prompt,
        o.intent_canonical::jsonb->'datasetScope' AS scope
        FROM planning_requests q JOIN planning_pilot_relay_operations o
          ON o.workspace_id=q.workspace_id AND o.request_id=q.id
        WHERE q.workspace_id=${workspaceId} AND q.id=${saved.request.id}`;
      expect(original.input).toEqual({
        intent: "general",
        messageId: saved.message.id,
        datasetQuery: "writing lesson",
      });
      expect(original.prompt).toMatchObject({ user: selection.text, context });
      expect(original.scope).toEqual(lineage);
      await expect(
        owned.client`UPDATE planning_requests SET input=input || '{"datasetQuery":"forged"}'::jsonb
         WHERE workspace_id=${workspaceId} AND id=${saved.request.id}`,
      ).rejects.toThrow("planning_pilot_request_original_immutable");
      expect(await usage()).toEqual([{ used: "0", held: "1" }]);
      session.clerkId = viewerClerk;
      const denied = await send(selection);
      expect(denied.status).toBe(202);
      expect((await denied.json()).data.request).toMatchObject({
        state: "unavailable",
        error_code: "PILOT_CONTEXT_UNAVAILABLE",
      });
      expect(await usage()).toEqual([{ used: "0", held: "1" }]);
      session.clerkId = ownerClerk;
      const brand = await patchBrand(
        new Request(`${origin}/api/brand/${workspaceId}/profile`, {
          method: "PATCH",
          headers: {
            origin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "Idempotency-Key": randomUUID(),
          },
          body: JSON.stringify({
            expectedRevision: 0,
            patch: {
              name: "Owned Brand",
              whatYouDo: "Publish writing examples",
            },
          }),
        }),
        { params: Promise.resolve({ workspaceId }) },
      );
      expect(brand.status).toBe(200);
      const combined = {
        ...selection,
        brandRef: { kind: "current", expectedKnowledgeRevision: 1 },
      };
      const combinedKey = randomUUID();
      const accepted = await send(combined, combinedKey);
      expect(accepted.status).toBe(202);
      const acceptedData = (await accepted.json()).data;
      expect(acceptedData.request.state).toBe("pending");
      const [combinedOriginal] = await owned.client`
        SELECT prompt_text::jsonb->'context' AS context, intent_canonical::jsonb->'brandScope' AS brand
        FROM planning_pilot_relay_operations WHERE workspace_id=${workspaceId} AND request_id=${acceptedData.request.id}`;
      expect(combinedOriginal.brand).toEqual({
        profileId: expect.any(String),
        revision: 1,
      });
      expect(combinedOriginal.context).toEqual([
        ...context,
        {
          kind: "brand",
          sourceId: combinedOriginal.brand.profileId,
          sourceVersion: "1",
          text: expect.any(String),
        },
      ]);
      expect(JSON.parse(combinedOriginal.context.at(-1).text).facts).toEqual({
        name: "Owned Brand",
        whatYouDo: "Publish writing examples",
      });
      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "false");
      const combinedReplay = await send(combined, combinedKey);
      expect((await combinedReplay.json()).data).toEqual({
        ...acceptedData,
        changed: false,
      });
      vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "true");
      const oldBrand = await send({
        ...selection,
        brandRef: { kind: "current", expectedKnowledgeRevision: 0 },
      });
      expect(oldBrand.status).toBe(202);
      expect((await oldBrand.json()).data.request).toMatchObject({
        state: "unavailable",
        error_code: "PILOT_CONTEXT_UNAVAILABLE",
      });
      expect(await usage()).toEqual([{ used: "0", held: "2" }]);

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
      session.db = null;
      vi.unstubAllGlobals();
      await connection.close();
      if (directory) await rm(directory, { recursive: true, force: true });
      await owned.close();
      vi.unstubAllEnvs();
    }
  },
  120_000,
);
