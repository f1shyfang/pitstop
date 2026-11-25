import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { vector } from "@electric-sql/pglite-pgvector";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { migratePGliteCanonical } from "@/test/pglite-canonical-migrations";
import {
  encodePilotIntelligenceReceiptReference,
  findPilotSummaryGrantInTransaction,
  grantPilotWorkspaceInTransaction,
  runPilotOpeningScanInTransaction,
} from "../infrastructure/pilot-repository";
import { createPilotRuntime } from "../infrastructure/pilot-runtime";
import {
  applyPilotBaselineTransition,
  type PilotBaselineTransition,
} from "./pilot-baseline-accounting";
import type {
  PilotOpeningCollector,
  PilotOpeningCollectorRegistry,
  PilotOpeningScanPermit,
  PilotTotals,
} from "./pilot-ports";
import {
  beginPilotEnrollmentInTransaction,
  installPilotPolicyInTransaction,
} from "./pilot-service";

const verified = (used: string, held: string): PilotTotals => ({
  state: "verified",
  used,
  held,
  knownUsedLowerBound: used,
  knownHeldLowerBound: held,
});

const allocation = {
  allocationId: "20000000-0000-4000-8000-000000000001",
  lifecycleGeneration: "1",
  effectId: "20000000-0000-4000-8000-000000000002",
};

describe("verified pilot capacity baseline transitions", () => {
  it("permits nonincreasing cleanup above the fixed cap and exact replay", () => {
    const released = applyPilotBaselineTransition({
      meter: "intelligence.competitors",
      limit: "10",
      totals: verified("12", "0"),
      transition: {
        kind: "release_used",
        ...allocation,
        units: "1",
        representedUnits: "1",
      },
    });
    expect(released).toEqual({
      totals: verified("11", "0"),
      overLimit: true,
      remaining: "0",
    });

    expect(
      applyPilotBaselineTransition({
        meter: "intelligence.competitors",
        limit: "10",
        totals: verified("11", "0"),
        transition: {
          kind: "replay",
          effectId: "20000000-0000-4000-8000-000000000002",
        },
      }),
    ).toEqual({
      totals: verified("11", "0"),
      overLimit: true,
      remaining: "0",
    });
  });

  it("allows an original held allocation to become used without increasing total", () => {
    expect(
      applyPilotBaselineTransition({
        meter: "publishing.connections",
        limit: "5",
        totals: verified("9", "3"),
        transition: {
          kind: "capture_held",
          ...allocation,
          units: "3",
          representedUnits: "3",
        },
      }),
    ).toEqual({
      totals: verified("12", "0"),
      overLimit: true,
      remaining: "0",
    });
  });

  it("denies new admission, restore, and zero-net release-plus-replacement when over cap", () => {
    const blocked: PilotBaselineTransition = {
      kind: "admit",
      grantState: "active",
      mutationBindingReady: true,
      allocationId: "20000000-0000-4000-8000-000000000003",
      lifecycleGeneration: "1",
      units: "1",
    };
    expect(() =>
      applyPilotBaselineTransition({
        meter: "planning.campaigns",
        limit: "10",
        totals: verified("12", "0"),
        transition: blocked,
      }),
    ).toThrow(/over_limit_admission_denied/);
    expect(() =>
      applyPilotBaselineTransition({
        meter: "planning.campaigns",
        limit: "10",
        totals: verified("12", "0"),
        transition: { ...blocked, kind: "restore" },
      }),
    ).toThrow(/over_limit_admission_denied/);
    const afterRelease = applyPilotBaselineTransition({
      meter: "planning.campaigns",
      limit: "10",
      totals: verified("12", "0"),
      transition: {
        kind: "release_used",
        ...allocation,
        units: "1",
        representedUnits: "1",
      },
    });
    expect(() =>
      applyPilotBaselineTransition({
        meter: "planning.campaigns",
        limit: "10",
        totals: afterRelease.totals,
        transition: {
          ...blocked,
          allocationId: "20000000-0000-4000-8000-000000000004",
        },
      }),
    ).toThrow(/over_limit_admission_denied/);
  });

  it("keeps incomplete inventories unavailable and refuses guessed admission", () => {
    const totals: PilotTotals = {
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: "2",
      knownHeldLowerBound: "1",
      reason: "missing_measurement",
    };
    expect(() =>
      applyPilotBaselineTransition({
        meter: "storage.bytes",
        limit: "1073741824",
        totals,
        transition: {
          kind: "admit",
          grantState: "active",
          mutationBindingReady: true,
          allocationId: "20000000-0000-4000-8000-000000000003",
          lifecycleGeneration: "1",
          units: "1",
        },
      }),
    ).toThrow(/opening_baseline_unavailable/);
  });

  it("releases only the persisted component represented by an opening allocation", () => {
    const totals: PilotTotals = {
      state: "unavailable",
      used: null,
      held: null,
      knownUsedLowerBound: "2",
      knownHeldLowerBound: "1",
      reason: "reconciliation_required",
    };
    expect(
      applyPilotBaselineTransition({
        meter: "intelligence.competitors",
        limit: "10",
        totals,
        transition: {
          kind: "release_used",
          ...allocation,
          units: "1",
          representedUnits: "0",
        },
      }).totals,
    ).toEqual(totals);
    expect(() =>
      applyPilotBaselineTransition({
        meter: "intelligence.competitors",
        limit: "10",
        totals,
        transition: {
          kind: "release_used",
          ...allocation,
          units: "1",
          representedUnits: "3",
        },
      }),
    ).toThrow(/invalid_transition_proof/);
  });
});

