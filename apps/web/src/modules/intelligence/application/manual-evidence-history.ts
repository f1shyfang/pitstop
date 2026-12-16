import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { IntelligenceError } from "../domain/errors";

export type ManualHistoryQuery = {
  limit: number;
  token?: string;
  trend?: true;
};
export type ManualHistoryPosition = { t: string; id: string };
function invalid(): never {
  throw new IntelligenceError("validation", "invalid_manual_history");
}
const payloadSchema = z.strictObject({
  protocol: z.literal("intelligence.manual-history.v1"),
  trend: z.literal(true).optional(),
  workspaceId: z.uuid(),
  actorId: z.uuid(),
  limit: z.number().int().min(1).max(100),
  t: z.iso.datetime({ precision: 6 }),
  id: z.uuid(),
});
/** Explicit opt-in leaves the established unfiltered array contract intact. */
export function parseManualHistoryQuery(
  params: URLSearchParams,
): ManualHistoryQuery | null {
  if (!params.size) return null;
  const seen = new Set<string>();
  for (const [name] of params) {
    if (!["view", "limit", "cursor"].includes(name) || seen.has(name))
      invalid();
    seen.add(name);
  }
  const view = params.get("view");
  if (view !== "manual" && view !== "manual-trends") invalid();
  const text = params.get("limit") ?? "25";
  if (!/^(?:[1-9]|[1-9][0-9]|100)$/.test(text)) invalid();
  const token = params.get("cursor");
  if (
    token !== null &&
    (!token ||
      token.length > 1024 ||
      !/^[A-Za-z0-9_-]+\.[a-f0-9]{64}$/.test(token))
  )
    invalid();
  return {
    limit: Number(text),
    ...(view === "manual-trends" ? { trend: true } : {}),
    ...(token ? { token } : {}),
  };
}
const sign = (payload: string, secret: string) =>
  createHmac("sha256", secret)
    .update("intelligence.manual-history.v1\0")
    .update(payload)
    .digest("hex");
export async function readManualEvidenceHistory<
  T extends { id: string; cursorTime: string },
>({
  workspaceId,
  actorId,
  secret,
  query,
  read,
}: {
  workspaceId: string;
  actorId: string;
  secret?: string;
  query: ManualHistoryQuery | null;
  read: (query: {
    limit: number;
    cursor: ManualHistoryPosition | null;
    trend?: true;
  }) => Promise<T[]>;
}) {
  if (!query) invalid();
  // The ordinary content-command key is already required for correction/removal;
  // no Research, provider, storage, funding or privacy capability is consulted.
  if (!secret)
    throw new IntelligenceError(
      "unavailable",
      "manual_history_key_unavailable",
    );
  let cursor: ManualHistoryPosition | null = null;
  if (query.token) {
    const [raw, signature] = query.token.split(".");
    if (
      !raw ||
      !signature ||
      !/^[a-f0-9]{64}$/.test(signature) ||
      !timingSafeEqual(
        Buffer.from(signature, "hex"),
        Buffer.from(sign(raw, secret), "hex"),
      )
    )
      invalid();
    try {
      const bytes = Buffer.from(raw, "base64url");
      if (bytes.toString("base64url") !== raw) invalid();
      const payload = payloadSchema.parse(
        JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)),
      );
      if (
        payload.workspaceId !== workspaceId ||
        payload.actorId !== actorId ||
        payload.limit !== query.limit ||
        payload.trend !== query.trend
      )
        invalid();
      cursor = { t: payload.t, id: payload.id };
    } catch {
      invalid();
    }
  }
  const scope = query.trend ? { trend: true as const } : {};
  const rows = await read({ limit: query.limit, cursor, ...scope });
  const selected = rows.slice(0, query.limit);
  const last = selected.at(-1);
  let nextCursor: string | null = null;
  if (rows.length > query.limit && last) {
    const payload = payloadSchema.parse({
      protocol: "intelligence.manual-history.v1",
      ...scope,
      workspaceId,
      actorId,
      limit: query.limit,
      t: last.cursorTime,
      id: last.id,
    });
    const raw = Buffer.from(JSON.stringify(payload), "utf8").toString(
      "base64url",
    );
    nextCursor = `${raw}.${sign(raw, secret)}`;
  }
  return {
    items: selected.map(({ cursorTime: _, ...item }) => item),
    nextCursor,
  };
}
