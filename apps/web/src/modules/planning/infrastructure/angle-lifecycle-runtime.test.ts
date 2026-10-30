import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPlanningSqlConnection } from "./planning-sql-connection";

const runtimeHarness = vi.hoisted(() => ({
  database: null as unknown,
  actorId: "20000000-0000-4000-8000-000000000041",
  workspaceId: "10000000-0000-4000-8000-000000000041",
  audienceAvailable: true,
  memberAllowed: true,
  failAudit: false,
  auditCalls: 0,
  observedBeforeAuditFailure: null as {
    name: string;
    version: number;
    receiptCount: number;
  } | null,
  auditAppender: null as
    | ((tx: unknown, event: Record<string, unknown>) => Promise<void>)
    | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/api/route", () => ({ guardMutation: vi.fn() }));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => ({ userId: runtimeHarness.actorId }),
}));
vi.mock("@/lib/auth/workspace", () => ({
  requireWorkspace: async (
    _actor: unknown,
    workspaceId: string,
    _required: string,
  ) => {
    if (
      !runtimeHarness.memberAllowed ||
      workspaceId !== runtimeHarness.workspaceId
    )
      throw Object.assign(new Error("Workspace membership required."), {
        status: 403,
      });
    return { workspaceId, role: "member" };
  },
  withWorkspaceMutation: async (
    _actor: unknown,
    workspaceId: string,
    _required: string,
    operation: (
      tx: unknown,
      context: { workspaceId: string },
    ) => Promise<unknown>,
  ) => {
    const database = runtimeHarness.database as {
      transaction<T>(callback: (tx: unknown) => Promise<T>): Promise<T>;
    };
    return database.transaction((tx) => operation(tx, { workspaceId }));
  },
}));
vi.mock("@/lib/audit", () => ({
  registerAuditActions: vi.fn(),
  appendAudit: async (tx: unknown, event: Record<string, unknown>) => {
    const append = runtimeHarness.auditAppender;
    if (!append) throw new Error("test_audit_appender_not_configured");
    await append(tx, event);
  },
}));
vi.mock("@/modules/intelligence/infrastructure/drizzle-repository", () => ({
  IntelligenceRepository: class {
    async lockWorkspace() {}

    async getAudience(_tx: unknown, _workspaceId: string, audienceId: string) {
      if (!runtimeHarness.audienceAvailable)
        throw new Error("Synthetic audience is unavailable.");
      return {
        item: { id: audienceId, name: "Synthetic audience", version: 1 },
      };
    }
  },
}));

const workspaceId = runtimeHarness.workspaceId;
const actorId = runtimeHarness.actorId;
const audienceId = "60000000-0000-4000-8000-000000000041";
const angleId = "30000000-0000-4000-8000-000000000041";

afterEach(() => {
  runtimeHarness.database = null;
  runtimeHarness.audienceAvailable = true;
  runtimeHarness.memberAllowed = true;
  runtimeHarness.failAudit = false;
  runtimeHarness.auditCalls = 0;
  runtimeHarness.observedBeforeAuditFailure = null;
  runtimeHarness.auditAppender = null;
});

async function configureRuntime() {
  const db = new PGlite();
  await db.exec("SET TIME ZONE 'UTC'");
  await db.exec(
    await readFile(`${process.cwd()}/drizzle/0005_planning.sql`, "utf8"),
  );
  await db.exec(
    `CREATE TABLE test_planning_audit (
      id bigserial PRIMARY KEY, workspace_id uuid NOT NULL, actor_user_id uuid NOT NULL,
      action text NOT NULL, target_type text NOT NULL, target_id text NOT NULL, metadata jsonb NOT NULL
    )`,
  );
  runtimeHarness.database = drizzle(db);
  runtimeHarness.auditAppender = async (tx, event) => {
    runtimeHarness.auditCalls += 1;
    const executor = tx as {
      execute(
        statement: Parameters<
          Parameters<typeof createPlanningSqlConnection>[0]
        >[0],
      ): Promise<unknown>;
    };
    const connection = createPlanningSqlConnection((statement) =>
      executor.execute(statement),
    );
    if (runtimeHarness.failAudit) {
      const row = await connection.query<{ name: string; version: number }>(
        "SELECT name,version FROM planning_angles WHERE id=$1 AND workspace_id=$2",
        [event.targetId, event.workspaceId],
      );
      const receipts = await connection.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM planning_idempotency WHERE workspace_id=$1 AND actor_id=$2",
        [event.workspaceId, event.actorUserId],
      );
      const current = row.rows[0];
      runtimeHarness.observedBeforeAuditFailure = current
        ? {
            name: current.name,
            version: current.version,
            receiptCount: receipts.rows[0]?.count ?? 0,
          }
        : null;
    }
    await connection.query(
      `INSERT INTO test_planning_audit(workspace_id,actor_user_id,action,target_type,target_id,metadata)
       VALUES($1,$2,$3,$4,$5,$6::jsonb)`,
      [
        event.workspaceId,
        event.actorUserId,
        event.action,
        event.targetType,
        event.targetId,
        JSON.stringify(event.metadata),
      ],
    );
    if (runtimeHarness.failAudit)
      throw Object.assign(new Error("Synthetic audit failure."), {
        status: 500,
      });
  };

  const { createPlanningIdentityPorts } = await import("./identity-runtime");
  const { createPlanningHttpHandler } = await import("../presentation/http");
  return {
    db,
    handler: createPlanningHttpHandler(createPlanningIdentityPorts()),
  };
}

