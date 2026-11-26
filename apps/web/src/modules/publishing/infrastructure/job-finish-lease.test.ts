import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as dbSchema from "@/lib/db/schema";
import {
  serviceCapabilityForCli,
  withServiceWorkspaceMutation,
} from "@/lib/jobs/service";
import { applyPublishingConnectionComponentColumns } from "@/modules/publishing/infrastructure/component-connection-columns.test-fixture";
import { PublishingRepository } from "./repository";

const appDatabase = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", () => ({ getDb: () => appDatabase.current as AppDb }));

const migrationHashes: Record<string, string> = {
  "0000_create_users.sql":
    "f4e8ca04ae553b7e2407435ae3a61edfc2ce9ad1e13714ca154f1aa888ac2b3f",
  "0001_sudden_salo.sql":
    "7379641f4d6987fe01d42c5a8bb442c5f1e3aff7f6d6878a659798a67c2ff070",
  "0002_identity_foundation.sql":
    "cb52a50fb912b3a27bdbafbb2c1a2e7ff3438acbf251e9297be91228006e7b7e",
  "0003_brand.sql":
    "0e52dd190976ce63e101268000c44d3a55d92d1a5032f973935028eae57399ea",
  "0004_intelligence.sql":
    "8eef9802585a35181994212b443d8600dab73682e273193461eb6e5aafddf87b",
  "0005_planning.sql":
    "82dafd3a773dd14958eb24aae26a77ea2d84d2995b9533884d4b61e42fbb3330",
  "0006_creative.sql":
    "562c2567c80495fbc30f1d9efdc524bcb0c11c191b8f2b45ce6e6516a4fbb749",
  "0007_publishing.sql":
    "563edd02a52003ee51b11684d19d4467d041a9268564fe73775cd111744d06ef",
};
const migrationRoot = fileURLToPath(
  new URL("../../../../drizzle/", import.meta.url),
);
const token = "publishing-job-finish-test-token-0123456789";
const databases: PGlite[] = [];
let previousToken: string | undefined;
let previousScopes: string | undefined;
let previousFetchDescriptor: PropertyDescriptor | undefined;
let outboundCalls = 0;

type Fixture = {
  db: PGlite;
  appDb: AppDb;
  workspaceId: string;
  ownerId: string;
};

type FinishInput = {
  jobId: string;
  fence: number;
  status: "waiting" | "complete" | "attention";
  reason: string | null;
  notBefore?: Date;
};

async function createFixture(): Promise<Fixture> {
  const db = new PGlite();
  databases.push(db);
  for (const [name, expectedHash] of Object.entries(migrationHashes)) {
    const canonical = await readFile(`${migrationRoot}/${name}`, "utf8");
    expect(createHash("sha256").update(canonical).digest("hex")).toBe(
      expectedHash,
    );
    for (const statement of canonical
      .split(/-->\s*statement-breakpoint/g)
      .map((part) => part.trim())
      .filter(Boolean))
      await db.exec(statement);
  }

  await applyPublishingConnectionComponentColumns(db);

  const ownerId = randomUUID();
  const workspaceId = randomUUID();
  await db.exec(`
    BEGIN;
    INSERT INTO users(id,email,clerk_user_id)
    VALUES ('${ownerId}','owner@example.test','owner_${ownerId}');
    INSERT INTO identity_workspaces(id,name,owner_user_id)
    VALUES ('${workspaceId}','Finish lease fixture','${ownerId}');
    INSERT INTO identity_memberships(workspace_id,user_id)
    VALUES ('${workspaceId}','${ownerId}');
    COMMIT;
  `);
  const appDb = drizzlePglite(db, { schema: dbSchema }) as unknown as AppDb;
  appDatabase.current = appDb;
  return { db, appDb, workspaceId, ownerId };
}

