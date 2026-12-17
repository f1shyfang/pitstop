import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import {
  type GenerationRequest,
  GenerationValidationError,
} from "../application/generation-jobs";
import type { CreativeTransaction } from "../domain/contracts";
import { createPostgresGenerationAccess } from "./generation-access";
import type {
  CreativeSql,
  CreativeSqlTransaction,
} from "./postgres-creative-repository";

const migrationPath = fileURLToPath(
  new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
);
const workspaceId = "40000000-0000-4000-8000-000000000001";
const actorId = "40000000-0000-4000-8000-000000000002";

async function fixture() {
  const db = new PGlite();
  await db.exec(await readFile(migrationPath, "utf8"));
  const bind = (): CreativeSqlTransaction => ({
    async unsafe<T extends Record<string, unknown>>(
      query: string,
      values: readonly unknown[] = [],
    ) {
      const result = await db.query(query, [...values]);
      return result.rows as T[];
    },
  });
  const sql: CreativeSql = {
    ...bind(),
    async begin<T>(run: (tx: CreativeSqlTransaction) => Promise<T>) {
      await db.exec("BEGIN");
      try {
        const result = await run(bind());
        await db.exec("COMMIT");
        return result;
      } catch (error) {
        await db.exec("ROLLBACK");
        throw error;
      }
    },
    async withServiceWorkspace<T>(
      _workspaceId: string,
      _actorId: string,
      run: (tx: CreativeSqlTransaction) => Promise<T>,
    ) {
      return this.begin(run);
    },
  };
  const [creative] = await sql.unsafe<{ id: string }>(
    `INSERT INTO creative_creatives(workspace_id,created_by,updated_by,title,format_key,mode_key)
      VALUES($1,$2,$2,'Draft','ai','ai:image') RETURNING id`,
    [workspaceId, actorId],
  );
  const [variant] = await sql.unsafe<{ id: string }>(
    `INSERT INTO creative_variants(workspace_id,creative_id,created_by) VALUES($1,$2,$3) RETURNING id`,
    [workspaceId, creative.id, actorId],
  );
  const [annotation] = await sql.unsafe<{ id: string }>(
    `INSERT INTO creative_annotation_revisions(workspace_id,variant_id,revision,caption,edited_by)
      VALUES($1,$2,1,'Exact caption',$3) RETURNING id`,
    [workspaceId, variant.id, actorId],
  );
  await sql.unsafe(
    `INSERT INTO creative_annotation_heads(workspace_id,variant_id,revision_id) VALUES($1,$2,$3)`,
    [workspaceId, variant.id, annotation.id],
  );
  const [media] = await sql.unsafe<{ id: string }>(
    `INSERT INTO creative_media(workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,status,upload_state,quota_state,multipart_state,expires_at)
      VALUES($1,$2,'private/source','v1','library',3,3,'image/png',repeat('a',64),20,10,'ready','complete','committed','complete',now()+interval '1 year') RETURNING id`,
    [workspaceId, actorId],
  );
  return {
    db,
    sql,
    variantId: variant.id,
    annotationRevisionId: annotation.id,
    mediaId: media.id,
    creativeId: creative.id,
  };
}

function request(input: Partial<GenerationRequest> = {}): GenerationRequest {
  return {
    operation: "image",
    formatKey: "ai",
    modeKey: "ai:image",
    model: "image-v1",
    prompt: "A prompt",
    options: {},
    inspiration: [],
    media: [],
    sets: [],
    ...input,
  };
}

