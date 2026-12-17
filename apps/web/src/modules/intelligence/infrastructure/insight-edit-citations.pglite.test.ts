import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it } from "vitest";
import { requestDigest } from "../application/commands";
import { createIntelligenceHandlers } from "../presentation/handlers";
import { createOpportunityRepository } from "./audience-opportunity-repository";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import { createIntelligenceErasurePort } from "./erasure-repository";

// Mounted handler/repository/transaction proof, not native full-journal or auth proof.
// Source evidence and insights use real manual commands, an explicit local
// erasure key and a controlled authenticated-owner transaction port.
async function manualWorkspace({ legacy = false } = {}) {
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
    for (const statement of research.filter(
      (sql) =>
        sql.includes('CREATE TABLE "intelligence_research_deliveries"') ||
        sql.includes('ADD COLUMN "accounting_protocol"') ||
        sql.includes(
          'ADD CONSTRAINT "intelligence_revision_source_class_ck"',
        ) ||
        sql.includes(
          "CREATE FUNCTION public.intelligence_guard_revision_source_class()",
        ) ||
        sql.includes("CREATE TRIGGER intelligence_revision_source_class_guard"),
    ))
      await client.exec(statement);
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
    await client.exec(
      await readFile(
        resolve("drizzle/0047_intelligence_erasure_suppression.sql"),
        "utf8",
      ),
    );
    const applyObservationSchema = () =>
      readFile(
        resolve("drizzle/0059_private_research_observations.sql"),
        "utf8",
      ).then((text) => client.exec(text));
    if (!legacy) await applyObservationSchema();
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
    return {
      client,
      workspace,
      foreignWorkspace,
      mutate,
      evidence,
      handlers,
      actorId,
      applyObservationSchema,
      db,
      repo,
    };
  } catch (error) {
    await client.close();
    throw error;
  }
}
it("rejects duplicate edited citations atomically while preserving CAS and same-workspace current sources", async () => {
  const { client, workspace, foreignWorkspace, mutate, evidence } =
    await manualWorkspace();
  try {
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

const bounds = {
  windowStart: "2026-01-17T17:35:22.123Z",
  windowEnd: "2026-01-22T19:40:00.000Z",
  limitations: "One weekend market in one region",
};
it("supports classified trend observations, separate manual history, current citations and an explicit hypothesis review", async () => {
  const { client, workspace, mutate, handlers } = await manualWorkspace();
  try {
    const read = async (
      type: "evidence" | "insights",
      id?: string,
      query = "",
    ) => {
      const result = await handlers[type](
        new Request(`https://local.test/${type}${query}`),
        workspace,
        id,
      );
      expect(result.status).toBe(200);
      return (await result.json()).data;
    };
    const command = {
      kind: "trend_source",
      sourceClass: "manual_observation",
      excerpt: "New items sold earlier",
      ...bounds,
    };
    const key = randomUUID();
    const create = () =>
      mutate("evidence", workspace, "POST", command, undefined, key);
    const response = await create();
    expect(response.status).toBe(201);
    const first = (await response.json()).data;
    expect(first).toMatchObject({
      ...command,
      verified: false,
      revision: 1,
      version: 1,
    });
    expect((await (await create()).json()).data.id).toBe(first.id);
    expect(await read("evidence", first.id)).toMatchObject({
      ...command,
      verified: false,
    });
    const review = await mutate("evidence", workspace, "POST", {
      kind: "manual_customer",
      sourceClass: "manual_review",
      excerpt: "A customer review",
    });
    expect(review.status).toBe(201);
    const ordinary = await read("evidence", undefined, "?view=manual");
    expect(ordinary.items).toMatchObject([
      { kind: "manual_customer", sourceClass: "manual_review" },
    ]);
    const trends = await read("evidence", undefined, "?view=manual-trends");
    expect(trends.items).toMatchObject([{ ...command, id: first.id }]);
    const hypothesis = {
      kind: "trend",
      title: "An earlier rush",
      body: "Possibly seasonal",
      sources: [{ evidenceId: first.id, revision: 1 }],
      ...bounds,
      method: "Owner tally",
      sampleCount: 17,
    };
    const drafted = await mutate("insights", workspace, "POST", hypothesis);
    expect(drafted.status).toBe(201);
    const draft = (await drafted.json()).data;
    expect(draft).toMatchObject({ ...hypothesis, status: "draft" });
    const { sources, ...fields } = hypothesis;
    expect(await read("insights", draft.id)).toMatchObject({
      ...fields,
      sources: [{ evidence_id: first.id, revision: 1 }],
    });
    expect(await read("insights")).toMatchObject([{ ...fields }]);
    const decide = (expectedVersion: number) =>
      mutate(
        "insights",
        workspace,
        "PATCH",
        { expectedVersion, action: "accept" },
        draft.id,
      );
    const pending = await mutate("insights", workspace, "POST", {
      ...hypothesis,
      title: "Additional pending hypothesis",
    });
    expect(pending.status).toBe(201);
    const pendingId = (await pending.json()).data.id;
    expect((await decide(1)).status).toBe(200);
    const revise = {
      expectedVersion: 1,
      excerpt: "Later total for the same market",
      ...bounds,
      limitations: "Two counters only",
    };
    expect(
      (await mutate("evidence", workspace, "PATCH", revise, first.id)).status,
    ).toBe(200);
    expect(await read("evidence", first.id)).toMatchObject({
      limitations: revise.limitations,
      sourceClass: command.sourceClass,
      current_revision: 2,
    });
    expect(await read("insights", pendingId)).toMatchObject({
      status: "stale",
      version: 2,
    });
    const stale = await read("insights", draft.id);
    expect(stale).toMatchObject({
      status: "stale",
      sources: [{ evidence_id: first.id, revision: 1 }],
    });
    expect((await decide(stale.version)).status).toBe(409);
    const edit = {
      action: "edit",
      expectedVersion: stale.version,
      title: draft.title,
      body: draft.body,
      sources: [{ ...sources[0], revision: 2 }],
    };
    expect(
      (await mutate("insights", workspace, "PATCH", edit, draft.id)).status,
    ).toBe(422);
    const updated = await mutate(
      "insights",
      workspace,
      "PATCH",
      { ...edit, ...bounds },
      draft.id,
    );
    expect(updated.status).toBe(200);
    expect(await read("insights", draft.id)).toMatchObject({
      ...bounds,
      method: null,
      sampleCount: null,
      status: "draft",
    });
    expect((await decide(stale.version + 1)).status).toBe(200);
  } finally {
    await client.close();
  }
}, 60000);

it("rejects incomplete periods, impossible combinations and unsupported statistical metadata without writing a receipt", async () => {
  const { client, workspace, mutate, evidence } = await manualWorkspace();
  try {
    const source = await evidence(workspace);
    const trend = {
      kind: "trend_source",
      sourceClass: "manual_observation",
      excerpt: "Small sample",
      ...bounds,
    };
    const original = await client.query(
      "SELECT count(*)::int AS n FROM intelligence_mutation_receipts",
    );
    const invalidEvidence: Array<[Record<string, unknown>, number]> = [
      [{ kind: undefined }, 422],
      [{ sourceClass: undefined }, 422],
      [{ sourceClass: "manual_review" }, 422],
      [{ sourceClass: "discovered_source" }, 400],
      [{ kind: "competitor_ad" }, 400],
      [{ windowStart: null }, 422],
      [{ windowEnd: undefined }, 422],
      [{ windowStart: "2026-05-01T00:00:00Z" }, 422],
      [{ windowStart: "2026-02-31T00:00:00Z" }, 400],
      [{ windowEnd: "9999-01-01T00:00:00Z" }, 422],
      [{ windowEnd: "2026-01-22" }, 400],
      [{ windowEnd: "2026-01-22T00:00:00.0001Z" }, 400],
      [{ windowEnd: "2026-01-22T00:00:00+00:00" }, 400],
      [{ windowStart: "0000-01-01T00:00:00Z" }, 400],
      [{ limitations: "   " }, 400],
      [{ limitations: "a".repeat(2001) }, 400],
      [{ method: "Unexpected" }, 400],
    ];
    for (const [invalid, status] of invalidEvidence)
      expect(
        (await mutate("evidence", workspace, "POST", { ...trend, ...invalid }))
          .status,
        JSON.stringify(Object.keys(invalid)),
      ).toBe(status);
    const draft = {
      kind: "trend",
      title: "T",
      body: "Unverified",
      sources: [{ evidenceId: source.id, revision: 1 }],
    };
    expect((await mutate("insights", workspace, "POST", draft)).status).toBe(
      422,
    );
    for (const invalid of [
      { sampleCount: 0 },
      { sampleCount: 1.5 },
      { sampleCount: 1_000_001 },
      { sampleCount: "4" },
      { method: "" },
      { method: "x".repeat(2001) },
      { limitations: null },
      { windowEnd: null },
    ]) {
      expect(
        (
          await mutate("insights", workspace, "POST", {
            ...draft,
            ...bounds,
            ...invalid,
          })
        ).status,
      ).toBe("limitations" in invalid || "windowEnd" in invalid ? 422 : 400);
    }
    expect(
      (
        await client.query(
          "SELECT count(*)::int AS n FROM intelligence_mutation_receipts",
        )
      ).rows,
    ).toEqual(original.rows);
    expect(
      (await mutate("insights", workspace, "POST", { ...draft, ...bounds }))
        .status,
    ).toBe(201);
  } finally {
    await client.close();
  }
}, 60000);

it("recovers a pre-window receipt but requires an explicit re-review of both historical records", async () => {
  const { client, workspace, actorId, mutate, applyObservationSchema } =
    await manualWorkspace({ legacy: true });
  try {
    const observation = randomUUID(),
      insight = randomUUID(),
      key = randomUUID(),
      observationKey = randomUUID();
    const oldEvidence = { excerpt: "Seasonal demand" };
    const oldDraft = {
      kind: "trend",
      title: "Historical title",
      body: "A claim",
      sources: [{ evidenceId: observation, revision: 1 }],
    };
    await client.query(
      "INSERT INTO intelligence_evidence(workspace_id,id,kind,origin) VALUES($1,$2,'trend_source','manual')",
      [workspace, observation],
    );
    await client.query(
      "INSERT INTO intelligence_evidence_revisions(workspace_id,evidence_id,revision,excerpt,origin,source_class) VALUES($1,$2,1,$3,'manual','manual_observation')",
      [workspace, observation, oldEvidence.excerpt],
    );
    await client.query(
      "INSERT INTO intelligence_insights(workspace_id,id,kind,title,body,derivation,status) VALUES($1,$2,'trend',$3,$4,'manual','draft')",
      [workspace, insight, oldDraft.title, oldDraft.body],
    );
    await client.query(
      "INSERT INTO intelligence_insight_sources VALUES($1,$2,$3,1)",
      [workspace, insight, observation],
    );
    await client.query(
      "INSERT INTO intelligence_mutation_receipts(workspace_id,actor_id,operation,key,input_digest,result,expires_at) VALUES($1,$2,'insight.create',$3,$4,$5::jsonb,now()+interval '1 hour')",
      [
        workspace,
        actorId,
        key,
        requestDigest(oldDraft, "controlled-insight-edit-digest-key-00000000"),
        JSON.stringify({ id: insight, version: 1 }),
      ],
    );
    await client.query(
      "INSERT INTO intelligence_receipt_sources(workspace_id,actor_id,operation,key,evidence_id,insight_id) VALUES($1,$2,'insight.create',$3,$4,$5)",
      [workspace, actorId, key, observation, insight],
    );
    await applyObservationSchema();
    const legacy = await mutate(
      "insights",
      workspace,
      "POST",
      oldDraft,
      undefined,
      key,
    );
    expect(legacy.status).toBe(201);
    expect((await legacy.json()).data).toMatchObject({
      id: insight,
      windowStart: null,
      windowEnd: null,
      limitations: null,
      version: 1,
    });
    expect(
      (
        await mutate(
          "insights",
          workspace,
          "POST",
          { ...oldDraft, ...bounds },
          undefined,
          key,
        )
      ).status,
    ).toBe(409);
    expect((await mutate("insights", workspace, "POST", oldDraft)).status).toBe(
      422,
    );
    const accept = (expectedVersion: number) =>
      mutate(
        "insights",
        workspace,
        "PATCH",
        { action: "accept", expectedVersion },
        insight,
      );
    expect((await accept(1)).status).toBe(422);
    const edit = {
      title: oldDraft.title,
      body: oldDraft.body,
      expectedVersion: 1,
      action: "edit",
      sources: oldDraft.sources,
      ...bounds,
    };
    expect(
      (await mutate("insights", workspace, "PATCH", edit, insight)).status,
    ).toBe(409);
    expect(
      (
        await mutate(
          "evidence",
          workspace,
          "PATCH",
          { expectedVersion: 1, ...oldEvidence, ...bounds },
          observation,
          observationKey,
        )
      ).status,
    ).toBe(200);
    expect(
      (await mutate("insights", workspace, "PATCH", edit, insight)).status,
    ).toBe(409);
    expect(
      (
        await client.query(
          "SELECT status,version FROM intelligence_insights WHERE id=$1",
          [insight],
        )
      ).rows,
    ).toEqual([{ status: "stale", version: 2 }]);
    expect(
      (
        await mutate(
          "insights",
          workspace,
          "PATCH",
          { ...edit, expectedVersion: 2 },
          insight,
        )
      ).status,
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
            sources: [{ evidenceId: observation, revision: 2 }],
          },
          insight,
        )
      ).status,
    ).toBe(200);
    expect((await accept(2)).status).toBe(409);
    expect((await accept(3)).status).toBe(200);
    const keys = await client.query(
      "SELECT key FROM intelligence_mutation_receipts WHERE operation='insight.create'",
    );
    expect(keys.rows).toEqual([{ key }]);
  } finally {
    await client.close();
  }
}, 60000);

