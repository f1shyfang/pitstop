import { createHash } from "node:crypto";
import { PgDialect } from "drizzle-orm/pg-core";
import { type SQL } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import type {
  PilotOpeningMeterResult,
  PilotPreparedOwnerCapacityView,
} from "@/modules/billing/application/pilot-ports";
import { PILOT_METERS, PILOT_POLICY, PILOT_POLICY_HASH } from "@/modules/billing/domain/pilot-policy";
import { lockPilotEnrollmentActorInTransaction } from "@/modules/billing/application/pilot-enrollment-lock";
import {
  grantPilotWorkspaceInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";
import { identityOperations } from "@/modules/identity/infrastructure/schema";
import {
  billingPilotActorSlots,
  billingPilotOpeningHeaders,
  billingPilotUsage,
} from "@/modules/billing/infrastructure/pilot-schema";
import {
  createIntelligencePilotCapacityCollector,
  readIntelligencePilotCapacityEvidenceInTransaction,
} from "./pilot-capacity-evidence";
import { createPlanningPilotCapacityCollector } from "@/modules/planning/infrastructure/pilot-capacity-snapshot";
import { createAdvertisingPilotCapacityCollector } from "@/modules/advertising/infrastructure/pilot-capacity-snapshot";

vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspaceInTransaction: vi.fn(async (_tx, actor, workspaceId) => ({
    workspaceId,
    actor,
    role: "owner",
  })),
}));
vi.mock("@/lib/audit", () => ({
  appendAuditReturningId: vi.fn(async () => "00000000-0000-4000-8000-000000000099"),
  registerAuditActions: vi.fn(),
}));

const HASH = "a".repeat(64);
const UUID = "00000000-0000-4000-8000-000000000001";
const WORKSPACE = "10000000-0000-4000-8000-000000000002";
const OPERATION = "00000000-0000-4000-8000-000000000003";
const ACTOR = { userId: UUID } as never;
const fakeTx = { execute: vi.fn() } as unknown as AppTx;
const prepared = {
  domainOperation: "intelligence.competitor.create",
  requestKey: "request-key-00001",
  requestDigest: HASH,
  grantId: UUID,
  allocationId: UUID,
  lifecycleGeneration: "1",
  resourceId: "00000000-0000-4000-8000-000000000004",
  operationId: UUID,
  reservationId: UUID,
  openingManifestId: null,
  openingEntryOrdinal: null,
  backing: "pilot_reservation",
} as PilotPreparedOwnerCapacityView;

type Collector = ReturnType<typeof createIntelligencePilotCapacityCollector>;
type SourceRow = Readonly<{ id: string; version: string; archived: boolean; sourceRow: string }>;
type ExecutedQuery = Readonly<{ text: string; params: readonly unknown[] }>;

function sourceUuid(ordinal: number): string {
  return `00000000-0000-4000-8000-${ordinal.toString(16).padStart(12, "0")}`;
}

function sourceRowsFor(rows: readonly SourceRow[]): readonly (Record<string, unknown> & { id: string })[] {
  return rows.map((row) => ({
    id: row.id,
    version: row.version,
    revision: row.version,
    archived_at: row.archived ? "2026-01-01T00:00:00.000000Z" : null,
    is_active: !row.archived,
    source_row: row.sourceRow,
  }));
}

