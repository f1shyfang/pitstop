import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, vi } from "vitest";
import { formats as studioFormats } from "@/components/fastlane/data";
import { IdentityError } from "@/lib/api/errors";
import type { CreativeTransaction } from "../domain/contracts";
import type {
  RenderCapability,
  RenderInput,
  RenderOutput,
  RenderPort,
  RenderResolvedSource,
  RenderSource,
  RenderTimeline,
} from "../domain/render-contract";
import { createPostgresGenerationAccess } from "../infrastructure/generation-access";
import { createPrivateOutputMaterializer } from "../infrastructure/output-materializer";
import type { CreativeSql } from "../infrastructure/postgres-creative-repository";
import { createPostgresGenerationRepository } from "../infrastructure/postgres-generation-repository";
import {
  renderRegistry,
  resolveRenderEntry,
  resolveRenderEntryForMode,
} from "../infrastructure/render/registry";
import {
  createGenerationRunner,
  createGenerationService,
  type GenerationBillingPort,
  GenerationConflictError,
  type GenerationJob,
  GenerationLeaseLostError,
  type GenerationRenderPort,
  type GenerationRepository,
  type GenerationTerminalSettlementPort,
  GenerationUnavailableError,
  GenerationValidationError,
  type GenerationWorkItem,
  generationRequestSchema,
} from "./generation-jobs";

const workspaceId = "10000000-0000-4000-8000-000000000001";
const actorId = "10000000-0000-4000-8000-000000000002";
const variantId = "10000000-0000-4000-8000-000000000003";
const annotationRevisionId = "10000000-0000-4000-8000-000000000004";

function service(canonicalInput: Record<string, unknown>) {
  return createGenerationService({
    repository: {} as GenerationRepository,
    access: {
      resolveAndAuthorize: vi.fn(async () => ({
        canonicalInput,
        authorizedSources: { media: [] },
      })),
      revalidateBeforeDispatch: vi.fn(async () => true),
    },
    capabilities: {
      resolve: vi.fn(async () => ({ enabled: true, version: "capability-v1" })),
    },
    billing: {
      quote: vi.fn(),
      reserve: vi.fn(),
      capture: vi.fn(),
      release: vi.fn(),
      lookup: vi.fn(),
    },
  });
}

const request = {
  operation: "image" as const,
  creativeId: "10000000-0000-4000-8000-000000000005",
  variantId,
  formatKey: "ai",
  modeKey: "ai:image" as const,
  model: "client-model",
  prompt: "A useful, safe prompt",
  options: { aspectRatio: "1:1" as const },
  annotationRevisionId,
  inspiration: [],
  media: [],
  sets: [],
};

describe("slideshow and words-over-clip generation inputs", () => {
  it("freezes ordered slideshow inputs across approval replay and preserves words-over-clip quote inputs", async () => {
    const db = new PGlite();
    try {
      await db.exec(
        await readFile(
          new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
          "utf8",
        ),
      );
      // The quote repository also reads later funding and preparation columns.
      await db.exec(`
        ALTER TABLE creative_quotes
          ADD COLUMN generation_funding_protocol text,
          ADD COLUMN pilot_grant_id uuid,
          ADD COLUMN pilot_policy_version text,
          ADD COLUMN pilot_policy_hash text,
          ADD COLUMN brand_preparation_id uuid
      `);
      const sql: CreativeSql = {
        async unsafe<T extends Record<string, unknown>>(
          query: string,
          values: readonly unknown[] = [],
        ) {
          return (await db.query<T>(query, [...values])).rows;
        },
        async begin(run) {
          return run(this);
        },
        async withServiceWorkspace(_workspaceId, _actorId, run) {
          return run(this);
        },
      };
      const creativeId = request.creativeId;
      const setId = "20000000-0000-4000-8000-000000000001";
      const image = (version: number) => ({
        assetId: `30000000-0000-4000-8000-00000000000${version}`,
        version,
      });
      const media = [image(2), image(1)] as const;
      const members = [image(4), image(3)] as const;
      const caption = "  Café — opening frame\nClosing frame:  Merci!  ";
      await sql.unsafe(
        `INSERT INTO creative_creatives(id,workspace_id,created_by,updated_by,title,format_key,mode_key)
         VALUES($1,$2,$3,$3,'Slideshow','slideshow','slideshow')`,
        [creativeId, workspaceId, actorId],
      );
      await sql.unsafe(
        `INSERT INTO creative_variants(id,workspace_id,creative_id,created_by) VALUES($1,$2,$3,$4)`,
        [variantId, workspaceId, creativeId, actorId],
      );
      await sql.unsafe(
        `INSERT INTO creative_annotation_revisions(id,workspace_id,variant_id,revision,caption,edited_by)
         VALUES($1,$2,$3,1,$4,$5)`,
        [annotationRevisionId, workspaceId, variantId, caption, actorId],
      );
      for (const asset of [media[1], media[0], members[1], members[0]]) {
        await sql.unsafe(
          `INSERT INTO creative_media(id,workspace_id,created_by,object_key,storage_version,context,
             declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,expires_at,version)
           VALUES($1,$2,$3,$1::uuid::text,'storage-v1','slideshow_member',
             128,128,'image/png',repeat('a',64),16,16,'ready','complete','committed',now()+interval '1 year',$4)`,
          [asset.assetId, workspaceId, actorId, asset.version],
        );
      }
      await sql.unsafe(
        `INSERT INTO creative_sets(id,workspace_id,created_by,name,media_type,version)
         VALUES($1,$2,$3,'End cards','image',5)`,
        [setId, workspaceId, actorId],
      );
      await sql.unsafe(
        `INSERT INTO creative_set_members(workspace_id,set_id,media_id,media_version,position)
         VALUES($1,$2,$3,$4,1),($1,$2,$5,$6,0)`,
        [
          workspaceId,
          setId,
          members[1].assetId,
          members[1].version,
          members[0].assetId,
          members[0].version,
        ],
      );

      const now = new Date("2026-12-01T00:00:00Z");
      const reserveForApproval = vi.fn(async () => ({
        status: "reserved" as const,
        reservationId: "test-reservation",
      }));
      const access = createPostgresGenerationAccess(sql);
      const tx = {
        ...sql,
        appTx: {},
        workspaceContext: { workspaceId, actor: { userId: actorId } },
      } as unknown as CreativeTransaction;
      const useCase = createGenerationService({
        repository: createPostgresGenerationRepository(sql),
        access,
        capabilities: {
          resolve: vi.fn(async () => ({
            enabled: true,
            version: "test-renderer-v1",
          })),
        },
        billing: {
          quote: vi.fn(async () => ({
            quoteId: "test-billing-quote",
            price: {},
            expiresAt: new Date("2026-12-02T00:00:00Z"),
          })),
          reserveForApproval,
          reserve: vi.fn(),
          capture: vi.fn(),
          release: vi.fn(),
          lookup: vi.fn(),
        },
        now: () => now,
      });
      const generationRequest = generationRequestSchema.parse({
        ...request,
        operation: "video",
        formatKey: "slideshow",
        modeKey: "slideshow",
        prompt: "  Café opens.\nThen:  Merci!  ",
        options: { captionStyle: "Off", language: "fr" },
        media,
        sets: [{ setId, version: 5, members }],
      });
      const prepare = (input = generationRequest) =>
        useCase.prepareQuote({ tx, workspaceId, actorId, request: input });
      const prepared = await prepare();
      expect((await prepare()).inputHash).toBe(prepared.inputHash);
      expect(
        (await prepare({ ...generationRequest, media: [...media].reverse() }))
          .inputHash,
      ).not.toBe(prepared.inputHash);
      await expect(
        prepare({
          ...generationRequest,
          sets: [{ setId, version: 5, members: [...members].reverse() }],
        }),
      ).rejects.toThrow("Selected media set members changed");
      await expect(
        prepare({
          ...generationRequest,
          media: [{ ...media[0], version: 9 }, media[1]],
        }),
      ).rejects.toThrow("Selected media changed or is unavailable");

      const issued = await useCase.issueQuote(prepared, tx);
      const quote = await useCase.persistQuote(tx, issued);
      const quoteId = quote.quoteId;
      if (!quoteId) throw new Error("Test quote was not saved");
      const approval = {
        tx,
        workspaceId,
        actorId,
        quoteId,
        approved: true,
        idempotencyKey: "slideshow-approval-replay",
      };
      const job = await db.transaction(async (transaction) =>
        useCase.approve({
          ...approval,
          tx: {
            ...tx,
            async unsafe<T extends Record<string, unknown>>(
              query: string,
              values: readonly unknown[] = [],
            ) {
              return (await transaction.query<T>(query, [...values])).rows;
            },
          },
        }),
      );
      await expect(useCase.approve(approval)).resolves.toEqual({
        ...job,
        reused: true,
      });
      expect(reserveForApproval).toHaveBeenCalledTimes(1);

      const { rows } = await db.query<{
        input_snapshot: Record<string, unknown>;
        input_hash: string;
      }>(
        "SELECT input_snapshot,input_hash FROM creative_jobs WHERE quote_id=$1",
        [quoteId],
      );
      expect(rows).toEqual([
        { input_snapshot: prepared.snapshot, input_hash: prepared.inputHash },
      ]);
      const [storedJob] = rows;
      if (!storedJob) throw new Error("Approved job snapshot is missing");
      const snapshot = storedJob.input_snapshot;
      const imageMetadata = ({
        assetId,
        version,
      }: ReturnType<typeof image>) => ({
        id: assetId,
        version,
        mime: "image/png",
        durationMs: null,
      });
      expect(snapshot).toMatchObject({
        formatKey: "slideshow",
        modeKey: "slideshow",
        prompt: "Café opens.\nThen:  Merci!",
        options: { captionStyle: "Off", language: "fr" },
        references: {
          annotation: { id: annotationRevisionId, caption },
          media: media.map(imageMetadata),
          sets: [
            { id: setId, version: 5, members: members.map(imageMetadata) },
          ],
        },
      });
      await expect(
        access.revalidateBeforeDispatch({ workspaceId, actorId, snapshot }),
      ).resolves.toBe(true);

      const clipId = "30000000-0000-4000-8000-000000000005";
      await sql.unsafe(
        `INSERT INTO creative_media(id,workspace_id,created_by,object_key,storage_version,context,
           declared_bytes,byte_size,mime,checksum_sha256,width,height,duration_ms,status,upload_state,quota_state,expires_at,version)
         VALUES($1,$2,$3,'clip','storage-v1','composer',
           512,512,'video/mp4',repeat('b',64),720,1280,15000,'ready','complete','committed',now()+interval '1 year',6)`,
        [clipId, workspaceId, actorId],
      );
      const clipQuote = await prepare(
        generationRequestSchema.parse({
          formatKey: "on-a-walk",
          modeKey: "video",
          operation: "video",
          model: "test-clip",
          prompt: "Walk with me.\nCafé at the corner.",
          options: { captionStyle: "Outline", durationSeconds: 15 },
          media: [{ assetId: clipId, version: 6 }],
        }),
      );
      expect(clipQuote.snapshot).toMatchObject({
        prompt: "Walk with me.\nCafé at the corner.",
        references: {
          media: [
            { id: clipId, version: 6, mime: "video/mp4", durationMs: 15_000 },
          ],
          sets: [],
        },
      });
      expect(clipQuote.snapshot).toHaveProperty("options", {
        captionStyle: "Outline",
        durationSeconds: 15,
      });
    } finally {
      await db.close();
    }
  });

  it.each([
    ["slideshow", "slideshow"],
    ["wall-of-text", "video"],
    ["cutting-fruit", "video"],
    ["on-a-walk", "video"],
    ["netflix-documentary", "video"],
  ] as const)(
    "blocks unavailable %s before source authorization or billing",
    async (formatKey, modeKey) => {
      const resolveAndAuthorize = vi.fn();
      const quote = vi.fn();
      const useCase = createGenerationService({
        repository: {} as GenerationRepository,
        access: { resolveAndAuthorize, revalidateBeforeDispatch: vi.fn() },
        capabilities: {
          resolve: vi.fn(async () => ({
            enabled: false,
            version: "unavailable",
            reason: "This generation format is unavailable.",
          })),
        },
        billing: {
          quote,
          reserve: vi.fn(),
          capture: vi.fn(),
          release: vi.fn(),
          lookup: vi.fn(),
        },
      });
      const input = {
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request: generationRequestSchema.parse({
          operation: "video",
          formatKey,
          modeKey,
          model: "replicate-video",
          prompt: "Keep this caption.\nKeep this line too.",
          options: { captionStyle: "Outline" },
          media: [
            { assetId: "30000000-0000-4000-8000-000000000001", version: 2 },
          ],
        }),
      };
      await expect(useCase.prepareQuote(input)).rejects.toBeInstanceOf(
        formatKey === "wall-of-text"
          ? GenerationValidationError
          : GenerationUnavailableError,
      );
      expect(resolveAndAuthorize).not.toHaveBeenCalled();
      expect(quote).not.toHaveBeenCalled();
    },
  );
});

