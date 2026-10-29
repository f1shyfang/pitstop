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
const apiResponses = [];
const requestFailures = [];
const nativeFailures = [];
const pageErrors = [];
const blockedRequests = [];
const requestMeta = new Map();
const responseObservers = [];
let browser;
let context;
let started;
let deadline;
let controllerDeadline;
let cleanupDeadline;
let grant;
let holdLatched = false;
let audiencePutAttempts = 0;
let identityBootstrapAttempts = 0;
const unexpectedRequests = [];
const identityBootstrapStatuses = [];
let permittedAudienceBody;
let monotonicStart;
let epoch = 0;
let phase = "preflight";
let requestIndex = 0;
let expectedSnapshot;

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function safeText(value) {
  return String(value ?? "unknown")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]")
    .replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, " ")
    .slice(0, 160);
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
  const required = ["schema", "fixtureCommit", "fixtureSha256", "applicationHarnessCommit", "productionCommit", "outputDir", "expiresAt", "expectedSnapshotPath", "expectedSnapshotSha256", "expectedSetVersion", "newAudienceLabel"];
  if (!parsed || Object.keys(parsed).sort().join("\0") !== required.sort().join("\0")) fail("AUTHORITY", "The grant has an unexpected contract shape.");
  const { outputDir, fixtureCommit, fixtureSha256, applicationHarnessCommit, productionCommit, expiresAt } = parsed;
  if (parsed.schema !== "slowlane-research-audiences-authority/v2" || !path.isAbsolute(outputDir) || !/^[a-f0-9]{40}$/i.test(fixtureCommit ?? "") || !/^[a-f0-9]{64}$/i.test(fixtureSha256 ?? "") || !/^[a-f0-9]{40}$/i.test(applicationHarnessCommit ?? "") || !/^[a-f0-9]{40}$/i.test(productionCommit ?? "") || !path.isAbsolute(parsed.expectedSnapshotPath) || !/^[a-f0-9]{64}$/i.test(parsed.expectedSnapshotSha256 ?? "") || !Number.isSafeInteger(parsed.expectedSetVersion) || typeof parsed.newAudienceLabel !== "string" || !parsed.newAudienceLabel.trim() || parsed.newAudienceLabel.length > 160 || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now() || Date.parse(expiresAt) > Date.now() + 60 * 60_000)
    fail("AUTHORITY", "The grant fields, pins, or lifetime are invalid.");
  privateDirectory(outputDir);
  const snapshotInfo = fs.lstatSync(parsed.expectedSnapshotPath);
  if (!snapshotInfo.isFile() || snapshotInfo.isSymbolicLink() || snapshotInfo.uid !== process.getuid() || (snapshotInfo.mode & 0o777) !== 0o600) fail("SNAPSHOT", "The expected audience snapshot must be a user-owned mode-0600 file.");
  const snapshotRaw = fs.readFileSync(parsed.expectedSnapshotPath, "utf8");
  if (sha256(snapshotRaw) !== parsed.expectedSnapshotSha256) fail("SNAPSHOT", "The expected audience snapshot hash differs from the grant.");
  try { expectedSnapshot = JSON.parse(snapshotRaw); } catch { fail("SNAPSHOT", "The expected audience snapshot is invalid JSON."); }
  if (parsed.newAudienceLabel.trim() !== parsed.newAudienceLabel || expectedSnapshot?.setVersion !== parsed.expectedSetVersion || !Array.isArray(expectedSnapshot?.items) || expectedSnapshot.items.length === 0 || expectedSnapshot.items.some((row, index) => !/^[0-9a-f-]{36}$/i.test(row?.id ?? "") || typeof row.name !== "string" || typeof row.description !== "string" || row.position !== index || !Number.isSafeInteger(row.version)) || new Set(expectedSnapshot.items.map((row) => row.id)).size !== expectedSnapshot.items.length || expectedSnapshot.items.some((row) => row.name === parsed.newAudienceLabel)) fail("SNAPSHOT", "The expected audience set or unique append label is invalid.");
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
  grant = { outputDirectory: outputDir, appCommit: productionCommit, applicationHarnessCommit, fixtureCommit, fixtureSha256, expectedSnapshotPath: parsed.expectedSnapshotPath, expectedSnapshotSha256: parsed.expectedSnapshotSha256, expectedSetVersion: parsed.expectedSetVersion, newAudienceLabel: parsed.newAudienceLabel };
  return grant;
}

