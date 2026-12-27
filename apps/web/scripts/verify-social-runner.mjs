import { mkdir, realpath, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";

const route = "/api/internal/creative/runner";
const batches = 3;
const limit = 2;

function check(ok) {
  if (!ok) throw new Error("Runner verification stopped.");
}

async function configure(args, env) {
  const host = env.VERIFY_SOCIAL_STAGE_HOST;
  const origin = env.VERIFY_SOCIAL_STAGE_ORIGIN;
  const token = env.INTERNAL_JOB_TOKEN;
  const destination = env.VERIFY_SOCIAL_EVIDENCE_DIR;
  const interval = env.VERIFY_SOCIAL_INTERVAL_SECONDS;
  const health = env.SOCIAL_HEALTH_MAX_AGE_SECONDS;
  check(
    args.length === 1 &&
      args[0] === "--verify-staging" &&
      env.VERIFY_SOCIAL_SPEND_APPROVED === "YES" &&
      env.VERCEL_ENV !== "production" &&
      env.NODE_TLS_REJECT_UNAUTHORIZED !== "0" &&
      env.INTERNAL_JOB_SCOPES === "creative.jobs.run" &&
      /^[\x21-\x7e]{32,256}$/.test(token ?? "") &&
      host &&
      host.length <= 253 &&
      /^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(host) &&
      /(^|[.-])(stage|staging|preview|test)([.-]|$)/.test(host) &&
      !/(^|[.-])(localhost|local|prod|production)([.-]|$)/.test(host) &&
      origin === `https://${host}` &&
      new URL(origin).hostname === host &&
      env.CREATIVE_RUNNER_URL === origin + route &&
      destination &&
      isAbsolute(destination) &&
      /^(?:[2-9]|[12]\d|30)$/.test(interval ?? "") &&
      /^[1-9]\d{0,9}$/.test(health ?? "") &&
      Number(health) <= 2147483647 &&
      Number(health) >= 2 * Number(interval),
  );
  // A fresh private directory fences retries after an ambiguous interruption.
  const root = await realpath(
    fileURLToPath(new URL("../../../", import.meta.url)),
  );
  const output = join(
    await realpath(dirname(destination)),
    basename(destination),
  );
  check(output !== root && !output.startsWith(root + sep));
  await mkdir(output, { mode: 0o700 });
  return {
    url: origin + route,
    token,
    intervalMs: Number(interval) * 1000,
    output,
  };
}

// Never retain raw replies or exception details in the evidence file.
async function readReply(response) {
  check(
    !response.redirected &&
      response.headers.get("cache-control") === "no-store" &&
      /^application\/json(?:;|$)/i.test(
        response.headers.get("content-type") ?? "",
      ) &&
      response.body,
  );
  const bytes = [];
  for await (const part of response.body) {
    check(bytes.length + part.length <= 2048);
    bytes.push(...part);
  }
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes)),
  );
}

export async function run(
  args,
  env,
  io = { send: fetch, now: () => performance.now(), sleep },
) {
  let config;
  try {
    config = await configure(args, env);
  } catch {
    return 2;
  }
  const { url, token, intervalMs, output } = config;
  const report = {
    startedAt: new Date().toISOString(),
    intervalMs,
    limit,
    denialObserved: false,
    denialElapsedMs: null,
    firstBatchAt: null,
    samples: [],
    totals: { claimed: 0, completed: 0 },
    outcome: "FAILED",
  };
  async function post(authorized) {
    const start = io.now();
    const signal = AbortSignal.timeout(intervalMs);
    const response = await io.send(url, {
      method: "POST",
      redirect: "error",
      credentials: "omit",
      cache: "no-store",
      signal,
      headers: {
        "content-type": "application/json",
        ...(authorized ? { authorization: `Bearer ${token}` } : {}),
      },
      // Use an invalid shared limit for the unauthenticated control. The
      // server must authenticate before it considers the batch size.
      body: JSON.stringify({ limit: authorized ? limit : 1 }),
    });
    check(
      (!response.url || response.url === url) &&
        response.status === (authorized ? 200 : 401),
    );
    const reply = await readReply(response);
    signal.throwIfAborted();
    const elapsed = io.now() - start;
    check(elapsed >= 0 && elapsed < intervalMs);
    return { reply, elapsedMs: Math.ceil(elapsed) };
  }
  try {
    const denial = await post(false);
    check(
      denial.reply.error?.code === "UNAUTHENTICATED" &&
        !("data" in denial.reply),
    );
    report.denialObserved = true;
    report.denialElapsedMs = denial.elapsedMs;
    report.firstBatchAt = new Date().toISOString();
    const seen = new Set();
    const first = io.now();
    for (let index = 0; index < batches; index++) {
      const due = first + index * intervalMs;
      const delay = due - io.now();
      if (delay > 0) await io.sleep(Math.ceil(delay) + 1);
      const started = io.now();
      check(started >= due && started - due <= 1000);
      const { reply, elapsedMs } = await post(true);
      const { claimed, completed } = reply.data;
      const id = reply.meta?.requestId;
      check(
        Object.keys(reply).length === 2 &&
          Object.keys(reply.meta).length === 1 &&
          typeof id === "string" &&
          Object.keys(reply.data).length === 2 &&
          Number.isSafeInteger(claimed) &&
          Number.isSafeInteger(completed) &&
          completed >= 0 &&
          completed <= claimed &&
          claimed <= limit &&
          /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id ?? "") &&
          !seen.has(id),
      );
      seen.add(id);
      report.samples.push({
        offsetMs: Math.round(started - first),
        elapsedMs,
        claimed,
        completed,
      });
      report.totals.claimed += claimed;
      report.totals.completed += completed;
    }
    report.outcome = "OBSERVED";
  } catch {
    // A timeout can happen after a durable claim. Do not retry a POST.
  }
  try {
    await writeFile(
      join(output, "runner.json"),
      `${JSON.stringify(report, null, 2)}\n`,
      { flag: "wx", mode: 0o600 },
    );
  } catch {
    return 1;
  }
  return report.outcome === "OBSERVED" ? 0 : 1;
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const status = await run(process.argv.slice(2), process.env);
  if (status === 2)
    process.stderr.write(
      "PENDING_HUMAN_APPROVAL or invalid staging configuration. No requests sent.\n",
    );
  if (status === 1)
    process.stderr.write(
      "Verification failed. Examine staging before any further invocation.\n",
    );
  if (status === 0)
    process.stdout.write(
      "Observed three authenticated batches. Continuous service remains unverified.\n",
    );
  process.exitCode = status;
}
