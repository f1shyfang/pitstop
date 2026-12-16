import { z } from "zod";

export const creationReceiptSchema = z.strictObject({
  creationId: z.uuid(),
  requestHash: z.string().regex(/^[a-f0-9]{64}$/),
});
export type VariantCreationReceipt = z.infer<typeof creationReceiptSchema>;
export const storedCreationReceiptSchema = creationReceiptSchema.extend({
  protocol: z.literal("creative.variant-creation.v1"),
  actorId: z.string().min(1).max(200),
  workspaceId: z.string().min(1).max(200),
  creativeId: z.uuid(),
  parentVariantId: z.uuid(),
});
export function canonicalCreationJson(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map(canonicalCreationJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, item]) => item !== undefined)
      // Browser and server locales can differ. Object keys use exact UTF-16 order.
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(
        ([key, item]) =>
          `${JSON.stringify(key)}:${canonicalCreationJson(item)}`,
      )
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export function variantCreationIntent(
  scope: { workspaceId: string; actorId: string },
  creativeId: string,
  input: {
    creationId?: string;
    parentVariantId?: string;
    input: Record<string, unknown>;
    script?: string;
    language?: string;
    languagePreference?: { language: string; version: number };
  },
) {
  const draft = { ...input.input };
  delete draft.snapshotHash;
  return {
    protocol: "creative.variant-creation.v1",
    workspaceId: scope.workspaceId.toLowerCase(),
    actorId: scope.actorId.toLowerCase(),
    creativeId: creativeId.toLowerCase(),
    creationId: input.creationId?.toLowerCase(),
    parentVariantId: input.parentVariantId?.toLowerCase(),
    input: draft,
    ...(input.script === undefined ? {} : { script: input.script.trim() }),
    ...(input.language === undefined ? {} : { language: input.language }),
    ...(input.languagePreference === undefined
      ? {}
      : { languagePreference: input.languagePreference }),
  };
}
export function readVariantCreation(row: {
  id: string;
  workspace_id: string;
  created_by: string;
  creative_id: string;
  parent_variant_id: string | null;
  draft_input: Record<string, unknown>;
}) {
  const parsed = storedCreationReceiptSchema.safeParse(
    row.draft_input.creationReceipt,
  );
  if (
    !parsed.success ||
    parsed.data.creationId !== row.id ||
    parsed.data.workspaceId !== row.workspace_id ||
    parsed.data.actorId !== row.created_by ||
    parsed.data.creativeId !== row.creative_id ||
    parsed.data.parentVariantId !== row.parent_variant_id
  )
    return { input: row.draft_input, creationReceipt: undefined };
  const input = { ...row.draft_input };
  delete input.creationReceipt;
  return {
    input,
    creationReceipt: {
      creationId: parsed.data.creationId,
      requestHash: parsed.data.requestHash,
    },
  };
}
