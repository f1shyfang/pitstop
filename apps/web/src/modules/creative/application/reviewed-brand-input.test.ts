import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { captureBrandSnapshot } from "@/modules/brand/application/brand-consumer-snapshot";
import type { BrandMediaLink } from "@/modules/brand/domain/media";
import { createEmptyProfile } from "@/modules/brand/domain/model";
import type { CreativeTransaction } from "../domain/contracts";
import { createBrandReferenceImageMaterializer } from "../infrastructure/brand-reference-image-materializer";
import type { CreativeSql } from "../infrastructure/postgres-creative-repository";
import {
  OPENAI_BRAND_IMAGE_MODEL_KEY,
  OPENAI_BRAND_IMAGE_MODEL_VERSION,
} from "../infrastructure/providers/openai-brand-image-reference";
import {
  createGenerationService,
  type GenerationRepository,
  generationRequestSchema,
} from "./generation-jobs";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: vi.fn(async (_tx, actor, workspaceId) => ({
    actor,
    workspaceId,
    role: "member",
  })),
}));
const workspaceId = "9e000000-0000-4000-8000-000000000001";
const actorId = "9e000000-0000-4000-8000-000000000002";
const assetId = "9e000000-0000-4000-8000-000000000003";
const alternateId = "9e000000-0000-4000-8000-000000000004";
function fixture() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T23:59:59Z"));
  const context = {
    workspaceId,
    actor: {
      userId: actorId,
      clerkUserId: "controlled",
      sessionId: "session-a",
    },
    role: "member",
  } as unknown as WorkspaceContext;
  let statements = 0;
  const execute = vi.fn(async () =>
    ++statements % 2
      ? [{ userId: actorId }]
      : [{ isolation: "repeatable read" }],
  );
  const appTx = { execute } as unknown as AppTx;
  const tx = {
    appTx,
    workspaceContext: context,
    unsafe: vi.fn(),
  } as unknown as CreativeTransaction;
  const state = {
    now: new Date("2026-01-01T23:59:59Z"),
    ready: new Set([assetId]),
  };
  const profile = {
    ...createEmptyProfile(workspaceId),
    revision: 7,
    fields: {
      name: {
        value: "Approved example",
        provenance: { source: "user" as const, actorId },
      },
    },
    promotion: { text: "Exact final-day offer", lastDay: "2026-01-01" },
  };
  const links: BrandMediaLink[] = [assetId].map((id) => ({
    id,
    workspaceId,
    profileId: workspaceId,
    assetId: id,
    assetVersion: "1",
    usage: "general_photo",
    productId: null,
    ordinal: 0,
    createdAt: "2026-01-01T00:00:00Z",
  }));
  const services = {
    brand: { getProfile: vi.fn(async () => profile) },
    mediaRepository: {
      listPageState: vi.fn(async () => ({
        profileId: workspaceId,
        revision: profile.revision,
        items: links,
        hasMore: false,
      })),
    } as never,
    readyAssociation: {
      inspect: vi.fn(
        async (
          _tx: unknown,
          scope: string,
          assets: Array<{ assetId: string; version: string }>,
        ) =>
          assets.map((asset) => ({
            workspaceId: scope,
            ...asset,
            status: state.ready.has(asset.assetId) ? "ready" : "revoked",
            mimeType: "image/png",
            measuredBytes: 123,
            durationSeconds: null,
          })),
      ),
    } as never,
  };
  const capture = () =>
    captureBrandSnapshot(appTx, context, profile.revision, state.now, services);
  const readCurrentBrand = vi.fn(async () => capture());
  const resolveAndAuthorize = vi.fn(async () => ({
    canonicalInput: {
      operation: "image",
      formatKey: "ai",
      modeKey: "ai:image",
      model: OPENAI_BRAND_IMAGE_MODEL_KEY,
      prompt: "Reviewed image",
      options: {},
    },
    authorizedSources: { media: [], sets: [], brand: await capture() },
  }));
  const getOrCreateBrandPreparation = vi.fn(async (input) => ({
    id: workspaceId,
    snapshot: input.snapshot,
    inputHash: input.inputHash,
    capabilityVersion: input.capabilityVersion,
    status: "prepared",
  }));
  const findBrandPreparation = vi.fn();
  const quote = vi.fn();
  const reserve = vi.fn();
  const materialize = vi.fn();
  const materializer = createBrandReferenceImageMaterializer({
    sql: {} as CreativeSql,
    storage: { readImmutable: vi.fn() },
    probe: { inspect: vi.fn() },
  });
  const useCase = createGenerationService({
    repository: {
      getOrCreateBrandPreparation,
      findBrandPreparation,
    } as unknown as GenerationRepository,
    access: {
      readCurrentBrand,
      resolveAndAuthorize,
      revalidateBeforeDispatch: vi.fn(async () => true),
    },
    capabilities: {
      resolve: vi.fn(async () => ({
        enabled: true,
        version: OPENAI_BRAND_IMAGE_MODEL_VERSION,
      })),
    },
    referenceImages: { canPrepare: materializer.canPrepare, materialize },
    billing: {
      quote,
      reserve,
      capture: vi.fn(),
      release: vi.fn(),
      lookup: vi.fn(),
    },
    now: () => state.now,
  });
  const request = (contentHash?: string) => ({
    operation: "image" as const,
    formatKey: "ai",
    modeKey: "ai:image" as const,
    model: OPENAI_BRAND_IMAGE_MODEL_KEY,
    prompt: "Reviewed image",
    options: {},
    inspiration: [],
    media: [],
    sets: [],
    brandRef: {
      id: workspaceId,
      version: "7",
      ...(contentHash ? { contentHash } : {}),
    },
  });
  return {
    useCase,
    request,
    tx,
    state,
    profile,
    links,
    capture,
    services,
    readCurrentBrand,
    resolveAndAuthorize,
    getOrCreateBrandPreparation,
    findBrandPreparation,
    quote,
    reserve,
    materialize,
    execute,
  };
}

