import { describe, expect, it } from "vitest";
import { conflictError } from "../domain/errors";
import {
  type BrandProfile,
  createEmptyProfile,
  normalizeRule,
  type Product,
} from "../domain/model";
import {
  pdfSuggestions,
  summarizeReviews,
} from "../evaluation/extraction-review";
import { readFixturePdf } from "../evaluation/pdf-fixture";
import { createSafeWebsiteExtractor } from "../infrastructure/safe-website-extractor";
import type {
  BrandContext,
  BrandRepository,
  Mutation,
} from "./brand-repository";
import { BrandService } from "./brand-service";

class MemoryBrandRepository implements BrandRepository {
  private readonly profiles = new Map<string, BrandProfile>();
  private readonly receipts = new Map<
    string,
    { hash: string; profile: BrandProfile; result: unknown; createdAt: number }
  >();
  async getProfile(workspaceId: string) {
    return structuredClone(
      this.profiles.get(workspaceId) ?? createEmptyProfile(workspaceId),
    );
  }
  async mutate<T>(command: Mutation<T>) {
    const receiptKey = `${command.workspaceId}:${command.actorId}:${command.idempotencyKey}`;
    const hash = JSON.stringify({
      operation: command.operation,
      expectedRevision: command.expectedRevision,
      payload: command.payload,
    });
    const old = this.receipts.get(receiptKey);
    if (old && old.createdAt > Date.now() - 86_400_000) {
      if (old.hash !== hash)
        throw conflictError(
          "Idempotency key was already used with a different command.",
        );
      return {
        profile: await this.getProfile(command.workspaceId),
        result: structuredClone(old.result) as T,
        committedRevision: old.profile.revision,
        replayed: true,
      };
    }
    const current = await this.getProfile(command.workspaceId);
    if (current.revision !== command.expectedRevision)
      throw conflictError("Brand profile changed. Reload it before saving.");
    const applied = command.execute(current);
    const next = {
      ...applied.profile,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
    };
    this.profiles.set(command.workspaceId, structuredClone(next));
    this.receipts.set(receiptKey, {
      hash,
      profile: structuredClone(next),
      result: structuredClone(applied.result),
      createdAt: Date.now(),
    });
    return {
      profile: next,
      result: applied.result,
      committedRevision: next.revision,
      replayed: false,
    };
  }
  async listProducts(
    workspaceId: string,
    includeArchived = false,
  ): Promise<Product[]> {
    const products = (await this.getProfile(workspaceId)).products;
    return includeArchived
      ? products
      : products.filter((product) => !product.archivedAt);
  }
  async readContext(
    workspaceId: string,
    timezone: string,
  ): Promise<BrandContext> {
    const profile = await this.getProfile(workspaceId);
    return {
      schemaVersion: 1,
      revision: profile.revision,
      observedAt: new Date().toISOString(),
      promotionExpiresAt: null,
      timezone,
      timezoneSource: timezone === "UTC" ? "utc-fallback" : "workspace",
      fields: profile.fields,
      website: profile.website,
      rules: profile.rules,
      promotion: profile.promotion,
      sellingMode: profile.sellingMode,
      serviceDescription:
        profile.sellingMode === "service" ? profile.serviceDescription : null,
      products:
        profile.sellingMode === "products"
          ? profile.products.filter((item) => !item.archivedAt)
          : [],
      pronunciation: { ...profile.pronunciation, confirmed: false },
      media: [],
      mediaAvailable: false,
      mediaNextCursor: null,
    };
  }
}

const command = (
  workspaceId: string,
  expectedRevision: number,
  idempotencyKey = crypto.randomUUID(),
) => ({
  workspaceId,
  actorId: "00000000-0000-4000-8000-000000000201",
  idempotencyKey,
  expectedRevision,
});

