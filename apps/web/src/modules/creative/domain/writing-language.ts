import { z } from "zod";

export const writingLanguageSchema = z.enum(["en", "es", "fr", "de"]);
export type WritingLanguage = z.infer<typeof writingLanguageSchema>;

/** These are the writing languages supported by ordinary Creative drafts. */
export function workspaceWritingLanguage(name: string): WritingLanguage | null {
  switch (name) {
    case "English":
      return "en";
    case "Spanish":
      return "es";
    case "French":
      return "fr";
    case "German":
      return "de";
    default:
      return null;
  }
}

export type DraftWritingLanguage = Readonly<{
  language: WritingLanguage;
  source: "workspace" | "default" | "override";
  version: number | null;
}>;

/** Undefined means no option was supplied. Null marks an invalid choice. */
export function optionLanguage(
  input: Record<string, unknown>,
): WritingLanguage | null | undefined {
  const options = input.options;
  if (!options || typeof options !== "object" || !("language" in options))
    return undefined;
  const parsed = writingLanguageSchema.safeParse(options.language);
  return parsed.success ? parsed.data : null;
}
