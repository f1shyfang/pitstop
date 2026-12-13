import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import {
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/domain/pilot-policy";
import { resolveCustomSourceAttachmentEvidence } from "./custom-source-attachment-evidence";
import { creativeStorageBindingHash } from "./media/pilot-storage-evidence";

const workspaceId = "00000000-0000-4000-8000-000000000001";
const mediaId = "00000000-0000-4000-8000-000000000002";
const uploaderId = "00000000-0000-4000-8000-000000000003";
const input = { workspaceId, mediaId, version: 3, kind: "image" as const };

// Unit-level controlled SQL observations, not a fabricated ledger integration.
// The function must preserve the producer's original uploader; no actor is input.
function fixture(
  overrides: {
    grant?: Record<string, unknown> | null;
    usage?: Record<string, unknown>;
    source?: Record<string, unknown> | null;
    allocation?: Record<string, unknown> | null;
    ready?: Record<string, unknown> | null;
  } = {},
) {
  const source = {
    id: mediaId,
    workspace_id: workspaceId,
    created_by: uploaderId,
    version: 3,
    context: "custom",
    status: "ready",
    upload_state: "complete",
    quota_state: "committed",
    quota_ledger_family: "pilot",
    source_job_id: null,
    declared_bytes: "100",
    byte_size: "100",
    object_key: `creative/private/${workspaceId}/uploads/${mediaId}`,
    storage_version: "source-version-3",
    checksum_sha256: "a".repeat(64),
    reservation_id: "original-upload-reservation",
    derived: false,
    ...overrides.source,
  };
  const allocation = {
    id: "allocation",
    reservation_id: source.reservation_id,
    state: "used",
    quantity: "100",
    storage_effect_id: "capture",
    actor_id: uploaderId,
    binding_hash: creativeStorageBindingHash({
      workspaceId,
      mediaId,
      actorId: uploaderId,
      declaredBytes: "100",
      objectKey: source.object_key,
    }),
    kind: "capture",
    object_version: "source-version-3",
    checksum_sha256: "a".repeat(64),
    ...overrides.allocation,
  };
  const ready = {
    id: mediaId,
    version: 3,
    context: "custom",
    mime: "image/png",
    byte_size: "100",
    checksum_sha256: "a".repeat(64),
    object_key: source.object_key,
    storage_version: "source-version-3",
    width: 16,
    height: 16,
    duration_ms: null,
    ...overrides.ready,
  };
  const responses = [
    overrides.grant === null
      ? []
      : [
          {
            id: "grant",
            state: "active",
            revoked_at: null,
            policy_hash: PILOT_POLICY_HASH,
            policy_version: PILOT_POLICY_VERSION,
            ...overrides.grant,
          },
        ],
    [
      {
        meter: "storage.bytes",
        meter_limit: "1073741824",
        totals_state: "verified",
        ...overrides.usage,
      },
    ],
    overrides.source === null ? [] : [source],
    overrides.allocation === null ? [] : [allocation],
    overrides.ready === null ? [] : [ready],
  ];
  const queries: { sql: string; params: unknown[] }[] = [];
  const execute = vi.fn(async (query: SQL) => {
    queries.push(new PgDialect().sqlToQuery(query));
    return responses[queries.length - 1];
  });
  return { tx: { execute } as unknown as AppTx, execute, queries };
}

describe("direct Custom source attachment authority", () => {
  it("returns frozen exact source and original occupancy without an actor substitution or write", async () => {
    const f = fixture();
    const result = await resolveCustomSourceAttachmentEvidence(f.tx, input);
    expect(result).toMatchObject({
      mediaId,
      workspaceId,
      version: 3,
      kind: "image",
      sourceUploaderId: uploaderId,
      reservationId: "original-upload-reservation",
      bytes: 100,
      objectVersion: "source-version-3",
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(f.queries).toHaveLength(5);
    expect(f.queries.map((q) => q.sql).join("\n")).not.toMatch(
      /\b(INSERT|UPDATE|DELETE)\b/i,
    );
    expect(f.queries[0]?.sql).toContain("billing_pilot_grants");
    expect(f.queries[1]?.sql).toContain("ORDER BY meter FOR SHARE");
    expect(f.queries[2]?.sql).toContain("FOR SHARE OF m");
    expect(f.queries[3]?.sql).toContain("FOR SHARE OF a,g,e");
    expect(f.queries[2]?.sql).toContain("p.output_media_id=m.id");
    expect(f.queries[2]?.sql).not.toContain("p.state=");
    expect(f.queries[2]?.params).toEqual([workspaceId, mediaId, 3]);
  });
  it("accepts measured video under the existing ready-media duration policy", async () => {
    const f = fixture({ ready: { mime: "video/mp4", duration_ms: 600000 } });
    expect(
      await resolveCustomSourceAttachmentEvidence(f.tx, {
        ...input,
        kind: "video",
      }),
    ).toMatchObject({ kind: "video", durationMs: 600000 });
  });
  it.each([
    { grant: null },
    { grant: { state: "revoked" } },
    { grant: { revoked_at: new Date() } },
    { grant: { policy_hash: "wrong" } },
    { usage: { totals_state: "unverified" } },
    { source: null },
    { source: { workspace_id: uploaderId } },
    { source: { version: 4 } },
    { source: { context: "generated_output" } },
    { source: { source_job_id: mediaId } },
    { source: { derived: true } },
    { source: { quota_ledger_family: "generated" } },
    { source: { quota_ledger_family: "legacy" } },
    { source: { status: "archived" } },
    { source: { upload_state: "quota_commit_pending" } },
    { source: { quota_state: "reserved" } },
    { source: { reservation_id: null } },
    { source: { byte_size: "99" } },
    { source: { storage_version: null } },
    { source: { object_key: "caller/private/key" } },
    { allocation: null },
    { allocation: { state: "held" } },
    { allocation: { kind: "release_used" } },
    { allocation: { actor_id: mediaId } },
    { allocation: { binding_hash: "a".repeat(64) } },
    { allocation: { reservation_id: "other" } },
    { allocation: { object_version: "other" } },
    { allocation: { checksum_sha256: "b".repeat(64) } },
    { ready: null },
    { ready: { mime: "video/mp4", duration_ms: 1000 } },
    { ready: { width: 0 } },
    { ready: { checksum_sha256: "b".repeat(64) } },
  ])(
    "denies unavailable or inconsistent persisted evidence %#",
    async (overrides) => {
      const f = fixture(overrides);
      expect(
        await resolveCustomSourceAttachmentEvidence(f.tx, input),
      ).toBeNull();
    },
  );
  it("rejects invalid locators before issuing SQL", async () => {
    const f = fixture();
    expect(
      await resolveCustomSourceAttachmentEvidence(f.tx, {
        ...input,
        mediaId: "bad'",
      }),
    ).toBeNull();
    expect(f.execute).not.toHaveBeenCalled();
  });
});
