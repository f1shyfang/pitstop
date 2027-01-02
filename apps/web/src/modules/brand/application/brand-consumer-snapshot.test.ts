import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertLive,
  confirmedContext,
} from "@/modules/creative/social-posts/domain/context";
import {
  contextInput,
  live,
  now,
  ref,
} from "@/modules/creative/social-posts/testing/fixtures";
import { type BrandProfile, createEmptyProfile } from "../domain/model";
import {
  BRAND_SNAPSHOT_MAX_BYTES,
  type BrandSnapshotAuthorizedWorkspace,
  BrandSnapshotCaptureError,
  captureBrandSnapshot,
} from "./brand-consumer-snapshot";

import {
  createSocialBrand,
  type SocialBrandEvidence,
  type SocialBrandRequest,
} from "./brand-service";

vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: vi.fn(
    async (_tx: AppTx, actor: WorkspaceContext["actor"], id: string) => ({
      workspaceId: id,
      actor,
      role: "member" as const,
    }),
  ),
}));

const workspaceId = "a7e8b14f-2f93-4a12-a5ea-fc3f908f5fc4";
const actorId = "2c4f1ac3-9514-4869-bd89-e2d7a2bdf8de";
function makeTransaction(
  isolation = "repeatable read",
  membershipExists = true,
): AppTx {
  let statement = 0;
  return {
    execute: vi.fn(async () => {
      statement += 1;
      if (statement % 2 === 1)
        return membershipExists ? [{ userId: actorId }] : [];
      return [{ isolation }];
    }),
  } as unknown as AppTx;
}
const transaction = makeTransaction();
const authorizedWorkspace = {
  workspaceId,
  actor: {
    userId: actorId,
    clerkUserId: "clerk-user",
    sessionId: "session",
  },
  role: "member",
} as unknown as BrandSnapshotAuthorizedWorkspace;

function profile(overrides: Partial<BrandProfile> = {}): BrandProfile {
  return {
    ...createEmptyProfile(workspaceId),
    revision: 7,
    website: {
      value: "https://example.test/",
      provenance: { source: "user", actorId },
    },
    fields: {
      name: {
        value: "Example",
        provenance: {
          source: "extraction",
          jobId: workspaceId,
          sourceUrl: "https://example.test/",
          retrievedAt: "2026-01-02T03:04:05.000Z",
        },
      },
    },
    rules: [
      {
        id: "rule-b",
        kind: "do",
        text: "Keep it clear",
        normalizedText: "keep it clear",
        ordinal: 1,
      },
      {
        id: "rule-a",
        kind: "do",
        text: "Be accurate",
        normalizedText: "be accurate",
        ordinal: 0,
      },
    ],
    promotion: { text: "Winter offer", lastDay: "2026-01-02" },
    ...overrides,
  };
}

