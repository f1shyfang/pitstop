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
const activeApiReads = new Map();
const responseObservers = [];
let browser;
let context;
let outsiderContext;
let started;
let deadline;
let controllerDeadline;
let cleanupDeadline;
let grant;
let holdLatched = false;
let bootstrapAttempts = 0;
let monotonicStart;
let requestIndex = 0;
let epoch = -1;
let phase = "preflight";
let expectedSnapshot;
let endpoint;
const writes = [];
const writeAttempts = [];
const unexpectedRequests = [];
const bootstrapStatuses = [];
const nativeNegativeProofs = [];
const requestFailureEvidence = [];
const mutationKeys = new Set();
const nativePermits = [];

function fail(code, message) { const error = new Error(message); error.code = code; throw error; }
function sha256(value) { return createHash("sha256").update(value).digest("hex"); }
function safeText(value) { return String(value ?? "unknown").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 180); }
function check(condition, code, message) { if (performance.now() >= deadline) fail("WORK_DEADLINE", "The bounded work window expired."); if (!condition) fail(code, message); }
function boundedTimeout(maximum = REQUEST_TIMEOUT) { check(true, "WORK_DEADLINE", "The bounded work window expired."); return Math.max(1, Math.min(maximum, Math.floor(deadline - performance.now()))); }
function sourceGit(repository, args) {
  const result = spawnSync("/usr/local/bin/git", args, { cwd: repository, env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C", LC_ALL: "C" }, encoding: "utf8", timeout: Math.max(1, Math.min(8_000, Math.floor(deadline - performance.now()))), maxBuffer: 1_000_000 });
  if (result.error || result.status !== 0) fail("SOURCE_PIN", "A source pin could not be verified.");
  return result.stdout.trim();
}
function privateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid() || (stat.mode & 0o777) !== 0o700) fail("OUTPUT_PATH", "The evidence directory must be a physical user-owned directory with mode 0700.");
  return fs.realpathSync(directory);
}
function validateAuthority() {
  const grantPath = process.env.SLOWLANE_COMPETITOR_LIFECYCLE_GRANT;
  if (!grantPath || !path.isAbsolute(grantPath)) fail("AUTHORITY", "An absolute private grant path is required.");
  const grantStat = fs.lstatSync(grantPath);
  if (!grantStat.isFile() || grantStat.isSymbolicLink() || grantStat.uid !== process.getuid() || (grantStat.mode & 0o777) !== 0o600) fail("AUTHORITY", "The grant must be a physical user-owned mode-0600 file.");
  const raw = fs.readFileSync(grantPath, "utf8");
  let parsed;
  try { parsed = JSON.parse(raw); } catch { fail("AUTHORITY", "The private grant is invalid JSON."); }
  const required = ["schema", "fixtureCommit", "fixtureSha256", "applicationHarnessCommit", "productionCommit", "outputDir", "expiresAt", "expectedCompetitorSnapshotPath", "expectedCompetitorSnapshotSha256", "ownerActorId", "outsiderActorId", "newCompetitorName", "newCompetitorWebsite", "editedName"];
  if (!parsed || Object.keys(parsed).sort().join("\0") !== required.sort().join("\0")) fail("AUTHORITY", "The grant has an unexpected contract shape.");
  const { outputDir, fixtureCommit, fixtureSha256, applicationHarnessCommit, productionCommit, expiresAt } = parsed;
  if (parsed.schema !== "slowlane-competitor-lifecycle-authority/v1" || !path.isAbsolute(outputDir) || !/^[a-f0-9]{40}$/i.test(fixtureCommit ?? "") || !/^[a-f0-9]{64}$/i.test(fixtureSha256 ?? "") || !/^[a-f0-9]{40}$/i.test(applicationHarnessCommit ?? "") || !/^[a-f0-9]{40}$/i.test(productionCommit ?? "") || !path.isAbsolute(parsed.expectedCompetitorSnapshotPath) || !/^[a-f0-9]{64}$/i.test(parsed.expectedCompetitorSnapshotSha256 ?? "") || !/^[0-9a-f-]{36}$/i.test(parsed.ownerActorId ?? "") || !/^[0-9a-f-]{36}$/i.test(parsed.outsiderActorId ?? "") || parsed.ownerActorId === parsed.outsiderActorId || typeof parsed.newCompetitorName !== "string" || !parsed.newCompetitorName.trim() || parsed.newCompetitorName.length > 160 || typeof parsed.editedName !== "string" || !parsed.editedName.trim() || parsed.editedName.length > 160 || parsed.editedName === parsed.newCompetitorName || typeof parsed.newCompetitorWebsite !== "string" || !/^https:\/\/[a-z0-9.-]+\.invalid\/?$/i.test(parsed.newCompetitorWebsite) || !Number.isFinite(Date.parse(expiresAt)) || Date.parse(expiresAt) <= Date.now() || Date.parse(expiresAt) > Date.now() + 60 * 60_000) fail("AUTHORITY", "The grant fields, pins, or lifetime are invalid.");
  privateDirectory(outputDir);
  const snapshotInfo = fs.lstatSync(parsed.expectedCompetitorSnapshotPath);
  if (!snapshotInfo.isFile() || snapshotInfo.isSymbolicLink() || snapshotInfo.uid !== process.getuid() || (snapshotInfo.mode & 0o777) !== 0o600) fail("SNAPSHOT", "The expected competitor snapshot must be a user-owned mode-0600 file.");
  const snapshotRaw = fs.readFileSync(parsed.expectedCompetitorSnapshotPath, "utf8");
  if (sha256(snapshotRaw) !== parsed.expectedCompetitorSnapshotSha256) fail("SNAPSHOT", "The expected competitor snapshot hash differs from the grant.");
  try { expectedSnapshot = JSON.parse(snapshotRaw); } catch { fail("SNAPSHOT", "The expected competitor snapshot is invalid JSON."); }
  if (!Array.isArray(expectedSnapshot?.items) || expectedSnapshot.items.some((row) => !/^[0-9a-f-]{36}$/i.test(row?.id ?? "") || typeof row.name !== "string" || !(row.website === null || typeof row.website === "string") || typeof row.description !== "string" || !(row.metaPageId === null || typeof row.metaPageId === "string") || !Number.isSafeInteger(row.version)) || new Set(expectedSnapshot.items.map((row) => row.id)).size !== expectedSnapshot.items.length || expectedSnapshot.items.some((row) => row.name === parsed.newCompetitorName || row.name === parsed.editedName || row.website === parsed.newCompetitorWebsite)) fail("SNAPSHOT", "The expected active competitor snapshot or unique append values are invalid.");
  if (sourceGit(FIXTURE_REPOSITORY, ["rev-parse", "HEAD"]) !== fixtureCommit || sourceGit(FIXTURE_REPOSITORY, ["status", "--porcelain", "--untracked-files=all"]) !== "" || sha256(fs.readFileSync(SCRIPT)) !== fixtureSha256) fail("FIXTURE_SOURCE", "Fixture source differs from its pinned clean commit.");
  if (sourceGit(APP_HARNESS_REPOSITORY, ["rev-parse", "HEAD"]) !== applicationHarnessCommit || sourceGit(APP_REPOSITORY, ["rev-parse", "HEAD"]) !== productionCommit) fail("APP_SOURCE", "Running app or harness source differs from its pinned commit.");
  const consumed = path.join(outputDir, `.competitor-lifecycle-grant-${sha256(raw)}.consumed`);
  const fd = fs.openSync(consumed, "wx", 0o600); fs.writeFileSync(fd, `${new Date().toISOString()}\n`); fs.closeSync(fd);
  grant = { outputDirectory: outputDir, ...parsed };
}
function assertUrl(value) { const url = new URL(value, ORIGIN); if (url.origin !== ORIGIN || !url.pathname.startsWith("/api/") || url.username || url.password) fail("ORIGIN", "A request escaped the fixed loopback API origin."); return url; }
async function native(contextValue, method, route, body, key) {
  const url = assertUrl(route);
  let permit = null;
  if (method === "GET") {
    if (body !== undefined || key !== undefined) fail("NATIVE_METHOD", "Native reads must be bodyless GET requests.");
  } else {
    permit = nativePermits.find((candidate) => candidate.context === contextValue && candidate.method === method && candidate.path === url.pathname && candidate.query === url.search && candidate.phase === phase && JSON.stringify(candidate.body) === JSON.stringify(body) && candidate.key === key);
    if (method !== "PATCH" || url.search !== "" || !permit || permit.attempts !== 0 || !key || mutationKeys.has(key)) {
      holdLatched = Boolean(permit?.attempts || nativePermits.some((candidate) => candidate.context === contextValue && candidate.method === method && candidate.path === url.pathname));
      fail("NATIVE_WRITE_FENCE", "Native writes are limited to the two exact registered denial probes.");
    }
    permit.attempts++;
    mutationKeys.add(key);
  }
  const timeout = boundedTimeout(); const correlation = `n${++requestIndex}`; const requestEpoch = epoch; const requestPhase = phase; const startedMs = performance.now() - monotonicStart;
  let response;
  try { response = await contextValue.request.fetch(url.toString(), { method, headers: { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin", Accept: "application/json", ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(key ? { "Idempotency-Key": key } : {}) }, ...(body === undefined ? {} : { data: body }), timeout, maxRedirects: 0, failOnStatusCode: false }); }
  catch (error) { if (permit) holdLatched = true; nativeFailures.push({ source: "native", correlation, requestSequence: requestIndex, epoch: requestEpoch, phase: requestPhase, startedMs, method, path: url.pathname, query: url.search, error: safeText(error?.message) }); throw error; }
  let envelope; let parseError = null; try { envelope = await response.json(); } catch (error) { parseError = safeText(error?.message); }
  const record = { source: "native", correlation, requestSequence: requestIndex, epoch: requestEpoch, phase: requestPhase, startedMs, method, path: url.pathname, query: url.search, status: response.status(), finished: parseError, finishedMs: performance.now() - monotonicStart, code: envelope?.error?.code ?? null };
  apiResponses.push(record);
  if (permit && (parseError !== null || response.status() !== permit.expectedStatus || record.code !== permit.expectedCode)) holdLatched = true;
  return { status: response.status(), data: envelope?.data, code: envelope?.error?.code, record };
}
function permitNativePatch(contextValue, route, body, requestPhase, expectedStatus, expectedCode) {
  const key = newKey();
  nativePermits.push({ context: contextValue, method: "PATCH", path: route, query: "", body, phase: requestPhase, key, expectedStatus, expectedCode, attempts: 0 });
  return key;
}
function record(name, evidence = {}) { cases.push({ name, status: "pass", ...evidence }); }
function dto(value) { return { id: value.id, name: value.name, website: value.website, description: value.description, metaPageId: value.metaPageId, version: value.version }; }
function assertRows(actual, expected, label) { assert.deepEqual(actual.map(dto), expected.map(dto), `${label} differs from full ordered snapshot`); }
function newKey() { return randomUUID(); }
async function browserList(page, expected, label) {
  const observed = await page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === endpoint, { timeout: boundedTimeout() }).then(async (response) => ({ response, body: await response.json() })).catch((error) => ({ error }));
  if (observed.error) fail("BROWSER_READ", `${label} collection GET did not complete.`);
  check(observed.response.status() === 200, "BROWSER_READ", `${label} collection GET was not successful.`);
  assertRows(observed.body?.data, expected, label);
}
async function uiRows(dialog, expected, label) {
  const rows = dialog.locator("button.competitor-row");
  await rows.first().waitFor({ state: "visible", timeout: boundedTimeout() }).catch(() => {});
  const actualCount = await rows.count();
  check(actualCount === expected.length, "UI_SNAPSHOT", `${label} competitor count differs from expected snapshot.`);
  for (let i = 0; i < expected.length; i++) {
    const row = rows.nth(i);
    check((await row.locator("strong").innerText({ timeout: boundedTimeout() })).trim() === expected[i].name, "UI_SNAPSHOT", `${label} competitor names/order differ from expected snapshot.`);
    check((await row.locator("small").innerText({ timeout: boundedTimeout() })).trim() === (expected[i].website || "No website"), "UI_SNAPSHOT", `${label} competitor website differs from expected snapshot.`);
  }
}
function cancellationPairs() {
  const keys = new Set();
  const allowedByEpoch = new Map([[0, ["radar", "competitors", "capabilities"]], [1, ["competitors"]], [4, ["radar", "competitors", "capabilities"]], [5, ["competitors"]], [7, ["radar", "competitors", "capabilities"]], [8, ["competitors"]]]);
  const phaseByEpoch = new Map([[0, "radar-initial"], [1, "competitor-initial"], [4, "radar-edited-reload"], [5, "competitor-edited-reopen"], [7, "radar-archived-reload"], [8, "competitor-archived-reopen"]]);
  for (const [e, names] of allowedByEpoch) for (const name of names) keys.add(`${e}\0${phaseByEpoch.get(e)}\0/api/intelligence/workspaces/${WORKSPACE_ID}/${name}\0`);
  const seen = new Set(); const used = new Set(); const pairs = []; const unmatched = [];
  for (const f of requestFailures) {
    const key = `${f.epoch}\0${f.phase}\0${f.path}\0${f.query}`;
    if (f.source !== "browser" || !/^r[1-9][0-9]*$/.test(f.correlation) || !Number.isSafeInteger(f.requestSequence) || f.requestSequence < 1 || !Number.isFinite(f.startedMs) || f.startedMs < 0 || f.method !== "GET" || f.query !== "" || f.error !== "net::ERR_ABORTED" || !keys.has(key) || seen.has(key)) { unmatched.push({ failure: f, reason: seen.has(key) ? "duplicate eligible cancellation" : "ineligible request failure" }); continue; }
    seen.add(key);
    const matches = apiResponses.filter((r) => r.source === "browser" && /^r[1-9][0-9]*$/.test(r.correlation) && Number.isSafeInteger(r.requestSequence) && r.requestSequence > f.requestSequence && Number.isFinite(r.startedMs) && r.epoch === f.epoch && r.phase === f.phase && r.method === "GET" && r.path === f.path && r.query === f.query && r.status === 200 && r.finished === null);
    if (matches.length !== 1 || used.has(matches[0]?.correlation)) { unmatched.push({ failure: f, reason: matches.length === 0 ? "no successful later read" : "replacement read ambiguous or reused", candidates: matches.map((m) => m.correlation) }); continue; }
    used.add(matches[0].correlation); pairs.push({ failure: f, replacement: matches[0] });
  }
  return { pairs, unmatched };
}
async function installDiagnostics(page, endpointValue, uiOperations) {
  page.on("request", (request) => {
    const url = new URL(request.url()); const correlation = `r${++requestIndex}`;
    const meta = { source: "browser", correlation, requestSequence: requestIndex, epoch, phase, startedMs: performance.now() - monotonicStart, method: request.method(), path: url.pathname, query: url.search };
    requestMeta.set(request, meta);
    if (meta.method === "GET" && meta.path.startsWith("/api/")) {
      let resolveDone;
      const state = { meta, status: null, done: new Promise((resolve) => { resolveDone = resolve; }), resolveDone };
      state.resolveDone = resolveDone;
      activeApiReads.set(request, state);
    }
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url()); const meta = requestMeta.get(request) ?? { source: "browser", correlation: "unknown", requestSequence: null, epoch, phase, startedMs: null, method: request.method(), path: url.pathname, query: url.search };
    const error = safeText(request.failure()?.errorText);
    requestFailures.push({ ...meta, status: null, error, failedAtMs: performance.now() - monotonicStart });
    const state = activeApiReads.get(request);
    if (state) { state.failed = error; activeApiReads.delete(request); state.resolveDone(); }
  });
  page.on("pageerror", (error) => pageErrors.push({ epoch, phase, message: safeText(error?.message) }));
  page.on("response", (response) => {
    const url = new URL(response.url()); if (!url.pathname.startsWith("/api/")) return;
    const request = response.request(); const meta = requestMeta.get(request) ?? { source: "browser", correlation: "unknown", requestSequence: null, epoch, phase, startedMs: null, method: request.method(), path: url.pathname, query: url.search };
    const state = activeApiReads.get(request);
    const item = { ...meta, status: response.status(), finished: "pending", finishedMs: null }; apiResponses.push(item);
    if (state) state.status = response.status();
    responseObservers.push(response.finished().then((error) => {
      item.finished = error === null ? null : safeText(error); item.finishedMs = performance.now() - monotonicStart;
      if (state) { state.finished = item.finished; activeApiReads.delete(request); state.resolveDone(); }
    }, (error) => {
      item.finished = safeText(error); item.finishedMs = performance.now() - monotonicStart;
      if (state) { state.failed = item.finished; activeApiReads.delete(request); state.resolveDone(); }
    }));
    if (url.pathname === "/api/identity/bootstrap" && request.method() === "POST") bootstrapStatuses.push(response.status());
  });
  await page.route("**/*", async (route) => {
    const req = route.request(); const url = new URL(req.url()); const method = req.method().toUpperCase(); const meta = requestMeta.get(req) ?? { epoch, phase, method, path: url.pathname, query: url.search, correlation: "unknown" };
    if (url.origin !== ORIGIN) { blockedRequests.push({ ...meta, reason: "external origin" }); unexpectedRequests.push({ ...meta, reason: "external origin" }); await route.abort(); return; }
    if (!url.pathname.startsWith("/api/")) { if (method === "GET" || method === "HEAD") return route.continue(); blockedRequests.push({ ...meta, reason: "unexpected non-API method" }); unexpectedRequests.push({ ...meta, reason: "unexpected non-API method" }); await route.abort(); return; }
    if (method === "GET" || method === "HEAD") return route.continue();
    if (method === "POST" && url.pathname === "/api/identity/bootstrap") { bootstrapAttempts++; if (url.search === "" && req.postData() === "{}" && bootstrapAttempts <= 3) return route.continue(); }
    const operation = uiOperations.find((item) => item.method === method && item.path === url.pathname && item.epoch === epoch && item.phase === phase && url.search === "");
    if (operation) {
      operation.attempts++;
      let body; try { body = req.postDataJSON(); } catch { body = null; }
      const idempotency = req.headers()["idempotency-key"];
      if (operation.attempts === 1 && JSON.stringify(body) === JSON.stringify(operation.body) && typeof idempotency === "string" && idempotency.length >= 16 && !mutationKeys.has(idempotency)) { mutationKeys.add(idempotency); writes.push({ request: req, operation, idempotencyKey: idempotency }); return route.continue(); }
      holdLatched = true;
      blockedRequests.push({ ...meta, reason: operation.attempts > 1 ? "duplicate UI mutation attempt" : "UI mutation body mismatch" }); unexpectedRequests.push({ ...meta, reason: "UI mutation preflight mismatch" }); await route.abort(); return;
    }
    blockedRequests.push({ ...meta, reason: "unexpected business write" }); unexpectedRequests.push({ ...meta, reason: "unexpected business write" }); await route.abort();
  });
}
async function waitWrite(page, method, pathValue) {
  return page.waitForResponse((r) => r.request().method() === method && new URL(r.url()).pathname === pathValue, { timeout: boundedTimeout() }).then(async (response) => ({ response, envelope: await response.json() })).catch((error) => ({ error }));
}
async function assertNativeSnapshot(ctx, label, expected) {
  const got = await native(ctx, "GET", endpoint);
  check(got.status === 200 && Array.isArray(got.data), "READBACK", `${label} collection read failed.`);
  assertRows(got.data, expected, label);
  return got.data;
}
async function waitForPostMutationApiReads(startSequence, activeAtStart, requiredPaths, label) {
  const apiRoot = `/api/intelligence/workspaces/${WORKSPACE_ID}/`;
  const required = new Set(requiredPaths.map((name) => `${apiRoot}${name}`));
  const matching = (item) => item.source === "browser" && item.phase === phase && item.requestSequence > startSequence && item.method === "GET" && item.path.startsWith(apiRoot);
  const relevant = (item) => item.source === "browser" && item.method === "GET" && item.path.startsWith("/api/") && (activeAtStart.has(item.requestSequence) || (item.requestSequence > startSequence && item.phase === phase));
  while (true) {
    check(true, "WORK_DEADLINE", `The bounded work window expired while waiting for ${label}.`);
    const failures = requestFailures.filter(relevant);
    if (failures.length) fail("POST_MUTATION_READ", `${label} included a failed browser API read.`);
    const responses = apiResponses.filter(relevant);
    for (const response of responses) {
      if (response.status !== 200) fail("POST_MUTATION_READ", `${label} included a non-200 browser API read.`);
      if (response.finished !== "pending" && response.finished !== null) fail("POST_MUTATION_READ", `${label} included an incomplete browser API response.`);
    }
    const causalResponses = responses.filter(matching);
    const completedPaths = new Set(causalResponses.filter((response) => response.status === 200 && response.finished === null).map((response) => response.path));
    const missingPaths = [...required].filter((pathValue) => !completedPaths.has(pathValue));
    const active = [...activeApiReads.values()];
    if (missingPaths.length === 0 && active.length === 0) {
      return { startSequence, endSequence: requestIndex, completedPaths: [...completedPaths].sort(), responseCount: responses.length, activeApiReadsSettled: true };
    }
    if (active.length) {
      let timer;
      const settled = await Promise.race([
        Promise.all(active.map((state) => state.done)).then(() => true),
        new Promise((resolve) => { timer = setTimeout(() => resolve(false), boundedTimeout()); }),
      ]);
      clearTimeout(timer);
      if (!settled) fail("POST_MUTATION_READ", `${label} did not settle within the work budget.`);
      continue;
    }
    await page.waitForRequest((request) => {
      const meta = requestMeta.get(request);
      return meta?.source === "browser" && meta.phase === phase && meta.requestSequence > startSequence && request.method() === "GET" && missingPaths.includes(new URL(request.url()).pathname);
    }, { timeout: boundedTimeout() }).catch(() => fail("POST_MUTATION_READ", `${label} did not issue every required API read.`));
  }
}
async function run() {
  started = Date.now(); monotonicStart = performance.now(); deadline = monotonicStart + WORK_MS; controllerDeadline = monotonicStart + CONTROLLER_MS;
  validateAuthority();
  const { chromium } = createRequire(PLAYWRIGHT_PACKAGE)("playwright");
  browser = await chromium.launch({ headless: true, executablePath: "/usr/bin/chromium", timeout: boundedTimeout(), env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"].filter((k) => process.env[k] !== undefined).map((k) => [k, process.env[k]])), args: ["--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-sync", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] });
  context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  await context.addCookies([{ name: "sl_user_flows_subject", value: "owner", url: ORIGIN, sameSite: "Lax" }]);
  const me = await native(context, "GET", "/api/identity/me");
  const workspaces = await native(context, "GET", "/api/identity/workspaces?limit=100");
  check(me.status === 200 && workspaces.status === 200 && me.data?.actor?.id === grant.ownerActorId && me.data?.selectedWorkspaceId === WORKSPACE_ID && workspaces.data?.items?.some((w) => w.id === WORKSPACE_ID && w.role === "owner"), "IDENTITY", "Owner identity/workspace verification failed.");
  const ownerActorId = me.data.actor.id;
  endpoint = `/api/intelligence/workspaces/${WORKSPACE_ID}/competitors`;
  const baselineResponse = await native(context, "GET", endpoint);
  check(baselineResponse.status === 200 && Array.isArray(baselineResponse.data), "BASELINE", "Could not read active competitor collection.");
  assertRows(baselineResponse.data, expectedSnapshot.items, "owner preflight");
  const originals = baselineResponse.data.map(dto);
  const name = grant.newCompetitorName; const rawWebsite = grant.newCompetitorWebsite; const normalizedWebsite = new URL(rawWebsite).href.replace(/\/$/, "");
  check(!originals.some((r) => r.name === name || r.website === normalizedWebsite || r.website === rawWebsite), "UNIQUE", "Granted competitor values already exist.");
  record("verified owner and exact original active set", { ownerActorId, workspaceId: WORKSPACE_ID, originalCount: originals.length });

  outsiderContext = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  await outsiderContext.addCookies([{ name: "sl_user_flows_subject", value: "outsider", url: ORIGIN, sameSite: "Lax" }]);
  const outsiderMe = await native(outsiderContext, "GET", "/api/identity/me");
  check(outsiderMe.status === 200 && outsiderMe.data?.actor?.id === grant.outsiderActorId && outsiderMe.data.actor.id !== ownerActorId, "OUTSIDER_IDENTITY", "Actual outsider identity could not be verified.");
  const outsiderActorId = outsiderMe.data.actor.id;
  const page = await context.newPage();
  const uiOps = [
    { name: "create", method: "POST", path: endpoint, epoch: 2, phase: "competitor-create", body: { name, website: rawWebsite, metaPageId: null }, attempts: 0 },
    { name: "edit", method: "PATCH", path: `${endpoint}/PENDING`, epoch: 3, phase: "competitor-edit", body: null, attempts: 0 },
    { name: "archive", method: "DELETE", path: `${endpoint}/PENDING`, epoch: 6, phase: "competitor-archive", body: { expectedVersion: 2 }, attempts: 0 },
  ];
  await installDiagnostics(page, endpoint, uiOps);
  epoch = 0; phase = "radar-initial";
  await page.goto(`${ORIGIN}/radar`, { waitUntil: "domcontentloaded", timeout: boundedTimeout() });
  await page.getByRole("button", { name: "Your competitors" }).waitFor({ state: "visible", timeout: boundedTimeout() });
  const initialRead = page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === endpoint, { timeout: boundedTimeout() }).then(async (r) => ({ r, body: await r.json() })).catch((error) => ({ error }));
  epoch = 1; phase = "competitor-initial";
  await page.getByRole("button", { name: "Your competitors" }).click({ timeout: boundedTimeout() });
  let dialog = page.getByRole("dialog", { name: "Your competitors" }); await dialog.waitFor({ state: "visible", timeout: boundedTimeout() });
  const firstRead = await initialRead; if (firstRead.error) fail("BROWSER_READ", "Initial competitor collection read failed.");
  check(firstRead.r.status() === 200, "BROWSER_READ", "Initial competitor list read failed."); assertRows(firstRead.body?.data, originals, "initial UI collection");
  await uiRows(dialog, originals, "initial competitor drawer");
  await dialog.getByRole("button", { name: "Add" }).click({ timeout: boundedTimeout() });
  const addDialog = page.getByRole("dialog", { name: "Add a competitor" }); await addDialog.waitFor({ state: "visible", timeout: boundedTimeout() });
  await addDialog.getByLabel("Name").fill(name, { timeout: boundedTimeout() });
  await addDialog.getByLabel("Website").fill(rawWebsite, { timeout: boundedTimeout() });
  const createBody = { name, website: rawWebsite, metaPageId: null };
  uiOps[0].body = createBody;
  epoch = 2; phase = "competitor-create";
  const createSettled = waitWrite(page, "POST", endpoint);
  const createListRead = page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === endpoint, { timeout: boundedTimeout() }).then(async (r) => ({ r, body: await r.json() })).catch((error) => ({ error }));
  let createResult;
  try {
    await addDialog.getByRole("button", { name: "Add competitor" }).click({ timeout: boundedTimeout() });
    createResult = await createSettled;
  } catch (error) { if (uiOps[0].attempts > 0) holdLatched = true; throw error; }
  if (createResult.error) { holdLatched = uiOps[0].attempts > 0; fail("CREATE_UNCERTAIN", "UI create request did not settle."); }
  if (createResult.response.status() !== 201) { holdLatched = true; fail("CREATE", "UI competitor create did not return 201."); }
  const created = createResult.envelope?.data;
  check(created?.id && created.version === 1 && created.name === name && created.website === normalizedWebsite && created.description === "" && created.metaPageId === null, "CREATE_DTO", "Create response did not match the expected v1 competitor.");
  check(uiOps[0].attempts === 1 && writes.filter((x) => x.operation.name === "create").length === 1, "WRITE_CAP", "Expected exactly one UI create attempt.");
  let current = [...originals, dto(created)];
  await assertNativeSnapshot(context, "after create", current);
  check(created.id && !originals.some((r) => r.id === created.id), "CREATE_ID", "Created competitor ID was not unique.");
  record("UI create appends one v1 competitor and preserves originals", { competitorId: created.id, website: created.website, version: created.version });

  await addDialog.waitFor({ state: "hidden", timeout: boundedTimeout() });
  const createdList = await createListRead; if (createdList.error) fail("BROWSER_READ", "Post-create collection reload failed.");
  check(createdList.r.status() === 200, "BROWSER_READ", "Post-create collection reload was not successful."); assertRows(createdList.body?.data, current, "post-create collection GET"); await uiRows(dialog, current, "post-create competitor drawer");
  epoch = 3; phase = "competitor-edit";
  const editPath = `${endpoint}/${created.id}`; uiOps[1].path = editPath; uiOps[1].body = { name: grant.editedName, website: normalizedWebsite, metaPageId: null, expectedVersion: 1 };
  await dialog.locator("button.competitor-row").filter({ hasText: name }).click({ timeout: boundedTimeout() });
  const editDialog = page.getByRole("dialog", { name: "Competitor", exact: true }); await editDialog.waitFor({ state: "visible", timeout: boundedTimeout() });
  await editDialog.getByLabel("Name").fill(uiOps[1].body.name, { timeout: boundedTimeout() });
  const editSettled = waitWrite(page, "PATCH", editPath);
  let editResult;
  try { await editDialog.getByRole("button", { name: "Save" }).click({ timeout: boundedTimeout() }); editResult = await editSettled; }
  catch (error) { if (uiOps[1].attempts > 0) holdLatched = true; throw error; }
  if (editResult.error) { holdLatched = uiOps[1].attempts > 0; fail("EDIT_UNCERTAIN", "UI edit request did not settle."); }
  if (editResult.response.status() !== 200) { holdLatched = true; fail("EDIT", "UI competitor edit did not return 200."); }
  const edited = editResult.envelope?.data;
  check(edited?.id === created.id && edited.version === 2 && edited.name === uiOps[1].body.name && edited.website === normalizedWebsite && edited.description === "" && edited.metaPageId === null, "EDIT_DTO", "Edit response did not match expected v2 competitor.");
  check(uiOps[1].attempts === 1, "WRITE_CAP", "Expected exactly one UI edit attempt.");
  current = [...originals, dto(edited)]; await assertNativeSnapshot(context, "after edit", current);
  record("UI edit updates only the appended competitor to v2", { competitorId: edited.id, version: edited.version });

  epoch = 3; phase = "competitor-stale-denial";
  const staleBody = { name: `${name.slice(0, 145)} Stale`, expectedVersion: 1 };
  const stale = await native(context, "PATCH", editPath, staleBody, permitNativePatch(context, editPath, staleBody, phase, 409, "CONFLICT"));
  check(stale.status === 409 && stale.code === "CONFLICT", "STALE_DENIAL", "Stale owner update was not rejected with 409 CONFLICT.");
  nativeNegativeProofs.push({ kind: "stale-owner", correlation: stale.record.correlation, requestSequence: stale.record.requestSequence, status: stale.status, code: stale.code });
  assertRows((await native(context, "GET", endpoint)).data, current, "post-stale owner readback");
  record("stale owner edit is rejected without changing the row", { status: stale.status, code: stale.code });

  epoch = 3; phase = "competitor-outsider-denial";
  const outsideBody = { name: `${name.slice(0, 142)} Outsider`, expectedVersion: 2 };
  const outside = await native(outsiderContext, "PATCH", editPath, outsideBody, permitNativePatch(outsiderContext, editPath, outsideBody, phase, 404, "NOT_FOUND"));
  check(outside.status === 404 && outside.code === "NOT_FOUND", "OUTSIDER_DENIAL", "Actual outsider update was not rejected with 404 NOT_FOUND.");
  nativeNegativeProofs.push({ kind: "outsider", actorId: outsiderActorId, correlation: outside.record.correlation, requestSequence: outside.record.requestSequence, status: outside.status, code: outside.code });
  assertRows((await native(context, "GET", endpoint)).data, current, "post-outsider owner readback");
  record("actual outsider edit is rejected without changing the row", { actorId: outsiderActorId, status: outside.status, code: outside.code });

  epoch = 4; phase = "radar-edited-reload";
  await page.reload({ waitUntil: "domcontentloaded", timeout: boundedTimeout() });
  await page.getByRole("button", { name: "Your competitors" }).waitFor({ state: "visible", timeout: boundedTimeout() });
  const editedReloadRead = page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === endpoint, { timeout: boundedTimeout() }).then(async (r) => ({ r, body: await r.json() })).catch((error) => ({ error }));
  epoch = 5; phase = "competitor-edited-reopen";
  await page.getByRole("button", { name: "Your competitors" }).click({ timeout: boundedTimeout() }); dialog = page.getByRole("dialog", { name: "Your competitors" }); await dialog.waitFor({ state: "visible", timeout: boundedTimeout() });
  const editedReload = await editedReloadRead; if (editedReload.error) fail("BROWSER_READ", "Edited page reload read failed."); assertRows(editedReload.body?.data, current, "edited reload GET"); await uiRows(dialog, current, "edited reload drawer");
  record("reload displays edited persisted v2 competitor", { itemCount: current.length });

  const archivedVersion = 2; uiOps[2].path = editPath; uiOps[2].body = { expectedVersion: archivedVersion };
  await dialog.locator("button.competitor-row").filter({ hasText: edited.name }).click({ timeout: boundedTimeout() });
  const archiveDialog = page.getByRole("dialog", { name: "Competitor", exact: true }); await archiveDialog.waitFor({ state: "visible", timeout: boundedTimeout() });
  epoch = 6; phase = "competitor-archive";
  const archiveReadBaseline = requestIndex;
  const archiveActiveReadBaseline = new Set([...activeApiReads.values()].map((state) => state.meta.requestSequence));
  const archiveSettled = waitWrite(page, "DELETE", editPath);
  let archiveResult;
  try { await archiveDialog.getByRole("button", { name: "Remove" }).click({ timeout: boundedTimeout() }); archiveResult = await archiveSettled; }
  catch (error) { if (uiOps[2].attempts > 0) holdLatched = true; throw error; }
  if (archiveResult.error) { holdLatched = uiOps[2].attempts > 0; fail("ARCHIVE_UNCERTAIN", "UI archive request did not settle."); }
  if (archiveResult.response.status() !== 200) { holdLatched = true; fail("ARCHIVE", "UI competitor archive did not return 200."); }
  check(archiveResult.envelope?.data?.id === created.id && archiveResult.envelope.data.version === 3 && archiveResult.envelope.data.archived === true, "ARCHIVE_DTO", "Archive response did not match expected v3 archived result.");
  check(uiOps[2].attempts === 1, "WRITE_CAP", "Expected exactly one UI archive attempt.");
  current = originals; await assertNativeSnapshot(context, "after archive", current);
  await archiveDialog.waitFor({ state: "hidden", timeout: boundedTimeout() });
  const settledArchiveReads = await waitForPostMutationApiReads(archiveReadBaseline, archiveActiveReadBaseline, ["radar", "competitors", "capabilities"], "post-archive Radar refresh");
  record("post-archive API refreshes finish before page reload", settledArchiveReads);
  record("UI remove archives the new row and leaves original active set", { competitorId: created.id, version: 3, archived: true });

  epoch = 7; phase = "radar-archived-reload";
  await page.reload({ waitUntil: "domcontentloaded", timeout: boundedTimeout() });
  await page.getByRole("button", { name: "Your competitors" }).waitFor({ state: "visible", timeout: boundedTimeout() });
  const archivedRead = page.waitForResponse((r) => r.request().method() === "GET" && new URL(r.url()).pathname === endpoint, { timeout: boundedTimeout() }).then(async (r) => ({ r, body: await r.json() })).catch((error) => ({ error }));
  epoch = 8; phase = "competitor-archived-reopen";
  await page.getByRole("button", { name: "Your competitors" }).click({ timeout: boundedTimeout() }); dialog = page.getByRole("dialog", { name: "Your competitors" }); await dialog.waitFor({ state: "visible", timeout: boundedTimeout() });
  const archivedReload = await archivedRead; if (archivedReload.error) fail("BROWSER_READ", "Archived page reload read failed."); assertRows(archivedReload.body?.data, originals, "archived reload GET"); await uiRows(dialog, originals, "archived reload drawer");
  assertRows((await native(context, "GET", endpoint)).data, originals, "final active collection");
  check(uiOps.every((op) => op.attempts === 1) && writes.length === 3, "WRITE_CAP", "The flow did not make exactly three allowed UI mutations.");
  check(nativePermits.length === 2 && nativePermits.every((permit) => permit.attempts === 1) && mutationKeys.size === 5, "NATIVE_WRITE_CAP", "The flow did not make exactly two unique registered denial probes.");
  check(bootstrapAttempts <= 3 && bootstrapStatuses.length === bootstrapAttempts && bootstrapStatuses.every((s) => s === 200), "BOOTSTRAP", "Unexpected identity bootstrap count/status.");
  check(unexpectedRequests.length === 0 && pageErrors.length === 0, "BROWSER_RUNTIME", "Blocked requests or page errors were observed.");
  record("archive persists across reload and original active set is intact", { activeCount: originals.length, successfulUiWrites: writes.length });
  return { status: "pass", cases, elapsedMs: Date.now() - started };
}
async function drainObservers() {
  const remaining = Math.max(1, Math.floor(cleanupDeadline - performance.now())); let timer;
  const done = await Promise.race([Promise.allSettled(responseObservers).then(() => true), new Promise((resolve) => { timer = setTimeout(() => resolve(false), remaining); })]); clearTimeout(timer); return done;
}
async function closeResources() {
  const out = {};
  for (const [name, resource] of [["outsiderContext", outsiderContext], ["browserContext", context], ["browser", browser]]) {
    try { if (!resource) { out[name] = { acknowledged: true }; continue; } const remain = Math.max(1, Math.floor(cleanupDeadline - performance.now())); let timer; const done = await Promise.race([resource.close().then(() => true), new Promise((resolve) => { timer = setTimeout(() => resolve(false), remain); })]); clearTimeout(timer); out[name] = { acknowledged: done }; } catch { out[name] = { acknowledged: false }; }
  }
  return out;
}
function writeResult(result) {
  if (!grant?.outputDir) return;
  if (performance.now() >= controllerDeadline) fail("CONTROLLER_DEADLINE", "Controller deadline expired before evidence write.");
  const dir = privateDirectory(grant.outputDir); const file = path.join(dir, `competitor-lifecycle-journey-${runId}.json`); const fd = fs.openSync(file, "wx", 0o600);
  try { fs.writeFileSync(fd, `${JSON.stringify(result, null, 2)}\n`); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}
if (process.argv.includes("--check")) process.stdout.write("competitor lifecycle journey syntax and import graph are valid\n");
else {
  let result; let failure = null;
  try { result = await run(); } catch (error) { failure = { code: error?.code ?? "FIXTURE_FAILURE", message: safeText(error?.message) }; }
  cleanupDeadline = Math.min(controllerDeadline, performance.now() + CLEANUP_MS);
  const cleanup = await closeResources(); const observersDrained = await drainObservers();
  const cancels = cancellationPairs();
  const expectedNegative = new Map(nativeNegativeProofs.map((x) => [x.correlation, x]));
  const badNative = nativeFailures.length > 0 || apiResponses.some((r) => r.status < 200 || r.status >= 300 ? !(r.source === "native" && expectedNegative.has(r.correlation) && ((expectedNegative.get(r.correlation).status === 409 && r.status === 409 && expectedNegative.get(r.correlation).code === "CONFLICT") || (expectedNegative.get(r.correlation).status === 404 && r.status === 404 && expectedNegative.get(r.correlation).code === "NOT_FOUND"))) : r.finished !== null);
  const diagnosticFailure = cancels.unmatched.length > 0 || !observersDrained || badNative || pageErrors.length > 0 || blockedRequests.length > 0 || unexpectedRequests.length > 0 || requestFailures.some((f) => !cancels.pairs.some((p) => p.failure.correlation === f.correlation));
  result = { ...(result ?? {}), schema: "slowlane-competitor-lifecycle-journey/v1", runId, fixtureCommit: grant?.fixtureCommit ?? null, fixtureSha256: grant?.fixtureSha256 ?? null, appCommit: grant?.productionCommit ?? null, applicationHarnessCommit: grant?.applicationHarnessCommit ?? null, expectedCompetitorSnapshotPath: grant?.expectedCompetitorSnapshotPath ?? null, expectedCompetitorSnapshotSha256: grant?.expectedCompetitorSnapshotSha256 ?? null, timing: { workBudgetMs: WORK_MS, cleanupBudgetMs: CLEANUP_MS, controllerBudgetMs: CONTROLLER_MS }, apiResponses, requestFailures, nativeFailures, cancelledReadPairs: cancels.pairs, unmatchedRequestFailures: cancels.unmatched, pageErrors, blockedRequests, unexpectedRequests, nativeNegativeProofs, uiMutationAttempts: uiOpsGlobal(), identityBootstrapAttempts: bootstrapAttempts, identityBootstrapStatuses: bootstrapStatuses, observersDrained, cases, failure, cleanup, status: holdLatched || Object.values(cleanup).some((x) => !x.acknowledged) ? "hold" : failure || diagnosticFailure ? "failed" : "pass" };
  try { writeResult(result); } catch { result.status = "failed"; }
  process.stdout.write(`${JSON.stringify({ status: result.status, caseCount: cases.length, elapsedMs: Date.now() - (started ?? Date.now()) })}\n`);
  if (result.status !== "pass") process.exitCode = 1;
}
function uiOpsGlobal() { return writes.map(({ operation }) => ({ name: operation.name, method: operation.method, epoch: operation.epoch, phase: operation.phase, attempts: operation.attempts })); }