describe("pilot capacity backing SQL", () => {
  it("runs the actual owner grant transaction against canonical migrations and same-transaction snapshot guards", async () => {
    const migrationsFolder = fileURLToPath(
      new URL("../../../../drizzle/", import.meta.url),
    );
    const client = new PGlite({ extensions: { vector, pgcrypto } });
    try {
      await client.exec("CREATE EXTENSION pgcrypto;");
      await migratePGliteCanonical(client, { migrationsFolder });
      const canonicalTables = await client.query<{ tablename: string }>(`
        SELECT tablename FROM pg_tables WHERE schemaname='public'
      `);
      expect(canonicalTables.rows.map((row) => row.tablename)).toEqual(
        expect.arrayContaining([
          "dataset_workspaces",
          "chat_conversations",
          "identity_dataset_bindings",
        ]),
      );
      if (
        !canonicalTables.rows.some(
          (row) => row.tablename === "billing_pilot_grants",
        )
      ) {
        await client.exec(
          "ALTER TABLE identity_operations ADD COLUMN IF NOT EXISTS purpose varchar(32) NOT NULL DEFAULT 'workspace_create'; ALTER TABLE creative_media ADD COLUMN IF NOT EXISTS quota_ledger_family varchar(8)",
        );
        await client.exec(
          await readFile(
            new URL("../infrastructure/pilot-schema.sql", import.meta.url),
            "utf8",
          ),
        );
      }
      const orm = drizzle(client);
      const ids = {
        user: "31000000-0000-4000-8000-000000000001",
        workspace: "31000000-0000-4000-8000-000000000002",
        operation: "31000000-0000-4000-8000-000000000003",
        rollbackWorkspace: "31000000-0000-4000-8000-000000000020",
        rollbackOperation: "31000000-0000-4000-8000-000000000021",
        secondWorkspace: "31000000-0000-4000-8000-000000000022",
        secondOperation: "31000000-0000-4000-8000-000000000023",
        exhaustedWorkspace: "31000000-0000-4000-8000-000000000024",
        exhaustedOperation: "31000000-0000-4000-8000-000000000025",
        intruder: "31000000-0000-4000-8000-000000000026",
        intruderWorkspace: "31000000-0000-4000-8000-000000000027",
      };
      await client.exec(`
        INSERT INTO users(id,email,clerk_user_id) VALUES ('${ids.user}','pilot-owner@example.test','pilot-owner');
        INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES ('${ids.workspace}','Pilot actual grant fixture','${ids.user}');
        INSERT INTO identity_memberships(workspace_id,user_id) VALUES ('${ids.workspace}','${ids.user}');
        INSERT INTO users(id,email,clerk_user_id) VALUES ('${ids.intruder}','pilot-intruder@example.test','pilot-intruder');
        INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES
          ('${ids.rollbackWorkspace}','Pilot rollback fixture','${ids.user}'),
          ('${ids.secondWorkspace}','Pilot second slot fixture','${ids.user}'),
          ('${ids.exhaustedWorkspace}','Pilot exhausted slots fixture','${ids.user}'),
          ('${ids.intruderWorkspace}','Pilot intruder fixture','${ids.intruder}');
        INSERT INTO identity_memberships(workspace_id,user_id) VALUES
          ('${ids.rollbackWorkspace}','${ids.user}'),
          ('${ids.secondWorkspace}','${ids.user}'),
          ('${ids.exhaustedWorkspace}','${ids.user}'),
          ('${ids.intruderWorkspace}','${ids.intruder}');
        INSERT INTO identity_operations(actor_user_id,operation_id,payload_hash,result_workspace_id)
          VALUES ('${ids.user}','${ids.operation}','${createHash("sha256").update("actual-grant-operation").digest("hex")}','${ids.workspace}');
        INSERT INTO identity_operations(actor_user_id,operation_id,payload_hash,result_workspace_id) VALUES
          ('${ids.user}','${ids.rollbackOperation}','${createHash("sha256").update("rollback-operation").digest("hex")}','${ids.rollbackWorkspace}'),
          ('${ids.user}','${ids.secondOperation}','${createHash("sha256").update("second-slot-operation").digest("hex")}','${ids.secondWorkspace}'),
          ('${ids.user}','${ids.exhaustedOperation}','${createHash("sha256").update("exhausted-slot-operation").digest("hex")}','${ids.exhaustedWorkspace}');
      `);
      const competitorId = "31000000-0000-4000-8000-000000000004";
      const unresolvedCompetitorId = "31000000-0000-4000-8000-000000000041";
      const unprovenCompetitorId = "31000000-0000-4000-8000-000000000042";
      const receiptKey = "actual:competitor;create-001";
      const receiptLocator = encodePilotIntelligenceReceiptReference({
        workspaceId: ids.workspace,
        actorId: ids.user,
        operation: "competitor.create",
        key: receiptKey,
      });
      await client.exec(`
        INSERT INTO intelligence_competitors(workspace_id,id,name,version)
          VALUES ('${ids.workspace}','${competitorId}','Actual grant source',1);
        INSERT INTO intelligence_competitors(workspace_id,id,name,version)
          VALUES ('${ids.workspace}','${unresolvedCompetitorId}','Actual unresolved grant source',1);
        INSERT INTO intelligence_competitors(workspace_id,id,name,version)
          VALUES ('${ids.workspace}','${unprovenCompetitorId}','Actual unproven grant source',1);
        INSERT INTO intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,state,result,expires_at)
          VALUES ('${ids.workspace}','${ids.user}','competitor.create','${receiptKey}','${"c".repeat(64)}','committed',
            '{"id":"${competitorId}","version":1,"outcome":"created"}'::jsonb,'2099-01-01T00:00:00Z');
      `);
      const collector = {
        id: "intelligence.competitors.v1",
        meter: "intelligence.competitors",
        sourceHash: "a".repeat(64),
        async readPageInTransaction(
          tx: AppTx,
          permit: PilotOpeningScanPermit,
          stage: string,
          afterSourceId: string | null,
          limit: 200,
        ) {
          if (stage !== "intelligence_competitor")
            throw new Error("unexpected opening stage");
          const result = await tx.execute(sql`
            SELECT id::text AS id, version::text AS version, archived_at,
                   to_jsonb(c)::text AS source_row
            FROM intelligence_competitors c
            WHERE workspace_id=${permit.workspaceId}::uuid
              AND (${afterSourceId}::uuid IS NULL OR id>${afterSourceId}::uuid)
            ORDER BY id LIMIT ${limit}
          `);
          const rows = (
            result as unknown as {
              rows: Array<{
                id: string;
                version: string;
                archived_at: string | null;
                source_row: string;
              }>;
            }
          ).rows;
          return {
            sourceStage: stage,
            sourceExhausted: true,
            entries: rows.map((row) =>
              row.id === unprovenCompetitorId
                ? {
                    sourceKind: "intelligence_competitor" as const,
                    sourceId: row.id,
                    sourceFingerprint: createHash("sha256")
                      .update(row.source_row, "utf8")
                      .digest("hex"),
                    sourceVersion: row.version,
                    resource: null,
                    classification: "unresolved" as const,
                    quantity: null,
                    knownUsedLowerBound: "2",
                    knownHeldLowerBound: "0",
                    domainReceiptId: null,
                  }
                : row.id === unresolvedCompetitorId
                  ? {
                      sourceKind: "intelligence_competitor" as const,
                      sourceId: row.id,
                      sourceFingerprint: createHash("sha256")
                        .update(row.source_row, "utf8")
                        .digest("hex"),
                      sourceVersion: row.version,
                      resource: { kind: "competitor" as const, id: row.id },
                      classification: "unresolved" as const,
                      quantity: null,
                      knownUsedLowerBound: "2",
                      knownHeldLowerBound: "1",
                      domainReceiptId: null,
                    }
                  : {
                      sourceKind: "intelligence_competitor" as const,
                      sourceId: row.id,
                      sourceFingerprint: createHash("sha256")
                        .update(row.source_row, "utf8")
                        .digest("hex"),
                      sourceVersion: row.version,
                      resource: { kind: "competitor" as const, id: row.id },
                      classification:
                        row.archived_at === null
                          ? ("used" as const)
                          : ("released" as const),
                      quantity: "1",
                      knownUsedLowerBound: row.archived_at === null ? "1" : "0",
                      knownHeldLowerBound: "0",
                      domainReceiptId: receiptLocator,
                    },
            ),
          };
        },
        collectInTransaction(tx: AppTx, permit: PilotOpeningScanPermit) {
          return runPilotOpeningScanInTransaction(
            tx,
            permit,
            collector as PilotOpeningCollector,
          );
        },
      } as PilotOpeningCollector;
      const mediaId = "31000000-0000-4000-8000-000000000005";
      const storageCollector = {
        id: "creative.storage.v1",
        meter: "storage.bytes",
        sourceHash: "e".repeat(64),
        async readPageInTransaction(
          _tx: AppTx,
          _permit: PilotOpeningScanPermit,
          stage: string,
        ) {
          const makeEntry = (
            sourceKind: "creative_media" | "creative_job",
            sourceId: string,
            classification: "used" | "released",
          ) => {
            const sourceRow = JSON.stringify({
              sourceKind,
              sourceId,
              mediaId,
              bytes: "50",
              classification,
            });
            return {
              sourceKind,
              sourceId,
              sourceFingerprint: createHash("sha256")
                .update(sourceRow, "utf8")
                .digest("hex"),
              sourceVersion: "1",
              resource: { kind: "creative_media", id: mediaId },
              classification,
              quantity: "50",
              knownUsedLowerBound: classification === "used" ? "50" : "0",
              knownHeldLowerBound: "0",
              domainReceiptId: null,
            };
          };
          const entries =
            stage === "creative_media"
              ? [makeEntry("creative_media", mediaId, "used")]
              : stage === "creative_job"
                ? [
                    makeEntry(
                      "creative_job",
                      "31000000-0000-4000-8000-000000000006",
                      "released",
                    ),
                  ]
                : [];
          return { sourceStage: stage, sourceExhausted: true, entries };
        },
        collectInTransaction(tx: AppTx, permit: PilotOpeningScanPermit) {
          return runPilotOpeningScanInTransaction(
            tx,
            permit,
            storageCollector as PilotOpeningCollector,
          );
        },
      } as PilotOpeningCollector;
      const actor = {
        userId: ids.user,
        clerkUserId: "pilot-owner",
        sessionId: "pilot-session",
      } as Actor;
      await orm.transaction((tx) =>
        installPilotPolicyInTransaction(tx as unknown as AppTx),
      );
      const beforeRead = await pilotPersistenceSnapshot(client);
      await orm.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const member = await requireWorkspaceInTransaction(
          appTx,
          actor,
          ids.workspace,
          "member",
        );
        await expect(
          findPilotSummaryGrantInTransaction(appTx, member),
        ).resolves.toBeNull();
      });
      expect(await pilotPersistenceSnapshot(client)).toEqual(beforeRead);

      await orm.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        await installPilotPolicyInTransaction(appTx);
        const enrollmentLock = await beginPilotEnrollmentInTransaction(
          appTx,
          actor,
        );
        const owner = await requireWorkspaceInTransaction(
          appTx,
          actor,
          ids.workspace,
          "owner",
        );
        await grantPilotWorkspaceInTransaction(
          appTx,
          owner,
          { operationId: ids.operation, source: "workspace_create" },
          enrollmentLock,
          {
            "intelligence.competitors": collector,
            "storage.bytes": storageCollector,
          } as Partial<PilotOpeningCollectorRegistry>,
        );
      });
      const afterInitialGrant = await pilotPersistenceSnapshot(client);

      const defaultRuntime = createPilotRuntime();
      let readMeters:
        | Awaited<
            ReturnType<typeof defaultRuntime.readPilotUsageInTransaction>
          >["meters"]
        | undefined;
      await orm.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        const owner = await requireWorkspaceInTransaction(
          appTx,
          actor,
          ids.workspace,
          "owner",
        );
        const read = await defaultRuntime.readPilotUsageInTransaction(
          appTx,
          owner,
        );
        readMeters = read.meters;
      });
      expect(
        Object.values(readMeters ?? {})
          .filter((meter) => meter.kind === "capacity")
          .every((meter) => meter.mutationBindingReady === false),
      ).toBe(true);
      expect(
        Object.values(readMeters ?? {}).filter(
          (meter) => meter.kind === "capacity",
        ),
      ).not.toHaveLength(0);
      expect(readMeters).toMatchObject({
        "creative.static": {
          mutationBindingReady: false,
          remaining: "50",
          totals: { state: "verified", used: "0", held: "0" },
        },
        "creative.video": {
          mutationBindingReady: false,
          remaining: "10",
        },
        "planning.relay": {
          mutationBindingReady: false,
          remaining: "100",
        },
        "intelligence.research": { mutationBindingReady: true },
        "publishing.posts": { mutationBindingReady: true },
      });
      expect(await pilotPersistenceSnapshot(client)).toEqual(afterInitialGrant);

      await orm.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        await installPilotPolicyInTransaction(appTx);
        const enrollmentLock = await beginPilotEnrollmentInTransaction(
          appTx,
          actor,
        );
        const owner = await requireWorkspaceInTransaction(
          appTx,
          actor,
          ids.workspace,
          "owner",
        );
        await grantPilotWorkspaceInTransaction(
          appTx,
          owner,
          { operationId: ids.operation, source: "workspace_create" },
          enrollmentLock,
          {
            "intelligence.competitors": collector,
            "storage.bytes": storageCollector,
          } as Partial<PilotOpeningCollectorRegistry>,
        );
      });
      expect(await pilotPersistenceSnapshot(client)).toEqual(afterInitialGrant);

      await expect(
        client.exec(`
        UPDATE billing_pilot_actor_slots SET slot_ordinal=2 WHERE actor_id='${ids.user}'
      `),
      ).rejects.toThrow(/cannot be changed/);
      await expect(
        client.exec(`
        DELETE FROM billing_pilot_actor_slots WHERE actor_id='${ids.user}'
      `),
      ).rejects.toThrow(/cannot be changed/);
      expect(await pilotPersistenceSnapshot(client)).toEqual(afterInitialGrant);

      const wrongActor = {
        userId: ids.intruder,
        clerkUserId: "pilot-intruder",
        sessionId: "pilot-intruder-session",
      } as Actor;
      await expect(
        orm.transaction(async (tx) => {
          const appTx = tx as unknown as AppTx;
          await installPilotPolicyInTransaction(appTx);
          const owner = await requireWorkspaceInTransaction(
            appTx,
            actor,
            ids.rollbackWorkspace,
            "owner",
          );
          const enrollmentLock = await beginPilotEnrollmentInTransaction(
            appTx,
            wrongActor,
          );
          await grantPilotWorkspaceInTransaction(
            appTx,
            owner,
            { operationId: ids.rollbackOperation, source: "workspace_create" },
            enrollmentLock,
          );
        }),
      ).rejects.toThrow(/same-transaction actor lock/);
      expect(await pilotPersistenceSnapshot(client)).toEqual(afterInitialGrant);

      await expect(
        orm.transaction(async (tx) => {
          const appTx = tx as unknown as AppTx;
          await installPilotPolicyInTransaction(appTx);
          const enrollmentLock = await beginPilotEnrollmentInTransaction(
            appTx,
            actor,
          );
          const owner = await requireWorkspaceInTransaction(
            appTx,
            actor,
            ids.rollbackWorkspace,
            "owner",
          );
          await grantPilotWorkspaceInTransaction(
            appTx,
            {
              ...owner,
              workspaceId: ids.intruderWorkspace as typeof owner.workspaceId,
            },
            { operationId: ids.rollbackOperation, source: "workspace_create" },
            enrollmentLock,
          );
        }),
      ).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(await pilotPersistenceSnapshot(client)).toEqual(afterInitialGrant);

      await expect(
        orm.transaction(async (tx) => {
          const appTx = tx as unknown as AppTx;
          await installPilotPolicyInTransaction(appTx);
          const enrollmentLock = await beginPilotEnrollmentInTransaction(
            appTx,
            actor,
          );
          const owner = await requireWorkspaceInTransaction(
            appTx,
            actor,
            ids.rollbackWorkspace,
            "owner",
          );
          await appTx.execute(sql`
          DELETE FROM identity_memberships
          WHERE workspace_id=${ids.rollbackWorkspace}::uuid AND user_id=${ids.user}::uuid
        `);
          await grantPilotWorkspaceInTransaction(
            appTx,
            owner,
            { operationId: ids.rollbackOperation, source: "workspace_create" },
            enrollmentLock,
          );
        }),
      ).rejects.toThrow();
      expect(await pilotPersistenceSnapshot(client)).toEqual(afterInitialGrant);
      const restoredMembership = await client.query<{ count: number }>(`
        SELECT count(*)::int AS count FROM identity_memberships
        WHERE workspace_id='${ids.rollbackWorkspace}' AND user_id='${ids.user}'
      `);
      expect(restoredMembership.rows[0].count).toBe(1);

      await expect(
        orm.transaction(async (tx) => {
          const appTx = tx as unknown as AppTx;
          await installPilotPolicyInTransaction(appTx);
          const enrollmentLock = await beginPilotEnrollmentInTransaction(
            appTx,
            actor,
          );
          const owner = await requireWorkspaceInTransaction(
            appTx,
            actor,
            ids.rollbackWorkspace,
            "owner",
          );
          await grantPilotWorkspaceInTransaction(
            appTx,
            owner,
            { operationId: ids.rollbackOperation, source: "workspace_create" },
            { ...enrollmentLock } as never,
          );
        }),
      ).rejects.toThrow(/same-transaction actor lock/);
      expect(await pilotPersistenceSnapshot(client)).toEqual(afterInitialGrant);

      const crossTransactionWitness = await orm.transaction((tx) =>
        beginPilotEnrollmentInTransaction(tx as unknown as AppTx, actor),
      );
      await expect(
        orm.transaction(async (tx) => {
          const appTx = tx as unknown as AppTx;
          await installPilotPolicyInTransaction(appTx);
          const owner = await requireWorkspaceInTransaction(
            appTx,
            actor,
            ids.rollbackWorkspace,
            "owner",
          );
          await grantPilotWorkspaceInTransaction(
            appTx,
            owner,
            { operationId: ids.rollbackOperation, source: "workspace_create" },
            crossTransactionWitness,
          );
        }),
      ).rejects.toThrow(/same-transaction actor lock/);
      expect(await pilotPersistenceSnapshot(client)).toEqual(afterInitialGrant);

      const failingStorageCollector: PilotOpeningCollector = {
        id: "creative.storage.v1",
        meter: "storage.bytes",
        sourceHash: "f".repeat(64),
        async readPageInTransaction() {
          throw new Error("forced opening failure after grant staging");
        },
        collectInTransaction(tx, permit) {
          return runPilotOpeningScanInTransaction(
            tx,
            permit,
            failingStorageCollector,
          );
        },
      };
      await expect(
        orm.transaction(async (tx) => {
          const appTx = tx as unknown as AppTx;
          await installPilotPolicyInTransaction(appTx);
          const enrollmentLock = await beginPilotEnrollmentInTransaction(
            appTx,
            actor,
          );
          const owner = await requireWorkspaceInTransaction(
            appTx,
            actor,
            ids.rollbackWorkspace,
            "owner",
          );
          await grantPilotWorkspaceInTransaction(
            appTx,
            owner,
            { operationId: ids.rollbackOperation, source: "workspace_create" },
            enrollmentLock,
            {
              "storage.bytes": failingStorageCollector,
            } as Partial<PilotOpeningCollectorRegistry>,
          );
        }),
      ).rejects.toThrow(/forced opening failure/);
      expect(await pilotPersistenceSnapshot(client)).toEqual(afterInitialGrant);

      await orm.transaction(async (tx) => {
        const appTx = tx as unknown as AppTx;
        await installPilotPolicyInTransaction(appTx);
        const enrollmentLock = await beginPilotEnrollmentInTransaction(
          appTx,
          actor,
        );
        const owner = await requireWorkspaceInTransaction(
          appTx,
          actor,
          ids.secondWorkspace,
          "owner",
        );
        await grantPilotWorkspaceInTransaction(
          appTx,
          owner,
          { operationId: ids.secondOperation, source: "workspace_create" },
          enrollmentLock,
          { "storage.bytes": storageCollector },
        );
      });
      const afterSecondGrant = await pilotPersistenceSnapshot(client);
      expect(afterSecondGrant.actorSlots).toBe(
        afterInitialGrant.actorSlots + 1,
      );
      expect(afterSecondGrant.slotOrdinals).toBe("1,2");
      await expect(
        orm.transaction(async (tx) => {
          const appTx = tx as unknown as AppTx;
          await installPilotPolicyInTransaction(appTx);
          const enrollmentLock = await beginPilotEnrollmentInTransaction(
            appTx,
            actor,
          );
          const owner = await requireWorkspaceInTransaction(
            appTx,
            actor,
            ids.exhaustedWorkspace,
            "owner",
          );
          await grantPilotWorkspaceInTransaction(
            appTx,
            owner,
            { operationId: ids.exhaustedOperation, source: "workspace_create" },
            enrollmentLock,
            { "storage.bytes": storageCollector },
          );
        }),
      ).rejects.toThrow(/used both free pilot workspace slots/);
      expect(await pilotPersistenceSnapshot(client)).toEqual(afterSecondGrant);

      const stamps = await client.query<{ ids: string[] }>(`SELECT ARRAY[
        (SELECT creation_transaction_id::text FROM billing_pilot_grants WHERE workspace_id='${ids.workspace}'),
        (SELECT creation_transaction_id::text FROM billing_pilot_opening_headers WHERE workspace_id='${ids.workspace}'),
        (SELECT min(creation_transaction_id)::text FROM billing_pilot_usage WHERE workspace_id='${ids.workspace}' AND meter_kind='capacity'),
        (SELECT max(creation_transaction_id)::text FROM billing_pilot_usage WHERE workspace_id='${ids.workspace}' AND meter_kind='capacity')
      ] AS ids`);
      expect(new Set(stamps.rows[0].ids).size).toBe(1);
      const written = await client.query<{
        totals_state: string;
        known_used_lower_bound: string;
        known_held_lower_bound: string;
        resource_version: string | null;
        domain_receipt_id: string | null;
        backing_hash: string;
      }>(`
        SELECT u.totals_state, u.known_used_lower_bound::text, u.known_held_lower_bound::text,
               e.backing_provenance->>'resource_version' AS resource_version,
               e.backing_provenance->>'domain_receipt_id' AS domain_receipt_id, e.backing_hash
        FROM billing_pilot_usage u JOIN billing_pilot_opening_entries e
          ON e.grant_id=u.grant_id AND e.meter=u.meter
        WHERE u.workspace_id='${ids.workspace}' AND u.meter='intelligence.competitors' AND e.source_id='${competitorId}'
      `);
      expect(written.rows).toEqual([
        {
          totals_state: "unavailable",
          known_used_lower_bound: "3",
          known_held_lower_bound: "1",
          resource_version: "1",
          domain_receipt_id: receiptLocator,
          backing_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
      ]);
      const unresolved = await client.query<{
        classification: string;
        known_used_lower_bound: string;
        known_held_lower_bound: string;
        backing_kind: string;
        backing_reason: string;
        backing_state: string | null;
        backing_quantity: string | null;
        allocation_count: string;
      }>(`
        SELECT classification, known_used_lower_bound::text, known_held_lower_bound::text,
               backing_provenance->>'kind' AS backing_kind, backing_provenance->>'reason' AS backing_reason,
               backing_provenance->>'backing_state' AS backing_state,
               backing_provenance->>'backing_quantity' AS backing_quantity,
               (SELECT count(*)::text FROM billing_pilot_resource_allocations a WHERE a.workspace_id='${ids.workspace}' AND a.meter='intelligence.competitors' AND a.resource_id='${unresolvedCompetitorId}') AS allocation_count
        FROM billing_pilot_opening_entries WHERE workspace_id='${ids.workspace}' AND meter='intelligence.competitors' AND source_id='${unresolvedCompetitorId}'
      `);
      expect(unresolved.rows).toEqual([
        {
          classification: "unresolved",
          known_used_lower_bound: "2",
          known_held_lower_bound: "1",
          backing_kind: "unavailable",
          backing_reason: "reconciliation_required",
          backing_state: null,
          backing_quantity: null,
          allocation_count: "0",
        },
      ]);
      const unproven = await client.query<{
        known_used_lower_bound: string;
        known_held_lower_bound: string;
        backing_kind: string;
        resource_id: string | null;
      }>(`
        SELECT known_used_lower_bound::text, known_held_lower_bound::text,
               backing_provenance->>'kind' AS backing_kind, resource_id::text
        FROM billing_pilot_opening_entries WHERE workspace_id='${ids.workspace}' AND meter='intelligence.competitors' AND source_id='${unprovenCompetitorId}'
      `);
      expect(unproven.rows).toEqual([
        {
          known_used_lower_bound: "0",
          known_held_lower_bound: "0",
          backing_kind: "unavailable",
          resource_id: null,
        },
      ]);
      const storage = await client.query<{
        entry_count: string;
        allocation_count: string;
        used: string;
      }>(`
        SELECT
          (SELECT count(*)::text FROM billing_pilot_opening_entries WHERE workspace_id='${ids.workspace}' AND meter='storage.bytes') AS entry_count,
          (SELECT count(*)::text FROM billing_pilot_resource_allocations WHERE workspace_id='${ids.workspace}' AND meter='storage.bytes') AS allocation_count,
          (SELECT used::text FROM billing_pilot_usage WHERE workspace_id='${ids.workspace}' AND meter='storage.bytes') AS used
      `);
      expect(storage.rows).toEqual([
        { entry_count: "2", allocation_count: "1", used: "50" },
      ]);
      await expect(
        client.exec(`UPDATE billing_pilot_usage SET totals_state='verified', used=0, held=0,
        known_used_lower_bound=0, known_held_lower_bound=0, unavailable_reason=NULL, version=3, updated_at=now()
        WHERE workspace_id='${ids.workspace}' AND meter='publishing.connections'`),
      ).rejects.toThrow(
        /unavailable pilot totals require a verified successor snapshot/,
      );
    } finally {
      await client.close();
    }
  }, 60_000);

  it("runs opening, allocation, effect, receipt, and usage guards from the production DDL", async () => {
    const source = await readFile(
      new URL("../infrastructure/pilot-schema.sql", import.meta.url),
      "utf8",
    );
    const embedded = new PGlite({ extensions: { pgcrypto } });
    try {
      await embedded.exec("CREATE EXTENSION pgcrypto;");
      await embedded.exec(`
        CREATE TABLE identity_workspaces (
          id uuid PRIMARY KEY, owner_user_id uuid NOT NULL, created_at timestamptz NOT NULL
        );
        CREATE TABLE identity_memberships (
          workspace_id uuid NOT NULL, user_id uuid NOT NULL, UNIQUE (workspace_id, user_id)
        );
        CREATE TABLE users (id uuid PRIMARY KEY);
        CREATE TABLE creative_media (id uuid PRIMARY KEY, workspace_id uuid, quota_ledger_family varchar(8), reservation_id text);
        CREATE TABLE creative_media_effects (id uuid PRIMARY KEY);
        CREATE TABLE creative_jobs (
          id uuid NOT NULL, workspace_id uuid NOT NULL, actor_id uuid NOT NULL,
          input_hash varchar(64) NOT NULL, operation varchar(24) NOT NULL,
          output_quota_reservation_id text, output_quota_key text,
          output_quota_bytes bigint, output_quota_state varchar(24) NOT NULL,
          UNIQUE (workspace_id, id)
        );
        CREATE TABLE identity_audit_events (
          id uuid PRIMARY KEY, workspace_id uuid NOT NULL, actor_user_id uuid NOT NULL,
          action varchar(128) NOT NULL, target_type varchar(64) NOT NULL,
          target_id varchar(128) NOT NULL, metadata jsonb NOT NULL
        );
        CREATE TABLE intelligence_competitors (
          workspace_id uuid NOT NULL, id uuid NOT NULL, version integer NOT NULL,
          archived_at timestamptz, PRIMARY KEY (workspace_id, id)
        );
        CREATE TABLE intelligence_mutation_receipts (
          workspace_id uuid NOT NULL, actor_id uuid NOT NULL, operation varchar(64) NOT NULL,
          key varchar(128) NOT NULL, input_digest varchar(128), state varchar(16) NOT NULL,
          result jsonb, expires_at timestamptz NOT NULL,
          PRIMARY KEY (workspace_id, actor_id, operation, key)
        );
      `);
      // Recovery binds opening headers to Identity's permanent operation key.
      // Use canonical DDL for this dependency, as for Creative receipts below.
      const identityFoundation = await readFile(
        new URL(
          "../../../../drizzle/0003_identity_foundation.sql",
          import.meta.url,
        ),
        "utf8",
      );
      const operationTable = identityFoundation
        .split("--> statement-breakpoint")
        .find((statement) =>
          /^CREATE TABLE "identity_operations"\s*\(/u.test(statement.trim()),
        );
      if (!operationTable)
        throw new Error("Identity operation table DDL is missing");
      await embedded.exec(operationTable);
      const enrollmentMigration = await readFile(
        new URL(
          "../../../../drizzle/0014_billing_pilot_storage_enrollment.sql",
          import.meta.url,
        ),
        "utf8",
      );
      const operationPurpose = enrollmentMigration
        .split("--> statement-breakpoint")
        .filter((statement) =>
          /^ALTER TABLE identity_operations ADD (COLUMN purpose|CONSTRAINT identity_operations_purpose_check)\b/u.test(
            statement.trim(),
          ),
        );
      expect(operationPurpose).toHaveLength(2);
      for (const statement of operationPurpose) await embedded.exec(statement);
      // This isolated Billing DDL fixture supplies Creative's real receipt table
      // for the terminal-effect FK; cross-domain lifecycle proof runs natively.
      const creativeTerminalSource = await readFile(
        new URL(
          "../../creative/infrastructure/generated-output-terminal.sql",
          import.meta.url,
        ),
        "utf8",
      );
      const receiptTable = splitSqlStatements(creativeTerminalSource).find(
        (statement) =>
          /^CREATE TABLE creative_generation_receipts\s*\(/u.test(
            statement.trim(),
          ),
      );
      if (!receiptTable)
        throw new Error("Creative receipt table DDL is missing");
      await embedded.exec(receiptTable);
      for (const [index, statement] of splitSqlStatements(source).entries()) {
        try {
          await embedded.exec(statement);
        } catch (error) {
          throw new Error(
            `Production DDL statement ${index + 1} (${statement.slice(0, 90)}): ${String(error)}`,
          );
        }
      }

      const p = {
        workspace1: "30000000-0000-4000-8000-000000000001",
        workspace2: "30000000-0000-4000-8000-000000000002",
        workspace3: "30000000-0000-4000-8000-000000000033",
        actor: "30000000-0000-4000-8000-000000000003",
        grant1: "30000000-0000-4000-8000-000000000004",
        grant2: "30000000-0000-4000-8000-000000000005",
        grant3: "30000000-0000-4000-8000-000000000034",
        operation1: "30000000-0000-4000-8000-000000000006",
        operation2: "30000000-0000-4000-8000-000000000007",
        operation3: "30000000-0000-4000-8000-000000000035",
        header1: "30000000-0000-4000-8000-000000000008",
        header2: "30000000-0000-4000-8000-000000000009",
        header3: "30000000-0000-4000-8000-000000000010",
        header4: "30000000-0000-4000-8000-000000000036",
        header5: "30000000-0000-4000-8000-000000000037",
        audit1: "30000000-0000-4000-8000-000000000011",
        audit2: "30000000-0000-4000-8000-000000000012",
        audit3: "30000000-0000-4000-8000-000000000013",
        audit4: "30000000-0000-4000-8000-000000000023",
        audit5: "30000000-0000-4000-8000-000000000038",
        audit6: "30000000-0000-4000-8000-000000000039",
        competitor: "30000000-0000-4000-8000-000000000014",
        unknownCompetitor: "30000000-0000-4000-8000-000000000015",
        media: "30000000-0000-4000-8000-000000000016",
        allocation: "30000000-0000-4000-8000-000000000017",
        effect: "30000000-0000-4000-8000-000000000018",
        requestBinding: "30000000-0000-4000-8000-000000000019",
        reservationGood: "30000000-0000-4000-8000-000000000024",
        reservationBad: "30000000-0000-4000-8000-000000000025",
        reservationOperationGood: "30000000-0000-4000-8000-000000000026",
        reservationOperationBad: "30000000-0000-4000-8000-000000000027",
        allocationGood: "30000000-0000-4000-8000-000000000028",
        allocationBad: "30000000-0000-4000-8000-000000000029",
        extraCompetitor: "30000000-0000-4000-8000-000000000040",
        badResource: "30000000-0000-4000-8000-000000000030",
      };
      const policyHash = "a".repeat(64);
      const fingerprint = "b".repeat(64);
      const digest = "c".repeat(64);
      const intentHash = "d".repeat(64);
      const cutover = "2026-10-29T00:00:00.000Z";
      const meters = [
        "advertising.campaigns",
        "intelligence.competitors",
        "planning.campaigns",
        "publishing.connections",
        "storage.bytes",
      ] as const;
      const stageKinds: Record<(typeof meters)[number], string[]> = {
        "intelligence.competitors": ["intelligence_competitor"],
        "planning.campaigns": ["planning_campaign"],
        "advertising.campaigns": ["advertising_campaign"],
        "publishing.connections": [
          "publishing_account",
          "publishing_oauth_flow",
        ],
        "storage.bytes": [
          "creative_media",
          "creative_media_effect",
          "creative_job",
        ],
      };
      const mkProv = (values: Partial<Record<string, string | null>> = {}) => ({
        protocol: "mvp-opening-backing-v1",
        kind: values.kind ?? "precutover_inventory",
        reason: values.reason ?? null,
        allocation_id: values.allocation_id ?? null,
        generation: values.generation ?? null,
        reservation_id: values.reservation_id ?? null,
        reservation_operation_id: values.reservation_operation_id ?? null,
        reservation_line_version: values.reservation_line_version ?? null,
        opening_header_id: values.opening_header_id ?? null,
        opening_entry_ordinal: values.opening_entry_ordinal ?? null,
        opening_audit_id: values.opening_audit_id ?? null,
        current_effect_id: values.current_effect_id ?? null,
        effect_operation_id: values.effect_operation_id ?? null,
        effect_audit_id: values.effect_audit_id ?? null,
        request_binding_id: values.request_binding_id ?? null,
        domain_receipt_id: values.domain_receipt_id ?? null,
        domain_operation_id: values.domain_operation_id ?? null,
        domain_audit_id: values.domain_audit_id ?? null,
        resource_version: values.resource_version ?? null,
        backing_state: values.backing_state ?? null,
        backing_quantity: values.backing_quantity ?? null,
      });
      type Entry = {
        meter: (typeof meters)[number];
        ordinal: number;
        sourceKind: string;
        sourceId: string;
        sourceFingerprint: string;
        sourceVersion: string;
        resourceKind: string | null;
        resourceId: string | null;
        classification: "used" | "held" | "released" | "unresolved";
        quantity: string | null;
        knownUsed: string;
        knownHeld: string;
        provenance: ReturnType<typeof mkProv>;
      };
      const f = (value: string | null) =>
        value === null
          ? "N;"
          : `S${Buffer.byteLength(value, "utf8")}:${value};`;
      const hash = (text: string) =>
        createHash("sha256").update(text, "utf8").digest("hex");
      const backingHash = (
        header: string,
        workspace: string,
        grant: string,
        entry: Entry,
      ) => {
        const fields: Array<string | null> = [
          "mvp-opening-entry-backing-v1",
          header,
          workspace,
          grant,
          entry.meter,
          String(entry.ordinal),
          entry.sourceKind,
          entry.sourceId,
          entry.sourceFingerprint,
          entry.sourceVersion,
          entry.resourceKind,
          entry.resourceId,
          entry.classification,
          entry.quantity,
          String(Number(entry.knownUsed) + Number(entry.knownHeld)),
          entry.knownUsed,
          entry.knownHeld,
          ...Object.values(entry.provenance),
        ];
        return hash(fields.map(f).join(""));
      };
      const sourceSummaryHash = (entries: Entry[]) =>
        hash(
          entries
            .map(
              (entry) =>
                `${Buffer.byteLength(entry.sourceKind)}:${entry.sourceKind}${Buffer.byteLength(entry.sourceId)}:${entry.sourceId}${Buffer.byteLength(entry.sourceFingerprint)}:${entry.sourceFingerprint}${Buffer.byteLength(entry.sourceVersion)}:${entry.sourceVersion}`,
            )
            .join("\n"),
        );
      const entryManifestHash = (entries: Entry[]) =>
        hash(
          entries
            .map((entry) => `${entry.ordinal}:${backingHashByEntry.get(entry)}`)
            .join("\n"),
        );
      const backingHashByEntry = new WeakMap<Entry, string>();
      const q = (value: string | null) =>
        value === null ? "NULL" : `'${value.replaceAll("'", "''")}'`;

      const makeStageManifest = (
        entries: Entry[],
        incompleteMeters: string[],
      ) =>
        Object.fromEntries(
          meters.map((meter) => [
            meter,
            stageKinds[meter].map((sourceKind) => {
              const rows = entries.filter(
                (entry) =>
                  entry.meter === meter && entry.sourceKind === sourceKind,
              );
              return {
                sourceKind,
                entryCount: rows.length,
                firstSourceId: rows[0]?.sourceId ?? null,
                lastSourceId: rows.at(-1)?.sourceId ?? null,
                exhausted: !incompleteMeters.includes(meter),
              };
            }),
          ]),
        );

      const installHeader = async (input: {
        workspace: string;
        grant: string;
        header: string;
        audit: string;
        sequence: number;
        predecessor: string | null;
        entries: Entry[];
        totals: Record<
          (typeof meters)[number],
          {
            state: "verified" | "unavailable";
            used: string | null;
            held: string | null;
            knownUsed: string;
            knownHeld: string;
            reason: string | null;
          }
        >;
        incompleteMeters: string[];
      }) => {
        const snapshots = meters.map((meter) => {
          const rows = input.entries.filter((entry) => entry.meter === meter);
          for (const entry of rows)
            backingHashByEntry.set(
              entry,
              backingHash(input.header, input.workspace, input.grant, entry),
            );
          const totals = input.totals[meter];
          return {
            meter,
            ...totals,
            entry_count: rows.length,
            entry_hash: entryManifestHash(rows),
            source_summary_hash: sourceSummaryHash(rows),
            rows,
          };
        });
        const inventoryImage = snapshots
          .map(
            (snapshot) =>
              `${snapshot.meter}:${snapshot.state}:${snapshot.used ?? "~"}:${snapshot.held ?? "~"}:${snapshot.knownUsed}:${snapshot.knownHeld}:${snapshot.reason ?? "~"}:${snapshot.entry_count}:${snapshot.entry_hash}:${snapshot.source_summary_hash}`,
          )
          .join("\n");
        const inventoryHash = hash(inventoryImage);
        const stageManifests = makeStageManifest(
          input.entries,
          input.incompleteMeters,
        );
        const provenance = JSON.stringify({
          protocol: "mvp-opening-v1",
          collectors: [],
          stage_manifests: stageManifests,
        });
        const seq = String(input.sequence);
        await embedded.exec(`
          INSERT INTO identity_audit_events VALUES
            (${q(input.audit)}, ${q(input.workspace)}, ${q(p.actor)}, 'billing.pilot.opening_recorded',
             'pilot_grant', ${q(input.grant)}, ${q(JSON.stringify({ opening_id: input.header, sequence: seq }))}::jsonb);
          INSERT INTO billing_pilot_opening_headers
            (id, grant_id, workspace_id, policy_version, policy_hash, sequence, predecessor_id,
             cutover_at, captured_at, issuer_actor_id, source_kind, collector_version,
             collector_source_hash, inventory_hash, provenance, audit_id)
            VALUES (${q(input.header)}, ${q(input.grant)}, ${q(input.workspace)}, 'pilot-v1', ${q(policyHash)},
              ${input.sequence}, ${q(input.predecessor)}, ${q(cutover)},
              ${q(input.sequence === 1 ? cutover : "2026-10-29T00:00:02.000Z")}, ${q(p.actor)},
              '${input.sequence === 1 ? "initial_enrollment" : "reconciliation"}', 'collector-v1',
              ${q(fingerprint)}, ${q(inventoryHash)}, ${q(provenance)}::jsonb, ${q(input.audit)});
        `);
        for (const snapshot of snapshots) {
          await embedded.exec(`
            INSERT INTO billing_pilot_opening_meter_snapshots
              (header_id, workspace_id, grant_id, header_sequence, meter, totals_state, used, held,
               known_used_lower_bound, known_held_lower_bound, reason, entry_count, entry_hash,
               collector_version, source_summary_hash)
            VALUES (${q(input.header)}, ${q(input.workspace)}, ${q(input.grant)}, ${input.sequence},
              ${q(snapshot.meter)}, ${q(snapshot.state)}, ${q(snapshot.used)}, ${q(snapshot.held)},
              ${snapshot.knownUsed}, ${snapshot.knownHeld}, ${q(snapshot.reason)}, ${snapshot.entry_count},
              ${q(snapshot.entry_hash)}, 'collector-v1', ${q(snapshot.source_summary_hash)});
          `);
        }
        for (const entry of input.entries) {
          try {
            await embedded.exec(`
            INSERT INTO billing_pilot_opening_entries
              (header_id, workspace_id, grant_id, meter, entry_ordinal, source_kind, source_id,
               source_fingerprint, resource_kind, resource_id, classification, quantity,
               known_lower_bound, known_used_lower_bound, known_held_lower_bound,
               backing_provenance, source_version, backing_hash)
            VALUES (${q(input.header)}, ${q(input.workspace)}, ${q(input.grant)}, ${q(entry.meter)},
              ${entry.ordinal}, ${q(entry.sourceKind)}, ${q(entry.sourceId)}, ${q(entry.sourceFingerprint)},
              ${q(entry.resourceKind)}, ${q(entry.resourceId)}, ${q(entry.classification)}, ${q(entry.quantity)},
              ${Number(entry.knownUsed) + Number(entry.knownHeld)}, ${entry.knownUsed}, ${entry.knownHeld},
              ${q(JSON.stringify(entry.provenance))}::jsonb, ${q(entry.sourceVersion)},
              ${q(backingHashByEntry.get(entry) ?? "")});
          `);
          } catch (error) {
            throw new Error(
              `entry ${entry.sourceId} backing ${JSON.stringify(entry.provenance)}: ${String(error)}`,
            );
          }
        }
      };

      const receiptKey = "competitor:create;key-001";
      const encodeReceipt = (
        workspace: string,
        actor: string,
        operation: string,
        key: string,
      ) =>
        `imr1;${[workspace, actor, operation, key].map((value) => `S${Buffer.byteLength(value)}:${value};`).join("")}`;
      const competitorReceipt = encodeReceipt(
        p.workspace1,
        p.actor,
        "competitor.create",
        receiptKey,
      );
      const entry1: Entry = {
        meter: "intelligence.competitors",
        ordinal: 0,
        sourceKind: "intelligence_competitor",
        sourceId: p.competitor,
        sourceFingerprint: fingerprint,
        sourceVersion: "1",
        resourceKind: "competitor",
        resourceId: p.competitor,
        classification: "used",
        quantity: "1",
        knownUsed: "1",
        knownHeld: "0",
        provenance: mkProv({
          domain_receipt_id: competitorReceipt,
          resource_version: "1",
          backing_state: "used",
          backing_quantity: "1",
        }),
      };
      const entry2: Entry = {
        meter: "intelligence.competitors",
        ordinal: 1,
        sourceKind: "intelligence_competitor",
        sourceId: p.unknownCompetitor,
        sourceFingerprint: fingerprint,
        sourceVersion: "unknown",
        resourceKind: null,
        resourceId: null,
        classification: "unresolved",
        quantity: null,
        knownUsed: "0",
        knownHeld: "0",
        provenance: mkProv({
          kind: "unavailable",
          reason: "missing_measurement",
        }),
      };
      const mediaEntry: Entry = {
        meter: "storage.bytes",
        ordinal: 0,
        sourceKind: "creative_media",
        sourceId: p.media,
        sourceFingerprint: fingerprint,
        sourceVersion: "source-v1",
        resourceKind: "creative_media",
        resourceId: p.media,
        classification: "unresolved",
        quantity: null,
        knownUsed: "0",
        knownHeld: "0",
        provenance: mkProv({
          kind: "unavailable",
          reason: "reconciliation_required",
        }),
      };
      await embedded.exec(`
        INSERT INTO users VALUES (${q(p.actor)});
        INSERT INTO identity_workspaces VALUES (${q(p.workspace1)}, ${q(p.actor)}, ${q(cutover)});
        INSERT INTO identity_workspaces VALUES (${q(p.workspace2)}, ${q(p.actor)}, ${q(cutover)});
        INSERT INTO identity_workspaces VALUES (${q(p.workspace3)}, ${q(p.actor)}, ${q(cutover)});
        INSERT INTO identity_memberships VALUES (${q(p.workspace1)}, ${q(p.actor)}), (${q(p.workspace2)}, ${q(p.actor)});
        INSERT INTO identity_memberships VALUES (${q(p.workspace3)}, ${q(p.actor)});
        INSERT INTO billing_pilot_policies (policy_version, policy_hash, policy_document)
          VALUES ('pilot-v1', ${q(policyHash)}, '{"name":"pilot-v1"}'::jsonb);
        INSERT INTO billing_pilot_grants
          (id, workspace_id, policy_version, policy_hash, source, source_operation_id, issued_by, created_at)
          VALUES (${q(p.grant1)}, ${q(p.workspace1)}, 'pilot-v1', ${q(policyHash)}, 'owner_enrollment', ${q(p.operation1)}, ${q(p.actor)}, ${q(cutover)});
        INSERT INTO intelligence_competitors VALUES (${q(p.workspace1)}, ${q(p.competitor)}, 1, NULL);
        INSERT INTO intelligence_mutation_receipts
          VALUES (${q(p.workspace1)}, ${q(p.actor)}, 'competitor.create', ${q(receiptKey)}, ${q(digest)},
            'committed', ${q(JSON.stringify({ id: p.competitor, version: 1, outcome: "created" }))}::jsonb,
            '2099-01-01T00:00:00Z');
      `);

      const emptyVerified = {
        state: "verified" as const,
        used: "0",
        held: "0",
        knownUsed: "0",
        knownHeld: "0",
        reason: null,
      };
      const firstTotals = {
        "advertising.campaigns": emptyVerified,
        "intelligence.competitors": {
          state: "unavailable" as const,
          used: null,
          held: null,
          knownUsed: "1",
          knownHeld: "0",
          reason: "missing_measurement",
        },
        "planning.campaigns": emptyVerified,
        "publishing.connections": emptyVerified,
        "storage.bytes": {
          state: "unavailable" as const,
          used: null,
          held: null,
          knownUsed: "0",
          knownHeld: "0",
          reason: "missing_measurement",
        },
      };
      await embedded.exec("BEGIN");
      await installHeader({
        workspace: p.workspace1,
        grant: p.grant1,
        header: p.header1,
        audit: p.audit1,
        sequence: 1,
        predecessor: null,
        entries: [entry1, entry2, mediaEntry],
        totals: firstTotals,
        incompleteMeters: [],
      });
      await embedded.exec("COMMIT");
      const usageRows = meters.map((meter) => {
        const t = firstTotals[meter];
        return `(${q(p.grant1)}, ${q(p.workspace1)}, ${q(meter)}, 'capacity', ${meter === "storage.bytes" ? 1073741824 : meter === "publishing.connections" ? 5 : 10}, ${q(t.used)}, ${q(t.held)}, ${q(t.state)}, ${t.knownUsed}, ${t.knownHeld}, ${q(t.reason)}, ${q(p.header1)}, 1)`;
      });
      await embedded.exec(`INSERT INTO billing_pilot_usage
        (grant_id, workspace_id, meter, meter_kind, meter_limit, used, held, totals_state,
         known_used_lower_bound, known_held_lower_bound, unavailable_reason, opening_header_id, opening_meter_sequence)
        VALUES ${usageRows.join(",")};`);
      await expect(
        embedded.exec(`UPDATE billing_pilot_usage SET totals_state='verified', used=0, held=0,
        known_used_lower_bound=0, known_held_lower_bound=0, unavailable_reason=NULL, version=2,
        updated_at=now()+interval '1 second'
        WHERE grant_id=${q(p.grant1)} AND meter='storage.bytes';`),
      ).rejects.toThrow(
        /unavailable pilot totals require a verified successor snapshot/,
      );

      await embedded.exec(`
        INSERT INTO billing_pilot_resource_allocations
          (id, workspace_id, grant_id, meter, producer, resource_kind, resource_id, current_generation, row_version)
          VALUES (${q(p.allocation)}, ${q(p.workspace1)}, ${q(p.grant1)}, 'intelligence.competitors',
            'intelligence', 'competitor', ${q(p.competitor)}, 1, 1);
        INSERT INTO billing_pilot_allocation_generations
          (allocation_id, generation, workspace_id, grant_id, meter, backing, opening_header_id,
           opening_entry_ordinal, reservation_id, birth_operation_id, state, quantity, current_effect_id, row_version)
          VALUES (${q(p.allocation)}, 1, ${q(p.workspace1)}, ${q(p.grant1)}, 'intelligence.competitors',
            'opening_capacity', ${q(p.header1)}, 0, NULL, ${q(p.header1)}, 'used', 1, NULL, 1);
      `);

      await expect(
        embedded.exec(`INSERT INTO billing_pilot_opening_entries
        (header_id, workspace_id, grant_id, meter, entry_ordinal, source_kind, source_id, source_fingerprint,
         resource_kind, resource_id, classification, quantity, known_lower_bound, known_used_lower_bound,
         known_held_lower_bound, backing_provenance, source_version, backing_hash)
        VALUES (${q(p.header1)}, ${q(p.workspace1)}, ${q(p.grant1)}, 'intelligence.competitors', 2,
          'intelligence_competitor', '30000000-0000-4000-8000-000000000021', ${q(fingerprint)},
          NULL, ${q(p.competitor)}, 'unresolved', NULL, 1, 1, 0,
          ${q(JSON.stringify(mkProv({ kind: "unavailable", reason: "missing_measurement" })))}::jsonb, '1', ${q(fingerprint)});`),
      ).rejects.toThrow();
      await expect(
        embedded.exec(`INSERT INTO billing_pilot_opening_entries
        (header_id, workspace_id, grant_id, meter, entry_ordinal, source_kind, source_id, source_fingerprint,
         resource_kind, resource_id, classification, quantity, known_lower_bound, known_used_lower_bound,
         known_held_lower_bound, backing_provenance, source_version, backing_hash)
        VALUES (${q(p.header1)}, ${q(p.workspace1)}, ${q(p.grant1)}, 'storage.bytes', 1,
          'creative_media', '30000000-0000-4000-8000-000000000032', ${q(fingerprint)},
          NULL, NULL, 'unresolved', NULL, 1, 1, 0,
          ${q(JSON.stringify(mkProv({ kind: "precutover_inventory", backing_state: "used", backing_quantity: "1" })))}::jsonb, '1', ${q(fingerprint)});`),
      ).rejects.toThrow(
        /precutover inventory backing does not match its observed source row/,
      );
      const duplicateResource: Entry = {
        ...entry1,
        ordinal: 2,
        sourceId: p.competitor,
      };
      const duplicateHash = backingHash(
        p.header1,
        p.workspace1,
        p.grant1,
        duplicateResource,
      );
      await expect(
        embedded.exec(`INSERT INTO billing_pilot_opening_entries
        (header_id, workspace_id, grant_id, meter, entry_ordinal, source_kind, source_id, source_fingerprint,
         resource_kind, resource_id, classification, quantity, known_lower_bound, known_used_lower_bound,
         known_held_lower_bound, backing_provenance, source_version, backing_hash)
        VALUES (${q(p.header1)}, ${q(p.workspace1)}, ${q(p.grant1)}, ${q(duplicateResource.meter)}, 2,
          ${q(duplicateResource.sourceKind)}, ${q(duplicateResource.sourceId)}, ${q(duplicateResource.sourceFingerprint)},
          'competitor', ${q(p.competitor)}, 'used', 1, 1, 1, 0,
          ${q(JSON.stringify(duplicateResource.provenance))}::jsonb, '1', ${q(duplicateHash)});`),
      ).rejects.toThrow(/duplicates confirmed logical occupancy/);

      await embedded.exec(`
        CREATE TEMP TABLE request_fixture AS SELECT
          ${q(p.workspace1)}::uuid AS workspace_id, ${q(p.grant1)}::uuid AS grant_id,
          ${q(p.actor)}::uuid AS actor_id, ${q(p.allocation)}::uuid AS allocation_id,
          ${q(p.competitor)}::uuid AS resource_id, ${q(p.effect)}::uuid AS effect_id,
          ${q(p.requestBinding)}::uuid AS binding_id, ${q(p.operation1)}::uuid AS operation_id,
          ${q(digest)}::text AS request_digest, ${q(intentHash)}::text AS intent_hash,
          ${q("competitor-archive-key-0001")}::text AS request_key, ${q(p.audit2)}::uuid AS audit_id;
        UPDATE intelligence_competitors SET version=2, archived_at='2026-10-29T00:00:03Z'
          WHERE workspace_id=${q(p.workspace1)} AND id=${q(p.competitor)};
        INSERT INTO intelligence_mutation_receipts
          VALUES (${q(p.workspace1)}, ${q(p.actor)}, 'competitor.archive', 'competitor-archive-key-0001',
            ${q(digest)}, 'committed', ${q(JSON.stringify({ id: p.competitor, version: 2, outcome: "archived" }))}::jsonb,
            '2099-01-01T00:00:00Z');
        INSERT INTO identity_audit_events VALUES (${q(p.audit2)}, ${q(p.workspace1)}, ${q(p.actor)},
          'intelligence.competitor.archived', 'competitor', ${q(p.competitor)}, '{}');
        INSERT INTO billing_pilot_capacity_effects
          (id, workspace_id, grant_id, allocation_id, generation, meter, producer, operation_id, actor_id,
           domain_operation, request_key, request_digest, intent_hash, effect, previous_resource_version,
           current_resource_version, before_state, after_state, units, audit_id, evidence_revision, result_hash)
        SELECT effect_id, workspace_id, grant_id, allocation_id, 1, 'intelligence.competitors', 'intelligence',
          operation_id, actor_id, 'intelligence.competitor.archive', request_key, request_digest, intent_hash,
          'archive', 1, 2, 'used', 'released', 1, audit_id, 'archive-v1',
          encode(digest(jsonb_build_object(
            'workspaceId',workspace_id,'grantId',grant_id,'allocationId',allocation_id,'generation',1::bigint,
            'meter','intelligence.competitors','producer','intelligence','resourceKind','competitor','resourceId',resource_id,
            'backing','opening_capacity','openingHeaderId',${q(p.header1)}::uuid,'openingEntryOrdinal',0::integer,
            'reservationId',NULL::uuid,'operationId',operation_id,'actorId',actor_id,
            'domainOperation','intelligence.competitor.archive','requestKey',request_key,'requestDigest',request_digest,
            'intentHash',intent_hash,'effect','archive','previousResourceVersion',1::bigint,'currentResourceVersion',2::bigint,
            'beforeState','used','afterState','released','units',1::bigint,'auditId',audit_id,'evidenceRevision','archive-v1'
          )::text,'sha256'),'hex')
        FROM request_fixture;
        INSERT INTO billing_pilot_capacity_request_bindings
          (id, workspace_id, actor_id, domain_operation, request_key, request_digest, state, grant_id,
           allocation_id, generation, resource_id, operation_id, effect_id, audit_id)
        SELECT binding_id, workspace_id, actor_id, 'intelligence.competitor.archive', request_key,
          request_digest, 'committed', grant_id, allocation_id, 1, resource_id, operation_id, effect_id, audit_id
        FROM request_fixture;
        UPDATE billing_pilot_allocation_generations SET state='released', current_effect_id=${q(p.effect)}, row_version=2
        WHERE allocation_id=${q(p.allocation)} AND generation=1;
      `);
      await embedded.exec("BEGIN");
      await embedded.exec(`UPDATE billing_pilot_usage SET known_used_lower_bound=0, version=2, updated_at=now()+interval '1 second'
        WHERE grant_id=${q(p.grant1)} AND meter='intelligence.competitors';`);
      await embedded.exec("COMMIT");
      const cleaned = await embedded.query<{
        totals_state: string;
        used: number | null;
        known_used_lower_bound: number;
      }>(
        `SELECT totals_state, used, known_used_lower_bound FROM billing_pilot_usage WHERE grant_id=${q(p.grant1)} AND meter='intelligence.competitors'`,
      );
      expect(cleaned.rows).toEqual([
        { totals_state: "unavailable", used: null, known_used_lower_bound: 0 },
      ]);

      const secondInitialTotals = {
        "advertising.campaigns": {
          state: "verified" as const,
          used: "1",
          held: "0",
          knownUsed: "1",
          knownHeld: "0",
          reason: null,
        },
        "intelligence.competitors": emptyVerified,
        "planning.campaigns": emptyVerified,
        "publishing.connections": emptyVerified,
        "storage.bytes": {
          state: "unavailable" as const,
          used: null,
          held: null,
          knownUsed: "0",
          knownHeld: "0",
          reason: "missing_source_binding",
        },
      };
      const initialUnallocated: Entry = {
        meter: "advertising.campaigns",
        ordinal: 0,
        sourceKind: "advertising_campaign",
        sourceId: "30000000-0000-4000-8000-000000000042",
        sourceFingerprint: fingerprint,
        sourceVersion: "1",
        resourceKind: "advertising_campaign",
        resourceId: "30000000-0000-4000-8000-000000000042",
        classification: "used",
        quantity: "1",
        knownUsed: "1",
        knownHeld: "0",
        provenance: mkProv({
          kind: "precutover_inventory",
          backing_state: "used",
          backing_quantity: "1",
        }),
      };
      await embedded.exec("BEGIN");
      await embedded.exec(`INSERT INTO billing_pilot_grants
        (id, workspace_id, policy_version, policy_hash, source, source_operation_id, issued_by, created_at)
        VALUES (${q(p.grant2)}, ${q(p.workspace2)}, 'pilot-v1', ${q(policyHash)}, 'owner_enrollment', ${q(p.operation2)}, ${q(p.actor)}, ${q(cutover)});`);
      await embedded.exec("SAVEPOINT pilot_initial_snapshot_setup");
      for (const meter of meters) {
        await embedded.exec(`INSERT INTO billing_pilot_usage
          (grant_id, workspace_id, meter, meter_kind, meter_limit, used, held, totals_state,
           known_used_lower_bound, known_held_lower_bound, unavailable_reason, opening_header_id, opening_meter_sequence)
          VALUES (${q(p.grant2)}, ${q(p.workspace2)}, ${q(meter)}, 'capacity',
            ${meter === "storage.bytes" ? 1073741824 : meter === "publishing.connections" ? 5 : 10},
            NULL, NULL, 'unavailable', 0, 0, 'missing_source_binding', ${q(p.header2)}, 1);`);
      }
      await installHeader({
        workspace: p.workspace2,
        grant: p.grant2,
        header: p.header2,
        audit: p.audit3,
        sequence: 1,
        predecessor: null,
        entries: [initialUnallocated],
        totals: secondInitialTotals,
        incompleteMeters: ["storage.bytes"],
      });
      await embedded.exec("RELEASE SAVEPOINT pilot_initial_snapshot_setup");
      await embedded.exec("SAVEPOINT pilot_wrong_initial_projection");
      await expect(
        embedded.exec(`UPDATE billing_pilot_usage SET totals_state='verified', used=1, held=0,
        known_used_lower_bound=1, known_held_lower_bound=0, unavailable_reason=NULL, version=2, updated_at=now()
        WHERE grant_id=${q(p.grant2)} AND meter='planning.campaigns';`),
      ).rejects.toThrow(
        /initial pilot placeholder must exactly match its same-transaction immutable snapshot/,
      );
      await embedded.exec(
        "ROLLBACK TO SAVEPOINT pilot_wrong_initial_projection",
      );
      await embedded.exec("RELEASE SAVEPOINT pilot_wrong_initial_projection");
      for (const meter of meters) {
        const t = secondInitialTotals[meter];
        if (meter === "advertising.campaigns") {
          await embedded.exec("SAVEPOINT pilot_unallocated_initial_usage");
          await expect(
            embedded.exec(`UPDATE billing_pilot_usage SET used=${q(t.used)}, held=${q(t.held)},
            totals_state=${q(t.state)}, known_used_lower_bound=${t.knownUsed}, known_held_lower_bound=${t.knownHeld},
            unavailable_reason=${q(t.reason)}, version=2, updated_at=now()
            WHERE grant_id=${q(p.grant2)} AND meter=${q(meter)};`),
          ).rejects.toThrow(
            /verified pilot usage differs from current allocation generations/,
          );
          await embedded.exec(
            "ROLLBACK TO SAVEPOINT pilot_unallocated_initial_usage",
          );
          await embedded.exec(
            "RELEASE SAVEPOINT pilot_unallocated_initial_usage",
          );
          continue;
        }
        try {
          await embedded.exec(`UPDATE billing_pilot_usage SET used=${q(t.used)}, held=${q(t.held)},
          totals_state=${q(t.state)}, known_used_lower_bound=${t.knownUsed}, known_held_lower_bound=${t.knownHeld},
          unavailable_reason=${q(t.reason)}, version=2, updated_at=now()
          WHERE grant_id=${q(p.grant2)} AND meter=${q(meter)};`);
        } catch (error) {
          throw new Error(`placeholder ${meter}: ${String(error)}`);
        }
      }
      await embedded.exec("COMMIT");
      await expect(
        embedded.exec(`UPDATE billing_pilot_usage SET totals_state='verified', used=0, held=0,
        known_used_lower_bound=0, known_held_lower_bound=0, unavailable_reason=NULL, version=3,
        updated_at=now()+interval '1 second'
        WHERE grant_id=${q(p.grant2)} AND meter='storage.bytes';`),
      ).rejects.toThrow(
        /unavailable pilot totals require a verified successor snapshot/,
      );

      const successorTotals = Object.fromEntries(
        meters.map((meter) => [meter, emptyVerified]),
      ) as unknown as typeof secondInitialTotals;
      await embedded.exec("BEGIN");
      await installHeader({
        workspace: p.workspace2,
        grant: p.grant2,
        header: p.header3,
        audit: p.audit4,
        sequence: 2,
        predecessor: p.header2,
        entries: [],
        totals: successorTotals,
        incompleteMeters: [],
      });
      await embedded.exec("COMMIT");
      await embedded.exec(`UPDATE billing_pilot_usage SET totals_state='verified', used=0, held=0,
        known_used_lower_bound=0, known_held_lower_bound=0, unavailable_reason=NULL,
        opening_header_id=${q(p.header3)}, opening_meter_sequence=2, version=3,
        updated_at=now()+interval '2 seconds'
        WHERE grant_id=${q(p.grant2)} AND meter='storage.bytes';`);
      const evidenceHash = hash("settlement-evidence");
      await embedded.exec(`
        INSERT INTO billing_pilot_reservations
          (id, grant_id, workspace_id, producer, operation_id, job_or_resource_id,
           idempotency_key, intent_json, intent_hash, policy_hash)
        VALUES
          (${q(p.reservationGood)}, ${q(p.grant2)}, ${q(p.workspace2)}, 'intelligence', ${q(p.reservationOperationGood)}, ${q(p.media)},
           'reservation-good', '{}', ${q(intentHash)}, ${q(policyHash)}),
          (${q(p.reservationBad)}, ${q(p.grant2)}, ${q(p.workspace2)}, 'intelligence', ${q(p.reservationOperationBad)}, ${q(p.badResource)},
           'reservation-bad', '{}', ${q(intentHash)}, ${q(policyHash)});
        INSERT INTO billing_pilot_reservation_lines
          (reservation_id, workspace_id, meter, requested, held)
        VALUES (${q(p.reservationGood)}, ${q(p.workspace2)}, 'intelligence.competitors', 1, 1);
        INSERT INTO billing_pilot_settlement_evidence
          (reservation_id, workspace_id, evidence_version, producer, producer_operation_id,
           evidence_revision, result_hash, outcome)
        VALUES (${q(p.reservationBad)}, ${q(p.workspace2)}, 1, 'intelligence', ${q(p.reservationOperationBad)},
          'released-before-generation', ${q(evidenceHash)}, 'release');
        INSERT INTO billing_pilot_reservation_lines
          (reservation_id, workspace_id, meter, requested, held, released, producer_version,
           evidence_revision, result_hash, evidence_id, resource_id)
        VALUES (${q(p.reservationBad)}, ${q(p.workspace2)}, 'intelligence.competitors', 1, 0, 1, 1,
          'released-before-generation', ${q(evidenceHash)}, 'evidence-1', ${q(p.badResource)});
      `);
      await embedded.exec(`BEGIN;
        INSERT INTO billing_pilot_resource_allocations
          (id, workspace_id, grant_id, meter, producer, resource_kind, resource_id, current_generation, row_version)
        VALUES (${q(p.allocationGood)}, ${q(p.workspace2)}, ${q(p.grant2)}, 'intelligence.competitors', 'intelligence', 'competitor', ${q(p.media)}, 1, 1);
        INSERT INTO billing_pilot_allocation_generations
          (allocation_id, generation, workspace_id, grant_id, meter, backing, reservation_id,
           birth_operation_id, state, quantity, current_effect_id, row_version)
        VALUES (${q(p.allocationGood)}, 1, ${q(p.workspace2)}, ${q(p.grant2)}, 'intelligence.competitors', 'pilot_reservation',
          ${q(p.reservationGood)}, ${q(p.reservationOperationGood)}, 'held', 1, NULL, 1);
COMMIT;`);
      await embedded.exec("BEGIN");
      await embedded.exec(`INSERT INTO billing_pilot_resource_allocations
        (id, workspace_id, grant_id, meter, producer, resource_kind, resource_id, current_generation, row_version)
        VALUES (${q(p.allocationBad)}, ${q(p.workspace2)}, ${q(p.grant2)}, 'intelligence.competitors', 'intelligence', 'competitor', ${q(p.badResource)}, 1, 1);`);
      await expect(
        embedded.exec(`INSERT INTO billing_pilot_allocation_generations
        (allocation_id, generation, workspace_id, grant_id, meter, backing, reservation_id,
         birth_operation_id, state, quantity, current_effect_id, row_version)
        VALUES (${q(p.allocationBad)}, 1, ${q(p.workspace2)}, ${q(p.grant2)}, 'intelligence.competitors', 'pilot_reservation',
          ${q(p.reservationBad)}, ${q(p.reservationOperationBad)}, 'held', 1, NULL, 1);`),
      ).rejects.toThrow(/reservation allocation birth proof mismatch/);
      await embedded.exec("ROLLBACK");

      const extraReceiptKey = "extra:competitor;receipt-002";
      const extraLocator = encodeReceipt(
        p.workspace3,
        p.actor,
        "competitor.create",
        extraReceiptKey,
      );
      const malformedLocatorEntry: Entry = {
        ...entry1,
        sourceId: p.extraCompetitor,
        resourceId: p.extraCompetitor,
        provenance: mkProv({
          domain_receipt_id: `${extraLocator}tail`,
          resource_version: "1",
          backing_state: "used",
          backing_quantity: "1",
        }),
      };
      await embedded.exec("BEGIN");
      await embedded.exec("SAVEPOINT malformed_locator_fixture");
      await embedded.exec(`INSERT INTO billing_pilot_grants
        (id, workspace_id, policy_version, policy_hash, source, source_operation_id, issued_by, created_at)
        VALUES (${q(p.grant3)}, ${q(p.workspace3)}, 'pilot-v1', ${q(policyHash)}, 'owner_enrollment', ${q(p.operation3)}, ${q(p.actor)}, ${q(cutover)});
        INSERT INTO intelligence_competitors VALUES (${q(p.workspace3)}, ${q(p.extraCompetitor)}, 1, NULL);
        INSERT INTO intelligence_mutation_receipts
          VALUES (${q(p.workspace3)}, ${q(p.actor)}, 'competitor.create', ${q(extraReceiptKey)}, ${q(digest)},
            'committed', ${q(JSON.stringify({ id: p.extraCompetitor, version: 1, outcome: "created" }))}::jsonb,
            '2099-01-01T00:00:00Z');`);
      const malformedTotals = {
        ...Object.fromEntries(meters.map((meter) => [meter, emptyVerified])),
        "intelligence.competitors": {
          state: "verified" as const,
          used: "1",
          held: "0",
          knownUsed: "1",
          knownHeld: "0",
          reason: null,
        },
      } as unknown as typeof firstTotals;
      await expect(
        installHeader({
          workspace: p.workspace3,
          grant: p.grant3,
          header: p.header4,
          audit: p.audit5,
          sequence: 1,
          predecessor: null,
          entries: [malformedLocatorEntry],
          totals: malformedTotals,
          incompleteMeters: [],
        }),
      ).rejects.toThrow(
        /opening Intelligence receipt locator is outside the exact source scope/,
      );
      await embedded.exec("ROLLBACK TO SAVEPOINT malformed_locator_fixture");
      await embedded.exec("RELEASE SAVEPOINT malformed_locator_fixture");
      await embedded.exec("ROLLBACK");

      await embedded.exec("BEGIN");
      await embedded.exec(`INSERT INTO billing_pilot_grants
        (id, workspace_id, policy_version, policy_hash, source, source_operation_id, issued_by, created_at)
        VALUES (${q(p.grant3)}, ${q(p.workspace3)}, 'pilot-v1', ${q(policyHash)}, 'owner_enrollment', ${q(p.operation3)}, ${q(p.actor)}, ${q(cutover)});`);
      await installHeader({
        workspace: p.workspace3,
        grant: p.grant3,
        header: p.header4,
        audit: p.audit5,
        sequence: 1,
        predecessor: null,
        entries: [],
        totals: Object.fromEntries(
          meters.map((meter) => [meter, emptyVerified]),
        ) as unknown as typeof firstTotals,
        incompleteMeters: [],
      });
      await embedded.exec("COMMIT");
      await expect(
        embedded.exec(`INSERT INTO billing_pilot_usage
        (grant_id, workspace_id, meter, meter_kind, meter_limit, used, held, totals_state,
         known_used_lower_bound, known_held_lower_bound, unavailable_reason, opening_header_id, opening_meter_sequence)
        VALUES (${q(p.grant3)}, ${q(p.workspace3)}, 'publishing.connections', 'capacity', 5,
          NULL, NULL, 'unavailable', 9000000000000000, 1, 'missing_measurement', ${q(p.header4)}, 1);`),
      ).rejects.toThrow(/billing_pilot_usage_bounds_check/);
      const aggregateTotals = {
        ...Object.fromEntries(meters.map((meter) => [meter, emptyVerified])),
        "publishing.connections": {
          state: "unavailable" as const,
          used: null,
          held: null,
          knownUsed: "9000000000000000",
          knownHeld: "1",
          reason: "missing_measurement",
        },
      } as unknown as typeof firstTotals;
      await embedded.exec("BEGIN");
      await embedded.exec("SAVEPOINT snapshot_aggregate_bounds");
      await expect(
        installHeader({
          workspace: p.workspace3,
          grant: p.grant3,
          header: p.header5,
          audit: p.audit6,
          sequence: 2,
          predecessor: p.header4,
          entries: [],
          totals: aggregateTotals,
          incompleteMeters: [],
        }),
      ).rejects.toThrow(
        /billing_pilot_opening_meter_snapshots_lower_bound_sum_check/,
      );
      await embedded.exec("ROLLBACK TO SAVEPOINT snapshot_aggregate_bounds");
      await embedded.exec("RELEASE SAVEPOINT snapshot_aggregate_bounds");
      await embedded.exec("ROLLBACK");
    } finally {
      await embedded.close();
    }
  }, 30_000);
});

