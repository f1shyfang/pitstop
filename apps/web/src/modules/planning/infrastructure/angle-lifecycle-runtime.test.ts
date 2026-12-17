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

describe("Planning suggested angles through the mounted handlers", () => {
  const createKey = "11111111-1111-4111-8111-111111111111";
  const acceptKey = "22222222-2222-4222-8222-222222222222";
  const resultId = "33333333-3333-4333-8333-333333333333";
  const read = (path: string) =>
    new Request(
      `https://app.test/api/planning/${path}${path.includes("?") ? "&" : "?"}workspaceId=${workspaceId}`,
    );
  const submit = (id = audienceId, key = createKey) =>
    mutationRequest("angle-suggestions", "POST", key, { audienceId: id });
  async function setup() {
    const runtime = await configureRuntime();
    // This isolated PGlite test begins at 0005. Add only the later nullable
    // projection columns used by the current request reader.
    await runtime.db.exec(`ALTER TABLE planning_requests
      ADD COLUMN pilot_protocol text, ADD COLUMN pilot_operation_id uuid,
      ADD COLUMN brand_snapshot jsonb, ADD COLUMN brand_snapshot_hash text,
      ADD COLUMN brand_knowledge_revision int;
      ALTER TABLE planning_request_attempts ADD COLUMN brand_snapshot_hash text,
      ADD COLUMN brand_knowledge_revision int;`);
    return runtime;
  }
  it("persists and reloads an unavailable suggestion without creating a job or a charge", async () => {
    const { db, handler } = await setup();
    try {
      await db.query(
        "INSERT INTO planning_objectives(workspace_id,text,created_by) VALUES ($1,'Private workspace goal',$2)",
        [workspaceId, actorId],
      );
      const made = await handler(submit());
      expect(made.status).toBe(202);
      const status = (await made.json()).data;
      expect(status).toMatchObject({
        kind: "angle_suggestion",
        audienceId,
        state: "unavailable",
        errorCode: "BILLING_UNAVAILABLE",
        resultId: null,
        canRetry: false,
        canCancel: false,
      });
      expect(JSON.stringify(status)).not.toContain("Private workspace goal");
      const exact = await handler(submit());
      expect(exact.status).toBe(202);
      expect((await exact.json()).data).toEqual(status);
      expect((await handler(submit(angleId))).status).toBe(409);
      expect(
        (
          await handler(
            mutationRequest("angle-suggestions", "POST", acceptKey, {
              audienceId,
              suggestions: [],
            }),
          )
        ).status,
      ).toBe(422);
      const history = await handler(
        read(`angle-suggestions?audienceId=${audienceId}`),
      );
      expect(history.status).toBe(200);
      expect((await history.json()).data.items).toEqual([status]);
      expect(
        (await (await handler(read(`requests/${status.id}`))).json()).data,
      ).toEqual(status);
      expect(
        (
          await db.query(
            "SELECT actor_id,audience_id,context_versions,pilot_protocol FROM planning_requests",
          )
        ).rows,
      ).toEqual([
        expect.objectContaining({
          actor_id: actorId,
          audience_id: audienceId,
          pilot_protocol: null,
          context_versions: expect.objectContaining({
            audience: 1,
            objective: 1,
          }),
        }),
      ]);
      expect(
        (await db.query("SELECT * FROM planning_request_attempts")).rows,
      ).toHaveLength(0);
      expect(
        (await db.query("SELECT * FROM planning_billing_settlement_outbox"))
          .rows,
      ).toHaveLength(0);
      expect(
        (await db.query("SELECT action FROM test_planning_audit")).rows,
      ).toEqual([{ action: "planning.angle_suggestion.requested" }]);
      runtimeHarness.failAudit = true;
      expect((await handler(submit(audienceId, acceptKey))).status).toBe(500);
      expect(
        (await db.query("SELECT id FROM planning_requests")).rows,
      ).toHaveLength(1);
      expect(
        (await db.query("SELECT id FROM planning_idempotency")).rows,
      ).toHaveLength(1);
    } finally {
      await db.close();
    }
  });

  it("checks the producer proof and commits the chosen, ordered indices only once", async () => {
    const { db, handler } = await setup();
    try {
      const requestId = (await (await handler(submit())).json()).data
        .id as string;
      const attemptId = "55555555-5555-4555-8555-555555555555";
      const suggestions = Array.from({ length: 5 }, (_, i) => ({
        name: `Suggestion ${i}`,
        description: `Description ${i}`,
      }));
      // Use the real scoped request and hash. This isolated historical
      // completion is synthetic. Only native cases drive the worker and store.
      await db.query(
        "UPDATE planning_requests SET state='succeeded', error_code=NULL, provider_operation_id='test-operation' WHERE id=$1",
        [requestId],
      );
      await db.query(
        `INSERT INTO planning_suggestion_results(id,workspace_id,request_id,suggestions,adapter_id,model_id)
        VALUES($1,$2,$3,$4::jsonb,'test-adapter','test-model')`,
        [resultId, workspaceId, requestId, JSON.stringify(suggestions)],
      );
      const get = () => handler(read(`suggestion-results/${resultId}`));
      const accept = (indices: unknown, key = acceptKey) =>
        handler(
          mutationRequest(
            `suggestion-results/${resultId}/accept`,
            "POST",
            key,
            { indices },
          ),
        );
      expect((await get()).status).toBe(404);
      expect((await accept([2, 0])).status).toBe(404);
      await db.query(
        `INSERT INTO planning_request_attempts(id,workspace_id,request_id,ordinal,lease_token,phase,dispatch_marked_at,completed_at,remote_operation_id,billing_reservation_id,settlement_state,delivery_reference,billable_units,validated_output,ended_at)
        VALUES ($1,$2,$3,1,gen_random_uuid(),'completed',now(),now(),'test-operation','controlled-reservation','capture_pending','controlled-delivery',1,$4::jsonb,now())`,
        [
          attemptId,
          workspaceId,
          requestId,
          JSON.stringify({ kind: "angle_suggestion", suggestions }),
        ],
      );
      expect((await get()).status).toBe(404);
      await db.query(
        `INSERT INTO planning_billing_settlement_outbox(workspace_id,request_id,attempt_id,reservation_id,action,delivery_reference,units,idempotency_key)
        VALUES ($1,$2,$3,'controlled-reservation','capture','controlled-delivery',1,'controlled-key')`,
        [workspaceId, requestId, attemptId],
      );
      await db.query("UPDATE planning_suggestion_results SET adapter_id=$1", [
        "\t\n",
      ]);
      expect.soft((await get()).status).toBe(404);
      await db.query(
        "UPDATE planning_suggestion_results SET adapter_id='test-adapter'",
      );
      await db.query(
        "UPDATE planning_requests SET audience_id=$1 WHERE id=$2",
        [angleId, requestId],
      );
      expect.soft((await get()).status).toBe(404);
      expect
        .soft(
          (await (await handler(read(`requests/${requestId}`))).json()).data
            .resultId,
        )
        .toBeNull();
      expect.soft((await accept([1], resultId)).status).toBe(404);
      await db.query(
        "UPDATE planning_requests SET audience_id=$1 WHERE id=$2",
        [audienceId, requestId],
      );
      const initial = await get();
      expect(initial.status).toBe(200);
      expect((await initial.json()).data.suggestions).toEqual(
        suggestions.map((suggestion, index) => ({
          ...suggestion,
          index,
          acceptedAngle: null,
        })),
      );
      for (const invalid of [[], [0, 0], [1, 5], [1, -1], [0.5], ["0"], null])
        expect((await accept(invalid)).status).toBe(422);
      const saved = await accept([2, 0]);
      expect(saved.status).toBe(200);
      const result = (await saved.json()).data;
      expect(result).toMatchObject({ resultId, audienceId });
      expect(result.angleIds).toHaveLength(2);
      expect((await (await accept([2, 0])).json()).data).toEqual(result);
      expect((await accept([0, 2])).status).toBe(409);
      const next = (await (await accept([0, 2, 3], createKey)).json()).data;
      expect(next.angleIds.slice(0, 2)).toEqual([...result.angleIds].reverse());
      const rows = (
        await db.query(
          "SELECT name,provenance,request_id FROM planning_angles ORDER BY name",
        )
      ).rows;
      expect(rows).toEqual(
        [0, 2, 3].map((i) => ({
          name: suggestions[i].name,
          provenance: "provider",
          request_id: requestId,
        })),
      );
      // Editing a saved angle to another suggestion's exact text must not
      // collapse two distinct indices onto the same saved angle ID.
      expect(
        (
          await handler(
            mutationRequest(
              `angles/${result.angleIds[0]}`,
              "PATCH",
              attemptId,
              {
                expectedVersion: 1,
                name: suggestions[1].name,
                description: suggestions[1].description,
              },
            ),
          )
        ).status,
      ).toBe(200);
      expect((await accept([2, 1], requestId)).status).toBe(409);
      await db.query(
        "UPDATE planning_angles SET archived_at=now() WHERE id=$1",
        [result.angleIds[0]],
      );
      const current = (await (await get()).json()).data;
      expect(current.suggestions[2].acceptedAngle).toMatchObject({
        id: result.angleIds[0],
        active: false,
      });
      expect((await (await accept([2, 0], resultId)).json()).data).toEqual(
        result,
      );
      await db.query(
        "UPDATE planning_suggestion_results SET suggestions='[]'::jsonb",
      );
      expect((await get()).status).toBe(404);
      expect((await accept([4], attemptId)).status).toBe(404);
      expect(
        (await db.query("SELECT angle_id FROM planning_suggestion_acceptances"))
          .rows,
      ).toHaveLength(3);
    } finally {
      await db.close();
    }
  });
});