describe("PostgreSQL generation access resolver", () => {
  it("binds canonical requests to exact annotation and ready-media snapshots without private object keys", async () => {
    const data = await fixture();
    try {
      const access = createPostgresGenerationAccess(data.sql);
      const resolved = await access.resolveAndAuthorize({
        tx: data.sql,
        workspaceId,
        actorId,
        request: request({
          creativeId: data.creativeId,
          variantId: data.variantId,
          media: [{ assetId: data.mediaId, version: 1 }],
        }),
      });
      expect(resolved.canonicalInput).toMatchObject({
        annotationRevisionId: data.annotationRevisionId,
        variantId: data.variantId,
      });
      expect(resolved.authorizedSources).toMatchObject({
        media: [
          {
            id: data.mediaId,
            version: 1,
            mime: "image/png",
            checksumSha256: "a".repeat(64),
          },
        ],
        annotation: {
          id: data.annotationRevisionId,
          revision: 1,
          caption: "Exact caption",
        },
      });
      expect(JSON.stringify(resolved)).not.toContain("private/source");
    } finally {
      await data.db.close();
    }
  });

  it("rejects a foreign revision or media version instead of falling back to the current head", async () => {
    const data = await fixture();
    try {
      const access = createPostgresGenerationAccess(data.sql);
      await expect(
        access.resolveAndAuthorize({
          tx: data.sql,
          workspaceId,
          actorId,
          request: request({
            variantId: data.variantId,
            annotationRevisionId: "50000000-0000-4000-8000-000000000099",
          }),
        }),
      ).rejects.toBeInstanceOf(GenerationValidationError);
      await expect(
        access.resolveAndAuthorize({
          tx: data.sql,
          workspaceId,
          actorId,
          request: request({ media: [{ assetId: data.mediaId, version: 2 }] }),
        }),
      ).rejects.toBeInstanceOf(GenerationValidationError);
    } finally {
      await data.db.close();
    }
  });

  it("rejects a Brand reference for another workspace and keeps brief/inspiration unsupported", async () => {
    const data = await fixture();
    try {
      const access = createPostgresGenerationAccess(data.sql);
      await expect(
        access.resolveAndAuthorize({
          tx: data.sql,
          workspaceId,
          actorId,
          request: request({
            brandRef: {
              id: "40000000-0000-4000-8000-000000000099",
              version: "3",
            },
          }),
        }),
      ).rejects.toBeInstanceOf(GenerationValidationError);
      await expect(
        access.resolveAndAuthorize({
          tx: data.sql,
          workspaceId,
          actorId,
          request: request({ briefRef: { id: "brief-1", version: "1" } }),
        }),
      ).rejects.toBeInstanceOf(GenerationValidationError);
      await expect(
        access.resolveAndAuthorize({
          tx: data.sql,
          workspaceId,
          actorId,
          request: request({
            inspiration: [{ sourceId: "source-1", version: "1" }],
          }),
        }),
      ).rejects.toBeInstanceOf(GenerationValidationError);
    } finally {
      await data.db.close();
    }
  });

  it("revalidates a repeated ready asset association once while rejecting conflicting captured versions", async () => {
    const sql = {} as CreativeSql;
    const access = createPostgresGenerationAccess(sql);
    const assetId = "60000000-0000-4000-8000-000000000009";
    const brand = {
      schemaVersion: 2,
      workspaceId,
      knowledgeRevision: 9,
      contentHash: "c".repeat(64),
      promotion: null,
      media: {
        completeness: "complete",
        assets: [
          { assetId, version: "1" },
          { assetId, version: "1" },
        ],
      },
    };
    const tx = {
      unsafe: vi.fn(async () => [{ id: assetId, version: 1 }]),
    } as unknown as CreativeTransaction;
    expect(
      await access.revalidateInTransaction?.({
        tx,
        workspaceId,
        snapshot: { references: { brand } },
      }),
    ).toBe(true);
    expect(tx.unsafe).toHaveBeenCalledOnce();
    const conflicting = {
      ...brand,
      media: {
        completeness: "complete",
        assets: [
          { assetId, version: "1" },
          { assetId, version: "2" },
        ],
      },
    };
    expect(
      await access.revalidateInTransaction?.({
        tx,
        workspaceId,
        snapshot: { references: { brand: conflicting } },
      }),
    ).toBe(false);
    expect(tx.unsafe).toHaveBeenCalledOnce();
  });

  it("revalidates captured Brand readiness and promotion expiry before dispatch without recapturing current knowledge", async () => {
    const data = await fixture();
    try {
      const access = createPostgresGenerationAccess(data.sql);
      const brand = {
        schemaVersion: 2,
        workspaceId,
        knowledgeRevision: 9,
        contentHash: "d".repeat(64),
        capturedAt: new Date().toISOString(),
        timezone: "UTC",
        timezoneSource: "utc-fallback",
        promotion: null,
        media: {
          completeness: "complete",
          assets: [
            { assetId: data.mediaId, version: "1" },
            { assetId: data.mediaId, version: "1" },
          ],
        },
      };
      const snapshot = {
        operation: "image",
        formatKey: "ai",
        modeKey: "ai:image",
        model: "image-v1",
        prompt: "A prompt",
        options: {},
        references: { media: [], sets: [], brand },
      };
      expect(
        await access.revalidateBeforeDispatch({
          workspaceId,
          actorId,
          snapshot,
        }),
      ).toBe(true);
      await data.sql.unsafe(
        `UPDATE creative_media SET status='rejected' WHERE workspace_id=$1 AND id=$2`,
        [workspaceId, data.mediaId],
      );
      expect(
        await access.revalidateBeforeDispatch({
          workspaceId,
          actorId,
          snapshot,
        }),
      ).toBe(false);
      const expired = {
        ...snapshot,
        references: {
          ...snapshot.references,
          brand: {
            ...brand,
            media: { completeness: "complete", assets: [] },
            promotion: { text: "Offer", lastDay: "2000-01-01" },
          },
        },
      };
      expect(
        await access.revalidateBeforeDispatch({
          workspaceId,
          actorId,
          snapshot: expired,
        }),
      ).toBe(false);
    } finally {
      await data.db.close();
    }
  });
});

