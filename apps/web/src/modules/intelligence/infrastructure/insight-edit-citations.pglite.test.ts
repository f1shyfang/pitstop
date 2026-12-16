import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it } from "vitest";
import { createIntelligenceHandlers } from "../presentation/handlers";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import { createIntelligenceErasurePort } from "./erasure-repository";

// Mounted handler/repository/transaction proof, not native full-journal or auth proof.
// Source evidence and insights use real manual commands, an explicit local
// erasure key and a controlled authenticated-owner transaction port.
it("rejects duplicate edited citations atomically while preserving CAS and same-workspace current sources", async () => {
  const client = new PGlite();
  try {
    const db = drizzle(client);
    const actorId = randomUUID(),
      workspace = randomUUID(),
      foreignWorkspace = randomUUID();
    await client.exec(
      "CREATE TABLE users(id uuid PRIMARY KEY); CREATE TABLE identity_workspaces(id uuid PRIMARY KEY)",
    );
    await client.exec(
      await readFile(resolve("drizzle/0004_intelligence.sql"), "utf8"),
    );
    // Canonical storage definitions for this bounded command path; Pilot and
    // Planning consumer triggers/native concurrency remain their own suites.
    const research = (
      await readFile(
        resolve("drizzle/0023_pilot_research_protocol.sql"),
        "utf8",
      )
    ).split("--> statement-breakpoint");
    const sourceClass = research.find((statement) =>
      statement.includes(
        'ALTER TABLE "intelligence_evidence_revisions" ADD COLUMN "source_class"',
      ),
    );
    if (!sourceClass)
      throw new Error("Canonical source-class definition missing");
    await client.exec(sourceClass);
    const planning = (
      await readFile(resolve("drizzle/0044_research_planning_use.sql"), "utf8")
    ).split("--> statement-breakpoint");
    for (const statement of planning.filter(
      (statement) =>
        statement
          .trim()
          .startsWith('CREATE TABLE "intelligence_audience_opportunities"') ||
        statement
          .trim()
          .startsWith('ALTER TABLE "intelligence_invalidation_outbox"'),
    ))
      await client.exec(statement);
    const erasure = (
      await readFile(
        resolve("drizzle/0047_intelligence_erasure_suppression.sql"),
        "utf8",
      )
    ).split("--> statement-breakpoint");
    for (const statement of erasure.filter(
      (statement) =>
        statement.trim().startsWith('CREATE TABLE "intelligence_erasure') ||
        statement
          .trim()
          .startsWith('CREATE TABLE "intelligence_evidence_erasures"'),
    ))
      await client.exec(statement);
    await client.query("INSERT INTO users VALUES($1)", [actorId]);
    await client.query("INSERT INTO identity_workspaces VALUES($1),($2)", [
      workspace,
      foreignWorkspace,
    ]);
    const repo = new IntelligenceRepository(
      (_workspace, run) =>
        db.transaction((tx) => run(tx as unknown as AppTxExecutor)),
      createIntelligenceErasurePort(() =>
        JSON.stringify({
          active: Buffer.alloc(32, 47).toString("base64url"),
          retained: [],
        }),
      ),
    );
    const handlers = createIntelligenceHandlers({
      requireActor: async () => ({
        userId: actorId,
        clerkUserId: "controlled-owner",
        sessionId: "controlled-session",
      }),
      withWorkspace: async (actor, workspaceId, _required, run) =>
        db.transaction((tx) =>
          run(
            { workspaceId, userId: actor.userId, role: "owner" },
            tx as unknown as AppTxExecutor,
          ),
        ),
      guardMutation: () => {},
      repository: repo,
      idempotencySecret: "controlled-insight-edit-digest-key-00000000",
      config: {
        metaReady: false,
        tavilyReady: false,
        analysisReady: false,
        workerReady: false,
        billingReady: false,
        // Explicit controlled private authoring; production defaults stay false.
        privacyReady: true,
        maxCompetitors: 10,
      },
      queueJob: (tx, input) => repo.queueResearchJob(tx, input),
      appendAudit: async () => {},
    });
    async function mutate(
      route: "evidence" | "insights",
      workspaceId: string,
      method: string,
      body: unknown,
      id?: string,
      key = randomUUID(),
    ) {
      const request = new Request(
        `https://local.test/api/intelligence/workspaces/${workspaceId}/${route}${id ? `/${id}` : ""}`,
        {
          method,
          headers: {
            "content-type": "application/json",
            "idempotency-key": key,
          },
          body: JSON.stringify(body),
        },
      );
      return route === "evidence"
        ? handlers.evidence(request, workspaceId, id)
        : handlers.insights(request, workspaceId, id);
    }
    async function evidence(workspaceId: string) {
      const response = await mutate("evidence", workspaceId, "POST", {
        excerpt: `Manual observation ${randomUUID()}`,
      });
      expect(response.status).toBe(201);
      return (await response.json()).data as { id: string };
    }
    const source = await evidence(workspace),
      foreign = await evidence(foreignWorkspace);
    const citation = { evidenceId: source.id, revision: 1 };
    const created = await mutate("insights", workspace, "POST", {
      kind: "customer",
      title: "Original",
      body: "Original claim",
      sources: [citation],
    });
    expect(created.status).toBe(201);
    const insightId = (await created.json()).data.id as string;
    async function snapshot() {
      return Promise.all([
        client.query(
          "SELECT * FROM intelligence_insights ORDER BY workspace_id,id",
        ),
        client.query(
          "SELECT * FROM intelligence_insight_sources ORDER BY workspace_id,insight_id,evidence_id",
        ),
        client.query(
          "SELECT * FROM intelligence_workspace_state ORDER BY workspace_id",
        ),
        client.query(
          "SELECT * FROM intelligence_invalidation_outbox ORDER BY id",
        ),
        client.query(
          "SELECT * FROM intelligence_mutation_receipts ORDER BY workspace_id,actor_id,operation,key",
        ),
        client.query(
          "SELECT * FROM intelligence_receipt_sources ORDER BY workspace_id,actor_id,operation,key,evidence_id",
        ),
      ]).then((results) => results.map((result) => result.rows));
    }
    const edit = {
      action: "edit",
      expectedVersion: 1,
      title: "Edited",
      body: "Edited claim",
      sources: [citation],
    };
    const before = await snapshot(),
      key = randomUUID();
    const duplicate = await mutate(
      "insights",
      workspace,
      "PATCH",
      { ...edit, sources: [citation, citation] },
      insightId,
      key,
    );
    expect(duplicate.status).toBe(422);
    expect((await duplicate.json()).error.code).toBe("VALIDATION_ERROR");
    expect(await snapshot()).toEqual(before);
    const caseDuplicate = await mutate(
      "insights",
      workspace,
      "PATCH",
      {
        ...edit,
        sources: [
          citation,
          { ...citation, evidenceId: source.id.toUpperCase() },
        ],
      },
      insightId,
    );
    expect(caseDuplicate.status).toBe(422);
    expect(await snapshot()).toEqual(before);
    const duplicateCreate = await mutate("insights", workspace, "POST", {
      kind: "customer",
      title: "Invalid",
      body: "Invalid",
      sources: [citation, citation],
    });
    expect(duplicateCreate.status).toBe(422);
    expect(await snapshot()).toEqual(before);
    // Reuse the failed command key: rejection committed neither a receipt nor CAS.
    const valid = await mutate(
      "insights",
      workspace,
      "PATCH",
      edit,
      insightId,
      key,
    );
    expect(valid.status).toBe(200);
    expect((await valid.json()).data.version).toBe(2);
    const saved = await snapshot();
    const replay = await mutate(
      "insights",
      workspace,
      "PATCH",
      edit,
      insightId,
      key,
    );
    expect(replay.status).toBe(200);
    expect(await snapshot()).toEqual(saved);
    expect(
      (await mutate("insights", workspace, "PATCH", edit, insightId)).status,
    ).toBe(409);
    expect(
      (
        await mutate(
          "insights",
          workspace,
          "PATCH",
          {
            ...edit,
            expectedVersion: 2,
            sources: [{ evidenceId: foreign.id, revision: 1 }],
          },
          insightId,
        )
      ).status,
    ).toBe(409);
    expect(await snapshot()).toEqual(saved);
    const corrected = await mutate(
      "evidence",
      workspace,
      "PATCH",
      { expectedVersion: 1, excerpt: "Current corrected observation" },
      source.id,
    );
    expect(corrected.status).toBe(200);
    const afterCorrection = await snapshot();
    expect(
      (
        await mutate(
          "insights",
          workspace,
          "PATCH",
          { ...edit, expectedVersion: 2 },
          insightId,
        )
      ).status,
    ).toBe(409);
    expect(await snapshot()).toEqual(afterCorrection);
    const current = await mutate(
      "insights",
      workspace,
      "PATCH",
      { ...edit, expectedVersion: 2, sources: [{ ...citation, revision: 2 }] },
      insightId,
    );
    expect(current.status).toBe(200);
    expect((await current.json()).data.version).toBe(3);
    expect(
      (
        await client.query(
          "SELECT evidence_id,revision FROM intelligence_insight_sources WHERE workspace_id=$1 AND insight_id=$2",
          [workspace, insightId],
        )
      ).rows,
    ).toEqual([{ evidence_id: source.id, revision: 2 }]);
  } finally {
    await client.close();
  }
});
