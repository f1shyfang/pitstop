import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./creative-runner.mjs";

const env = {
  CREATIVE_RUNNER_URL: "http://127.0.0.1:3000/api/internal/creative/runner",
  INTERNAL_JOB_TOKEN: "a".repeat(32),
};

test("invokes the authenticated scheduler with bounded batches and no redirects", async () => {
  let requests = 0;
  const result = await run(
    ["--", "--batches", "3", "--limit", "2"],
    env,
    async (url, input) => {
      requests++;
      assert.equal(url.href, env.CREATIVE_RUNNER_URL);
      assert.equal(
        input.headers.authorization,
        `Bearer ${env.INTERNAL_JOB_TOKEN}`,
      );
      assert.equal(input.redirect, "error");
      assert.deepEqual(JSON.parse(input.body), { limit: 2 });
      return Response.json({ data: { claimed: 1, completed: 0 } });
    },
  );
  assert.equal(requests, 3);
  assert.equal(result, 0);
});
test("rejects unsafe endpoints, invalid options and missing credentials before dispatch", async () => {
  let calls = 0;
  const send = () => {
    calls++;
  };
  for (const args of [
    ["--limit", "1"],
    ["--limit", "21"],
    ["--limit", "2", "--limit", "3"],
    ["--batches", "0"],
    ["--batches"],
    ["--workspace", "1"],
  ])
    assert.equal(await run(args, env, send), 2);
  for (const CREATIVE_RUNNER_URL of [
    "http://remote.example/api/internal/creative/runner",
    "https://remote.example/other",
    `${env.CREATIVE_RUNNER_URL}?key=x`,
  ])
    assert.equal(await run([], { ...env, CREATIVE_RUNNER_URL }, send), 2);
  assert.equal(await run([], { ...env, INTERNAL_JOB_TOKEN: "" }, send), 2);
  assert.equal(calls, 0);
});
test("stops on the first failed or malformed response", async () => {
  for (const response of [
    new Response(null, { status: 500 }),
    Response.json({ data: {} }),
  ]) {
    let calls = 0;
    assert.equal(
      await run(["--batches", "20"], env, async () => {
        calls++;
        return response;
      }),
      1,
    );
    assert.equal(calls, 1);
  }
});

test("one batch remains valid with the minimum shared capacity", async () => {
  let calls = 0;
  assert.equal(
    await run(["--batches", "1", "--limit", "2"], env, async (_, input) => {
      calls++;
      assert.equal(JSON.parse(input.body).limit, 2);
      return Response.json({ data: { claimed: 2, completed: 1 } });
    }),
    0,
  );
  assert.equal(calls, 1);
});

test("stops before a second batch when the scheduler deadline expires", async (t) => {
  const expired = AbortSignal.abort(
    new DOMException("Deadline", "TimeoutError"),
  );
  const timeout = t.mock.method(AbortSignal, "timeout", () => expired);
  const send = t.mock.fn(async (_url, init) => {
    init.signal.throwIfAborted();
    return Response.json({ data: { claimed: 0, completed: 0 } });
  });
  assert.equal(await run(["--batches", "2"], env, send), 1);
  assert.equal(send.mock.callCount(), 1);
  assert.deepEqual(
    timeout.mock.calls.map((call) => call.arguments),
    [[135000]],
  );
});
