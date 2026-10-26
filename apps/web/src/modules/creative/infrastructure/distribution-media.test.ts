import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";

const dbHarness = vi.hoisted(() => ({ transaction: vi.fn() }));
const serviceHarness = vi.hoisted(() => ({
  withServiceWorkspaceMutation: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: () => dbHarness }));
vi.mock("@/lib/jobs/service", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/jobs/service")>();
  return {
    ...actual,
    withServiceWorkspaceMutation: (...args: unknown[]) =>
      serviceHarness.withServiceWorkspaceMutation(...args),
  };
});

import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import type { PublishingOwnerContext } from "@/modules/publishing/application/ports";
import type { PrivateObjectStoragePort } from "../application/media-service";
import { DistributionPolicyConfigurationError } from "./distribution-policy";
import {
  createAdvertisingMetaReadyImageReaderFromEnvironment,
  createDistributionMediaPort,
  createPublishingDistributionMediaPortFromEnvironment,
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
const checksum = "a".repeat(64);
const approvalDigest = "b".repeat(64);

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
const creativeId = "77777777-7777-4777-8777-777777777777";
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
  input_snapshot: { variantId, creativeId, annotationRevisionId },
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
    resolveEvidence: vi.fn(async () => ({
      sourceRevision: 2,
      mandatoryDisclosures: ["Synthetic media"],
      disclosurePolicyRevision: 4,
      policyApprovalReference: "creative-review:2026-10",
    })),
    ...overrides,
  };
}

function provenanceTx() {
  return fakeTx((query) => {
    if (/FROM creative_media/.test(query)) return [media];
    if (/FROM creative_variants/.test(query)) return [provenance];
    if (/FROM creative_annotation_revisions/.test(query))
      return [{ id: annotationRevisionId, revision: 2 }];
    return [];
  });
}

function persistedPolicyTx() {
  const snapshot = {
    ...provenance.input_snapshot,
    operation: "video",
    formatKey: "ai",
    modeKey: "ai:video",
  };
  const policyFacts = {
    variant_id: variantId,
    creative_id: creativeId,
    media_source_job_id: jobId,
    source_job_id: jobId,
    job_operation: "video",
    job_execution_state: "output_verified",
    job_settlement_state: "captured",
    job_input_hash: approvalDigest,
    job_input_snapshot: snapshot,
    quote_id: quoteId,
    quote_input_hash: approvalDigest,
    quote_approved_at: new Date("2026-01-01T00:00:00Z"),
    quote_consumed_by_job_id: jobId,
    annotation_revision_id: annotationRevisionId,
    annotation_revision: 2,
  };
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const dialect = new PgDialect();
  const execute = vi.fn(async (statement: SQL) => {
    const query = dialect.sqlToQuery(statement);
    statements.push(query);
    if (/AS quote_input_hash/gi.test(query.sql)) return [policyFacts];
    if (/FROM creative_media/.test(query.sql)) return [media];
    if (/FROM creative_variants/.test(query.sql))
      return [{ ...provenance, input_snapshot: snapshot }];
    if (/FROM creative_annotation_revisions/.test(query.sql))
      return [{ id: annotationRevisionId, revision: 2 }];
    return [];
  });
  return { tx: { execute } as unknown as AppTx, statements, execute };
}

const approvedPolicyConfiguration = JSON.stringify({
  version: 1,
  approvalReference: "creative-review:2026-10",
  revision: 4,
  rules: [
    {
      operation: "video",
      formatKey: "ai",
      modeKey: "ai:video",
      mandatoryDisclosures: ["Synthetic media"],
    },
  ],
});

const readyRequest = {
  creativeVersionId: variantId,
  assetId: mediaId,
  assetVersion: "3",
  requiredUsage: "publishing_video" as const,
};

describe("Publishing CreativePort media adapter", () => {
  it("builds the Advertising image reader with the configured immutable storage adapter", () => {
    const storage = {
      readImmutable: vi.fn(),
      readRangeImmutable: vi.fn(),
    } as unknown as PrivateObjectStoragePort;
    const reader = createAdvertisingMetaReadyImageReaderFromEnvironment(storage);
    expect(typeof reader.readReadyImage).toBe("function");
  });

  it("binds production policy to immutable job, quote, variant, and annotation evidence", async () => {
    const storage = {
      readImmutable: vi.fn(),
      readRangeImmutable: vi.fn(),
    } as unknown as PrivateObjectStoragePort;
    expect(
      () =>
        createPublishingDistributionMediaPortFromEnvironment({
          storage,
          approvedPolicyConfiguration: "",
        }),
    ).toThrow(DistributionPolicyConfigurationError);

    const adapter = createPublishingDistributionMediaPortFromEnvironment({
      storage,
      approvedPolicyConfiguration,
    });
    const { tx, statements } = persistedPolicyTx();
    const result = await adapter.loadReadyVersion(tx, userContext, readyRequest);
    expect(result).toMatchObject({
      mandatoryDisclosures: ["Synthetic media"],
      disclosurePolicyRevision: 4,
      executionApprovalId: quoteId,
      provenance: { approvalId: quoteId, sourceId: jobId },
    });
    const evidenceQuery = statements.find((statement) =>
      /AS quote_input_hash/gi.test(statement.sql),
    );
    expect(evidenceQuery?.sql).toMatch(/FOR SHARE OF v, m, j, q, a/i);
    expect(evidenceQuery?.params).toContain(annotationRevisionId);
    expect(evidenceQuery?.params).toContain(jobId);
    expect(evidenceQuery?.params).toContain(quoteId);
  });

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
      statements.some((statement) =>
        /FOR SHARE OF v, m, j, q/i.test(statement.sql),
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
            disclosures: ["Synthetic media"],
            disclosure_policy_revision: 4,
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
      annotation_revision: 2,
      annotation_revision_id: annotationRevisionId,
      job_input_snapshot: {
        variantId,
        creativeId,
        annotationRevisionId,
        operation: "video",
        formatKey: "ai",
        modeKey: "ai:video",
      },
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
    serviceHarness.withServiceWorkspaceMutation.mockImplementation(
      async (
        capabilityInput: unknown,
        job: { workspaceId: string; initiatorUserId: string },
        required: string,
        run: (tx: AppTx) => Promise<unknown>,
      ) => {
        expect(capabilityInput).toBe(capability);
        expect(job).toEqual({ workspaceId, initiatorUserId: actorId });
        expect(required).toBe("member");
        return run(readTx.tx);
      },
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
      expect(storageRead).toHaveBeenCalledTimes(1);
      const changedPolicy = deps({
        storage: { readRangeImmutable: storageRead },
        resolveEvidence: vi.fn(async () => ({
          sourceRevision: 2,
          mandatoryDisclosures: ["Synthetic media"],
          disclosurePolicyRevision: 5,
          policyApprovalReference: "creative-review:2026-11",
        })),
      });
      const revokedPolicyReader = createDistributionMediaPort(changedPolicy);
      await expect(
        revokedPolicyReader.openMediaRange(serviceContext, {
          assetId: mediaId,
          assetVersion: "3",
          start: 0,
          endExclusive: 512,
        }),
      ).rejects.toBeInstanceOf(DistributionReadDeniedError);
      expect(storageRead).toHaveBeenCalledTimes(1);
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
    } finally {
      if (capToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = capToken;
      if (capScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = capScopes;
      serviceHarness.withServiceWorkspaceMutation.mockReset();
      dbHarness.transaction.mockReset();
    }
  });
});