it("does not admit a slide-composition variant to a generic AI producer by dropping its composition", async () => {
  const f = await fixture();
  try {
    await f.db.query(
      `UPDATE creative_variants SET draft_input=$2::jsonb WHERE id=$1`,
      [
        f.variantId,
        JSON.stringify({ slideComposition: { version: 1, slides: [] } }),
      ],
    );
    const access = createPostgresGenerationAccess(f.sql);
    await expect(
      access.resolveAndAuthorize({
        tx: f.sql,
        workspaceId,
        actorId,
        request: request({ creativeId: f.creativeId, variantId: f.variantId }),
      }),
    ).rejects.toThrow(/slide.*draft|composition.*draft/i);
  } finally {
    await f.db.close();
  }
});

it("preserves already-submitted snapshot revalidation without reinterpreting opaque historical draft metadata", async () => {
  const f = await fixture();
  try {
    const access = createPostgresGenerationAccess(f.sql);
    const resolved = await access.resolveAndAuthorize({
      tx: f.sql,
      workspaceId,
      actorId,
      request: request({ creativeId: f.creativeId, variantId: f.variantId }),
    });
    const snapshot = {
      ...resolved.canonicalInput,
      references: resolved.authorizedSources,
    };
    // Historical controlled fixture: the stored submitted snapshot remains authoritative.
    // This does not admit or execute a newly authored slide draft.
    await f.db.query(
      `UPDATE creative_variants SET lifecycle='queued',submitted_input=$2::jsonb,input_hash=repeat('b',64),draft_input=$3::jsonb WHERE id=$1`,
      [
        f.variantId,
        JSON.stringify(snapshot),
        JSON.stringify({ slideComposition: { version: 1, slides: [] } }),
      ],
    );
    expect(
      await access.revalidateBeforeDispatch({ workspaceId, actorId, snapshot }),
    ).toBe(true);
  } finally {
    await f.db.close();
  }
});

it("does not admit a static text variant to a generic AI producer by dropping its composition", async () => {
  const f = await fixture();
  try {
    await f.db.query(
      `UPDATE creative_variants SET draft_input=$2::jsonb WHERE id=$1`,
      [
        f.variantId,
        JSON.stringify({
          staticTextComposition: { version: 1, text: "private title" },
        }),
      ],
    );
    const access = createPostgresGenerationAccess(f.sql);
    await expect(
      access.resolveAndAuthorize({
        tx: f.sql,
        workspaceId,
        actorId,
        request: request({ creativeId: f.creativeId, variantId: f.variantId }),
      }),
    ).rejects.toThrow(/static.*draft|composition.*draft/i);
  } finally {
    await f.db.close();
  }
});
