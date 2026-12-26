import { getWorkspacePreferences } from "@/modules/identity/application/preferences";
import {
  CreativeAuthorizationError,
  type CreativePrincipal,
  type CreativeTransaction,
} from "../domain/contracts";
import {
  type StudioLanguage,
  studioLanguages,
  type WritingLanguage,
} from "../domain/writing-language";

export class UnsupportedWritingLanguage extends Error {
  constructor() {
    super(
      "Studio does not support the workspace writing language. Choose English, Spanish, French or German for this draft.",
    );
  }
}

export class UnsupportedLanguageOption extends Error {
  constructor() {
    super(
      "Generation language is unavailable for this draft. Reload Studio to refresh the available options.",
    );
  }
}

export async function resolveWritingLanguage(
  tx: CreativeTransaction,
  principal: CreativePrincipal,
  choice: StudioLanguage | "workspace",
): Promise<WritingLanguage> {
  if (choice !== "workspace") return { source: "explicit", code: choice };
  const context = tx.workspaceContext;
  if (
    !tx.appTx ||
    !context ||
    context.workspaceId !== principal.workspaceId ||
    context.actor.userId !== principal.actorId
  )
    throw new CreativeAuthorizationError();
  const { language, version } = await getWorkspacePreferences(
    tx.appTx,
    context.workspaceId,
  );
  const code = (Object.keys(studioLanguages) as StudioLanguage[]).find(
    (key) => studioLanguages[key] === language,
  );
  if (!code) throw new UnsupportedWritingLanguage();
  return { source: "workspace", version, code };
}
