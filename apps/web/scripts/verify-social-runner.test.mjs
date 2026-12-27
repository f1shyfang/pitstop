import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { run } from "./verify-social-runner.mjs";

const origin = "https://staging.example.test";
const args = ["--verify-staging"];
const headers = { "cache-control": "no-store" };
const denied = () =>
  Response.json(
    { error: { code: "UNAUTHENTICATED" } },
    { status: 401, headers },
  );
const ok = (data = { claimed: 2, completed: 1 }, requestId = randomUUID()) =>
  Response.json({ data, meta: { requestId } }, { headers });
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "runner-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const env = {
    VERIFY_SOCIAL_STAGE_HOST: "staging.example.test",
    VERIFY_SOCIAL_STAGE_ORIGIN: origin,
    CREATIVE_RUNNER_URL: `${origin}/api/internal/creative/runner`,
    INTERNAL_JOB_SCOPES: "creative.jobs.run",
    INTERNAL_JOB_TOKEN: "synthetic-token-".repeat(3),
    VERIFY_SOCIAL_SPEND_APPROVED: "YES",
    VERIFY_SOCIAL_EVIDENCE_DIR: join(dir, "evidence"),
    VERIFY_SOCIAL_INTERVAL_SECONDS: "10",
    SOCIAL_HEALTH_MAX_AGE_SECONDS: "60",
  };
  const requests = [];
  let ms = 0;
  const tick = (duration) => {
    ms += duration;
  };
  const io = {
    now: () => ms,
    sleep: async (duration) => tick(duration),
    send: async (url, init) => {
      requests.push({ url, init, ms });
      tick(50);
      return requests.length === 1 ? denied() : ok();
    },
  };
  return {
    env,
    io,
    requests,
    tick,
    report: async () =>
      JSON.parse(
        await readFile(
          join(env.VERIFY_SOCIAL_EVIDENCE_DIR, "runner.json"),
          "utf8",
        ),
      ),
  };
}

test("requires explicit staging approval, exact HTTPS pins, scoped auth and a safe cadence before sending", async (t) => {
  const { env, io, requests } = await fixture(t);
  for (const flags of [[], ["--limit", "2"], [...args, "--limit", "20"]])
    assert.equal(await run(flags, env, io), 2);
  for (const changes of [
    { VERIFY_SOCIAL_SPEND_APPROVED: "NO" },
    { INTERNAL_JOB_SCOPES: "creative.jobs.run,brand.jobs.run" },
    { INTERNAL_JOB_TOKEN: "short" },
    { INTERNAL_JOB_TOKEN: `${env.INTERNAL_JOB_TOKEN}\n` },
    { VERIFY_SOCIAL_STAGE_HOST: "other.test" },
    { VERIFY_SOCIAL_STAGE_ORIGIN: "http://staging.example.test" },
    {
      VERIFY_SOCIAL_STAGE_HOST: "app.example.com",
      VERIFY_SOCIAL_STAGE_ORIGIN: "https://app.example.com",
      CREATIVE_RUNNER_URL:
        "https://app.example.com/api/internal/creative/runner",
    },
    { CREATIVE_RUNNER_URL: `${env.CREATIVE_RUNNER_URL}?token=1` },
    { CREATIVE_RUNNER_URL: `${origin}/api/other` },
    {
      CREATIVE_RUNNER_URL:
        "https://user@staging.example.test/api/internal/creative/runner",
    },
    { NODE_TLS_REJECT_UNAUTHORIZED: "0" },
    { VERCEL_ENV: "production" },
    { VERIFY_SOCIAL_EVIDENCE_DIR: "relative" },
    { VERIFY_SOCIAL_INTERVAL_SECONDS: "0" },
    { VERIFY_SOCIAL_INTERVAL_SECONDS: "31" },
    { SOCIAL_HEALTH_MAX_AGE_SECONDS: "10" },
    { SOCIAL_HEALTH_MAX_AGE_SECONDS: "NaN" },
  ])
    assert.equal(await run(args, { ...env, ...changes }, io), 2);
  assert.equal(requests.length, 0);
});