afterEach(() => vi.useRealTimers());

describe("reviewed Brand image input", () => {
  it("exposes the exact current canonical capture without preparation, funding or private bytes", async () => {
    const f = fixture();
    const expected = await f.capture();
    const result = await f.useCase.reviewBrandInput({
      tx: f.tx,
      workspaceId,
      actorId,
      model: OPENAI_BRAND_IMAGE_MODEL_KEY,
    });
    expect(result).toMatchObject({
      eligible: true,
      reason: null,
      formatKey: "ai",
      modeKey: "ai:image",
      model: OPENAI_BRAND_IMAGE_MODEL_KEY,
      capabilityVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
      brandRef: {
        id: workspaceId,
        version: "7",
        contentHash: expected.contentHash,
      },
      image: {
        assetId,
        version: "1",
        mimeType: "image/png",
        measuredBytes: 123,
      },
      context: {
        facts: [{ key: "name", value: "Approved example", source: "user" }],
        promotion: f.profile.promotion,
      },
    });
    expect(result.requirement).toMatchObject({
      kind: "brand_image",
      imageCount: 1,
      maxBytes: 750 * 1024,
      ordinaryMediaAllowed: false,
      setsAllowed: false,
    });
    expect(JSON.stringify(result)).not.toMatch(
      /objectKey|storageVersion|data:|actorId|clerk|session-a/,
    );
    for (const spy of [
      f.findBrandPreparation,
      f.getOrCreateBrandPreparation,
      f.quote,
      f.reserve,
      f.materialize,
    ])
      expect(spy).not.toHaveBeenCalled();
  });

  it("accepts an exact reviewed hash and preserves the legacy omitted-hash request", async () => {
    const f = fixture();
    const brand = await f.capture();
    expect(
      generationRequestSchema.safeParse(f.request(brand.contentHash)).success,
    ).toBe(true);
    expect(generationRequestSchema.safeParse(f.request()).success).toBe(true);
    await f.useCase.prepareQuote({
      tx: f.tx,
      workspaceId,
      actorId,
      request: f.request(brand.contentHash),
      idempotencyKey: "reviewed-command",
    });
    expect(f.getOrCreateBrandPreparation).toHaveBeenCalledOnce();
    const reviewedHash =
      f.getOrCreateBrandPreparation.mock.calls[0][0].requestHash;
    await f.useCase.prepareQuote({
      tx: f.tx,
      workspaceId,
      actorId,
      request: f.request(),
      idempotencyKey: "legacy-command",
    });
    expect(f.getOrCreateBrandPreparation).toHaveBeenCalledTimes(2);
    expect(f.getOrCreateBrandPreparation.mock.calls[1][0].requestHash).not.toBe(
      reviewedHash,
    );
    expect(f.quote).not.toHaveBeenCalled();
  });

  it("rejects real inclusive UTC offer expiry drift at the same revision before preparation/funding", async () => {
    const f = fixture();
    const reviewed = await f.capture();
    expect(reviewed.promotion).not.toBeNull();
    f.state.now = new Date("2026-01-02T00:00:00Z");
    vi.setSystemTime(f.state.now);
    expect((await f.capture()).promotion).toBeNull();
    await expect(
      f.useCase.prepareQuote({
        tx: f.tx,
        workspaceId,
        actorId,
        request: f.request(reviewed.contentHash),
        idempotencyKey: "expired-review-key",
      }),
    ).rejects.toThrow(/Brand.*changed|review/i);
    expect(f.getOrCreateBrandPreparation).not.toHaveBeenCalled();
    expect(f.quote).not.toHaveBeenCalled();
    expect(f.reserve).not.toHaveBeenCalled();
  });

  it("rejects controlled same-revision ready-set drift rather than substituting an image", async () => {
    const f = fixture();
    f.links.push({
      ...f.links[0],
      id: alternateId,
      assetId: alternateId,
      ordinal: 1,
    });
    const reviewed = await f.capture();
    // A controlled storage-state transition, not a claimed user revival API.
    f.state.ready = new Set([alternateId]);
    expect(
      (await f.capture()).media.assets.map((asset) => asset.assetId),
    ).toEqual([alternateId]);
    await expect(
      f.useCase.prepareQuote({
        tx: f.tx,
        workspaceId,
        actorId,
        request: f.request(reviewed.contentHash),
        idempotencyKey: "changed-ready-key",
      }),
    ).rejects.toThrow(/Brand.*changed|review/i);
    expect(f.getOrCreateBrandPreparation).not.toHaveBeenCalled();
    expect(f.quote).not.toHaveBeenCalled();
  });

  it.each(["read", "quote"] as const)(
    "requests renewed review when an offer expires during the %s, without blaming the image",
    async (operation) => {
      const f = fixture();
      const reviewed = await f.capture();
      const advance = () => {
        f.state.now = new Date("2026-01-02T00:00:00Z");
        vi.setSystemTime(f.state.now);
      };
      const resolve = f.resolveAndAuthorize.getMockImplementation();
      if (!resolve) throw Error("Missing quote fixture");
      f.resolveAndAuthorize.mockImplementationOnce(async () => {
        const result = await resolve();
        advance();
        return result;
      });
      f.readCurrentBrand.mockImplementationOnce(async () => {
        const result = await f.capture();
        advance();
        return result;
      });
      const scope = { tx: f.tx, workspaceId, actorId };
      const result =
        operation === "read"
          ? f.useCase.reviewBrandInput({
              ...scope,
              model: OPENAI_BRAND_IMAGE_MODEL_KEY,
            })
          : f.useCase.prepareQuote({
              ...scope,
              request: f.request(reviewed.contentHash),
              idempotencyKey: "crossed-end-of-promotion",
            });
      await expect(result).rejects.toMatchObject({
        name: "GenerationConflictError",
        message: expect.stringMatching(/refresh.*review/i),
      });
      for (const spy of [
        f.getOrCreateBrandPreparation,
        f.quote,
        f.reserve,
        f.materialize,
      ])
        expect(spy).not.toHaveBeenCalled();
      const refreshed = await f.useCase.reviewBrandInput({
        ...scope,
        model: OPENAI_BRAND_IMAGE_MODEL_KEY,
      });
      expect(refreshed.eligible).toBe(true);
      expect(refreshed.context).not.toHaveProperty("promotion");
      expect(refreshed.brandRef.version).toBe("7");
      expect(refreshed.brandRef.contentHash).not.toBe(reviewed.contentHash);
    },
  );

  it("finds an exact original preparation before current capture can reinterpret a retry", async () => {
    const f = fixture();
    const original = await f.capture();
    const snapshot = {
      operation: "image",
      modeKey: "ai:image",
      references: { brand: original, media: [], sets: [] },
    };
    f.findBrandPreparation.mockResolvedValue({
      id: workspaceId,
      status: "quoted",
      snapshot,
      inputHash: "a".repeat(64),
      capabilityVersion: OPENAI_BRAND_IMAGE_MODEL_VERSION,
      quote: {
        id: assetId,
        price: { kind: "included" },
        expiresAt: "2027-01-01T00:00:00Z",
      },
    });
    f.state.now = new Date("2026-01-02T00:00:00Z");
    vi.setSystemTime(f.state.now);
    const result = await f.useCase.prepareQuote({
      tx: f.tx,
      workspaceId,
      actorId,
      request: f.request(original.contentHash),
      idempotencyKey: "original-reviewed-key",
    });
    expect(result.snapshot).toEqual(snapshot);
    expect(f.resolveAndAuthorize).not.toHaveBeenCalled();
    expect(f.getOrCreateBrandPreparation).not.toHaveBeenCalled();
    expect(f.quote).not.toHaveBeenCalled();
  });

  it.each(["missing", "multiple", "oversize", "video"])(
    "reports current image ineligibility without funding: %s",
    async (kind) => {
      const f = fixture();
      if (kind === "missing") f.state.ready.clear();
      if (kind === "multiple") {
        f.links.push({ ...f.links[0], id: alternateId, assetId: alternateId });
        f.state.ready.add(alternateId);
      }
      if (kind === "oversize" || kind === "video") {
        const original = f.readCurrentBrand.getMockImplementation();
        if (!original) throw Error("Missing current capture fixture");
        f.readCurrentBrand.mockImplementation(async () => {
          const snapshot = await original();
          snapshot.media.assets[0] = {
            ...snapshot.media.assets[0],
            ...(kind === "video"
              ? { mimeType: "video/mp4" }
              : { measuredBytes: 750 * 1024 + 1 }),
          };
          return snapshot;
        });
      }
      const result = await f.useCase.reviewBrandInput({
        tx: f.tx,
        workspaceId,
        actorId,
        model: OPENAI_BRAND_IMAGE_MODEL_KEY,
      });
      expect(result).toMatchObject({ eligible: false, image: null });
      expect(result.reason).toBeTruthy();
      expect(f.getOrCreateBrandPreparation).not.toHaveBeenCalled();
      expect(f.quote).not.toHaveBeenCalled();
    },
  );
  it.each(["foreign", "malformed", "incomplete", "fault"])(
    "refuses unavailable current snapshot authority rather than returning an empty eligible result: %s",
    async (kind) => {
      const f = fixture();
      f.readCurrentBrand.mockImplementation(async () => {
        if (kind === "fault") throw Error("Controlled database read failure");
        const snapshot = await f.capture();
        if (kind === "foreign") snapshot.workspaceId = alternateId;
        if (kind === "malformed") snapshot.contentHash = "not-a-hash";
        if (kind === "incomplete") snapshot.media.completeness = "unavailable";
        return snapshot;
      });
      await expect(
        f.useCase.reviewBrandInput({
          tx: f.tx,
          workspaceId,
          actorId,
          model: OPENAI_BRAND_IMAGE_MODEL_KEY,
        }),
      ).rejects.toThrow();
      expect(f.getOrCreateBrandPreparation).not.toHaveBeenCalled();
      expect(f.quote).not.toHaveBeenCalled();
    },
  );
  it("keeps mismatched reuse of a preparation key a conflict before capture or side effects", async () => {
    const f = fixture();
    f.findBrandPreparation.mockRejectedValueOnce(
      new Error("Idempotency conflict"),
    );
    await expect(
      f.useCase.prepareQuote({
        tx: f.tx,
        workspaceId,
        actorId,
        request: f.request("f".repeat(64)),
        idempotencyKey: "same-reviewed-key",
      }),
    ).rejects.toThrow("Idempotency conflict");
    expect(f.resolveAndAuthorize).not.toHaveBeenCalled();
    expect(f.getOrCreateBrandPreparation).not.toHaveBeenCalled();
  });

  it("requires the actual supported model contract before reading Brand, independent of a friendly label", async () => {
    const f = fixture();
    await expect(
      f.useCase.reviewBrandInput({
        tx: f.tx,
        workspaceId,
        actorId,
        model: "a-friendly-image-model",
      }),
    ).rejects.toThrow(/unavailable/);
    expect(f.readCurrentBrand).not.toHaveBeenCalled();
    expect(f.quote).not.toHaveBeenCalled();
  });
});