function assertUrl(value) {
  const url = new URL(value, ORIGIN);
  if (url.origin !== ORIGIN || url.pathname.startsWith("/api/") === false || url.username || url.password)
    fail("ORIGIN", "A browser API request escaped the fixed loopback origin.");
  return url;
}

async function api(context, method, route, body) {
  if (method !== "GET" || body !== undefined) fail("READ_ONLY", "Native helper requests are limited to bodyless GET operations.");
  const timeout = boundedTimeout();
  const url = assertUrl(route);
  const correlation = `n${++requestIndex}`;
  const requestEpoch = epoch;
  const startedMs = performance.now() - monotonicStart;
  let response;
  try {
    response = await context.request.fetch(url.toString(), {
      method,
      headers: { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin", Accept: "application/json" },
      timeout,
      maxRedirects: 0,
      failOnStatusCode: false,
    });
  } catch (error) {
    nativeFailures.push({ source: "native", correlation, requestSequence: requestIndex, epoch: requestEpoch, phase, startedMs, method, path: url.pathname, query: url.search, error: safeText(error?.message) });
    throw error;
  }
  let envelope;
  let parseError = null;
  try { envelope = await response.json(); } catch (error) { parseError = safeText(error?.message); }
  apiResponses.push({ source: "native", correlation, requestSequence: requestIndex, epoch: requestEpoch, phase, startedMs, method, path: url.pathname, query: url.search, status: response.status(), finished: parseError, finishedMs: performance.now() - monotonicStart });
  return { status: response.status(), data: envelope?.data, code: envelope?.error?.code };
}

function record(name, evidence = {}) {
  cases.push({ name, status: "pass", ...evidence });
}

function snapshotView(value) {
  return value.items.map(({ id, name, description, position, version }) => ({ id, name, description, position, version }));
}

function assertSnapshot(data, expected, label) {
  check(data?.setVersion === expected.setVersion, "SNAPSHOT", `${label} returned an unexpected set version.`);
  assert.deepEqual(snapshotView(data), snapshotView(expected), `${label} differs from the pinned audience snapshot.`);
}

async function browserAudienceSnapshot(page, endpoint, expected, label) {
  const observed = await page.waitForResponse(
    (response) => response.request().method() === "GET" && new URL(response.url()).pathname === endpoint,
    { timeout: boundedTimeout() },
  ).then(async (response) => ({ response, envelope: await response.json() }))
    .catch((error) => ({ error }));
  if (observed.error) fail("BROWSER_READ", `${label} audience GET did not complete with valid JSON.`);
  check(observed.response.status() === 200, "BROWSER_READ", `${label} audience GET did not return 200.`);
  assertSnapshot(observed.envelope?.data, expected, label);
  return observed.envelope.data;
}

async function assertAudienceNames(dialog, expected, label) {
  await dialog.getByRole("textbox", { name: "New audience" }).waitFor({ state: "visible", timeout: boundedTimeout() });
  const inputs = dialog.getByRole("textbox", { name: "Audience name" });
  check(await inputs.count() === expected.items.length, "UI_BASELINE", `${label} rendered count differs from the pinned set.`);
  for (let index = 0; index < expected.items.length; index++) {
    check(await inputs.nth(index).inputValue({ timeout: boundedTimeout() }) === expected.items[index].name, "UI_BASELINE", `${label} rendered values/order differ from the pinned set.`);
  }
}

function cancellationPairs() {
  const allowed = new Set();
  const namesByEpoch = new Map([
    [0, ["radar", "competitors", "capabilities"]],
    [1, ["audiences"]],
    [3, ["audiences"]],
    [4, ["radar", "competitors", "capabilities"]],
    [5, ["audiences"]],
  ]);
  const phases = new Map([[0, "radar-initial"], [1, "audience-initial"], [3, "audience-reopen"], [4, "radar-reload"], [5, "audience-after-reload"]]);
  for (const [requestEpoch, names] of namesByEpoch) {
    for (const name of names) allowed.add(`${requestEpoch}\0${phases.get(requestEpoch)}\0/api/intelligence/workspaces/${WORKSPACE_ID}/${name}\0`);
  }
  const seen = new Set();
  const usedResponses = new Set();
  const pairs = [];
  const unmatched = [];
  for (const failure of requestFailures) {
    const key = `${failure.epoch}\0${failure.phase}\0${failure.path}\0${failure.query}`;
    if (failure.source !== "browser" || !/^r[1-9][0-9]*$/.test(failure.correlation) || !Number.isSafeInteger(failure.requestSequence) || failure.requestSequence < 1 || !Number.isFinite(failure.startedMs) || failure.startedMs < 0 || failure.method !== "GET" || failure.query !== "" || failure.error !== "net::ERR_ABORTED" || !allowed.has(key) || seen.has(key)) {
      unmatched.push({ failure, reason: seen.has(key) ? "duplicate eligible cancellation" : "ineligible request failure" });
      continue;
    }
    seen.add(key);
    const candidates = apiResponses.filter((response) =>
      response.source === "browser" && /^r[1-9][0-9]*$/.test(response.correlation) && Number.isSafeInteger(response.requestSequence) && Number.isFinite(response.startedMs) && response.method === "GET" && response.epoch === failure.epoch && response.phase === failure.phase && response.path === failure.path && response.query === failure.query && response.requestSequence > failure.requestSequence && response.status === 200 && response.finished === null,
    );
    if (candidates.length !== 1 || usedResponses.has(candidates[0]?.correlation)) {
      unmatched.push({ failure, reason: candidates.length === 0 ? "no successful later browser read" : "replacement read is ambiguous or reused", candidateCorrelations: candidates.map((item) => item.correlation) });
      continue;
    }
    const replacement = candidates[0];
    usedResponses.add(replacement.correlation);
    pairs.push({ failureCorrelation: failure.correlation, replacementCorrelation: replacement.correlation, epoch: failure.epoch, phase: failure.phase, path: failure.path, query: failure.query, failureSequence: failure.requestSequence, replacementSequence: replacement.requestSequence, failureStartedMs: failure.startedMs, failureAtMs: failure.failedAtMs, replacementStartedMs: replacement.startedMs, failureError: failure.error, responseStatus: replacement.status, responseFinished: replacement.finished, responseFinishedMs: replacement.finishedMs });
  }
  return { pairs, unmatched };
}

async function drainResponseObservers() {
  const remaining = Math.max(1, Math.floor(cleanupDeadline - performance.now()));
  let timer;
  const drained = await Promise.race([
    Promise.allSettled(responseObservers).then(() => true),
    new Promise((resolve) => { timer = setTimeout(() => resolve(false), remaining); }),
  ]);
  clearTimeout(timer);
  return drained;
}

async function installPageDiagnostics(page, endpoint, businessWrites, successfulAudienceResponses) {
  page.on("request", (request) => {
    const url = new URL(request.url());
    const correlation = `r${++requestIndex}`;
    requestMeta.set(request, { source: "browser", correlation, requestSequence: requestIndex, epoch, phase, startedMs: performance.now() - monotonicStart, method: request.method(), path: url.pathname, query: url.search });
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    const meta = requestMeta.get(request) ?? { source: "browser", correlation: "unknown", requestSequence: null, epoch, phase, startedMs: null, method: request.method(), path: url.pathname, query: url.search };
    const error = safeText(request.failure()?.errorText);
    requestFailures.push({ ...meta, status: null, error, finished: error, failedAtMs: performance.now() - monotonicStart, failurePhase: phase, failureEpoch: epoch });
  });
  page.on("pageerror", (error) => pageErrors.push({ epoch, phase, message: safeText(error?.message ?? "page error") }));
  page.on("response", (response) => {
    const url = new URL(response.url());
    const request = response.request();
    const meta = requestMeta.get(request) ?? { source: "browser", correlation: "unknown", requestSequence: null, epoch, phase, startedMs: null, method: request.method(), path: url.pathname, query: url.search };
    if (url.pathname.startsWith("/api/")) {
      const record = { ...meta, status: response.status(), finished: "pending", finishedMs: null };
      apiResponses.push(record);
      const observer = response.finished().then((error) => {
        record.finished = error === null ? null : safeText(error);
        record.finishedMs = performance.now() - monotonicStart;
      }, (error) => {
        record.finished = safeText(error);
        record.finishedMs = performance.now() - monotonicStart;
      });
      responseObservers.push(observer);
      if (url.pathname === "/api/identity/bootstrap" && request.method() === "POST") identityBootstrapStatuses.push(response.status());
      if (url.pathname === endpoint && request.method() === "PUT" && response.status() === 200) successfulAudienceResponses.push(response.status());
    }
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method().toUpperCase();
    const meta = requestMeta.get(request) ?? { correlation: "unknown", epoch, phase, method, path: url.pathname, query: url.search };
    if (url.origin !== ORIGIN) {
      blockedRequests.push({ ...meta, reason: "external origin" });
      unexpectedRequests.push({ ...meta, reason: "external origin" });
      await route.abort();
      return;
    }
    if (!url.pathname.startsWith("/api/")) {
      if (method === "GET" || method === "HEAD") return route.continue();
      blockedRequests.push({ ...meta, reason: "unexpected non-API method" });
      unexpectedRequests.push({ ...meta, reason: "unexpected non-API method" });
      await route.abort();
      return;
    }
    if (method === "GET" || method === "HEAD") return route.continue();
    if (method === "POST" && url.pathname === "/api/identity/bootstrap") {
      identityBootstrapAttempts++;
      if (url.search === "" && request.postData() === "{}" && identityBootstrapAttempts <= 2) return route.continue();
    }
    if (method === "PUT" && url.pathname === endpoint) {
      audiencePutAttempts++;
      businessWrites.push(request);
      let body;
      try { body = request.postDataJSON(); } catch { body = null; }
      const key = request.headers()["idempotency-key"];
      if (audiencePutAttempts === 1 && url.search === "" && epoch === 2 && phase === "audience-submit" && JSON.stringify(body) === JSON.stringify(permittedAudienceBody) && typeof key === "string" && key.length >= 16) return route.continue();
      if (audiencePutAttempts > 1) holdLatched = true;
      blockedRequests.push({ ...meta, reason: audiencePutAttempts > 1 ? "second audience write attempt" : "audience PUT preflight mismatch" });
      unexpectedRequests.push({ ...meta, reason: audiencePutAttempts > 1 ? "second audience write attempt" : "audience PUT preflight mismatch" });
      await route.abort();
      return;
    }
    blockedRequests.push({ ...meta, reason: "write or unexpected method" });
    unexpectedRequests.push({ ...meta, reason: "write or unexpected method" });
    await route.abort();
  });
}

async function run() {
  started = Date.now();
  monotonicStart = performance.now();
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
  check(before.data.setVersion === grant.expectedSetVersion, "AUDIENCE_READ", "The live audience set version differs from the granted expected version.");
  assert.deepEqual(
    before.data.items.map(({ id, name, description, position, version }) => ({ id, name, description, position, version })),
    expectedSnapshot.items,
    "The live full ordered audience snapshot differs from the granted snapshot.",
  );
  const original = before.data.items.map(({ id, name, description }) => ({ id, name, description }));
  const label = grant.newAudienceLabel;
  const expectedWriteItems = [...original, { name: label, description: "" }];
  permittedAudienceBody = { expectedSetVersion: before.data.setVersion, items: expectedWriteItems };
  record("owner identity and original audience set", { actorId: ACTOR_ID, workspaceId: WORKSPACE_ID, originalCount: original.length, setVersion: before.data.setVersion });

  const page = await context.newPage();
  const businessWrites = [];
  const successfulAudienceResponses = [];
  await installPageDiagnostics(page, endpoint, businessWrites, successfulAudienceResponses);
  epoch = 0;
  phase = "radar-initial";
  await page.goto(`${ORIGIN}/radar`, { waitUntil: "domcontentloaded", timeout: boundedTimeout() });
  await page.getByRole("button", { name: "Research audiences" }).waitFor({ state: "visible", timeout: boundedTimeout() });
  epoch = 1;
  phase = "audience-initial";
  const browserAudienceRead = browserAudienceSnapshot(page, endpoint, before.data, "Initial audience drawer").then((data) => ({ data }), (error) => ({ error }));
  await page.getByRole("button", { name: "Research audiences" }).click({ timeout: boundedTimeout() });
  const dialog = page.getByRole("dialog", { name: "Research audiences" });
  await dialog.waitFor({ state: "visible", timeout: boundedTimeout() });
  const browserRead = await browserAudienceRead;
  if (browserRead.error) fail("UI_BASELINE", "The research audience drawer did not complete its own audience read.");
  await assertAudienceNames(dialog, before.data, "Initial audience drawer");
  const done = dialog.getByRole("button", { name: "Done" });
  await done.waitFor({ state: "visible", timeout: boundedTimeout() });
  await page.getByLabel("New audience").fill(label, { timeout: boundedTimeout() });
  await dialog.getByRole("button", { name: "Add" }).click({ timeout: boundedTimeout() });
  await dialog.getByRole("textbox", { name: "Audience name" }).last().waitFor({ state: "visible", timeout: boundedTimeout() });
  epoch = 2;
  phase = "audience-submit";
  const putSettled = page.waitForResponse((response) => response.request().method() === "PUT" && new URL(response.url()).pathname === endpoint, { timeout: boundedTimeout() })
    .then(async (response) => ({ response, envelope: await response.json() }))
    .catch((error) => ({ error }));
  let putResponse;
  let putData;
  try {
    await done.click({ timeout: boundedTimeout() });
    const settled = await putSettled;
    if (settled.error) {
      holdLatched = audiencePutAttempts > 0;
      fail(holdLatched ? "REQUEST_UNCERTAIN" : "AUDIENCE_PUT", "The audience PUT did not settle within its bounded transport window.");
    }
    putResponse = settled.response;
    putData = settled.envelope?.data;
  } catch (error) {
    if (audiencePutAttempts > 0) holdLatched = true;
    if (error?.code) throw error;
    fail(holdLatched ? "REQUEST_UNCERTAIN" : "AUDIENCE_PUT", "The Done action did not settle within its bounded transport window.");
  }
  check(putResponse.status() === 200, "AUDIENCE_PUT", "The audience PUT did not return success.");
  check(putData?.setVersion === before.data.setVersion + 1 && Array.isArray(putData.items), "AUDIENCE_PUT", "The successful PUT response did not return the expected incremented set.");
  check(audiencePutAttempts === 1 && businessWrites.length === 1 && successfulAudienceResponses.length === 1, "WRITE_CAP", "The UI did not make exactly one successful audience-set PUT.");
  const putRequest = businessWrites[0];
  const putBody = putRequest.postDataJSON();
  check(putBody?.expectedSetVersion === before.data.setVersion && Array.isArray(putBody.items), "PUT_BODY", "The UI PUT did not use the observed set version.");
  assert.deepEqual(putBody.items, expectedWriteItems, "The UI PUT changed existing audience values/order or added unexpected rows.");
  const idempotencyKey = putRequest.headers()["idempotency-key"];
  check(typeof idempotencyKey === "string" && idempotencyKey.length >= 16, "IDEMPOTENCY", "The audience PUT lacked an idempotency key.");
  record("Radar audience drawer submits one preserving PUT", { itemCount: putBody.items.length, expectedSetVersion: putBody.expectedSetVersion, idempotencyKeyPresent: true });

  const after = await api(context, "GET", endpoint);
  check(after.status === 200 && after.data.setVersion === before.data.setVersion + 1, "READBACK", "The audience set version did not advance exactly once.");
  assert.deepEqual(putData.setVersion, after.data.setVersion, "The successful PUT response and native readback set versions differ.");
  assert.deepEqual(snapshotView(putData), snapshotView(after.data), "The successful PUT response and native readback row sets differ.");
  assert.deepEqual(after.data.items.slice(0, before.data.items.length).map(({ id, name, description, position, version }) => ({ id, name, description, position, version })), expectedSnapshot.items, "Server readback changed a pre-existing active audience.");
  const newAudience = after.data.items.at(-1);
  check(after.data.items.length === before.data.items.length + 1 && newAudience?.name === label && newAudience?.description === "" && newAudience?.position === before.data.items.length && newAudience?.version === 1 && /^[0-9a-f-]{36}$/i.test(newAudience?.id ?? ""), "READBACK", "The one appended audience did not persist with expected identity, position, and value.");
  const afterSnapshot = { setVersion: after.data.setVersion, items: after.data.items.map(({ id, name, description, position, version }) => ({ id, name, description, position, version })) };
  record("server readback preserves full active set and appends one audience", { setVersion: after.data.setVersion, itemCount: after.data.items.length, newAudienceId: newAudience.id });

  await dialog.getByRole("button", { name: "Close" }).click({ timeout: boundedTimeout() });
  epoch = 3;
  phase = "audience-reopen";
  const reopenRead = browserAudienceSnapshot(page, endpoint, afterSnapshot, "Reopened audience drawer").then((data) => ({ data }), (error) => ({ error }));
  await page.getByRole("button", { name: "Research audiences" }).click({ timeout: boundedTimeout() });
  const reopened = page.getByRole("dialog", { name: "Research audiences" });
  await reopened.waitFor({ state: "visible", timeout: boundedTimeout() });
  const reopenedResult = await reopenRead;
  if (reopenedResult.error) throw reopenedResult.error;
  await assertAudienceNames(reopened, afterSnapshot, "Reopened audience drawer");
  record("close and reopen reload persisted values", { itemCount: after.data.items.length });

  epoch = 4;
  phase = "radar-reload";
  await page.reload({ waitUntil: "domcontentloaded", timeout: boundedTimeout() });
  await page.getByRole("button", { name: "Research audiences" }).waitFor({ state: "visible", timeout: boundedTimeout() });
  epoch = 5;
  phase = "audience-after-reload";
  const reloadRead = browserAudienceSnapshot(page, endpoint, afterSnapshot, "Reloaded audience drawer").then((data) => ({ data }), (error) => ({ error }));
  await page.getByRole("button", { name: "Research audiences" }).click({ timeout: boundedTimeout() });
  const reloaded = page.getByRole("dialog", { name: "Research audiences" });
  await reloaded.waitFor({ state: "visible", timeout: boundedTimeout() });
  const reloadResult = await reloadRead;
  if (reloadResult.error) throw reloadResult.error;
  await assertAudienceNames(reloaded, afterSnapshot, "Reloaded audience drawer");
  const final = await api(context, "GET", endpoint);
  check(final.status === 200, "FINAL_READBACK", "The final audience read did not return 200.");
  assert.deepEqual(final.data.setVersion, afterSnapshot.setVersion, "Reload changed the persisted set version.");
  assert.deepEqual(snapshotView(final.data), snapshotView(afterSnapshot), "Reload changed the complete persisted audience set.");
  check(businessWrites.length === 1, "WRITE_CAP", "A later UI action caused another audience-set PUT.");
  check(identityBootstrapAttempts <= 2 && identityBootstrapStatuses.length === identityBootstrapAttempts && identityBootstrapStatuses.every((status) => status === 200), "IDENTITY_BOOTSTRAP", "The browser used an unexpected identity bootstrap write.");
  check(unexpectedRequests.length === 0 && pageErrors.length === 0, "BROWSER_RUNTIME", "The browser made a blocked request or raised a page error.");
  record("page reload preserves exact server set without another mutation", { setVersion: final.data.setVersion, itemCount: final.data.items.length, successfulAudiencePuts: businessWrites.length });
  record("browser route fence", { identityBootstrapWrites: identityBootstrapAttempts, blockedRequests: 0, pageErrors: 0 });

  return { status: "pass", cases, elapsedMs: Date.now() - started };
}

async function close() {
  const result = {};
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
  cleanupDeadline = Math.min(controllerDeadline, performance.now() + CLEANUP_MS);
  const cleanup = await close();
  const observersDrained = await drainResponseObservers();
  const cancellationClassification = cancellationPairs();
  const diagnosticFailure = cancellationClassification.unmatched.length > 0 || !observersDrained || nativeFailures.length > 0 || pageErrors.length > 0 || blockedRequests.length > 0 || unexpectedRequests.length > 0 || apiResponses.some((response) => response.status < 200 || response.status >= 300 || response.finished !== null);
  result = { ...(result ?? {}), schema: "slowlane-research-audiences-journey/v2", runId, fixtureCommit: grant?.fixtureCommit ?? null, fixtureSha256: grant?.fixtureSha256 ?? null, appCommit: grant?.appCommit ?? null, applicationHarnessCommit: grant?.applicationHarnessCommit ?? null, expectedSnapshotPath: grant?.expectedSnapshotPath ?? null, expectedSnapshotSha256: grant?.expectedSnapshotSha256 ?? null, expectedSetVersion: grant?.expectedSetVersion ?? null, timing: { workBudgetMs: WORK_MS, cleanupBudgetMs: CLEANUP_MS, controllerBudgetMs: CONTROLLER_MS }, observersDrained, apiResponses, requestFailures, nativeFailures, cancelledReadPairs: cancellationClassification.pairs, unmatchedRequestFailures: cancellationClassification.unmatched, pageErrors, blockedRequests, unexpectedRequests, audiencePutAttempts, identityBootstrapAttempts, identityBootstrapStatuses, cases, failure, cleanup, status: holdLatched || Object.values(cleanup).some((item) => !item.acknowledged) ? "hold" : failure || diagnosticFailure ? "failed" : "pass" };
  try { writeResult(result); } catch { result.status = "failed"; }
  process.stdout.write(`${JSON.stringify({ status: result.status, caseCount: cases.length, elapsedMs: Date.now() - (started ?? Date.now()) })}\n`);
  if (result.status !== "pass") process.exitCode = 1;
}