describe("generation quote snapshot", () => {
  it("requires the access adapter to return the exact annotation revision for a selected variant", async () => {
    const useCase = service({
      operation: "image",
      model: "server-model",
      prompt: "canonical prompt",
      options: {},
    });
    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request,
      }),
    ).rejects.toBeInstanceOf(GenerationValidationError);
  });

  it("rejects a stale client revision and only snapshots canonical server input", async () => {
    const useCase = service({
      operation: "image",
      model: "server-model",
      prompt: "canonical prompt",
      options: { aspectRatio: "16:9" },
      annotationRevisionId,
      selectedVariantId: variantId,
    });
    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request: {
          ...request,
          annotationRevisionId: "20000000-0000-4000-8000-000000000004",
        },
      }),
    ).rejects.toBeInstanceOf(GenerationConflictError);

    const prepared = await useCase.prepareQuote({
      tx: {} as CreativeTransaction,
      workspaceId,
      actorId,
      request,
    });
    expect(prepared.snapshot).toMatchObject({
      model: "server-model",
      prompt: "canonical prompt",
      annotationRevisionId,
      references: { media: [] },
    });
    expect(prepared.snapshot).not.toHaveProperty("request");
    expect(prepared.snapshot).not.toHaveProperty("rawPrompt");
  });

  it("reuses a frozen Brand preparation and never resolves a new snapshot for the same key", async () => {
    const frozen = {
      operation: "image",
      references: {
        brand: {
          schemaVersion: 2,
          workspaceId,
          knowledgeRevision: 7,
          capturedAt: "2026-01-01T00:00:00.000Z",
          contentHash: "a".repeat(64),
        },
      },
    };
    const findBrandPreparation = vi.fn(async () => ({
      id: "30000000-0000-4000-8000-000000000001",
      snapshot: frozen,
      inputHash: "b".repeat(64),
      capabilityVersion: "cap-v1",
      status: "prepared",
      quote: null,
    }));
    const resolveAndAuthorize = vi.fn();
    const useCase = createGenerationService({
      repository: {
        findBrandPreparation,
        getOrCreateBrandPreparation: vi.fn(),
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize,
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({
          enabled: true,
          version: "new-capability",
        })),
      },
      billing: {
        quote: vi.fn(),
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    const prepared = await useCase.prepareQuote({
      tx: {} as CreativeTransaction,
      workspaceId,
      actorId,
      request: {
        ...request,
        variantId: undefined,
        annotationRevisionId: undefined,
        brandRef: { id: workspaceId, version: "7" },
      },
      idempotencyKey: "brand-prepare-001",
    });
    expect(prepared).toMatchObject({
      preparationId: "30000000-0000-4000-8000-000000000001",
      snapshot: frozen,
      inputHash: "b".repeat(64),
      capabilityVersion: "cap-v1",
    });
    expect(resolveAndAuthorize).not.toHaveBeenCalled();
  });

  it("returns an expiry marker so the transaction can commit the durable expiry transition", async () => {
    const capabilityResolve = vi.fn(async () => ({
      enabled: false,
      version: "disabled",
    }));
    const useCase = createGenerationService({
      repository: {
        findBrandPreparation: vi.fn(async () => ({
          id: "30000000-0000-4000-8000-000000000001",
          snapshot: {},
          inputHash: "b".repeat(64),
          capabilityVersion: "cap-v1",
          status: "expired",
          quote: null,
        })),
        getOrCreateBrandPreparation: vi.fn(),
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: { resolve: capabilityResolve },
      billing: {
        quote: vi.fn(),
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    const prepared = await useCase.prepareQuote({
      tx: {} as CreativeTransaction,
      workspaceId,
      actorId,
      request: {
        ...request,
        variantId: undefined,
        annotationRevisionId: undefined,
        brandRef: { id: workspaceId, version: "7" },
      },
      idempotencyKey: "brand-prepare-expired",
    });
    expect(prepared).toMatchObject({ preparationError: "expired" });
    expect(capabilityResolve).not.toHaveBeenCalled();
  });

  it("does not quote a captured Brand snapshot with media the provider cannot accept", async () => {
    const getOrCreateBrandPreparation = vi.fn();
    const useCase = createGenerationService({
      repository: {
        getOrCreateBrandPreparation,
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(async () => ({
          canonicalInput: {
            operation: "image",
            prompt: "Use the product photo",
          },
          authorizedSources: {
            media: [],
            sets: [],
            brand: {
              schemaVersion: 2,
              media: {
                completeness: "complete",
                assets: [{ assetId: "asset-1", version: "1" }],
              },
            },
          },
        })),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: vi.fn(),
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request: {
          ...request,
          variantId: undefined,
          annotationRevisionId: undefined,
          brandRef: { id: workspaceId, version: "3" },
        },
        idempotencyKey: "brand-media-unsupported-01",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(getOrCreateBrandPreparation).not.toHaveBeenCalled();
  });

  it("prepares only immutable captured media metadata when the reference port approves", async () => {
    const mediaAsset = {
      assetId: "10000000-0000-4000-8000-000000000099",
      version: "2",
      mimeType: "image/png",
      measuredBytes: 128,
    };
    const brand = {
      schemaVersion: 2,
      workspaceId,
      knowledgeRevision: 7,
      contentHash: "a".repeat(64),
      capturedAt: "2026-10-26T00:00:00.000Z",
      facts: { website: null, fields: {} },
      rules: [],
      promotion: null,
      sellingMode: "products",
      selectedMode: { mode: "products", products: [] },
      pronunciation: { text: null, confirmed: false, audio: null },
      media: { completeness: "complete", assets: [mediaAsset] },
    };
    const getOrCreateBrandPreparation = vi.fn(async (input) => ({
      id: "30000000-0000-4000-8000-000000000088",
      snapshot: input.snapshot,
      inputHash: "b".repeat(64),
      capabilityVersion: input.capabilityVersion,
      status: "prepared",
    }));
    const canPrepare = vi.fn(() => true);
    const useCase = createGenerationService({
      repository: {
        getOrCreateBrandPreparation,
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(async () => ({
          canonicalInput: {
            operation: "image",
            modeKey: "ai:image",
            model: "replicate-brand-image",
            prompt: "Create an image",
            options: {},
          },
          authorizedSources: { media: [], sets: [], brand },
        })),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({
          enabled: true,
          version: "pinned-cap-v1",
        })),
      },
      referenceImages: {
        canPrepare,
        materialize: vi.fn(),
      },
      billing: {
        quote: vi.fn(),
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });

    const prepared = await useCase.prepareQuote({
      tx: {} as CreativeTransaction,
      workspaceId,
      actorId,
      request: {
        ...request,
        model: "replicate-brand-image",
        variantId: undefined,
        annotationRevisionId: undefined,
        brandRef: { id: workspaceId, version: "7" },
      },
      idempotencyKey: "brand-media-approved-01",
    });

    expect(canPrepare).toHaveBeenCalledWith({
      workspaceId,
      operation: "image",
      model: "replicate-brand-image",
      modeKey: "ai:image",
      capabilityVersion: "pinned-cap-v1",
      sources: { media: [], sets: [], brand },
    });
    expect(prepared.snapshot).toMatchObject({
      references: { brand: { media: { assets: [mediaAsset] } } },
    });
    expect(JSON.stringify(prepared.snapshot)).not.toContain("dataUri");
    expect(JSON.stringify(prepared.snapshot)).not.toContain("data:image/");
  });

  it("does not quote when the captured Brand media view is incomplete", async () => {
    const getOrCreateBrandPreparation = vi.fn();
    const useCase = createGenerationService({
      repository: {
        getOrCreateBrandPreparation,
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(async () => ({
          canonicalInput: {
            operation: "image",
            prompt: "Make an image",
            options: {},
          },
          authorizedSources: {
            media: [],
            sets: [],
            brand: {
              schemaVersion: 2,
              media: { completeness: "unavailable", assets: [] },
            },
          },
        })),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: vi.fn(),
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request: {
          ...request,
          variantId: undefined,
          annotationRevisionId: undefined,
          brandRef: { id: workspaceId, version: "3" },
        },
        idempotencyKey: "brand-media-incomplete-01",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(getOrCreateBrandPreparation).not.toHaveBeenCalled();
  });

  it("rejects an oversized valid Brand prompt before durable preparation or Billing", async () => {
    const getOrCreateBrandPreparation = vi.fn();
    const billingQuote = vi.fn();
    const useCase = createGenerationService({
      repository: {
        getOrCreateBrandPreparation,
      } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(async () => ({
          canonicalInput: {
            operation: "image",
            prompt: "Make an image",
            options: {},
          },
          authorizedSources: {
            media: [],
            sets: [],
            brand: {
              schemaVersion: 2,
              workspaceId,
              knowledgeRevision: 3,
              contentHash: "a".repeat(64),
              capturedAt: "2026-10-26T00:00:00.000Z",
              facts: {
                fields: {
                  whatYouDo: {
                    value: "x".repeat(7900),
                    provenance: { source: "user" },
                  },
                },
                website: null,
              },
              rules: [],
              promotion: null,
              sellingMode: "products",
              selectedMode: { mode: "products", products: [] },
              pronunciation: { text: null, confirmed: false, audio: null },
              media: { completeness: "complete", assets: [] },
            },
          },
        })),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: billingQuote,
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request: {
          ...request,
          variantId: undefined,
          annotationRevisionId: undefined,
          brandRef: { id: workspaceId, version: "3" },
        },
        idempotencyKey: "brand-context-too-large",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(getOrCreateBrandPreparation).not.toHaveBeenCalled();
    expect(billingQuote).not.toHaveBeenCalled();
  });

  it.each([false, null, "source"])(
    "rejects explicit audio=%s in a words-over-clip request",
    (audio) => {
      const parsed = generationRequestSchema.safeParse({
        operation: "video",
        formatKey: "on-a-walk",
        modeKey: "video",
        model: "test-clip",
        prompt: "Keep the wording.",
        options: { captionStyle: "Off", audio },
      });
      expect(parsed.error?.issues).toMatchObject([
        { code: "unrecognized_keys", path: ["options"], keys: ["audio"] },
      ]);
    },
  );
});
describe("Brand context dispatch", () => {
  it("passes the frozen captured Brand context through the real runner provider boundary", async () => {
    const brand = {
      schemaVersion: 2,
      workspaceId,
      knowledgeRevision: 7,
      contentHash: "a".repeat(64),
      capturedAt: "2026-10-26T00:00:00.000Z",
      facts: {
        website: null,
        fields: {
          name: { value: "Saved name", provenance: { source: "user" } },
        },
      },
      rules: [{ id: "r1", kind: "do", text: "Use a warm tone", ordinal: 1 }],
      promotion: { text: "Offer from saved prep", lastDay: "2026-12-31" },
      sellingMode: "products",
      selectedMode: {
        mode: "products",
        products: [
          {
            name: "Saved mug",
            description: "Blue ceramic",
            priceDisplay: "$12",
            photos: [],
            demo: null,
          },
        ],
      },
      pronunciation: {
        text: { value: "SAVED", provenance: { source: "user" } },
        confirmed: true,
        audio: null,
      },
      media: { completeness: "complete", assets: [] },
    };
    const inputSnapshot = {
      operation: "image",
      modeKey: "ai:image",
      model: "image-v1",
      prompt: "Create an image",
      options: {},
      references: { media: [], sets: [], brand },
    };
    const job: GenerationJob = {
      id: "job-1",
      workspaceId,
      actorId,
      quoteId: "quote-1",
      billingQuoteId: "billing-1",
      operation: "image",
      inputSnapshot,
      inputHash: "b".repeat(64),
      providerKey: "provider",
      providerClientRef: "client-ref",
      providerExternalId: null,
      reservationId: "reservation-1",
      executionState: "queued",
      settlementState: "reserved",
      resultManifest: null,
      outputQuotaReservationId: "output-reservation",
      outputQuotaKey: "output-key",
      outputQuotaBytes: 1,
      outputQuotaState: "reserved",
      claimFence: 1,
    };
    const submit = vi.fn(async (_input: unknown) => ({
      provider: "controlled",
      status: "accepted" as const,
      outputUrls: [],
    }));
    const repository = {
      getDueWork: vi.fn(async () => [
        { id: "work-1", workspaceId, jobId: job.id, kind: "dispatch" as const },
      ]),
      claimWork: vi.fn(async () => true),
      getClaimedJob: vi.fn(async () => job),
      markProvider: vi.fn(async () => {}),
      rescheduleWork: vi.fn(async () => {}),
      finishWork: vi.fn(async () => {}),
      setOutputQuotaState: vi.fn(async () => {}),
    } as unknown as GenerationRepository;
    const runner = createGenerationRunner({
      repository,
      billing: {} as never,
      outputQuota: {
        lookup: vi.fn(async () => ({
          state: "held",
          reservationId: "output-reservation",
        })),
        reserve: vi.fn(),
      } as never,
      access: { revalidateBeforeDispatch: vi.fn(async () => true) } as never,
      providerFor: () => ({
        id: "controlled",
        capabilities: () => [],
        submit,
        get: vi.fn(),
        cancel: vi.fn(),
      }),
      materializer: {} as never,
    });

    await runner.runBatch();

    expect(submit).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "Create an image",
        brandContext: expect.objectContaining({
          workspaceId,
          knowledgeRevision: 7,
          contentHash: "a".repeat(64),
          facts: [{ key: "name", value: "Saved name", source: "user" }],
          rules: { do: ["Use a warm tone"], dont: [] },
          products: [
            {
              name: "Saved mug",
              description: "Blue ceramic",
              priceDisplay: "$12",
            },
          ],
        }),
      }),
    );
    expect(
      (job.inputSnapshot.references as Record<string, unknown>).brand,
    ).toEqual(brand);
  });
});

describe("Brand reference image dispatch", () => {
  const asset = {
    assetId: "10000000-0000-4000-8000-000000000099",
    version: "2",
    mimeType: "image/png",
    measuredBytes: 128,
  };
  const brandContentHash = "a".repeat(64);
  const referenceImage = {
    assetId: asset.assetId,
    version: asset.version,
    mime: "image/png" as const,
    dataUri: `data:image/png;base64,${Buffer.from("verified-image").toString("base64")}`,
  };

  function fixture(
    options: {
      materialized?: {
        referenceImage: typeof referenceImage;
        brandContentHash: string;
      };
      revalidate?: () => Promise<boolean>;
      beforeSubmit?: () => void;
      outputUrls?: string[];
      outputCount?: number;
      executionState?: string;
    } = {},
  ) {
    const events: string[] = [];
    const brand = {
      schemaVersion: 2,
      workspaceId,
      knowledgeRevision: 7,
      contentHash: brandContentHash,
      capturedAt: "2026-10-26T00:00:00.000Z",
      facts: { website: null, fields: {} },
      rules: [],
      promotion: null,
      sellingMode: "products",
      selectedMode: { mode: "products", products: [] },
      pronunciation: { text: null, confirmed: false, audio: null },
      media: { completeness: "complete", assets: [asset] },
    };
    const inputSnapshot = {
      operation: "image",
      modeKey: "ai:image",
      model: "replicate-brand-image",
      capabilityVersion: "pinned-cap-v1",
      prompt: "Create an image",
      options: {},
      references: { media: [], sets: [], brand },
    };
    const job: GenerationJob = {
      id: "job-reference-1",
      workspaceId,
      actorId,
      quoteId: "quote-1",
      billingQuoteId: "billing-1",
      operation: "image",
      inputSnapshot,
      inputHash: "b".repeat(64),
      capabilityVersion: "pinned-cap-v1",
      providerKey: "replicate",
      providerClientRef: "client-reference-1",
      providerExternalId:
        options.executionState === "running" ? "pred-1" : null,
      reservationId: "credit-reservation",
      executionState: options.executionState ?? "queued",
      settlementState: "reserved",
      resultManifest: null,
      outputQuotaReservationId:
        options.executionState === "running" ? "output-reservation" : null,
      outputQuotaKey:
        options.executionState === "running" ? "output-key" : null,
      outputQuotaBytes:
        options.executionState === "running" ? 10_485_760 : null,
      outputQuotaState:
        options.executionState === "running" ? "reserved" : "none",
      claimFence: 1,
    };
    const submit = vi.fn(async (_input: unknown) => ({
      provider: "controlled",
      status: "accepted" as const,
      outputUrls: [],
    }));
    const get = vi.fn(async () => ({
      provider: "controlled",
      status: "succeeded" as const,
      outputUrls: options.outputUrls ?? ["https://files.example/out.png"],
      ...(options.outputCount === undefined
        ? {}
        : { outputCount: options.outputCount }),
    }));
    const markProvider = vi.fn(async ({ state }: { state: string }) => {
      events.push(`provider:${state}`);
      if (state === "submitting") options.beforeSubmit?.();
    });
    const verifyAndStore = vi.fn(async () => {
      events.push("materialize-output");
      return { outputs: [] };
    });
    const repository = {
      getDueWork: vi.fn(async () => [
        {
          id: "work-reference-1",
          workspaceId,
          jobId: job.id,
          kind: "dispatch" as const,
        },
      ]),
      claimWork: vi.fn(async () => true),
      getClaimedJob: vi.fn(async () => job),
      markProvider,
      markOutputQuotaIntent: vi.fn(async () => {
        events.push("quota-intent");
      }),
      setOutputQuotaState: vi.fn(async () => {}),
      finishWork: vi.fn(async () => {}),
      rescheduleWork: vi.fn(async () => {}),
      markVerifiedAndQueueCapture: vi.fn(async () => {}),
    } as unknown as GenerationRepository;
    const revalidateBeforeDispatch = vi.fn(async () => {
      events.push("revalidate");
      return options.revalidate ? options.revalidate() : true;
    });
    const canPrepare = vi.fn(() => true);
    const materializeReference = vi.fn(async () => {
      events.push("materialize-reference");
      return options.materialized ?? { referenceImage, brandContentHash };
    });
    const reserve = vi.fn(async () => {
      events.push("quota-reserve");
      return { id: "output-reservation" };
    });
    const runner = createGenerationRunner({
      repository,
      billing: {} as never,
      outputQuota: {
        lookup: vi.fn(async () => ({ state: "absent" as const })),
        reserve,
        commit: vi.fn(),
        release: vi.fn(),
      },
      access: { revalidateBeforeDispatch } as never,
      referenceImages: {
        canPrepare,
        materialize: materializeReference,
      },
      providerFor: () => ({
        id: "controlled",
        capabilities: () => [],
        submit: vi.fn(async (input) => {
          events.push("provider-submit");
          return submit(input as never);
        }),
        get,
        cancel: vi.fn(),
      }),
      materializer: { verifyAndStore } as never,
    });
    return {
      events,
      job,
      canPrepare,
      get,
      markProvider,
      materializeReference,
      revalidateBeforeDispatch,
      reserve,
      runner,
      submit,
      verifyAndStore,
    };
  }

  it("materializes under the lease after one-image quota, revalidates, then passes only transient bytes", async () => {
    const run = fixture();
    await run.runner.runBatch();

    expect(run.canPrepare).toHaveBeenCalledWith({
      workspaceId,
      operation: "image",
      model: "replicate-brand-image",
      modeKey: "ai:image",
      capabilityVersion: "pinned-cap-v1",
      sources: run.job.inputSnapshot.references,
    });
    expect(run.reserve).toHaveBeenCalledWith({
      workspaceId,
      actorId,
      bytes: 10_485_760,
      reservationKey: "creative:output:job-reference-1",
    });
    expect(run.materializeReference).toHaveBeenCalledWith({
      jobId: run.job.id,
      leaseToken: expect.any(String),
    });
    expect(run.events.indexOf("quota-reserve")).toBeLessThan(
      run.events.indexOf("materialize-reference"),
    );
    expect(run.events.lastIndexOf("revalidate")).toBeLessThan(
      run.events.indexOf("provider:submitting"),
    );
    expect(run.submit).toHaveBeenCalledWith(
      expect.objectContaining({ brandReferenceImage: referenceImage }),
    );
    expect(JSON.stringify(run.job.inputSnapshot)).not.toContain(
      referenceImage.dataUri,
    );
  });

  it.each([
    ["wrong Brand hash", { referenceImage, brandContentHash: "c".repeat(64) }],
    [
      "wrong captured asset",
      {
        referenceImage: { ...referenceImage, assetId: "other-asset" },
        brandContentHash,
      },
    ],
    [
      "wrong captured version",
      {
        referenceImage: { ...referenceImage, version: "3" },
        brandContentHash,
      },
    ],
  ] as const)(
    "stops before provider submit on %s",
    async (_label, materialized) => {
      const run = fixture({ materialized });
      await run.runner.runBatch();
      expect(run.submit).not.toHaveBeenCalled();
      expect(run.markProvider).toHaveBeenCalledWith(
        expect.objectContaining({ state: "failed_definitive" }),
      );
    },
  );

  it("stops before provider submit when access is revoked after materialization", async () => {
    let count = 0;
    const run = fixture({
      revalidate: async () => {
        count += 1;
        return count === 1;
      },
    });
    await run.runner.runBatch();
    expect(run.materializeReference).toHaveBeenCalled();
    expect(run.revalidateBeforeDispatch).toHaveBeenCalledTimes(2);
    expect(run.submit).not.toHaveBeenCalled();
    expect(run.markProvider).toHaveBeenCalledWith(
      expect.objectContaining({ state: "failed_definitive" }),
    );
  });

  it.each(["wall clock", "monotonic clock"] as const)(
    "does not submit after a dispatch write exhausts the %s budget",
    async (clock) => {
      const start = Date.now();
      const wall = vi.spyOn(Date, "now").mockReturnValue(start);
      const monotonic = vi.spyOn(performance, "now").mockReturnValue(0);
      try {
        const run = fixture({
          beforeSubmit() {
            if (clock === "wall clock") wall.mockReturnValue(start + 30_001);
            else monotonic.mockReturnValue(30_001);
          },
        });
        expect(await run.runner.runBatch()).toEqual({
          claimed: 1,
          completed: 0,
        });
        expect(run.submit).not.toHaveBeenCalled();
        expect(run.markProvider).toHaveBeenLastCalledWith(
          expect.objectContaining({ state: "reconciling" }),
        );
      } finally {
        wall.mockRestore();
        monotonic.mockRestore();
      }
    },
  );

  it.each([
    { outputUrls: [], outputCount: 0 },
    {
      outputUrls: [
        "https://files.example/one.png",
        "https://files.example/two.png",
      ],
      outputCount: 2,
    },
    { outputUrls: ["https://files.example/one.png"], outputCount: 2 },
  ])(
    "rejects a polled reference output envelope before materialization",
    async ({ outputUrls, outputCount }) => {
      const run = fixture({
        executionState: "running",
        outputUrls,
        outputCount,
      });
      await run.runner.runBatch();
      expect(run.get).toHaveBeenCalled();
      expect(run.verifyAndStore).not.toHaveBeenCalled();
      expect(run.markProvider).toHaveBeenCalledWith(
        expect.objectContaining({ state: "failed_definitive" }),
      );
    },
  );
});

describe("Brand Billing quote retry", () => {
  it("reuses a concurrent finalized quote from the locked persisted preparation", async () => {
    const quote = {
      id: "30000000-0000-4000-8000-000000000099",
      price: { units: "configured" },
      expiresAt: "2027-01-01T00:00:00.000Z",
    };
    const findBrandPreparation = vi.fn(async () => ({
      id: "30000000-0000-4000-8000-000000000098",
      snapshot: {
        operation: "image",
        references: { brand: { schemaVersion: 2 } },
      },
      inputHash: "e".repeat(64),
      capabilityVersion: "cap-v1",
      status: "quoted",
      quote,
    }));
    const billingQuote = vi.fn();
    const revalidateInTransaction = vi.fn();
    const useCase = createGenerationService({
      repository: { findBrandPreparation } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(),
        revalidateInTransaction,
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: billingQuote,
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    const prepared = {
      workspaceId,
      actorId,
      request: {
        ...request,
        variantId: undefined,
        annotationRevisionId: undefined,
        brandRef: { id: workspaceId, version: "7" },
      },
      snapshot: {
        operation: "image",
        references: { brand: { schemaVersion: 2 } },
      },
      inputHash: "e".repeat(64),
      capabilityVersion: "cap-v1",
      preparationId: "30000000-0000-4000-8000-000000000098",
      preparationKey: "brand-concurrent-quote-001",
      requestHash: "f".repeat(64),
    };
    const issued = await useCase.issueQuote(
      prepared,
      {} as CreativeTransaction,
    );
    expect(issued.existingQuote).toEqual(quote);
    expect(findBrandPreparation).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "brand-concurrent-quote-001",
        requestHash: "f".repeat(64),
      }),
    );
    expect(billingQuote).not.toHaveBeenCalled();
  });

  it("rejects an expired preparation even when its old quote row remains attached", async () => {
    const findBrandPreparation = vi.fn(async () => ({
      id: "30000000-0000-4000-8000-000000000098",
      snapshot: { operation: "image" },
      inputHash: "e".repeat(64),
      capabilityVersion: "cap-v1",
      status: "expired",
      quote: {
        id: "30000000-0000-4000-8000-000000000099",
        price: { units: "configured" },
        expiresAt: "2026-01-01T00:00:00.000Z",
      },
    }));
    const billingQuote = vi.fn();
    const useCase = createGenerationService({
      repository: { findBrandPreparation } as unknown as GenerationRepository,
      access: {
        resolveAndAuthorize: vi.fn(),
        revalidateInTransaction: vi.fn(async () => true),
        revalidateBeforeDispatch: vi.fn(async () => true),
      },
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
      },
      billing: {
        quote: billingQuote,
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });
    await expect(
      useCase.issueQuote(
        {
          workspaceId,
          actorId,
          request: {
            ...request,
            variantId: undefined,
            annotationRevisionId: undefined,
            brandRef: { id: workspaceId, version: "7" },
          },
          snapshot: { operation: "image" },
          inputHash: "e".repeat(64),
          capabilityVersion: "cap-v1",
          preparationId: "30000000-0000-4000-8000-000000000098",
          preparationKey: "brand-expired-quote-001",
          requestHash: "f".repeat(64),
        },
        {} as CreativeTransaction,
      ),
    ).rejects.toBeInstanceOf(GenerationConflictError);
    expect(billingQuote).not.toHaveBeenCalled();
  });
});

const approvalTime = "2026-12-31T23:59:00.000Z";

function approvalFixture(
  options: {
    workspaceId?: string;
    actorId?: string;
    quote?: Record<string, unknown>;
    reserve?: () => Promise<{
      status: "reserved" | "unknown";
      reservationId?: string;
    }>;
  } = {},
) {
  const approvedWorkspaceId = options.workspaceId ?? workspaceId;
  const approvedActorId = options.actorId ?? actorId;
  const tx = {
    appTx: {},
    workspaceContext: {
      workspaceId: approvedWorkspaceId,
      actor: { userId: approvedActorId },
      role: "member",
    },
  } as unknown as CreativeTransaction;
  const quote = {
    operation: "image",
    snapshot: { operation: "image", prompt: "canonical" },
    inputHash: "a".repeat(64),
    capabilityVersion: "cap-v1",
    billingQuoteId: "20000000-0000-4000-8000-000000000099",
    expiresAt: new Date("2027-01-01T00:00:00.000Z"),
    ...options.quote,
  };
  let existingJob: {
    id: string;
    executionState: string;
    requestHash: string;
  } | null = null;
  const getQuoteForApproval = vi.fn(async () => ({
    ...quote,
    existingJob,
  }));
  const consumeQuoteAndEnqueue = vi.fn(
    async (input: { requestHash: string }) => {
      existingJob = {
        id: "30000000-0000-4000-8000-000000000099",
        executionState: "queued",
        requestHash: input.requestHash,
      };
      return {
        jobId: existingJob.id,
        state: existingJob.executionState,
        reused: false,
      };
    },
  );
  const reserveForApproval = vi.fn<
    NonNullable<GenerationBillingPort["reserveForApproval"]>
  >(
    options.reserve ??
      (async () => ({
        status: "reserved" as const,
        reservationId: "40000000-0000-4000-8000-000000000099",
      })),
  );
  const revalidateInTransaction = vi.fn(async () => true);
  const useCase = createGenerationService({
    now: () => new Date(approvalTime),
    repository: {
      getQuoteForApproval,
      consumeQuoteAndEnqueue,
    } as unknown as GenerationRepository,
    access: {
      resolveAndAuthorize: vi.fn(),
      revalidateInTransaction,
      revalidateBeforeDispatch: vi.fn(async () => true),
    },
    capabilities: {
      resolve: vi.fn(async () => ({ enabled: true, version: "cap-v1" })),
    },
    billing: {
      quote: vi.fn(),
      reserveForApproval,
      reserve: vi.fn(),
      capture: vi.fn(),
      release: vi.fn(),
      lookup: vi.fn(),
    },
  });
  return {
    useCase,
    tx,
    quote,
    getQuoteForApproval,
    consumeQuoteAndEnqueue,
    reserveForApproval,
    revalidateInTransaction,
  };
}

describe("member generation approval and Billing reservation", () => {
  it("reserves from the persisted quote and atomically enqueues the same reservation", async () => {
    const fixture = approvalFixture();
    const input = {
      tx: fixture.tx,
      workspaceId,
      actorId,
      quoteId: "50000000-0000-4000-8000-000000000099",
      approved: true,
      idempotencyKey: "member-approval-0001",
    };
    const first = await fixture.useCase.approve(input);
    const retry = await fixture.useCase.approve(input);
    expect(first).toMatchObject({ state: "queued", reused: false });
    expect(retry).toMatchObject({
      jobId: first.jobId,
      state: "queued",
      reused: true,
    });
    expect(fixture.reserveForApproval).toHaveBeenCalledTimes(1);
    expect(fixture.consumeQuoteAndEnqueue).toHaveBeenCalledTimes(1);
    expect(fixture.reserveForApproval).toHaveBeenCalledWith(
      expect.objectContaining({
        tx: fixture.tx,
        workspaceId,
        actorId,
        operation: "image",
        inputHash: "a".repeat(64),
        capabilityVersion: "cap-v1",
        billingQuoteId: fixture.quote.billingQuoteId,
        idempotencyKey: expect.stringMatching(
          /^creative:approval:[a-f0-9]{64}$/,
        ),
      }),
    );
    expect(fixture.consumeQuoteAndEnqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        tx: fixture.tx,
        quoteId: input.quoteId,
        billingReservationId: "40000000-0000-4000-8000-000000000099",
      }),
    );
  });

  it("rejects approval at the exact quote expiry before reserving or enqueueing", async () => {
    const fixture = approvalFixture({
      quote: { expiresAt: new Date(approvalTime) },
    });
    await expect(
      fixture.useCase.approve({
        tx: fixture.tx,
        workspaceId,
        actorId,
        quoteId: "50000000-0000-4000-8000-000000000099",
        approved: true,
        idempotencyKey: "member-approval-expired",
      }),
    ).rejects.toThrow("Quote has expired.");
    expect(fixture.reserveForApproval).not.toHaveBeenCalled();
    expect(fixture.consumeQuoteAndEnqueue).not.toHaveBeenCalled();
  });

  it("does not persist a job when Billing reservation fails", async () => {
    const fixture = approvalFixture({
      reserve: async () => {
        throw new Error("insufficient credits");
      },
    });
    await expect(
      fixture.useCase.approve({
        tx: fixture.tx,
        workspaceId,
        actorId,
        quoteId: "50000000-0000-4000-8000-000000000099",
        approved: true,
        idempotencyKey: "member-approval-0002",
      }),
    ).rejects.toThrow("insufficient credits");
    expect(fixture.consumeQuoteAndEnqueue).not.toHaveBeenCalled();
  });

  it("rejects a foreign Identity transaction before loading or reserving a quote", async () => {
    const fixture = approvalFixture({
      actorId: "10000000-0000-4000-8000-000000000099",
    });
    await expect(
      fixture.useCase.approve({
        tx: fixture.tx,
        workspaceId,
        actorId,
        quoteId: "50000000-0000-4000-8000-000000000099",
        approved: true,
        idempotencyKey: "member-approval-0003",
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(fixture.getQuoteForApproval).not.toHaveBeenCalled();
    expect(fixture.reserveForApproval).not.toHaveBeenCalled();
  });

  it("revalidates a Brand quote inside the member transaction before reserving", async () => {
    const snapshot = {
      operation: "image",
      references: { brand: { schemaVersion: 2, knowledgeRevision: 7 } },
    };
    const fixture = approvalFixture({
      quote: {
        snapshot,
        preparation: {
          status: "quoted",
          inputHash: "a".repeat(64),
          capabilityVersion: "cap-v1",
          snapshot,
        },
      },
    });
    fixture.revalidateInTransaction.mockResolvedValue(false);
    await expect(
      fixture.useCase.approve({
        tx: fixture.tx,
        workspaceId,
        actorId,
        quoteId: "50000000-0000-4000-8000-000000000099",
        approved: true,
        idempotencyKey: "member-approval-0004",
      }),
    ).rejects.toBeInstanceOf(GenerationConflictError);
    expect(fixture.revalidateInTransaction).toHaveBeenCalledWith({
      tx: fixture.tx,
      workspaceId,
      snapshot,
    });
    expect(fixture.reserveForApproval).not.toHaveBeenCalled();
  });

  it("rejects a Brand snapshot without its persisted preparation binding", async () => {
    const snapshot = {
      operation: "image",
      references: { brand: { schemaVersion: 2, knowledgeRevision: 7 } },
    };
    const fixture = approvalFixture({ quote: { snapshot, preparation: null } });
    await expect(
      fixture.useCase.approve({
        tx: fixture.tx,
        workspaceId,
        actorId,
        quoteId: "50000000-0000-4000-8000-000000000099",
        approved: true,
        idempotencyKey: "member-approval-0005",
      }),
    ).rejects.toBeInstanceOf(GenerationConflictError);
    expect(fixture.reserveForApproval).not.toHaveBeenCalled();
  });
});

describe("captured cleanup runner", () => {
  function fixture(terminalConfigured: boolean) {
    const job: GenerationJob = {
      id: "captured-job",
      workspaceId,
      actorId,
      quoteId: "original-quote",
      billingQuoteId: null,
      operation: "image",
      inputSnapshot: {},
      inputHash: "a".repeat(64),
      providerKey: "provider",
      providerClientRef: "original-client",
      providerExternalId: "original-provider-job",
      resultManifest: { objects: [] },
      executionState: "output_verified",
      settlementState: "captured",
      pilotActionOperationId: "original-action",
      reservationId: null,
      claimFence: 9,
      materializationIntents: { "0": { cleanupState: "pending" } },
      outputQuotaState: "committed",
    };
    const repository = {
      getDueWork: vi.fn(async () => [
        { id: "cleanup", jobId: job.id, kind: "cleanup" },
      ]),
      claimWork: vi.fn(async () => true),
      getClaimedJob: vi.fn(async () => job),
      finishWork: vi.fn(async () => {}),
      rescheduleWork: vi.fn(async () => {}),
    };
    const cleanup = vi.fn(async () => {});
    const release = vi.fn(async () => {});
    const billing = {
      quote: vi.fn(),
      reserve: vi.fn(),
      capture: vi.fn(),
      release: vi.fn(),
      lookup: vi.fn(),
    };
    const providerFor = vi.fn(() => null);
    const materialize = vi.fn();
    const runner = createGenerationRunner({
      repository: repository as unknown as GenerationRepository,
      billing,
      access: {
        resolveAndAuthorize: vi.fn(),
        revalidateBeforeDispatch: vi.fn(),
      },
      providerFor,
      materializer: { verifyAndStore: materialize, cleanup },
      ...(terminalConfigured
        ? {
            terminalSettlement: {
              assertHeld: vi.fn(),
              capture: vi.fn(),
              release,
            },
          }
        : {}),
      createLeaseToken: () => "lease",
    });
    return {
      runner,
      job,
      repository,
      cleanup,
      release,
      billing,
      providerFor,
      materialize,
    };
  }
  it("uses storage terminal coordination before completing captured cleanup without releasing the action", async () => {
    const f = fixture(true);
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 1,
    });
    expect(f.cleanup).toHaveBeenCalledOnce();
    expect(f.release).toHaveBeenCalledWith({
      job: f.job,
      leaseToken: "lease",
      claimFence: 9,
    });
    expect(f.repository.finishWork).toHaveBeenCalledOnce();
    expect(f.billing.release).not.toHaveBeenCalled();
    expect(f.billing.capture).not.toHaveBeenCalled();
    expect(f.providerFor).not.toHaveBeenCalled();
    expect(f.materialize).not.toHaveBeenCalled();
  });
  it("leaves captured action and storage settlement pending when deletion remains unknown", async () => {
    const f = fixture(true);
    f.cleanup.mockRejectedValue(new Error("OUTPUT_DELETE_OUTCOME_UNKNOWN"));
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 0,
    });
    expect(f.release).not.toHaveBeenCalled();
    expect(f.repository.finishWork).not.toHaveBeenCalled();
    expect(f.repository.rescheduleWork).toHaveBeenCalledOnce();
    expect(f.billing.release).not.toHaveBeenCalled();
    expect(f.job.settlementState).toBe("captured");
  });
  it("lets a later claim finish when cleanup discovers its claim was lost", async () => {
    const f = fixture(true);
    f.repository.getDueWork.mockResolvedValueOnce([
      { id: "expired", jobId: f.job.id, kind: "cleanup" },
      { id: "current", jobId: f.job.id, kind: "cleanup" },
    ]);
    f.cleanup.mockRejectedValueOnce(new GenerationLeaseLostError());
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 2,
      completed: 1,
    });
    expect(f.repository.rescheduleWork).not.toHaveBeenCalled();
    expect(f.repository.finishWork).toHaveBeenCalledExactlyOnceWith({
      workId: "current",
      leaseToken: "lease",
    });
    expect(f.release).toHaveBeenCalledOnce();
  });

  it("treats lease loss during reschedule as incomplete and propagates other reschedule errors", async () => {
    const f = fixture(true);
    f.cleanup.mockRejectedValue(new Error("OUTPUT_DELETE_OUTCOME_UNKNOWN"));
    f.repository.rescheduleWork.mockRejectedValueOnce(
      new GenerationLeaseLostError(),
    );
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 0,
    });
    const authorityError = new GenerationConflictError(
      "Cleanup proof changed.",
    );
    f.repository.rescheduleWork.mockRejectedValueOnce(authorityError);
    await expect(f.runner.runBatch()).rejects.toBe(authorityError);
    expect(f.repository.finishWork).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
  });

  it("keeps captured cleanup pending before any storage effect when terminal coordination is unavailable", async () => {
    const f = fixture(false);
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 0,
    });
    expect(f.cleanup).not.toHaveBeenCalled();
    expect(f.repository.finishWork).not.toHaveBeenCalled();
    expect(f.repository.rescheduleWork).toHaveBeenCalledOnce();
    expect(f.billing.release).not.toHaveBeenCalled();
  });
});