it("keeps enriched customer details on an older editor's replacement, until explicitly cleared", async () => {
  const { client, workspace, mutate } = await manualWorkspace();
  try {
    const source = await mutate("evidence", workspace, "POST", {
      kind: "manual_customer",
      sourceClass: "manual_review",
      excerpt: "Owner supplied review",
      ...bounds,
    });
    expect(source.status).toBe(201);
    const observation = (await source.json()).data;
    const evidenceId = observation.id;
    const sources = [{ evidenceId, revision: 1 }];
    const shared = { title: "Owner impression", body: "Interpreted", sources };
    const details = { ...bounds, method: "Collected by owner", sampleCount: 4 };
    const draft = await mutate("insights", workspace, "POST", {
      ...shared,
      kind: "customer",
      ...details,
    });
    expect(draft.status).toBe(201);
    const idea = (await draft.json()).data;
    const edit = {
      ...shared,
      action: "edit",
      expectedVersion: 1,
      title: "Revised claim",
    };
    const changed = await mutate("insights", workspace, "PATCH", edit, idea.id);
    const corrected = await mutate(
      "evidence",
      workspace,
      "PATCH",
      { excerpt: "Corrected excerpt", expectedVersion: 1 },
      evidenceId,
    );
    expect([changed.status, corrected.status]).toEqual([200, 200]);
    expect
      .soft((await changed.json()).data)
      .toMatchObject({ ...details, version: 2 });
    expect
      .soft((await corrected.json()).data)
      .toMatchObject({ ...bounds, revision: 2 });
    const clear = { windowStart: null, windowEnd: null, limitations: null };
    const current = await mutate(
      "insights",
      workspace,
      "PATCH",
      {
        ...edit,
        expectedVersion: 2,
        sources: [{ evidenceId, revision: 2 }],
        ...clear,
        method: null,
        sampleCount: null,
      },
      idea.id,
    );
    expect(current.status).toBe(200);
    expect((await current.json()).data).toMatchObject({
      ...clear,
      method: null,
      sampleCount: null,
    });
    const next = await mutate(
      "evidence",
      workspace,
      "PATCH",
      { excerpt: "Without a sampled period", ...clear, expectedVersion: 2 },
      evidenceId,
    );
    expect((await next.json()).data).toMatchObject({ ...clear, revision: 3 });
  } finally {
    await client.close();
  }
}, 60000);