async function insertJob(
  fixture: Fixture,
  options: {
    status?: string;
    leaseUntil?: Date | null;
    fence?: number;
    effectStartedAt?: Date | null;
    attempts?: number;
  } = {},
) {
  const id = randomUUID();
  const placementId = randomUUID();
  const requestKey = randomUUID();
  const notBefore = new Date(Date.now() - 60_000);
  await fixture.db.query(
    `INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,created_by)
     VALUES ($1,$2,$3,'finish-lease-fixture',$4)`,
    [placementId, fixture.workspaceId, requestKey, fixture.ownerId],
  );
  await fixture.db.query(
    `INSERT INTO publishing_jobs
      (id,workspace_id,placement_id,initiator_user_id,job_kind,status,reason,not_before,
       lease_until,fence,effect_started_at,attempts)
     VALUES ($1,$2,$3,$4,'publish',$5,'seed reason',$6,$7,$8,$9,$10)`,
    [
      id,
      fixture.workspaceId,
      placementId,
      fixture.ownerId,
      options.status ?? "leased",
      notBefore,
      options.leaseUntil === undefined
        ? new Date(Date.now() + 60_000)
        : options.leaseUntil,
      options.fence ?? 7,
      options.effectStartedAt ?? null,
      options.attempts ?? 4,
    ],
  );
  return id;
}

async function loadJob(db: PGlite, jobId: string) {
  const result = await db.query("SELECT * FROM publishing_jobs WHERE id=$1", [
    jobId,
  ]);
  return result.rows[0] as Record<string, unknown> | undefined;
}

async function allJobs(db: PGlite) {
  const result = await db.query("SELECT * FROM publishing_jobs ORDER BY id");
  return result.rows as Record<string, unknown>[];
}

function capability() {
  return serviceCapabilityForCli("publishing.jobs.run");
}

function finish(
  fixture: Fixture,
  input: FinishInput,
  repositoryWorkspaceId = fixture.workspaceId,
) {
  return withServiceWorkspaceMutation(
    capability(),
    {
      workspaceId: fixture.workspaceId,
      initiatorUserId: fixture.ownerId,
    },
    "owner",
    (tx) =>
      new PublishingRepository(tx, repositoryWorkspaceId).finishJob(input),
  );
}

beforeEach(() => {
  previousToken = process.env.INTERNAL_JOB_TOKEN;
  previousScopes = process.env.INTERNAL_JOB_SCOPES;
  process.env.INTERNAL_JOB_TOKEN = token;
  process.env.INTERNAL_JOB_SCOPES = "publishing.jobs.run";
  previousFetchDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    "fetch",
  );
  outboundCalls = 0;
  globalThis.fetch = async () => {
    outboundCalls += 1;
    throw new Error("Unexpected outbound request blocked by fixture");
  };
});

afterEach(async () => {
  try {
    expect(outboundCalls).toBe(0);
  } finally {
    try {
      if (previousToken === undefined) delete process.env.INTERNAL_JOB_TOKEN;
      else process.env.INTERNAL_JOB_TOKEN = previousToken;
      if (previousScopes === undefined) delete process.env.INTERNAL_JOB_SCOPES;
      else process.env.INTERNAL_JOB_SCOPES = previousScopes;
      appDatabase.current = null;
    } finally {
      if (previousFetchDescriptor)
        Object.defineProperty(globalThis, "fetch", previousFetchDescriptor);
      else Reflect.deleteProperty(globalThis, "fetch");
      const closing = databases.splice(0);
      await Promise.allSettled(closing.map((db) => db.close()));
    }
  }
});

