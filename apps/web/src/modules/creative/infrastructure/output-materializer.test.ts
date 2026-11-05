import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { GeneratedOutputStorageUnknownError } from "../application/generated-output-storage";
import {
  createGenerationRunner,
  type GenerationAccessPort,
  type GenerationBillingPort,
  type GenerationJob,
  type GenerationRepository,
  type GenerationWorkItem,
  type OutputMaterializer,
} from "../application/generation-jobs";
import type {
  MediaProbePort,
  PrivateObjectStoragePort,
} from "../application/media-service";
import { createPrivateOutputMaterializer } from "./output-materializer";
import type { GenerationProvider } from "./providers/contracts";

function cleanupHarness(
  lookupState:
    | "held"
    | "committed"
    | "released"
    | "absent"
    | "unknown" = "held",
) {
  const effects: string[] = [];
  const storage = {
    immutableKey: vi.fn(() => "unused"),
    putImmutable: vi.fn(async () => ({
      objectKey: "unused",
      objectVersion: "unused",
    })),
    issueRead: vi.fn(async () => "unused"),
    remove: vi.fn(
      async (input: {
        workspaceId: string;
        objectKey: string;
        objectVersion?: string;
      }) => {
        effects.push(
          `remove:${input.workspaceId}:${input.objectKey}:${input.objectVersion}`,
        );
        return {};
      },
    ),
  } satisfies Pick<
    PrivateObjectStoragePort,
    "immutableKey" | "putImmutable" | "issueRead" | "remove"
  >;
  const quota = {
    lookup: vi.fn(async () => {
      effects.push("lookup");
      return { state: lookupState, reservationId: "quota-1" };
    }),
    reserve: vi.fn(async () => {
      effects.push("reserve");
      return { id: "quota-1" };
    }),
    commit: vi.fn(async () => {
      effects.push("commit");
    }),
    release: vi.fn(async () => {
      effects.push("release");
    }),
  };
  const materializer = createPrivateOutputMaterializer({
    storage: storage as unknown as PrivateObjectStoragePort,
    probe: {} as MediaProbePort,
    quota,
  });
  return { materializer, storage, quota, effects };
}

const workspaceId = "11111111-1111-4111-8111-111111111111";
const jobId = "22222222-2222-4222-8222-222222222222";

function cleanupInput(
  intents: Record<string, Record<string, unknown>>,
  overrides: Partial<
    Parameters<
      NonNullable<ReturnType<typeof createPrivateOutputMaterializer>["cleanup"]>
    >[0]
  > = {},
) {
  return {
    workspaceId,
    jobId,
    intents,
    outputQuotaReservationId: "quota-1",
    outputQuotaKey: "quota-key",
    outputQuotaState: "release_pending",
    recordIntent: vi.fn(
      async (_index: number, _intent: Record<string, unknown>) => undefined,
    ),
    recordQuotaState: vi.fn(
      async (_state: "release_pending" | "released") => undefined,
    ),
    ...overrides,
  };
}

function setup(
  artifacts: Array<{ bytes: Uint8Array; contentType: string }>,
  inspection?: {
    kind: "image" | "video";
    mime: string;
    width?: number;
    height?: number;
    durationMs?: number;
  },
) {
  const events: string[] = [];
  let next = 0;
  const provider = {
    id: "provider",
    capabilities: () => [],
    submit: vi.fn(),
    get: vi.fn(),
    cancel: vi.fn(),
    downloadArtifact: vi.fn(async () => artifacts[next++]),
  } as unknown as GenerationProvider & {
    downloadArtifact(
      url: string,
    ): Promise<{ bytes: Uint8Array; contentType: string }>;
  };
  const storage = {
    immutableKey: vi.fn(
      ({
        workspaceId,
        idempotencyKey,
      }: {
        workspaceId: string;
        idempotencyKey: string;
      }) => `private/${workspaceId}/${idempotencyKey}`,
    ),
    putImmutable: vi.fn(
      async ({ idempotencyKey }: { idempotencyKey?: string }) => {
        events.push(`put:${idempotencyKey}`);
        return {
          objectKey: `private/${idempotencyKey}`,
          objectVersion: `v-${next}`,
        };
      },
    ),
    issueRead: vi.fn(),
    remove: vi.fn(async () => {
      events.push("remove");
      return {};
    }),
  } as unknown as PrivateObjectStoragePort;
  const probe = {
    inspect: vi.fn(
      async (_bytes: Uint8Array, hintedMime: string) =>
        inspection ?? {
          kind: hintedMime.startsWith("image/")
            ? ("image" as const)
            : ("video" as const),
          mime: hintedMime,
          width: 640,
          height: 480,
          durationMs: 1000,
        },
    ),
  } as unknown as MediaProbePort;
  const quota = {
    lookup: vi.fn(async () => ({
      state: "held" as const,
      reservationId: "quota:job",
    })),
    reserve: vi.fn(async () => ({ id: "quota:job" })),
    commit: vi.fn(async (id: string) => {
      events.push(`commit:${id}`);
    }),
    release: vi.fn(async (id: string) => {
      events.push(`release:${id}`);
    }),
  };
  const materializer = createPrivateOutputMaterializer({
    storage,
    probe,
    quota,
  });
  return { materializer, provider, storage, quota, probe, events };
}

