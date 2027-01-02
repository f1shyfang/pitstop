import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { expect, it } from "vitest";
import { createAnnotationService } from "../application/annotations";
import { createCreativeService } from "../application/creative-service";
import type {
  CreativePrincipal,
  CreativeTransaction,
} from "../domain/contracts";
import { createAnnotationHandlers } from "../presentation/annotation-handlers";
import { postgresAnnotationRepository } from "./postgres-annotation-repository";
import { createPostgresCreativeRepository } from "./postgres-creative-repository";

it("rejects a current caption and feedback save after archive without changing history or head", async () => {
  const db = new PGlite();
  const editor: CreativePrincipal = {
    workspaceId: randomUUID(),
    actorId: randomUUID(),
    permissions: new Set(["read", "write"]),
  };
  const owner: CreativePrincipal = {
    ...editor,
    actorId: randomUUID(),
    permissions: new Set(["read", "write", "archive"]),
  };
  const transaction = <T>(run: (tx: CreativeTransaction) => Promise<T>) =>
    db.transaction((sql) =>
      run({
        async unsafe<Row extends Record<string, unknown>>(
          query: string,
          values: readonly unknown[] = [],
        ) {
          return (await sql.query<Row>(query, [...values])).rows;
        },
      }),
    );
  try {
    await db.exec(
      await readFile(
        new URL("../../../../drizzle/0006_creative.sql", import.meta.url),
        "utf8",
      ),
    );
    const repository = createPostgresCreativeRepository();
    const creative = await transaction((tx) =>
      repository.createCreative(tx, owner, {
        title: "Draft",
        formatKey: "wall-of-text",
        modeKey: "image",
        origin: {},
      }),
    );
    const variant = await transaction((tx) =>
      repository.createVariant(tx, owner, creative.id, {
        input: { formatKey: "wall-of-text", modeKey: "image", prompt: "Text" },
        language: "en",
      }),
    );
    const service = createAnnotationService(postgresAnnotationRepository);
    const handlers = createAnnotationHandlers({
      service,
      identity: {
        guardMutation() {},
        withWorkspaceRead: (_, run) => transaction((tx) => run(editor, tx)),
        withWorkspaceMutation: (_, required, run) => {
          expect(required).toBe("member");
          return transaction((tx) => run(editor, tx));
        },
      },
    });
    const save = (expectedVersion: number, caption: string, feedback: string) =>
      handlers.PATCH(
        new Request("https://studio.test/annotations", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedVersion, caption, feedback }),
        }),
        { params: Promise.resolve({ variantId: variant.id }) },
      );
    const accepted = await save(1, "Active", "good");
    expect(accepted.status).toBe(200);
    const { annotation } = (await accepted.json()).data;
    expect(annotation).toMatchObject({
      revision: 2,
      headVersion: 2,
      caption: "Active",
      feedback: "good",
    });

    await transaction((tx) =>
      createCreativeService(repository).archiveCreative(
        tx,
        owner,
        creative.id,
        creative.version,
      ),
    );
    expect(
      (await save(annotation.headVersion, "Archived", "not_for_us")).status,
    ).toBe(409);
    const history = await db.query(
      `SELECT id, edited_by FROM creative_annotation_revisions
       WHERE workspace_id=$1 AND variant_id=$2 ORDER BY revision`,
      [editor.workspaceId, variant.id],
    );
    expect(history.rows).toEqual([
      { id: expect.any(String), edited_by: owner.actorId },
      { id: annotation.revisionId, edited_by: editor.actorId },
    ]);
    const head = await db.query(
      "SELECT revision_id, version FROM creative_annotation_heads WHERE workspace_id=$1 AND variant_id=$2",
      [editor.workspaceId, variant.id],
    );
    expect(head.rows).toEqual([
      { revision_id: annotation.revisionId, version: 2 },
    ]);
    expect(
      await transaction((tx) =>
        service.getExact(tx, editor, variant.id, annotation.revisionId),
      ),
    ).toEqual(annotation);
  } finally {
    await db.close();
  }
});