describe("PublishingRepository.finishJob lease fence in PGlite", () => {
  it("finishes all supported statuses and preserves every unrelated row field", async () => {
    const fixture = await createFixture();
    const effectStartedAt = new Date(Date.now() - 5_000);
    const scenarios: Array<{
      status: FinishInput["status"];
      reason: string | null;
      notBefore?: Date;
    }> = [
      { status: "waiting", reason: null },
      {
        status: "complete",
        reason: "finished with retained reason",
        notBefore: new Date(Date.now() + 120_000),
      },
      { status: "attention", reason: "needs reconciliation" },
    ];

    for (const scenario of scenarios) {
      const jobId = await insertJob(fixture, { effectStartedAt });
      const before = await loadJob(fixture.db, jobId);
      expect(before).toBeDefined();
      const input: FinishInput = {
        jobId,
        fence: 7,
        status: scenario.status,
        reason: scenario.reason,
        ...(scenario.notBefore ? { notBefore: scenario.notBefore } : {}),
      };
      await expect(finish(fixture, input)).resolves.toBe(true);
      const after = await loadJob(fixture.db, jobId);
      expect(after).toEqual({
        ...before,
        status: scenario.status,
        reason: scenario.reason,
        lease_until: null,
        ...(scenario.notBefore ? { not_before: scenario.notBefore } : {}),
      });
      expect(after).toMatchObject({
        id: jobId,
        workspace_id: fixture.workspaceId,
        initiator_user_id: fixture.ownerId,
        fence: 7,
        attempts: 4,
        effect_started_at: effectStartedAt,
      });
    }
  }, 20_000);

  it("returns false without changing complete rows for expired, null, stale, foreign and non-leased cases", async () => {
    const fixture = await createFixture();
    const oldDate = new Date(Date.now() - 60_000);
    const cases: Array<{
      label: string;
      job: {
        status?: string;
        leaseUntil?: Date | null;
        fence?: number;
        effectStartedAt?: Date | null;
        attempts?: number;
      };
      fence: number;
      workspaceId?: string;
    }> = [
      { label: "expired lease", job: { leaseUntil: oldDate }, fence: 7 },
      { label: "null lease", job: { leaseUntil: null }, fence: 7 },
      { label: "stale fence", job: {}, fence: 8 },
      {
        label: "wrong workspace",
        job: {},
        fence: 7,
        workspaceId: randomUUID(),
      },
      { label: "non-leased status", job: { status: "waiting" }, fence: 7 },
    ];
    const jobIds: string[] = [];
    for (const scenario of cases) {
      jobIds.push(await insertJob(fixture, scenario.job));
    }
    const before = await allJobs(fixture.db);

    for (const [index, scenario] of cases.entries()) {
      const result = await finish(
        fixture,
        {
          jobId: jobIds[index],
          fence: scenario.fence,
          status: "complete",
          reason: "must not persist",
        },
        scenario.workspaceId ?? fixture.workspaceId,
      );
      expect(result, scenario.label).toBe(false);
      expect(await allJobs(fixture.db), scenario.label).toEqual(before);
    }

    const absentJobId = randomUUID();
    expect(await loadJob(fixture.db, absentJobId)).toBeUndefined();
    expect(
      await finish(fixture, {
        jobId: absentJobId,
        fence: 7,
        status: "attention",
        reason: "missing",
      }),
    ).toBe(false);
    expect(await allJobs(fixture.db)).toEqual(before);
    expect(await loadJob(fixture.db, absentJobId)).toBeUndefined();
  }, 20_000);

  it("rolls back a successful finish when the owning Identity transaction fails", async () => {
    const fixture = await createFixture();
    const effectStartedAt = new Date(Date.now() - 10_000);
    const jobId = await insertJob(fixture, { effectStartedAt });
    const before = await loadJob(fixture.db, jobId);
    await expect(
      withServiceWorkspaceMutation(
        capability(),
        {
          workspaceId: fixture.workspaceId,
          initiatorUserId: fixture.ownerId,
        },
        "owner",
        async (tx) => {
          const result = await new PublishingRepository(
            tx,
            fixture.workspaceId,
          ).finishJob({
            jobId,
            fence: 7,
            status: "waiting",
            reason: null,
            notBefore: new Date(Date.now() + 180_000),
          });
          expect(result).toBe(true);
          throw new Error("caller transaction rollback");
        },
      ),
    ).rejects.toThrow("caller transaction rollback");
    expect(await loadJob(fixture.db, jobId)).toEqual(before);
  }, 20_000);
});
