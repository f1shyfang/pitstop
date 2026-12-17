import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PATCH as accept } from "@/app/api/workspaces/[workspaceId]/performance/decisions/[id]/route";
import {
  POST as propose,
  GET as readDecisions,
} from "@/app/api/workspaces/[workspaceId]/performance/decisions/route";
import {
  POST as calculate,
  GET as readLearnings,
} from "@/app/api/workspaces/[workspaceId]/performance/learnings/route";
import type { AppTx } from "@/lib/db";
import { performancePlanningHandoff } from "../infrastructure/planning-adapter";

const boundary = vi.hoisted(() => ({
  transaction: vi.fn(),
  entitlement: vi.fn(),
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => ({
    userId: "10000000-0000-4000-8000-000000000001",
  }),
}));
vi.mock("@/lib/auth/workspace", () => ({
  withWorkspaceMutation: boundary.transaction,
}));
vi.mock("../infrastructure/billing-entitlement", () => ({
  performanceBillingEntitlement: boundary.entitlement,
}));
vi.mock("../infrastructure/metrics-runtime", () => ({
  createDefaultMetricsRuntime: () => ({
    store: {
      validCurrentSourceIds: async (_context: unknown, ids: string[]) => ids,
    },
  }),
}));

// Mounted production routes/repository SQL against canonical Performance and
// Planning tables. Identity, source readiness and Planning handoff are controlled
// boundaries; this is not live authentication/provider/capacity integration.
let client: PGlite;
let workspace: string;
let source: string;
const from = new Date("2026-12-15T00:00:00Z");
const to = new Date("2026-12-16T00:00:00Z");
const hash = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const ctx = () => ({ params: Promise.resolve({ workspaceId: workspace }) });
function request(kind: string, body: unknown, method = "POST") {
  return new Request(
    `https://slowlane.invalid/api/workspaces/${workspace}/performance/${kind}`,
    {
      method,
      headers: {
        origin: "https://slowlane.invalid",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    },
  );
}
beforeEach(async () => {
  vi.stubEnv("APP_ORIGIN", "https://slowlane.invalid");
  client = new PGlite();
  for (const name of ["0009_performance.sql", "0005_planning.sql"])
    await client.exec(
      (
        await readFile(
          new URL(`../../../../drizzle/${name}`, import.meta.url),
          "utf8",
        )
      ).replace("CREATE EXTENSION IF NOT EXISTS pgcrypto;", ""),
    );
  const identity = await readFile(
    new URL(
      "../../../../drizzle/0002_identity_foundation.sql",
      import.meta.url,
    ),
    "utf8",
  );
  await client.exec(
    identity.slice(0, identity.indexOf("--> statement-breakpoint")),
  );
  await client.exec(
    "CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, version integer NOT NULL)",
  );
  workspace = randomUUID();
  source = randomUUID();
  await client.query("INSERT INTO identity_workspaces VALUES($1,1)", [
    workspace,
  ]);
  await client.query(
    "INSERT INTO performance_sources(id,workspace_id,source_key,provider,state) VALUES($1,$2,'test-source','youtube','active')",
    [source, workspace],
  );
  const db = drizzle(client);
  boundary.transaction.mockImplementation(
    async (_actor, id, _required, run) => {
      expect(id).toBe(workspace);
      return db.transaction((tx) =>
        run(
          new Proxy(tx, {
            get(target, property, receiver) {
              if (property === "execute")
                return async (statement: Parameters<AppTx["execute"]>[0]) =>
                  (await target.execute(statement)).rows;
              return Reflect.get(target, property, receiver);
            },
          }) as unknown as AppTx,
          {
            workspaceId: workspace,
            role: "owner",
            actor: { userId: "10000000-0000-4000-8000-000000000001" },
          },
        ),
      );
    },
  );
  boundary.entitlement.mockResolvedValue({
    decision: "allowed",
    policyVersion: "controlled",
  });
  vi.spyOn(
    performancePlanningHandoff,
    "acceptRecommendation",
  ).mockImplementation(async () => {
    throw Error("Unexpected Planning handoff");
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await client?.close();
});
async function seed(
  candidates: {
    id: string;
    impressions: string;
    likes: string;
    comments?: string | null;
    definition?: string;
  }[],
) {
  for (const candidate of candidates) {
    const dimensions = { campaignId: candidate.id };
    for (const [metric, value] of Object.entries({
      impressions: candidate.impressions,
      likes: candidate.likes,
      ...(candidate.comments === undefined
        ? {}
        : { comments: candidate.comments }),
    })) {
      const id = randomUUID(),
        definition = candidate.definition ?? "comparable-v1",
        logical = `${candidate.id}-${metric}-${definition}`;
      await client.query(
        "INSERT INTO performance_metric_revisions(id,workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,value,dimensions,provider_as_of) VALUES($1,$2,$3,$4,'r1',1,$5,$6,$7,$8,$9,'interval',$10,$11,$9)",
        [
          id,
          workspace,
          source,
          logical,
          "a".repeat(64),
          metric,
          definition,
          from.toISOString(),
          to.toISOString(),
          value,
          JSON.stringify(dimensions),
        ],
      );
      await client.query(
        "INSERT INTO performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order) VALUES($1,$2,$3,$4,1)",
        [workspace, source, logical, id],
      );
      await client.query(
        "INSERT INTO performance_coverage_segments(workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete,baseline_available) VALUES($1,$2,$3,$4,$5,$6,$7,1,now(),true,true)",
        [
          workspace,
          source,
          metric,
          definition,
          hash(dimensions),
          from.toISOString(),
          to.toISOString(),
        ],
      );
    }
  }
}
async function learning() {
  const response = await calculate(
    request("learnings", {
      from: from.toISOString(),
      to: to.toISOString(),
      platform: "youtube",
      dimension: "campaignId",
    }),
    ctx(),
  );
  const body = await response.json();
  expect(response.status, JSON.stringify(body)).toBe(200);
  return body.data;
}
async function noHandoff(expectedAuditCount = 0) {
  expect(
    performancePlanningHandoff.acceptRecommendation,
  ).not.toHaveBeenCalled();
  for (const table of [
    "planning_campaigns",
    "planning_recommendation_receipts",
    "performance_handoff_outbox",
    "identity_audit_events",
  ])
    expect(
      (await client.query(`SELECT count(*)::int AS count FROM ${table}`)).rows,
    ).toEqual([
      { count: table === "identity_audit_events" ? expectedAuditCount : 0 },
    ]);
}
it("persists equal rational top rates as insufficient and cannot propose a decision", async () => {
  await seed([
    { id: "a", impressions: "1000", likes: "20", comments: "0" },
    { id: "b", impressions: "2000", likes: "40", comments: "0" },
  ]);
  const saved = await learning();
  expect(saved.status).toBe("insufficient");
  expect(saved.query.winner).toBeNull();
  expect(saved.numerator).toBeNull();
  const response = await propose(
    request("decisions", { learningId: saved.id }),
    ctx(),
  );
  expect(response.status).toBe(404);
  expect(
    (
      await client.query(
        "SELECT status FROM performance_learnings WHERE id=$1",
        [saved.id],
      )
    ).rows,
  ).toEqual([{ status: "insufficient" }]);
  await noHandoff();
});
it("rejects acceptance of a previously persisted ready tie and preserves its proposed decision", async () => {
  await seed([
    { id: "a", impressions: "1000", likes: "20", comments: "0" },
    { id: "b", impressions: "2000", likes: "40", comments: "0" },
  ]);
  const saved = await learning();
  await client.query(
    "UPDATE performance_learnings SET status='ready',canonical_query=jsonb_set(canonical_query,'{winner}','\"a\"') WHERE id=$1",
    [saved.id],
  );
  expect(
    (await propose(request("decisions", { learningId: saved.id }), ctx()))
      .status,
  ).toBe(409);
  const decision = randomUUID();
  await client.query(
    "INSERT INTO performance_decisions(id,workspace_id,learning_id,actor_id) VALUES($1,$2,$3,'legacy-owner')",
    [decision, workspace, saved.id],
  );
  const response = await accept(
    request(
      `decisions/${decision}`,
      { state: "accepted", expectedVersion: 1 },
      "PATCH",
    ),
    { params: Promise.resolve({ workspaceId: workspace, id: decision }) },
  );
  expect(response.status).toBe(409);
  expect(
    (
      await client.query(
        "SELECT state,version FROM performance_decisions WHERE id=$1",
        [decision],
      )
    ).rows,
  ).toEqual([{ state: "proposed", version: 1 }]);
  await noHandoff();
});
it.each([
  { name: "distinct", counts: ["30", "20"], expected: "a" },
  { name: "lower-ranked tie", counts: ["30", "20", "20"], expected: "a" },
])("preserves a unique top above $name", async ({ counts, expected }) => {
  await seed(
    counts.map((likes, index) => ({
      id: String.fromCharCode(97 + index),
      impressions: "1000",
      likes,
      comments: "0",
    })),
  );
  const saved = await learning();
  expect(saved.status).toBe("ready");
  expect(saved.query.winner).toBe(expected);
  expect(
    (await propose(request("decisions", { learningId: saved.id }), ctx()))
      .status,
  ).toBe(200);
  await noHandoff();
});

it.each([
  {
    name: "three candidates with tied leaders",
    rows: [
      { id: "a", impressions: "1000", likes: "40", comments: "0" },
      { id: "b", impressions: "2000", likes: "80", comments: "0" },
      { id: "c", impressions: "1000", likes: "20", comments: "0" },
    ],
    status: "insufficient",
    winner: null,
  },
  {
    name: "exact tie above safe integer precision",
    rows: [
      {
        id: "a",
        impressions: "9007199254740992",
        likes: "4503599627370496",
        comments: "0",
      },
      {
        id: "b",
        impressions: "4503599627370496",
        likes: "2251799813685248",
        comments: "0",
      },
    ],
    status: "insufficient",
    winner: null,
  },
  {
    name: "distinct fractions lost by floating point rounding",
    rows: [
      {
        id: "a",
        impressions: "9007199254740993",
        likes: "4503599627370496",
        comments: "0",
      },
      {
        id: "b",
        impressions: "9007199254740992",
        likes: "4503599627370496",
        comments: "0",
      },
    ],
    status: "ready",
    winner: "b",
  },
  {
    name: "incompatible metric definitions",
    rows: [
      {
        id: "a",
        impressions: "1000",
        likes: "40",
        comments: "0",
        definition: "v1",
      },
      {
        id: "b",
        impressions: "1000",
        likes: "20",
        comments: "0",
        definition: "v2",
      },
    ],
    status: "insufficient",
    winner: null,
  },
  {
    name: "mixed definitions within each otherwise matching candidate",
    rows: [
      {
        id: "a",
        impressions: "1000",
        likes: "40",
        comments: "0",
        definition: "v1",
      },
      {
        id: "a",
        impressions: "1000",
        likes: "40",
        comments: "0",
        definition: "v2",
      },
      {
        id: "b",
        impressions: "1000",
        likes: "20",
        comments: "0",
        definition: "v1",
      },
      {
        id: "b",
        impressions: "1000",
        likes: "20",
        comments: "0",
        definition: "v2",
      },
    ],
    status: "insufficient",
    winner: null,
  },
  {
    name: "missing engagement component",
    rows: [
      { id: "a", impressions: "1000", likes: "40", comments: "0" },
      { id: "b", impressions: "1000", likes: "20" },
    ],
    status: "insufficient",
    winner: null,
  },
])(
  "keeps the approved eligibility for $name",
  async ({ rows, status, winner }) => {
    await seed(rows);
    const saved = await learning();
    expect(saved.status).toBe(status);
    expect(saved.query.winner).toBe(winner);
    const reloaded = await readLearnings(
      new Request(
        `https://slowlane.invalid/api/workspaces/${workspace}/performance/learnings`,
      ),
      ctx(),
    );
    expect(reloaded.status).toBe(200);
    const persisted = (await reloaded.json()).data.find(
      (item: { id: string }) => item.id === saved.id,
    );
    expect(persisted.numerator).toBe(saved.numerator);
    expect(persisted.denominator).toBe(saved.denominator);
    const proposed = await propose(
      request("decisions", { learningId: saved.id }),
      ctx(),
    );
    expect(proposed.status).toBe(status === "ready" ? 200 : 404);
    await noHandoff();
  },
);
it("rejects new proposals from an expired otherwise eligible learning", async () => {
  await seed([
    { id: "a", impressions: "1000", likes: "40", comments: "0" },
    { id: "b", impressions: "1000", likes: "20", comments: "0" },
  ]);
  const saved = await learning();
  await client.query(
    "UPDATE performance_learnings SET computed_at=now()-interval '25 hours' WHERE id=$1",
    [saved.id],
  );
  expect(
    (await propose(request("decisions", { learningId: saved.id }), ctx()))
      .status,
  ).toBe(409);
  await noHandoff();
});
it("retains synchronous atomic receipt handoff for a genuine unique winner", async () => {
  await seed([
    { id: "a", impressions: "1000", likes: "40", comments: "0" },
    { id: "b", impressions: "1000", likes: "20", comments: "0" },
  ]);
  const saved = await learning();
  const proposal = await propose(
    request("decisions", { learningId: saved.id }),
    ctx(),
  );
  const decision = (await proposal.json()).data;
  const campaign = randomUUID(),
    receipt = randomUUID();
  // This controlled port writes real destination rows in the supplied AppTx.
  // It verifies Performance atomic orchestration, not Planning capacity admission.
  vi.mocked(performancePlanningHandoff.acceptRecommendation).mockImplementation(
    async ({ transaction, context, command }) => {
      await transaction.execute(
        sql`INSERT INTO planning_campaigns(id,workspace_id,created_by) VALUES(${campaign},${context.workspaceId},${context.actor.userId})`,
      );
      await transaction.execute(
        sql`INSERT INTO planning_recommendation_receipts(id,workspace_id,request_key,input_hash,recommendation_id,source_version,campaign_id) VALUES(${receipt},${context.workspaceId},${command.requestKey},${"a".repeat(64)},${command.payload.recommendationId},${command.payload.sourceVersion},${campaign})`,
      );
      return { acknowledgmentId: receipt, replayed: false };
    },
  );
  const route = {
    params: Promise.resolve({ workspaceId: workspace, id: decision.id }),
  };
  const accepted = await accept(
    request(
      `decisions/${decision.id}`,
      { state: "accepted", expectedVersion: 1 },
      "PATCH",
    ),
    route,
  );
  expect(accepted.status, JSON.stringify(await accepted.clone().json())).toBe(
    200,
  );
  expect((await accepted.json()).data).toMatchObject({
    state: "handed_off",
    planningCampaignId: campaign,
    acknowledgmentId: receipt,
  });
  expect(
    (
      await accept(
        request(
          `decisions/${decision.id}`,
          { state: "accepted", expectedVersion: 1 },
          "PATCH",
        ),
        route,
      )
    ).status,
  ).toBe(409);
  expect(performancePlanningHandoff.acceptRecommendation).toHaveBeenCalledTimes(
    1,
  );
  await client.query(
    "UPDATE performance_learnings SET computed_at=now()-interval '25 hours' WHERE id=$1",
    [saved.id],
  );
  const historical = await readDecisions(
    new Request(
      `https://slowlane.invalid/api/workspaces/${workspace}/performance/decisions`,
    ),
    ctx(),
  );
  expect(historical.status).toBe(200);
  expect(
    (await historical.json()).data.find(
      (row: { id: string }) => row.id === decision.id,
    ),
  ).toMatchObject({
    state: "handed_off",
    learning_status: "stale",
    planningCampaignId: campaign,
  });

  for (const table of [
    "planning_campaigns",
    "planning_recommendation_receipts",
    "performance_handoff_outbox",
    "identity_audit_events",
  ])
    expect(
      (await client.query(`SELECT count(*)::int AS count FROM ${table}`)).rows,
    ).toEqual([{ count: 1 }]);
});

it("projects old persisted ready ties without advertising a proposal or acceptance and permits dismissal", async () => {
  await seed([
    { id: "a", impressions: "1000", likes: "20", comments: "0" },
    { id: "b", impressions: "2000", likes: "40", comments: "0" },
  ]);
  const saved = await learning();
  await client.query(
    "UPDATE performance_learnings SET status='ready',canonical_query=jsonb_set(canonical_query,'{winner}','\"a\"') WHERE id=$1",
    [saved.id],
  );
  const decision = randomUUID();
  await client.query(
    "INSERT INTO performance_decisions(id,workspace_id,learning_id,actor_id) VALUES($1,$2,$3,'legacy-owner')",
    [decision, workspace, saved.id],
  );
  const before = (
    await client.query("SELECT * FROM performance_learnings ORDER BY id")
  ).rows;
  const response = await readLearnings(
    new Request(
      `https://slowlane.invalid/api/workspaces/${workspace}/performance/learnings`,
    ),
    ctx(),
  );
  expect(response.status).toBe(200);
  expect(
    (await response.json()).data.find(
      (row: { id: string }) => row.id === saved.id,
    ).status,
  ).toBe("insufficient");
  const listed = await readDecisions(
    new Request(
      `https://slowlane.invalid/api/workspaces/${workspace}/performance/decisions`,
    ),
    ctx(),
  );
  expect(listed.status).toBe(200);
  expect(
    (await listed.json()).data.find(
      (row: { id: string }) => row.id === decision,
    ),
  ).toMatchObject({ state: "proposed", learning_status: "insufficient" });
  expect(
    (await client.query("SELECT * FROM performance_learnings ORDER BY id"))
      .rows,
  ).toEqual(before);
  expect(
    (
      await client.query(
        "SELECT state,version FROM performance_decisions WHERE id=$1",
        [decision],
      )
    ).rows,
  ).toEqual([{ state: "proposed", version: 1 }]);
  const dismissed = await accept(
    request(
      `decisions/${decision}`,
      { state: "dismissed", expectedVersion: 1 },
      "PATCH",
    ),
    { params: Promise.resolve({ workspaceId: workspace, id: decision }) },
  );
  expect(dismissed.status).toBe(200);
  expect((await dismissed.json()).data.state).toBe("dismissed");
  await noHandoff(1);
});

it("keeps an expired proposed decision dismissible through its read projection", async () => {
  await seed([
    { id: "a", impressions: "1000", likes: "30", comments: "0" },
    { id: "b", impressions: "1000", likes: "20", comments: "0" },
  ]);
  const saved = await learning();
  const proposed = await propose(
    request("decisions", { learningId: saved.id }),
    ctx(),
  );
  const decision = (await proposed.json()).data;
  await client.query(
    "UPDATE performance_learnings SET computed_at=now()-interval '25 hours' WHERE id=$1",
    [saved.id],
  );
  const listed = await readDecisions(
    new Request(
      `https://slowlane.invalid/api/workspaces/${workspace}/performance/decisions`,
    ),
    ctx(),
  );
  expect(listed.status).toBe(200);
  expect(
    (await listed.json()).data.find(
      (row: { id: string }) => row.id === decision.id,
    ),
  ).toMatchObject({ state: "proposed", learning_status: "stale" });
  const dismissed = await accept(
    request(
      `decisions/${decision.id}`,
      { state: "dismissed", expectedVersion: 1 },
      "PATCH",
    ),
    { params: Promise.resolve({ workspaceId: workspace, id: decision.id }) },
  );
  expect(dismissed.status).toBe(200);
  await noHandoff(1);
});

const sampleCohorts = [
  { id: "a", impressions: "1000", likes: "30", comments: "0" },
  { id: "b", impressions: "1000", likes: "20", comments: "0" },
];
async function assertIneligible(
  savedId: string,
  expected: "stale" | "insufficient",
) {
  const decision = randomUUID();
  await client.query(
    "INSERT INTO performance_decisions(id,workspace_id,learning_id,actor_id) VALUES($1,$2,$3,'legacy-owner')",
    [decision, workspace, savedId],
  );
  for (const [name, read] of [
    ["learnings", readLearnings],
    ["decisions", readDecisions],
  ] as const) {
    const response = await read(
      new Request(
        `https://slowlane.invalid/api/workspaces/${workspace}/performance/${name}`,
      ),
      ctx(),
    );
    expect(response.status).toBe(200);
    const [row] = (await response.json()).data;
    expect(row).toMatchObject(
      name === "learnings"
        ? { id: savedId, status: expected }
        : { id: decision, state: "proposed", learning_status: expected },
    );
  }
  expect(
    (await propose(request("decisions", { learningId: savedId }), ctx()))
      .status,
  ).toBe(409);
  const route = {
    params: Promise.resolve({ workspaceId: workspace, id: decision }),
  };
  expect(
    (
      await accept(
        request(
          `decisions/${decision}`,
          { state: "accepted", expectedVersion: 1 },
          "PATCH",
        ),
        route,
      )
    ).status,
  ).toBe(409);
  expect(
    (
      await client.query(
        "SELECT state,version FROM performance_decisions WHERE id=$1",
        [decision],
      )
    ).rows,
  ).toEqual([{ state: "proposed", version: 1 }]);
  expect(
    (
      await accept(
        request(
          `decisions/${decision}`,
          { state: "dismissed", expectedVersion: 1 },
          "PATCH",
        ),
        route,
      )
    ).status,
  ).toBe(200);
  await noHandoff(1);
}

it.each([
  "split sources",
  "split dimensions",
  "short interval",
  "unknown contender",
  "below threshold",
] as const)(
  "rejects incomplete comparisons at computation and on old ready rows for %s",
  async (scenario) => {
    await seed([
      ...sampleCohorts,
      ...(scenario === "unknown contender"
        ? [{ id: "c", impressions: "1000", likes: "100", comments: null }]
        : scenario === "below threshold"
          ? [{ id: "c", impressions: "999", likes: "100", comments: "0" }]
          : []),
    ]);
    if (scenario === "split sources") {
      const second = randomUUID();
      await client.query(
        "INSERT INTO performance_sources(id,workspace_id,source_key,provider,state) VALUES($1,$2,'second-source','youtube','active')",
        [second, workspace],
      );
      await client.query(
        "UPDATE performance_metric_heads SET source_id=$1 WHERE logical_key LIKE 'a-likes-%'",
        [second],
      );
      await client.query(
        "UPDATE performance_metric_revisions SET source_id=$1 WHERE logical_key LIKE 'a-likes-%'",
        [second],
      );
      await client.query(
        "UPDATE performance_coverage_segments SET source_id=$1 WHERE metric='likes' AND dimensions_hash=$2",
        [second, hash({ campaignId: "a" })],
      );
    }
    if (scenario === "split dimensions") {
      const dimensions = { formatId: "other", campaignId: "a" };
      await client.query(
        "UPDATE performance_metric_revisions SET dimensions=$1 WHERE logical_key LIKE 'a-likes-%'",
        [JSON.stringify(dimensions)],
      );
      await client.query(
        "UPDATE performance_coverage_segments SET dimensions_hash=$1 WHERE metric='likes' AND dimensions_hash=$2",
        [hash(dimensions), hash({ campaignId: "a" })],
      );
    }
    if (scenario === "short interval")
      await client.query(
        "UPDATE performance_metric_revisions SET interval_end='2026-12-15T12:00:00Z' WHERE logical_key LIKE 'a-likes-%'",
      );
    const saved = await learning();
    expect(saved.status).toBe("insufficient");
    expect(saved.query.winner).toBeNull();
    await client.query(
      "UPDATE performance_learnings SET status='ready',canonical_query=jsonb_set(canonical_query,'{winner}','\"a\"') WHERE id=$1",
      [saved.id],
    );
    await assertIneligible(saved.id, "insufficient");
  },
);

it.each(["old coverage", "missing coverage", "replaced head"] as const)(
  "rechecks %s on both reads and decisions",
  async (scenario) => {
    await seed(sampleCohorts);
    const saved = await learning();
    expect(saved.status).toBe("ready");
    if (scenario === "old coverage")
      await client.query(
        "UPDATE performance_coverage_segments SET verified_at=now()-interval '25 hours' WHERE metric='likes'",
      );
    if (scenario === "missing coverage")
      await client.query(
        "DELETE FROM performance_coverage_segments WHERE metric='comments'",
      );
    if (scenario === "replaced head")
      await client.query(
        "DELETE FROM performance_metric_heads WHERE logical_key LIKE 'a-likes-%'",
      );
    await assertIneligible(saved.id, "stale");
  },
);
it("can compare contiguous subintervals with matching overall windows", async () => {
  await seed(sampleCohorts);
  const revision = randomUUID();
  await client.query(
    "UPDATE performance_metric_revisions SET interval_end='2026-12-15T12:00:00Z',value=15 WHERE logical_key LIKE 'a-likes-%'",
  );
  await client.query(
    "INSERT INTO performance_metric_revisions(id,workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,value,dimensions,provider_as_of) SELECT $1,workspace_id,source_id,'a-second','r1',1,payload_hash,metric,definition_version,interval_end,$2,observation_kind,value,dimensions,provider_as_of FROM performance_metric_revisions WHERE logical_key LIKE 'a-likes-%'",
    [revision, to.toISOString()],
  );
  await client.query(
    "INSERT INTO performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order) VALUES($1,$2,'a-second',$3,1)",
    [workspace, source, revision],
  );
  const saved = await learning();
  expect(saved).toMatchObject({
    status: "ready",
    query: { winner: "a" },
    numerator: "30",
  });
  expect(
    (await propose(request("decisions", { learningId: saved.id }), ctx()))
      .status,
  ).toBe(200);
});

it("retires an old ready comparison when an additional top contender arrives", async () => {
  await seed(sampleCohorts);
  const saved = await learning();
  expect(saved.status).toBe("ready");
  await seed([{ id: "c", impressions: "1000", likes: "30", comments: "0" }]);
  await assertIneligible(saved.id, "stale");
  expect((await learning()).status).toBe("insufficient");
});

it.each(["left", "right"] as const)(
  "cannot omit a competitor that straddles the %s boundary",
  async (edge) => {
    await seed([
      ...sampleCohorts,
      { id: "c", impressions: "1000", likes: "100", comments: "0" },
    ]);
    const change =
      edge === "left"
        ? "interval_start='2026-12-14T23:00:00Z'"
        : "interval_end='2026-12-16T01:00:00Z'";
    await client.query(
      `UPDATE performance_metric_revisions SET ${change} WHERE logical_key LIKE 'c-%'`,
    );
    await client.query(
      `UPDATE performance_coverage_segments SET ${change} WHERE dimensions_hash=$1`,
      [hash({ campaignId: "c" })],
    );
    const saved = await learning();
    expect(saved).toMatchObject({
      status: "insufficient",
      query: { winner: null },
    });
    await noHandoff();
  },
);
it.each(["source", "other dimension", "both"] as const)(
  "requires equal cohort support across candidates for %s",
  async (difference) => {
    await seed(sampleCohorts);
    if (difference !== "other dimension") {
      const second = randomUUID();
      await client.query(
        "INSERT INTO performance_sources(id,workspace_id,source_key,provider,state) VALUES($1,$2,'second-source','youtube','active')",
        [second, workspace],
      );
      await client.query(
        "UPDATE performance_metric_heads SET source_id=$1 WHERE logical_key LIKE 'b-%'",
        [second],
      );
      await client.query(
        "UPDATE performance_metric_revisions SET source_id=$1 WHERE logical_key LIKE 'b-%'",
        [second],
      );
      await client.query(
        "UPDATE performance_coverage_segments SET source_id=$1 WHERE dimensions_hash=$2",
        [second, hash({ campaignId: "b" })],
      );
    }
    if (difference !== "source") {
      const dimensions = { formatId: "short", campaignId: "b" };
      await client.query(
        "UPDATE performance_metric_revisions SET dimensions=$1 WHERE logical_key LIKE 'b-%'",
        [JSON.stringify(dimensions)],
      );
      await client.query(
        "UPDATE performance_coverage_segments SET dimensions_hash=$1 WHERE dimensions_hash=$2",
        [hash(dimensions), hash({ campaignId: "b" })],
      );
    }
    const saved = await learning();
    expect(saved.status).toBe("insufficient");
    await client.query(
      "UPDATE performance_learnings SET status='ready',canonical_query=jsonb_set(canonical_query,'{winner}','\"a\"') WHERE id=$1",
      [saved.id],
    );
    await assertIneligible(saved.id, "insufficient");
  },
);
it("keeps current evidence eligible when a new head is disjoint from its window", async () => {
  await seed(sampleCohorts);
  const saved = await learning();
  await seed([{ id: "c", impressions: "1000", likes: "30", comments: "0" }]);
  await client.query(
    "UPDATE performance_metric_revisions SET interval_start=interval_end,interval_end=interval_end+interval '1 day' WHERE logical_key LIKE 'c-%'",
  );
  expect(
    (await propose(request("decisions", { learningId: saved.id }), ctx()))
      .status,
  ).toBe(200);
});

it("does not rank a favorable interval subset when another candidate needs cumulative evidence", async () => {
  await seed([
    ...sampleCohorts,
    { id: "c", impressions: "1000", likes: "100", comments: "0" },
  ]);
  await client.query(
    "UPDATE performance_metric_revisions SET observation_kind='cumulative',counter_epoch='epoch1' WHERE logical_key LIKE 'c-%'",
  );
  const saved = await learning();
  expect(saved.status).toBe("insufficient");
  expect(saved.query.comparison.issues).toContain("intervals");
  expect(saved.query.candidates).toContainEqual({
    id: "c",
    impressions: null,
    engagements: null,
    exclusions: ["missing_impressions", "missing_engagements"],
  });
});

it("keeps unknown metrics distinct from measured zero in every recorded comparison", async () => {
  await seed([
    { id: "complete", impressions: "2000", likes: "51", comments: "1" },
    { id: "absent", impressions: "1000", likes: "49" },
    { id: "null", impressions: "1000", likes: "93", comments: null },
    { id: "zero", impressions: "999", likes: "0", comments: "0" },
  ]);
  const saved = await learning();
  expect(saved.status).toBe("insufficient");
  expect(saved.query.candidates).toHaveLength(4);
  expect(saved.query.candidates).toEqual(
    expect.arrayContaining([
      {
        id: "complete",
        impressions: "2000",
        engagements: "52",
        exclusions: [],
      },
      {
        id: "absent",
        impressions: "1000",
        engagements: null,
        exclusions: ["missing_engagements"],
      },
      {
        id: "null",
        impressions: "1000",
        engagements: null,
        exclusions: ["missing_engagements"],
      },
      {
        id: "zero",
        impressions: "999",
        engagements: "0",
        exclusions: ["low_impressions", "low_engagements"],
      },
    ]),
  );
  const read = await readLearnings(
    request("learnings", undefined, "GET"),
    ctx(),
  );
  expect(read.status).toBe(200);
  expect((await read.json()).data[0].canonical_query).toEqual(saved.query);
  await noHandoff();
});
it("records the reason a top-rate tie has no winner", async () => {
  await seed([
    { id: "a", impressions: "1000", likes: "20", comments: "0" },
    { id: "b", impressions: "2000", likes: "40", comments: "0" },
  ]);
  const saved = await learning();
  expect(saved.query.comparison).toEqual({ unmappedRows: 0, issues: ["tie"] });
  expect(saved.query.winner).toBeNull();
  await noHandoff();
});

it("explains missing coverage and counts every row with no matching dimension", async () => {
  await seed([
    ...sampleCohorts,
    { id: "c", impressions: "1100", likes: "100", comments: "4" },
  ]);
  await client.query(
    "UPDATE performance_metric_revisions SET dimensions=$1 WHERE logical_key LIKE 'c-%'",
    [JSON.stringify({ formatId: "unmapped-format" })],
  );
  await client.query(
    "DELETE FROM performance_coverage_segments WHERE metric='comments'",
  );
  const saved = await learning();
  expect(saved.status).toBe("insufficient");
  expect(saved.query.comparison).toEqual({
    unmappedRows: 3,
    issues: ["coverage"],
  });
  expect(saved.query.candidates).toHaveLength(2);
  expect(JSON.stringify(saved.query)).not.toContain("unmapped-format");
  await noHandoff();
});
