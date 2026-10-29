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
const WORK_MS = 90_000;
const CLEANUP_MS = 20_000;
const CONTROLLER_MS = WORK_MS + CLEANUP_MS;
const REQUEST_TIMEOUT = 10_000;
const runId = randomUUID();
const apiResponses = [];
const requestFailures = [];
const pageErrors = [];
const blockedRequests = [];
const requestMeta = new Map();
const observerPromises = [];
let browser;
let context;
let page;
let grant;
let startedAt;
let workDeadline;
let controllerDeadline;
let epoch = 0;
let requestIndex = 0;
let phase = "preflight";
let monotonicStart;
let bootstrapAttempts = 0;
let bootstrapStatuses = [];

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function safeText(value) {
  return String(value ?? "unknown")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]")
    .replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, " ")
    .slice(0, 160);
}

function check(condition, code, message) {
  if (performance.now() >= workDeadline) fail("WORK_DEADLINE", "The 90-second work window expired.");
  if (!condition) fail(code, message);
}

function timeout(max = REQUEST_TIMEOUT) {
  check(true, "WORK_DEADLINE", "The 90-second work window expired.");
  return Math.max(1, Math.min(max, Math.floor(workDeadline - performance.now())));
}

function sourceGit(repository, args) {
  const result = spawnSync("/usr/local/bin/git", args, {
    cwd: repository,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
    encoding: "utf8",
    timeout: Math.max(1, Math.min(8_000, Math.floor(workDeadline - performance.now()))),
    maxBuffer: 1_000_000,
  });
  if (result.error || result.status !== 0) fail("SOURCE_PIN", "A source pin could not be verified.");
  return result.stdout.trim();
}

function privateRegularFile(file, mode) {
  const before = fs.lstatSync(file);
  const resolved = fs.realpathSync(file);
  const after = fs.lstatSync(resolved);
  if (!before.isFile() || before.isSymbolicLink() || resolved !== file || !after.isFile() || after.isSymbolicLink() || after.uid !== process.getuid() || (after.mode & 0o777) !== mode)
    fail("PRIVATE_FILE", "A required file is not a physical user-owned file with the required mode.");
  return resolved;
}

function privateDirectory(directory) {
  const before = fs.lstatSync(directory);
  const resolved = fs.realpathSync(directory);
  const after = fs.lstatSync(resolved);
  if (!before.isDirectory() || before.isSymbolicLink() || resolved !== directory || !after.isDirectory() || after.isSymbolicLink() || after.uid !== process.getuid() || (after.mode & 0o777) !== 0o700)
    fail("PRIVATE_DIRECTORY", "The evidence directory must be physical, user-owned, and mode 0700.");
  return resolved;
}

