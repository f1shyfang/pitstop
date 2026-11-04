import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type {
  PilotOpeningCollector,
  PilotOpeningScanPermit,
  PilotOpeningSourceKind,
} from "@/modules/billing/application/pilot-ports";
import {
  beginPilotEnrollmentInTransaction,
  PILOT_POLICY_HASH,
  PILOT_POLICY_VERSION,
} from "@/modules/billing/application/pilot-service";
import {
  grantPilotWorkspaceInTransaction,
  installPilotPolicyInTransaction,
} from "@/modules/billing/infrastructure/pilot-repository";
import { createCreativePilotStorageOpeningCollector } from "@/modules/creative/infrastructure/media/pilot-storage-opening";
import {
  PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
  recordPilotOwnerEnrollmentIntentInTransaction,
} from "@/modules/identity/application/pilot-enrollment";
import { createIntelligencePilotCapacityCollector } from "./pilot-capacity-evidence";

const databaseUrl = process.env.PILOT_COMPETITOR_CAPACITY_TEST_DATABASE_URL;
const suite = databaseUrl ? describe : describe.skip;
const actorState = vi.hoisted(() => ({
  userId: "",
  clerkUserId: "native-pilot-competitor-collector",
  sessionId: "native-pilot-competitor-collector-session",
}));

const ownerId = randomUUID();
const otherOwnerId = randomUUID();
const workspaceId = randomUUID();
const otherWorkspaceId = randomUUID();
const policy = {
  policyVersion: PILOT_POLICY_VERSION,
  policyHash: PILOT_POLICY_HASH,
  disclosureVersion: PILOT_OWNER_ENROLLMENT_DISCLOSURE_VERSION,
} as const;

type OpeningRow = {
  entry_ordinal: number;
  source_id: string;
  source_fingerprint: string;
  source_version: string;
  classification: string;
  quantity: string;
  known_used_lower_bound: string;
  known_held_lower_bound: string;
  backing_provenance: {
    protocol: string;
    kind: string;
    backing_state: string;
    backing_quantity: string;
  };
};

