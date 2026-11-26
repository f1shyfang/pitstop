import "server-only";
import { IdentityError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import {
  PROVIDER_FETCH_PATH,
  PROVIDER_FETCH_REQUEST_CAP_MS,
  providerFetchRange,
} from "@/modules/creative/application/provider-fetch-contract";
import { createR2PrivateMediaStorageFromEnv } from "@/modules/creative/infrastructure/media/r2-private-storage";
import { providerFetchConfiguration } from "@/modules/creative/infrastructure/provider-fetch-configuration";
import { createProviderFetchMediaReader } from "@/modules/creative/infrastructure/provider-fetch-media";
import {
  authorizeProviderFetchToken,
  closeProviderFetchAuthority,
} from "@/modules/creative/infrastructure/provider-fetch-token";
import { publishingKeyringFromEnvironment } from "@/modules/publishing/infrastructure/secrets";
import { serveInstagramProviderMedia } from "./instagram-provider-fetch-runtime";

/** Fixed anonymous transport endpoint; its encrypted bearer capability is the
 * sole entry authority. No caller tenant/media/provider URL is accepted. */
export async function serveProviderMedia(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (
    url.pathname !== PROVIDER_FETCH_PATH ||
    !["GET", "HEAD"].includes(request.method)
  )
    return new Response(null, {
      status: 404,
      headers: { "cache-control": "private, no-store" },
    });
  const pairs = Array.from(url.searchParams.entries()),
    token = url.searchParams.get("t");
  if (
    pairs.length !== 1 ||
    pairs[0]?.[0] !== "t" ||
    !token ||
    token.length > 8192
  )
    return new Response(null, {
      status: 401,
      headers: { "cache-control": "private, no-store" },
    });
  if (token.startsWith("ig1."))
    return serveInstagramProviderMedia(request, token);
  const config = providerFetchConfiguration(),
    keyring = publishingKeyringFromEnvironment();
  if (!config || !keyring)
    return new Response(null, {
      status: 503,
      headers: { "cache-control": "private, no-store" },
    });
  if (
    url.origin !== config.origin ||
    url.origin + url.pathname !== config.prefix ||
    url.username ||
    url.password ||
    url.hash
  )
    return new Response(null, {
      status: 401,
      headers: { "cache-control": "private, no-store" },
    });
  let handle: Awaited<ReturnType<typeof authorizeProviderFetchToken>>;
  try {
    handle = await authorizeProviderFetchToken(keyring, token, config.origin);
  } catch {
    return new Response(null, {
      status: 401,
      headers: { "cache-control": "private, no-store" },
    });
  }
  const controller = new AbortController(),
    deadlineAtMs = Date.now() + PROVIDER_FETCH_REQUEST_CAP_MS,
    budget = { deadlineAtMs, signal: controller.signal };
  let closed = false,
    bodyController: ReadableStreamDefaultController<Uint8Array> | null = null,
    timer: ReturnType<typeof setTimeout> | undefined;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    request.signal.removeEventListener("abort", abort);
    controller.abort();
    closeProviderFetchAuthority(handle);
  };
  const abort = () => {
    if (closed) return;
    controller.abort();
    try {
      bodyController?.error(new Error("provider_fetch_aborted"));
    } finally {
      close();
    }
  };
  request.signal.addEventListener("abort", abort, { once: true });
  timer = setTimeout(abort, PROVIDER_FETCH_REQUEST_CAP_MS);
  if (request.signal.aborted) abort();
  try {
    const storage = createR2PrivateMediaStorageFromEnv();
    if (!storage)
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "Private media storage is unavailable.",
      );
    const reader = createProviderFetchMediaReader(getDb(), storage),
      capability = serviceCapabilityForCli("publishing.jobs.run"),
      facts = await reader.authorize(capability, handle, budget);
    let range: ReturnType<typeof providerFetchRange>;
    try {
      range = providerFetchRange(request.headers.get("range"), facts.byteSize);
    } catch {
      close();
      return new Response(null, {
        status: 416,
        headers: {
          "content-range": `bytes */${facts.byteSize}`,
          "cache-control": "private, no-store",
        },
      });
    }
    const headers = new Headers({
      "content-type": "video/mp4",
      "content-length": String(range.endExclusive - range.start),
      "accept-ranges": "bytes",
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
      etag: `"${facts.checksumSha256}"`,
    });
    if (range.partial)
      headers.set(
        "content-range",
        `bytes ${range.start}-${range.endExclusive - 1}/${facts.byteSize}`,
      );
    if (request.method === "HEAD") {
      await reader.read(
        capability,
        handle,
        range.start,
        Math.min(range.endExclusive, range.start + 1),
        budget,
      );
      close();
      return new Response(null, { status: range.partial ? 206 : 200, headers });
    }
    let offset = range.start;
    const body = new ReadableStream<Uint8Array>(
      {
        start(stream) {
          bodyController = stream;
          if (closed) stream.error(new Error("provider_fetch_aborted"));
        },
        async pull(stream) {
          try {
            if (offset >= range.endExclusive) {
              stream.close();
              close();
              return;
            }
            const end = Math.min(range.endExclusive, offset + 8 * 1024 * 1024),
              bytes = await reader.read(
                capability,
                handle,
                offset,
                end,
                budget,
              );
            if (controller.signal.aborted)
              throw new Error("provider_fetch_aborted");
            stream.enqueue(bytes);
            offset = end;
            if (offset === range.endExclusive) {
              stream.close();
              close();
            }
          } catch (error) {
            stream.error(error);
            close();
          }
        },
        cancel() {
          close();
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { status: range.partial ? 206 : 200, headers });
  } catch (error) {
    const wasAborted = controller.signal.aborted;
    close();
    return new Response(null, {
      status:
        error instanceof IdentityError ? error.status : wasAborted ? 504 : 503,
      headers: { "cache-control": "private, no-store" },
    });
  }
}
