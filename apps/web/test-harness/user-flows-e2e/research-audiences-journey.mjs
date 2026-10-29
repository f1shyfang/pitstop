import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

const ORIGIN = "http://127.0.0.1:3210";
const WORKSPACE_ID = "0cdc2de7-4b44-44b6-8caa-cdd9f7fd7642";
const ACTOR_ID = "3435fde5-f553-4f6f-8985-db0128df896d";
const APP_REPOSITORY = "/workspace/slowlane-cloud-master";
const APP_HARNESS_REPOSITORY = "/workspace/slowlane-user-flows-e2e-cloud-20261029";
const PLAYWRIGHT_PACKAGE = "/opt/codex/cua_node/lib/node_modules/playwright/package.json";
const SCRIPT = fileURLToPath(import.meta.url);
const FIXTURE_REPOSITORY = path.resolve(path.dirname(SCRIPT), "../../../..");
const REQUEST_TIMEOUT = 10_000;
const WORK_MS = 90_000;
const CLEANUP_MS = 20_000;
const CONTROLLER_MS = WORK_MS + CLEANUP_MS;
const runId = randomUUID();
const cases = [];
let browser;
let context;
let started;
let deadline;
let controllerDeadline;
let grant;
let holdLatched = false;
let audiencePutAttempts = 0;
let identityBootstrapAttempts = 0;
const unexpectedRequests = [];
const pageErrors = [];
const identityBootstrapStatuses = [];
let permittedAudienceBody;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function check(condition, code, message) {
  if (performance.now() >= deadline) fail("WORK_DEADLINE", "The bounded work window expired.");
  if (!condition) fail(code, message);
}

function boundedTimeout(maximum = REQUEST_TIMEOUT) {
  check(true, "WORK_DEADLINE", "The bounded work window expired.");
  return Math.max(1, Math.min(maximum, Math.floor(deadline - performance.now())));
}

function sourceGit(repository, args) {
  const result = spawnSync("/usr/local/bin/git", args, {
    cwd: repository,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
    encoding: "utf8",
    timeout: Math.max(1, Math.min(8_000, Math.floor(deadline - performance.now()))),
    maxBuffer: 1_000_000,
  });
  if (result.error || result.status !== 0) fail("SOURCE_PIN", "A source pin could not be verified.");
  return result.stdout.trim();
}

function privateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700)
    fail("OUTPUT_PATH", "The evidence directory must be a physical user-owned directory with mode 0700.");
  return fs.realpathSync(directory);
}

function validateAuthority() {
  const grantPath = process.env.SLOWLANE_RESEARCH_AUDIENCES_GRANT;
  if (!grantPath || !path.isAbsolute(grantPath)) fail("AUTHORITY", "An absolute private grant path is required.");
  const grantStat = fs.lstatSync(grantPath);
  if (!grantStat.isFile() || grantStat.isSymbolicLink() || grantStat.uid !== process.getuid() || (grantStat.mode & 0o777) !== 0o600)
    fail("AUTHORITY", "The grant must be a physical user-owned file with mode 0600.");
  const raw = fs.readFileSync(grantPath, "utf8");
  let parsed;
  try { parsed = JSON.parse(raw); } catch { fail("AUTHORITY", "The private grant is invalid JSON."); }
  const required = ["schema", "fixtureCommit", "fixtureSha256", "applicationHarnessCommit", "productionCommit", "outputDir", "expiresAt"];
  if (!parsed || Object.keys(parsed).sort().join("\0") !== required.sort().join("\0")) fail("AUTHORITY", "The grant has an unexpected contract shape.");
  const { outputDir, fixtureCommit, fixtureSha256, applicationHarnessCommit, productionCommit, expiresAt } = parsed;
  if (parsed.schema !== "slowlane-research-audiences-authority/v1" || !path.isAbsolute(outputDir) || !/^[a-f0-9]{40}$/i.test(fixtureCommit ?? "") || !/^[a-f0-9]{64}$/i.test(fixtureSha256 ?? "") || !/^[a-f0-9]{40}$/i.test(applicationHarnessCommit ?? "") || !/^[a-f0-9]{40}$/i.test(productionCommit ?? "") || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now() || Date.parse(expiresAt) > Date.now() + 60 * 60_000)
    fail("AUTHORITY", "The grant fields, pins, or lifetime are invalid.");
  privateDirectory(outputDir);
  if (sourceGit(FIXTURE_REPOSITORY, ["rev-parse", "HEAD"]) !== fixtureCommit || sourceGit(FIXTURE_REPOSITORY, ["status", "--porcelain", "--untracked-files=all"]) !== "")
    fail("FIXTURE_SOURCE", "Fixture source differs from its pinned clean commit.");
  if (createHash("sha256").update(fs.readFileSync(SCRIPT)).digest("hex") !== fixtureSha256)
    fail("FIXTURE_SOURCE", "Fixture content differs from its pinned hash.");
  if (sourceGit(APP_HARNESS_REPOSITORY, ["rev-parse", "HEAD"]) !== applicationHarnessCommit || sourceGit(APP_REPOSITORY, ["rev-parse", "HEAD"]) !== productionCommit)
    fail("APP_SOURCE", "Running app or harness source differs from its pinned commit.");
  const consumedFile = path.join(outputDir, `.research-audiences-grant-${createHash("sha256").update(raw).digest("hex")}.consumed`);
  const consumedFd = fs.openSync(consumedFile, "wx", 0o600);
  fs.writeFileSync(consumedFd, `${new Date().toISOString()}\n`);
  fs.closeSync(consumedFd);
  grant = { outputDirectory: outputDir, appCommit: productionCommit, applicationHarnessCommit, fixtureCommit, fixtureSha256 };
  return grant;
}