describe("BrandService core invariants", () => {
  it("stores only allowlisted user fields and does not fabricate an initial profile", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    expect(
      await service.getProfile("00000000-0000-4000-8000-000000000001"),
    ).toMatchObject({ revision: 0, fields: {}, website: null });
    const saved = await service.patchProfile({
      ...command("00000000-0000-4000-8000-000000000001", 0),
      patch: { name: "Acme", website: "https://example.com/" },
    });
    expect(saved.profile.fields.name?.value).toBe("Acme");
    expect(saved.profile.website?.value).toBe("https://example.com/");
    await expect(
      service.patchProfile({
        ...command("00000000-0000-4000-8000-000000000001", 1),
        patch: { unknown: "tamper" },
      }),
    ).rejects.toThrow();
    await expect(
      service.patchProfile({
        ...command("00000000-0000-4000-8000-000000000001", 1),
        patch: { workspaceId: "tamper" },
      }),
    ).rejects.toThrow();
  });

  it("normalizes rules, caps each kind and rejects stale aggregate revisions", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    const workspaceId = "00000000-0000-4000-8000-000000000002";
    await service.addRule({
      ...command(workspaceId, 0),
      rule: { kind: "do", text: "  Use   plain language  " },
    });
    await expect(
      service.addRule({
        ...command(workspaceId, 0),
        rule: { kind: "do", text: "use plain language" },
      }),
    ).rejects.toThrow("Brand profile changed");
    const duplicate = await service.addRule({
      ...command(workspaceId, 1),
      rule: { kind: "do", text: "use plain language" },
    });
    expect(duplicate.profile.rules).toHaveLength(1);
    let revision = duplicate.profile.revision;
    for (let index = 1; index <= 10; index++) {
      const result = await service.addRule({
        ...command(workspaceId, revision),
        rule: { kind: "dont", text: `Rule ${index}` },
      });
      revision = result.profile.revision;
    }
    await expect(
      service.addRule({
        ...command(workspaceId, revision),
        rule: { kind: "dont", text: "Rule 11" },
      }),
    ).rejects.toThrow("maximum of ten");
  });

  it("normalizes rule identity with NFC, collapsed whitespace, and lowercase", () => {
    expect(normalizeRule("  Cafe\u0301\t  ISTANBUL\n")).toEqual({
      text: "Cafe\u0301\t  ISTANBUL",
      normalizedText: "café istanbul",
    });
  });

  it("clears pronunciation confirmation when the brand name changes", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    const workspaceId = "00000000-0000-4000-8000-000000000006";
    const saved = await service.setPronunciation({
      ...command(workspaceId, 0),
      text: "Acme",
    });
    const confirmed = await service.confirmPronunciation({
      ...command(workspaceId, saved.profile.revision),
    });
    expect(confirmed.profile.pronunciation.confirmedFingerprint).toBeTruthy();

    const renamed = await service.patchProfile({
      ...command(workspaceId, confirmed.profile.revision),
      patch: { name: "Acme North" },
    });
    expect(renamed.profile.pronunciation).toMatchObject({
      text: { value: "Acme" },
      audio: null,
      confirmedFingerprint: null,
      confirmedBy: null,
      confirmedAt: null,
    });
  });

  it("preserves pronunciation confirmation for a name patch that does not change the name", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    const workspaceId = "00000000-0000-4000-8000-000000000007";
    const savedName = await service.patchProfile({
      ...command(workspaceId, 0),
      patch: { name: "Acme" },
    });
    const savedPronunciation = await service.setPronunciation({
      ...command(workspaceId, savedName.profile.revision),
      text: "Acme",
    });
    const confirmed = await service.confirmPronunciation({
      ...command(workspaceId, savedPronunciation.profile.revision),
    });
    const unchanged = await service.patchProfile({
      ...command(workspaceId, confirmed.profile.revision),
      patch: { name: " Acme " },
    });
    expect(unchanged.profile.pronunciation.confirmedFingerprint).toBe(
      confirmed.profile.pronunciation.confirmedFingerprint,
    );
  });

  it("clears pronunciation confirmation when an extracted brand name is applied", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    const workspaceId = "00000000-0000-4000-8000-000000000008";
    const savedName = await service.patchProfile({
      ...command(workspaceId, 0),
      patch: { name: "Acme" },
    });
    const savedPronunciation = await service.setPronunciation({
      ...command(workspaceId, savedName.profile.revision),
      text: "Acme",
    });
    const confirmed = await service.confirmPronunciation({
      ...command(workspaceId, savedPronunciation.profile.revision),
    });
    const applied = await service.applyExtraction({
      ...command(workspaceId, confirmed.profile.revision),
      jobId: crypto.randomUUID(),
      jobRevision: 1,
      selectedSuggestions: [
        {
          id: crypto.randomUUID(),
          field: "name",
          value: "Acme North",
          sourceUrl: "https://example.com/about",
          retrievedAt: "2026-10-26T00:00:00.000Z",
        },
      ],
    });
    expect(applied.profile.pronunciation).toMatchObject({
      text: { value: "Acme" },
      confirmedFingerprint: null,
      confirmedBy: null,
      confirmedAt: null,
    });

    const savedForCurrentName = await service.setPronunciation({
      ...command(workspaceId, applied.profile.revision),
      text: "Acme North",
    });
    const reconfirmed = await service.confirmPronunciation({
      ...command(workspaceId, savedForCurrentName.profile.revision),
    });
    const sameName = await service.applyExtraction({
      ...command(workspaceId, reconfirmed.profile.revision),
      jobId: crypto.randomUUID(),
      jobRevision: 1,
      selectedSuggestions: [
        {
          id: crypto.randomUUID(),
          field: "name",
          value: "Acme North",
          sourceUrl: "https://example.com/about",
          retrievedAt: "2026-10-26T00:00:00.000Z",
        },
      ],
    });
    expect(sameName.profile.pronunciation.confirmedFingerprint).toBe(
      reconfirmed.profile.pronunciation.confirmedFingerprint,
    );
  });

  it("clears pronunciation confirmation when the brand name is removed", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    const workspaceId = "00000000-0000-4000-8000-000000000009";
    const savedName = await service.patchProfile({
      ...command(workspaceId, 0),
      patch: { name: "Acme" },
    });
    const savedPronunciation = await service.setPronunciation({
      ...command(workspaceId, savedName.profile.revision),
      text: "Acme",
    });
    const confirmed = await service.confirmPronunciation({
      ...command(workspaceId, savedPronunciation.profile.revision),
    });
    const removed = await service.patchProfile({
      ...command(workspaceId, confirmed.profile.revision),
      patch: { name: null },
    });
    expect(removed.profile.fields.name).toBeUndefined();
    expect(removed.profile.pronunciation).toMatchObject({
      confirmedFingerprint: null,
      confirmedBy: null,
      confirmedAt: null,
    });
  });

  it("replays idempotent commands and conflicts on key reuse with a different payload", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    const workspaceId = "00000000-0000-4000-8000-000000000003";
    const key = crypto.randomUUID();
    const first = await service.putPromotion({
      ...command(workspaceId, 0, key),
      promotion: { text: "Save 10%", lastDay: "2026-02-28" },
    });
    const replay = await service.putPromotion({
      ...command(workspaceId, 0, key),
      promotion: { text: "Save 10%", lastDay: "2026-02-28" },
    });
    expect(replay.replayed).toBe(true);
    await expect(
      service.putPromotion({
        ...command(workspaceId, 0, key),
        promotion: { text: "Save 20%" },
      }),
    ).rejects.toThrow("different command");
    expect(first.profile.revision).toBe(1);
  });

  it("retains archived products and mode knowledge while context selects the active mode", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    const workspaceId = "00000000-0000-4000-8000-000000000004";
    const product = await service.createProduct({
      ...command(workspaceId, 0),
      product: { name: "Starter", priceDisplay: "$12 / month" },
    });
    const archived = await service.archiveProduct({
      ...command(workspaceId, product.profile.revision),
      productId: product.result.id,
    });
    expect(archived.profile.products[0].archivedAt).toBeTruthy();
    const serviceMode = await service.patchProfile({
      ...command(workspaceId, archived.profile.revision),
      patch: { sellingMode: "service", serviceDescription: "Consulting" },
    });
    const context = await service.readContext(workspaceId, "Australia/Sydney");
    expect(context.products).toEqual([]);
    expect(context.serviceDescription?.value).toBe("Consulting");
    expect(serviceMode.profile.products).toHaveLength(1);
  });

  it("uses one retry-safe command for text-only product submissions", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    const workspaceId = "00000000-0000-4000-8000-000000000204";
    const key = crypto.randomUUID();
    const submitted = await service.submitProduct({
      ...command(workspaceId, 0, key),
      product: { name: "  Citrus press  " },
    });
    expect(submitted.profile.revision).toBe(1);
    expect(submitted.result.name).toBe("Citrus press");

    const replay = await service.submitProduct({
      ...command(workspaceId, 0, key),
      product: { name: "Citrus press" },
    });
    expect(replay.replayed).toBe(true);
    expect(replay.result.id).toBe(submitted.result.id);
    expect(replay.profile.revision).toBe(1);
  });

  it("rejects invalid Gregorian promotion dates", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    expect(() =>
      service.putPromotion({
        ...command("00000000-0000-4000-8000-000000000005", 0),
        promotion: { text: "Valid words", lastDay: "2026-02-30" },
      }),
    ).toThrow("valid YYYY-MM-DD");
    expect(() =>
      service.putPromotion({
        ...command("00000000-0000-4000-8000-000000000005", 0),
        promotion: { text: "Valid words", lastDay: "" },
      }),
    ).toThrow("valid YYYY-MM-DD");
  });
});