function validateGrant() {
  const grantPath = process.env.SLOWLANE_RESEARCH_AUDIENCES_READONLY_GRANT;
  if (!grantPath || !path.isAbsolute(grantPath)) fail("AUTHORITY", "An absolute private grant path is required.");
  privateRegularFile(grantPath, 0o600);
  const raw = fs.readFileSync(grantPath, "utf8");
  let parsed;
  try { parsed = JSON.parse(raw); } catch { fail("AUTHORITY", "The private grant is invalid JSON."); }
  const keys = ["schema", "fixtureCommit", "fixtureSha256", "applicationHarnessCommit", "productionCommit", "outputDir", "expiresAt", "expectedSnapshotPath", "expectedSnapshotSha256", "expectedSetVersion", "expectedNewAudienceId"];
  if (!parsed || Object.keys(parsed).sort().join("\0") !== keys.sort().join("\0")) fail("AUTHORITY", "The private grant has an unexpected contract shape.");
  if (parsed.schema !== "slowlane-research-audiences-readonly-authority/v1" || !path.isAbsolute(parsed.outputDir) || !/^[a-f0-9]{40}$/i.test(parsed.fixtureCommit ?? "") || !/^[a-f0-9]{64}$/i.test(parsed.fixtureSha256 ?? "") || !/^[a-f0-9]{40}$/i.test(parsed.applicationHarnessCommit ?? "") || !/^[a-f0-9]{40}$/i.test(parsed.productionCommit ?? "") || !path.isAbsolute(parsed.expectedSnapshotPath) || !/^[a-f0-9]{64}$/i.test(parsed.expectedSnapshotSha256 ?? "") || !Number.isSafeInteger(parsed.expectedSetVersion) || !/^[0-9a-f-]{36}$/i.test(parsed.expectedNewAudienceId ?? ""))
    fail("AUTHORITY", "The grant pins, snapshot target, or schema are invalid.");
  const expires = Date.parse(parsed.expiresAt);
  if (!Number.isFinite(expires) || expires <= Date.now() || expires > Date.now() + 60 * 60_000) fail("AUTHORITY_EXPIRED", "The grant lifetime is invalid.");
  privateDirectory(parsed.outputDir);
  privateRegularFile(parsed.expectedSnapshotPath, 0o600);
  const snapshotRaw = fs.readFileSync(parsed.expectedSnapshotPath, "utf8");
  if (createHash("sha256").update(snapshotRaw).digest("hex") !== parsed.expectedSnapshotSha256) fail("SNAPSHOT_PIN", "The expected snapshot hash does not match the grant.");
  let snapshot;
  try { snapshot = JSON.parse(snapshotRaw); } catch { fail("SNAPSHOT", "The expected snapshot is invalid JSON."); }
  if (snapshot?.setVersion !== parsed.expectedSetVersion || !Array.isArray(snapshot?.items) || !snapshot.items.some((row) => row.id === parsed.expectedNewAudienceId)) fail("SNAPSHOT", "The expected snapshot version or new audience ID does not match the grant.");
  if (sourceGit(FIXTURE_REPOSITORY, ["rev-parse", "HEAD"]) !== parsed.fixtureCommit || sourceGit(FIXTURE_REPOSITORY, ["status", "--porcelain", "--untracked-files=all"]) !== "") fail("FIXTURE_SOURCE", "The fixture source differs from its pinned clean commit.");
  if (createHash("sha256").update(fs.readFileSync(SCRIPT)).digest("hex") !== parsed.fixtureSha256) fail("FIXTURE_SOURCE", "Fixture content differs from its pinned hash.");
  if (sourceGit(APP_HARNESS_REPOSITORY, ["rev-parse", "HEAD"]) !== parsed.applicationHarnessCommit || sourceGit(APP_REPOSITORY, ["rev-parse", "HEAD"]) !== parsed.productionCommit) fail("APP_SOURCE", "Application or harness source differs from its pinned commit.");
  const consumed = path.join(parsed.outputDir, `.research-audiences-readonly-${createHash("sha256").update(raw).digest("hex")}.consumed`);
  const fd = fs.openSync(consumed, "wx", 0o600);
  fs.writeFileSync(fd, `${new Date().toISOString()}\n`);
  fs.closeSync(fd);
  grant = { ...parsed, snapshot };
}

function assertLoopback(urlString) {
  const url = new URL(urlString, ORIGIN);
  if (url.origin !== ORIGIN || url.hostname !== "127.0.0.1" || url.port !== "3210" || url.username || url.password) fail("ORIGIN", "A request escaped the fixed loopback origin.");
  return url;
}

function snapshotView(value) {
  return value.items.map(({ id, name, description, position, version }) => ({ id, name, description, position, version }));
}

