import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { createPrivateOutputMaterializer } from "./output-materializer";
import type { GenerationProvider } from "./providers/contracts";
import type { MediaProbePort, PrivateObjectStoragePort } from "../application/media-service";

function setup(artifacts: Array<{ bytes: Uint8Array; contentType: string }>, inspection?: { kind: "image" | "video"; mime: string; width?: number; height?: number; durationMs?: number }) {
  const events: string[] = [];
  let next = 0;
  const provider = {
    id: "provider",
    capabilities: () => [],
    submit: vi.fn(),
    get: vi.fn(),
    cancel: vi.fn(),
    downloadArtifact: vi.fn(async () => artifacts[next++]),
  } as unknown as GenerationProvider & { downloadArtifact(url: string): Promise<{ bytes: Uint8Array; contentType: string }> };
  const storage = {
    immutableKey: vi.fn(({ workspaceId, idempotencyKey }: { workspaceId: string; idempotencyKey: string }) => `private/${workspaceId}/${idempotencyKey}`),
    putImmutable: vi.fn(async ({ idempotencyKey }: { idempotencyKey?: string }) => {
      events.push(`put:${idempotencyKey}`);
      return { objectKey: `private/${idempotencyKey}`, objectVersion: `v-${next}` };
    }),
    issueRead: vi.fn(),
    remove: vi.fn(async () => { events.push("remove"); return {}; }),
  } as unknown as PrivateObjectStoragePort;
  const probe = {
    inspect: vi.fn(async (_bytes: Uint8Array, hintedMime: string) => inspection ?? ({
      kind: hintedMime.startsWith("image/") ? "image" as const : "video" as const,
      mime: hintedMime,
      width: 640,
      height: 480,
      durationMs: 1000,
    })),
  } as unknown as MediaProbePort;
  const quota = {
    lookup: vi.fn(async () => ({ state: "held" as const, reservationId: "quota:job" })),
    reserve: vi.fn(async () => ({ id: "quota:job" })),
    commit: vi.fn(async (id: string) => { events.push(`commit:${id}`); }),
    release: vi.fn(async (id: string) => { events.push(`release:${id}`); }),
  };
  const materializer = createPrivateOutputMaterializer({ storage, probe, quota });
  return { materializer, provider, storage, quota, events };
}

