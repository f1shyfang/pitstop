import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

const dbHarness = vi.hoisted(() => ({ transaction: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: () => dbHarness }));

import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";
import { hashCreativeInput } from "../application/creative-service";
import {
  createDistributionMediaPort,
  DistributionMediaUnavailableError,
  DistributionReadDeniedError,
} from "./distribution-media";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const variantId = "22222222-2222-4222-8222-222222222222";
const mediaId = "33333333-3333-4333-8333-333333333333";
const jobId = "44444444-4444-4444-8444-444444444444";
const quoteId = "55555555-5555-4555-8555-555555555555";
const placementId = "66666666-6666-4666-8666-666666666666";
const annotationRevisionId = "88888888-8888-4888-8888-888888888888";
const actorId = "99999999-9999-4999-8999-999999999999";
const creativeId = "77777777-7777-4777-8777-777777777777";
const checksum = "a".repeat(64);
const inputSnapshot = { variantId, creativeId, annotationRevisionId };
const quoteInputSnapshot = {
  annotationRevisionId,
  creativeId: inputSnapshot.creativeId,
  variantId,
};
const approvalDigest = hashCreativeInput(inputSnapshot);

const media = {
  workspace_id: workspaceId,
  id: mediaId,
  version: 3,
  status: "ready",
  upload_state: "complete",
  quota_state: "committed",
  context: "generated_output",
  mime: "video/mp4",
  byte_size: 1024,
  checksum_sha256: checksum,
  storage_version: "s3-version-3",
  object_key: `private/${workspaceId}/${mediaId}`,
  width: 720,
  height: 1280,
  duration_ms: 4000,
};
const provenance = {
  workspace_id: workspaceId,
  variant_id: variantId,
  creative_id: creativeId,
  source_job_id: jobId,
  quote_id: quoteId,
  approval_digest: approvalDigest,
  execution_state: "output_verified",
  settlement_state: "captured",
  approved_at: new Date("2026-01-01T00:00:00Z"),
  consumed_by_job_id: jobId,
  input_snapshot: inputSnapshot,
  job_input_hash: approvalDigest,
  quote_input_snapshot: quoteInputSnapshot,
  result_manifest: {
    objects: [
      {
        assetId: mediaId,
        objectKey: media.object_key,
        objectVersion: media.storage_version,
        mime: "video/mp4",
        byteSize: media.byte_size,
        checksumSha256: checksum,
      },
    ],
  },
};

function fakeTx(responses: (sql: string) => unknown[]) {
  const dialect = new PgDialect();
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const execute = vi.fn(async (statement: SQL) => {
    const query = dialect.sqlToQuery(statement);
    statements.push(query);
    return responses(query.sql);
  });
  return { tx: { execute } as unknown as AppTx, statements, execute };
}

const userContext = (() => {
  const actor = {
    userId: actorId,
    clerkUserId: "clerk-user",
    sessionId: "session",
  } as Actor;
  return {
    kind: "user",
    actor,
    workspace: { workspaceId, actor, role: "owner" },
  } as PublishingOwnerContext;
})();

function deps(
  overrides: Partial<Parameters<typeof createDistributionMediaPort>[0]> = {},
) {
  return {
    storage: { readRangeImmutable: vi.fn() },
    resolveEvidence: async () => ({
      sourceRevision: 2,
      mandatoryDisclosures: ["Synthetic media"],
      disclosurePolicyRevision: 4,
    }),
    ...overrides,
  };
}

function provenanceTx() {
  return fakeTx((query) => {
    if (/FROM creative_media/.test(query)) return [media];
    if (/FROM creative_variants/.test(query)) return [provenance];
    if (/FROM creative_annotation_revisions/.test(query))
      return [
        {
          id: annotationRevisionId,
          revision: 2,
          caption: "Original quoted caption",
        },
      ];
    return [];
  });
}

