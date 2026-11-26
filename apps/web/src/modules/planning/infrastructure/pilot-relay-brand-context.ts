import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { conflict } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import { queryInTransaction } from "@/lib/db/query";

const materialSchema = z.object({
  scope: z
    .object({ profileId: z.uuid(), revision: z.number().int().nonnegative() })
    .nullable(),
  context: z
    .array(
      z.object({
        kind: z.literal("brand"),
        sourceId: z.uuid(),
        sourceVersion: z.string(),
        text: z.string(),
      }),
    )
    .max(1),
});

export async function collectPilotRelayBrandMaterial(
  tx: AppTx,
  input: {
    workspaceId: string;
    expectedRevision: number | null;
    historyMessageIds: string[];
  },
) {
  const [row] = await queryInTransaction(tx).query(
    "SELECT scope,context FROM planning_pilot_relay_brand_material($1::uuid,$2::bigint,$3::uuid[])",
    [input.workspaceId, input.expectedRevision, input.historyMessageIds],
  );
  if (!row) throw conflict("The selected Brand knowledge is unavailable.");
  return materialSchema.parse(row);
}

export async function isPilotRelayBrandScopeCurrent(
  tx: AppTx,
  workspaceId: string,
  scope: unknown,
) {
  const [result] = await tx.execute(sql`
    SELECT planning_pilot_relay_brand_scope_current(${workspaceId}::uuid,${JSON.stringify(scope)}::text::jsonb) AS allowed
  `);
  return result?.allowed === true;
}