async function api(route) {
  const url = assertLoopback(new URL(route, ORIGIN).toString());
  if (!url.pathname.startsWith("/api/")) fail("ORIGIN", "Only local API reads are permitted by the native probe.");
  const correlation = `native-${++requestIndex}`;
  const requestEpoch = epoch;
  const startedMs = performance.now() - monotonicStart;
  const response = await context.request.get(url.toString(), {
    headers: { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin", Accept: "application/json" },
    timeout: timeout(),
    maxRedirects: 0,
    failOnStatusCode: false,
  });
  const status = response.status();
  let envelope = null;
  try { envelope = await response.json(); } catch { /* retain status evidence */ }
  apiResponses.push({ source: "native", correlation, epoch: requestEpoch, phase, requestSequence: requestIndex, startedMs, query: url.search, method: "GET", path: url.pathname, status, finished: null });
  return { status, data: envelope?.data, code: envelope?.error?.code };
}

function assertSnapshot(data, label) {
  check(data?.setVersion === grant.expectedSetVersion, "SNAPSHOT_MISMATCH", `${label} returned an unexpected set version.`);
  assert.deepEqual(snapshotView(data), snapshotView(grant.snapshot), `${label} differs from the Root-pinned complete set.`);
}

function cancellationPairs() {
  const routes = new Map([
    [0, ["radar", "competitors", "capabilities"]],
    [1, ["audiences"]],
    [3, ["audiences", "radar", "competitors", "capabilities"]],
    [5, ["audiences"]],
  ]);
  const allowed = new Set();
  for (const [requestEpoch, names] of routes) {
    for (const name of names) allowed.add(`${requestEpoch}\0/api/intelligence/workspaces/${WORKSPACE_ID}/${name}\0`);
  }
  const seen = new Set();
  const usedResponses = new Set();
  const pairs = [];
  const unmatched = [];
  for (const failure of requestFailures) {
    const key = `${failure.epoch}\0${failure.path}\0${failure.query}`;
    if (failure.source !== "browser" || !/^r[1-9][0-9]*$/.test(failure.correlation) || !Number.isSafeInteger(failure.requestSequence) || failure.requestSequence < 1 || !Number.isFinite(failure.startedMs) || failure.startedMs < 0 || failure.method !== "GET" || failure.query !== "" || failure.error !== "net::ERR_ABORTED" || !allowed.has(key) || seen.has(key)) {
      unmatched.push({ failure, reason: seen.has(key) ? "duplicate eligible cancellation" : "ineligible request failure" });
      continue;
    }
    seen.add(key);
    const candidates = apiResponses.filter((response) =>
      response.source === "browser" &&
      /^r[1-9][0-9]*$/.test(response.correlation) &&
      response.method === "GET" &&
      response.epoch === failure.epoch &&
      response.path === failure.path &&
      response.query === failure.query &&
      response.requestSequence > failure.requestSequence &&
      Number.isSafeInteger(response.requestSequence) &&
      Number.isFinite(response.startedMs) &&
      response.status === 200 &&
      response.finished === null,
    );
    if (candidates.length !== 1 || usedResponses.has(candidates[0]?.correlation)) {
      unmatched.push({ failure, reason: candidates.length === 0 ? "no successful later browser read" : "replacement read is ambiguous or reused", candidateCorrelations: candidates.map((item) => item.correlation) });
      continue;
    }
    const replacement = candidates[0];
    usedResponses.add(replacement.correlation);
    pairs.push({ failureCorrelation: failure.correlation, replacementCorrelation: replacement.correlation, epoch: failure.epoch, phase: failure.phase, replacementPhase: replacement.phase, path: failure.path, query: failure.query, failureSequence: failure.requestSequence, replacementSequence: replacement.requestSequence, failureStartedMs: failure.startedMs, failureAtMs: failure.failedAtMs, replacementStartedMs: replacement.startedMs, failureError: failure.error, responseStatus: replacement.status, responseFinished: replacement.finished, responseFinishedMs: replacement.finishedMs });
  }
  return { pairs, unmatched };
}

async function drainResponseObservers() {
  const remaining = Math.max(1, Math.floor(controllerDeadline - performance.now()));
  let timer;
  const drained = await Promise.race([
    Promise.allSettled(observerPromises).then(() => true),
    new Promise((resolve) => { timer = setTimeout(() => resolve(false), remaining); }),
  ]);
  clearTimeout(timer);
  return drained;
}

async function browserAudienceSnapshot(endpoint, label) {
  const observed = await page.waitForResponse(
    (response) => response.request().method() === "GET" && new URL(response.url()).pathname === endpoint,
    { timeout: timeout() },
  ).then(async (response) => ({ response, envelope: await response.json() }))
    .catch((error) => ({ error }));
  if (observed.error) fail("BROWSER_READ", `${label} audience GET did not settle with valid JSON.`);
  const expected = observed.response;
  check(expected.status() === 200, "BROWSER_READ", `${label} audience GET did not return 200.`);
  assertSnapshot(observed.envelope?.data, label);
  return observed.envelope.data;
}

async function assertDrawerValues(dialog, label) {
  await dialog.getByRole("textbox", { name: "New audience" }).waitFor({ state: "visible", timeout: timeout() });
  const inputs = dialog.getByRole("textbox", { name: "Audience name" });
  check(await inputs.count() === grant.snapshot.items.length, "UI_MISMATCH", `${label} rendered audience count differs from the pinned set.`);
  for (let index = 0; index < grant.snapshot.items.length; index++) {
    const value = await inputs.nth(index).inputValue({ timeout: timeout() });
    check(value === grant.snapshot.items[index].name, "UI_MISMATCH", `${label} rendered audience names/order differ from the pinned set.`);
  }
}

async function inspectDrawer(endpoint, label, open) {
  epoch++;
  phase = label;
  const audienceRead = browserAudienceSnapshot(endpoint, label)
    .then((data) => ({ data }), (error) => ({ error }));
  await open();
  const dialog = page.getByRole("dialog", { name: "Research audiences" });
  await dialog.waitFor({ state: "visible", timeout: timeout() });
  const observed = await audienceRead;
  if (observed.error) throw observed.error;
  await assertDrawerValues(dialog, label);
  return dialog;
}

async function installDiagnostics(endpoint) {
  page.on("request", (request) => {
    const correlation = `r${++requestIndex}`;
    const url = new URL(request.url());
    requestMeta.set(request, { source: "browser", correlation, requestSequence: requestIndex, epoch, phase, startedMs: performance.now() - monotonicStart, method: request.method(), path: url.pathname, query: url.search });
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    const meta = requestMeta.get(request) ?? { source: "browser", correlation: "unknown", requestSequence: null, epoch, phase, startedMs: null, method: request.method(), path: url.pathname, query: url.search };
    const error = safeText(request.failure()?.errorText);
    requestFailures.push({ ...meta, status: null, error, finished: error, failedAtMs: performance.now() - monotonicStart, failurePhase: phase, failureEpoch: epoch });
  });
  page.on("pageerror", (error) => pageErrors.push({ epoch, message: safeText(error?.message ?? "page error") }));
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
      observerPromises.push(observer);
      if (url.pathname === "/api/identity/bootstrap" && request.method() === "POST") bootstrapStatuses.push(response.status());
    }
  });
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method().toUpperCase();
    const meta = requestMeta.get(request) ?? { correlation: "unknown", epoch, method, path: url.pathname };
    if (url.origin !== ORIGIN) {
      blockedRequests.push({ ...meta, reason: "external origin" });
      await route.abort();
      return;
    }
    if (method === "GET" || method === "HEAD") return route.continue();
    if (method === "POST" && url.pathname === "/api/identity/bootstrap" && request.postData() === "{}") {
      bootstrapAttempts++;
      if (bootstrapAttempts <= 2) return route.continue();
    }
    blockedRequests.push({ ...meta, reason: "write or unexpected method blocked" });
    await route.abort();
  });
  return endpoint;
}

