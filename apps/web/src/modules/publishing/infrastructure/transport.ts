import "server-only";

export type ProviderName = "tiktok" | "instagram" | "youtube" | "linkedin";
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
  tiktok: ["https://open.tiktokapis.com", "https://open-upload.tiktokapis.com"],
  instagram: ["https://graph.facebook.com"],
  youtube: [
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
  const hostAllowed =
    provider === "linkedin"
      ? allowedOrigins.linkedin.includes(url.origin) ||
        url.hostname.endsWith(".linkedin.com")
      : allowedOrigins[provider].includes(url.origin);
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
        return await fetcher(url, {
          method: input.method ?? "GET",
          headers,
          body: input.body,
          signal: controller.signal,
          redirect: "manual",
          cache: "no-store",
        });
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
  if (text.length > 512_000)
    throw new Error("Provider response exceeded the response limit.");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`Provider returned malformed JSON (${response.status}).`);
  }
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
