import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { drizzle } from "drizzle-orm/pglite";
import { describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import { setupPgliteTestPool } from "@/test/pglite-pool";
import type { PerformanceActorContext } from "../domain/contracts";
import { listDecisions } from "./repository";

vi.mock("server-only", () => ({}));
const databases = setupPgliteTestPool();
async function fixture() {
  const client = await databases.acquire();
  for (const name of ["0005_planning.sql", "0009_performance.sql"]) {
    const source = await readFile(
      new URL(`../../../../drizzle/${name}`, import.meta.url),
      "utf8",
    );
    await client.exec(
      source.replace("CREATE EXTENSION IF NOT EXISTS pgcrypto;", ""),
    );
  }
  const workspaceId = randomUUID(),
    foreignWorkspaceId = randomUUID(),
    actorId = randomUUID();
  const learningId = randomUUID(),
    evidenceHash = "a".repeat(64);
  await client.query(
    "INSERT INTO performance_learnings(id,workspace_id,canonical_query,policy_version,evidence_hash,status) VALUES($1,$2,'{}','component',$3,'ready')",
    [learningId, workspaceId, evidenceHash],
  );
  // Canonical stored rows exercise only destination projection. Mounted native
  // tests own source/learning generation, real financial admission and acceptance.
  async function stored(
    input: {
      receiptWorkspace?: string;
      requestKeyMismatch?: boolean;
      recommendationMismatch?: boolean;
      evidenceMismatch?: boolean;
      legacyAck?: string;
      state?: string;
      status?: string;
    } = {},
  ) {
    const decisionId = randomUUID(),
      requestKey = randomUUID(),
      campaignId = randomUUID(),
      receiptId = randomUUID();
    const receiptWorkspace = input.receiptWorkspace ?? workspaceId;
    await client.query(
      "INSERT INTO planning_campaigns(id,workspace_id,created_by,state) VALUES($1,$2,$3,'archived')",
      [campaignId, receiptWorkspace, actorId],
    );
    if (!input.legacyAck)
      await client.query(
        "INSERT INTO planning_recommendation_receipts(id,workspace_id,request_key,input_hash,recommendation_id,source_version,campaign_id) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          receiptId,
          receiptWorkspace,
          input.requestKeyMismatch ? randomUUID() : requestKey,
          "b".repeat(64),
          input.recommendationMismatch ? randomUUID() : decisionId,
          input.evidenceMismatch ? "c".repeat(64) : evidenceHash,
          campaignId,
        ],
      );
    await client.query(
      "INSERT INTO performance_decisions(id,workspace_id,learning_id,actor_id,state) VALUES($1,$2,$3,$4,$5)",
      [
        decisionId,
        workspaceId,
        learningId,
        actorId,
        input.state ?? "handed_off",
      ],
    );
    await client.query(
      "INSERT INTO performance_handoff_outbox(workspace_id,decision_id,request_key,payload,evidence_hash,status,authorization_version,acknowledgment_id) VALUES($1,$2,$3,'{}',$4,$5,1,$6)",
      [
        workspaceId,
        decisionId,
        requestKey,
        evidenceHash,
        input.status ?? "acknowledged",
        input.legacyAck ?? receiptId,
      ],
    );
    return { decisionId, campaignId, receiptId };
  }
  const database = drizzle(client);
  const transaction = {
    execute: async (query: Parameters<AppTx["execute"]>[0]) =>
      (await database.execute(query)).rows,
  } as unknown as AppTx;
  const context: PerformanceActorContext = {
    actorId,
    workspaceId,
    transaction,
    permissions: new Set(["performance:read"]),
    analyticsEntitled: true,
    entitlementVersion: "component",
    membershipVersion: 1,
  };
  return { client, context, stored, workspaceId, foreignWorkspaceId };
}
describe("Performance exact Planning draft destination", () => {
  it("reloads the campaign from its tenant-bound acknowledged receipt, retaining archived history", async () => {
    const f = await fixture(),
      proof = await f.stored();
    const [decision] = await listDecisions(f.context);
    expect(decision).toMatchObject({
      id: proof.decisionId,
      planningCampaignId: proof.campaignId,
    });
    expect(decision.planningCampaignId).not.toBe(proof.receiptId);
    expect(
      await listDecisions({ ...f.context, workspaceId: f.foreignWorkspaceId }),
    ).toEqual([]);
  });
  it("returns explicitnull for legacy/malformed/foreign or mismatched receipt proof", async () => {
    const f = await fixture();
    for (const input of [
      { legacyAck: "legacy-non-uuid" },
      { legacyAck: randomUUID() },
      { receiptWorkspace: f.foreignWorkspaceId },
      { requestKeyMismatch: true },
      { recommendationMismatch: true },
      { evidenceMismatch: true },
      { state: "dismissed" },
      { status: "queued" },
    ])
      await f.stored(input);
    const rows = await listDecisions(f.context);
    expect(rows).toHaveLength(8);
    for (const row of rows) expect(row.planningCampaignId).toBeNull();
  });
});