async function pilotPersistenceSnapshot(client: PGlite) {
  const result = await client.query<{
    grants: number;
    actorSlots: number;
    slotOrdinals: string | null;
    openingHeaders: number;
    openingEntries: number;
    allocations: number;
    usageRows: number;
    usageState: string;
  }>(`
    SELECT
      (SELECT count(*)::int FROM billing_pilot_grants) AS grants,
      (SELECT count(*)::int FROM billing_pilot_actor_slots) AS "actorSlots",
      (SELECT string_agg(slot_ordinal::text, ',' ORDER BY slot_ordinal)
        FROM billing_pilot_actor_slots) AS "slotOrdinals",
      (SELECT count(*)::int FROM billing_pilot_opening_headers) AS "openingHeaders",
      (SELECT count(*)::int FROM billing_pilot_opening_entries) AS "openingEntries",
      (SELECT count(*)::int FROM billing_pilot_resource_allocations) AS allocations,
      (SELECT count(*)::int FROM billing_pilot_usage) AS "usageRows",
      (SELECT md5(string_agg(concat_ws('|', workspace_id, meter, totals_state,
        used::text, held::text, known_used_lower_bound::text,
        known_held_lower_bound::text, version::text), E'\\n' ORDER BY workspace_id, meter))
        FROM billing_pilot_usage) AS "usageState"
  `);
  return result.rows[0];
}

function splitSqlStatements(source: string): string[] {
  const statements: string[] = [];
  let start = 0;
  let inString = false;
  let inDollarBody = false;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (!inDollarBody && character === "'") {
      if (inString && source[index + 1] === "'") {
        index++;
        continue;
      }
      inString = !inString;
      continue;
    }
    if (!inString && source.startsWith("$$", index)) {
      inDollarBody = !inDollarBody;
      index++;
      continue;
    }
    if (!inString && !inDollarBody && character === ";") {
      const statement = source.slice(start, index + 1).trim();
      if (statement) statements.push(statement);
      start = index + 1;
    }
  }
  const tail = source.slice(start).trim();
  if (tail) statements.push(tail);
  return statements;
}