suite("native Intelligence competitor opening collector", () => {
  const schema = `pilot_competitor_collector_${randomUUID().replaceAll("-", "")}`;
  let admin: ReturnType<typeof postgres>;
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let collector: ReturnType<typeof createIntelligencePilotCapacityCollector>;
  let migrationTags: string[] = [];

  beforeAll(async () => {
    if (!databaseUrl)
      throw new Error("PILOT_COMPETITOR_CAPACITY_TEST_DATABASE_URL_required");
    const target = new URL(databaseUrl);
    if (
      target.hostname !== "127.0.0.1" ||
      target.port !== "55484" ||
      target.pathname !== "/test_identitycanonical_20261105"
    )
      throw new Error("refusing_unapproved_competitor_collector_fixture");
    admin = postgres(databaseUrl, {
      max: 5,
      prepare: false,
      onnotice: () => {},
    });
    const identity = await admin<
      { db: string; role: string; oid: number }[]
    >`SELECT current_database() AS db,current_user AS role,(SELECT oid::int FROM pg_database WHERE datname=current_database()) AS oid`;
    expect(identity).toEqual([
      {
        db: "test_identitycanonical_20261105",
        role: "backend_test",
        oid: 126576,
      },
    ]);
    const extensions = await admin<
      { vector: boolean; pgcrypto: boolean }[]
    >`SELECT EXISTS(SELECT 1 FROM pg_extension WHERE extname='vector') AS vector, EXISTS(SELECT 1 FROM pg_extension WHERE extname='pgcrypto') AS pgcrypto`;
    expect(extensions[0]).toEqual({ vector: true, pgcrypto: true });

    await admin.unsafe(`CREATE SCHEMA "${schema}"`);
    const scoped = new URL(databaseUrl);
    scoped.searchParams.set("options", `-c search_path=${schema},public`);
    client = postgres(scoped.toString(), {
      max: 5,
      prepare: false,
      connection: { search_path: `"${schema}",public` },
      onnotice: () => {},
    });
    vi.stubEnv("DATABASE_URL", scoped.toString());
    vi.stubEnv("APP_ORIGIN", "https://local.test");

    const migrationsDirectory = fileURLToPath(
      new URL("../../../../drizzle/", import.meta.url),
    );
    const journal = JSON.parse(
      await readFile(`${migrationsDirectory}meta/_journal.json`, "utf8"),
    ) as { entries: { tag: string }[] };
    migrationTags = journal.entries.map((entry) => entry.tag);
    expect(migrationTags).toContain("0021_pilot_competitor_archive_lineage");
    for (const entry of journal.entries) {
      const text = (
        await readFile(`${migrationsDirectory}${entry.tag}.sql`, "utf8")
      )
        .replace(
          /^CREATE EXTENSION IF NOT EXISTS (?:vector|pgcrypto);\s*/gimu,
          "",
        )
        .replaceAll("public.", `"${schema}".`)
        .replaceAll('"public".', `"${schema}".`);
      await client.unsafe(text);
    }
    const hasPilotSchema = await client<{ present: boolean }[]>`
      SELECT to_regclass(${`${schema}.billing_pilot_grants`}) IS NOT NULL AS present
    `;
    if (!hasPilotSchema[0]?.present) {
      await client.unsafe(
        "ALTER TABLE identity_operations ADD COLUMN IF NOT EXISTS purpose varchar(32) NOT NULL DEFAULT 'workspace_create'; ALTER TABLE creative_media ADD COLUMN IF NOT EXISTS quota_ledger_family varchar(8)",
      );
      const pilotSchema = await readFile(
        new URL(
          "../../billing/infrastructure/pilot-schema.sql",
          import.meta.url,
        ),
        "utf8",
      );
      await client.unsafe(
        pilotSchema
          .replaceAll("public.", `"${schema}".`)
          .replaceAll('"public".', `"${schema}".`),
      );
    }

    const manifest = JSON.parse(
      await readFile(
        new URL("./pilot-capacity-source.json", import.meta.url),
        "utf8",
      ),
    ) as { path: string; sha256: string };
    const source = await readFile(
      new URL(`./${manifest.path.split("/").at(-1)}`, import.meta.url),
    );
    expect(createHash("sha256").update(source).digest("hex")).toBe(
      manifest.sha256,
    );
    collector = createIntelligencePilotCapacityCollector(manifest.sha256);
    db = drizzle(client);

    await client.begin(async (tx) => {
      await tx`INSERT INTO users(id,clerk_user_id) VALUES(${ownerId},${`collector-owner-${ownerId}`}),(${otherOwnerId},${`collector-other-${otherOwnerId}`})`;
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspaceId},'Competitor collector fixture',${ownerId}),(${otherWorkspaceId},'Out of scope competitor fixture',${otherOwnerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspaceId},${ownerId}),(${otherWorkspaceId},${otherOwnerId})`;
    });
    await db.transaction((tx) =>
      installPilotPolicyInTransaction(tx as unknown as AppTx),
    );
    actorState.userId = ownerId;
  }, 60000);

  afterAll(async () => {
    if (admin) {
      await admin.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
      if (client) await client.end();
      await admin.end();
    }
    vi.unstubAllEnvs();
  });

  function collectorWithPermitBoundaryAssertions(afterSourceIds: {
    after201: string;
    after200: string;
  }) {
    let checked = false;
    const readPage = collector.readPageInTransaction as unknown as (
      tx: AppTx,
      permit: PilotOpeningScanPermit,
      stage: PilotOpeningSourceKind,
      afterSourceId: string | null,
      limit: number,
    ) => Promise<unknown>;
    const guarded: PilotOpeningCollector = {
      ...collector,
      async collectInTransaction(tx, permit) {
        if (!checked) {
          checked = true;
          await expect(
            readPage(tx, permit, "planning_campaign", null, 200),
          ).rejects.toThrow("intelligence_pilot_source_scope_invalid");
          await expect(
            readPage(tx, permit, "intelligence_competitor", null, 199),
          ).rejects.toThrow("intelligence_pilot_source_scope_invalid");
          const remaining201 = (await readPage(
            tx,
            permit,
            "intelligence_competitor",
            afterSourceIds.after201,
            200,
          )) as { entries: unknown[]; sourceExhausted: boolean };
          expect(remaining201.entries).toHaveLength(200);
          expect(remaining201.sourceExhausted).toBe(false);
          const remaining200 = (await readPage(
            tx,
            permit,
            "intelligence_competitor",
            afterSourceIds.after200,
            200,
          )) as { entries: unknown[]; sourceExhausted: boolean };
          expect(remaining200.entries).toHaveLength(200);
          expect(remaining200.sourceExhausted).toBe(true);
          await expect(
            readPage(
              tx,
              { ...permit } as PilotOpeningScanPermit,
              "intelligence_competitor",
              null,
              200,
            ),
          ).rejects.toThrow(
            "Pilot opening scan permit is not bound to this transaction and collector.",
          );
          await expect(
            readPage(
              tx,
              { ...permit, workspaceId: otherWorkspaceId },
              "intelligence_competitor",
              null,
              200,
            ),
          ).rejects.toThrow(
            "Pilot opening scan permit is not bound to this transaction and collector.",
          );
        }
        return collector.collectInTransaction(tx, permit);
      },
    };
    return guarded;
  }

  async function enrollWithCollector(
    targetWorkspaceId: string,
    injectUnsupportedCompetitorResult = false,
    openingCollector: PilotOpeningCollector = collector,
  ) {
    return db.transaction(async (tx) => {
      const appTx = tx as unknown as AppTx & {
        execute: (query: unknown) => Promise<unknown>;
      };
      const txExecutor = appTx as unknown as {
        execute: (query: unknown) => Promise<unknown>;
      };
      const originalExecute = txExecutor.execute.bind(appTx);
      if (injectUnsupportedCompetitorResult) {
        txExecutor.execute = async (query: unknown) => {
          const chunks = JSON.stringify(
            (query as { queryChunks?: unknown[] }).queryChunks ?? [],
          );
          if (chunks.includes("intelligence_competitors"))
            return { unexpectedDriverResult: true };
          return originalExecute(query as never);
        };
      }
      try {
        const lock = await beginPilotEnrollmentInTransaction(
          appTx as unknown as AppTx,
          actorState as Actor,
        );
        const owner = await requireWorkspaceInTransaction(
          appTx as unknown as AppTx,
          actorState as Actor,
          targetWorkspaceId,
          "owner",
        );
        const operationId = randomUUID();
        await recordPilotOwnerEnrollmentIntentInTransaction(
          appTx as unknown as AppTx,
          actorState as Actor,
          targetWorkspaceId,
          operationId,
          policy,
        );
        return await grantPilotWorkspaceInTransaction(
          appTx as unknown as AppTx,
          owner,
          { source: "owner_enrollment", operationId },
          lock,
          {
            "storage.bytes": createCreativePilotStorageOpeningCollector(),
            "intelligence.competitors": openingCollector,
          },
        );
      } finally {
        if (injectUnsupportedCompetitorResult)
          txExecutor.execute = originalExecute;
      }
    });
  }

  it("rejects invalid source pins and only scans with the central runner's live permit", async () => {
    expect(() =>
      createIntelligencePilotCapacityCollector("not-a-hash"),
    ).toThrow("intelligence_pilot_source_hash_invalid");
    expect(collector.id).toBe("intelligence.competitors.v1");
    expect(collector.meter).toBe("intelligence.competitors");
    expect(collector.sourceHash).toMatch(/^[0-9a-f]{64}$/u);
  });

  it("paginates 205 rows, excludes another tenant, and seals active/archived counts with fingerprints and provenance", async () => {
    const activeIds = Array.from({ length: 203 }, () => randomUUID()).sort();
    const archivedIds = Array.from({ length: 2 }, () => randomUUID()).sort();
    const createdAt = "2026-11-05T02:03:04.000Z";
    const values = [...activeIds, ...archivedIds].map((id) => ({
      id,
      archivedAt: archivedIds.includes(id) ? createdAt : null,
    }));
    for (const value of values) {
      await client`
        INSERT INTO intelligence_competitors
          (id,workspace_id,name,normalized_website,description,meta_page_id,version,created_at,updated_at,archived_at)
        VALUES
          (${value.id},${workspaceId},${`Competitor ${value.id}`},NULL,${`Fixture description ${value.id}`},NULL,${value.archivedAt ? 2 : 1},${createdAt},${createdAt},${value.archivedAt})
      `;
    }
    const outOfScopeId = randomUUID();
    await client`
      INSERT INTO intelligence_competitors
        (id,workspace_id,name,description,version,created_at,updated_at)
      VALUES(${outOfScopeId},${otherWorkspaceId},'Other workspace competitor','must not be scanned',1,${createdAt},${createdAt})
    `;

    const orderedIds = [...activeIds, ...archivedIds].sort();
    const after201 = orderedIds[3];
    const after200 = orderedIds[4];
    if (!after201 || !after200)
      throw new Error("competitor_boundary_fixture_too_small");
    const guardedCollector = collectorWithPermitBoundaryAssertions({
      after201,
      after200,
    });
    const decision = await enrollWithCollector(
      workspaceId,
      false,
      guardedCollector,
    );
    expect(decision.meters["intelligence.competitors"].totals).toMatchObject({
      state: "verified",
      used: "203",
      held: "0",
    });
    const [snapshot] = await client<
      {
        header_id: string;
        entry_count: number;
        used: string;
        held: string;
        entry_hash: string;
        source_summary_hash: string;
      }[]
    >`
      SELECT s.header_id,s.entry_count,s.used::text,s.held::text,s.entry_hash,s.source_summary_hash
      FROM billing_pilot_opening_meter_snapshots s
      WHERE s.workspace_id=${workspaceId} AND s.meter='intelligence.competitors'
    `;
    expect(snapshot).toMatchObject({
      entry_count: 205,
      used: "203",
      held: "0",
    });
    expect(snapshot?.entry_hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(snapshot?.source_summary_hash).toMatch(/^[0-9a-f]{64}$/u);
    const headerId = snapshot?.header_id;
    if (!headerId) throw new Error("competitor_opening_snapshot_missing");
    const entries = await client<OpeningRow[]>`
      SELECT entry_ordinal,source_id,source_fingerprint,source_version,classification,quantity::text,known_used_lower_bound::text,known_held_lower_bound::text,backing_provenance
      FROM billing_pilot_opening_entries
      WHERE header_id=${headerId} AND meter='intelligence.competitors'
      ORDER BY entry_ordinal
    `;
    expect(entries).toHaveLength(205);
    expect(entries.map((row) => row.source_id)).toEqual(
      [...activeIds, ...archivedIds].sort(),
    );
    expect(entries.some((row) => row.source_id === outOfScopeId)).toBe(false);
    const byId = new Map(entries.map((row) => [row.source_id, row]));
    for (const { id, archivedAt } of values) {
      const archived = archivedAt !== null;
      const row = byId.get(id);
      if (!row) throw new Error(`competitor_opening_entry_missing:${id}`);
      const sourceState = JSON.stringify({
        id,
        name: `Competitor ${id}`,
        website: null,
        description: `Fixture description ${id}`,
        metaPageId: null,
        version: archived ? 2 : 1,
        archivedAt: archived ? new Date(archivedAt).toISOString() : null,
        createdAt: new Date(createdAt).toISOString(),
      });
      expect(row.source_fingerprint).toBe(
        createHash("sha256").update(sourceState, "utf8").digest("hex"),
      );
      expect(row.source_version).toBe(archived ? "2" : "1");
      expect(row.classification).toBe(archived ? "released" : "used");
      expect(row.quantity).toBe("1");
      expect(row.known_used_lower_bound).toBe(archived ? "0" : "1");
      expect(row.known_held_lower_bound).toBe("0");
      expect(row.backing_provenance).toMatchObject({
        protocol: "mvp-opening-backing-v1",
        kind: "precutover_inventory",
        backing_state: archived ? "released" : "used",
        backing_quantity: "1",
      });
    }
    const header = await client<
      {
        collectors: {
          meter: string;
          state: string;
          sourceHash: string | null;
        }[];
      }[]
    >`
      SELECT provenance->'collectors' AS collectors
      FROM billing_pilot_opening_headers WHERE id=${headerId}
    `;
    expect(header[0]?.collectors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          meter: "intelligence.competitors",
          state: "bound",
          sourceHash: collector.sourceHash,
        }),
      ]),
    );
  }, 60000);

  it("fails closed when a central-runner-issued collector query returns an unsupported driver shape", async () => {
    const emptyWorkspaceId = randomUUID();
    await client.begin(async (tx) => {
      await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${emptyWorkspaceId},'Unsupported query result fixture',${ownerId})`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${emptyWorkspaceId},${ownerId})`;
    });
    const actualCompetitorId = randomUUID();
    await client`
      INSERT INTO intelligence_competitors
        (id,workspace_id,name,description,version)
      VALUES(${actualCompetitorId},${emptyWorkspaceId},'Must not be omitted','real source row',1)
    `;
    const sourceRows = await client<{ count: number }[]>`
      SELECT count(*)::int AS count FROM intelligence_competitors
      WHERE workspace_id=${emptyWorkspaceId} AND id=${actualCompetitorId}
    `;
    expect(sourceRows).toEqual([{ count: 1 }]);
    actorState.userId = ownerId;
    await expect(enrollWithCollector(emptyWorkspaceId, true)).rejects.toThrow(
      "intelligence_pilot_source_result_invalid",
    );
    const counts = await client<
      { grants: number; headers: number; requests: number }[]
    >`
      SELECT
        (SELECT count(*)::int FROM billing_pilot_grants WHERE workspace_id=${emptyWorkspaceId}) AS grants,
        (SELECT count(*)::int FROM billing_pilot_opening_headers WHERE workspace_id=${emptyWorkspaceId}) AS headers,
        (SELECT count(*)::int FROM identity_operations WHERE result_workspace_id=${emptyWorkspaceId} AND purpose='pilot_owner_enrollment') AS requests
    `;
    expect(counts[0]).toEqual({ grants: 0, headers: 0, requests: 0 });
  }, 60000);
});