describe("private output materializer", () => {
  it("persists a deterministic intent before immutable storage and records the stored version", async () => {
    const { materializer, provider, events } = setup([{ bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" }]);
    const manifest = await materializer.verifyAndStore({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      actorId: "33333333-3333-4333-8333-333333333333",
      jobId: "22222222-2222-4222-8222-222222222222",
      operation: "image",
      provider,
      outputUrls: ["https://provider.invalid/output"],
      outputQuotaReservationId: "quota:job",
      outputQuotaKey: "creative:output:22222222-2222-4222-8222-222222222222",
      recordIntent: async (index, intent) => { events.push(`intent:${index}:${intent.idempotencyKey}`); },
      recordStored: async (index, _key, version) => { events.push(`stored:${index}:${version}`); },
      recordQuotaState: async (state) => { events.push(`quota:${state}`); },
    });

    expect(events).toEqual([
      "intent:0:creative:22222222-2222-4222-8222-222222222222:output:0",
      "put:creative:22222222-2222-4222-8222-222222222222:output:0",
      "stored:0:v-1",
      "intent:0:creative:22222222-2222-4222-8222-222222222222:output:0",
      "quota:commit_pending",
      "commit:quota:job",
      "quota:committed",
    ]);
    expect((manifest.objects as Array<Record<string, unknown>>)[0]).toMatchObject({
      mime: "image/png",
      byteSize: 3,
      checksumSha256: expect.any(String),
      objectVersion: "v-1",
    });
  });

  it("rejects operation/type mismatches before storing", async () => {
    const { materializer, provider, storage } = setup([{ bytes: new Uint8Array([1]), contentType: "video/mp4" }]);
    await expect(materializer.verifyAndStore({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      actorId: "33333333-3333-4333-8333-333333333333",
      jobId: "22222222-2222-4222-8222-222222222222",
      operation: "image",
      provider,
      outputUrls: ["https://provider.invalid/output"],
      outputQuotaReservationId: "quota:job",
      outputQuotaKey: "quota-key",
      recordIntent: async () => undefined,
      recordStored: async () => undefined,
      recordQuotaState: async () => undefined,
    })).rejects.toThrow("OUTPUT_MIME_UNSUPPORTED");
    expect(storage.putImmutable).not.toHaveBeenCalled();
  });

  it("confirms deterministic object deletion before releasing output quota by key", async () => {
    const order: string[] = [];
    const storage = {
      immutableKey: ({ workspaceId, idempotencyKey }: { workspaceId: string; idempotencyKey: string }) => `${workspaceId}/${idempotencyKey}`,
      putImmutable: vi.fn(),
      issueRead: vi.fn(),
      remove: vi.fn(async (input: { objectKey: string }) => { order.push(`delete:${input.objectKey}`); return {}; }),
    } as unknown as PrivateObjectStoragePort;
    const quota = {
      lookup: vi.fn(async (input: { reservationId?: string; reservationKey: string }) => {
        order.push(`lookup:${input.reservationId ?? "by-key"}`);
        return { state: "held" as const, reservationId: "quota-1" };
      }),
      reserve: vi.fn(),
      commit: vi.fn(),
      release: vi.fn(async () => { order.push("release"); }),
    };
    const materializer = createPrivateOutputMaterializer({ storage, probe: {} as MediaProbePort, quota });
    const updates: Record<string, unknown>[] = [];
    await materializer.cleanup!({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      jobId: "22222222-2222-4222-8222-222222222222",
      intents: { "0": { cleanupState: "pending", objectKey: "private/immutable" } },
      outputQuotaKey: "quota-key",
      outputQuotaState: "release_pending",
      recordIntent: async (_index, intent) => { updates.push(intent); },
      recordQuotaState: async (state) => { order.push(`state:${state}`); },
    });
    expect(order).toEqual(["delete:private/immutable", "state:release_pending", "lookup:by-key", "release", "state:released"]);
    expect(updates[0]).toMatchObject({ cleanupState: "complete" });
  });

  it("does not release byte quota when object deletion is unresolved", async () => {
    const storage = {
      immutableKey: () => "private/key",
      putImmutable: vi.fn(),
      issueRead: vi.fn(),
      remove: vi.fn(async () => { throw new Error("delete unresolved"); }),
    } as unknown as PrivateObjectStoragePort;
    const quota = {
      lookup: vi.fn(async () => ({ state: "held" as const, reservationId: "quota-1" })),
      reserve: vi.fn(),
      commit: vi.fn(),
      release: vi.fn(),
    };
    const materializer = createPrivateOutputMaterializer({ storage, probe: {} as MediaProbePort, quota });
    await expect(materializer.cleanup!({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      jobId: "22222222-2222-4222-8222-222222222222",
      intents: { "0": { cleanupState: "pending", objectKey: "private/key" } },
      outputQuotaReservationId: "quota-1",
      outputQuotaKey: "quota-key",
      outputQuotaState: "release_pending",
      recordIntent: async () => undefined,
      recordQuotaState: async () => undefined,
    })).rejects.toThrow("delete unresolved");
    expect(quota.lookup).not.toHaveBeenCalled();
    expect(quota.release).not.toHaveBeenCalled();
  });

  it("rejects unsafe dimensions before creating quota or storage effects", async () => {
    const { materializer, provider, storage, quota } = setup(
      [{ bytes: new Uint8Array([1]), contentType: "image/png" }],
      { kind: "image", mime: "image/png", width: 5000, height: 3000 },
    );
    await expect(materializer.verifyAndStore({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      actorId: "33333333-3333-4333-8333-333333333333",
      jobId: "22222222-2222-4222-8222-222222222222",
      operation: "image",
      provider,
      outputUrls: ["https://provider.invalid/output"],
      outputQuotaReservationId: "quota:job",
      outputQuotaKey: "quota-key",
      recordIntent: async () => undefined,
      recordStored: async () => undefined,
      recordQuotaState: async () => undefined,
    })).rejects.toThrow("OUTPUT_DIMENSIONS_INVALID");
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(storage.putImmutable).not.toHaveBeenCalled();
  });
});
