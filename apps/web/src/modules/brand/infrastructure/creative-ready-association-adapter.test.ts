import { randomUUID } from "node:crypto";
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { BrandMediaService } from "../application/brand-media-service";
import type { BrandMediaLink } from "../domain/media";
import { createCreativeReadyAssociationAdapter } from "./creative-ready-association-adapter";

type CreativeFixtureRow = {
  workspace_id: string;
  id: string;
  version: number;
  status: string;
  upload_state: string;
  quota_state: string;
  context: string;
  mime: string | null;
  byte_size: number | null;
  checksum_sha256: string | null;
  storage_version: string | null;
  object_key: string;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
};

const workspaceId = "00000000-0000-4000-8000-000000000401";
const profileId = "00000000-0000-4000-8000-000000000402";

function readyRow(
  id: string,
  input: { status?: string; version?: number } = {},
): CreativeFixtureRow {
  return {
    workspace_id: workspaceId,
    id,
    version: input.version ?? 1,
    status: input.status ?? "ready",
    upload_state: input.status === "validating" ? "validating" : "complete",
    quota_state: "committed",
    context: "product_image",
    mime: "image/png",
    byte_size: 4096,
    checksum_sha256: "e".repeat(64),
    storage_version: "immutable-test-version",
    object_key: `private/${workspaceId}/${id}`,
    width: 1200,
    height: 800,
    duration_ms: null,
  };
}

function fakeAppTx(rows: CreativeFixtureRow[]) {
  const dialect = new PgDialect();
  const calls: Array<{
    sql: string;
    assetIds: string[];
    transaction: unknown;
  }> = [];
  const transaction = {
    execute: vi.fn(async function (this: unknown, statement: SQL) {
      const query = dialect.sqlToQuery(statement);
      const params = query.params.map(String);
      const [scopedWorkspaceId, ...assetIds] = params;
      calls.push({
        sql: query.sql,
        assetIds,
        transaction: this,
      });
      return rows.filter(
        (row) =>
          row.workspace_id === scopedWorkspaceId && assetIds.includes(row.id),
      );
    }),
  };
  return {
    transaction: transaction as unknown as AppTx,
    calls,
    execute: transaction.execute,
  };
}

function mediaLink(
  assetId: string,
  productId: string,
  ordinal: number,
): BrandMediaLink {
  return {
    id: randomUUID(),
    workspaceId,
    profileId,
    assetId,
    assetVersion: "1",
    usage: "product_image",
    productId,
    ordinal,
    createdAt: "2026-10-25T00:00:00.000Z",
  };
}

describe("Brand Creative ready-association adapter inspection bounds", () => {
  it.each([
    { count: 0, batches: [] },
    { count: 50, batches: [50] },
    { count: 51, batches: [50, 1] },
    { count: 100, batches: [50, 50] },
  ])(
    "inspects $count references in bounded batches on the supplied AppTx",
    async ({ count, batches }) => {
      const refs = Array.from({ length: count }, () => ({
        assetId: randomUUID(),
        version: "1",
      }));
      const tx = fakeAppTx(refs.map((ref) => readyRow(ref.assetId)));
      const adapter = createCreativeReadyAssociationAdapter();
      const inspections = await adapter.inspect(
        tx.transaction,
        workspaceId,
        refs,
      );

      expect(inspections).toHaveLength(count);
      expect(inspections.map((item) => item.assetId)).toEqual(
        refs.map((ref) => ref.assetId),
      );
      expect(tx.calls.map((call) => call.assetIds.length)).toEqual(batches);
      expect(tx.calls.every((call) => call.assetIds.length <= 50)).toBe(true);
      expect(
        tx.calls.every((call) => call.transaction === tx.transaction),
      ).toBe(true);
    },
  );

  it("completes context media inspection for 51 refs across two products and falls back past a pending main photo", async () => {
    const productA = randomUUID();
    const productB = randomUUID();
    const productARefs = Array.from({ length: 50 }, (_, index) =>
      mediaLink(randomUUID(), productA, index),
    );
    const productBRefs = [mediaLink(randomUUID(), productB, 0)];
    const firstA = productARefs[0];
    const firstB = productBRefs[0];
    const secondA = productARefs[1];
    if (!firstA || !firstB || !secondA) {
      throw new Error("The media fixture must include the selected links");
    }
    const pageLinks = [firstA, firstB];
    const rows = [
      readyRow(firstA.assetId, { status: "validating" }),
      ...productARefs.slice(1).map((link) => readyRow(link.assetId)),
      readyRow(firstB.assetId),
    ];
    const tx = fakeAppTx(rows);
    const repository = {
      async listPageState(
        _workspace: string,
        _transaction: object,
        _query: unknown,
      ) {
        return {
          profileId,
          revision: 3,
          items: pageLinks,
          hasMore: false,
        };
      },
      async productImagesForMain(
        _transaction: object,
        _workspace: string,
        _profile: string,
        productId: string,
        limit: number,
      ) {
        return (productId === productA ? productARefs : productBRefs).slice(
          0,
          limit,
        );
      },
    };
    const service = new BrandMediaService(
      repository as never,
      createCreativeReadyAssociationAdapter(),
    );

    const page = await service.list({
      transaction: tx.transaction,
      workspaceId,
    });
    const inspections = tx.calls.filter(
      (call) => !call.sql.includes("FOR SHARE"),
    );
    const previews = tx.calls
      .filter((call) => call.sql.includes("FOR SHARE"))
      .flatMap((call) => call.assetIds);

    expect(inspections.map((call) => call.assetIds.length)).toEqual([50, 1]);
    expect(previews).toEqual([secondA.assetId, firstB.assetId]);
    expect(page.nextCursor).toBeNull();
    expect(page.items).toMatchObject([
      {
        assetId: firstA.assetId,
        availability: "pending",
        isMain: false,
      },
      {
        assetId: firstB.assetId,
        availability: "ready",
        isMain: true,
      },
    ]);
  });
});