function mutationRequest(
  path: string,
  method: "PATCH" | "POST",
  key: string,
  body: Record<string, unknown>,
  targetWorkspace = workspaceId,
) {
  return new Request(
    `https://app.test/api/planning/${path}?workspaceId=${targetWorkspace}`,
    {
      method,
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify(body),
    },
  );
}

async function insertAngle(db: PGlite, id = angleId, workspace = workspaceId) {
  await db.query(
    `INSERT INTO planning_angles(id,workspace_id,audience_id,name,normalized_name,
      description,provenance,created_by)
     VALUES($1,$2,$3,'Original','original','Original description','manual',$4)`,
    [id, workspace, audienceId, actorId],
  );
}

describe("Planning angle lifecycle Identity runtime boundary", () => {
  it("replays edit and archive receipts before audience lookups and returns the original DTO", async () => {
    const { db, handler } = await configureRuntime();
    try {
      await insertAngle(db);
      const editKey = "40000000-0000-4000-8000-000000000041";
      const laterEditKey = "40000000-0000-4000-8000-000000000046";
      const archiveKey = "40000000-0000-4000-8000-000000000042";
      const editRequest = () =>
        mutationRequest(`angles/${angleId}`, "PATCH", editKey, {
          expectedVersion: 1,
          name: "Reframed angle",
        });
      const firstEdit = await handler(editRequest());
      expect(firstEdit.status).toBe(200);
      const editBody = await firstEdit.json();
      expect(editBody).toMatchObject({
        data: {
          id: angleId,
          version: 2,
          name: "Reframed angle",
          description: "Original description",
          provenance: "manual",
          active: true,
        },
      });

      const laterEdit = await handler(
        mutationRequest(`angles/${angleId}`, "PATCH", laterEditKey, {
          expectedVersion: 2,
          description: "Updated after the original receipt",
        }),
      );
      expect(laterEdit.status).toBe(200);
      expect(await laterEdit.json()).toMatchObject({
        data: { version: 3, description: "Updated after the original receipt" },
      });

      const firstArchive = await handler(
        mutationRequest(`angles/${angleId}/archive`, "POST", archiveKey, {
          expectedVersion: 3,
        }),
      );
      expect(firstArchive.status).toBe(200);
      const archivedBody = await firstArchive.json();
      expect(archivedBody).toMatchObject({
        data: { id: angleId, version: 4, active: false },
      });

      const freshArchiveKey = "40000000-0000-4000-8000-000000000047";
      const freshRepeatArchive = await handler(
        mutationRequest(`angles/${angleId}/archive`, "POST", freshArchiveKey, {
          expectedVersion: 4,
        }),
      );
      expect(freshRepeatArchive.status).toBe(409);
      expect(await freshRepeatArchive.json()).toMatchObject({
        error: { code: "CONFLICT" },
      });

      runtimeHarness.audienceAvailable = false;
      const editReplay = await handler(editRequest());
      const archiveReplay = await handler(
        mutationRequest(`angles/${angleId}/archive`, "POST", archiveKey, {
          expectedVersion: 3,
        }),
      );
      expect(editReplay.status).toBe(200);
      expect(await editReplay.json()).toMatchObject({ data: editBody.data });
      expect(archiveReplay.status).toBe(200);
      expect(await archiveReplay.json()).toMatchObject({
        data: archivedBody.data,
      });

      const changedReuse = await handler(
        mutationRequest(`angles/${angleId}`, "PATCH", editKey, {
          expectedVersion: 1,
          name: "Different content",
        }),
      );
      expect(changedReuse.status).toBe(409);
      expect(await changedReuse.json()).toMatchObject({
        error: { code: "CONFLICT" },
      });

      const auditRows = await db.query<{ action: string; metadata: unknown }>(
        "SELECT action,metadata FROM test_planning_audit ORDER BY id",
      );
      expect(auditRows.rows).toEqual([
        {
          action: "planning.angle.updated",
          metadata: { fields: ["name"] },
        },
        {
          action: "planning.angle.updated",
          metadata: { fields: ["description"] },
        },
        {
          action: "planning.angle.archived",
          metadata: {},
        },
      ]);
      expect(
        (
          await db.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM planning_idempotency WHERE workspace_id=$1",
            [workspaceId],
          )
        ).rows[0]?.count,
      ).toBe(3);
    } finally {
      await db.close();
    }
  });

  it("denies revoked and foreign workspace membership before creating receipts", async () => {
    const { db, handler } = await configureRuntime();
    try {
      await insertAngle(db);
      runtimeHarness.memberAllowed = false;
      const revoked = await handler(
        mutationRequest(
          `angles/${angleId}`,
          "PATCH",
          "40000000-0000-4000-8000-000000000043",
          {
            expectedVersion: 1,
            name: "Denied write",
          },
        ),
      );
      expect(revoked.status).toBe(403);

      runtimeHarness.memberAllowed = true;
      const foreign = await handler(
        mutationRequest(
          `angles/${angleId}`,
          "PATCH",
          "40000000-0000-4000-8000-000000000044",
          { expectedVersion: 1, name: "Foreign write" },
          "10000000-0000-4000-8000-000000000099",
        ),
      );
      expect(foreign.status).toBe(403);
      const foreignWorkspaceId = "10000000-0000-4000-8000-000000000099";
      const angleOwnedElsewhere = "30000000-0000-4000-8000-000000000099";
      await insertAngle(db, angleOwnedElsewhere, foreignWorkspaceId);
      const foreignAngle = await handler(
        mutationRequest(
          `angles/${angleOwnedElsewhere}`,
          "PATCH",
          "40000000-0000-4000-8000-000000000048",
          { expectedVersion: 1, name: "Cross-workspace target" },
        ),
      );
      expect(foreignAngle.status).toBe(404);
      const missingAngle = await handler(
        mutationRequest(
          "angles/30000000-0000-4000-8000-000000000098",
          "PATCH",
          "40000000-0000-4000-8000-000000000049",
          { expectedVersion: 1, name: "Missing target" },
        ),
      );
      expect(missingAngle.status).toBe(404);
      expect(
        (
          await db.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM planning_idempotency",
          )
        ).rows[0]?.count,
      ).toBe(0);
      expect(
        (
          await db.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM test_planning_audit",
          )
        ).rows[0]?.count,
      ).toBe(0);
    } finally {
      await db.close();
    }
  });

  it("normalizes names and enforces Unicode code-point bounds before claiming invalid mutations", async () => {
    const { db, handler } = await configureRuntime();
    try {
      await insertAngle(db);

      const unicodeName = "  Cafe\u0301\t  Plan  ";
      const normalizedEdit = await handler(
        mutationRequest(
          `angles/${angleId}`,
          "PATCH",
          "40000000-0000-4000-8000-000000000054",
          {
            expectedVersion: 1,
            name: unicodeName,
            description: "  Kept text  ",
          },
        ),
      );
      expect(normalizedEdit.status).toBe(200);
      expect(await normalizedEdit.json()).toMatchObject({
        data: {
          id: angleId,
          version: 2,
          name: "Cafe\u0301\t  Plan",
          description: "Kept text",
          provenance: "manual",
          active: true,
        },
      });
      expect(
        (
          await db.query<{
            name: string;
            normalized_name: string;
            description: string;
          }>(
            "SELECT name,normalized_name,description FROM planning_angles WHERE workspace_id=$1 AND id=$2",
            [workspaceId, angleId],
          )
        ).rows[0],
      ).toEqual({
        name: "Cafe\u0301\t  Plan",
        normalized_name: "café plan",
        description: "Kept text",
      });

      const maxName = "🧭".repeat(120);
      const maxDescription = "🪶".repeat(2000);
      const boundaryEdit = await handler(
        mutationRequest(
          `angles/${angleId}`,
          "PATCH",
          "40000000-0000-4000-8000-000000000055",
          { expectedVersion: 2, name: maxName, description: maxDescription },
        ),
      );
      expect(boundaryEdit.status).toBe(200);
      expect(await boundaryEdit.json()).toMatchObject({
        data: {
          id: angleId,
          version: 3,
          name: maxName,
          description: maxDescription,
          active: true,
        },
      });
      const acceptedRow = (
        await db.query<{
          name: string;
          normalized_name: string;
          description: string;
          version: number;
        }>(
          "SELECT name,normalized_name,description,version FROM planning_angles WHERE workspace_id=$1 AND id=$2",
          [workspaceId, angleId],
        )
      ).rows[0];
      expect(acceptedRow).toEqual({
        name: maxName,
        normalized_name: maxName,
        description: maxDescription,
        version: 3,
      });

      const invalidMutations = [
        {
          key: "40000000-0000-4000-8000-000000000056",
          body: { expectedVersion: 3, name: "🧭".repeat(121) },
        },
        {
          key: "40000000-0000-4000-8000-000000000057",
          body: { expectedVersion: 3, name: 120 },
        },
        {
          key: "40000000-0000-4000-8000-000000000058",
          body: { expectedVersion: 3, description: "x".repeat(2001) },
        },
        {
          key: "40000000-0000-4000-8000-000000000059",
          body: { expectedVersion: 3, description: null },
        },
      ];
      for (const { key, body } of invalidMutations) {
        const invalid = await handler(
          mutationRequest(`angles/${angleId}`, "PATCH", key, body),
        );
        expect(invalid.status).toBe(422);
        expect(await invalid.json()).toMatchObject({
          error: { code: "VALIDATION_ERROR" },
        });
      }

      expect(
        (
          await db.query<{ name: string; version: number }>(
            "SELECT name,version FROM planning_angles WHERE workspace_id=$1 AND id=$2",
            [workspaceId, angleId],
          )
        ).rows[0],
      ).toMatchObject({ name: maxName, version: 3 });
      expect(
        (
          await db.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM planning_idempotency WHERE workspace_id=$1",
            [workspaceId],
          )
        ).rows[0]?.count,
      ).toBe(2);
      expect(
        (
          await db.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM test_planning_audit WHERE workspace_id=$1",
            [workspaceId],
          )
        ).rows[0]?.count,
      ).toBe(2);
      expect(runtimeHarness.auditCalls).toBe(2);
    } finally {
      await db.close();
    }
  });

  it("rejects stale versions and unknown writable fields without retaining failed receipts", async () => {
    const { db, handler } = await configureRuntime();
    try {
      await insertAngle(db);
      const stale = await handler(
        mutationRequest(
          `angles/${angleId}`,
          "PATCH",
          "40000000-0000-4000-8000-000000000050",
          { expectedVersion: 2, name: "Stale command" },
        ),
      );
      expect(stale.status).toBe(409);

      const forbiddenFields = await handler(
        mutationRequest(
          `angles/${angleId}`,
          "PATCH",
          "40000000-0000-4000-8000-000000000051",
          {
            expectedVersion: 1,
            name: "Must not accept authority fields",
            workspaceId: "10000000-0000-4000-8000-000000000099",
            actorId: "20000000-0000-4000-8000-000000000099",
          },
        ),
      );
      expect(forbiddenFields.status).toBe(422);

      const missingEditableField = await handler(
        mutationRequest(
          `angles/${angleId}`,
          "PATCH",
          "40000000-0000-4000-8000-000000000052",
          { expectedVersion: 1 },
        ),
      );
      expect(missingEditableField.status).toBe(422);

      const unknownArchiveField = await handler(
        mutationRequest(
          `angles/${angleId}/archive`,
          "POST",
          "40000000-0000-4000-8000-000000000053",
          { expectedVersion: 1, active: false },
        ),
      );
      expect(unknownArchiveField.status).toBe(422);

      expect(
        (
          await db.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM planning_idempotency",
          )
        ).rows[0]?.count,
      ).toBe(0);
      expect(
        (
          await db.query<{ name: string; version: number }>(
            "SELECT name,version FROM planning_angles WHERE workspace_id=$1 AND id=$2",
            [workspaceId, angleId],
          )
        ).rows[0],
      ).toMatchObject({ name: "Original", version: 1 });
    } finally {
      await db.close();
    }
  });

  it("rolls back angle, receipt, and audit rows when audit writing fails", async () => {
    const { db, handler } = await configureRuntime();
    try {
      await insertAngle(db);
      runtimeHarness.failAudit = true;
      const response = await handler(
        mutationRequest(
          `angles/${angleId}`,
          "PATCH",
          "40000000-0000-4000-8000-000000000045",
          { expectedVersion: 1, name: "Must roll back" },
        ),
      );
      expect(response.status).toBe(500);
      expect(runtimeHarness.auditCalls).toBe(1);
      expect(runtimeHarness.observedBeforeAuditFailure).toEqual({
        name: "Must roll back",
        version: 2,
        receiptCount: 1,
      });
      expect(
        (
          await db.query<{ name: string; version: number }>(
            "SELECT name,version FROM planning_angles WHERE id=$1 AND workspace_id=$2",
            [angleId, workspaceId],
          )
        ).rows[0],
      ).toMatchObject({ name: "Original", version: 1 });
      expect(
        (
          await db.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM planning_idempotency",
          )
        ).rows[0]?.count,
      ).toBe(0);
      expect(
        (
          await db.query<{ count: number }>(
            "SELECT count(*)::int AS count FROM test_planning_audit",
          )
        ).rows[0]?.count,
      ).toBe(0);
    } finally {
      await db.close();
    }
  });
});
