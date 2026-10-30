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
export class ProviderRequestNotStartedError extends Error {
  readonly requestNotStarted = true;
  constructor() {
    super(
      "Provider request was not started because its deadline or signal had expired.",
    );
    this.name = "ProviderRequestNotStartedError";
  }
}
class ProviderRedirectRejectedError extends Error {
  constructor() {
    super("Provider redirect was rejected.");
    this.name = "ProviderRedirectRejectedError";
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

function cancelBody(body: ReadableStream<Uint8Array> | null): void {
  if (!body) return;
  try {
    void body.cancel().catch(() => undefined);
  } catch {
    // Body cancellation is best effort and must never delay the bounded result.
  }
}

export function createProviderTransport(
  fetcher: typeof fetch = fetch,
  options: Readonly<{
    deadlineAtMs?: number;
    callerAbortSignal?: AbortSignal;
  }> = {},
): ProviderTransport {
  const { deadlineAtMs, callerAbortSignal } = options;
  if (deadlineAtMs !== undefined && !Number.isFinite(deadlineAtMs))
    throw new TypeError("Provider transport deadline must be a finite number.");

  return {
    async request(provider, input) {
      const url = assertAllowed(provider, input.url);
      const requestedTimeout = input.timeoutMs ?? 15_000;
      if (!Number.isFinite(requestedTimeout) || requestedTimeout <= 0)
        throw new TypeError(
          "Provider request timeout must be a finite positive number.",
        );
      const timeoutMs = Math.min(requestedTimeout, 20_000);
      const remainingMs =
        deadlineAtMs === undefined ? Infinity : deadlineAtMs - Date.now();
      if (callerAbortSignal?.aborted || remainingMs <= 0)
        throw new ProviderRequestNotStartedError();
      const requestBudgetMs = Math.min(timeoutMs, remainingMs);
      const expiresAtMs = Date.now() + requestBudgetMs;

      const headers = new Headers(input.headers);
      if (input.token) headers.set("Authorization", `Bearer ${input.token}`);
      const controller = new AbortController();
      let rejectInterrupted!: (error: ProviderRequestUnknownError) => void;
      const interrupted = new Promise<never>((_resolve, reject) => {
        rejectInterrupted = reject;
      });
      // If fetcher throws synchronously, no race consumes the interruption promise.
      void interrupted.catch(() => undefined);
      let wasInterrupted = false;
      const interrupt = () => {
        if (wasInterrupted) return;
        wasInterrupted = true;
        controller.abort();
        rejectInterrupted(new ProviderRequestUnknownError());
      };
      const timeout = setTimeout(interrupt, requestBudgetMs);
      callerAbortSignal?.addEventListener("abort", interrupt, { once: true });
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      let responseForCleanup: Response | undefined;
      let fetchInvoked = false;
      const throwIfInterrupted = () => {
        if (
          wasInterrupted ||
          callerAbortSignal?.aborted ||
          Date.now() >= expiresAtMs ||
          (deadlineAtMs !== undefined && Date.now() >= deadlineAtMs)
        ) {
          interrupt();
          throw new ProviderRequestUnknownError();
        }
      };
      try {
        if (
          callerAbortSignal?.aborted ||
          Date.now() >= expiresAtMs ||
          (deadlineAtMs !== undefined && deadlineAtMs <= Date.now())
        ) {
          throw new ProviderRequestNotStartedError();
        }
        let fetchPromise: Promise<Response>;
        try {
          // Invocation is the uncertainty boundary, including a synchronous throw.
          fetchInvoked = true;
          fetchPromise = Promise.resolve(
            fetcher(url, {
              method: input.method ?? "GET",
              headers,
              body: input.body,
              signal: controller.signal,
              redirect: "manual",
              cache: "no-store",
            }),
          ).then((response) => {
            if (wasInterrupted) cancelBody(response.body);
            return response;
          });
        } catch {
          throw new ProviderRequestUnknownError();
        }
        const response = await Promise.race([fetchPromise, interrupted]);
        responseForCleanup = response;
        throwIfInterrupted();
        if (
          response.status >= 300 &&
          response.status < 400 &&
          !(provider === "youtube" && response.status === 308)
        ) {
          cancelBody(response.body);
          throw new ProviderRedirectRejectedError();
        }
        reader = response.body?.getReader();
        const parts: Uint8Array[] = [];
        let length = 0;
        if (reader) {
          while (true) {
            let result: ReadableStreamReadResult<Uint8Array>;
            try {
              result = await Promise.race([reader.read(), interrupted]);
              throwIfInterrupted();
            } catch (error) {
              if (error instanceof ProviderRequestUnknownError) throw error;
              throw new ProviderRequestUnknownError();
            }
            if (result.done) break;
            length += result.value.byteLength;
            if (length > 512_000) {
              controller.abort();
              throw new ProviderRequestUnknownError();
            }
            parts.push(result.value);
          }
        }
        throwIfInterrupted();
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
        if (error instanceof ProviderRequestNotStartedError) throw error;
        if (error instanceof ProviderRequestUnknownError) throw error;
        if (error instanceof ProviderRedirectRejectedError) throw error;
        if (fetchInvoked) throw new ProviderRequestUnknownError();
        if (controller.signal.aborted) throw new ProviderRequestUnknownError();
        // This path is only for failures after invocation; never expose URL or headers.
        throw new ProviderRequestUnknownError();
      } finally {
        clearTimeout(timeout);
        callerAbortSignal?.removeEventListener("abort", interrupt);
        if (controller.signal.aborted && reader) {
          try {
            void reader.cancel().catch(() => undefined);
          } catch {
            // Cancellation is best effort and must not delay the bounded result.
          }
        } else if (controller.signal.aborted && responseForCleanup) {
          cancelBody(responseForCleanup.body);
        }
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