const readyRequest = {
  creativeVersionId: variantId,
  assetId: mediaId,
  assetVersion: "3",
  requiredUsage: "publishing_video" as const,
};

describe("Publishing CreativePort media adapter", () => {
  it("loads exact media, variant, output, quote approval, and annotation provenance", async () => {
    const { tx, statements } = provenanceTx();
    const result = await createDistributionMediaPort(deps()).loadReadyVersion(
      tx,
      userContext,
      readyRequest,
    );
    expect(result).toMatchObject({
      workspaceId,
      creativeVersionId: variantId,
      mediaId,
      sha256: checksum,
      byteLength: 1024,
      contentType: "video/mp4",
      sourceRevision: 2,
      originalCaption: "Original quoted caption",
      mandatoryDisclosures: ["Synthetic media"],
      disclosurePolicyRevision: 4,
      executionApprovalId: quoteId,
      assetVersion: "3",
      immutableObjectVersion: "s3-version-3",
      provenance: {
        sourceId: jobId,
        sourceRevision: 2,
        approvalId: quoteId,
        approvalDigest,
      },
    });
    expect(
      statements.some((statement) =>
        /ORDER BY workspace_id ASC, id ASC\s+FOR UPDATE/i.test(statement.sql),
      ),
    ).toBe(true);
    expect(
      statements.some(
        (statement) =>
          /FOR SHARE OF c, v, m, j, q/i.test(statement.sql) &&
          /c.archived_at IS NULL/i.test(statement.sql),
      ),
    ).toBe(true);
    expect(
      statements.some((statement) =>
        /creative_annotation_revisions/.test(statement.sql),
      ),
    ).toBe(true);
  });

  it("fails closed when immutable annotation or disclosure evidence is missing", async () => {
    const { tx } = fakeTx((query) => {
      if (/FROM creative_media/.test(query)) return [media];
      if (/FROM creative_variants/.test(query)) return [provenance];
      if (/FROM creative_annotation_revisions/.test(query)) return [];
      return [];
    });
    await expect(
      createDistributionMediaPort(deps()).loadReadyVersion(
        tx,
        userContext,
        readyRequest,
      ),
    ).rejects.toBeInstanceOf(DistributionMediaUnavailableError);

    const resolver = vi.fn(async () => null);
    const fixture = provenanceTx();
    await expect(
      createDistributionMediaPort(
        deps({ resolveEvidence: resolver }),
      ).loadReadyVersion(fixture.tx, userContext, readyRequest),
    ).rejects.toBeInstanceOf(DistributionMediaUnavailableError);
    expect(resolver).toHaveBeenCalledWith(
      fixture.tx,
      expect.objectContaining({
        sourceJobId: jobId,
        executionApprovalId: quoteId,
        annotationRevisionId,
        sourceRevision: 2,
      }),
    );
  });

  it("requires canonical job and quote snapshots to match their lowercase persisted hashes", async () => {
    const changedJobSnapshot = { ...inputSnapshot, extra: "different" };
    const changedQuoteSnapshot = { ...quoteInputSnapshot, extra: "different" };
    const cases = [
      {
        ...provenance,
        input_snapshot: changedJobSnapshot,
        job_input_hash: hashCreativeInput(changedJobSnapshot),
      },
      {
        ...provenance,
        input_snapshot: changedJobSnapshot,
      },
      {
        ...provenance,
        quote_input_snapshot: changedQuoteSnapshot,
      },
      { ...provenance, input_snapshot: null },
      { ...provenance, quote_input_snapshot: [] },
      { ...provenance, job_input_hash: approvalDigest.toUpperCase() },
    ];

    for (const proof of cases) {
      const { tx } = fakeTx((query) => {
        if (/FROM creative_media/.test(query)) return [media];
        if (/FROM creative_variants/.test(query)) return [proof];
        if (/FROM creative_annotation_revisions/.test(query))
          return [{ id: annotationRevisionId, revision: 2 }];
        return [];
      });
      await expect(
        createDistributionMediaPort(deps()).loadReadyVersion(
          tx,
          userContext,
          readyRequest,
        ),
      ).rejects.toBeInstanceOf(DistributionMediaUnavailableError);
    }
  });

  it("does not create retention for a valid but differently hashed job snapshot", async () => {
    const changedJobSnapshot = {
      ...inputSnapshot,
      generationOption: "different",
    };
    const incoherent = {
      ...provenance,
      input_snapshot: changedJobSnapshot,
      job_input_hash: hashCreativeInput(changedJobSnapshot),
    };
    const { tx, statements } = fakeTx((query) => {
      if (/FROM publishing_placement_snapshots/.test(query))
        return [
          {
            creative_version_id: variantId,
            media_id: mediaId,
            media_sha256: checksum,
            media_bytes: 1024,
            media_content_type: "video/mp4",
            source_revision: 2,
            snapshot_digest: "c".repeat(64),
          },
        ];
      if (/FROM creative_media/.test(query)) return [media];
      if (/FROM creative_variants/.test(query)) return [incoherent];
      return [];
    });

    await expect(
      createDistributionMediaPort(deps()).retain(tx, userContext, {
        placementId,
        revision: 5,
        assetId: mediaId,
        assetVersion: "3",
      }),
    ).rejects.toBeInstanceOf(DistributionMediaUnavailableError);
    expect(
      statements.some((statement) =>
        /INSERT INTO creative_distribution_retentions/.test(statement.sql),
      ),
    ).toBe(false);
  });

  it("retains an exact snapshot revision in the same AppTx as the media lock", async () => {
    const retained = {
      workspace_id: workspaceId,
      placement_id: placementId,
      placement_revision: 5,
      media_id: mediaId,
      creative_version_id: variantId,
      media_version: 3,
      source_job_id: jobId,
      execution_approval_id: quoteId,
      source_revision: 2,
      disclosure_policy_revision: 4,
      mandatory_disclosures: ["Synthetic media"],
      object_key: media.object_key,
      object_version: media.storage_version,
      checksum_sha256: checksum,
      byte_size: 1024,
      content_type: "video/mp4",
      released_at: null,
    };
    const { tx, statements } = fakeTx((query) => {
      if (/FROM creative_media/.test(query)) return [media];
      if (/FROM creative_variants/.test(query)) return [provenance];
      if (/FROM creative_annotation_revisions/.test(query))
        return [{ id: annotationRevisionId, revision: 2 }];
      if (/FROM publishing_placement_snapshots/.test(query))
        return [
          {
            creative_version_id: variantId,
            media_id: mediaId,
            media_sha256: checksum,
            media_bytes: 1024,
            media_content_type: "video/mp4",
            source_revision: 2,
            snapshot_digest: "c".repeat(64),
          },
        ];
      if (/FROM creative_distribution_retentions/.test(query))
        return [retained];
      return [];
    });
    await createDistributionMediaPort(deps()).retain(tx, userContext, {
      placementId,
      revision: 5,
      assetId: mediaId,
      assetVersion: "3",
    });
    const mediaLock = statements.findIndex((statement) =>
      /FROM creative_media/.test(statement.sql),
    );
    const insert = statements.findIndex((statement) =>
      /INSERT INTO creative_distribution_retentions/.test(statement.sql),
    );
    expect(statements[mediaLock]?.sql).toMatch(/FOR UPDATE/i);
    expect(insert).toBeGreaterThan(mediaLock);
    expect(statements[insert]?.params).toContain(5);
    expect(statements[insert]?.params).toContain(checksum);
  });

  it("requires a genuine active service effect and exact retained version before bounded private range reads", async () => {
    const capToken = process.env.INTERNAL_JOB_TOKEN;
    const capScopes = process.env.INTERNAL_JOB_SCOPES;
    process.env.INTERNAL_JOB_TOKEN =
      "test-only-token-with-at-least-32-characters";
    process.env.INTERNAL_JOB_SCOPES = "publishing.jobs.run";
    const capability = serviceCapabilityForCli("publishing.jobs.run");
    const serviceContext = {
      kind: "service",
      capability,
      workspace: {
        workspaceId,
        initiatorUserId: actorId,
        role: "owner",
        service: capability,
      },
      persistedJob: { jobId, fence: 4 },
    } as PublishingOwnerContext;
    const activeRetention = {
      workspace_id: workspaceId,
      placement_id: placementId,
      placement_revision: 5,
      media_id: mediaId,
      creative_version_id: variantId,
      current_creative_id: creativeId,
      media_version: 3,
      source_job_id: jobId,
      execution_approval_id: quoteId,
      source_revision: 2,
      disclosure_policy_revision: 4,
      mandatory_disclosures: ["Synthetic media"],
      object_key: media.object_key,
      object_version: media.storage_version,
      checksum_sha256: checksum,
      byte_size: 1024,
      content_type: "video/mp4",
      media_status: "ready",
      media_upload_state: "complete",
      media_quota_state: "committed",
      current_media_version: 3,
      current_source_job_id: jobId,
      job_quote_id: quoteId,
      job_execution_state: "output_verified",
      job_settlement_state: "captured",
      quote_approved_at: new Date("2026-01-01T00:00:00Z"),
      quote_consumed_by_job_id: jobId,
      approval_digest: approvalDigest,
      job_input_snapshot: { ...inputSnapshot } as Record<string, unknown>,
      job_input_hash: approvalDigest,
      quote_input_snapshot: quoteInputSnapshot,
      annotation_revision: 2,
      effect_placement_id: placementId,
      effect_fence: 4,
      placement_snapshot_digest: "c".repeat(64),
      placement_approved_digest: "c".repeat(64),
      review_approved_digest: "c".repeat(64),
    };
    const storageRead = vi.fn(async () => ({
      bytes: new Uint8Array(512),
      start: 0,
      endInclusive: 511,
      totalBytes: 1024,
      objectVersion: media.storage_version,
      checksumSha256: checksum,
    }));
    const { tx: readTx } = fakeTx((query) =>
      /FROM creative_distribution_retentions/.test(query)
        ? [activeRetention]
        : [],
    );
    dbHarness.transaction.mockImplementation(
      async (callback: (tx: AppTx) => Promise<unknown>) => callback(readTx),
    );
    try {
      const reader = createDistributionMediaPort(
        deps({ storage: { readRangeImmutable: storageRead } }),
      );
      await expect(
        reader.openMediaRange(userContext, {
          assetId: mediaId,
          assetVersion: "3",
          start: 0,
          endExclusive: 512,
        }),
      ).rejects.toBeInstanceOf(DistributionReadDeniedError);
      await expect(
        reader.openMediaRange(serviceContext, {
          assetId: mediaId,
          assetVersion: "3",
          start: 0,
          endExclusive: 8 * 1024 * 1024 + 1,
        }),
      ).rejects.toBeInstanceOf(DistributionReadDeniedError);
      const result = await reader.openMediaRange(serviceContext, {
        assetId: mediaId,
        assetVersion: "3",
        start: 0,
        endExclusive: 512,
      });
      expect(result).toMatchObject({
        totalBytes: 1024,
        checksumSha256: checksum,
        contentType: "video/mp4",
      });
      expect(result.bytes).toHaveLength(512);
      expect(storageRead).toHaveBeenCalledWith(
        expect.objectContaining({
          objectKey: media.object_key,
          objectVersion: media.storage_version,
          expectedChecksumSha256: checksum,
          start: 0,
          endExclusive: 512,
          maxBytes: 8 * 1024 * 1024,
        }),
      );
      const reboundIdentity = {
        ...inputSnapshot,
        variantId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        creativeId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      };
      const reboundHash = hashCreativeInput(reboundIdentity);
      activeRetention.job_input_snapshot = reboundIdentity;
      activeRetention.quote_input_snapshot = reboundIdentity;
      activeRetention.job_input_hash = reboundHash;
      activeRetention.approval_digest = reboundHash;
      await expect(
        reader.openMediaRange(serviceContext, {
          assetId: mediaId,
          assetVersion: "3",
          start: 0,
          endExclusive: 512,
        }),
      ).rejects.toBeInstanceOf(DistributionReadDeniedError);
      expect(storageRead).toHaveBeenCalledTimes(1);

      activeRetention.job_input_snapshot = {
        ...inputSnapshot,
        changedAfterRetention: true,
      };
      activeRetention.quote_input_snapshot = quoteInputSnapshot;
      activeRetention.job_input_hash = approvalDigest;
      activeRetention.approval_digest = approvalDigest;
      await expect(
        reader.openMediaRange(serviceContext, {
          assetId: mediaId,
          assetVersion: "3",
          start: 0,
          endExclusive: 512,
        }),
      ).rejects.toBeInstanceOf(DistributionReadDeniedError);
      expect(storageRead).toHaveBeenCalledTimes(1);
    } finally {
      if (capToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = capToken;
      if (capScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = capScopes;
      dbHarness.transaction.mockReset();
    }
  });
});

it("resolves exact selected annotation while retaining original generation proof", async () => {
  const revisionId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const selectedAnnotationId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const revision = {
    id: revisionId,
    workspace_id: workspaceId,
    protocol: "creative_generated_content_v1",
    provenance_tag: "generated",
    creative_version_id: variantId,
    media_id: mediaId,
    media_version: 3,
    annotation_revision_id: selectedAnnotationId,
    annotation_revision: 3,
    caption: "New distribution caption",
    source_job_id: jobId,
    execution_approval_id: quoteId,
    original_annotation_revision_id: annotationRevisionId,
    original_source_revision: 2,
    original_approval_digest: approvalDigest,
    object_key: media.object_key,
    object_version: media.storage_version,
    checksum_sha256: checksum,
    byte_size: 1024,
    content_type: "video/mp4",
    mandatory_facts: { generated: true, syntheticMedia: true },
    mandatory_disclosures: ["synthetic_media"],
    policy_revision: 1,
    content_digest: "c".repeat(64),
  };
  let changed = false;
  let annotationRead = 0;
  const { tx } = fakeTx((query) => {
    if (/FROM creative_media/.test(query)) return [media];
    if (/FROM creative_variants/.test(query)) return [provenance];
    if (/FROM creative_distribution_content_revisions/.test(query))
      return [revision];
    if (/FROM creative_annotation_revisions/.test(query)) {
      annotationRead++;
      return annotationRead % 2 === 1
        ? [
            {
              id: annotationRevisionId,
              revision: 2,
              caption: "Original quoted caption",
            },
          ]
        : [
            {
              id: selectedAnnotationId,
              revision: 3,
              caption: changed ? "Forged caption" : revision.caption,
            },
          ];
    }
    return [];
  });
  const port = createDistributionMediaPort(
    deps({
      resolveEvidence: async () => ({
        sourceRevision: 2,
        mandatoryDisclosures: ["synthetic_media"],
        disclosurePolicyRevision: 1,
      }),
    }),
  );
  const request = { ...readyRequest, distributionRevisionId: revisionId };
  expect(await port.loadReadyVersion(tx, userContext, request)).toMatchObject({
    originalCaption: "Original quoted caption",
    sourceRevision: 2,
    distributionRevision: {
      id: revisionId,
      annotationRevisionId: selectedAnnotationId,
      caption: revision.caption,
    },
  });
  changed = true;
  await expect(
    port.loadReadyVersion(tx, userContext, request),
  ).rejects.toBeInstanceOf(DistributionMediaUnavailableError);
});