describe("private output materializer", () => {
  it("uses the exact-version generation port and skips legacy quota commits in terminal mode", async () => {
    const { provider, storage, probe, quota } = setup([
      { bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" },
    ]);
    const events: string[] = [];
    const persistedOutputIntent: Record<string, unknown> = {};
    const checksumSha256 = createHash("sha256")
      .update(new Uint8Array([1, 2, 3]))
      .digest("hex");
    let deleteRequestCount = 0;
    const generatedOutputStorage = {
      keyForAttempt: vi.fn(
        ({ writeAttemptKey }: { writeAttemptKey: string }) =>
          `creative/private/${workspaceId}/${jobId}/${writeAttemptKey}`,
      ),
      put: vi.fn(async ({ writeAttemptKey }: { writeAttemptKey: string }) => ({
        objectKey: `creative/private/${workspaceId}/${jobId}/${writeAttemptKey}`,
        objectVersion: "generation-version-1",
        byteSize: 3,
        checksumSha256,
        requestId: "put-request-1",
      })),
      delete: vi.fn(async () => ({
        deleted: true as const,
        requestId: `delete-request-${++deleteRequestCount}`,
      })),
    };
    const materializer = createPrivateOutputMaterializer({
      storage,
      generatedOutputStorage,
      probe,
    });
    const receipts: string[] = [];
    const manifest = await materializer.verifyAndStore({
      workspaceId,
      actorId: "33333333-3333-4333-8333-333333333333",
      jobId,
      operation: "image",
      provider,
      outputUrls: ["https://provider.invalid/output"],
      outputQuotaReservationId: "quota:job",
      outputQuotaKey: `creative:pilot-output:${jobId}`,
      maxOutputBytes: 3,
      recordIntent: async (_index, value) => {
        events.push(`intent:${String(value.writeAttemptKey)}`);
        Object.assign(persistedOutputIntent, value);
      },
      recordStored: async (_index, objectKey, objectVersion) => {
        events.push(`stored:${objectKey}:${objectVersion}`);
        Object.assign(persistedOutputIntent, { objectKey, objectVersion });
      },
      recordQuotaState: async () => {
        throw new Error(
          "Legacy quota projection must not run in terminal mode.",
        );
      },
      terminalEvidence: {
        append: async ({ receiptType }) => {
          receipts.push(receiptType);
          return { id: `${receiptType}-receipt`, receiptHash: "b".repeat(64) };
        },
      },
    });

    expect(generatedOutputStorage.put).toHaveBeenCalledTimes(1);
    expect(generatedOutputStorage.delete).not.toHaveBeenCalled();
    expect(storage.putImmutable).not.toHaveBeenCalled();
    expect(quota.commit).not.toHaveBeenCalled();
    expect(receipts).toEqual(["output_put_intent", "output_put_confirmed"]);
    expect(events).toHaveLength(2);
    expect(manifest.objects).toEqual([
      expect.objectContaining({
        objectVersion: "generation-version-1",
        byteSize: 3,
        checksumSha256,
      }),
    ]);

    const deleteReceipts: string[] = [];
    const persistedDeleteEvidence = new Map<
      string,
      {
        id: string;
        receiptHash: string;
        objectKey: string | null;
        objectVersion: string | null;
        providerRequestId: string | null;
        payload: Record<string, unknown>;
      }
    >();
    const cleanupInputFor = () =>
      cleanupInput(
        {
          "0": {
            writeAttemptKey: "attempt-1",
            objectKey: `creative/private/${workspaceId}/${jobId}/attempt-1`,
            objectVersion: "generation-version-1",
            cleanupState: "pending",
          },
        },
        {
          terminalEvidence: {
            append: async (receipt) => {
              deleteReceipts.push(receipt.receiptType);
              const item = {
                id: `${receipt.receiptType}-receipt`,
                receiptHash: "c".repeat(64),
                objectKey: receipt.objectKey,
                objectVersion: receipt.objectVersion,
                providerRequestId: receipt.providerRequestId ?? null,
                payload: {
                  ...receipt.payload,
                  ...(receipt.deleteIntentReceiptId
                    ? { deleteIntentReceiptId: receipt.deleteIntentReceiptId }
                    : {}),
                },
              };
              persistedDeleteEvidence.set(receipt.receiptType, item);
              return { id: item.id, receiptHash: item.receiptHash };
            },
            find: async ({ receiptType }) =>
              persistedDeleteEvidence.get(receiptType) ?? null,
          },
          recordQuotaState: async () => {
            throw new Error(
              "Legacy quota release must not run in terminal mode.",
            );
          },
        },
      );
    await materializer.cleanup?.(cleanupInputFor());
    // Simulate a crash after the confirmation receipt committed but before the
    // cleanup projection changed from pending to complete.
    await materializer.cleanup?.(cleanupInputFor());
    expect(generatedOutputStorage.delete).toHaveBeenCalledWith({
      workspaceId,
      jobId,
      writeAttemptKey: "attempt-1",
      objectKey: `creative/private/${workspaceId}/${jobId}/attempt-1`,
      objectVersion: "generation-version-1",
    });
    expect(generatedOutputStorage.delete).toHaveBeenCalledTimes(1);
    expect(deleteReceipts).toEqual([
      "output_delete_intent",
      "output_delete_confirmed",
    ]);
    expect(
      persistedDeleteEvidence.get("output_delete_confirmed")?.providerRequestId,
    ).toBe("delete-request-1");
    expect(storage.remove).not.toHaveBeenCalled();
    expect(quota.release).not.toHaveBeenCalled();

    // A replay after confirmed deletion must reuse the acknowledged identity
    // for reconciliation and must never issue another write to recreate it.
    vi.mocked(provider.downloadArtifact).mockClear();
    await expect(
      materializer.verifyAndStore({
        workspaceId,
        actorId: "33333333-3333-4333-8333-333333333333",
        jobId,
        operation: "image",
        provider,
        outputUrls: ["https://provider.invalid/output"],
        outputQuotaReservationId: "quota:job",
        outputQuotaKey: `creative:pilot-output:${jobId}`,
        maxOutputBytes: 3,
        existingIntents: { "0": persistedOutputIntent },
        recordIntent: vi.fn(),
        recordStored: vi.fn(),
        recordQuotaState: vi.fn(),
        terminalEvidence: {
          append: vi.fn(),
        },
      }),
    ).resolves.toMatchObject({
      objects: [
        expect.objectContaining({
          objectKey: `creative/private/${workspaceId}/${jobId}/${persistedOutputIntent.writeAttemptKey}`,
          objectVersion: "generation-version-1",
        }),
      ],
    });
    expect(generatedOutputStorage.put).toHaveBeenCalledTimes(1);
    expect(generatedOutputStorage.delete).toHaveBeenCalledTimes(1);
    expect(provider.downloadArtifact).not.toHaveBeenCalled();
    expect(quota.release).not.toHaveBeenCalled();
  });

  it("holds a delayed R2 PUT after HEAD absence and refuses replay or cleanup after its late commit", async () => {
    const { provider, probe } = setup([
      { bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" },
    ]);
    const artifactBytes = new Uint8Array([1, 2, 3]);
    const checksumSha256 = createHash("sha256")
      .update(artifactBytes)
      .digest("hex");
    const persistedIntent: Record<string, unknown> = {};
    const receipts: string[] = [];
    let objectExists = false;
    const recordQuotaState = vi.fn();
    let resolvePutStarted!: () => void;
    let rejectPut!: (error: Error) => void;
    const putStarted = new Promise<void>((resolve) => {
      resolvePutStarted = resolve;
    });
    const storage = {
      keyForAttempt: vi.fn(
        ({ writeAttemptKey }: { writeAttemptKey: string }) =>
          `creative/private/${workspaceId}/${jobId}/${writeAttemptKey}`,
      ),
      put: vi.fn(
        () =>
          new Promise<never>((_resolve, reject) => {
            rejectPut = reject;
            resolvePutStarted();
          }),
      ),
      delete: vi.fn(async () => ({
        deleted: true as const,
        requestId: "delete",
      })),
    };
    const materializer = createPrivateOutputMaterializer({
      storage: {} as never,
      generatedOutputStorage: storage,
      probe,
    });
    const input = (
      existingIntents?: Record<string, Record<string, unknown>>,
    ) => ({
      workspaceId,
      actorId: "33333333-3333-4333-8333-333333333333",
      jobId,
      operation: "image" as const,
      provider,
      outputUrls: ["https://provider.invalid/output"],
      outputQuotaReservationId: "quota:job",
      outputQuotaKey: `creative:pilot-output:${jobId}`,
      maxOutputBytes: 3,
      ...(existingIntents ? { existingIntents } : {}),
      recordIntent: async (_index: number, intent: Record<string, unknown>) => {
        Object.assign(persistedIntent, intent);
      },
      recordStored: vi.fn(),
      recordQuotaState,
      terminalEvidence: {
        append: async ({ receiptType }: { receiptType: string }) => {
          receipts.push(receiptType);
          return { id: `${receiptType}-receipt`, receiptHash: "d".repeat(64) };
        },
      },
    });

    const firstRun = materializer.verifyAndStore(input());
    await putStarted;
    expect(persistedIntent.writeAttemptKey).toEqual(expect.any(String));
    expect(receipts).toEqual(["output_put_intent"]);

    // An observer seeing HEAD 404 cannot conclude the pending PUT failed.
    const observerHead = vi.fn(async () => objectExists);
    await expect(observerHead()).resolves.toBe(false);
    objectExists = true; // the delayed conditional PUT commits after the 404
    rejectPut(
      new GeneratedOutputStorageUnknownError(
        "PUT response was lost after commit.",
        {
          operation: "put",
          workspaceId,
          jobId,
          writeAttemptKey: String(persistedIntent.writeAttemptKey),
          objectKey: String(persistedIntent.objectKey),
          requestId: "late-put-request",
        },
      ),
    );
    await expect(firstRun).rejects.toBeInstanceOf(
      GeneratedOutputStorageUnknownError,
    );
    expect(receipts).toEqual(["output_put_intent", "output_put_unknown"]);

    // Once the late commit becomes visible, reconstruction still refuses to
    // adopt or replay the unresolved intent. Cleanup likewise has no identity
    // receipt and cannot delete the committed object's unknown bytes.
    await expect(observerHead()).resolves.toBe(true);
    await expect(
      materializer.verifyAndStore(
        input({ "0": { ...persistedIntent, cleanupState: "pending" } }),
      ),
    ).rejects.toThrow("OUTPUT_PUT_RECONCILIATION_REQUIRED");
    const cleanupEvidence = {
      append: vi.fn(async () => ({
        id: "delete-receipt",
        receiptHash: "e".repeat(64),
      })),
      find: vi.fn(async () => null),
    };
    const unresolvedCleanup = cleanupInput(
      { "0": { ...persistedIntent, cleanupState: "pending" } },
      { terminalEvidence: cleanupEvidence },
    );
    await materializer.cleanup?.(unresolvedCleanup);
    expect(storage.put).toHaveBeenCalledTimes(1);
    expect(storage.delete).not.toHaveBeenCalled();
    expect(cleanupEvidence.append).not.toHaveBeenCalled();
    expect(recordQuotaState).not.toHaveBeenCalled();
    expect(unresolvedCleanup.recordQuotaState).not.toHaveBeenCalled();
    expect(provider.downloadArtifact).toHaveBeenCalledTimes(1);
    expect(receipts).toEqual(["output_put_intent", "output_put_unknown"]);
  });

  it("persists a deterministic intent before immutable storage and records the stored version", async () => {
    const { materializer, provider, events } = setup([
      { bytes: new Uint8Array([1, 2, 3]), contentType: "image/png" },
    ]);
    const manifest = await materializer.verifyAndStore({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      actorId: "33333333-3333-4333-8333-333333333333",
      jobId: "22222222-2222-4222-8222-222222222222",
      operation: "image",
      provider,
      outputUrls: ["https://provider.invalid/output"],
      outputQuotaReservationId: "quota:job",
      outputQuotaKey: "creative:output:22222222-2222-4222-8222-222222222222",
      recordIntent: async (index, intent) => {
        events.push(`intent:${index}:${intent.idempotencyKey}`);
      },
      recordStored: async (index, _key, version) => {
        events.push(`stored:${index}:${version}`);
      },
      recordQuotaState: async (state) => {
        events.push(`quota:${state}`);
      },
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
    expect(
      (manifest.objects as Array<Record<string, unknown>>)[0],
    ).toMatchObject({
      mime: "image/png",
      byteSize: 3,
      checksumSha256: expect.any(String),
      objectVersion: "v-1",
    });
  });

  it("rejects operation/type mismatches before storing", async () => {
    const { materializer, provider, storage } = setup([
      { bytes: new Uint8Array([1]), contentType: "video/mp4" },
    ]);
    await expect(
      materializer.verifyAndStore({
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
      }),
    ).rejects.toThrow("OUTPUT_MIME_UNSUPPORTED");
    expect(storage.putImmutable).not.toHaveBeenCalled();
  });

  it("confirms deterministic object deletion before releasing output quota by key", async () => {
    const order: string[] = [];
    const storage = {
      immutableKey: ({
        workspaceId,
        idempotencyKey,
      }: {
        workspaceId: string;
        idempotencyKey: string;
      }) => `${workspaceId}/${idempotencyKey}`,
      putImmutable: vi.fn(),
      issueRead: vi.fn(),
      remove: vi.fn(async (input: { objectKey: string }) => {
        order.push(`delete:${input.objectKey}`);
        return {};
      }),
    } as unknown as PrivateObjectStoragePort;
    const quota = {
      lookup: vi.fn(
        async (input: { reservationId?: string; reservationKey: string }) => {
          order.push(`lookup:${input.reservationId ?? "by-key"}`);
          return { state: "held" as const, reservationId: "quota-1" };
        },
      ),
      reserve: vi.fn(),
      commit: vi.fn(),
      release: vi.fn(async () => {
        order.push("release");
      }),
    };
    const materializer = createPrivateOutputMaterializer({
      storage,
      probe: {} as MediaProbePort,
      quota,
    });
    const updates: Record<string, unknown>[] = [];
    await materializer.cleanup!({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      jobId: "22222222-2222-4222-8222-222222222222",
      intents: {
        "0": {
          cleanupState: "pending",
          objectKey: "private/immutable",
          objectVersion: "version-exact-0",
        },
      },
      outputQuotaKey: "quota-key",
      outputQuotaState: "release_pending",
      recordIntent: async (_index, intent) => {
        updates.push(intent);
      },
      recordQuotaState: async (state) => {
        order.push(`state:${state}`);
      },
    });
    expect(order).toEqual([
      "delete:private/immutable",
      "state:release_pending",
      "lookup:by-key",
      "release",
      "state:released",
    ]);
    expect(storage.remove).toHaveBeenCalledWith({
      workspaceId: "11111111-1111-4111-8111-111111111111",
      objectKey: "private/immutable",
      objectVersion: "version-exact-0",
    });
    expect(updates[0]).toMatchObject({
      cleanupState: "complete",
      objectVersion: "version-exact-0",
    });
  });

  it("does not release byte quota when object deletion is unresolved", async () => {
    const storage = {
      immutableKey: () => "private/key",
      putImmutable: vi.fn(),
      issueRead: vi.fn(),
      remove: vi.fn(async () => {
        throw new Error("delete unresolved");
      }),
    } as unknown as PrivateObjectStoragePort;
    const quota = {
      lookup: vi.fn(async () => ({
        state: "held" as const,
        reservationId: "quota-1",
      })),
      reserve: vi.fn(),
      commit: vi.fn(),
      release: vi.fn(),
    };
    const materializer = createPrivateOutputMaterializer({
      storage,
      probe: {} as MediaProbePort,
      quota,
    });
    await expect(
      materializer.cleanup!({
        workspaceId: "11111111-1111-4111-8111-111111111111",
        jobId: "22222222-2222-4222-8222-222222222222",
        intents: {
          "0": {
            cleanupState: "pending",
            objectKey: "private/key",
            objectVersion: "version-0",
          },
        },
        outputQuotaReservationId: "quota-1",
        outputQuotaKey: "quota-key",
        outputQuotaState: "release_pending",
        recordIntent: async () => undefined,
        recordQuotaState: async () => undefined,
      }),
    ).rejects.toThrow("delete unresolved");
    expect(quota.lookup).not.toHaveBeenCalled();
    expect(quota.release).not.toHaveBeenCalled();
  });

  it("holds missing, non-string, empty, and whitespace-only persisted versions before every effect", async () => {
    const invalidVersions: Array<{
      label: string;
      intent: Record<string, unknown>;
    }> = [
      {
        label: "missing",
        intent: { cleanupState: "pending", objectKey: "private/exact-key" },
      },
      {
        label: "non-string",
        intent: {
          cleanupState: "pending",
          objectKey: "private/exact-key",
          objectVersion: 7,
        },
      },
      {
        label: "empty",
        intent: {
          cleanupState: "pending",
          objectKey: "private/exact-key",
          objectVersion: "",
        },
      },
      {
        label: "whitespace",
        intent: {
          cleanupState: "pending",
          objectKey: "private/exact-key",
          objectVersion: " \t ",
        },
      },
    ];
    for (const scenario of invalidVersions) {
      const { materializer, storage, quota } = cleanupHarness();
      const intents = { "0": scenario.intent };
      const before = structuredClone(intents);
      const input = cleanupInput(intents);
      await expect(materializer.cleanup!(input)).rejects.toThrow(
        "OUTPUT_CLEANUP_IDENTITY_UNKNOWN",
      );
      expect(storage.remove).not.toHaveBeenCalled();
      expect(input.recordIntent).not.toHaveBeenCalled();
      expect(input.recordQuotaState).not.toHaveBeenCalled();
      expect(quota.lookup).not.toHaveBeenCalled();
      expect(quota.reserve).not.toHaveBeenCalled();
      expect(quota.release).not.toHaveBeenCalled();
      expect(quota.commit).not.toHaveBeenCalled();
      expect(intents).toEqual(before);
    }
  });

  it("does not treat complete state as absence proof when its persisted version is unusable", async () => {
    const { materializer, storage, quota } = cleanupHarness();
    const input = cleanupInput({
      "0": {
        cleanupState: "complete",
        objectKey: "private/already-complete",
        objectVersion: "",
      },
    });
    await expect(materializer.cleanup!(input)).rejects.toThrow(
      "OUTPUT_CLEANUP_IDENTITY_UNKNOWN",
    );
    expect(storage.remove).not.toHaveBeenCalled();
    expect(input.recordIntent).not.toHaveBeenCalled();
    expect(input.recordQuotaState).not.toHaveBeenCalled();
    expect(quota.lookup).not.toHaveBeenCalled();
    expect(quota.release).not.toHaveBeenCalled();
  });

  it("holds missing, non-string, empty, and whitespace-only keys even when the version exists", async () => {
    const invalidKeys: Array<Record<string, unknown>> = [
      { cleanupState: "pending", objectVersion: "version-exact" },
      { cleanupState: "pending", objectKey: 9, objectVersion: "version-exact" },
      {
        cleanupState: "pending",
        objectKey: "",
        objectVersion: "version-exact",
      },
      {
        cleanupState: "pending",
        objectKey: " \n ",
        objectVersion: "version-exact",
      },
    ];
    for (const intent of invalidKeys) {
      const { materializer, storage, quota } = cleanupHarness();
      const input = cleanupInput({ "0": intent });
      await expect(materializer.cleanup!(input)).rejects.toThrow(
        "OUTPUT_CLEANUP_IDENTITY_UNKNOWN",
      );
      expect(storage.remove).not.toHaveBeenCalled();
      expect(input.recordIntent).not.toHaveBeenCalled();
      expect(input.recordQuotaState).not.toHaveBeenCalled();
      expect(quota.lookup).not.toHaveBeenCalled();
      expect(quota.release).not.toHaveBeenCalled();
    }
  });

  it("preflights all cleanup intents so unresolved entries anywhere hold the shared cleanup invocation", async () => {
    const valid = {
      cleanupState: "pending",
      objectKey: "private/first",
      objectVersion: "v-first",
    };
    const complete = {
      cleanupState: "complete",
      objectKey: "private/complete",
      objectVersion: "v-complete",
    };
    const invalidIntentMaps: Array<Record<string, Record<string, unknown>>> = [
      {
        "0": {
          cleanupState: "pending",
          objectKey: "private/unknown-first",
          objectVersion: " ",
        },
        "1": valid,
      },
      {
        "0": valid,
        "1": complete,
        "2": { cleanupState: "pending", objectKey: "private/unknown-last" },
      },
      {
        "0": valid,
        "10": {
          cleanupState: "pending",
          objectKey: "private/out-of-range",
          objectVersion: "v-out",
        },
      },
      {
        "0": valid,
        nope: {
          cleanupState: "complete",
          objectKey: "private/non-numeric",
          objectVersion: "v-nope",
        },
      },
      {
        "0": valid,
        "01": {
          cleanupState: "pending",
          objectKey: "private/non-canonical-index",
          objectVersion: "v-alias",
        },
      },
    ];
    for (const intents of invalidIntentMaps) {
      const { materializer, storage, quota } = cleanupHarness();
      const before = structuredClone(intents);
      const input = cleanupInput(intents);
      await expect(materializer.cleanup!(input)).rejects.toThrow(
        "OUTPUT_CLEANUP_IDENTITY_UNKNOWN",
      );
      expect(storage.remove).not.toHaveBeenCalled();
      expect(input.recordIntent).not.toHaveBeenCalled();
      expect(input.recordQuotaState).not.toHaveBeenCalled();
      expect(quota.lookup).not.toHaveBeenCalled();
      expect(quota.release).not.toHaveBeenCalled();
      expect(intents).toEqual(before);
    }
  });

  it("retries complete intents only with persisted identity and preserves exact pending/complete versions", async () => {
    const { materializer, storage, quota, effects } = cleanupHarness();
    const recordIntent = vi.fn(
      async (_index: number, _intent: Record<string, unknown>) => undefined,
    );
    const input = cleanupInput(
      {
        "0": {
          cleanupState: "pending",
          objectKey: "private/pending",
          objectVersion: "  opaque-version-0  ",
        },
        "1": {
          cleanupState: "complete",
          objectKey: "private/complete",
          objectVersion: "opaque-version-1",
        },
      },
      { recordIntent },
    );
    await materializer.cleanup!(input);
    expect(storage.remove).toHaveBeenNthCalledWith(1, {
      workspaceId,
      objectKey: "private/pending",
      objectVersion: "  opaque-version-0  ",
    });
    expect(storage.remove).toHaveBeenNthCalledWith(2, {
      workspaceId,
      objectKey: "private/complete",
      objectVersion: "opaque-version-1",
    });
    expect(
      recordIntent.mock.calls.map(([index, intent]) => [
        index,
        intent.cleanupState,
        intent.objectVersion,
      ]),
    ).toEqual([
      [0, "complete", "  opaque-version-0  "],
      [1, "complete", "opaque-version-1"],
    ]);
    expect(effects).toEqual([
      `remove:${workspaceId}:private/pending:  opaque-version-0  `,
      `remove:${workspaceId}:private/complete:opaque-version-1`,
      "lookup",
      "release",
    ]);
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(quota.commit).not.toHaveBeenCalled();
  });

  it("leaves quota unacknowledged when lookup is unknown after exact versioned deletion", async () => {
    const { materializer, storage, quota, effects } = cleanupHarness("unknown");
    const input = cleanupInput({
      "0": {
        cleanupState: "pending",
        objectKey: "private/key",
        objectVersion: "version-0",
      },
    });
    await expect(materializer.cleanup!(input)).rejects.toThrow(
      "OUTPUT_QUOTA_CLEANUP_UNKNOWN",
    );
    expect(effects).toEqual([
      `remove:${workspaceId}:private/key:version-0`,
      "lookup",
    ]);
    expect(storage.remove).toHaveBeenCalledTimes(1);
    expect(input.recordIntent).toHaveBeenCalledWith(0, {
      cleanupState: "complete",
      objectKey: "private/key",
      objectVersion: "version-0",
    });
    expect(input.recordQuotaState).toHaveBeenCalledWith("release_pending");
    expect(input.recordQuotaState).not.toHaveBeenCalledWith("released");
    expect(quota.release).not.toHaveBeenCalled();
  });

  it("does not progress to quota after a versioned deletion or completion callback fails", async () => {
    const rejectedRemoval = cleanupHarness();
    rejectedRemoval.storage.remove.mockRejectedValueOnce(
      new Error("storage remove failed"),
    );
    const removeInput = cleanupInput({
      "0": {
        cleanupState: "pending",
        objectKey: "private/key",
        objectVersion: "v-0",
      },
    });
    await expect(
      rejectedRemoval.materializer.cleanup!(removeInput),
    ).rejects.toThrow("storage remove failed");
    expect(rejectedRemoval.quota.lookup).not.toHaveBeenCalled();
    expect(rejectedRemoval.quota.release).not.toHaveBeenCalled();
    expect(removeInput.recordIntent).not.toHaveBeenCalled();
    expect(removeInput.recordQuotaState).not.toHaveBeenCalled();

    const rejectedCallback = cleanupHarness();
    const callbackInput = cleanupInput(
      {
        "0": {
          cleanupState: "pending",
          objectKey: "private/key",
          objectVersion: "v-0",
        },
      },
      {
        recordIntent: vi.fn(async () => {
          throw new Error("intent persistence failed");
        }),
      },
    );
    await expect(
      rejectedCallback.materializer.cleanup!(callbackInput),
    ).rejects.toThrow("intent persistence failed");
    expect(rejectedCallback.storage.remove).toHaveBeenCalledTimes(1);
    expect(rejectedCallback.quota.lookup).not.toHaveBeenCalled();
    expect(rejectedCallback.quota.release).not.toHaveBeenCalled();
    expect(callbackInput.recordQuotaState).not.toHaveBeenCalled();
  });

  it("reschedules unresolved cleanup through reconstructed real runners, then finishes after exact identity is persisted", async () => {
    type PersistedIntent = Record<string, unknown>;
    const retainedState: { intents: Record<string, PersistedIntent> } = {
      intents: {
        "0": { cleanupState: "pending", objectKey: "private/ambiguous" },
      },
    };
    const work: GenerationWorkItem = {
      id: "work-cleanup-1",
      workspaceId,
      jobId,
      kind: "cleanup",
    };
    const job = {
      id: jobId,
      workspaceId,
      actorId: "33333333-3333-4333-8333-333333333333",
      quoteId: "quote-1",
      billingQuoteId: "billing-quote-1",
      operation: "image",
      inputSnapshot: {},
      inputHash: "a".repeat(64),
      providerKey: null,
      providerClientRef: `creative:${jobId}`,
      providerExternalId: null,
      reservationId: null,
      executionState: "failed_definitive",
      settlementState: "released",
      resultManifest: null,
      outputQuotaReservationId: "quota-1",
      outputQuotaKey: "quota-key",
      outputQuotaState: "release_pending",
      claimFence: 1,
    } satisfies GenerationJob;
    const repository = {
      getDueWork: vi.fn(async () => [work]),
      claimWork: vi.fn(async () => true),
      getClaimedJob: vi.fn(async () => ({
        ...job,
        materializationIntents: structuredClone(retainedState.intents),
      })),
      finishWork: vi.fn(async () => undefined),
      rescheduleWork: vi.fn(async () => undefined),
      recordMaterializationIntent: vi.fn(
        async ({
          index,
          intent,
        }: {
          index: number;
          intent: Record<string, unknown>;
        }) => {
          retainedState.intents[String(index)] = structuredClone(intent);
        },
      ),
      setOutputQuotaState: vi.fn(async () => undefined),
      saveQuote: vi.fn(async () => {
        throw new Error("unused repository saveQuote called");
      }),
      getQuoteForApproval: vi.fn(async () => {
        throw new Error("unused repository getQuoteForApproval called");
      }),
      consumeQuoteAndEnqueue: vi.fn(async () => {
        throw new Error("unused repository consumeQuoteAndEnqueue called");
      }),
      getJobForWorkspace: vi.fn(async () => {
        throw new Error("unused repository getJobForWorkspace called");
      }),
      cancelQueuedJob: vi.fn(async () => {
        throw new Error("unused repository cancelQueuedJob called");
      }),
      getJob: vi.fn(async () => {
        throw new Error("unused repository getJob called");
      }),
      markReserveIntent: vi.fn(async () => {
        throw new Error("unused repository markReserveIntent called");
      }),
      markReserveDenied: vi.fn(async () => {
        throw new Error("unused repository markReserveDenied called");
      }),
      markReserved: vi.fn(async () => {
        throw new Error("unused repository markReserved called");
      }),
      markReserveUnknown: vi.fn(async () => {
        throw new Error("unused repository markReserveUnknown called");
      }),
      markProvider: vi.fn(async () => {
        throw new Error("unused repository markProvider called");
      }),
      markVerifiedAndQueueCapture: vi.fn(async () => {
        throw new Error("unused repository markVerifiedAndQueueCapture called");
      }),
      recordMaterializedOutput: vi.fn(async () => {
        throw new Error("unused repository recordMaterializedOutput called");
      }),
      markOutputFailed: vi.fn(async () => {
        throw new Error("unused repository markOutputFailed called");
      }),
      markOutputQuotaIntent: vi.fn(async () => {
        throw new Error("unused repository markOutputQuotaIntent called");
      }),
      markCaptured: vi.fn(async () => {
        throw new Error("unused repository markCaptured called");
      }),
      markReleased: vi.fn(async () => {
        throw new Error("unused repository markReleased called");
      }),
      markSettlementUnknown: vi.fn(async () => {
        throw new Error("unused repository markSettlementUnknown called");
      }),
    } satisfies GenerationRepository;
    const unusedRepositoryMethods = [
      repository.saveQuote,
      repository.consumeQuoteAndEnqueue,
      repository.getJobForWorkspace,
      repository.cancelQueuedJob,
      repository.getJob,
      repository.markReserveIntent,
      repository.markReserveDenied,
      repository.markReserved,
      repository.markReserveUnknown,
      repository.markProvider,
      repository.markVerifiedAndQueueCapture,
      repository.recordMaterializedOutput,
      repository.markOutputFailed,
      repository.markOutputQuotaIntent,
      repository.markCaptured,
      repository.markReleased,
      repository.markSettlementUnknown,
    ];
    const access: GenerationAccessPort = {
      resolveAndAuthorize: vi.fn(async () => {
        throw new Error("unused access resolveAndAuthorize called");
      }),
      revalidateBeforeDispatch: vi.fn(async () => {
        throw new Error("unused access revalidateBeforeDispatch called");
      }),
    };
    const providerFor = vi.fn(() => {
      throw new Error("unused provider lookup called");
    });
    const billing: GenerationBillingPort = {
      quote: vi.fn(async () => {
        throw new Error("unused billing quote called");
      }),
      reserve: vi.fn(async () => {
        throw new Error("unused billing reserve called");
      }),
      capture: vi.fn(async () => {
        throw new Error("unused billing capture called");
      }),
      release: vi.fn(async () => {
        throw new Error("unused billing release called");
      }),
      lookup: vi.fn(async () => {
        throw new Error("unused billing lookup called");
      }),
    };
    const makeRunner = (materializer: OutputMaterializer) =>
      createGenerationRunner({
        repository,
        billing,
        access,
        providerFor,
        materializer,
        createLeaseToken: () => "lease-token-cleanup",
      });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { materializer, storage, quota } = cleanupHarness();
      const result = await makeRunner(materializer).runBatch();
      expect(result).toEqual({ claimed: 1, completed: 0 });
      expect(repository.finishWork).not.toHaveBeenCalled();
      expect(repository.rescheduleWork).toHaveBeenNthCalledWith(attempt + 1, {
        workId: work.id,
        leaseToken: "lease-token-cleanup",
        delayMs: 15_000,
        errorCode: "Error",
      });
      expect(repository.recordMaterializationIntent).not.toHaveBeenCalled();
      expect(repository.setOutputQuotaState).not.toHaveBeenCalled();
      expect(retainedState.intents).toEqual({
        "0": { cleanupState: "pending", objectKey: "private/ambiguous" },
      });
      expect(storage.remove).not.toHaveBeenCalled();
      expect(storage.putImmutable).not.toHaveBeenCalled();
      expect(storage.issueRead).not.toHaveBeenCalled();
      expect(storage.immutableKey).not.toHaveBeenCalled();
      expect(quota.lookup).not.toHaveBeenCalled();
      expect(quota.reserve).not.toHaveBeenCalled();
      expect(quota.commit).not.toHaveBeenCalled();
      expect(quota.release).not.toHaveBeenCalled();
      for (const method of unusedRepositoryMethods)
        expect(method).not.toHaveBeenCalled();
      expect(access.resolveAndAuthorize).not.toHaveBeenCalled();
      expect(access.revalidateBeforeDispatch).not.toHaveBeenCalled();
      expect(providerFor).not.toHaveBeenCalled();
      expect(billing.quote).not.toHaveBeenCalled();
      expect(billing.reserve).not.toHaveBeenCalled();
      expect(billing.capture).not.toHaveBeenCalled();
      expect(billing.release).not.toHaveBeenCalled();
      expect(billing.lookup).not.toHaveBeenCalled();
    }

    retainedState.intents["0"] = {
      cleanupState: "pending",
      objectKey: "private/ambiguous",
      objectVersion: "persisted-v-1",
    };
    const positive = cleanupHarness();
    const success = await makeRunner(positive.materializer).runBatch();
    expect(success).toEqual({ claimed: 1, completed: 1 });
    expect(positive.storage.remove).toHaveBeenCalledWith({
      workspaceId,
      objectKey: "private/ambiguous",
      objectVersion: "persisted-v-1",
    });
    expect(repository.recordMaterializationIntent).toHaveBeenCalledWith({
      jobId,
      leaseToken: "lease-token-cleanup",
      index: 0,
      intent: {
        cleanupState: "complete",
        objectKey: "private/ambiguous",
        objectVersion: "persisted-v-1",
      },
    });
    expect(repository.finishWork).toHaveBeenCalledTimes(1);
    expect(repository.rescheduleWork).toHaveBeenCalledTimes(2);
    expect(positive.storage.putImmutable).not.toHaveBeenCalled();
    expect(positive.storage.issueRead).not.toHaveBeenCalled();
    expect(positive.storage.immutableKey).not.toHaveBeenCalled();
    expect(positive.quota.lookup).toHaveBeenCalledTimes(1);
    expect(positive.quota.release).toHaveBeenCalledTimes(1);
    expect(positive.quota.reserve).not.toHaveBeenCalled();
    expect(positive.quota.commit).not.toHaveBeenCalled();
    for (const method of unusedRepositoryMethods)
      expect(method).not.toHaveBeenCalled();
    expect(access.resolveAndAuthorize).not.toHaveBeenCalled();
    expect(providerFor).not.toHaveBeenCalled();
    expect(access.revalidateBeforeDispatch).not.toHaveBeenCalled();
    expect(billing.quote).not.toHaveBeenCalled();
    expect(billing.reserve).not.toHaveBeenCalled();
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.lookup).not.toHaveBeenCalled();
  });

  it("rejects unsafe dimensions before creating quota or storage effects", async () => {
    const { materializer, provider, storage, quota } = setup(
      [{ bytes: new Uint8Array([1]), contentType: "image/png" }],
      { kind: "image", mime: "image/png", width: 5000, height: 3000 },
    );
    await expect(
      materializer.verifyAndStore({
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
      }),
    ).rejects.toThrow("OUTPUT_DIMENSIONS_INVALID");
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(storage.putImmutable).not.toHaveBeenCalled();
  });
});