it("rejects unsupported control characters and year zero before storage and preserves ordinary lines", async () => {
  const { client, workspace, mutate } = await manualWorkspace();
  try {
    const observation = {
      ...bounds,
      kind: "trend_source",
      sourceClass: "manual_observation",
      excerpt: "One\tday\nAnother day",
    };
    for (const invalid of [
      { limitations: "Private\u0000detail" },
      { limitations: "Private\u0001detail" },
      { excerpt: "\u000bUnsafe" },
      { referenceUrl: "https://example.test/\u0001" },
      { excerpt: "Private\u0084detail" },
      { observedAt: "0000-01-01T00:00:00Z" },
    ]) {
      const response = await mutate("evidence", workspace, "POST", {
        ...observation,
        ...invalid,
      });
      expect.soft(response.status).toBe(400);
    }
    expect(
      (
        await client.query(
          "SELECT count(*)::int n FROM intelligence_mutation_receipts",
        )
      ).rows,
    ).toEqual([{ n: 0 }]);
    const source = await mutate("evidence", workspace, "POST", observation);
    expect(source.status).toBe(201);
    const saved = (await source.json()).data;
    expect(saved.excerpt).toBe(observation.excerpt);
    const idea = {
      ...bounds,
      kind: "trend",
      title: "An idea",
      body: "Limited to\r\nthis sample",
      sources: [{ evidenceId: saved.id, revision: 1 }],
    };
    for (const field of ["title", "body", "method", "limitations"]) {
      const response = await mutate("insights", workspace, "POST", {
        ...idea,
        [field]: "Unusable\u0000text",
      });
      expect(response.status).toBe(400);
    }
    expect((await mutate("insights", workspace, "POST", idea)).status).toBe(
      201,
    );
  } finally {
    await client.close();
  }
}, 60000);