async function run() {
  startedAt = Date.now();
  monotonicStart = performance.now();
  workDeadline = monotonicStart + WORK_MS;
  controllerDeadline = monotonicStart + CONTROLLER_MS;
  validateGrant();
  const { chromium } = createRequire(PLAYWRIGHT_PACKAGE)("playwright");
  browser = await chromium.launch({
    headless: true,
    executablePath: "/usr/bin/chromium",
    timeout: timeout(),
    env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]])),
    args: ["--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-sync", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  await context.addCookies([{ name: "sl_user_flows_subject", value: "owner", url: ORIGIN, sameSite: "Lax" }]);

  const identity = await api("/api/identity/me");
  const workspaces = await api("/api/identity/workspaces?limit=100");
  check(identity.status === 200 && identity.data?.actor?.id === ACTOR_ID && identity.data?.selectedWorkspaceId === WORKSPACE_ID, "IDENTITY", "Owner identity does not match the granted actor/workspace.");
  check(workspaces.status === 200 && workspaces.data?.items?.some((row) => row.id === WORKSPACE_ID && row.role === "owner"), "IDENTITY", "The granted actor is not the workspace owner.");
  const endpoint = `/api/intelligence/workspaces/${encodeURIComponent(WORKSPACE_ID)}/audiences`;
  const current = await api(endpoint);
  check(current.status === 200, "API_READ", "The direct audience read did not return 200.");
  assertSnapshot(current.data, "Direct audience read");

  page = await context.newPage();
  await installDiagnostics(endpoint);
  phase = "radar-initial";
  await page.goto(`${ORIGIN}/radar`, { waitUntil: "domcontentloaded", timeout: timeout() });
  await page.getByRole("button", { name: "Research audiences" }).waitFor({ state: "visible", timeout: timeout() });
  let dialog = await inspectDrawer(endpoint, "Initial drawer read", () => page.getByRole("button", { name: "Research audiences" }).click({ timeout: timeout() }));
  await dialog.getByRole("button", { name: "Close" }).click({ timeout: timeout() });
  epoch++;
  phase = "between-initial-and-reopen";
  dialog = await inspectDrawer(endpoint, "Reopened drawer read", () => page.getByRole("button", { name: "Research audiences" }).click({ timeout: timeout() }));
  phase = "radar-reload";
  await page.reload({ waitUntil: "domcontentloaded", timeout: timeout() });
  await page.getByRole("button", { name: "Research audiences" }).waitFor({ state: "visible", timeout: timeout() });
  epoch++;
  dialog = await inspectDrawer(endpoint, "Reloaded drawer read", () => page.getByRole("button", { name: "Research audiences" }).click({ timeout: timeout() }));
  const final = await api(endpoint);
  check(final.status === 200, "API_READ", "The final direct audience read did not return 200.");
  assertSnapshot(final.data, "Final direct audience read");
  check(bootstrapAttempts <= 2 && bootstrapStatuses.length === bootstrapAttempts && bootstrapStatuses.every((status) => status === 200), "IDENTITY_BOOTSTRAP", "Identity bootstrap count/status exceeded the approved read-only boundary.");
  check(blockedRequests.length === 0, "BLOCKED_REQUEST", "The browser attempted a blocked request.");
  check(pageErrors.length === 0, "PAGE_ERROR", "The browser raised a page error.");
  check(apiResponses.every((response) => response.status >= 200 && response.status < 300), "API_STATUS", "The browser received a non-2xx API response.");
  return { status: "pass", elapsedMs: Date.now() - startedAt, apiResponses, requestFailures, pageErrors, blockedRequests, bootstrapAttempts };
}