test("observes denial then three bounded authenticated batches without redirects or overlapping starts", async (t) => {
  const { env, io, requests, report } = await fixture(t);
  assert.equal(await run(args, env, io), 0);
  assert.equal(requests.length, 4);
  for (const [i, { url, init }] of requests.entries()) {
    assert.equal(String(url), env.CREATIVE_RUNNER_URL);
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.equal(
      init.headers.authorization,
      i ? `Bearer ${env.INTERNAL_JOB_TOKEN}` : undefined,
    );
    assert.deepEqual(JSON.parse(init.body), { limit: i ? 2 : 1 });
    assert.ok(init.signal instanceof AbortSignal);
  }
  assert.deepEqual(
    requests.slice(1).map((r) => r.ms),
    [50, 10051, 20051],
  );
  const record = await report();
  assert.equal(record.outcome, "OBSERVED");
  assert.equal(record.denialElapsedMs, 50);
  assert.deepEqual(record.totals, { claimed: 6, completed: 3 });
  assert.deepEqual(
    record.samples.map((s) => s.elapsedMs),
    [50, 50, 50],
  );
  assert.equal(JSON.stringify(record).includes(env.INTERNAL_JOB_TOKEN), false);
  assert.equal(await run(args, env, io), 2);
  assert.equal(requests.length, 4);
});

test("stops before sending a credential unless a real unauthenticated response is observed", async (t) => {
  for (const reply of [
    ok(),
    new Response(null, { status: 302 }),
    Response.json({ error: { code: "FORBIDDEN" } }, { status: 401, headers }),
  ]) {
    const { env, io, report } = await fixture(t);
    let calls = 0;
    io.send = async () => {
      calls++;
      return reply;
    };
    assert.equal(await run(args, env, io), 1);
    assert.equal(calls, 1);
    assert.equal((await report()).outcome, "FAILED");
  }
});

test("stops at a bad status, malformed or unbounded counters, invalid caching and oversized replies", async (t) => {
  for (const reply of [
    denied(),
    new Response(null, { status: 307 }),
    Response.json({ error: { code: "FORBIDDEN" } }, { status: 403, headers }),
    Object.defineProperty(ok(), "redirected", { value: true }),
    ok({ claimed: 3, completed: 0 }),
    ok({ claimed: 1, completed: 2 }),
    ok({ claimed: -1, completed: 0 }),
    ok({ claimed: 1, completed: 0.5 }),
    ok({ claimed: 1, completed: 0, private: "x" }),
    Response.json({ data: { claimed: 0, completed: 0 } }),
    ok({ claimed: 0, completed: 0, detail: "x".repeat(8192) }),
  ]) {
    const { env, io, report } = await fixture(t);
    let calls = 0;
    io.send = async () => (++calls === 1 ? denied() : reply);
    assert.equal(await run(args, env, io), 1);
    assert.equal(calls, 2);
    assert.deepEqual((await report()).samples, []);
  }
});

test("rejects replayed responses and does not treat idle counters as queue drain evidence", async (t) => {
  const { env, io, report } = await fixture(t);
  const id = randomUUID();
  let calls = 0;
  io.send = async () =>
    ++calls === 1 ? denied() : ok({ claimed: 0, completed: 0 }, id);
  assert.equal(await run(args, env, io), 1);
  assert.equal(calls, 3);
  assert.deepEqual((await report()).totals, { claimed: 0, completed: 0 });
});

test("fails closed on timeouts, late starts and ambiguous transport failures without retry or secret disclosure", async (t) => {
  for (const fault of ["timeout", "cadence", "transport"]) {
    const { env, io, tick, report } = await fixture(t);
    let calls = 0;
    io.send = async () => {
      if (++calls === 1) return denied();
      if (fault === "timeout") tick(10000);
      if (fault === "transport") throw new Error(env.INTERNAL_JOB_TOKEN);
      return ok();
    };
    io.sleep = async (ms) => tick(ms + 5000);
    assert.equal(await run(args, env, io), 1);
    assert.equal(calls, 2);
    const record = await report();
    assert.equal(record.outcome, "FAILED");
    assert.equal(
      JSON.stringify(record).includes(env.INTERNAL_JOB_TOKEN),
      false,
    );
  }
});
