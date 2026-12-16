import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { expect, it, vi } from "vitest";
import { GET } from "@/app/api/workspaces/[workspaceId]/performance/learnings/route";
import { IdentityError } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";

const boundary = vi.hoisted(() => ({
  withWorkspaceMutation: vi.fn(),
  entitlement: vi.fn(),
}));
vi.mock("@/lib/auth/actor", () => ({
  requireActor: async () => ({ userId: "controlled-member" }),
}));
vi.mock("@/lib/auth/workspace", () => ({
  withWorkspaceMutation: boundary.withWorkspaceMutation,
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

// Real mounted route, Identity transaction adapter and repository SQL. Canonical
// stored rows isolate read projection; metric generation/auth/provider proof is
// covered separately. No worker, consent mutation or Planning call is involved.
it("projects only expired ready learning as stale at the existing acceptance boundary without mutating stored state", async () => {
  const client = new PGlite();
  const clock = vi.spyOn(Date, "now");
  try {
    const now = Date.parse("2026-12-13T12:00:00Z");
    clock.mockReturnValue(now);
    await client.exec(
      (
        await readFile(
          new URL("../../../../drizzle/0009_performance.sql", import.meta.url),
          "utf8",
        )
      ).replace("CREATE EXTENSION IF NOT EXISTS pgcrypto;", ""),
    );
    await client.exec(
      "CREATE TABLE identity_workspaces(id uuid PRIMARY KEY, version integer NOT NULL)",
    );
    const db = drizzle(client),
      workspace = randomUUID(),
      foreign = randomUUID();
    await client.query("INSERT INTO identity_workspaces VALUES($1,1),($2,1)", [
      workspace,
      foreign,
    ]);
    // Genuine unique-winner revisions keep this fixture focused on the original
    // exact age boundary, rather than relying on an unsupported empty ready row.
    const query = JSON.stringify({
      dimension: "campaignId",
      platform: "youtube",
      winner: "a",
      from: "2026-12-11T00:00:00Z",
      to: "2026-12-12T00:00:00Z",
    });
    const evidence = new Map<string, string>();
    for (const id of [workspace, foreign]) {
      const source = randomUUID();
      await client.query(
        "INSERT INTO performance_sources(id,workspace_id,source_key,provider,state) VALUES($1,$2,'freshness-fixture','youtube','active')",
        [source, id],
      );
      const ids: string[] = [];
      for (const candidate of ["a", "b"])
        for (const [metric, value] of Object.entries({
          impressions: "1000",
          likes: candidate === "a" ? "30" : "20",
          comments: "0",
        })) {
          const revision = randomUUID();
          ids.push(revision);
          await client.query(
            "INSERT INTO performance_metric_revisions(id,workspace_id,source_id,logical_key,revision_key,revision_order,payload_hash,metric,definition_version,interval_start,interval_end,observation_kind,value,dimensions,provider_as_of) VALUES($1,$2,$3,$4,'r1',1,$5,$6,'v1','2026-12-11T00:00:00Z','2026-12-12T00:00:00Z','interval',$7,$8,'2026-12-12T00:00:00Z')",
            [
              revision,
              id,
              source,
              `${candidate}-${metric}`,
              "c".repeat(64),
              metric,
              value,
              JSON.stringify({ campaignId: candidate }),
            ],
          );
          await client.query(
            "INSERT INTO performance_metric_heads(workspace_id,source_id,logical_key,revision_id,revision_order) VALUES($1,$2,$3,$4,1)",
            [id, source, `${candidate}-${metric}`, revision],
          );
          await client.query(
            "INSERT INTO performance_coverage_segments(workspace_id,source_id,metric,definition_version,dimensions_hash,interval_start,interval_end,revision_epoch,verified_at,complete,baseline_available) VALUES($1,$2,$3,'v1',$4,'2026-12-11T00:00:00Z','2026-12-12T00:00:00Z',1,$5,true,true)",
            [
              id,
              source,
              metric,
              createHash("sha256")
                .update(JSON.stringify({ campaignId: candidate }))
                .digest("hex"),
              new Date(now - 86400000).toISOString(),
            ],
          );
        }
      evidence.set(id, `{${ids.join(",")}}`);
    }
    const cases = [
      { age: 23 * 3600000, stored: "ready", visible: "ready" },
      { age: 24 * 3600000, stored: "ready", visible: "ready" },
      { age: 24 * 3600000 + 1, stored: "ready", visible: "stale" },
      { age: 25 * 3600000, stored: "insufficient", visible: "insufficient" },
      { age: 3600000, stored: "stale", visible: "stale" },
    ].map((value) => ({ ...value, id: randomUUID() }));
    for (const item of cases)
      await client.query(
        "INSERT INTO performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_hash,status,computed_at,evidence_revision_ids) VALUES($1,$2,$6,'heuristic-v1',$3,$4,$5,$7::uuid[])",
        [
          item.id,
          workspace,
          "a".repeat(64),
          item.stored,
          new Date(now - item.age).toISOString(),
          query,
          evidence.get(workspace),
        ],
      );
    const foreignLearning = randomUUID();
    await client.query(
      "INSERT INTO performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_hash,status,evidence_revision_ids) VALUES($1,$2,$4,'heuristic-v1',$3,'ready',$5::uuid[])",
      [foreignLearning, foreign, "b".repeat(64), query, evidence.get(foreign)],
    );
    await client.query(
      "INSERT INTO performance_decisions(workspace_id,learning_id,actor_id) VALUES($1,$2,'controlled-member')",
      [workspace, cases[2].id],
    );
    await client.query(
      "INSERT INTO performance_attribution_consent(workspace_id,enabled,generation) VALUES($1,false,4)",
      [workspace],
    );
    await client.query(
      "INSERT INTO performance_consent_jobs(workspace_id,generation,job_kind,status) VALUES($1,4,'erase_linkage','blocked')",
      [workspace],
    );
    let allowed = workspace;
    boundary.withWorkspaceMutation.mockImplementation(
      async (_actor, workspaceId, required, run) => {
        expect(required).toBe("member");
        if (workspaceId !== allowed)
          throw new IdentityError("FORBIDDEN", "Workspace access denied.");
        return db.transaction((tx) =>
          run(
            new Proxy(tx, {
              get(target, property, receiver) {
                if (property === "execute")
                  return async (query: Parameters<AppTx["execute"]>[0]) =>
                    (await target.execute(query)).rows;
                return Reflect.get(target, property, receiver);
              },
            }) as unknown as AppTx,
            { workspaceId, role: "member" },
          ),
        );
      },
    );
    boundary.entitlement.mockResolvedValue({
      decision: "allowed",
      policyVersion: "controlled",
    });
    async function snapshot() {
      const tables = [
        "performance_sources",
        "performance_metric_revisions",
        "performance_metric_heads",
        "performance_coverage_segments",
        "performance_learnings",
        "performance_decisions",
        "performance_attribution_consent",
        "performance_consent_jobs",
      ];
      return Promise.all(
        tables.map(
          async (table) =>
            (await client.query(`SELECT * FROM ${table} ORDER BY workspace_id`))
              .rows,
        ),
      );
    }
    const before = await snapshot();
    function read(workspaceId: string) {
      return GET(
        new Request(
          `https://slowlane.invalid/api/workspaces/${workspaceId}/performance/learnings`,
          { headers: { "x-performance-workspace-id": foreign } },
        ),
        { params: Promise.resolve({ workspaceId }) },
      );
    }
    const response = await read(workspace);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const { data: items } = (await response.json()) as {
      data: { id: string; status: string }[];
    };
    expect(items).toHaveLength(cases.length);
    for (const item of cases)
      expect(items.find((row) => row.id === item.id)?.status).toBe(
        item.visible,
      );
    expect(items.some((row) => row.id === foreignLearning)).toBe(false);
    expect((await read(foreign)).status).toBe(403);
    allowed = foreign;
    const other = await read(foreign);
    expect(other.status).toBe(200);
    expect(
      (await other.json()).data.map((row: { id: string }) => row.id),
    ).toEqual([foreignLearning]);
    expect(await snapshot()).toEqual(before);
  } finally {
    clock.mockRestore();
    await client.close();
  }
});
