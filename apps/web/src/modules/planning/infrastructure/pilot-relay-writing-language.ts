import "server-only";
import { z } from "zod";
import type { AppTx } from "@/lib/db";
import { readWorkspacePreferenceRecord } from "@/modules/identity/application/preferences";
import type { WorkspaceId } from "@/modules/identity/domain/ids";
import { pilotRelayWritingLanguageSchema } from "../application/pilot-relay-contract";

const promptProof = z.object({
  writingLanguage: pilotRelayWritingLanguageSchema.optional(),
});

export async function readPilotRelayWritingLanguage(
  tx: AppTx,
  workspaceId: WorkspaceId,
) {
  const row = await readWorkspacePreferenceRecord(tx, workspaceId);
  return pilotRelayWritingLanguageSchema.parse(
    row
      ? { source: "workspace", language: row.language, version: row.version }
      : { source: "default", language: "English", version: 1 },
  );
}

/** The caller holds the workspace lock shared by preference changes. */
export async function assertPilotRelayWritingLanguageCurrent(
  tx: AppTx,
  workspaceId: WorkspaceId,
  prompt: string,
) {
  const { writingLanguage } = promptProof.parse(JSON.parse(prompt));
  // Existing originals predate this receipt and keep their original prompt.
  if (!writingLanguage) return;
  const current = await readPilotRelayWritingLanguage(tx, workspaceId);
  if (
    current.source !== writingLanguage.source ||
    current.language !== writingLanguage.language ||
    current.version !== writingLanguage.version
  )
    throw new Error("planning_pilot_writing_language_changed");
}
