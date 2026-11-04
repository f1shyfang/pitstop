import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import worker from "./worker.mjs";

const originalFetch = globalThis.fetch;
const originalInfo = console.info;
const originalError = console.error;
const env = { INTERNAL_JOB_TOKEN: "synthetic-scheduler-token-0123456789" };
afterEach(() => {
  globalThis.fetch = originalFetch;
  console.info = originalInfo;
  console.error = originalError;
});

test("HTTP requests cannot invoke jobs", async () => {
  globalThis.fetch = () => assert.fail("Unexpected invocation");
  assert.equal(
    (await worker.fetch(new Request("https://example.com"))).status,
    404,
  );
});

test("missing credentials prevent every outbound request", async () => {
  globalThis.fetch = () => assert.fail("Unexpected invocation");
  await assert.rejects(worker.scheduled({}, {}), /not configured/);
});

test("both independent runners receive fixed HTTPS requests with no redirects", async () => {
  const calls = [];
  const logs = [];
  console.info = (...args) => logs.push(args);
  globalThis.fetch = async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, "manual");
    assert.equal(options.method, "POST");
    assert.equal(
      options.headers.Authorization,
      `Bearer ${env.INTERNAL_JOB_TOKEN}`,
    );
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(
      url.includes("refresh-jobs") ? { data: { failed: 0 } } : { failed: 0 },
    );
  };
  await worker.scheduled({}, env);
  assert.deepEqual(calls.sort(), [
    "https://slowlane.michaelfeng.me/api/internal/brand/refresh-jobs",
    "https://slowlane.michaelfeng.me/api/internal/creative/media-recovery",
  ]);
  assert.equal(logs.length, 2);
  assert.ok(!JSON.stringify(logs).includes(env.INTERNAL_JOB_TOKEN));
});

test("one failure does not suppress the other runner or expose provider errors", async () => {
  let calls = 0;
  console.info = () => {};
  globalThis.fetch = async (url) => {
    calls++;
    if (url.includes("refresh-jobs")) throw new Error(env.INTERNAL_JOB_TOKEN);
    return Response.json({ failed: 0 });
  };
  await assert.rejects(worker.scheduled({}, env), {
    message: "A Brand job invocation failed.",
  });
  assert.equal(calls, 2);
});

test("oversized bodies are cancelled and reported as schedule failures", async () => {
  let cancelled = 0;
  console.info = () => {};
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(16_385));
        },
        cancel() {
          cancelled++;
        },
      }),
    );
  await assert.rejects(worker.scheduled({}, env), /invocation failed/);
  assert.equal(cancelled, 2);
});

test("non-2xx and failed-work responses fail the scheduled invocation", async () => {
  console.info = () => {};
  globalThis.fetch = async (url) =>
    url.includes("refresh-jobs")
      ? new Response("private provider detail", { status: 503 })
      : Response.json({ failed: 1 });
  await assert.rejects(worker.scheduled({}, env), {
    message: "A Brand job invocation failed.",
  });
});

test("redirect responses are rejected without forwarding credentials", async () => {
  let calls = 0;
  console.error = () => {};
  globalThis.fetch = async (_url, options) => {
    calls++;
    assert.equal(options.redirect, "manual");
    return new Response(null, {
      status: 307,
      headers: { Location: "https://example.com/redirect-target" },
    });
  };
  await assert.rejects(worker.scheduled({}, env), /invocation failed/);
  assert.equal(calls, 2);
});