function link(index: number, productId: string | null = null) {
  return {
    id: `link-${index}`,
    workspaceId,
    profileId: "profile-1",
    assetId: `asset-${index}`,
    assetVersion: `v${index}`,
    usage: productId ? ("product_image" as const) : ("general_photo" as const),
    productId,
    ordinal: index,
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

function inspection(asset: { assetId: string; version: string }) {
  return {
    workspaceId,
    assetId: asset.assetId,
    version: asset.version,
    status: "ready" as const,
    mimeType: "image/jpeg",
    measuredBytes: 1234,
    durationSeconds: null,
  };
}

function services(
  current: BrandProfile,
  listPageState = vi.fn().mockResolvedValue({
    profileId: "profile-1",
    revision: current.revision,
    items: [],
    hasMore: false,
  }),
  inspect = vi.fn(
    async (
      _tx: AppTx,
      _workspaceId: string,
      requested: Array<{ assetId: string; version: string }>,
    ) => requested.map(inspection),
  ),
) {
  return {
    brand: { getProfile: vi.fn(async () => current) },
    mediaRepository: { listPageState } as never,
    readyAssociation: { inspect } as never,
  };
}

describe("captureBrandSnapshot", () => {
  it("uses the authorized AppTx, reads all association pages, and inspects in batches of at most 50", async () => {
    const links = Array.from({ length: 51 }, (_, index) => link(index));
    const listPageState = vi
      .fn()
      .mockResolvedValueOnce({
        profileId: "profile-1",
        revision: 7,
        items: links.slice(0, 50),
        hasMore: true,
      })
      .mockResolvedValueOnce({
        profileId: "profile-1",
        revision: 7,
        items: links.slice(50),
        hasMore: false,
      });
    const inspect = vi.fn(
      async (
        _tx: AppTx,
        _workspaceId: string,
        requested: Array<{ assetId: string; version: string }>,
      ) => requested.map(inspection),
    );
    const deps = services(profile(), listPageState, inspect);

    const result = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T23:59:59.000Z"),
      deps,
    );

    expect(deps.brand.getProfile).toHaveBeenCalledTimes(2);
    expect(requireWorkspaceInTransaction).toHaveBeenCalledWith(
      transaction,
      authorizedWorkspace.actor,
      workspaceId,
      "member",
    );
    expect(deps.brand.getProfile).toHaveBeenNthCalledWith(
      1,
      workspaceId,
      transaction,
    );
    expect(listPageState).toHaveBeenNthCalledWith(1, workspaceId, transaction, {
      limit: 50,
    });
    expect(listPageState).toHaveBeenNthCalledWith(2, workspaceId, transaction, {
      limit: 50,
      afterId: "link-49",
    });
    expect(inspect).toHaveBeenCalledTimes(2);
    expect(inspect.mock.calls.map((call) => call[2].length)).toEqual([50, 1]);
    expect(inspect.mock.calls.every((call) => call[0] === transaction)).toBe(
      true,
    );
    expect(result.schemaVersion).toBe(2);
    expect(result.knowledgeRevision).toBe(7);
    expect(result.capturedAt).toBe("2026-01-02T23:59:59.000Z");
    expect(result.timezoneSource).toBe("utc-fallback");
    expect(result.promotion).toEqual({
      text: "Winter offer",
      lastDay: "2026-01-02",
    });
    expect(result.rules.map((rule) => rule.id)).toEqual(["rule-a", "rule-b"]);
    expect(result.media.assets).toHaveLength(51);
    expect(result.media.completeness).toBe("complete");
    expect(JSON.stringify(result)).not.toContain("previewUrl");
  });

  it("marks unavailable media explicitly rather than claiming a complete media view", async () => {
    const result = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T12:00:00.000Z"),
      { brand: { getProfile: vi.fn(async () => profile()) } },
    );

    expect(result.media).toEqual({
      completeness: "unavailable",
      assets: [],
    });
    expect(result.pronunciation.confirmed).toBe(false);
  });

  it("keeps a generated offer snapshot intact when later captures are expired or cleared", async () => {
    const expectedPromotion = {
      text: "Winter offer exact wording",
      lastDay: "2026-01-02",
    };
    const source = profile({ promotion: { ...expectedPromotion } });
    const beforeExpiry = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T23:59:59.999Z"),
      services(source),
    );
    expect(beforeExpiry.promotion).toEqual(expectedPromotion);

    const expired = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-03T00:00:00.000Z"),
      services(source),
    );
    const cleared = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      8,
      new Date("2026-01-03T00:00:00.000Z"),
      services(profile({ revision: 8, promotion: null })),
    );

    expect(expired.promotion).toBeNull();
    expect(cleared.promotion).toBeNull();
    expect(beforeExpiry.promotion).toEqual(expectedPromotion);
  });

  it("marks an expired promotion from the supplied UTC capture date", async () => {
    const result = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-03T00:00:00.000Z"),
      services(profile()),
    );
    expect(result.promotion).toBeNull();
  });

  it("selects only service content and excludes product assets in service mode", async () => {
    const productId = "8e773fed-1adf-43f3-9aa5-d68622235291";
    const source = profile({
      sellingMode: "service",
      serviceDescription: {
        value: "Repairs",
        provenance: { source: "user", actorId },
      },
    });
    const listPageState = vi.fn().mockResolvedValue({
      profileId: "profile-1",
      revision: 7,
      items: [link(1, productId)],
      hasMore: false,
    });
    const inspect = vi.fn();
    const result = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T12:00:00.000Z"),
      services(source, listPageState, inspect),
    );
    expect(result.selectedMode).toEqual({
      mode: "service",
      description: source.serviceDescription,
    });
    expect(result.media).toEqual({ completeness: "complete", assets: [] });
    expect(inspect).not.toHaveBeenCalled();
  });

  it("chooses the first ready ordered product photo as main and carries demo refs", async () => {
    const productId = "8e773fed-1adf-43f3-9aa5-d68622235291";
    const source = profile({
      products: [
        {
          id: productId,
          name: "Product",
          description: "",
          priceDisplay: "",
          archivedAt: null,
          revision: 1,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      ],
    });
    const photo1 = link(1, productId);
    const photo2 = { ...link(2, productId), ordinal: 2 };
    const demo = { ...link(3, productId), usage: "demo" as const, ordinal: 0 };
    const listPageState = vi.fn().mockResolvedValue({
      profileId: "profile-1",
      revision: 7,
      items: [photo1, photo2, demo],
      hasMore: false,
    });
    const result = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T12:00:00.000Z"),
      services(source, listPageState),
    );
    const product =
      result.selectedMode.mode === "products"
        ? result.selectedMode.products[0]
        : undefined;
    expect(product?.photos.map((item) => [item.assetId, item.isMain])).toEqual([
      ["asset-1", true],
      ["asset-2", false],
    ]);
    expect(product?.demo?.assetId).toBe("asset-3");
  });

  it("keeps content hash stable across capture times and changes it when content changes", async () => {
    const source = profile();
    const noLinks = () =>
      services(
        source,
        vi.fn().mockResolvedValue({
          profileId: "profile-1",
          revision: 7,
          items: [],
          hasMore: false,
        }),
      );
    const one = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T00:00:00.000Z"),
      noLinks(),
    );
    const two = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T00:01:00.000Z"),
      noLinks(),
    );
    expect(one.capturedAt).not.toBe(two.capturedAt);
    expect(one.contentHash).toBe(two.contentHash);

    source.fields.name = {
      value: "Changed",
      provenance: { source: "user", actorId },
    };
    const changed = await captureBrandSnapshot(
      transaction,
      authorizedWorkspace,
      7,
      new Date("2026-01-02T00:00:00.000Z"),
      noLinks(),
    );
    expect(changed.contentHash).not.toBe(one.contentHash);
  });

  it("rejects an expected knowledge revision that is already stale", async () => {
    await expect(
      captureBrandSnapshot(
        transaction,
        authorizedWorkspace,
        6,
        new Date("2026-01-02T12:00:00.000Z"),
        services(profile()),
      ),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_CHANGED" });
  });

  it("fails closed when the supplied transaction is not repeatable-read or serializable", async () => {
    const readCommittedTransaction = makeTransaction("read committed");
    await expect(
      captureBrandSnapshot(
        readCommittedTransaction,
        authorizedWorkspace,
        7,
        new Date("2026-01-02T12:00:00.000Z"),
        services(profile()),
      ),
    ).rejects.toMatchObject({ code: "INCONSISTENT_TRANSACTION" });
  });

  it("rejects a workspace context with no current membership row to lock", async () => {
    await expect(
      captureBrandSnapshot(
        makeTransaction("repeatable read", false),
        authorizedWorkspace,
        7,
        new Date("2026-01-02T12:00:00.000Z"),
        services(profile()),
      ),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("fails closed if Identity cannot revalidate current membership in the supplied transaction", async () => {
    vi.mocked(requireWorkspaceInTransaction).mockRejectedValueOnce(
      new Error("workspace membership revoked"),
    );
    await expect(
      captureBrandSnapshot(
        transaction,
        authorizedWorkspace,
        7,
        new Date("2026-01-02T12:00:00.000Z"),
        services(profile()),
      ),
    ).rejects.toThrow("workspace membership revoked");
  });

  it("fails if the aggregate changes during capture", async () => {
    const before = profile();
    const after = { ...before, revision: before.revision + 1 };
    const getProfile = vi
      .fn()
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(after);
    const listPageState = vi.fn().mockResolvedValue({
      profileId: "profile-1",
      revision: before.revision,
      items: [],
      hasMore: false,
    });

    await expect(
      captureBrandSnapshot(
        transaction,
        authorizedWorkspace,
        7,
        new Date("2026-01-02T12:00:00.000Z"),
        {
          brand: { getProfile },
          mediaRepository: { listPageState } as never,
          readyAssociation: { inspect: vi.fn() } as never,
        },
      ),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_CHANGED" });
  });

  it("fails explicitly when the serialized snapshot exceeds 2 MiB", async () => {
    const huge = profile({
      fields: {
        name: {
          value: "x".repeat(BRAND_SNAPSHOT_MAX_BYTES + 20),
          provenance: { source: "user", actorId },
        },
      },
    });
    const listPageState = vi.fn().mockResolvedValue({
      profileId: "profile-1",
      revision: 7,
      items: [],
      hasMore: false,
    });
    await expect(
      captureBrandSnapshot(
        transaction,
        authorizedWorkspace,
        7,
        new Date("2026-01-02T12:00:00.000Z"),
        services(huge, listPageState),
      ),
    ).rejects.toMatchObject({ code: "SNAPSHOT_TOO_LARGE" });
  });

  it("rejects an invalid capture timestamp", async () => {
    await expect(
      captureBrandSnapshot(
        transaction,
        authorizedWorkspace,
        7,
        new Date(Number.NaN),
        services(profile()),
      ),
    ).rejects.toBeInstanceOf(BrandSnapshotCaptureError);
  });
});

describe("SocialBrand", () => {
  const binding = {
    operationId: "op-1",
    purpose: "full",
    inputHash: "envelope-hash",
    contextId: "context-1",
    use: "generation",
    target: null,
  } as const;
  const request: SocialBrandRequest = { ...authorizedWorkspace, ...binding };
  function setup() {
    const input = contextInput();
    input.brief.workspaceId = workspaceId;
    const grant = {
      workspaceId,
      status: "confirmed",
      processing: "allowed",
      publicOutput: "allowed",
    } as const;
    const evidence: SocialBrandEvidence = {
      workspaceId,
      actorId,
      subject: input.brief.subject,
      platform: input.brief.platform,
      modes: ["brand_only", "rag"],
      binding,
      facts: input.facts.map((fact) => ({
        ...grant,
        fact,
        current: { ...fact.ref },
      })),
      rulePolicyVersion: "policy-1",
      rules: [
        {
          ...grant,
          current: ref("rule-1"),
          validFrom: null,
          validUntil: null,
          rule: {
            ref: ref("rule-1"),
            mandatory: true,
            enforcement: "semantic",
            externalText: "Be accurate",
            literal: null,
          },
        },
      ],
    };
    const execute = vi.fn().mockResolvedValue({
      rows: [{ workspaceId, brandId: input.brief.subject.brandId }],
    });
    const tx = { execute } as unknown as AppTx;
    const read = vi.fn<Parameters<typeof createSocialBrand>[0]>(
      async (_tx, _scope, key) =>
        key ? evidence : { ...evidence, binding: null },
    );
    const port = createSocialBrand(read, () => now);
    const provider = vi.fn();
    const dispatch = async (key = request) => {
      const { facts, rules, live: current } = await port.authorize(tx, key);
      const context = confirmedContext({
        ...input,
        facts,
        rules,
        mandatoryRuleFingerprint: current.mandatoryRuleFingerprint,
      });
      assertLive(context, { ...live(context), ...current }, now, true);
      provider(context);
      return context;
    };
    return { tx, evidence, read, port, provider, dispatch };
  }

  it("probes without dispatch and re-reads the confirmed facts and mandatory rules in the authorized transaction", async () => {
    const { tx, read, port, dispatch, provider } = setup();
    await expect(
      port.brand_confirmed_purposes(tx, authorizedWorkspace),
    ).resolves.toEqual(["brand_only", "rag"]);
    expect(provider).not.toHaveBeenCalled();
    const context = await dispatch();
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(
      tx,
      { workspaceId, actor: request.actor },
      request,
    );
    expect(requireWorkspaceInTransaction).toHaveBeenCalledWith(
      tx,
      request.actor,
      workspaceId,
      "member",
    );
    expect(context.facts).toEqual(contextInput().facts);
    expect(context.rules.map((rule) => rule.ref.id)).toEqual(["rule-1"]);
    expect(provider).toHaveBeenCalledOnce();
  });

  it("does not accept an operation binding on a readiness probe", async () => {
    const { read, evidence, port, tx } = setup();
    read.mockResolvedValue(evidence);
    await expect(
      port.brand_confirmed_purposes(tx, authorizedWorkspace),
    ).resolves.toEqual([]);
  });

  it("never infers social permission from ordinary Brand data", async () => {
    const { port, tx, read, dispatch, provider } = setup();
    read.mockResolvedValue(null);
    await expect(
      port.brand_confirmed_purposes(tx, authorizedWorkspace),
    ).resolves.toEqual([]);
    await expect(dispatch()).rejects.toThrow("SOURCE_QUARANTINED");
    expect(provider).not.toHaveBeenCalled();
  });

  it.each([
    ["unconfirmed", { status: "unconfirmed" }],
    ["revoked", { status: "revoked" }],
    ["unknown processing", { processing: "unknown" }],
    ["revoked public output", { publicOutput: "revoked" }],
  ] as const)(
    "rejects %s even when a saved fact still says allowed",
    async (_, change) => {
      const { port, tx, evidence, dispatch, provider } = setup();
      Object.assign(evidence.facts[0], change);
      await expect(
        port.brand_confirmed_purposes(tx, authorizedWorkspace),
      ).resolves.toEqual([]);
      await expect(dispatch()).rejects.toThrow("SOURCE_QUARANTINED");
      expect(provider).not.toHaveBeenCalled();
    },
  );

  it("honors revocation between readiness and dispatch, including mandatory rule rights", async () => {
    const { port, tx, evidence, dispatch, provider } = setup();
    expect(
      await port.brand_confirmed_purposes(tx, authorizedWorkspace),
    ).toContain("rag");
    evidence.rules[0].processing = "revoked";
    await expect(dispatch()).rejects.toThrow("SOURCE_QUARANTINED");
    expect(provider).not.toHaveBeenCalled();
  });

  it.each(["workspace", "fact", "rule", "actor"] as const)(
    "denies mismatched %s scope before dispatch",
    async (source) => {
      const { evidence, dispatch, provider } = setup();
      if (source === "workspace") evidence.workspaceId = "foreign";
      if (source === "fact") evidence.facts[1].workspaceId = "foreign";
      if (source === "rule") evidence.rules[0].workspaceId = "foreign";
      if (source === "actor") evidence.actorId = "foreign";
      await expect(dispatch()).rejects.toMatchObject({ status: 404 });
      expect(provider).not.toHaveBeenCalled();
    },
  );

  it("checks membership in a read-only probe and again at dispatch after revocation", async () => {
    const { port, read } = setup();
    const pg = new PGlite();
    try {
      await pg.exec(`
        create table identity_memberships (workspace_id uuid, user_id uuid);
        create table brand_profiles (workspace_id uuid, id text);
      `);
      await pg.query("insert into identity_memberships values ($1, $2)", [
        workspaceId,
        actorId,
      ]);
      await pg.query("insert into brand_profiles values ($1, $2)", [
        workspaceId,
        "brand-1",
      ]);
      const db = drizzle(pg);
      const probe = () =>
        db.transaction(
          (tx) =>
            port.brand_confirmed_purposes(
              tx as unknown as AppTx,
              authorizedWorkspace,
            ),
          { accessMode: "read only" },
        );
      const authorize = () =>
        db.transaction((tx) => port.authorize(tx as unknown as AppTx, request));
      await expect(probe()).resolves.toEqual(["brand_only", "rag"]);
      await expect(authorize()).resolves.toHaveProperty("facts");
      await pg.query("update identity_memberships set workspace_id = $1", [
        actorId,
      ]);
      read.mockClear();
      await expect(probe()).resolves.toEqual([]);
      await expect(authorize()).rejects.toThrow("BRAND_CONTEXT_REQUIRED");
      expect(read).not.toHaveBeenCalled();
    } finally {
      await pg.close();
    }
  }, 15000);

  it.each(["revision", "permissionVersion", "contentHash"] as const)(
    "rechecks the live %s against the attestation",
    async (field) => {
      const { evidence, dispatch, provider } = setup();
      evidence.facts[0].current[field] = "changed";
      await expect(dispatch()).rejects.toThrow("CONTEXT_STALE");
      expect(provider).not.toHaveBeenCalled();
    },
  );

  it("checks effective times and scoped mandatory rule additions against an older context", async () => {
    const { port, tx, evidence, dispatch, provider } = setup();
    evidence.facts[0].fact.validUntil = new Date(now).toISOString();
    await expect(dispatch()).rejects.toThrow("FACT_EXPIRED");
    evidence.facts[0].fact.validUntil = null;
    evidence.rules[0].validFrom = new Date(now + 1).toISOString();
    await expect(dispatch()).rejects.toThrow("MANDATORY_RULE_UNAVAILABLE");
    expect(provider).not.toHaveBeenCalled();
    const [rule] = evidence.rules.splice(0);
    const context = await dispatch();
    evidence.rules.push({ ...rule, validFrom: new Date(now).toISOString() });
    const current = await port.authorize(tx, request);
    expect(() =>
      assertLive(context, { ...live(context), ...current.live }, now, true),
    ).toThrow("CONTEXT_STALE");
  });

  it("rejects conflicting live permissions for the same source", async () => {
    const { dispatch } = setup();
    const context = await dispatch();
    const current = live(context);
    current.facts.push({ ...current.facts[0], permitted: false });
    expect(() => assertLive(context, current, now, true)).toThrow(
      "SOURCE_QUARANTINED",
    );
  });

  it("binds recovery to its original envelope and exact target, never to generation", async () => {
    const { tx, evidence, port, dispatch, provider } = setup();
    const recovery = {
      ...binding,
      use: "revision_recovery",
      purpose: "recovery_prepare",
      target: {
        variantId: "v",
        revisionId: "r",
        textHash: "hash",
        selectionVersion: 2,
      },
    } as const;
    evidence.binding = recovery;
    const key = { ...request, ...recovery };
    await expect(port.authorize(tx, key)).resolves.toHaveProperty("facts");
    await expect(dispatch({ ...key, purpose: "full" })).rejects.toThrow(
      "CONTEXT_USE_MISMATCH",
    );
    await expect(dispatch({ ...key, inputHash: "other" })).rejects.toThrow(
      "CONTEXT_USE_MISMATCH",
    );
    await expect(
      dispatch({ ...key, target: { ...key.target, selectionVersion: 3 } }),
    ).rejects.toThrow("CONTEXT_USE_MISMATCH");
    expect(provider).not.toHaveBeenCalled();
  });
});
