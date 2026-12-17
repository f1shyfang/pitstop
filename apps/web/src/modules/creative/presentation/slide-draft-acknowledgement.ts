import { z } from "zod";
import { canonicalCreationJson } from "../domain/variant-creation";

const languageProof = z.strictObject({
  language: z.enum(["en", "es", "fr", "de"]),
  source: z.enum(["workspace", "default", "override"]),
  version: z.number().int().positive().nullable(),
});
const receipt = z.object({
  id: z.uuid(),
  creativeId: z.uuid(),
  input: z.record(z.string(), z.unknown()),
  inputHash: z.string().regex(/^[a-f0-9]{64}$/),
  writingLanguage: languageProof.optional(),
});
// Match the existing draft repository hash, including its resolved language proof.
function draftJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(draftJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${draftJson(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export async function matchesSlideAcknowledgement(
  value: unknown,
  creativeId: string,
  command: {
    input: Record<string, unknown>;
    script?: string;
    language?: string;
    languagePreference?: { version?: number; language?: string | null };
  },
): Promise<boolean> {
  const parsed = receipt.safeParse(value);
  if (
    !parsed.success ||
    parsed.data.creativeId !== creativeId ||
    canonicalCreationJson(parsed.data.input) !==
      canonicalCreationJson(command.input) ||
    !crypto.subtle
  )
    return false;
  const proof = parsed.data.writingLanguage;
  if (
    command.languagePreference &&
    (!proof ||
      (proof.source !== "workspace" &&
        !(
          proof.source === "default" &&
          proof.language === "en" &&
          proof.version === 1
        )) ||
      proof.version !== command.languagePreference.version ||
      proof.language !== command.languagePreference.language)
  )
    return false;
  if (
    command.language &&
    (proof?.source !== "override" ||
      proof.version !== null ||
      proof.language !== command.language)
  )
    return false;
  const bytes = new TextEncoder().encode(
    draftJson({
      creativeId,
      parentVariantId: null,
      draftInput: command.input,
      script: command.script ?? null,
      language: proof?.language ?? command.language ?? "en",
      ...(proof ? { writingLanguage: proof } : {}),
    }),
  );
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return (
    Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("") === parsed.data.inputHash
  );
}