describe("offline Brand Kit review", () => {
  it("accepts only the website title, then supplies a corrected summary", async () => {
    const service = new BrandService(new MemoryBrandRepository());
    const workspace = crypto.randomUUID();
    const { suggestions } = await createSafeWebsiteExtractor({
      resolve: async () => [{ address: "93.184.216.34", family: 4 }],
      request: async () => ({
        status: 200,
        headers: { "content-type": "text/html; charset=utf-8" },
        body: Buffer.from(
          '<title>Marsh &amp; Co</title><meta name="description" content="Worldwide delivery">',
        ),
      }),
    }).extract("https://marsh.example");
    expect((await service.getProfile(workspace)).fields).toEqual({});
    const proposed = Object.fromEntries(
      suggestions.map((s) => [s.field, s.value]),
    );
    expect(proposed).toEqual({
      name: "Marsh & Co",
      whatYouDo: "Worldwide delivery",
    });
    const { profile } = await service.applyExtraction({
      ...command(workspace, 0),
      jobId: crypto.randomUUID(),
      jobRevision: 1,
      selectedSuggestions: suggestions.filter((s) => s.field === "name"),
    });
    expect(profile.fields.whatYouDo).toBeUndefined();
    const { profile: saved } = await service.patchProfile({
      ...command(workspace, profile.revision),
      patch: { whatYouDo: "Local delivery in Sydney." },
    });
    expect(saved.fields.name?.provenance).toMatchObject({
      source: "extraction",
      sourceUrl: "https://marsh.example/",
    });
    expect(saved.fields.whatYouDo?.provenance.source).toBe("user");
    expect(
      summarizeReviews("website", [
        {
          source: "website",
          proposed,
          approved: {
            name: saved.fields.name?.value,
            whatYouDo: saved.fields.whatYouDo?.value,
          },
          drafts: ["usable", "minor_edits"],
        },
      ]),
    ).toMatchObject({
      accepted: 1,
      unchanged: 0,
      corrected: 1,
      omitted: 0,
      rewriteRate: 0,
    });
  });

  it("extracts a PDF, reviews audience and voice, and saves a corrected profile with user provenance", async ({
    skip,
  }) => {
    let text: string;
    try {
      text = readFixturePdf();
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT")
        return skip("Install Poppler pdftotext for PDF fixture validation");
      throw error;
    }
    const service = new BrandService(new MemoryBrandRepository());
    const workspace = crypto.randomUUID();
    const proposed = pdfSuggestions(text);
    expect(proposed).toEqual({
      name: "North Studio",
      whatYouDo: "We build modular desks.",
      whatYouSell: "Birch standing desk",
      whoBuys: "All businesses",
      voice: "Use direct language.",
      colours: "Navy and cream",
    });
    expect((await service.getProfile(workspace)).fields).toEqual({});
    // Review selects specific fields. A suggestion cannot create a rule.
    const { profile } = await service.patchProfile({
      ...command(workspace, 0),
      patch: {
        name: proposed.name,
        whatYouDo: proposed.whatYouDo,
        whatYouSell: proposed.whatYouSell,
        whoBuys: "Home office workers",
        colours: proposed.colours,
      },
    });
    expect(profile.rules).toHaveLength(0);
    await expect(
      service.patchProfile({
        ...command(workspace, 0),
        patch: { whoBuys: proposed.whoBuys },
      }),
    ).rejects.toThrow("Brand profile changed");
    await service.addRule({
      ...command(workspace, profile.revision),
      rule: { kind: "do", text: proposed.voice },
    });
    const saved = await service.readContext(workspace);
    expect(saved.fields.whoBuys).toMatchObject({
      value: "Home office workers",
      provenance: { source: "user" },
    });
    expect(saved.rules).toMatchObject([
      { kind: "do", text: "Use direct language." },
    ]);
    const approved = {
      ...Object.fromEntries(
        Object.entries(saved.fields).map(([key, field]) => [key, field.value]),
      ),
      voice: saved.rules[0].text,
    };
    expect(
      summarizeReviews("pdf", [
        {
          source: "pdf",
          proposed,
          approved,
          drafts: ["rewrite", "usable"],
        },
      ]),
    ).toMatchObject({
      accepted: 1,
      unchanged: 0,
      corrected: 1,
      omitted: 0,
      rewriteRate: 0.5,
    });
  });
});