async function close() {
  const cleanupDeadline = Math.min(controllerDeadline, performance.now() + CLEANUP_MS);
  const cleanup = {};
  for (const [name, resource] of [["context", context], ["browser", browser]]) {
    try {
      if (!resource) { cleanup[name] = { acknowledged: true }; continue; }
      const remaining = Math.max(1, Math.floor(cleanupDeadline - performance.now()));
      let timer;
      const closed = await Promise.race([resource.close().then(() => true), new Promise((resolve) => { timer = setTimeout(() => resolve(false), remaining); })]);
      clearTimeout(timer);
      cleanup[name] = { acknowledged: closed };
    } catch { cleanup[name] = { acknowledged: false }; }
  }
  return cleanup;
}

function writeResult(result) {
  if (!grant) return;
  if (performance.now() >= controllerDeadline) fail("CONTROLLER_DEADLINE", "The 110-second controller deadline expired before evidence writing.");
  const dir = privateDirectory(grant.outputDir);
  const file = path.join(dir, `research-audiences-readonly-${runId}.json`);
  const fd = fs.openSync(file, "wx", 0o600);
  try { fs.writeFileSync(fd, `${JSON.stringify(result, null, 2)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  privateRegularFile(file, 0o600);
}

if (process.argv.includes("--check")) {
  process.stdout.write("research audiences read-only fixture syntax and import graph are valid\n");
} else {
  let result;
  let failure = null;
  try { result = await run(); } catch (error) {
    failure = { code: error?.code ?? "FIXTURE_FAILURE", message: String(error?.message ?? "Read-only recovery probe failed.").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 200) };
  }
  const cleanup = await close();
  const observersDrained = await drainResponseObservers();
  const cancellationClassification = cancellationPairs();
  const diagnosticFailure = cancellationClassification.unmatched.length > 0 || !observersDrained || pageErrors.length > 0 || blockedRequests.length > 0 || apiResponses.some((response) => response.status < 200 || response.status >= 300 || response.finished !== null);
  result = { ...(result ?? {}), schema: "slowlane-research-audiences-readonly-result/v1", runId, fixtureCommit: grant?.fixtureCommit ?? null, fixtureSha256: grant?.fixtureSha256 ?? null, applicationHarnessCommit: grant?.applicationHarnessCommit ?? null, productionCommit: grant?.productionCommit ?? null, snapshotSha256: grant?.expectedSnapshotSha256 ?? null, expectedSetVersion: grant?.expectedSetVersion ?? null, expectedNewAudienceId: grant?.expectedNewAudienceId ?? null, timing: { workBudgetMs: WORK_MS, cleanupBudgetMs: CLEANUP_MS, controllerBudgetMs: CONTROLLER_MS }, observersDrained, apiResponses, requestFailures, cancelledReadPairs: cancellationClassification.pairs, unmatchedRequestFailures: cancellationClassification.unmatched, pageErrors, blockedRequests, bootstrapAttempts, bootstrapStatuses, failure, cleanup, status: failure || diagnosticFailure || Object.values(cleanup).some((item) => !item.acknowledged) ? "failed" : "pass" };
  try { writeResult(result); } catch { result.status = "failed"; }
  process.stdout.write(`${JSON.stringify({ status: result.status, failure: result.failure?.code ?? null, requests: result.apiResponses.length, failedRequests: result.requestFailures.length })}\n`);
  if (result.status !== "pass") process.exitCode = 1;
}
