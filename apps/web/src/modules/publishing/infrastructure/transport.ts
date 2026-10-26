import "server-only";

export type ProviderName = "tiktok" | "instagram" | "youtube" | "linkedin";
export class ProviderRequestUnknownError extends Error {
  readonly outcomeUnknown = true;
  constructor() {
    super(
      "Provider request outcome is unknown; reconcile evidence before retrying.",
    );
    this.name = "ProviderRequestUnknownError";
  }
}
export type ProviderTransport = Readonly<{
  request(
    provider: ProviderName,
    input: {
      url: string;
      method?: "GET" | "POST" | "PUT" | "DELETE";
      token?: string;
      headers?: Readonly<Record<string, string>>;
      body?: BodyInit;
      timeoutMs?: number;
    },
  ): Promise<Response>;
}>;

const allowedOrigins: Readonly<Record<ProviderName, readonly string[]>> = {
  tiktok: [
    "https://open.tiktokapis.com",
    "https://open-upload.tiktokapis.com",
    "https://upload.us.tiktokapis.com",
  ],
  instagram: ["https://graph.facebook.com"],
  youtube: [
    "https://oauth2.googleapis.com",
    "https://youtube.googleapis.com",
    "https://www.googleapis.com",
    "https://upload.youtube.com",
  ],
  linkedin: [
    "https://api.linkedin.com",
    "https://www.linkedin.com",
    "https://media-upload.linkedin.com",
  ],
};

function assertAllowed(provider: ProviderName, raw: string): URL {
  const url = new URL(raw);
  const hostAllowed = allowedOrigins[provider].includes(url.origin);
  if (url.protocol !== "https:" || !hostAllowed || url.username || url.password)
    throw new Error(
      "Provider request URL is outside the fixed host allowlist.",
    );
  return url;
}

export function createProviderTransport(
  fetcher: typeof fetch = fetch,
): ProviderTransport {
  return {
    async request(provider, input) {
      const url = assertAllowed(provider, input.url);
      const headers = new Headers(input.headers);
      if (input.token) headers.set("Authorization", `Bearer ${input.token}`);
      const controller = new AbortController();
      const timeout = setTimeout(
        () => controller.abort(),
        Math.min(Math.max(input.timeoutMs ?? 15_000, 1_000), 20_000),
      );
      try {
        const response = await fetcher(url, {
          method: input.method ?? "GET",
          headers,
          body: input.body,
          signal: controller.signal,
          redirect: "manual",
          cache: "no-store",
        });
        if (
          response.status >= 300 &&
          response.status < 400 &&
          !(provider === "youtube" && response.status === 308)
        )
          throw new Error("Provider redirect was rejected.");
        const reader = response.body?.getReader();
        const parts: Uint8Array[] = [];
        let length = 0;
        if (reader) {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            length += value.byteLength;
            if (length > 512_000) {
              controller.abort();
              throw new ProviderRequestUnknownError();
            }
            parts.push(value);
          }
        }
        const bytes = new Uint8Array(length);
        let offset = 0;
        for (const part of parts) {
          bytes.set(part, offset);
          offset += part.byteLength;
        }
        const responseHeaders = new Headers(response.headers);
        responseHeaders.delete("content-length");
        responseHeaders.delete("content-encoding");
        return new Response(length === 0 ? null : bytes, {
          status: response.status,
          statusText: response.statusText,
          headers: responseHeaders,
        });
      } catch (error) {
        if (error instanceof ProviderRequestUnknownError) throw error;
        if (
          controller.signal.aborted ||
          (error instanceof Error && error.name === "AbortError")
        )
          throw new ProviderRequestUnknownError();
        throw new Error(
          "Provider transport failed; inspect evidence before any retry.",
        );
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

export async function responseJson(response: Response): Promise<unknown> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.toLowerCase().includes("application/json"))
    throw new Error(
      `Provider returned non-JSON response (${response.status}).`,
    );
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Provider returned malformed JSON (${response.status}).`);
  }
}

export async function responseText(response: Response): Promise<string> {
  return response.text();
}

export async function assertSuccess(response: Response): Promise<void> {
  if (response.status >= 300 && response.status < 400)
    throw new Error("Provider redirect was rejected.");
  if (!response.ok) {
    const category =
      response.status === 429
        ? "rate limited"
        : response.status >= 500
          ? "temporarily unavailable"
          : "rejected";
    throw new Error(`Provider request ${category} (${response.status}).`);
  }
}