function assertUrl(value) {
  const url = new URL(value, ORIGIN);
  if (url.origin !== ORIGIN || url.pathname.startsWith("/api/") === false || url.username || url.password)
    fail("ORIGIN", "A browser API request escaped the fixed loopback origin.");
  return url;
}

async function api(context, method, route, body) {
  const timeout = boundedTimeout();
  const url = assertUrl(route);
  const response = await context.request.fetch(url.toString(), {
    method,
    headers: { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin", Accept: "application/json", ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { data: body } : {}),
    timeout,
    maxRedirects: 0,
    failOnStatusCode: false,
  });
  let envelope;
  try { envelope = await response.json(); } catch { /* status remains evidence */ }
  return { status: response.status(), data: envelope?.data, code: envelope?.error?.code };
}

function record(name, evidence = {}) {
  cases.push({ name, status: "pass", ...evidence });
}

async function run() {
  started = Date.now();
  const monotonicStart = performance.now();
  deadline = monotonicStart + WORK_MS;
  controllerDeadline = monotonicStart + CONTROLLER_MS;
  validateAuthority();
  const { chromium } = createRequire(PLAYWRIGHT_PACKAGE)("playwright");
  browser = await chromium.launch({
    headless: true,
    executablePath: "/usr/bin/chromium",
    timeout: boundedTimeout(),
    env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]])),
    args: ["--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-sync", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  await context.addCookies([{ name: "sl_user_flows_subject", value: "owner", url: ORIGIN, sameSite: "Lax" }]);

  const me = await api(context, "GET", "/api/identity/me");
  const workspaces = await api(context, "GET", "/api/identity/workspaces?limit=100");
  check(me.status === 200 && workspaces.status === 200 && me.data?.actor?.id === ACTOR_ID && me.data?.selectedWorkspaceId === WORKSPACE_ID && workspaces.data?.items?.some((row) => row.id === WORKSPACE_ID && row.role === "owner"), "IDENTITY", "The local identity is not the granted owner in the expected workspace.");

  const endpoint = `/api/intelligence/workspaces/${encodeURIComponent(WORKSPACE_ID)}/audiences`;
  const before = await api(context, "GET", endpoint);
  check(before.status === 200 && Number.isSafeInteger(before.data?.setVersion) && Array.isArray(before.data?.items), "AUDIENCE_READ", "The current audience set could not be read.");
  const original = before.data.items.map(({ id, name, description }) => ({ id, name, description }));
  const label = `Browser research audience ${runId.slice(0, 8)}`;
  const expected = [...original, { name: label, description: "" }];
  permittedAudienceBody = { expectedSetVersion: before.data.setVersion, items: expected };
  record("owner identity and original audience set", { actorId: ACTOR_ID, workspaceId: WORKSPACE_ID, originalCount: original.length, setVersion: before.data.setVersion });

  const page = await context.newPage();
  const businessWrites = [];
  const successfulAudienceResponses = [];
  page.on("pageerror", (error) => pageErrors.push(String(error?.message ?? "page error").slice(0, 160)));
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method().toUpperCase();
    if (url.origin !== ORIGIN) {
      unexpectedRequests.push({ origin: url.origin, method });
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) {
      if (method === "GET" || method === "HEAD") return route.continue();
      unexpectedRequests.push({ path: url.pathname, method });
      await route.abort();
      return;
    }
    if (method === "GET" || method === "HEAD") return route.continue();
    if (method === "POST" && url.pathname === "/api/identity/bootstrap") {
      identityBootstrapAttempts++;
      if (identityBootstrapAttempts > 2 || request.postData() !== "{}") {
        unexpectedRequests.push({ path: url.pathname, method });
        await route.abort();
        return;
      }
      return route.continue();
    }
    if (method === "PUT" && url.pathname === endpoint) {
      audiencePutAttempts++;
      businessWrites.push(request);
      if (audiencePutAttempts > 1) {
        holdLatched = true;
        unexpectedRequests.push({ path: url.pathname, method, reason: "second audience write attempt" });
        await route.abort();
        return;
      }
      let body;
      try { body = request.postDataJSON(); } catch { body = null; }
      const key = request.headers()["idempotency-key"];
      if (JSON.stringify(body) !== JSON.stringify(permittedAudienceBody) || typeof key !== "string" || key.length < 16) {
        unexpectedRequests.push({ path: url.pathname, method, reason: "audience write failed preflight" });
        await route.abort();
        return;
      }
      return route.continue();
    }
    unexpectedRequests.push({ path: url.pathname, method });
    await route.abort();
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin === ORIGIN && url.pathname === "/api/identity/bootstrap" && response.request().method() === "POST") identityBootstrapStatuses.push(response.status());
    if (url.origin === ORIGIN && url.pathname === endpoint && response.request().method() === "PUT" && response.status() === 200) successfulAudienceResponses.push(response.status());
  });
  page.on("requestfailed", (request) => {
    if (new URL(request.url()).origin === ORIGIN) unexpectedRequests.push({ path: new URL(request.url()).pathname, method: request.method(), reason: "request failed" });
  });
  await page.goto(`${ORIGIN}/radar`, { waitUntil: "domcontentloaded", timeout: boundedTimeout() });
  await page.getByRole("button", { name: "Research audiences" }).waitFor({ state: "visible", timeout: boundedTimeout() });
  const browserAudienceRead = page.waitForResponse(
    (response) => response.request().method() === "GET" && new URL(response.url()).pathname === endpoint,
    { timeout: boundedTimeout() },
  ).then(async (response) => ({ response, envelope: await response.json() }))
    .catch((error) => ({ error }));
  await page.getByRole("button", { name: "Research audiences" }).click({ timeout: boundedTimeout() });
  const dialog = page.getByRole("dialog", { name: "Research audiences" });
  await dialog.waitFor({ state: "visible", timeout: boundedTimeout() });
  const browserRead = await browserAudienceRead;
  if (browserRead.error) fail("UI_BASELINE", "The research audience drawer did not complete its own audience read.");
  check(browserRead.response.status() === 200, "UI_BASELINE", "The drawer audience read did not return 200.");
  const browserSnapshot = browserRead.envelope?.data;
  check(browserSnapshot?.setVersion === before.data.setVersion && Array.isArray(browserSnapshot.items), "UI_BASELINE", "The drawer audience read set version differs from the pre-read snapshot.");
  assert.deepEqual(
    browserSnapshot.items.map(({ id, name, description }) => ({ id, name, description })),
    original,
    "The drawer API read differs from the pre-read audience snapshot.",
  );
  await dialog.getByRole("textbox", { name: "New audience" }).waitFor({ state: "visible", timeout: boundedTimeout() });
  const existingFields = dialog.getByRole("textbox", { name: "Audience name" });
  check(await existingFields.count() === original.length, "UI_BASELINE", "The UI's loaded existing audience count differs from the pre-read set.");
  for (let index = 0; index < original.length; index++) {
    check(await existingFields.nth(index).inputValue({ timeout: boundedTimeout() }) === original[index].name, "UI_BASELINE", "The UI's loaded audience values/order differ from the pre-read set.");
  }
  const done = dialog.getByRole("button", { name: "Done" });
  await done.waitFor({ state: "visible", timeout: boundedTimeout() });
  await page.getByLabel("New audience").fill(label, { timeout: boundedTimeout() });
  await dialog.getByRole("button", { name: "Add" }).click({ timeout: boundedTimeout() });
  await dialog.getByRole("textbox", { name: "Audience name" }).last().waitFor({ state: "visible", timeout: boundedTimeout() });
  const putSettled = page.waitForResponse((response) => response.request().method() === "PUT" && new URL(response.url()).pathname === endpoint, { timeout: boundedTimeout() })
    .then((response) => ({ response }), (error) => ({ error }));
  let putResponse;
  try {
    await done.click({ timeout: boundedTimeout() });
    const settled = await putSettled;
    if (settled.error) {
      holdLatched = audiencePutAttempts > 0;
      fail(holdLatched ? "REQUEST_UNCERTAIN" : "AUDIENCE_PUT", "The audience PUT did not settle within its bounded transport window.");
    }
    putResponse = settled.response;
  } catch (error) {
    if (audiencePutAttempts > 0) holdLatched = true;
    if (error?.code) throw error;
    fail(holdLatched ? "REQUEST_UNCERTAIN" : "AUDIENCE_PUT", "The Done action did not settle within its bounded transport window.");
  }
  check(putResponse.status() === 200, "AUDIENCE_PUT", "The audience PUT did not return success.");
  check(audiencePutAttempts === 1 && businessWrites.length === 1 && successfulAudienceResponses.length === 1, "WRITE_CAP", "The UI did not make exactly one successful audience-set PUT.");
  const putRequest = businessWrites[0];
  const putBody = putRequest.postDataJSON();
  check(putBody?.expectedSetVersion === before.data.setVersion && Array.isArray(putBody.items), "PUT_BODY", "The UI PUT did not use the observed set version.");
  assert.deepEqual(putBody.items, expected, "The UI PUT changed existing audience values/order or added unexpected rows.");
  const idempotencyKey = putRequest.headers()["idempotency-key"];
  check(typeof idempotencyKey === "string" && idempotencyKey.length >= 16, "IDEMPOTENCY", "The audience PUT lacked an idempotency key.");
  record("Radar audience drawer submits one preserving PUT", { itemCount: putBody.items.length, expectedSetVersion: putBody.expectedSetVersion, idempotencyKeyPresent: true });

  const after = await api(context, "GET", endpoint);
  check(after.status === 200 && after.data.setVersion === before.data.setVersion + 1, "READBACK", "The audience set version did not advance exactly once.");
  assert.deepEqual(after.data.items.map(({ id, name, description }) => ({ id, name, description })), expected.map((item, index) => ({ id: original[index]?.id ?? after.data.items[index]?.id, name: item.name, description: item.description })), "Server readback differs from the preserved set plus one new audience.");
  const newAudience = after.data.items.at(-1);
  check(newAudience?.name === label && newAudience?.description === "" && typeof newAudience.id === "string" && newAudience.id.length > 0, "READBACK", "The appended audience identity/value did not persist.");
  record("server readback preserves all values/order and increments set version once", { setVersion: after.data.setVersion, itemCount: after.data.items.length, newAudienceId: newAudience.id });

  await dialog.getByRole("button", { name: "Close" }).click({ timeout: boundedTimeout() });
  await page.getByRole("button", { name: "Research audiences" }).click({ timeout: boundedTimeout() });
  const reopened = page.getByRole("dialog", { name: "Research audiences" });
  await reopened.getByRole("textbox", { name: "Audience name" }).first().waitFor({ state: "visible", timeout: boundedTimeout() });
  for (const item of after.data.items) {
    const input = reopened.getByRole("textbox", { name: "Audience name" }).nth(after.data.items.indexOf(item));
    await input.waitFor({ state: "visible", timeout: boundedTimeout() });
    check((await input.inputValue({ timeout: boundedTimeout() })) === item.name, "REOPEN", "Reopened drawer did not reload a persisted audience name.");
  }
  record("close and reopen reload persisted values", { itemCount: after.data.items.length });

  await page.reload({ waitUntil: "domcontentloaded", timeout: boundedTimeout() });
  await page.getByRole("button", { name: "Research audiences" }).waitFor({ state: "visible", timeout: boundedTimeout() });
  await page.getByRole("button", { name: "Research audiences" }).click({ timeout: boundedTimeout() });
  const reloaded = page.getByRole("dialog", { name: "Research audiences" });
  for (let index = 0; index < after.data.items.length; index++) {
    const input = reloaded.getByRole("textbox", { name: "Audience name" }).nth(index);
    await input.waitFor({ state: "visible", timeout: boundedTimeout() });
    check((await input.inputValue({ timeout: boundedTimeout() })) === after.data.items[index].name, "RELOAD", "Page reload did not restore a persisted audience name.");
  }
  const final = await api(context, "GET", endpoint);
  assert.deepEqual(final.data, after.data, "Reload changed the persisted audience set.");
  check(businessWrites.length === 1, "WRITE_CAP", "A later UI action caused another audience-set PUT.");
  check(identityBootstrapAttempts <= 2 && identityBootstrapStatuses.length === identityBootstrapAttempts && identityBootstrapStatuses.every((status) => status === 200), "IDENTITY_BOOTSTRAP", "The browser used an unexpected identity bootstrap write.");
  check(unexpectedRequests.length === 0 && pageErrors.length === 0, "BROWSER_RUNTIME", "The browser made a blocked request or raised a page error.");
  record("page reload preserves exact server set without another mutation", { setVersion: final.data.setVersion, itemCount: final.data.items.length, successfulAudiencePuts: businessWrites.length });
  record("browser route fence", { identityBootstrapWrites: identityBootstrapAttempts, blockedRequests: 0, pageErrors: 0 });

  return { status: "pass", cases, elapsedMs: Date.now() - started };
}