it.each(["remove", "expire"])(
  "scrubs all receipts of an insight that switched sources on %s and preserves unrelated commands",
  async (mode) => {
    const { client, repo, db, workspace, mutate, evidence } =
      await manualWorkspace();
    try {
      const previous = await evidence(workspace),
        next = await evidence(workspace);
      const idea = {
        kind: "trend",
        ...bounds,
        title: "Owner hypothesis",
        body: "Interpretation",
        sources: [{ evidenceId: previous.id, revision: 1 }],
      };
      const unaffected = await mutate("insights", workspace, "POST", idea);
      const otherId = (await unaffected.json()).data.id;
      const [createKey, editKey, acceptKey, archiveKey] = [
        randomUUID(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      const create = () =>
        mutate("insights", workspace, "POST", idea, undefined, createKey);
      const first = await create();
      expect(first.status).toBe(201);
      const id = (await first.json()).data.id;
      const edit = () =>
        mutate(
          "insights",
          workspace,
          "PATCH",
          {
            action: "edit",
            expectedVersion: 1,
            ...bounds,
            title: idea.title,
            body: idea.body,
            sources: [{ evidenceId: next.id, revision: 1 }],
          },
          id,
          editKey,
        );
      const accept = () =>
        mutate(
          "insights",
          workspace,
          "PATCH",
          { action: "accept", expectedVersion: 2 },
          id,
          acceptKey,
        );
      const archive = () =>
        mutate(
          "insights",
          workspace,
          "PATCH",
          { action: "archive", expectedVersion: 3 },
          id,
          archiveKey,
        );
      for (const run of [edit, accept, archive])
        expect((await run()).status).toBe(200);
      const receipts = async () =>
        (
          await client.query<{
            key: string;
            state: string;
            result: { id: string } | null;
            input_digest: string | null;
          }>(
            "SELECT key,state,result,input_digest FROM intelligence_mutation_receipts WHERE workspace_id=$1 AND operation LIKE 'insight.%' ORDER BY key",
            [workspace],
          )
        ).rows;
      const safe = (await receipts()).find((row) => row.result?.id === otherId);
      expect(safe).toBeDefined();
      if (mode === "remove") {
        expect(
          (
            await mutate(
              "evidence",
              workspace,
              "DELETE",
              { expectedVersion: 1 },
              next.id,
            )
          ).status,
        ).toBe(200);
      } else {
        await client.query(
          "UPDATE intelligence_evidence_revisions SET captured_at=now()-interval '366 days' WHERE evidence_id=$1",
          [next.id],
        );
        expect(
          await db.transaction((tx) =>
            repo.expireRetainedContent(tx as unknown as AppTxExecutor, {
              shouldContinue: () => true,
              onExpired: async () => {},
            }),
          ),
        ).toEqual({ evidenceExpired: 1, insightsExpired: 0 });
      }
      const after = await receipts();
      expect(after).toHaveLength(5);
      expect(after).toContainEqual(safe);
      for (const key of [createKey, editKey, acceptKey, archiveKey])
        expect.soft(after).toContainEqual({
          key,
          state: "scrubbed",
          result: null,
          input_digest: null,
        });
      for (const run of [create, edit, accept, archive]) {
        const replay = await run();
        expect.soft(replay.status).toBe(409);
        expect
          .soft((await replay.json()).error?.fields?.receipt)
          .toBe("redacted");
      }
    } finally {
      await client.close();
    }
  },
  60000,
);

it("withholds due evidence and derived insight content in reads and exact receipt replay without purging", async () => {
  const f = await manualWorkspace();
  try {
    const sourceBody = {
      excerpt: "Private expired original",
      referenceUrl: "https://example.test/private-expired",
    };
    const sourceKey = randomUUID();
    const created = await f.mutate(
      "evidence",
      f.workspace,
      "POST",
      sourceBody,
      undefined,
      sourceKey,
    );
    const sourceId = (await created.json()).data.id as string;
    const insightBody = {
      kind: "customer",
      title: "Private expired title",
      body: "Private expired interpretation",
      sources: [{ evidenceId: sourceId, revision: 1 }],
    };
    const insightKey = randomUUID();
    const insight = await f.mutate(
      "insights",
      f.workspace,
      "POST",
      insightBody,
      undefined,
      insightKey,
    );
    const insightId = (await insight.json()).data.id as string;
    await f.client.query(
      "UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE workspace_id=$1 AND evidence_id=$2",
      [f.workspace, sourceId],
    );
    const get = async (
      route: "evidence" | "insights",
      id?: string,
      query = "",
    ) => {
      const request = new Request(`https://local.test/${route}${query}`);
      const response =
        route === "evidence"
          ? await f.handlers.evidence(request, f.workspace, id)
          : await f.handlers.insights(request, f.workspace, id);
      expect(response.status).toBe(200);
      return (await response.json()).data;
    };
    // A historical receipt can contain old content. Its exact replay must
    // resolve only through the current safe projection, never that old result.
    await f.client.query(
      "UPDATE intelligence_mutation_receipts SET result=result || $1::jsonb WHERE workspace_id=$2 AND key=$3",
      [
        JSON.stringify({ oldSensitiveResult: insightBody.body }),
        f.workspace,
        insightKey,
      ],
    );
    const head = await get("evidence", sourceId);
    expect(head).toMatchObject({
      id: sourceId,
      current_revision: 1,
      version: 1,
      expired: true,
    });
    const due = await get("insights", insightId);
    expect(due).toMatchObject({
      id: insightId,
      status: "draft",
      version: 1,
      expired: true,
    });
    const reads = [
      head,
      due,
      await get("evidence"),
      await get("evidence", undefined, "?view=manual&limit=1"),
      await get("insights"),
      (
        await (
          await f.mutate(
            "evidence",
            f.workspace,
            "POST",
            sourceBody,
            undefined,
            sourceKey,
          )
        ).json()
      ).data,
      (
        await (
          await f.mutate(
            "insights",
            f.workspace,
            "POST",
            insightBody,
            undefined,
            insightKey,
          )
        ).json()
      ).data,
    ];
    for (const value of reads) {
      const text = JSON.stringify(value);
      for (const secret of [
        sourceBody.excerpt,
        sourceBody.referenceUrl,
        insightBody.title,
        insightBody.body,
      ])
        expect(text).not.toContain(secret);
    }
    expect(
      (
        await f.client.query(
          "SELECT redacted_at FROM intelligence_evidence WHERE id=$1",
          [sourceId],
        )
      ).rows,
    ).toEqual([{ redacted_at: null }]);
    expect(
      (
        await f.mutate(
          "insights",
          f.workspace,
          "PATCH",
          { action: "archive", expectedVersion: 1 },
          insightId,
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await f.mutate(
          "evidence",
          f.workspace,
          "DELETE",
          { expectedVersion: 2 },
          sourceId,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await f.mutate(
          "evidence",
          f.workspace,
          "DELETE",
          { expectedVersion: 1 },
          sourceId,
        )
      ).status,
    ).toBe(200);
  } finally {
    await f.client.close();
  }
});

it("refuses expired exact citations and own insight lifetime without changing commands or receipts", async () => {
  const f = await manualWorkspace();
  try {
    const old = await f.evidence(f.workspace),
      fresh = await f.evidence(f.workspace),
      foreign = await f.evidence(f.foreignWorkspace);
    const body = {
      kind: "customer",
      title: "Claim",
      body: "Interpretation",
      sources: [{ evidenceId: old.id, revision: 1 }],
    };
    const created = await f.mutate("insights", f.workspace, "POST", body);
    const id = (await created.json()).data.id as string;
    expect(
      (
        await f.mutate(
          "evidence",
          f.workspace,
          "PATCH",
          { expectedVersion: 1, excerpt: "Fresh current revision" },
          old.id,
        )
      ).status,
    ).toBe(200);
    await f.client.query(
      "UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE evidence_id=$1 AND revision=1",
      [old.id],
    );
    const before = await f.client.query(
      "SELECT * FROM intelligence_mutation_receipts ORDER BY operation,key",
    );
    const dueSource = await f.mutate("insights", f.workspace, "POST", {
      ...body,
      sources: [{ evidenceId: old.id, revision: 2 }],
    });
    expect(dueSource.status).toBe(409);
    expect((await dueSource.json()).error.fields).toEqual({
      content: "expired",
    });
    for (const evidenceId of [foreign.id, randomUUID()]) {
      const unknown = await f.mutate("insights", f.workspace, "POST", {
        ...body,
        sources: [{ evidenceId, revision: 1 }],
      });
      expect(unknown.status).toBe(409);
      expect((await unknown.json()).error).not.toHaveProperty("fields");
    }
    expect(
      (
        await f.mutate(
          "insights",
          f.workspace,
          "PATCH",
          {
            action: "edit",
            expectedVersion: 1,
            title: body.title,
            body: body.body,
            sources: [{ evidenceId: fresh.id, revision: 1 }],
          },
          id,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await f.mutate(
          "insights",
          f.workspace,
          "PATCH",
          { action: "accept", expectedVersion: 1 },
          id,
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await f.mutate(
          "evidence",
          f.workspace,
          "PATCH",
          { expectedVersion: 2, excerpt: "Renewal" },
          old.id,
        )
      ).status,
    ).toBe(409);
    expect(
      await f.client.query(
        "SELECT * FROM intelligence_mutation_receipts ORDER BY operation,key",
      ),
    ).toEqual(before);
    const healthyBody = {
      ...body,
      sources: [{ evidenceId: fresh.id, revision: 1 }],
    };
    const own = await f.mutate("insights", f.workspace, "POST", healthyBody);
    const ownId = (await own.json()).data.id as string;
    await f.client.query(
      "UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE id=$1",
      [ownId],
    );
    expect(
      (
        await f.mutate(
          "insights",
          f.workspace,
          "PATCH",
          { action: "accept", expectedVersion: 1 },
          ownId,
        )
      ).status,
    ).toBe(409);
    const control = await f.mutate(
      "insights",
      f.workspace,
      "POST",
      healthyBody,
    );
    const controlId = (await control.json()).data.id as string;
    expect(
      (
        await f.mutate(
          "insights",
          f.workspace,
          "PATCH",
          { action: "accept", expectedVersion: 1 },
          controlId,
        )
      ).status,
    ).toBe(200);
  } finally {
    await f.client.close();
  }
});

it("uses the database exact365-day microsecond boundary for visibility independently of purge", async () => {
  const f = await manualWorkspace();
  try {
    const source = await f.evidence(f.workspace);
    const created = await f.mutate("insights", f.workspace, "POST", {
      kind: "customer",
      title: "Bounded",
      body: "Claim",
      sources: [{ evidenceId: source.id, revision: 1 }],
    });
    const insightId = (await created.json()).data.id as string;
    await f.db.transaction(async (raw) => {
      const tx = raw as unknown as AppTxExecutor;
      await tx.execute(
        sql`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days'+interval '1 microsecond' WHERE evidence_id=${source.id}::uuid`,
      );
      expect(
        await f.repo.getEvidence(tx, f.workspace, source.id),
      ).not.toHaveProperty("expired", true);
      await tx.execute(
        sql`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days' WHERE evidence_id=${source.id}::uuid`,
      );
      expect(
        await f.repo.getEvidence(tx, f.workspace, source.id),
      ).toMatchObject({ id: source.id, expired: true });
      await tx.execute(
        sql`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days'-interval '1 microsecond' WHERE evidence_id=${source.id}::uuid`,
      );
      expect(
        await f.repo.getEvidence(tx, f.workspace, source.id),
      ).toMatchObject({ id: source.id, expired: true });
      await tx.execute(
        sql`UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP WHERE evidence_id=${source.id}::uuid`,
      );
      await tx.execute(
        sql`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days'+interval '1 microsecond' WHERE id=${insightId}::uuid`,
      );
      expect(
        await f.repo.getInsight(tx, f.workspace, insightId),
      ).not.toHaveProperty("expired", true);
      await tx.execute(
        sql`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days' WHERE id=${insightId}::uuid`,
      );
      expect(await f.repo.getInsight(tx, f.workspace, insightId)).toMatchObject(
        { id: insightId, expired: true },
      );
      await tx.execute(
        sql`UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days'-interval '1 microsecond' WHERE id=${insightId}::uuid`,
      );
      expect(await f.repo.getInsight(tx, f.workspace, insightId)).toMatchObject(
        { id: insightId, expired: true },
      );
    });
  } finally {
    await f.client.close();
  }
});

it("rechecks actual opportunity producer lifetimes without creating or activating a sharing link", async () => {
  const f = await manualWorkspace();
  try {
    const source = await f.evidence(f.workspace),
      audienceId = randomUUID();
    const created = await f.mutate("insights", f.workspace, "POST", {
      kind: "customer",
      title: "Current interpretation",
      body: "Owner claim",
      sources: [{ evidenceId: source.id, revision: 1 }],
    });
    const insightId = (await created.json()).data.id as string;
    expect(
      (
        await f.mutate(
          "insights",
          f.workspace,
          "PATCH",
          { action: "accept", expectedVersion: 1 },
          insightId,
        )
      ).status,
    ).toBe(200);
    await f.client.query(
      "INSERT INTO intelligence_audiences(workspace_id,id,name,normalized_name,description,position) VALUES($1,$2,'Current audience','current audience','',0)",
      [f.workspace, audienceId],
    );
    const repository = createOpportunityRepository(f.repo),
      input = {
        insightId,
        audienceId,
        expectedInsightVersion: 2,
        expectedAudienceVersion: 1,
      };
    const resolve = () =>
      f.db.transaction((raw) =>
        repository.resolveProducers(
          raw as unknown as AppTxExecutor,
          f.workspace,
          input,
        ),
      );
    expect(await resolve()).toMatchObject({
      insightId,
      audienceId,
      sources: [{ evidenceId: source.id, revision: 1 }],
    });
    await f.client.query(
      "UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE evidence_id=$1",
      [source.id],
    );
    await expect(resolve()).rejects.toMatchObject({
      reason: "insight_sources_not_current",
    });
    await f.client.query(
      "UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP WHERE evidence_id=$1",
      [source.id],
    );
    await f.client.query(
      "UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE id=$1",
      [insightId],
    );
    await expect(resolve()).rejects.toMatchObject({
      reason: "insight_not_current_customer",
    });
    expect(
      (
        await f.client.query(
          "SELECT * FROM intelligence_audience_opportunities",
        )
      ).rows,
    ).toEqual([]);
  } finally {
    await f.client.close();
  }
});

it.each(["customer", "trend"] as const)(
  "filters %s history before105 newer opposite-kind rows and preserves exact safe continuation",
  async (kind) => {
    const f = await manualWorkspace();
    try {
      const source = await f.evidence(f.workspace);
      const body = {
        kind,
        title: "Retained older interpretation",
        body: "Private historical content",
        sources: [{ evidenceId: source.id, revision: 1 }],
        windowStart: "2026-01-01T00:00:00.000Z",
        windowEnd: "2026-01-03T00:00:00.000Z",
        limitations: "Bounded owner observations",
      };
      const old = await f.mutate("insights", f.workspace, "POST", body),
        recent = await f.mutate("insights", f.workspace, "POST", {
          ...body,
          title: "Recent matching interpretation",
        });
      expect(old.status).toBe(201);
      expect(recent.status).toBe(201);
      const oldId = (await old.json()).data.id as string,
        recentId = (await recent.json()).data.id as string;
      await f.client.query(
        "UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '1 second'+CASE WHEN id=$2::uuid THEN interval '2 microseconds' ELSE interval '1 microsecond' END WHERE workspace_id=$1 AND id IN ($2::uuid,$3::uuid)",
        [f.workspace, recentId, oldId],
      );
      await f.client.query(
        "INSERT INTO intelligence_insights(workspace_id,kind,title,body,derivation,status,window_start,window_end,limitations) SELECT $1,$2,'Synthetic unrelated interpretation','Controlled history fixture','manual','draft','2026-01-01','2026-01-03','Bounded fixture' FROM generate_series(1,105)",
        [f.workspace, kind === "customer" ? "trend" : "customer"],
      );
      const read = async (query: string) => {
        const response = await f.handlers.insights(
          new Request(`https://local.test/insights${query}`),
          f.workspace,
        );
        expect(response.status).toBe(200);
        return (await response.json()).data;
      };
      expect(await read("")).toHaveLength(100);
      const first = await read(`?view=${kind}&limit=1`);
      expect(first.items.map((item: { id: string }) => item.id)).toEqual([
        recentId,
      ]);
      expect(first.items[0]).not.toHaveProperty("cursorTime");
      const second = await read(
        `?view=${kind}&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`,
      );
      expect(second.items.map((item: { id: string }) => item.id)).toEqual([
        oldId,
      ]);
      expect(second.nextCursor).toBeNull();
      await f.client.query(
        "UPDATE intelligence_insights SET created_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE id=$1",
        [oldId],
      );
      const due = await read(
        `?view=${kind}&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`,
      );
      expect(due.items[0]).toMatchObject({ id: oldId, expired: true });
      expect(JSON.stringify(due)).not.toContain(body.body);
      const key = randomUUID(),
        archive = { action: "archive", expectedVersion: 1 };
      expect(
        (await f.mutate("insights", f.workspace, "PATCH", archive, oldId, key))
          .status,
      ).toBe(200);
      expect(
        (await f.mutate("insights", f.workspace, "PATCH", archive, oldId, key))
          .status,
      ).toBe(200);
      expect(
        (
          await read(
            `?view=${kind}&limit=1&cursor=${encodeURIComponent(first.nextCursor)}`,
          )
        ).items,
      ).toEqual([]);
    } finally {
      await f.client.close();
    }
  },
);

it.each(["ordinary", "stored-private-archive", "stored-private-redact"])(
  "preserves safe removal and archive receipt replay %s",
  async (state) => {
    const f = await manualWorkspace();
    try {
      const src = await f.evidence(f.workspace);
      const body = {
        kind: "customer",
        title: "Prior sensitive title",
        body: "Prior sensitive insight",
        sources: [{ evidenceId: src.id, revision: 1 }],
      };
      const create = await f.mutate("insights", f.workspace, "POST", body);
      expect(create.status, await create.clone().text()).toBe(201);
      const id = (await create.json()).data.id;
      await f.client.query(
        "UPDATE intelligence_evidence_revisions SET captured_at=CURRENT_TIMESTAMP-interval '365 days 1 second' WHERE workspace_id=$1 AND evidence_id=$2",
        [f.workspace, src.id],
      );
      const archiveKey = randomUUID(),
        deleteKey = randomUUID();
      const archive = () =>
        f.mutate(
          "insights",
          f.workspace,
          "PATCH",
          { action: "archive", expectedVersion: 1 },
          id,
          archiveKey,
        );
      const redact = () =>
        f.mutate(
          "evidence",
          f.workspace,
          "DELETE",
          { expectedVersion: 1 },
          src.id,
          deleteKey,
        );
      const append = async (key: string) =>
        f.client.query(
          "UPDATE intelligence_mutation_receipts SET result=result || $1::jsonb WHERE workspace_id=$2 AND key=$3",
          [JSON.stringify({ oldSensitiveResult: body.body }), f.workspace, key],
        );
      const once = await archive();
      expect(once.status, await once.clone().text()).toBe(200);
      if (state === "stored-private-archive") await append(archiveKey);
      const replay = await archive();
      expect(replay.status, await replay.clone().text()).toBe(200);
      const archiveText = await replay.text();
      const deleted = await redact();
      expect(deleted.status, await deleted.clone().text()).toBe(200);
      if (state === "stored-private-redact") await append(deleteKey);
      const again = await redact();
      expect(again.status, await again.clone().text()).toBe(200);
      const deleteText = await again.text();
      expect(archiveText).not.toContain(body.body);
      expect(deleteText).not.toContain(body.body);
      expect(JSON.parse(archiveText).data).toEqual({
        id,
        version: 2,
        outcome: "archived",
      });
      expect(JSON.parse(deleteText).data).toEqual({
        id: src.id,
        version: 2,
        outcome: "archived",
        redacted: true,
        localComplete: true,
        pendingDestinations: expect.any(Array),
      });
    } finally {
      await f.client.close();
    }
  },
  60000,
);
