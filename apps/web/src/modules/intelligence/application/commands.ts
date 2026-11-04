import { createHmac, randomUUID } from "node:crypto";
import {
  IntelligenceError,
  normalizeName,
  normalizeWebsite,
} from "../domain/errors";
import type { TrustedWorkspace } from "./ports";

export type CompetitorInput = {
  name: string;
  website?: string | null;
  description?: string;
  metaPageId?: string | null;
};
export type CompetitorDto = CompetitorInput & {
  id: string;
  version: number;
  archivedAt: string | null;
};
export interface IntelligenceTransaction {
  lockWorkspace(workspaceId: string): Promise<void>;
  listCompetitors(workspaceId: string): Promise<CompetitorDto[]>;
  insertCompetitor(workspaceId: string, row: CompetitorDto): Promise<void>;
}

/** Application command requires an Identity-issued workspace context and shared transaction. */
export async function addCompetitor(
  tx: IntelligenceTransaction,
  context: TrustedWorkspace,
  input: CompetitorInput,
): Promise<CompetitorDto> {
  return addCompetitorWithId(tx, context, input, randomUUID());
}

/** Uses the UUID issued by the same-transaction Billing owner preparation. */
export async function addPreparedCompetitor(
  tx: IntelligenceTransaction,
  context: TrustedWorkspace,
  input: CompetitorInput,
  preparedResourceId: string,
): Promise<CompetitorDto> {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(
      preparedResourceId,
    )
  )
    throw new IntelligenceError("unavailable", "pilot_resource_id_invalid");
  return addCompetitorWithId(tx, context, input, preparedResourceId);
}

async function addCompetitorWithId(
  tx: IntelligenceTransaction,
  context: TrustedWorkspace,
  input: CompetitorInput,
  id: string,
): Promise<CompetitorDto> {
  if (context.role !== "owner")
    throw new IntelligenceError("conflict", "owner_required");
  const name = normalizeName(input.name);
  const website = normalizeWebsite(input.website);
  const description = input.description?.trim() ?? "";
  const metaPageId = input.metaPageId?.trim() || null;
  if (description.length > 4000)
    throw new IntelligenceError("validation", "invalid_description");
  if (metaPageId && !/^\d{1,32}$/u.test(metaPageId))
    throw new IntelligenceError("validation", "invalid_meta_page_id");
  await tx.lockWorkspace(context.workspaceId);
  if (
    website &&
    (await tx.listCompetitors(context.workspaceId)).some(
      (c) => c.website === website && !c.archivedAt,
    )
  )
    throw new IntelligenceError("conflict", "duplicate_website");
  const row: CompetitorDto = {
    id,
    name,
    website,
    description,
    metaPageId,
    version: 1,
    archivedAt: null,
  };
  await tx.insertCompetitor(context.workspaceId, row);
  return row;
}

export function requestDigest(
  canonicalBody: unknown,
  hmacSecret: string,
): string {
  if (hmacSecret.length < 32)
    throw new IntelligenceError(
      "unavailable",
      "idempotency_digest_key_unavailable",
    );
  const stable = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
    if (value && typeof value === "object") {
      const entries = Object.entries(value as Record<string, unknown>).sort(
        ([a], [b]) => a.localeCompare(b, "en"),
      );
      return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`).join(",")}}`;
    }
    return JSON.stringify(value);
  };
  return createHmac("sha256", hmacSecret)
    .update(stable(canonicalBody))
    .digest("hex");
}
