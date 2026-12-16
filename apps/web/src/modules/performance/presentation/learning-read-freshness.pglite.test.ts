import { randomUUID } from "node:crypto";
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
    const cases = [
      { age: 23 * 3600000, stored: "ready", visible: "ready" },
      { age: 24 * 3600000, stored: "ready", visible: "ready" },
      { age: 24 * 3600000 + 1, stored: "ready", visible: "stale" },
      { age: 25 * 3600000, stored: "insufficient", visible: "insufficient" },
      { age: 3600000, stored: "stale", visible: "stale" },
    ].map((value) => ({ ...value, id: randomUUID() }));
    for (const item of cases)
      await client.query(
        "INSERT INTO performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_hash,status,computed_at) VALUES($1,$2,'{}','heuristic-v1',$3,$4,$5)",
        [
          item.id,
          workspace,
          "a".repeat(64),
          item.stored,
          new Date(now - item.age).toISOString(),
        ],
      );
    const foreignLearning = randomUUID();
    await client.query(
      "INSERT INTO performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_hash,status) VALUES($1,$2,'{}','heuristic-v1',$3,'ready')",
      [foreignLearning, foreign, "b".repeat(64)],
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
