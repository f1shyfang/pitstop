import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { createGenerationRunner, type GenerationAccessPort, type GenerationBillingPort, type GenerationJob, type GenerationRepository, type GenerationWorkItem } from "../application/generation-jobs";
import { createPrivateOutputMaterializer } from "./output-materializer";
import type { GenerationProvider } from "./providers/contracts";
import type { MediaProbePort, PrivateObjectStoragePort } from "../application/media-service";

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
      intents: { "0": { cleanupState: "pending", objectKey: "private/immutable", objectVersion: "version-exact-0" } },
      outputQuotaKey: "quota-key",
      outputQuotaState: "release_pending",
      recordIntent: async (_index, intent) => { updates.push(intent); },
      recordQuotaState: async (state) => { order.push(`state:${state}`); },
    });
    expect(order).toEqual(["delete:private/immutable", "state:release_pending", "lookup:by-key", "release", "state:released"]);
    expect(storage.remove).toHaveBeenCalledWith({ workspaceId: "11111111-1111-4111-8111-111111111111", objectKey: "private/immutable", objectVersion: "version-exact-0" });
    expect(updates[0]).toMatchObject({ cleanupState: "complete", objectVersion: "version-exact-0" });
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
      intents: { "0": { cleanupState: "pending", objectKey: "private/key", objectVersion: "version-0" } },
      outputQuotaReservationId: "quota-1",
      outputQuotaKey: "quota-key",
      outputQuotaState: "release_pending",
      recordIntent: async () => undefined,
      recordQuotaState: async () => undefined,
    })).rejects.toThrow("delete unresolved");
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
    for (const intents of [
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
    ]) {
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
    const input = cleanupInput({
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
    });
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
      input.recordIntent.mock.calls.map(([index, intent]) => [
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
    } as GenerationJob;
    const { materializer, storage, quota } = cleanupHarness();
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
    } as unknown as GenerationRepository & {
      getDueWork: ReturnType<typeof vi.fn>;
      claimWork: ReturnType<typeof vi.fn>;
      getClaimedJob: ReturnType<typeof vi.fn>;
      finishWork: ReturnType<typeof vi.fn>;
      rescheduleWork: ReturnType<typeof vi.fn>;
      recordMaterializationIntent: ReturnType<typeof vi.fn>;
      setOutputQuotaState: ReturnType<typeof vi.fn>;
    };
    const access: GenerationAccessPort = {
      resolveAndAuthorize: vi.fn(async () => ({
        canonicalInput: {},
        authorizedSources: {},
      })),
      revalidateBeforeDispatch: vi.fn(async () => true),
    };
    const providerFor = vi.fn(() => null);
    const billing: GenerationBillingPort = {
      quote: vi.fn(async () => ({
        quoteId: "unused",
        price: {},
        expiresAt: new Date(0),
      })),
      reserve: vi.fn(async () => ({
        status: "reserved" as const,
        reservationId: "unused",
      })),
      capture: vi.fn(async () => "captured" as const),
      release: vi.fn(async () => "released" as const),
      lookup: vi.fn(async () => ({ status: "not_found" as const })),
    };
    const makeRunner = () =>
      createGenerationRunner({
        repository,
        billing,
        access,
        providerFor,
        materializer,
        createLeaseToken: () => "lease-token-cleanup",
      });

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const result = await makeRunner().runBatch();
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
    }
    expect(storage.remove).not.toHaveBeenCalled();
    expect(providerFor).not.toHaveBeenCalled();
    expect(access.revalidateBeforeDispatch).not.toHaveBeenCalled();
    expect(quota.lookup).not.toHaveBeenCalled();
    expect(quota.release).not.toHaveBeenCalled();
    expect(billing.quote).not.toHaveBeenCalled();
    expect(billing.reserve).not.toHaveBeenCalled();
    expect(billing.capture).not.toHaveBeenCalled();
    expect(billing.release).not.toHaveBeenCalled();
    expect(billing.lookup).not.toHaveBeenCalled();

    retainedState.intents["0"] = {
      cleanupState: "pending",
      objectKey: "private/ambiguous",
      objectVersion: "persisted-v-1",
    };
    const success = await makeRunner().runBatch();
    expect(success).toEqual({ claimed: 1, completed: 1 });
    expect(storage.remove).toHaveBeenCalledWith({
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
    expect(providerFor).not.toHaveBeenCalled();
    expect(access.revalidateBeforeDispatch).not.toHaveBeenCalled();
    expect(quota.reserve).not.toHaveBeenCalled();
    expect(quota.commit).not.toHaveBeenCalled();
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