describe("local render generation runner", () => {
  const jobId = "40000000-0000-4000-8000-000000000001";
  type EvidenceInput = Parameters<
    NonNullable<GenerationRepository["recordEvidence"]>
  >[0];

  const sceneAsset = {
    first: "30000000-0000-4000-8000-000000000011",
    second: "30000000-0000-4000-8000-000000000012",
    music: "30000000-0000-4000-8000-000000000013",
  };

  function fixture(
    options: {
      formatKey?: string;
      modeKey?: string;
      operation?: "image" | "video";
      prompt?: string;
      durationMs?: number;
      sources?: RenderInput["sources"];
      plan?: unknown;
      capabilities?: readonly RenderCapability[];
      executionState?: string;
      work?: GenerationWorkItem[];
      store?: "stored" | "unknown";
      revalidate?: boolean;

      configured?: boolean;
    } = {},
  ) {
    const events: string[] = [];
    const bytes = new TextEncoder().encode("rendered-output");
    const formatKey = options.formatKey ?? "wall-of-text";
    const entry = resolveRenderEntry(formatKey);
    if (!entry) throw new Error(`No render entry serves ${formatKey}.`);

    const job: GenerationJob = {
      id: jobId,
      workspaceId,
      actorId,
      quoteId: "render-quote",
      billingQuoteId: "render-billing-quote",
      operation: options.operation ?? "image",
      inputSnapshot: {
        formatKey,
        modeKey: options.modeKey ?? entry.modeKey,
        model: "local-render",
        prompt: options.prompt ?? "Bold card",
        options: {},
        references: {
          media: [{ id: sceneAsset.first, version: 2 }],
          sets: [
            {
              members: [
                { id: sceneAsset.second, version: 3 },
                { id: sceneAsset.music, version: 4 },
              ],
            },
          ],
        },
      },
      inputHash: "c".repeat(64),
      capabilityVersion: "render-v1",
      providerKey: null,
      providerClientRef: "render-client",
      providerExternalId: null,
      reservationId: "reservation-1",
      executionState: options.executionState ?? "queued",
      settlementState: "reserved",
      resultManifest: null,
      outputQuotaReservationId: "output-reservation",
      outputQuotaKey: `creative:output:${jobId}`,
      outputQuotaBytes: 10_485_760,
      outputQuotaState: "reserved",
      claimFence: 3,
    };
    const renderInput: RenderInput = {
      formatKey,
      prompt: options.prompt ?? "Bold card",
      durationMs: options.durationMs ?? 0,
      sources: options.sources ?? [
        { assetId: sceneAsset.first, version: 2, role: "scene" },
      ],
      captions: [],
    };
    const capabilities: readonly RenderCapability[] = options.capabilities ?? [
      { formatKey, compositionKey: `${formatKey}:card`, mime: entry.mime },
    ];
    const resolve = vi.fn(
      async (source: RenderSource): Promise<RenderResolvedSource> => {
        events.push(`resolve:${source.role}`);
        return {
          assetId: source.assetId,
          version: source.version,
          role: source.role,
          mime:
            source.role === "music" || source.role === "voiceover"
              ? "audio/mpeg"
              : "image/png",
          byteLength: 256,
        };
      },
    );
    const compose = vi.fn(
      async (_timeline: RenderTimeline): Promise<RenderOutput> => {
        events.push("compose");
        return { bytes, mime: entry.mime };
      },
    );
    const port: RenderPort = {
      capabilities: () => capabilities,
      resolve,
      compose,
    };
    const bind = vi.fn(
      (_budget: {
        timeoutMs: number;
        deadlineAt: number;
        signal: AbortSignal;
      }) => ({
        port,
        plan: options.plan ?? [
          { beat: "card", assetId: sceneAsset.first, version: 2 },
        ],
      }),
    );
    const prepare = vi.fn(
      async (_input: {
        job: GenerationJob;
        leaseToken: string;
        claimFence: number;
      }) => {
        events.push("prepare");
        return {
          model: "local-render",
          modelVersion: "render-v1",
          input: renderInput,
          bind,
        };
      },
    );
    const renders: GenerationRenderPort = {
      prepare,
    };
    const revalidateBeforeDispatch = vi.fn(async () => {
      events.push("revalidate");
      return options.revalidate ?? true;
    });
    const recordEvidence = vi.fn(async (evidence: EvidenceInput) => {
      events.push(`evidence:${evidence.receiptType}`);
      // Dispatch intent also persists the job as submitting, exactly as the
      // repository does for a provider submit.
      if (evidence.receiptType === "dispatch_intent") {
        job.providerKey = evidence.providerKey ?? null;
        job.executionState = "submitting";
      }
      return {
        id: `receipt:${evidence.receiptType}`,
        receiptHash: "d".repeat(64),
      };
    });
    const recordTerminalFailure = vi.fn(
      async (input: { errorCode: string }) => {
        events.push(`failure:${input.errorCode}`);
        return {
          id: `receipt:${input.errorCode}`,
          receiptHash: "e".repeat(64),
        };
      },
    );
    const markProvider = vi.fn(
      async (update: { state: string; externalId?: string }) => {
        if (update.externalId) job.providerExternalId = update.externalId;
        events.push(`mark:${update.state}`);
        job.executionState = update.state;
      },
    );
    const markVerifiedAndQueueCapture = vi.fn(
      async (input: { manifest: Record<string, unknown> }) => {
        events.push("verified");
        job.executionState = "output_verified";
        job.resultManifest = input.manifest;
      },
    );
    const put = vi.fn(
      async (input: { checksumSha256: string; bytes: Uint8Array }) => {
        events.push("store");
        if (options.store === "unknown")
          throw new Error("OUTPUT_PUT_OUTCOME_UNKNOWN");
        return {
          objectKey: "generated/render/0",
          objectVersion: "storage-v1",
          checksumSha256: input.checksumSha256,
          byteSize: input.bytes.byteLength,
        };
      },
    );
    const materializer = createPrivateOutputMaterializer({
      storage: {} as never,
      probe: {
        inspect: vi.fn(async () => ({
          mime: entry.mime,
          kind: job.operation,
          width: 640,
          height: 640,
          durationMs: renderInput.durationMs,
        })),
      } as never,
      generatedOutputStorage: {
        keyForAttempt: () => "generated/render/0",
        put,
      } as never,
    });
    const verifyAndStore = vi.spyOn(materializer, "verifyAndStore");
    const rescheduleWork = vi.fn(async () => {});
    const findEvidence = vi.fn(async () => {
      const receipt = recordEvidence.mock.calls.find(
        ([item]) => item.receiptType === "output_put_confirmed",
      )?.[0];
      return receipt ?? null;
    });
    const repository = {
      findEvidence,
      getDueWork: vi.fn(
        async () =>
          options.work ?? [
            {
              id: "render-dispatch",
              workspaceId,
              jobId: job.id,
              kind: "dispatch" as const,
            },
          ],
      ),
      claimWork: vi.fn(async () => true),
      getClaimedJob: vi.fn(async () => job),
      finishWork: vi.fn(async () => {}),
      rescheduleWork,
      markProvider,
      markVerifiedAndQueueCapture,
      markCaptured: vi.fn(async () => {
        events.push("captured");
      }),
      recordMaterializationIntent: vi.fn(
        async ({ intent }: { intent: Record<string, unknown> }) => {
          job.executionState = "materializing";
          job.materializationIntents = { "0": intent };
          events.push("intent");
        },
      ),
      recordMaterializedOutput: vi.fn(
        async ({ objectVersion }: { objectVersion: string }) => {
          if (job.materializationIntents)
            job.materializationIntents["0"].objectVersion = objectVersion;
          events.push("stored");
        },
      ),
      setOutputQuotaState: vi.fn(async (input: { state: string }) => {
        events.push(`quota:${input.state}`);
      }),
      recordEvidence,
      recordTerminalFailure,
    } as unknown as GenerationRepository;
    const assertHeld = vi.fn(async () => {
      events.push("assertHeld");
    });
    const capture = vi.fn(async () => {
      events.push("capture");
    });
    const release = vi.fn(async () => {
      events.push("release");
    });
    const billing = {
      quote: vi.fn(),
      reserve: vi.fn(),
      capture: vi.fn(async () => "captured" as const),
      release: vi.fn(async () => "released" as const),
      lookup: vi.fn(),
    };
    const providerFor = vi.fn(() => null);
    let tokens = 0;
    const runner = createGenerationRunner({
      repository,
      billing,
      terminalSettlement: {
        assertHeld,
        capture,
        release,
      } as unknown as GenerationTerminalSettlementPort,
      access: {
        resolveAndAuthorize: vi.fn(),
        revalidateBeforeDispatch,
      } as never,
      renders: options.configured === false ? undefined : renders,
      providerFor,
      materializer,
      createLeaseToken: () => `lease-${++tokens}`,
    });
    return {
      runner,
      bind,
      findEvidence,
      job,
      bytes,
      events,
      repository,
      prepare,
      resolve,
      compose,
      verifyAndStore,
      put,
      markProvider,
      markVerifiedAndQueueCapture,
      rescheduleWork,
      recordEvidence,
      recordTerminalFailure,
      revalidateBeforeDispatch,
      assertHeld,
      capture,
      release,
      providerFor,
    };
  }

  it("composes once under the original lease and settles the stored bytes once", async () => {
    const f = fixture({
      work: [
        {
          id: "render-dispatch",
          workspaceId,
          jobId,
          kind: "dispatch",
        },
        {
          id: "render-capture",
          workspaceId,
          jobId,
          kind: "capture",
        },
      ],
    });

    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 2,
      completed: 2,
    });

    expect(f.events).toEqual([
      "revalidate",
      "assertHeld",
      "prepare",
      "evidence:dispatch_intent",
      "resolve:scene",
      "compose",
      "evidence:provider_observation",
      "mark:running",
      "evidence:output_put_intent",
      "intent",
      "store",
      "evidence:output_put_confirmed",
      "stored",
      "verified",
      "capture",
    ]);
    expect(f.verifyAndStore).toHaveBeenCalledOnce();
    expect(f.verifyAndStore.mock.calls[0][0]).toMatchObject({
      workspaceId,
      actorId,
      jobId,
      operation: "image",
      outputQuotaReservationId: "output-reservation",
      outputQuotaKey: `creative:output:${jobId}`,
    });
    expect(f.put).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ bytes: f.bytes, mime: "image/png", jobId }),
    );
    expect(f.compose).toHaveBeenCalledOnce();
    for (const [receipt] of f.recordEvidence.mock.calls)
      expect(receipt).toMatchObject({
        jobId,
        providerKey: "local-render",
        leaseToken: "lease-1",
        claimFence: 3,
      });
    expect(f.markVerifiedAndQueueCapture).toHaveBeenCalledExactlyOnceWith({
      jobId,
      leaseToken: "lease-1",
      manifest: expect.objectContaining({
        objects: [
          expect.objectContaining({
            objectKey: "generated/render/0",
            objectVersion: "storage-v1",
          }),
        ],
      }),
    });
    expect(f.capture).toHaveBeenCalledExactlyOnceWith({
      job: f.job,
      leaseToken: "lease-2",
      claimFence: 3,
    });
    expect(f.release).not.toHaveBeenCalled();
    expect(f.providerFor).not.toHaveBeenCalled();
  });

  it("rejects a plan for a different source revision before resolution", async () => {
    const f = fixture({
      sources: [{ assetId: sceneAsset.first, version: 3, role: "scene" }],
    });
    await f.runner.runBatch();
    expect(f.recordTerminalFailure).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "RENDER_INPUT_MISMATCH" }),
    );
    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.compose).not.toHaveBeenCalled();
    expect(f.put).not.toHaveBeenCalled();
  });

  it("will not substitute a different model revision", async () => {
    const f = fixture();
    f.job.capabilityVersion = "old-version";
    await f.runner.runBatch();
    expect(f.recordTerminalFailure).toHaveBeenCalledWith(
      expect.objectContaining({ errorCode: "RENDER_INPUT_MISMATCH" }),
    );
    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.providerFor).not.toHaveBeenCalled();
  });

  it("records a terminal failure when the adapter acknowledges its own deadline", async () => {
    const f = fixture();
    const deadline = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(deadline.signal);
    try {
      f.resolve.mockImplementationOnce(async () => {
        deadline.abort(new DOMException("Render deadline", "TimeoutError"));
        throw deadline.signal.reason;
      });
      await expect(f.runner.runBatch()).resolves.toEqual({
        claimed: 1,
        completed: 1,
      });
      expect(f.recordTerminalFailure).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          errorCode: "RENDER_TIMEOUT",
          evidence: expect.objectContaining({
            receiptType: "provider_observation",
            leaseToken: "lease-1",
            claimFence: 3,
            payload: expect.objectContaining({
              authenticated: true,
              status: "failed",
              outputCount: 0,
            }),
          }),
        }),
      );
      expect(f.rescheduleWork).not.toHaveBeenCalled();
      expect(f.compose).not.toHaveBeenCalled();
      expect(f.put).not.toHaveBeenCalled();
      expect(f.capture).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
    }
  });

  it("keeps a transport failure ambiguous even when the render signal also expired", async () => {
    const f = fixture();
    const deadline = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(deadline.signal);
    try {
      f.compose.mockImplementationOnce(async () => {
        deadline.abort();
        throw new Error("Unknown effect outcome");
      });
      await expect(f.runner.runBatch()).resolves.toEqual({
        claimed: 1,
        completed: 0,
      });
      expect(f.job.executionState).toBe("reconciling");
      expect(f.recordTerminalFailure).not.toHaveBeenCalled();
      expect(f.put).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
    }
  });

  it.each([
    ["output_put_confirmed", "provider_result"],
    ["output_delete_intent", "output_cleanup"],
    ["output_delete_confirmed", "output_cleanup"],
  ] as const)(
    "uses existing-effect authority for %s after membership loss",
    async (receiptType, effect) => {
      const unsafe = vi
        .fn()
        .mockResolvedValueOnce([{ claim_fence: "4" }])
        .mockResolvedValueOnce([
          {
            id: "proof",
            receipt_hash: "receipt",
            object_key: "object",
            object_version: "v1",
            payload: {},
          },
        ]);
      const withExistingEffect = vi.fn(
        async (
          _id: string,
          _token: string,
          _effect: string,
          run: (tx: { unsafe: typeof unsafe }) => Promise<unknown>,
        ) => run({ unsafe }),
      );
      const repository = createPostgresGenerationRepository({
        unsafe: vi.fn(async () => [
          { workspace_id: workspaceId, actor_id: actorId },
        ]),
        withServiceWorkspace: vi.fn(async () => {
          throw new IdentityError("FORBIDDEN", "Workspace access revoked");
        }),
        withExistingEffect,
      } as unknown as CreativeSql);
      if (!repository.findEvidence)
        throw new Error("Receipt lookup is required");
      const receipt = await repository.findEvidence({
        workspaceId,
        jobId,
        leaseToken: "lease-2",
        claimFence: 4,
        receiptType,
        attemptKey: "attempt",
      });
      expect(withExistingEffect).toHaveBeenCalledExactlyOnceWith(
        jobId,
        "lease-2",
        effect,
        expect.any(Function),
      );
      expect(unsafe).toHaveBeenLastCalledWith(
        expect.stringContaining("creative_generation_receipts"),
        [workspaceId, jobId, receiptType, "attempt"],
      );
      expect(receipt).toMatchObject({ id: "proof", objectVersion: "v1" });
    },
  );

  it("recovers a confirmed receipt when the lease is lost before the stored version reaches the job", async () => {
    const f = fixture();
    vi.mocked(f.repository.recordMaterializedOutput).mockRejectedValueOnce(
      new GenerationLeaseLostError(),
    );
    await expect(f.runner.runBatch()).rejects.toBeInstanceOf(
      GenerationLeaseLostError,
    );
    const intent = f.job.materializationIntents?.["0"];
    expect(intent?.objectVersion).toBeUndefined();
    f.job.claimFence++;
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 1,
    });
    expect(f.findEvidence).toHaveBeenCalledWith({
      workspaceId,
      jobId,
      leaseToken: "lease-2",
      claimFence: 4,
      receiptType: "output_put_confirmed",
      attemptKey: intent?.writeAttemptKey,
    });
    expect(f.job.resultManifest).toMatchObject({
      objects: [{ objectVersion: "storage-v1" }],
    });
    expect(f.compose).toHaveBeenCalledOnce();
    expect(f.put).toHaveBeenCalledOnce();
    expect(f.recordEvidence).toHaveBeenCalledTimes(4);
  });

  it("refuses a confirmed receipt for different bytes", async () => {
    const f = fixture();
    vi.mocked(f.repository.recordMaterializedOutput).mockRejectedValueOnce(
      new GenerationLeaseLostError(),
    );
    await expect(f.runner.runBatch()).rejects.toBeInstanceOf(
      GenerationLeaseLostError,
    );
    const intent = f.job.materializationIntents?.["0"];
    if (!intent) throw new Error("Expected stored intent");
    intent.checksumSha256 = "a".repeat(64);
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 0,
    });
    expect(f.markVerifiedAndQueueCapture).not.toHaveBeenCalled();
    expect(f.put).toHaveBeenCalledOnce();
    expect(f.compose).toHaveBeenCalledOnce();
  });

  it("defers a late batch item before dispatch and runs it on the next claim", async () => {
    const work: GenerationWorkItem[] = [
      { id: "first", workspaceId, jobId: variantId, kind: "capture" },
      { id: "render", workspaceId, jobId, kind: "dispatch" },
    ];
    const f = fixture({ work });
    const clock = vi.spyOn(Date, "now");
    const start = Date.now();
    try {
      if (!f.repository.getClaimedJob) throw new Error("Expected claim lookup");
      vi.mocked(f.repository.getClaimedJob).mockResolvedValueOnce({
        ...f.job,
        id: variantId,
        executionState: "output_verified",
      });
      f.capture.mockImplementationOnce(async () => {
        clock.mockReturnValue(start + 24_000);
      });
      await expect(f.runner.runBatch()).resolves.toEqual({
        claimed: 2,
        completed: 1,
      });
      expect(f.job.executionState).toBe("queued");
      expect(f.recordEvidence).not.toHaveBeenCalled();
      expect(f.bind).not.toHaveBeenCalled();
      expect(f.rescheduleWork).toHaveBeenCalledOnce();
      work.shift();
      await expect(f.runner.runBatch()).resolves.toEqual({
        claimed: 1,
        completed: 1,
      });
      expect(f.bind).toHaveBeenCalledExactlyOnceWith({
        timeoutMs: 15_000,
        deadlineAt: start + 39_000,
        signal: expect.any(AbortSignal),
      });
      expect(f.compose).toHaveBeenCalledOnce();
      expect(f.put).toHaveBeenCalledOnce();
    } finally {
      clock.mockRestore();
    }
  });

  it("recovers a confirmed put after losing the lease before capture was queued", async () => {
    const f = fixture();
    f.markVerifiedAndQueueCapture.mockRejectedValueOnce(
      new GenerationLeaseLostError(),
    );
    await expect(f.runner.runBatch()).rejects.toBeInstanceOf(
      GenerationLeaseLostError,
    );
    expect(f.job.resultManifest).toBeNull();
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 1,
    });
    expect(f.job.resultManifest).toMatchObject({
      objects: [{ objectVersion: "storage-v1" }],
    });
    expect(f.compose).toHaveBeenCalledOnce();
    expect(f.put).toHaveBeenCalledOnce();
    expect(f.recordEvidence).toHaveBeenCalledTimes(4);
    expect(f.markVerifiedAndQueueCapture).toHaveBeenLastCalledWith(
      expect.objectContaining({ leaseToken: "lease-2" }),
    );
  });

  it("does not compose a second time after an unknown write", async () => {
    const f = fixture({ store: "unknown" });

    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 0,
    });
    expect(f.compose).toHaveBeenCalledOnce();
    expect(f.verifyAndStore).toHaveBeenCalledOnce();
    expect(f.rescheduleWork).toHaveBeenCalledOnce();
    expect(f.markVerifiedAndQueueCapture).not.toHaveBeenCalled();
    expect(f.recordEvidence).toHaveBeenLastCalledWith(
      expect.objectContaining({
        receiptType: "output_put_unknown",
        leaseToken: "lease-1",
      }),
    );

    // A restart reclaims the same job under a fresh lease. The composition is
    // the billable effect, so it reconciles instead of running again.
    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 0,
    });
    expect(f.compose).toHaveBeenCalledOnce();
    expect(f.verifyAndStore).toHaveBeenCalledOnce();
    expect(f.prepare).toHaveBeenCalledOnce();
    expect(f.put).toHaveBeenCalledOnce();
    expect(f.rescheduleWork).toHaveBeenCalledTimes(2);
    expect(f.markProvider).toHaveBeenLastCalledWith({
      jobId,
      leaseToken: "lease-2",
      state: "reconciling",
    });
    expect(f.markVerifiedAndQueueCapture).not.toHaveBeenCalled();
    expect(f.capture).not.toHaveBeenCalled();
    expect(f.release).not.toHaveBeenCalled();
  });

  it("releases a cancelled job without composing anything", async () => {
    const f = fixture({ executionState: "cancelled_confirmed" });

    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 1,
    });

    expect(f.events).toEqual(["release"]);
    expect(f.release).toHaveBeenCalledExactlyOnceWith({
      job: f.job,
      leaseToken: "lease-1",
      claimFence: 3,
    });
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.compose).not.toHaveBeenCalled();
    expect(f.verifyAndStore).not.toHaveBeenCalled();
  });

  it("captures a restarted job that already composed instead of composing again", async () => {
    const f = fixture({ executionState: "output_verified" });

    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 1,
    });

    expect(f.events).toEqual(["capture"]);
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.compose).not.toHaveBeenCalled();
    expect(f.verifyAndStore).not.toHaveBeenCalled();
  });

  it("reauthorizes the pinned sources before the renderer resolves one", async () => {
    const f = fixture({ revalidate: false });

    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 1,
    });

    expect(f.events).toEqual([
      "revalidate",
      "failure:ACCESS_REVOKED_BEFORE_DISPATCH",
    ]);
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.compose).not.toHaveBeenCalled();
    expect(f.verifyAndStore).not.toHaveBeenCalled();
    expect(f.recordTerminalFailure).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ errorCode: "ACCESS_REVOKED_BEFORE_DISPATCH" }),
    );
  });

  it("keeps an unapproved effect from reaching a pinned source", async () => {
    const f = fixture({
      formatKey: "cutting-fruit",
      modeKey: "video",
      operation: "video",
      prompt: "Fruit first",
      durationMs: 15_000,
      sources: [
        { assetId: sceneAsset.first, version: 2, role: "scene" },
        { assetId: sceneAsset.second, version: 3, role: "scene" },
        { assetId: sceneAsset.music, version: 4, role: "music" },
      ],
      plan: [
        { beat: "hook", assetId: sceneAsset.first, version: 2 },
        { beat: "reveal", assetId: sceneAsset.second, version: 3 },
      ],
      capabilities: [
        {
          formatKey: "cutting-fruit",
          compositionKey: "cutting-fruit:card",
          mime: "video/mp4",
        },
      ],
    });

    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 1,
    });

    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.compose).not.toHaveBeenCalled();
    expect(f.verifyAndStore).not.toHaveBeenCalled();
    expect(f.recordTerminalFailure).toHaveBeenCalledOnce();
    expect(f.recordTerminalFailure.mock.calls[0][0]).toMatchObject({
      errorCode: "MISSING_CAPABILITY",
    });
  });

  it("keeps local rendering closed when no renderer is configured", async () => {
    const f = fixture({ configured: false });

    await expect(f.runner.runBatch()).resolves.toEqual({
      claimed: 1,
      completed: 1,
    });

    expect(f.events).toEqual(["failure:RENDER_UNAVAILABLE"]);
    expect(f.prepare).not.toHaveBeenCalled();
    expect(f.resolve).not.toHaveBeenCalled();
    expect(f.compose).not.toHaveBeenCalled();
  });

  it("accepts wall-of-text image mode and keeps it unavailable without a validated renderer", async () => {
    const parsed = generationRequestSchema.parse({
      ...request,
      formatKey: "wall-of-text",
      modeKey: "image",
      operation: "image",
    });
    expect(parsed.formatKey).toBe("wall-of-text");
    expect(parsed.modeKey).toBe("image");

    expect(
      resolveRenderEntryForMode({
        formatKey: "wall-of-text",
        modeKey: "image",
      }),
    ).toMatchObject({
      formatKey: "wall-of-text",
      moduleKey: "words",
      mime: "image/png",
      modeKey: "image",
      plan: "required",
    });
    expect(
      resolveRenderEntryForMode({
        formatKey: "wall-of-text",
        modeKey: "video",
      }),
    ).toBeUndefined();

    const resolveAndAuthorize = vi.fn();
    const quote = vi.fn();
    const useCase = createGenerationService({
      repository: {} as GenerationRepository,
      access: {
        resolveAndAuthorize,
        revalidateBeforeDispatch: vi.fn(),
      } as never,
      capabilities: {
        resolve: vi.fn(async () => ({ enabled: true, version: "render-v1" })),
      },
      billing: {
        quote,
        reserve: vi.fn(),
        capture: vi.fn(),
        release: vi.fn(),
        lookup: vi.fn(),
      },
    });

    await expect(
      useCase.prepareQuote({
        tx: {} as CreativeTransaction,
        workspaceId,
        actorId,
        request: parsed,
      }),
    ).rejects.toBeInstanceOf(GenerationUnavailableError);
    expect(resolveAndAuthorize).not.toHaveBeenCalled();
    expect(quote).not.toHaveBeenCalled();
  });

  it("pins every render entry to one exact catalog format key and container", () => {
    const catalog = new Set(
      studioFormats.map((format) => format.slug.split("?")[0]),
    );
    const formatKeys = renderRegistry.map((entry) => entry.formatKey);
    expect(new Set(formatKeys).size).toBe(formatKeys.length);
    expect(formatKeys).toContain("wall-of-text");
    for (const entry of renderRegistry) {
      expect(catalog.has(entry.formatKey)).toBe(true);
      expect(entry.modeKey).toBe(
        entry.mime === "image/png"
          ? "image"
          : entry.formatKey === "slideshow"
            ? "slideshow"
            : "video",
      );
      expect(resolveRenderEntry(entry.formatKey)).toBe(entry);
    }
    expect(
      renderRegistry
        .filter((entry) => entry.mime === "image/png")
        .map((entry) => entry.formatKey),
    ).toEqual(["wall-of-text"]);
  });

  it("refuses a composition without its authorized plan before resolving a pin", async () => {
    const entry = resolveRenderEntry("wall-of-text");
    if (!entry) throw new Error("wall-of-text has no render entry.");
    const resolve = vi.fn();
    const compose = vi.fn();
    const port = { capabilities: () => [], resolve, compose } as never;

    await expect(
      entry.render(
        {
          formatKey: "wall-of-text",
          prompt: "Bold card",
          durationMs: 0,
          sources: [{ assetId: sceneAsset.first, version: 2, role: "scene" }],
          captions: [],
        },
        port,
      ),
    ).rejects.toThrow("authorized render plan");
    expect(resolve).not.toHaveBeenCalled();
    expect(compose).not.toHaveBeenCalled();
  });
});
