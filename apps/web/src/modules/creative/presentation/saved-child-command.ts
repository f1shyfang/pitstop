import type { CreateVariant } from "../domain/contracts";
import {
  canonicalCreationJson,
  variantCreationIntent,
} from "../domain/variant-creation";

export async function childRequestHash(
  scope: { actorId: string; workspaceId: string },
  creativeId: string,
  command: CreateVariant,
) {
  if (!crypto.subtle)
    throw Error(
      "Secure request fingerprinting is unavailable. Keep your edits and retry in a supported browser.",
    );
  const bytes = new TextEncoder().encode(
    canonicalCreationJson(variantCreationIntent(scope, creativeId, command)),
  );
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}