async function collectThroughGrant(
  base: Collector,
  rows: readonly SourceRow[],
  malformedSourceResult = false,
): Promise<{ result: PilotOpeningMeterResult; sourceQueries: ExecutedQuery[] }> {
  // Synthetic AppTx adapter: the real grant, permit issuer and central scanner run; only
  // persistence responses are fixture values, and the fixture stops before writing the seal.
  let captured: PilotOpeningMeterResult | undefined;
  const sourceQueries: ExecutedQuery[] = [];
  const fullRows = sourceRowsFor(rows);
  const tableName =
    base.id === "intelligence.competitors.v1"
      ? "intelligence_competitors"
      : base.id === "planning.campaigns.v1"
        ? "planning_campaigns"
        : "advertising_campaigns";
  const tx = {
    async execute(input: SQL) {
      const query = new PgDialect().sqlToQuery(input);
      const text = query.sql.toLowerCase();
      if (text.includes(`from ${tableName}`)) {
        sourceQueries.push({ text: query.sql, params: query.params });
        const cursor = query.params.find(
          (value) => typeof value === "string" && rows.some((row) => row.id === value),
        );
        const selected = fullRows
          .filter((row) => cursor === undefined || row.id > String(cursor))
          .slice(0, 201);
        return malformedSourceResult ? { data: selected } : { rows: selected };
      }
      if (text.includes("current_setting('statement_timeout')"))
        return { rows: [{ statement_timeout: "0" }] };
      if (text.includes("select user_id from identity_preferences"))
        return { rows: [{ user_id: UUID }] };
      if (text.includes("billing_pilot_policies"))
        return { rows: [{ policy_hash: PILOT_POLICY_HASH, policy_document: PILOT_POLICY }] };
      if (text.includes("billing_pilot_grants")) return { rows: [] };
      return { rows: [] };
    },
    select() {
      let table: unknown;
      const resolved = () => {
        if (table === identityOperations) return [{ resultWorkspaceId: WORKSPACE }];
        if (table === billingPilotActorSlots) return [];
        if (table === billingPilotUsage) return PILOT_METERS.map((meter) => ({ meter }));
        return [];
      };
      const thenable = () => ({ then: (resolve: (value: unknown) => unknown) => Promise.resolve(resolved()).then(resolve) });
      const builder = {
        from(value: unknown) { table = value; return this; },
        where() { return this; },
        limit() { return thenable(); },
        orderBy() { return this; },
        for() { return thenable(); },
      };
      return builder;
    },
    insert(table: unknown) {
      if (table === billingPilotOpeningHeaders)
        throw new Error("fixture_stop_after_opening_scan");
      return {
        values() { return this; },
        returning() {
          return Promise.resolve([{ id: "00000000-0000-4000-8000-000000000010", workspaceId: WORKSPACE }]);
        },
        then(resolve: (value: unknown) => unknown) { return Promise.resolve(undefined).then(resolve); },
      };
    },
    update() {
      return { set() { return this; }, where() { return Promise.resolve(undefined); } };
    },
  } as unknown as AppTx;
  const collector = Object.freeze({
    ...base,
    async collectInTransaction(transaction: AppTx, permit: Parameters<Collector["collectInTransaction"]>[1]) {
      captured = await base.collectInTransaction(transaction, permit);
      return captured;
    },
  });
  const enrollmentLock = await lockPilotEnrollmentActorInTransaction(tx, ACTOR);
  try {
    await grantPilotWorkspaceInTransaction(
      tx,
      { workspaceId: WORKSPACE as never, actor: ACTOR, role: "owner" },
      { operationId: OPERATION, source: "owner_enrollment" },
      enrollmentLock,
      { [base.meter]: collector } as never,
    );
  } catch (error) {
    if ((error as Error).message !== "fixture_stop_after_opening_scan" && !captured)
      throw error;
  }
  if (!captured) throw new Error("central opening scanner did not return a result");
  return { result: captured, sourceQueries };
}

function sourceJson(ordinal: number, content = "base") {
  return JSON.stringify({ id: sourceUuid(ordinal), name: content, ordinal });
}

const collectorCases: Array<{ name: string; create: () => Collector; kind: string }> = [
  { name: "Intelligence", create: () => createIntelligencePilotCapacityCollector(HASH), kind: "intelligence_competitor" },
  { name: "Planning", create: () => createPlanningPilotCapacityCollector(HASH), kind: "planning_campaign" },
  { name: "Advertising", create: () => createAdvertisingPilotCapacityCollector(HASH), kind: "advertising_campaign" },
];

