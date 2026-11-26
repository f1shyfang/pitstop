import "server-only";
import { IdentityError } from "@/lib/api/errors";
import { getDb } from "@/lib/db";
import { serviceCapabilityForCli } from "@/lib/jobs/service";
import { providerFetchRange } from "@/modules/creative/application/provider-fetch-contract";
import { publishingKeyringFromEnvironment } from "@/modules/publishing/infrastructure/secrets";
import { createInstagramCopyBudget } from "./instagram-copy-budget";
import {
  INSTAGRAM_FETCH_PATH,
  instagramFetchConfiguration,
} from "./instagram-provider-fetch-configuration";
import { createInstagramProviderMediaReader } from "./instagram-provider-fetch-media";
import {
  authorizeInstagramProviderFetchToken,
  closeInstagramProviderFetchAuthority,
  type InstagramProviderFetchAuthority,
} from "./instagram-provider-fetch-token";
export async function serveInstagramProviderMedia(
  request: Request,
  token: string,
): Promise<Response> {
  const ownController = new AbortController(),
    signal = AbortSignal.any([request.signal, ownController.signal]),
    budget = createInstagramCopyBudget(signal, 25_000);
  const headers = { "cache-control": "private, no-store" };
  let mediaReader:
    | ReturnType<typeof createInstagramProviderMediaReader>
    | undefined;
  let handle: InstagramProviderFetchAuthority | undefined,
    bodyController: ReadableStreamDefaultController<Uint8Array> | undefined,
    closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    budget.signal.removeEventListener("abort", abort);
    ownController.abort();
    if (handle) {
      mediaReader?.close(handle);
      closeInstagramProviderFetchAuthority(handle);
    }
  };
  const abort = () => {
    try {
      bodyController?.error(new Error("instagram_fetch_aborted"));
    } finally {
      close();
    }
  };
  budget.signal.addEventListener("abort", abort, { once: true });
  try {
    budget.remaining();
    const url = new URL(request.url),
      config = instagramFetchConfiguration(),
      keyring = publishingKeyringFromEnvironment();
    if (!config || !keyring) {
      close();
      return new Response(null, { status: 503, headers });
    }
    if (
      url.pathname !== INSTAGRAM_FETCH_PATH ||
      url.origin !== config.origin ||
      url.username ||
      url.password ||
      url.hash ||
      !["GET", "HEAD"].includes(request.method)
    ) {
      close();
      return new Response(null, { status: 401, headers });
    }
    const query = [...url.searchParams];
    if (
      query.length !== 1 ||
      query[0][0] !== "t" ||
      query[0][1] !== token ||
      !token.startsWith("ig1.")
    ) {
      close();
      return new Response(null, { status: 401, headers });
    }
    handle = await authorizeInstagramProviderFetchToken(
      keyring,
      token,
      config.origin,
    );
    budget.remaining();
    const reader = createInstagramProviderMediaReader(getDb());
    mediaReader = reader;
    const cap = serviceCapabilityForCli("publishing.jobs.run"),
      facts = await reader.authorize(cap, handle, budget);
    let range: ReturnType<typeof providerFetchRange>;
    try {
      range = providerFetchRange(request.headers.get("range"), facts.byteSize);
    } catch {
      close();
      return new Response(null, {
        status: 416,
        headers: { ...headers, "content-range": `bytes */${facts.byteSize}` },
      });
    }
    const responseHeaders = new Headers({
      ...headers,
      "content-type": "video/mp4",
      "content-length": String(range.endExclusive - range.start),
      "accept-ranges": "bytes",
      "x-content-type-options": "nosniff",
      etag: `"${facts.checksumSha256}"`,
    });
    if (range.partial)
      responseHeaders.set(
        "content-range",
        `bytes ${range.start}-${range.endExclusive - 1}/${facts.byteSize}`,
      );
    if (request.method === "HEAD") {
      await reader.read(
        cap,
        handle,
        range.start,
        Math.min(range.endExclusive, range.start + 1),
        budget,
      );
      close();
      return new Response(null, {
        status: range.partial ? 206 : 200,
        headers: responseHeaders,
      });
    }
    let offset = range.start;
    const authority = handle;
    const body = new ReadableStream<Uint8Array>(
      {
        start(controller) {
          bodyController = controller;
          if (closed) controller.error(new Error("instagram_fetch_aborted"));
        },
        async pull(controller) {
          try {
            if (offset >= range.endExclusive) {
              controller.close();
              close();
              return;
            }
            const end = Math.min(range.endExclusive, offset + 8 * 1024 * 1024),
              bytes = await reader.read(cap, authority, offset, end, budget);
            budget.remaining();
            if (closed) throw new Error("instagram_fetch_aborted");
            controller.enqueue(bytes);
            offset = end;
            if (offset === range.endExclusive) {
              controller.close();
              close();
            }
          } catch (error) {
            controller.error(error);
            close();
          }
        },
        cancel() {
          close();
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, {
      status: range.partial ? 206 : 200,
      headers: responseHeaders,
    });
  } catch (error) {
    const aborted = budget.signal.aborted;
    close();
    return new Response(null, {
      status:
        error instanceof IdentityError ? error.status : aborted ? 504 : 503,
      headers,
    });
  }
}
