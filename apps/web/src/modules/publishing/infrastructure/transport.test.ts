import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createProviderTransport,
  ProviderRequestNotStartedError,
  ProviderRequestUnknownError,
} from "./transport";

const url = "https://youtube.googleapis.com/youtube/v3/videos";

afterEach(() => vi.useRealTimers());

describe("bounded provider transport", () => {
  it("preserves defaults and caps the per-request budget without a one-second floor", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetcher = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal as AbortSignal;
      return new Promise<Response>(() => undefined);
    });
    const defaultRequest = createProviderTransport(
      fetcher as typeof fetch,
    ).request("youtube", { url });
    const defaultFailure = expect(defaultRequest).rejects.toBeInstanceOf(
      ProviderRequestUnknownError,
    );
    await vi.advanceTimersByTimeAsync(14_999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await defaultFailure;
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);

    const fastFetcher = vi.fn(async () => new Response(null));
    await createProviderTransport(fastFetcher as typeof fetch).request(
      "youtube",
      {
        url,
        timeoutMs: 100,
      },
    );
    expect(vi.getTimerCount()).toBe(0);

    const capped = createProviderTransport(fetcher as typeof fetch).request(
      "youtube",
      { url, timeoutMs: 50_000 },
    );
    const cappedFailure = expect(capped).rejects.toBeInstanceOf(
      ProviderRequestUnknownError,
    );
    await vi.advanceTimersByTimeAsync(19_999);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await cappedFailure;
  });

  it("shares one absolute deadline across calls and never dispatches expired or cancelled work", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(new Response(null))
      .mockImplementation(() => new Promise<Response>(() => undefined));
    const transport = createProviderTransport(fetcher as typeof fetch, {
      deadlineAtMs: Date.now() + 500,
    });
    await transport.request("youtube", { url });
    await vi.advanceTimersByTimeAsync(300);
    const second = transport.request("youtube", { url });
    const secondFailure = expect(second).rejects.toBeInstanceOf(
      ProviderRequestUnknownError,
    );
    await vi.advanceTimersByTimeAsync(199);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    await secondFailure;
    await expect(transport.request("youtube", { url })).rejects.toBeInstanceOf(
      ProviderRequestNotStartedError,
    );
    expect(fetcher).toHaveBeenCalledTimes(2);

    const alreadyCancelled = new AbortController();
    alreadyCancelled.abort();
    const cancelledFetch = vi.fn(async () => new Response(null));
    await expect(
      createProviderTransport(cancelledFetch as typeof fetch, {
        callerAbortSignal: alreadyCancelled.signal,
      }).request("youtube", { url }),
    ).rejects.toBeInstanceOf(ProviderRequestNotStartedError);
    expect(cancelledFetch).not.toHaveBeenCalled();
  });

  it("rejects invalid numeric budgets before dispatch", async () => {
    const fetcher = vi.fn(async () => new Response(null));
    expect(() =>
      createProviderTransport(fetcher as typeof fetch, {
        deadlineAtMs: Infinity,
      }),
    ).toThrow(/finite number/);
    const transport = createProviderTransport(fetcher as typeof fetch);
    for (const timeoutMs of [0, -1, NaN, Infinity]) {
      await expect(
        transport.request("youtube", { url, timeoutMs }),
      ).rejects.toThrow(/finite positive number/);
    }
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("returns unknown when the envelope expires inside fetch invocation, including a null body", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const fetcher = vi.fn((_url: RequestInfo | URL, init?: RequestInit) => {
      signal = init?.signal as AbortSignal;
      vi.advanceTimersByTime(25);
      return Promise.resolve(new Response(null));
    });
    const request = createProviderTransport(fetcher as typeof fetch).request(
      "youtube",
      { url, timeoutMs: 25 },
    );
    await expect(request).rejects.toBeInstanceOf(ProviderRequestUnknownError);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("marks synchronous and asynchronous mutation failures unknown and sanitizes them", async () => {
    const secretUrl = "https://upload.youtube.com/session?token=private-value";
    for (const fetcher of [
      (() => {
        throw new Error(secretUrl);
      }) as typeof fetch,
      (async () => {
        throw new Error(secretUrl);
      }) as typeof fetch,
    ]) {
      await expect(
        createProviderTransport(fetcher).request("youtube", {
          url: secretUrl,
          method: "PUT",
          token: "private-value",
        }),
      ).rejects.toBeInstanceOf(ProviderRequestUnknownError);
      try {
        await createProviderTransport(fetcher).request("youtube", {
          url: secretUrl,
          method: "PUT",
          token: "private-value",
        });
      } catch (error) {
        expect(String(error)).not.toContain("private-value");
      }
    }
  });

  it("bounds stalled headers and body reads even when injected work ignores abort", async () => {
    vi.useFakeTimers();
    const lateFetch = vi.fn(
      () =>
        new Promise<Response>((_resolve, reject) => {
          setTimeout(() => reject(new Error("late secret failure")), 5_000);
        }),
    );
    const headers = createProviderTransport(lateFetch as typeof fetch).request(
      "youtube",
      { url, timeoutMs: 100 },
    );
    const headersFailure = expect(headers).rejects.toBeInstanceOf(
      ProviderRequestUnknownError,
    );
    await vi.advanceTimersByTimeAsync(100);
    await headersFailure;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(vi.getTimerCount()).toBe(0);

    let bodyCancelled!: () => void;
    const bodyCancellation = new Promise<void>((resolve) => {
      bodyCancelled = resolve;
    });
    const stalledBody = new ReadableStream<Uint8Array>({
      pull: () => undefined,
      cancel: () => {
        bodyCancelled();
        return Promise.reject(new Error("late cancel failure"));
      },
    });
    const bodyFetcher = vi.fn(async () => new Response(stalledBody));
    const body = createProviderTransport(bodyFetcher as typeof fetch).request(
      "youtube",
      { url, timeoutMs: 75 },
    );
    const bodyFailure = expect(body).rejects.toBeInstanceOf(
      ProviderRequestUnknownError,
    );
    await vi.advanceTimersByTimeAsync(75);
    await bodyFailure;
    await bodyCancellation;
    await vi.runAllTimersAsync();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a late response body when an uncooperative fetch resolves after timeout", async () => {
    vi.useFakeTimers();
    let bodyCancelled!: () => void;
    const bodyCancellation = new Promise<void>((resolve) => {
      bodyCancelled = resolve;
    });
    const lateBody = new ReadableStream<Uint8Array>({
      cancel: () => bodyCancelled(),
    });
    const fetcher = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          setTimeout(() => resolve(new Response(lateBody)), 100);
        }),
    );
    const request = createProviderTransport(fetcher as typeof fetch).request(
      "youtube",
      { url, timeoutMs: 25 },
    );
    const failure = expect(request).rejects.toBeInstanceOf(
      ProviderRequestUnknownError,
    );
    await vi.advanceTimersByTimeAsync(25);
    await failure;
    await vi.advanceTimersByTimeAsync(75);
    await bodyCancellation;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a rejected redirect body without awaiting its cleanup", async () => {
    let bodyCancelled!: () => void;
    const bodyCancellation = new Promise<void>((resolve) => {
      bodyCancelled = resolve;
    });
    const redirectBody = new ReadableStream<Uint8Array>({
      cancel: () => {
        bodyCancelled();
        return Promise.reject(new Error("late redirect cleanup failure"));
      },
    });
    const fetcher = vi.fn(
      async () => new Response(redirectBody, { status: 302 }),
    );
    await expect(
      createProviderTransport(fetcher as typeof fetch).request("youtube", {
        url,
      }),
    ).rejects.toThrow("Provider redirect was rejected.");
    await bodyCancellation;
  });

  it("classifies caller cancellation during body consumption as unknown", async () => {
    vi.useFakeTimers();
    let reportReadStarted!: () => void;
    const readStarted = new Promise<void>((resolve) => {
      reportReadStarted = resolve;
    });
    const stalledBody = new ReadableStream<Uint8Array>({
      pull: () => {
        reportReadStarted();
        return new Promise<void>(() => undefined);
      },
    });
    const controller = new AbortController();
    const fetcher = vi.fn(async () => new Response(stalledBody));
    const request = createProviderTransport(fetcher as typeof fetch, {
      callerAbortSignal: controller.signal,
    }).request("youtube", { url });
    const failure = expect(request).rejects.toBeInstanceOf(
      ProviderRequestUnknownError,
    );
    await readStarted;
    controller.abort();
    await failure;
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not return an already-ready body read after caller cancellation", async () => {
    const controller = new AbortController();
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new Uint8Array([1]));
        stream.close();
        queueMicrotask(() => controller.abort());
      },
    });
    const fetcher = vi.fn(async () => new Response(body));
    await expect(
      createProviderTransport(fetcher as typeof fetch, {
        callerAbortSignal: controller.signal,
      }).request("youtube", { url }),
    ).rejects.toBeInstanceOf(ProviderRequestUnknownError);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("keeps URL and bounded HTTP redirect failures distinct", async () => {
    vi.useFakeTimers();
    const stalledRedirectBody = new ReadableStream<Uint8Array>({
      pull: () => new Promise<void>(() => undefined),
    });
    const fetcher = vi.fn(
      async () => new Response(stalledRedirectBody, { status: 302 }),
    );
    const transport = createProviderTransport(fetcher as typeof fetch);
    await expect(
      transport.request("youtube", { url: "https://example.com/" }),
    ).rejects.toThrow(/fixed host allowlist/);
    const redirect = transport.request("youtube", { url, timeoutMs: 25 });
    const redirectFailure = expect(redirect).rejects.toThrow(
      "Provider redirect was rejected.",
    );
    await vi.advanceTimersByTimeAsync(25);
    await redirectFailure;
    expect(vi.getTimerCount()).toBe(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