async function close() {
  const result = {};
  const cleanupDeadline = Math.min(controllerDeadline, performance.now() + CLEANUP_MS);
  for (const [name, resource] of [["browserContext", context], ["browser", browser]]) {
    try {
      if (resource) {
        const remaining = Math.max(1, Math.floor(cleanupDeadline - performance.now()));
        let timer;
        const closed = await Promise.race([
          resource.close().then(() => true),
          new Promise((resolve) => { timer = setTimeout(() => resolve(false), remaining); }),
        ]);
        clearTimeout(timer);
        result[name] = { acknowledged: closed };
      } else result[name] = { acknowledged: true };
    } catch {
      result[name] = { acknowledged: false };
    }
  }
  return result;
}

function writeResult(result) {
  if (!grant?.outputDirectory) return;
  if (performance.now() >= controllerDeadline) fail("CONTROLLER_DEADLINE", "The 110-second controller deadline expired before evidence could be written.");
  const dir = privateDirectory(grant.outputDirectory);
  const file = path.join(dir, `research-audiences-journey-${runId}.json`);
  const fd = fs.openSync(file, "wx", 0o600);
  try { fs.writeFileSync(fd, `${JSON.stringify(result, null, 2)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

if (process.argv.includes("--check")) {
  process.stdout.write("research audiences journey fixture syntax and import graph are valid\n");
} else {
  let result;
  let failure = null;
  try { result = await run(); } catch (error) {
    failure = { code: error?.code ?? "FIXTURE_FAILURE", message: String(error?.message ?? "Journey failed.").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 200) };
  }
  const cleanup = await close();
  result = { ...(result ?? {}), schema: "slowlane-research-audiences-journey/v1", runId, fixtureCommit: grant?.fixtureCommit ?? null, fixtureSha256: grant?.fixtureSha256 ?? null, appCommit: grant?.appCommit ?? null, applicationHarnessCommit: grant?.applicationHarnessCommit ?? null, timing: { workBudgetMs: WORK_MS, cleanupBudgetMs: CLEANUP_MS, controllerBudgetMs: CONTROLLER_MS }, cases, failure, cleanup, status: holdLatched || Object.values(cleanup).some((item) => !item.acknowledged) ? "hold" : failure ? "failed" : "pass" };
  try { writeResult(result); } catch { result.status = "failed"; }
  process.stdout.write(`${JSON.stringify({ status: result.status, caseCount: cases.length, elapsedMs: Date.now() - (started ?? Date.now()) })}\n`);
  if (result.status !== "pass") process.exitCode = 1;
}