describe("Intelligence pilot capacity source", () => {
  it("requires a trusted static SHA256 source pin", () => {
    expect(() => createIntelligencePilotCapacityCollector("not-a-hash")).toThrow(
      "invalid_collector_source_hash",
    );
  });

  it("rejects source evidence requests from nonowners before querying owner tables", async () => {
    await expect(
      readIntelligencePilotCapacityEvidenceInTransaction(
        fakeTx,
        {
          workspaceId: UUID as never,
          role: "member",
          actor: { userId: UUID as never } as never,
        },
        prepared,
      ),
    ).rejects.toThrow("invalid_intelligence_prepared_capacity_scope");
    expect(fakeTx.execute).not.toHaveBeenCalled();
  });

  it("accepts the actual composite-key receipt and returns only its canonical locator", async () => {
    const tx = {
      execute: vi.fn().mockResolvedValue({
        rows: [
          {
            resource_version: "1",
            archived_at: null,
            receipt_state: "committed",
            receipt_input_digest: HASH,
            receipt_resource_id: prepared.resourceId,
            receipt_outcome: "created",
            receipt_resource_version: "1",
            receipt_current: true,
          },
        ],
      }),
    } as unknown as AppTx;
    const evidence = await readIntelligencePilotCapacityEvidenceInTransaction(
      tx,
      {
        workspaceId: UUID as never,
        role: "owner",
        actor: { userId: UUID as never } as never,
      },
      prepared,
    );

    expect(evidence).toMatchObject({
      resourceId: prepared.resourceId,
      currentResourceVersion: 1,
      active: true,
    });
    expect(evidence.domainReceiptId).toMatch(/^imr1;/);
    expect(evidence.domainReceiptId).toBe(
      `imr1;S36:${UUID};S36:${UUID};S17:competitor.create;S17:request-key-00001;`,
    );
    expect(evidence.domainReceiptId).not.toContain(prepared.resourceId);
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the actual composite-key receipt does not match the prepared digest", async () => {
    const tx = {
      execute: vi.fn().mockResolvedValue({
        rows: [
          {
            resource_version: "1",
            archived_at: null,
            receipt_state: "committed",
            receipt_input_digest: "different-request-digest",
            receipt_resource_id: prepared.resourceId,
            receipt_outcome: "created",
            receipt_resource_version: "1",
            receipt_current: true,
          },
        ],
      }),
    } as unknown as AppTx;
    await expect(
      readIntelligencePilotCapacityEvidenceInTransaction(
        tx,
        {
          workspaceId: UUID as never,
          role: "owner",
          actor: { userId: UUID as never } as never,
        },
        prepared,
      ),
    ).rejects.toThrow("intelligence_capacity_receipt_mismatch");
    expect(tx.execute).toHaveBeenCalledTimes(1);
  });

  describe.each(collectorCases)("$name collector through the central opening grant", ({ create, kind }) => {
    it("uses the 201-row lookahead, emits 200 then resumes, and fingerprints the full source row", async () => {
      const collector = create();
      const rows: SourceRow[] = Array.from({ length: 201 }, (_, index) => ({
        id: sourceUuid(index + 1),
        version: "1",
        archived: index % 3 === 0,
        sourceRow: sourceJson(index + 1, `record-${index + 1}`),
      }));
      const { result, sourceQueries } = await collectThroughGrant(collector, rows);

      expect(result.entryCount).toBe(201);
      expect(result.entries).toHaveLength(201);
      expect(result.entries[0]).toMatchObject({
        ordinal: 0,
        sourceKind: kind,
        sourceId: rows[0]?.id,
        sourceFingerprint: createHash("sha256").update(rows[0]?.sourceRow ?? "", "utf8").digest("hex"),
      });
      expect(result.entries[0]?.classification).toBe("released");
      expect(result.entries[1]?.classification).toBe("used");
      expect(result.totals).toMatchObject({ state: "verified", used: "134", held: "0" });
      expect(result.stageManifest[0]).toMatchObject({
        sourceKind: kind,
        entryCount: 201,
        firstSourceId: rows[0]?.id,
        lastSourceId: rows[200]?.id,
        exhausted: true,
      });
      expect(sourceQueries).toHaveLength(2);
      expect(sourceQueries[0]?.text.toLowerCase()).toContain(`from ${collector.id.startsWith("intelligence") ? "intelligence_competitors" : collector.id.startsWith("planning") ? "planning_campaigns" : "advertising_campaigns"}`);
      expect(sourceQueries[0]?.text.toLowerCase()).toContain("to_jsonb(c)::text as source_row");
      expect(sourceQueries[0]?.text.toLowerCase()).toContain("order by id asc");
      expect(sourceQueries[0]?.text.toLowerCase()).toContain("workspace_id = $1::uuid");
      expect(sourceQueries[0]?.text.toLowerCase()).toContain("id > $3::uuid");
      expect(sourceQueries[0]?.params).toContain(201);
      expect(sourceQueries[1]?.params).toContain(rows[199]?.id);
    });

    it("seals an empty table as an exhausted zero-count source", async () => {
      const { result, sourceQueries } = await collectThroughGrant(create(), []);
      expect(result.entryCount).toBe(0);
      expect(result.totals).toMatchObject({ state: "verified", used: "0", held: "0" });
      expect(result.stageManifest[0]).toMatchObject({
        entryCount: 0,
        firstSourceId: null,
        lastSourceId: null,
        exhausted: true,
      });
      expect(sourceQueries).toHaveLength(1);
      await expect(collectThroughGrant(create(), [], true)).rejects.toThrow(
        `invalid_${kind === "intelligence_competitor" ? "intelligence" : kind === "planning_campaign" ? "planning" : "advertising"}_source_query_result`,
      );
    });

    it("rejects duplicate source ordering and fingerprints row mutations", async () => {
      const collector = create();
      const duplicate: SourceRow[] = [
        { id: sourceUuid(1), version: "1", archived: false, sourceRow: sourceJson(1) },
        { id: sourceUuid(1), version: "2", archived: false, sourceRow: sourceJson(1, "mutated") },
      ];
      await expect(collectThroughGrant(collector, duplicate)).rejects.toThrow(
        `${collector.id.startsWith("intelligence") ? "intelligence_competitor" : collector.id.startsWith("planning") ? "planning_campaign" : "advertising_campaign"}_source_order_invalid`,
      );

      const original = await collectThroughGrant(collector, [duplicate[0]!]);
      const mutated = await collectThroughGrant(collector, [duplicate[1]!]);
      expect(original.result.entries[0]?.sourceFingerprint).not.toBe(
        mutated.result.entries[0]?.sourceFingerprint,
      );
    });

  });

  it("accepts the 10,000 entry maximum and blocks a 10,001st source row", async () => {
    const collector = createIntelligencePilotCapacityCollector(HASH);
    const atLimit: SourceRow[] = Array.from({ length: 10_000 }, (_, index) => ({
      id: sourceUuid(index + 1), version: "1", archived: false,
      sourceRow: sourceJson(index + 1),
    }));
    const exact = await collectThroughGrant(collector, atLimit);
    expect(exact.result.entryCount).toBe(10_000);
    expect(exact.result.totals).toMatchObject({ state: "verified", used: "10000" });

    const overLimit = await collectThroughGrant(collector, [
      ...atLimit,
      { id: sourceUuid(10_001), version: "1", archived: false, sourceRow: sourceJson(10_001) },
    ]);
    expect(overLimit.result.entryCount).toBe(10_000);
    expect(overLimit.result.totals).toMatchObject({
      state: "unavailable",
      used: null,
      reason: "inventory_limit_exceeded",
    });
    expect(overLimit.result.stageManifest[0]).toMatchObject({ entryCount: 10_000, exhausted: false });
  }, 60_000);
});
