import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { deriveStableMediaUploadId } from "../application/media-service";
import { createBrandReferenceImageMaterializer } from "./brand-reference-image-materializer";
import type { CreativeSql } from "./postgres-creative-repository";
import {
  MAX_BRAND_REFERENCE_IMAGE_BYTES,
  PINNED_BRAND_REFERENCE_MODEL_KEY,
  PINNED_BRAND_REFERENCE_MODEL_VERSION,
} from "./providers/brand-image-reference";
import {
  OPENAI_BRAND_IMAGE_MODEL_KEY,
  OPENAI_BRAND_IMAGE_MODEL_VERSION,
} from "./providers/openai-brand-image-reference";
import { ReplicateGenerationProvider } from "./providers/replicate-provider";

vi.mock("server-only", () => ({}));
const jobId = "9b800000-0000-4000-8000-000000000001";
const workspaceId = "9b800000-0000-4000-8000-000000000002";
const actorId = "9b800000-0000-4000-8000-000000000003";
const assetId = "9b800000-0000-4000-8000-000000000004";
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aE2kAAAAASUVORK5CYII=",
  "base64",
);
function fixture(
  model = PINNED_BRAND_REFERENCE_MODEL_KEY,
  capabilityVersion = PINNED_BRAND_REFERENCE_MODEL_VERSION,
) {
  const snapshot = {
    model,
    modeKey: "ai:image",
    references: {
      media: [],
      sets: [],
      brand: {
        schemaVersion: 2,
        workspaceId,
        timezone: "UTC",
        contentHash: "b".repeat(64),
        promotion: null,
        media: {
          completeness: "complete",
          assets: [
            {
              assetId,
              version: "2",
              mimeType: "image/png",
              measuredBytes: png.length,
            },
          ],
        },
      },
    },
  };
  const row = {
    version: 2,
    mime: "image/png",
    byte_size: png.length,
    checksum_sha256: createHash("sha256").update(png).digest("hex"),
    object_key: "private/server-only/source",
    storage_version: "immutable-v2",
    width: 1,
    height: 1,
  };
  const state = { member: true, ready: true, live: true, job: true };
  const query = vi.fn(async (statement: string) => {
    if (statement.includes("FROM creative_media"))
      return state.ready ? [row] : [];
    if (statement.includes(" AS live")) return [{ live: state.live }];
    if (statement.includes("input_snapshot"))
      return state.job
        ? [
            {
              workspace_id: workspaceId,
              actor_id: actorId,
              input_hash: "a".repeat(64),
              input_snapshot: snapshot,
              operation: "image",
              capability_version: capabilityVersion,
            },
          ]
        : [];
    return [{ workspace_id: workspaceId, actor_id: actorId }];
  });
  const withServiceWorkspace = vi.fn(
    async (
      workspace: string,
      actor: string,
      run: (tx: unknown) => Promise<unknown>,
    ) => {
      expect([workspace, actor]).toEqual([workspaceId, actorId]);
      if (!state.member) throw new Error("membership revoked");
      return run({ unsafe: query });
    },
  );
  const sql = { unsafe: query, withServiceWorkspace } as unknown as CreativeSql;
  const readImmutable = vi.fn(async () => new Uint8Array(png));
  const inspect = vi.fn(async () => ({
    kind: "image" as const,
    mime: "image/png" as const,
    width: 1,
    height: 1,
  }));
  vi.stubEnv(
    "INTERNAL_JOB_TOKEN",
    "brand-reference-test-token-more-than-32-chars",
  );
  vi.stubEnv("INTERNAL_JOB_SCOPES", "creative.jobs.run");
  const command = {
    jobId,
    leaseToken: "exact-current-lease",
    capability: serviceCapabilityForCli("creative.jobs.run"),
  };
  const materializer = createBrandReferenceImageMaterializer({
    sql,
    storage: { readImmutable },
    probe: { inspect },
  });
  return {
    snapshot,
    row,
    state,
    query,
    withServiceWorkspace,
    readImmutable,
    inspect,
    command,
    materializer,
  };
}
afterEach(() => vi.unstubAllEnvs());
describe("worker-only captured Brand image materialization", () => {
  it("materializes an authorized captured image for the exact OpenAI contract", async () => {
    const f = fixture(
      OPENAI_BRAND_IMAGE_MODEL_KEY,
      OPENAI_BRAND_IMAGE_MODEL_VERSION,
    );
    expect(
      f.materializer.canPrepare({
        workspaceId,
        operation: "image",
        model: OPENAI_BRAND_IMAGE_MODEL_KEY,
        modeKey: "ai:image",
        capabilityVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
        sources: f.snapshot.references,
      }),
    ).toBe(true);
    await expect(f.materializer.materialize(f.command)).resolves.toMatchObject({
      referenceImage: { assetId, version: "2", mime: "image/png" },
    });
    expect(f.readImmutable).toHaveBeenCalledOnce();
  });

  it("rejects a changed OpenAI contract before reading private bytes", async () => {
    const f = fixture(OPENAI_BRAND_IMAGE_MODEL_KEY, "unreviewed-contract");
    await expect(f.materializer.materialize(f.command)).rejects.toThrow();
    expect(f.readImmutable).not.toHaveBeenCalled();
  });

  it("materializes the version-8 asset IDs produced by idempotent uploads", async () => {
    const f = fixture();
    const uploadedId = deriveStableMediaUploadId(workspaceId, actorId, assetId);
    f.snapshot.references.brand.media.assets[0].assetId = uploadedId;
    expect(
      f.materializer.canPrepare({
        workspaceId,
        operation: "image",
        model: PINNED_BRAND_REFERENCE_MODEL_KEY,
        modeKey: "ai:image",
        capabilityVersion: PINNED_BRAND_REFERENCE_MODEL_VERSION,
        sources: f.snapshot.references,
      }),
    ).toBe(true);
    await expect(f.materializer.materialize(f.command)).resolves.toMatchObject({
      referenceImage: { assetId: uploadedId, version: "2" },
    });
    expect(f.readImmutable).toHaveBeenCalledOnce();
  });
  it("passes the actual materialized asset version through the pinned provider mapping", async () => {
    const f = fixture();
    const materialized = await f.materializer.materialize(f.command);
    const transport = vi.fn<typeof fetch>(
      async () =>
        new Response(
          JSON.stringify({ id: "prediction-reference-1", status: "starting" }),
          { headers: { "content-type": "application/json" } },
        ),
    );
    const provider = new ReplicateGenerationProvider({
      apiToken: "controlled-test-token",
      manualUncertaintyReconciliation: true,
      models: [
        {
          key: PINNED_BRAND_REFERENCE_MODEL_KEY,
          version: PINNED_BRAND_REFERENCE_MODEL_VERSION,
          operation: "image",
          allowBrandReference: true,
        },
      ],
      fetch: transport,
    });
    await expect(
      provider.submit({
        operation: "image",
        model: PINNED_BRAND_REFERENCE_MODEL_KEY,
        clientReference: jobId,
        prompt: "Use the approved product reference.",
        brandReferenceImage: materialized.referenceImage,
      }),
    ).resolves.toMatchObject({ status: "accepted" });
    const body = JSON.parse(String(transport.mock.calls[0]?.[1]?.body));
    expect(body.version).toBe(PINNED_BRAND_REFERENCE_MODEL_VERSION);
    expect(body.input.input_image).toBe(materialized.referenceImage.dataUri);
    expect(f.snapshot.references.brand.media.assets[0]?.version).toBe("2");
  });
  it("reads exact private bytes outside locks and rechecks scope and lease before returning transient input", async () => {
    const f = fixture(),
      prior = structuredClone(f.snapshot);
    const result = await f.materializer.materialize(f.command);
    expect(f.withServiceWorkspace).toHaveBeenCalledTimes(2);
    expect(f.readImmutable).toHaveBeenCalledExactlyOnceWith({
      workspaceId,
      objectKey: f.row.object_key,
      objectVersion: "immutable-v2",
      maxBytes: MAX_BRAND_REFERENCE_IMAGE_BYTES,
    });
    expect(result).toEqual({
      referenceImage: {
        assetId,
        version: "2",
        mime: "image/png",
        dataUri: `data:image/png;base64,${png.toString("base64")}`,
      },
      brandContentHash: "b".repeat(64),
    });
    expect(JSON.stringify(result)).not.toContain("server-only");
    expect(f.snapshot).toEqual(prior);
  });
  it("rejects forged worker authority before any source read", async () => {
    const f = fixture();
    await expect(
      f.materializer.materialize({
        ...f.command,
        capability: {
          purpose: "creative.jobs.run",
        } as typeof f.command.capability,
      }),
    ).rejects.toThrow();
    expect(f.query).not.toHaveBeenCalled();
  });
  it("rejects foreign captured workspace without fetching bytes", async () => {
    const f = fixture();
    f.snapshot.references.brand.workspaceId =
      "9b800000-0000-4000-8000-000000000099";
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
    expect(f.readImmutable).not.toHaveBeenCalled();
  });
  it("rejects incomplete or multiple captured assets instead of truncating them", async () => {
    const f = fixture();
    f.snapshot.references.brand.media.assets.push({
      ...f.snapshot.references.brand.media.assets[0],
      assetId: "9b800000-0000-4000-8000-000000000099",
    });
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
    expect(f.readImmutable).not.toHaveBeenCalled();
    f.snapshot.references.brand.media.assets.pop();
    f.snapshot.references.brand.media.completeness = "unavailable";
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
    expect(f.readImmutable).not.toHaveBeenCalled();
  });
  it("rejects an oversized captured asset before private storage access", async () => {
    const f = fixture();
    f.snapshot.references.brand.media.assets[0].measuredBytes =
      MAX_BRAND_REFERENCE_IMAGE_BYTES + 1;
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
    expect(f.readImmutable).not.toHaveBeenCalled();
  });
  it("rejects lost membership while reading private storage", async () => {
    const f = fixture();
    f.readImmutable.mockImplementation(async () => {
      f.state.member = false;
      return new Uint8Array(png);
    });
    await expect(f.materializer.materialize(f.command)).rejects.toThrow();
    expect(f.withServiceWorkspace).toHaveBeenCalledTimes(2);
  });
  it("rejects a revoked or changed asset after reading its bytes", async () => {
    const f = fixture();
    f.readImmutable.mockImplementation(async () => {
      f.state.ready = false;
      return new Uint8Array(png);
    });
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
  });
  it("rechecks current lease after lock acquisition and again after external work", async () => {
    const f = fixture();
    f.readImmutable.mockImplementation(async () => {
      f.state.live = false;
      return new Uint8Array(png);
    });
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
    const beforeRead = fixture();
    beforeRead.state.live = false;
    await expect(
      beforeRead.materializer.materialize(beforeRead.command),
    ).rejects.toThrow("unavailable");
    expect(beforeRead.readImmutable).not.toHaveBeenCalled();
  });
  it("checks actual immutable bytes against the persisted checksum", async () => {
    const f = fixture();
    f.readImmutable.mockResolvedValue(new Uint8Array(png.length));
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
    expect(f.inspect).not.toHaveBeenCalled();
  });
  it("rejects decoder measurements that disagree with stored readiness", async () => {
    const f = fixture();
    f.inspect.mockResolvedValue({
      kind: "image",
      mime: "image/png",
      width: 2,
      height: 1,
    });
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
  });
  it("rejects an unsupported model before reading bytes", async () => {
    const f = fixture();
    f.snapshot.model = "arbitrary-model";
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
    expect(f.readImmutable).not.toHaveBeenCalled();
  });
  it("rejects an expired captured promotion before private storage access", async () => {
    const f = fixture();
    Object.assign(f.snapshot.references.brand, {
      promotion: { text: "Old offer", lastDay: "2000-01-01" },
    });
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
    expect(f.readImmutable).not.toHaveBeenCalled();
  });
  it("does not expose private storage errors or object keys", async () => {
    const f = fixture();
    f.readImmutable.mockRejectedValue(
      new Error("private/server-only/source failed"),
    );
    await expect(f.materializer.materialize(f.command)).rejects.toThrow(
      "unavailable",
    );
    await expect(f.materializer.materialize(f.command)).rejects.not.toThrow(
      "server-only",
    );
  });
});
