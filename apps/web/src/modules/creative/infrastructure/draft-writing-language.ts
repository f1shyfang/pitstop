import { z } from "zod";
import { readWorkspacePreferenceRecord } from "@/modules/identity/application/preferences";
import { workspaceId } from "@/modules/identity/domain/ids";
import {
  type CreateVariant,
  CreativeConflictError,
  type CreativePrincipal,
  type CreativeTransaction,
  CreativeUnavailableError,
} from "../domain/contracts";
import {
  type DraftWritingLanguage,
  optionLanguage,
  workspaceWritingLanguage,
  writingLanguageSchema,
} from "../domain/writing-language";

// Variant creation runs under Identity's workspace mutation lock. A reviewed
// default must still name the current preference, even when the first stored
// row and the implicit English default both carry version one.
export async function resolveDraftWritingLanguage(
  tx: CreativeTransaction,
  principal: CreativePrincipal,
  parent: { mode_key: string; format_key: string },
  input: CreateVariant,
): Promise<DraftWritingLanguage | null> {
  const option = optionLanguage(input.input);
  const reviewed = input.languagePreference;
  if (parent.format_key === "custom" || parent.mode_key === "ai:image") {
    if (reviewed || (parent.mode_key === "ai:image" && option !== undefined))
      throw new CreativeConflictError(
        "This format does not use writing language.",
      );
    return null;
  }
  if (
    option === null ||
    (reviewed && input.language) ||
    (option && option !== (reviewed?.language ?? input.language ?? option))
  )
    throw new CreativeConflictError("Choose one supported writing language.");
  const override = input.language ?? (!reviewed ? option : undefined);
  if (override)
    return { source: "override", language: override, version: null };
  if (
    !tx.appTx ||
    tx.workspaceContext?.workspaceId !== principal.workspaceId ||
    tx.workspaceContext.actor.userId !== principal.actorId
  )
    throw new CreativeUnavailableError();
  const current = await readWorkspacePreferenceRecord(
    tx.appTx,
    workspaceId(principal.workspaceId),
  );
  const language = workspaceWritingLanguage(current?.language ?? "English");
  const version = current?.version ?? 1;
  if (
    reviewed &&
    (language !== reviewed.language || version !== reviewed.version)
  )
    throw new CreativeConflictError("Workspace writing language changed.");
  if (!language)
    throw new CreativeConflictError(
      "Choose a supported writing language for this draft.",
    );
  return { source: current ? "workspace" : "default", language, version };
}

const receiptSchema = z
  .strictObject({
    variantId: z.uuid(),
    language: writingLanguageSchema,
    source: z.enum(["workspace", "default", "override"]),
    version: z.number().int().positive().max(2_147_483_647).nullable(),
  })
  .refine((row) =>
    row.source === "override"
      ? row.version === null
      : row.source === "default"
        ? row.version === 1 && row.language === "en"
        : row.version !== null,
  );

// Keep server provenance outside editable input on reads. Binding the receipt
// to the server-assigned row ID avoids treating loose legacy JSON as a proof.
export function readDraftWritingLanguage(
  id: string,
  stored: Record<string, unknown>,
) {
  const proof = receiptSchema.safeParse(stored.writingLanguage);
  if (!proof.success || proof.data.variantId !== id)
    return { input: stored, writingLanguage: undefined };
  const { language, source, version } = proof.data;
  const input = { ...stored };
  delete input.writingLanguage;
  return { input, writingLanguage: { language, source, version } };
}
