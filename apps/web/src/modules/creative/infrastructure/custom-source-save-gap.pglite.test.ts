import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, expect, it, vi } from "vitest";
import { createCreativeService } from "../application/creative-service";
import { inspectMediaBytes } from "../application/media-service";
import { resolveReadyMediaReference } from "../application/ready-media";
import type {
  CreativeIdentityPort,
  CreativeTransaction,
} from "../domain/contracts";
import {
  createCreativeCollectionHandlers,
  createCreativeVariantHandler,
} from "../presentation/creative-handlers";
import { createGenerationHandlers } from "../presentation/generation-handlers";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";

const mounted = vi.hoisted(() => ({ runtime: undefined as unknown }));
vi.mock("./runtime", () => ({ getCreativeRuntime: () => mounted.runtime }));

import {
  GET as reloadVariants,
  POST as saveVariant,
} from "@/app/api/workspaces/[workspaceId]/creative/creatives/[creativeId]/variants/route";
import { POST as saveCreative } from "@/app/api/workspaces/[workspaceId]/creative/creatives/route";
import { POST as quote } from "@/app/api/workspaces/[workspaceId]/creative/quotes/route";

let db: PGlite | undefined;
afterEach(async () => {
  mounted.runtime = undefined;
  await db?.close();
  db = undefined;
});

/**
 * Bounded source-to-ready baseline, not upload/decoder/pilot acceptance.
 * Real: mounted save/quote endpoints, production CRUD, actual 0006 SQL,
 * persisted exact source and ready-media checks. Controlled: Identity principal,
 * decoder result and preexisting ready row. No quota reservation is fabricated.
 * This intentionally does not assert that ordinary Save draft should finalize.
 */
it.each(["image", "video"] as const)(
  "saves/reloads a checked Custom %s reference but the generation quote is not a no-AI completion",
  async (kind) => {
    const database = new PGlite();
    db = database;
    await database.exec(
      await readFile(
        new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
        "utf8",
      ),
    );
    const workspaceId = randomUUID(),
      actorId = randomUUID(),
      mediaId = randomUUID();
    const tx: CreativeTransaction = {
      unsafe: async <T extends Record<string, unknown>>(
        sql: string,
        values: readonly unknown[] = [],
      ) => (await database.query<T>(sql, [...values])).rows,
    };
    const principal = {
      workspaceId,
      actorId,
      permissions: new Set(["read", "write", "generate", "archive"] as const),
    };
    const identity: CreativeIdentityPort = {
      guardMutation: vi.fn(),
      withWorkspaceRead: async (_request, run) => run(principal, tx),
      withWorkspaceMutation: async (_request, _required, run) =>
        database.transaction(async (transaction) =>
          run(principal, {
            unsafe: async <T extends Record<string, unknown>>(
              sql: string,
              values: readonly unknown[] = [],
            ) => (await transaction.query<T>(sql, [...values])).rows,
          }),
        ),
    };
    // Complete PNG; video bytes exercise only sniff/probe contract, not decoding.
    const bytes =
      kind === "image"
        ? Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
            "base64",
          )
        : Buffer.from([
            0, 0, 0, 24, 102, 116, 121, 112, 105, 115, 111, 109, 0, 0, 0, 0,
            105, 115, 111, 109, 109, 112, 52, 50,
          ]);
    const inspection = await inspectMediaBytes(bytes, "custom", {
      inspect: async () =>
        kind === "image"
          ? { kind, mime: "image/png", width: 1, height: 1 }
          : {
              kind,
              mime: "video/mp4",
              width: 16,
              height: 16,
              durationMs: 1000,
            },
    });
    await tx.unsafe(
      `INSERT INTO creative_media(id,workspace_id,created_by,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,width,height,duration_ms,status,upload_state,quota_state,expires_at) VALUES($1,$2,$3,$4,'controlled-version','custom',$5,$5,$6,$7,$8,$9,$10,'ready','complete','committed',now()+interval '1 day')`,
      [
        mediaId,
        workspaceId,
        actorId,
        `creative/private/${workspaceId}/uploads/${mediaId}`,
        bytes.length,
        inspection.mime,
        createHash("sha256").update(bytes).digest("hex"),
        inspection.width,
        inspection.height,
        inspection.durationMs ?? null,
      ],
    );
    expect(
      await resolveReadyMediaReference(tx, {
        workspaceId,
        mediaId,
        version: 1,
        purpose: kind,
      }),
    ).toMatchObject({ mediaId, version: 1, purpose: kind });
    expect(
      await resolveReadyMediaReference(tx, {
        workspaceId: randomUUID(),
        mediaId,
        version: 1,
        purpose: kind,
      }),
    ).toBeNull();
    const service = createCreativeService(createPostgresCreativeRepository());
    const generationService = { prepareQuote: vi.fn() };
    mounted.runtime = {
      collections: createCreativeCollectionHandlers({ identity, service }),
      variants: createCreativeVariantHandler({ identity, service }),
      generation: createGenerationHandlers({
        identity,
        service: generationService as never,
      }),
    };
    const request = (path: string, body?: unknown) =>
      new Request(
        `https://test.invalid/api/workspaces/${workspaceId}/creative/${path}`,
        {
          method: body === undefined ? "GET" : "POST",
          ...(body === undefined
            ? {}
            : {
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
              }),
        },
      );
    const created = await saveCreative(
      request("creatives", {
        title: `Custom ${kind}`,
        formatKey: "custom",
        modeKey: kind,
      }),
    );
    expect(created.status).toBe(201);
    const creativeId = (await created.json()).data.creative.id;
    const context = { params: Promise.resolve({ creativeId }) };
    const input = {
      formatKey: "custom",
      modeKey: kind,
      media: [{ assetId: mediaId, version: 1 }],
      notes: null,
    };
    expect(
      (
        await saveVariant(
          request(`creatives/${creativeId}/variants`, { input }),
          context,
        )
      ).status,
    ).toBe(201);
    const reloaded = await reloadVariants(
      request(`creatives/${creativeId}/variants`),
      context,
    );
    const variants = (await reloaded.json()).data.variants;
    expect(variants).toHaveLength(1);
    expect(variants[0]).toMatchObject({
      lifecycle: "draft",
      input,
      submittedInput: null,
      job: null,
    });
    // Actual existing quote endpoint rejects a no-model/no-prompt attachment intent.
    expect(
      (
        await quote(
          request("quotes", {
            operation: kind,
            formatKey: "custom",
            modeKey: kind,
            creativeId,
            variantId: variants[0].id,
            media: input.media,
          }),
        )
      ).status,
    ).toBe(400);
    expect(generationService.prepareQuote).not.toHaveBeenCalled();
    for (const table of [
      "creative_jobs",
      "creative_quotes",
      "creative_outbox",
    ]) {
      expect(
        (
          await tx.unsafe<{ count: string }>(
            `SELECT count(*)::text AS count FROM ${table}`,
          )
        )[0]?.count,
      ).toBe("0");
    }
  },
);
