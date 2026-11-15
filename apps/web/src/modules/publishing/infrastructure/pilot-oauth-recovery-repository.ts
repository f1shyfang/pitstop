import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import { PublishingError } from "../domain/errors";

const cursorSchema = z.strictObject({
  createdAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/u)
    .refine((value) => Number.isFinite(Date.parse(value))),
  id: z.uuid(),
});
export type PilotOAuthRecoveryCursor = z.infer<typeof cursorSchema>;
export function decodePilotOAuthRecoveryCursor(
  value: string | undefined,
): PilotOAuthRecoveryCursor | null {
  if (value === undefined) return null;
  try {
    if (!/^[A-Za-z0-9_-]{1,512}$/u.test(value))
      throw new Error("invalid_cursor");
    const bytes = Buffer.from(value, "base64url");
    if (bytes.toString("base64url") !== value)
      throw new Error("invalid_cursor");
    return cursorSchema.parse(JSON.parse(bytes.toString("utf8")));
  } catch {
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Connection recovery cursor is invalid.",
    );
  }
}
export function encodePilotOAuthRecoveryCursor(
  value: PilotOAuthRecoveryCursor,
): string {
  return Buffer.from(
    JSON.stringify(cursorSchema.parse(value)),
    "utf8",
  ).toString("base64url");
}
export class PilotOAuthRecoveryRepository {
  constructor(
    private readonly tx: AppTx,
    private readonly workspaceId: string,
  ) {}
  async page(limit: number, cursor: PilotOAuthRecoveryCursor | null) {
    const rows = await this.tx.execute(
      sql`SELECT id,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_created_at FROM publishing_connections_oauth WHERE workspace_id=${this.workspaceId}::uuid AND pilot_protocol='pilot_publishing_connection_v1' AND status IN ('pending','selecting','exchanging','exchange_unknown') AND (${cursor?.createdAt ?? null}::timestamptz IS NULL OR (created_at,id)>(${cursor?.createdAt ?? null}::timestamptz,${cursor?.id ?? null}::uuid)) ORDER BY created_at,id LIMIT ${limit + 1}`,
    );
    return {
      rows: rows.slice(0, limit).map((row) => ({
        id: String(row.id),
        createdAt: String(row.cursor_created_at),
      })),
      hasMore: rows.length > limit,
    };
  }
}
