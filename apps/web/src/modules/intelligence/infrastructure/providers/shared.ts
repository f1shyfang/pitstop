import { IntelligenceError } from "../../domain/errors";

export type DiscoveredSource = {
  title: string;
  url: string;
  excerpt: string;
  externalId?: string;
  observedAt: string | null;
  sourceMetadata?: Record<string, unknown>;
};
export type ProviderResult = {
  provider: string;
  version: string;
  observations: DiscoveredSource[];
  outcome: "succeeded" | "partial";
  requestId?: string;
  /** Present only when the provider supplies verifiable billable usage. */
  billingUsageReference?: string;
  /** Provider-reported metering units, never a Slowlane credit amount. */
  billingUsageUnits?: string;
};
export async function boundedJson(
  response: Response,
  maxBytes = 1_048_576,
): Promise<unknown> {
  if (!response.ok)
    throw new IntelligenceError("unavailable", "provider_http_error");
  const reader = response.body?.getReader();
  if (!reader)
    throw new IntelligenceError("unavailable", "provider_empty_response");
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new IntelligenceError(
          "validation",
          "provider_response_too_large",
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw new IntelligenceError("validation", "provider_invalid_json");
  }
}
export function safeHttpUrl(value: unknown): string {
  if (typeof value !== "string")
    throw new IntelligenceError("validation", "provider_invalid_url");
  const u = new URL(value);
  if (!["http:", "https:"].includes(u.protocol) || u.username || u.password)
    throw new IntelligenceError("validation", "provider_invalid_url");
  const credentialParameter =
    /(?:access[_-]?token|api[_-]?key|apikey|authorization|auth|client[_-]?secret|password|secret|signature|credential|token|^sig$)/iu;
  for (const name of [...u.searchParams.keys()])
    if (credentialParameter.test(name)) u.searchParams.delete(name);
  return u.toString();
}
