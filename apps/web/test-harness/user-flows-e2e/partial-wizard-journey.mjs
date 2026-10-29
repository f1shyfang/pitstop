import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

// Root supplies a one-use, private grant for this actual browser/API journey.
// The grant contains no credentials; this runner never reads .env files.
const APP_ORIGIN = "http://127.0.0.1:3210";
const DATABASE_URL = "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_user_flows_20261029";
const DATABASE_OID = "506874";
const POSTMASTER = "2026-10-28 23:02:18.473202+00";
const DB_ROLE = "slowlane_test";
const WORKSPACE_ID = "0cdc2de7-4b44-44b6-8caa-cdd9f7fd7642";
const ACTOR_ID = "3435fde5-f553-4f6f-8985-db0128df896d";
const ANGLE_AUDIENCE_ID = "7d982be9-7c36-4389-83d2-d023c1456921";
const APP_REPOSITORY = "/workspace/slowlane-user-flows-e2e-cloud-20261029";
const SOURCE_REPOSITORY = "/workspace/slowlane-cloud-master";
const EXPECTED_SOURCE_FILE = "apps/web/src/modules/planning/infrastructure/identity-runtime.ts";
const PLAYWRIGHT_PACKAGE = "/opt/codex/cua_node/lib/node_modules/playwright/package.json";
const APP_PACKAGE_JSON = "/workspace/slowlane-cloud-master/apps/web/package.json";
const REQUEST_TIMEOUT_MS = 8_000;
const WORK_BUDGET_MS = 90_000;
const CLEANUP_BUDGET_MS = 20_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const FIXTURE_REPOSITORY = path.resolve(path.dirname(SCRIPT_PATH), "../../../..");
const runId = randomUUID();
const startedAt = Date.now();
const cases = [];
const diagnostics = { browserConsole: [], pageErrors: [], failedRequests: [], blockedExternalRequests: [], pageRequests: [], apiRequests: [], apiResponses: [], bootstrapPreflight: [], interceptedWrites: [] };
const pageRequestRecords = new WeakMap();
const responseTasks = [];
let grant;
let grantDigest;
let sql;
let browser;
let context;
let page;
let campaignId;
let angleIds = [];
let objectiveText;
let baseline;
let lastDto;
let writeCount = 0;
let updateCount = 0;
const writeKeys = new Set();
let phase = "authority";
let phaseEpoch = 0;
let pageEpoch = 0;
let pageRequestSequence = 0;
let bootstrapCount = 0;
let workDeadline;
let cleanupDeadline;
let holdLatched = false;

function sha256(value) { return createHash("sha256").update(value).digest("hex"); }
function hashFile(file) { return sha256(fs.readFileSync(file)); }
function fail(code, message) { const error = new Error(message); error.code = code; throw error; }
function setPhase(value) { phase = value; phaseEpoch += 1; }
function ensureWork() {
  if (holdLatched) fail("HOLD", "Fixture is latched in HOLD.");
  if (workDeadline && performance.now() >= workDeadline) fail("WORK_DEADLINE", "Fixture reached its bounded work deadline.");
}
async function awaitWork(operation, label) {
  ensureWork();
  const remaining = Math.floor(workDeadline - performance.now());
  if (remaining <= 0) { holdLatched = true; fail("HOLD", `${label} reached the shared work deadline with an unsettled operation.`); }
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => {
      holdLatched = true;
      const error = new Error(`${label} did not settle before the shared work deadline.`);
      error.code = "HOLD";
      reject(error);
    }, remaining);
  });
  try { return await Promise.race([operation, deadline]); }
  finally { if (timer) clearTimeout(timer); }
}
function check(condition, code, message) { ensureWork(); if (!condition) fail(code, message); }
function cleanupOpen(deadline = cleanupDeadline) {
  if (deadline === undefined || deadline === null || performance.now() >= deadline) {
    holdLatched = true;
    fail("HOLD", "Shared cleanup/report deadline expired; unresolved resources are preserved for Root inspection.");
  }
  return deadline;
}
function privateFile(file, mode) {
  const before = fs.lstatSync(file);
  const real = fs.realpathSync(file);
  const after = fs.lstatSync(real);
  if (!before.isFile() || before.isSymbolicLink() || real !== file || after.isSymbolicLink()) fail("AUTHORITY", "Grant must be a physical regular file.");
  if (after.uid !== process.getuid() || (after.mode & 0o777) !== mode) fail("AUTHORITY", "Grant owner or permissions do not match the private contract.");
}
function privateDirectory(directory) {
  const before = fs.lstatSync(directory);
  const real = fs.realpathSync(directory);
  const after = fs.lstatSync(real);
  if (!before.isDirectory() || before.isSymbolicLink() || real !== directory || after.isSymbolicLink()) fail("AUTHORITY", "Evidence directory must be a physical directory.");
  if (after.uid !== process.getuid() || (after.mode & 0o777) !== 0o700) fail("AUTHORITY", "Evidence directory must be private mode 0700.");
  return real;
}
function git(repository, args) {
  const result = spawnSync("/usr/local/bin/git", args, {
    cwd: repository,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
    encoding: "utf8", timeout: 8_000, maxBuffer: 1_000_000,
  });
  if (result.error || result.status !== 0) fail("SOURCE_ATTESTATION", "Pinned source inspection failed.");
  return result.stdout.trim();
}
function exactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
}
function readGrant() {
  const grantPath = process.env.SLOWLANE_PARTIAL_WIZARD_GRANT;
  if (!grantPath || !path.isAbsolute(grantPath)) fail("AUTHORITY", "SLOWLANE_PARTIAL_WIZARD_GRANT must be an absolute private path.");
  privateFile(grantPath, 0o600);
  const raw = fs.readFileSync(grantPath, "utf8");
  grantDigest = sha256(raw);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { fail("AUTHORITY", "Grant JSON is invalid."); }
  const keys = ["schema", "fixtureCommit", "fixtureSha256", "applicationHarnessCommit", "productionCommit", "outputDir", "expiresAt"];
  if (!exactKeys(parsed, keys)) fail("AUTHORITY", "Grant keys do not match the partial-wizard contract.");
  grant = parsed;
  if (grant.schema !== "slowlane-partial-wizard-authority/v1") fail("AUTHORITY", "Grant schema is unrecognized.");
  if (grant.fixtureCommit !== git(FIXTURE_REPOSITORY, ["rev-parse", "HEAD"])) fail("FIXTURE_SOURCE", "Fixture commit differs from grant.");
  if (git(FIXTURE_REPOSITORY, ["status", "--porcelain", "--untracked-files=all"]) !== "") fail("FIXTURE_SOURCE", "Fixture checkout is not clean.");
  if (hashFile(SCRIPT_PATH) !== grant.fixtureSha256) fail("FIXTURE_SOURCE", "Runner digest differs from grant.");
  if (grant.applicationHarnessCommit !== git(APP_REPOSITORY, ["rev-parse", "HEAD"])) fail("APP_SOURCE", "Running app harness commit differs from grant.");
  if (grant.productionCommit !== git(SOURCE_REPOSITORY, ["rev-parse", "HEAD"])) fail("APP_SOURCE", "Production source commit differs from grant.");
  if (git(APP_REPOSITORY, ["diff", "--quiet", grant.productionCommit, grant.applicationHarnessCommit, "--", "apps/web/src", "apps/web/package.json"]) !== "") fail("APP_SOURCE", "Running app source differs from the pinned production source.");
  if (git(APP_REPOSITORY, ["status", "--porcelain", "--untracked-files=all", "--", "apps/web/src", "apps/web/package.json"]) !== "") fail("APP_SOURCE", "Running production source has working-tree changes.");
  if (hashFile(path.join(APP_REPOSITORY, EXPECTED_SOURCE_FILE)) !== hashFile(path.join(SOURCE_REPOSITORY, EXPECTED_SOURCE_FILE))) fail("APP_SOURCE", "Pinned planning identity runtime differs between app and source checkouts.");
  if (!/^[0-9a-f]{40}$/i.test(grant.applicationHarnessCommit) || !/^[0-9a-f]{40}$/i.test(grant.productionCommit)) fail("APP_SOURCE", "Source revisions must be full Git IDs.");
  const expiry = Date.parse(grant.expiresAt);
  if (!Number.isFinite(expiry) || expiry <= Date.now() || expiry > Date.now() + 10 * 60_000) fail("AUTHORITY_EXPIRED", "Grant is expired or exceeds its ten-minute lifetime.");
  privateDirectory(grant.outputDir);
  // A valid grant is consumed once; a missing/replaced file cannot authorize a retry.
  const consumedMarker = `${grantPath}.consumed`;
  const markerFd = fs.openSync(consumedMarker, "wx", 0o600);
  try { fs.writeFileSync(markerFd, `${JSON.stringify({ schema: "slowlane-partial-wizard-consumed/v1", runId, grantSha256: grantDigest, consumedAt: new Date().toISOString() })}\n`, "utf8"); fs.fsyncSync(markerFd); }
  finally { fs.closeSync(markerFd); }
  privateFile(consumedMarker, 0o600);
  return expiry;
}
function assertLocalApi(value) {
  const url = new URL(value, APP_ORIGIN);
  if (url.origin !== APP_ORIGIN || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.port !== "3210" || url.username || url.password || !url.pathname.startsWith("/api/")) fail("APP_ORIGIN", "Request escaped the fixed local API origin.");
  return url;
}
function sanitize(value) {
  return String(value ?? "").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]").replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 240);
}
function record(name, evidence = {}) { cases.push({ name, status: "pass", ...evidence }); }
function envelope(response, method, pathname) {
  let body;
  return response.json().catch(() => null).then((parsed) => {
    body = parsed;
    const item = { method, path: pathname, status: response.status(), requestId: response.headers()["x-request-id"] ?? body?.meta?.requestId ?? null, errorCode: body?.error?.code ?? null, body };
    diagnostics.apiResponses.push(item);
    return { ...item, data: body?.data, body };
  });
}
async function api(method, endpoint, { body, key, query = true } = {}) {
  ensureWork();
  const url = assertLocalApi(endpoint);
  const verb = method.toUpperCase();
  if (["POST", "PATCH", "PUT", "DELETE"].includes(verb)) {
    if (writeCount >= 6 || !UUID_RE.test(key ?? "") || writeKeys.has(key)) throwOnBlockedWrite(verb, url, body, "write cap or idempotency-key preflight failed");
    if (verb === "POST") {
      if (phase !== "create" || url.pathname !== "/api/planning/campaigns" || !exactKeys(body, ["audienceId"]) || body.audienceId !== ANGLE_AUDIENCE_ID || writeCount !== 0)
        throwOnBlockedWrite(verb, url, body, "only the one new-campaign POST is in scope");
    } else if (verb === "PATCH") {
      const setup = phase === "setup-patch" && writeCount === 1 && url.pathname === `/api/planning/campaigns/${campaignId}` && exactKeys(body, ["expectedVersion", "audienceId", "objectiveText", "angleIds", "accountRefs", "channel", "format", "pace", "spokenCaptions", "currentStep"]) && body.expectedVersion === 1 && body.audienceId === ANGLE_AUDIENCE_ID && body.objectiveText === objectiveText && canonicalIdsEqual(body.angleIds, angleIds) && Array.isArray(body.accountRefs) && body.accountRefs.length === 0 && body.channel === null && body.format === null && body.pace === null && body.spokenCaptions === null && body.currentStep === 2;
      if (!setup) throwOnBlockedWrite(verb, url, body, "only the one version-one setup PATCH with five first-page angles is in scope");
    } else throwOnBlockedWrite(verb, url, body, "method is outside the campaign create/setup contract");
    writeCount += 1;
    writeKeys.add(key);
  }
  if (query) url.searchParams.set("workspaceId", WORKSPACE_ID);
  const headers = { Origin: APP_ORIGIN, "Sec-Fetch-Site": "same-origin", Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (key) headers["Idempotency-Key"] = key;
  diagnostics.apiRequests.push({ method, path: url.pathname, phase, body: body ?? null, idempotencyKey: key ?? null });
  if (["POST", "PATCH", "PUT", "DELETE"].includes(verb)) ensureWork();
  const response = await awaitWork(context.request.fetch(url.toString(), {
    method, headers, ...(body === undefined ? {} : { data: body }), timeout: REQUEST_TIMEOUT_MS,
    failOnStatusCode: false, maxRedirects: 0,
  }).catch((error) => { holdLatched = true; fail("REQUEST_UNCERTAIN", `Bounded ${method} ${url.pathname} request did not settle: ${sanitize(error.message)}`); }), `${method} ${url.pathname}`);
  return await awaitWork(envelope(response, method, url.pathname), `${method} ${url.pathname} response parsing`);
}
function throwOnBlockedWrite(method, url, body, reason) {
  diagnostics.interceptedWrites.push({ method, path: url.pathname, phase, body: body ?? null, reason });
  fail("WRITE_PREFLIGHT", `Blocked ${method} ${url.pathname} before dispatch: ${reason}`);
}
function isExpectedCampaignPatch(url, body) {
  if (url.pathname !== `/api/planning/campaigns/${campaignId}` || !body || typeof body !== "object" || Array.isArray(body)) return false;
  if (!exactKeys(body, ["expectedVersion", "audienceId", "objectiveText", "angleIds", "accountRefs", "channel", "format", "pace", "spokenCaptions", "currentStep"])) return false;
  const expectedVersion = lastDto?.version;
  if (!Number.isInteger(expectedVersion) || body.expectedVersion !== expectedVersion) return false;
  if (!Array.isArray(body.angleIds) || body.angleIds.length !== 5 || body.angleIds.some((id, index) => id !== angleIds[index])) return false;
  if (!Array.isArray(body.accountRefs) || body.accountRefs.length !== 0) return false;
  if (body.audienceId !== ANGLE_AUDIENCE_ID || body.objectiveText !== objectiveText) return false;
  if (body.channel !== "organic" || body.format !== (phase === "save-format" || phase === "save-review" ? "mix" : null)) return false;
  if (body.pace !== (phase === "save-format" || phase === "save-review" ? "daily" : null)) return false;
  if (body.spokenCaptions !== (phase === "save-format" || phase === "save-review" ? true : null)) return false;
  const next = phase === "save-organic" ? 3 : phase === "save-accounts" ? 4 : phase === "save-format" ? 5 : phase === "save-review" ? 5 : null;
  return next !== null && body.currentStep === next;
}
async function installBrowserGuards(targetContext) {
  await targetContext.route("**/*", async (route) => {
    const request = route.request();
    let url;
    try { url = new URL(request.url()); } catch { diagnostics.blockedExternalRequests.push({ url: "[invalid]" }); await route.abort("blockedbyclient"); return; }
    if (url.origin !== APP_ORIGIN || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.port !== "3210") {
      diagnostics.blockedExternalRequests.push({ origin: `${url.protocol}//${url.host}` });
      await route.abort("blockedbyclient");
      return;
    }
    const method = request.method().toUpperCase();
    if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) {
      try { ensureWork(); }
      catch {
        holdLatched = true;
        diagnostics.interceptedWrites.push({ method, path: url.pathname, phase, body: null, reason: "shared work deadline expired before dispatch" });
        await route.abort("blockedbyclient");
        return;
      }
      let body;
      try { body = request.postDataJSON(); } catch { body = null; }
      if (method === "POST" && url.pathname === "/api/identity/bootstrap") {
        let frameOrigin = null;
        let pageOrigin = null;
        let mainFrame = false;
        let headers = {};
        try {
          const frame = request.frame();
          frameOrigin = new URL(frame.url()).origin;
          mainFrame = frame === page.mainFrame();
        } catch { /* retain missing frame evidence */ }
        try { pageOrigin = new URL(page.url()).origin; } catch { /* retain missing page evidence */ }
        try { headers = await awaitWork(request.allHeaders(), "identity bootstrap safe-header read"); } catch { headers = {}; }
        const resourceType = request.resourceType();
        const observed = {
          method, path: url.pathname, query: url.search, body: body ?? null,
          contentType: headers["content-type"] ?? null,
          origin: headers.origin ?? null,
          secFetchSite: headers["sec-fetch-site"] ?? null,
          frameOrigin, pageOrigin, mainFrame, resourceType,
          phase, pageEpoch, countBefore: bootstrapCount,
        };
        diagnostics.bootstrapPreflight.push(observed);
        const originAllowed = headers.origin === APP_ORIGIN || (headers.origin === undefined && frameOrigin === APP_ORIGIN && pageOrigin === APP_ORIGIN);
        const fetchSiteAllowed = headers["sec-fetch-site"] === undefined || headers["sec-fetch-site"] === "same-origin";
        const phaseAllowed = (phase === "open-step-two" && pageEpoch === 0) || (phase === "reload-review" && pageEpoch === 2);
        const requestSourceAllowed = mainFrame && frameOrigin === APP_ORIGIN && pageOrigin === APP_ORIGIN && ["fetch", "xhr"].includes(resourceType);
        const validBootstrap = url.origin === APP_ORIGIN && url.pathname === "/api/identity/bootstrap" && url.search === "" && exactKeys(body, []) && headers["content-type"]?.toLowerCase().startsWith("application/json") && originAllowed && fetchSiteAllowed && requestSourceAllowed && phaseAllowed && bootstrapCount < 2;
        if (validBootstrap) {
          bootstrapCount += 1;
          try { ensureWork(); }
          catch {
            holdLatched = true;
            diagnostics.interceptedWrites.push({ ...observed, reason: "shared work deadline expired immediately before bootstrap dispatch" });
            await route.abort("blockedbyclient");
            return;
          }
          await route.continue();
          return;
        }
        diagnostics.interceptedWrites.push({ ...observed, reason: "identity bootstrap did not match the bounded same-origin empty-object contract" });
        await route.abort("blockedbyclient");
        return;
      }
      const key = request.headers()["idempotency-key"];
      const allowed = method === "PATCH" && isExpectedCampaignPatch(url, body) && updateCount < 4 && writeCount < 6 && UUID_RE.test(key ?? "") && !writeKeys.has(key);
      if (!allowed) {
        diagnostics.interceptedWrites.push({ method, path: url.pathname, phase, body: body ?? null, reason: "out-of-phase, out-of-scope, or over the four UI PATCH cap" });
        await route.abort("blockedbyclient");
        return;
      }
      updateCount += 1;
      writeCount += 1;
      writeKeys.add(key);
      diagnostics.apiRequests.push({ method, path: url.pathname, phase, body, idempotencyKey: request.headers()["idempotency-key"] ?? null });
    }
    if (["POST", "PATCH", "PUT", "DELETE"].includes(method)) {
      try { ensureWork(); }
      catch {
        holdLatched = true;
        diagnostics.interceptedWrites.push({ method, path: url.pathname, phase, body: null, reason: "shared work deadline expired immediately before dispatch" });
        await route.abort("blockedbyclient");
        return;
      }
    }
    await route.continue();
  });
  if (typeof targetContext.routeWebSocket === "function") {
    await targetContext.routeWebSocket("**/*", (socket) => {
      try {
        const url = new URL(socket.url());
        if (["ws:", "wss:"].includes(url.protocol) && url.hostname === "127.0.0.1" && url.port === "3210") socket.connectToServer();
        else { diagnostics.blockedExternalRequests.push({ origin: `${url.protocol}//${url.host}`, kind: "websocket" }); socket.close({ code: 1008, reason: "External network blocked by partial-wizard harness" }); }
      } catch { socket.close({ code: 1008, reason: "Invalid websocket URL" }); }
    });
  }
  page.on("console", (message) => {
    if (message.type() === "error") diagnostics.browserConsole.push({ type: "error", text: sanitize(message.text()), location: { url: new URL(message.location().url || APP_ORIGIN, APP_ORIGIN).pathname } });
  });
  page.on("pageerror", (error) => diagnostics.pageErrors.push({ message: sanitize(error.message), name: sanitize(error.name) }));
  page.on("requestfailed", (request) => {
    const tracked = pageRequestRecords.get(request);
    const failedAt = performance.now();
    if (tracked) tracked.failedAt = failedAt;
    diagnostics.failedRequests.push({ requestId: tracked?.requestId ?? null, sequence: tracked?.sequence ?? null, method: request.method().toUpperCase(), url: (() => { try { return new URL(request.url()).href; } catch { return "[invalid]"; } })(), path: tracked?.path ?? "/", query: tracked?.query ?? "", phase: tracked?.phase ?? phase, phaseEpoch: tracked?.phaseEpoch ?? phaseEpoch, pageEpoch: tracked?.pageEpoch ?? pageEpoch, startedAt: tracked?.startedAt ?? null, failedAt, failure: request.failure()?.errorText ?? "unknown" });
  });
  page.on("request", (request) => {
    let url;
    try { url = new URL(request.url()); } catch { return; }
    const sequence = ++pageRequestSequence;
    const tracked = { requestId: `page-${sequence}`, sequence, method: request.method().toUpperCase(), url: url.href, path: url.pathname, query: url.search, phase, phaseEpoch, pageEpoch, startedAt: performance.now(), finishedAt: null, status: null, responseFinished: null };
    pageRequestRecords.set(request, tracked);
    if (url.origin !== APP_ORIGIN || !url.pathname.startsWith("/api/")) return;
    let body = null;
    if (request.postData()) { try { body = request.postDataJSON(); } catch { body = "[non-json request body]"; } }
    const headers = request.headers();
    Object.assign(tracked, {
      idempotencyKey: headers["idempotency-key"] ?? null,
      requestHeaders: {
        contentType: headers["content-type"] ?? null,
        origin: headers.origin ?? null,
        secFetchSite: headers["sec-fetch-site"] ?? null,
      },
      body,
    });
    diagnostics.pageRequests.push(tracked);
  });
  page.on("response", (response) => {
    const request = response.request();
    let url;
    try { url = new URL(response.url()); } catch { return; }
    const tracked = pageRequestRecords.get(request);
    const task = (async () => {
      const finished = await awaitWork(response.finished(), "browser API response finish observation");
      if (tracked) { tracked.finishedAt = performance.now(); tracked.status = response.status(); tracked.responseFinished = finished === null; }
      if (url.origin !== APP_ORIGIN || !url.pathname.startsWith("/api/")) return;
      const body = await awaitWork(response.json().catch(() => null), "browser API response body observation");
      diagnostics.apiResponses.push({ requestId: tracked?.requestId ?? null, method: request.method().toUpperCase(), path: url.pathname, query: url.search, status: response.status(), responseFinished: finished === null, serverRequestId: body?.meta?.requestId ?? response.headers()["x-request-id"] ?? null, errorCode: body?.error?.code ?? null, body, phase: tracked?.phase ?? phase, phaseEpoch: tracked?.phaseEpoch ?? phaseEpoch, pageEpoch: tracked?.pageEpoch ?? pageEpoch });
    })().catch((error) => { diagnostics.pageErrors.push({ name: "ApiResponseObserverError", message: sanitize(error?.message) }); });
    responseTasks.push(task);
  });
}
async function drainResponseObservers() {
  let observed = -1;
  while (observed !== responseTasks.length) {
    observed = responseTasks.length;
    await awaitWork(Promise.all(responseTasks.slice()), "browser response observer drain");
  }
}
function acceptQualifiedInitialReadCancellations() {
  const allowedPaths = new Set([`/api/planning/campaigns/${campaignId}`, "/api/planning/audiences", "/api/planning/objective", "/api/planning/angles"]);
  const consumedRequestIds = new Set();
  const consumedUrls = new Set();
  const pairs = [];
  for (const failure of diagnostics.failedRequests) {
    const permittedEpoch = (failure.phase === "open-step-two" && failure.pageEpoch === 0) || (failure.phase === "reload-review" && failure.pageEpoch === 2);
    if (failure.method !== "GET" || failure.failure !== "net::ERR_ABORTED" || !permittedEpoch || !allowedPaths.has(failure.path)) continue;
    const failedUrl = new URL(failure.url);
    const query = [...failedUrl.searchParams.entries()];
    const expectedQuery = failure.path === "/api/planning/angles"
      ? [["audienceId", ANGLE_AUDIENCE_ID], ["workspaceId", WORKSPACE_ID]].sort(([a], [b]) => a.localeCompare(b))
      : [["workspaceId", WORKSPACE_ID]];
    const pairKey = `${failure.phase}:${failure.phaseEpoch}:${failure.url}`;
    if (failedUrl.origin !== APP_ORIGIN || JSON.stringify(query.sort(([a], [b]) => a.localeCompare(b))) !== JSON.stringify(expectedQuery) || consumedUrls.has(pairKey)) continue;
    const later = diagnostics.pageRequests.find((request) => request.requestId !== failure.requestId && request.sequence > failure.sequence && !consumedRequestIds.has(request.requestId) && request.method === "GET" && request.url === failure.url && request.phase === failure.phase && request.phaseEpoch === failure.phaseEpoch && request.pageEpoch === failure.pageEpoch && request.startedAt > failure.startedAt && request.status === 200 && request.responseFinished === true && request.finishedAt > request.startedAt);
    if (!later) continue;
    consumedRequestIds.add(later.requestId);
    consumedUrls.add(pairKey);
    failure.acceptedAs = later.requestId;
    pairs.push({ failedRequestId: failure.requestId, laterRequestId: later.requestId, method: failure.method, path: failure.path, query: failure.query, phase: failure.phase, phaseEpoch: failure.phaseEpoch, pageEpoch: failure.pageEpoch, failure: failure.failure, laterStatus: later.status, laterResponseFinished: later.responseFinished });
  }
  diagnostics.acceptedInitialGetCancellationPairs = pairs;
  const unpaired = diagnostics.failedRequests.filter((failure) => !failure.acceptedAs);
  check(unpaired.length === 0, "REQUEST_FAILURE", `Unexpected browser request failures: ${JSON.stringify(unpaired.map(({ method, path, phase, failure }) => ({ method, path, phase, failure })))}`);
  check(diagnostics.pageErrors.length === 0, "PAGE_ERROR", `Browser page errors occurred: ${JSON.stringify(diagnostics.pageErrors)}`);
  check(diagnostics.browserConsole.length === 0, "CONSOLE_ERROR", `Browser console errors occurred: ${JSON.stringify(diagnostics.browserConsole)}`);
  const badResponses = diagnostics.apiResponses.filter((response) => response.status >= 400 || response.responseFinished === false);
  check(badResponses.length === 0, "API_RESPONSE", `Unexpected API responses occurred: ${JSON.stringify(badResponses.map(({ method, path, status, errorCode, phase }) => ({ method, path, status, errorCode, phase })))}`);
  const uncompleted = diagnostics.pageRequests.filter((request) => request.status === null && !diagnostics.failedRequests.some((failure) => failure.requestId === request.requestId));
  check(uncompleted.length === 0, "REQUEST_PENDING", `Browser API requests did not finish: ${JSON.stringify(uncompleted.map(({ method, path, phase }) => ({ method, path, phase })))}`);
}
function safeJson(value) { return JSON.parse(JSON.stringify(value)); }
async function attestDatabase() {
  const postgres = createRequire(APP_PACKAGE_JSON)("postgres");
  sql = postgres(DATABASE_URL, { max: 1, prepare: false, connect_timeout: 5, idle_timeout: 0, lifetime: 0, connection: { statement_timeout: 5_000, lock_timeout: 3_000 } });
  const [identity] = await awaitWork(sql`select d.oid::text as oid, current_database() as name, pg_get_userbyid(d.datdba) as owner, current_user, session_user, current_schema() as schema, inet_server_addr()::text as address, inet_server_port() as port, current_setting('server_version_num') as version, pg_postmaster_start_time()::text as postmaster from pg_database d where d.datname=current_database()`, "PostgreSQL target attestation");
  check(identity && identity.oid === DATABASE_OID && identity.name === "slowlane_test_user_flows_20261029" && identity.owner === DB_ROLE && identity.current_user === DB_ROLE && identity.session_user === DB_ROLE && identity.schema === "public" && identity.address === "172.17.0.2/32" && identity.port === 5432 && identity.version === "180006" && identity.postmaster === POSTMASTER, "DATABASE_TARGET", "PostgreSQL target identity differs from the fixed local target.");
  const owner = await awaitWork(sql`select w.id::text as workspace_id, w.owner_user_id::text as owner_id, m.user_id::text as member_id from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=${WORKSPACE_ID}::uuid and w.owner_user_id=${ACTOR_ID}::uuid and m.user_id=${ACTOR_ID}::uuid`, "PostgreSQL owner attestation");
  check(owner.length === 1, "DATABASE_OWNERSHIP", "Granted actor is not the workspace owner and member.");
  record("PostgreSQL target and actor ownership", { databaseOid: identity.oid, serverVersionNum: identity.version, workspaceId: owner[0].workspace_id, actorId: owner[0].owner_id });
  return identity;
}
async function familySnapshot() {
  const [campaigns, receipts, audits, angleJoins, accountJoins, angles, objectives] = await awaitWork(Promise.all([
    sql`select to_jsonb(c) as row_data from planning_campaigns c where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select to_jsonb(r) as row_data from planning_idempotency r where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select to_jsonb(a) as row_data from identity_audit_events a where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select to_jsonb(j) as row_data from planning_campaign_angles j where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,position`,
    sql`select to_jsonb(j) as row_data from planning_campaign_accounts j where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,kind,account_id`,
    sql`select to_jsonb(a) as row_data from planning_angles a where workspace_id=${WORKSPACE_ID}::uuid and audience_id=${ANGLE_AUDIENCE_ID}::uuid order by id`,
    sql`select to_jsonb(o) as row_data from planning_objectives o where workspace_id=${WORKSPACE_ID}::uuid order by id`,
  ]), "PostgreSQL family snapshot");
  return Object.fromEntries([["campaigns", campaigns], ["receipts", receipts], ["audits", audits], ["angleJoins", angleJoins], ["accountJoins", accountJoins], ["angles", angles], ["objectives", objectives]].map(([name, rows]) => [name, rows.map((row) => row.row_data)]));
}
function rowMap(rows) { return new Map(rows.map((row) => [row.id, row])); }
function familyRowKey(name, row) {
  if (row.id) return row.id;
  if (name === "angleJoins") return `${row.workspace_id}:${row.campaign_id}:${row.angle_id}`;
  if (name === "accountJoins") return `${row.workspace_id}:${row.campaign_id}:${row.kind}:${row.account_id}`;
  return JSON.stringify(row);
}
function familyDeltaEvidence(before, after) {
  return Object.fromEntries(Object.keys(before).map((name) => {
    const oldMap = new Map(before[name].map((row) => [familyRowKey(name, row), row]));
    const newMap = new Map(after[name].map((row) => [familyRowKey(name, row), row]));
    return [name, {
      beforeCount: before[name].length,
      afterCount: after[name].length,
      beforeSha256: sha256(JSON.stringify(before[name])),
      afterSha256: sha256(JSON.stringify(after[name])),
      added: [...newMap].filter(([key]) => !oldMap.has(key)).map(([, row]) => name === "campaigns" ? { id: row.id, version: row.version, state: row.state, current_step: row.current_step } : name === "receipts" ? { id: row.id, operation: row.operation, key: row.key } : name === "audits" ? { id: row.id, action: row.action, target_id: row.target_id } : row),
      removed: [...oldMap.keys()].filter((key) => !newMap.has(key)),
    }];
  }));
}
function assertFamilyDelta(before, after, createdId, createKey, patchKeys) {
  const oldCampaigns = rowMap(before.campaigns);
  const newCampaigns = after.campaigns.filter((row) => !oldCampaigns.has(row.id));
  assert.equal(newCampaigns.length, 1, "Expected exactly one newly created campaign.");
  assert.equal(newCampaigns[0].id, createdId);
  for (const [id, row] of oldCampaigns) assert.deepEqual(after.campaigns.find((candidate) => candidate.id === id), row, `Pre-existing campaign ${id} changed.`);
  const oldReceipts = rowMap(before.receipts);
  const newReceipts = after.receipts.filter((row) => !oldReceipts.has(row.id));
  assert.equal(newReceipts.length, 6, "Expected one create receipt and five update receipts.");
  assert.ok(newReceipts.every((row) => row.actor_id === ACTOR_ID && row.workspace_id === WORKSPACE_ID), "Campaign receipts do not all belong to the authorized actor and workspace.");
  assert.equal(newReceipts.filter((row) => row.operation === "campaign.create" && row.key === createKey).length, 1);
  for (const key of patchKeys) assert.equal(newReceipts.filter((row) => row.operation === `campaign.${createdId}.patch` && row.key === key).length, 1, `Expected one update receipt for ${key}.`);
  const oldAudits = rowMap(before.audits);
  const newAudits = after.audits.filter((row) => !oldAudits.has(row.id));
  assert.equal(newAudits.length, 6, "Expected exactly six create/update audit events.");
  assert.ok(newAudits.every((row) => row.actor_user_id === ACTOR_ID && row.workspace_id === WORKSPACE_ID && row.target_type === "campaign" && row.target_id === createdId), "Campaign audits do not all target the new campaign under the authorized actor and workspace.");
  assert.equal(newAudits.filter((row) => row.action === "planning.campaign.created" && row.target_id === createdId).length, 1);
  assert.equal(newAudits.filter((row) => row.action === "planning.campaign.updated" && row.target_id === createdId).length, 5);
  assert.equal(newReceipts.filter((row) => row.operation === `campaign.${createdId}.patch`).length, 5, "Expected five versioned campaign patch receipts.");
  const newAngleRows = after.angleJoins.filter((row) => row.campaign_id === createdId && !before.angleJoins.some((old) => old.campaign_id === row.campaign_id && old.angle_id === row.angle_id));
  assert.deepEqual(newAngleRows.filter((row) => row.campaign_id === createdId).sort((a, b) => a.position - b.position).map((row) => row.angle_id), angleIds, "New campaign angle joins differ from the five selected ordered IDs.");
  assert.deepEqual(after.accountJoins.filter((row) => row.campaign_id === createdId), [], "No account joins should be written.");
  assert.deepEqual(after.angleJoins.filter((row) => row.campaign_id !== createdId), before.angleJoins, "A pre-existing ordered angle join changed.");
  assert.deepEqual(after.accountJoins, before.accountJoins, "A pre-existing account join changed.");
  assert.deepEqual(after.angles, before.angles, "The authorized audience angle catalog changed.");
  assert.deepEqual(after.objectives, before.objectives, "The workspace objective row changed.");
  for (const [name, oldRows] of [["receipts", before.receipts], ["audits", before.audits]]) {
    const afterRows = after[name];
    const oldIds = new Set(oldRows.map((row) => row.id));
    for (const row of oldRows) assert.deepEqual(afterRows.find((candidate) => candidate.id === row.id), row, `Pre-existing ${name} row ${row.id} changed.`);
    assert.equal(afterRows.filter((row) => !oldIds.has(row.id)).length, 6);
  }
}
function canonicalIdsEqual(a, b) { return Array.isArray(a) && a.length === b.length && a.every((id, index) => id === b[index]); }
async function waitForStep(step, stepCounterLabel, contentHeading) {
  // The production planner renders the progress counter and step question as separate h2 elements.
  await awaitWork(page.getByRole("heading", { name: `${stepCounterLabel} · ${step} of 5`, exact: true }).waitFor({ state: "visible", timeout: 8_000 }), `wait for ${stepCounterLabel} step counter ${step} of 5`);
  await awaitWork(page.getByRole("heading", { name: contentHeading, exact: true }).waitFor({ state: "visible", timeout: 8_000 }), `wait for ${contentHeading} step heading`);
}
function prearmResponse(predicate) {
  return page.waitForResponse(predicate, { timeout: 8_000 }).then((response) => ({ response }), (error) => ({ error }));
}
async function requireResponse(outcomePromise, label) {
  const outcome = await awaitWork(outcomePromise, `${label} response`);
  if (outcome.error) fail("UI_WRITE", `${label} response did not settle: ${sanitize(outcome.error.message)}`);
  return outcome.response;
}
function prearmPageGet(pathname, query) {
  const expected = Object.entries(query).sort(([a], [b]) => a.localeCompare(b));
  return prearmResponse((response) => {
    const request = response.request();
    const url = new URL(response.url());
    const actual = [...url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
    return request.method().toUpperCase() === "GET" && url.origin === APP_ORIGIN && url.pathname === pathname && JSON.stringify(actual) === JSON.stringify(expected);
  });
}
async function waitForPageGets(reads, label) {
  const responses = await Promise.all(reads.map((item) => requireResponse(item.promise, `${label} ${item.path}`)));
  for (const response of responses) {
    const finished = await awaitWork(response.finished(), `${label} response finish`);
    check(response.status() === 200 && finished === null, "PAGE_READ", `${label} ${new URL(response.url()).pathname} did not finish with HTTP 200.`);
  }
  await drainResponseObservers();
}
function isCampaignPatchResponse(response, expectedVersion, expectedStep) {
  const request = response.request();
  const url = new URL(response.url());
  let body;
  try { body = request.postDataJSON(); } catch { return false; }
  return url.origin === APP_ORIGIN && url.pathname === `/api/planning/campaigns/${campaignId}` && request.method().toUpperCase() === "PATCH" && body.expectedVersion === expectedVersion && body.currentStep === expectedStep;
}
async function settleWriteResponse(response, expectedVersion, expectedStep, label) {
  const body = await awaitWork(response.json().catch(() => null), `${label} response body`);
  const finished = await awaitWork(response.finished(), `${label} response finish`);
  check(response.status() === 200 && finished === null && body?.data?.id === campaignId && body.data.version === expectedVersion + 1 && body.data.currentStep === expectedStep, "UI_WRITE", `${label} did not finish with the expected campaign version and step.`);
  return body.data;
}
async function clickSaveContinue(expectedPhase, nextStep, label) {
  ensureWork();
  setPhase(expectedPhase);
  const expectedVersion = lastDto.version;
  const nextCampaignStep = nextStep;
  const responseOutcome = prearmResponse((response) => isCampaignPatchResponse(response, expectedVersion, nextCampaignStep));
  await awaitWork(page.getByRole("button", { name: "Save and continue", exact: true }).click(), `click Save and continue at ${label}`);
  lastDto = await settleWriteResponse(await requireResponse(responseOutcome, `Save and continue at ${label}`), expectedVersion, nextCampaignStep, `Save and continue at ${label}`);
  const headings = { 3: "Choose real connected accounts", 4: "Choose format and pace", 5: "Review your draft" };
  await waitForStep(nextStep, label, headings[nextStep]);
}
async function readCampaignDetail() {
  const result = await api("GET", `/api/planning/campaigns/${campaignId}`);
  check(result.status === 200 && result.data?.id === campaignId, "CAMPAIGN_READBACK", "Actual campaign detail API read failed.");
  return result.data;
}
async function runJourney() {
  const dbIdentity = await attestDatabase();
  const { chromium } = createRequire(PLAYWRIGHT_PACKAGE)("playwright");
  browser = await awaitWork(chromium.launch({ executablePath: "/usr/bin/chromium", headless: true, timeout: 15_000, env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]])), args: ["--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-sync", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"] }), "Chromium launch");
  context = await awaitWork(browser.newContext({ serviceWorkers: "block", acceptDownloads: false }), "browser context creation");
  await awaitWork(context.addCookies([{ name: "sl_user_flows_subject", value: "owner", url: APP_ORIGIN, sameSite: "Lax" }]), "owner test-context cookie setup");
  page = await awaitWork(context.newPage(), "browser page creation");
  page.setDefaultTimeout(8_000);
  await installBrowserGuards(context);
  const [me, workspaces, audienceResponse, angleResponse, objectiveResponse] = await Promise.all([
    api("GET", "/api/identity/me", { query: false }),
    api("GET", "/api/identity/workspaces?limit=100", { query: false }),
    api("GET", "/api/planning/audiences"),
    api("GET", `/api/planning/angles?audienceId=${ANGLE_AUDIENCE_ID}`),
    api("GET", "/api/planning/objective"),
  ]);
  check(me.status === 200 && me.data?.actor?.id === ACTOR_ID && me.data?.selectedWorkspaceId === WORKSPACE_ID, "APP_IDENTITY", "Actual app identity is not the granted owner.");
  check(workspaces.status === 200 && workspaces.data?.items?.some((row) => row.id === WORKSPACE_ID && row.role === "owner"), "APP_IDENTITY", "Actual app did not report the owner workspace.");
  check(audienceResponse.status === 200 && audienceResponse.data?.items?.some((row) => row.id === ANGLE_AUDIENCE_ID && row.active === true), "FIXTURE_DATA", "The authorized angle audience is not active in the actual API.");
  const eligible = angleResponse.data?.items?.filter((row) => row.active === true && typeof row.description === "string" && row.description.trim().length > 0) ?? [];
  check(angleResponse.status === 200 && eligible.length >= 5, "FIXTURE_DATA", "Fewer than five active described angles are available on the first page.");
  angleIds = eligible.slice(0, 5).map((row) => row.id);
  check(new Set(angleIds).size === 5 && angleIds.every((id) => UUID_RE.test(id)), "FIXTURE_DATA", "First-page angle IDs are not five unique UUIDs.");
  objectiveText = objectiveResponse.data?.text;
  check(objectiveResponse.status === 200 && typeof objectiveText === "string" && objectiveText.trim().length > 0, "FIXTURE_DATA", "Actual workspace objective is missing.");
  record("first-page active angle and objective eligibility", { angleIds, objectiveLength: objectiveText.length, audienceId: ANGLE_AUDIENCE_ID });

  // The initial baseline proves this journey creates only its campaign tuple and rows.
  baseline = await familySnapshot();
  const originalCampaign = baseline.campaigns.find((row) => row.id === "6be9ace5-76e7-4e5a-b74d-a39384f6c214");
  check(originalCampaign, "BASELINE", "The protected original campaign was absent from the baseline.");
  const originalCampaignSnapshot = safeJson(originalCampaign);
  const createBody = { audienceId: ANGLE_AUDIENCE_ID };
  const campaignKey = randomUUID();
  setPhase("create");
  const created = await api("POST", "/api/planning/campaigns", { body: createBody, key: campaignKey });
  check(created.status === 200 && UUID_RE.test(created.data?.id ?? "") && created.data.state === "draft" && created.data.version === 1 && created.data.currentStep === 1, "CAMPAIGN_CREATE", "Fresh campaign did not create as a version-one draft at step one.");
  campaignId = created.data.id;
  lastDto = created.data;
  const createReceiptKey = campaignKey;
  const setupKey = randomUUID();
  const setupBody = { expectedVersion: 1, audienceId: ANGLE_AUDIENCE_ID, objectiveText, angleIds, accountRefs: [], channel: null, format: null, pace: null, spokenCaptions: null, currentStep: 2 };
  setPhase("setup-patch");
  const setup = await api("PATCH", `/api/planning/campaigns/${campaignId}`, { body: setupBody, key: setupKey });
  check(setup.status === 200 && setup.data?.version === 2 && setup.data.currentStep === 2, "CAMPAIGN_SETUP", "Campaign setup patch did not save the five ordered angles and objective at version two.");
  lastDto = setup.data;
  const detail = await readCampaignDetail();
  check(detail.version === 2 && detail.currentStep === 2 && detail.objectiveText === objectiveText && detail.objectiveVersion === objectiveResponse.data.version && detail.audienceId === ANGLE_AUDIENCE_ID && canonicalIdsEqual(detail.angleIds, angleIds) && Array.isArray(detail.accountRefs) && detail.accountRefs.length === 0, "CAMPAIGN_SETUP", "Actual API readback differs from the prepared version-two campaign.");
  record("fresh campaign created and prepared", { campaignId, createRequestId: created.requestId, setupRequestId: setup.requestId, version: detail.version, angleIds: detail.angleIds, currentStep: detail.currentStep });

  setPhase("open-step-two");
  pageEpoch = 0;
  const initialReads = [
    { path: `/api/planning/campaigns/${campaignId}`, promise: prearmPageGet(`/api/planning/campaigns/${campaignId}`, { workspaceId: WORKSPACE_ID }) },
    { path: "/api/planning/audiences", promise: prearmPageGet("/api/planning/audiences", { workspaceId: WORKSPACE_ID }) },
    { path: "/api/planning/objective", promise: prearmPageGet("/api/planning/objective", { workspaceId: WORKSPACE_ID }) },
    { path: "/api/planning/angles", promise: prearmPageGet("/api/planning/angles", { audienceId: ANGLE_AUDIENCE_ID, workspaceId: WORKSPACE_ID }) },
  ];
  await awaitWork(page.goto(`${APP_ORIGIN}/strategy/campaign/${campaignId}`, { waitUntil: "domcontentloaded", timeout: 12_000 }), "initial campaign page navigation");
  await waitForStep(2, "Where it runs", "Where should this campaign run?");
  await waitForPageGets(initialReads, "initial campaign page read");
  pageEpoch = 1;
  setPhase("select-organic");
  const accountRead = prearmResponse((response) => {
    const url = new URL(response.url());
    return url.origin === APP_ORIGIN && url.pathname === "/api/planning/accounts" && url.searchParams.get("kind") === "organic";
  });
  await awaitWork(page.getByRole("button", { name: "organic", exact: true }).click(), "select organic pill");
  const accountResponse = await requireResponse(accountRead, "organic accounts read");
  const accountEnvelope = await awaitWork(accountResponse.json(), "organic accounts response body");
  const accountFinished = await awaitWork(accountResponse.finished(), "organic accounts response finish");
  check(accountResponse.status() === 200 && accountFinished === null && Array.isArray(accountEnvelope?.data?.items) && accountEnvelope.data.items.length === 0, "EMPTY_ACCOUNTS", "Actual organic-account API response was not a successfully finished empty list.");
  record("actual organic account API returned an empty list", { httpStatus: accountResponse.status(), itemCount: accountEnvelope.data.items.length });
  await clickSaveContinue("save-organic", 3, "Accounts");
  const organicDto = await readCampaignDetail();
  check(organicDto.version === 3 && organicDto.currentStep === 3 && organicDto.channel === "organic" && canonicalIdsEqual(organicDto.angleIds, angleIds), "STEP_TWO_SAVE", "Organic channel and ordered angles were not persisted in version three.");
  record("organic pill saved from the actual browser", { version: organicDto.version, channel: organicDto.channel, requestCount: updateCount });

  setPhase("open-accounts");
  await awaitWork(page.getByText("Accounts load from Publishing. A missing account does not prevent saving this draft, but it prevents review.", { exact: true }).waitFor({ state: "visible", timeout: 8_000 }), "empty-account explanation visibility");
  check(await awaitWork(page.getByRole("checkbox").count(), "count account selection checkboxes") === 0, "EMPTY_ACCOUNTS", "An account-selection checkbox appeared despite the empty Publishing response.");
  await clickSaveContinue("save-accounts", 4, "Format and pace");
  const accountDto = await readCampaignDetail();
  check(accountDto.version === 4 && accountDto.currentStep === 4 && accountDto.accountRefs.length === 0, "STEP_THREE_SAVE", "Empty account selection was not persisted at version four.");
  record("actual empty-account step displayed and continued", { version: accountDto.version, accountRefs: accountDto.accountRefs, checkboxCount: 0, requestCount: updateCount });

  setPhase("choose-format");
  await awaitWork(page.getByRole("button", { name: "mix", exact: true }).click(), "select mix format");
  await awaitWork(page.getByRole("button", { name: "daily", exact: true }).click(), "select daily pace");
  await awaitWork(page.getByRole("switch", { name: "Spoken captions" }).click(), "enable spoken captions");
  check(await awaitWork(page.getByRole("switch", { name: "Spoken captions" }).getAttribute("aria-checked"), "read spoken captions state") === "true", "FORMAT_SELECTION", "Spoken captions did not turn on.");
  await clickSaveContinue("save-format", 5, "Review");
  const formatDto = await readCampaignDetail();
  check(formatDto.version === 5 && formatDto.currentStep === 5 && formatDto.format === "mix" && formatDto.pace === "daily" && formatDto.spokenCaptions === true, "STEP_FOUR_SAVE", "Format, pace, or captions were not persisted at version five.");
  record("format, pace, and spoken captions saved from the actual browser", { version: formatDto.version, format: formatDto.format, pace: formatDto.pace, spokenCaptions: formatDto.spokenCaptions, requestCount: updateCount });

  setPhase("save-review");
  const saveDraftVersion = lastDto.version;
  const saveDraftResponse = prearmResponse((response) => isCampaignPatchResponse(response, saveDraftVersion, 5));
  await awaitWork(page.getByRole("button", { name: "Save draft", exact: true }).click(), "click Save draft");
  lastDto = await settleWriteResponse(await requireResponse(saveDraftResponse, "Save draft"), saveDraftVersion, 5, "Save draft");
  await awaitWork(page.getByText("Draft saved.", { exact: true }).waitFor({ state: "visible", timeout: 8_000 }), "Draft saved confirmation");
  check(updateCount === 4 && writeCount === 6, "WRITE_BUDGET", "Expected exactly the four UI PATCHes plus one direct setup PATCH and one create POST.");
  const beforeReload = await readCampaignDetail();
  check(beforeReload.version === 6 && beforeReload.currentStep === 5, "SAVE_DRAFT", "Save draft did not persist version six at step five.");
  setPhase("reload-review");
  pageEpoch = 2;
  const reloadReads = [
    { path: `/api/planning/campaigns/${campaignId}`, promise: prearmPageGet(`/api/planning/campaigns/${campaignId}`, { workspaceId: WORKSPACE_ID }) },
    { path: "/api/planning/audiences", promise: prearmPageGet("/api/planning/audiences", { workspaceId: WORKSPACE_ID }) },
    { path: "/api/planning/objective", promise: prearmPageGet("/api/planning/objective", { workspaceId: WORKSPACE_ID }) },
    { path: "/api/planning/angles", promise: prearmPageGet("/api/planning/angles", { audienceId: ANGLE_AUDIENCE_ID, workspaceId: WORKSPACE_ID }) },
  ];
  await awaitWork(page.reload({ waitUntil: "domcontentloaded", timeout: 12_000 }), "final campaign page reload");
  await waitForPageGets(reloadReads, "reload campaign page read");
  await waitForStep(5, "Review", "Review your draft");
  const afterReload = await readCampaignDetail();
  check(afterReload.version === 6 && afterReload.currentStep === 5 && afterReload.state === "draft" && afterReload.audienceId === ANGLE_AUDIENCE_ID && afterReload.objectiveText === objectiveText && afterReload.objectiveVersion === objectiveResponse.data.version && canonicalIdsEqual(afterReload.angleIds, angleIds) && Array.isArray(afterReload.accountRefs) && afterReload.accountRefs.length === 0 && afterReload.channel === "organic" && afterReload.format === "mix" && afterReload.pace === "daily" && afterReload.spokenCaptions === true, "RELOAD_READBACK", "Reloaded draft fields or ordered joins differ from the expected step-five version-six state.");
  check(await awaitWork(page.getByRole("button", { name: "Submit brief for review", exact: true }).isVisible(), "verify unsubmitted review button") === true, "REVIEW_STATE", "Review screen did not remain an unsubmitted draft.");
  await drainResponseObservers();
  const bootstrapResponses = diagnostics.apiResponses.filter((response) => response.method === "POST" && response.path === "/api/identity/bootstrap");
  check(bootstrapCount <= 2 && bootstrapResponses.length === bootstrapCount && bootstrapResponses.every((response) => response.status === 200 && response.responseFinished === true), "BOOTSTRAP_BUDGET", "Browser bootstrap count or response fell outside the bounded empty-object initialization allowance.");
  record("owner bootstrap remained within the actual UI allowance", { bootstrapPostCount: bootstrapCount, responseStatuses: bootstrapResponses.map((response) => response.status) });
  acceptQualifiedInitialReadCancellations();
  check(diagnostics.interceptedWrites.length === 0 && diagnostics.blockedExternalRequests.length === 0, "NETWORK_GUARD", "A request was blocked by a write or external-network guard.");
  check(updateCount === 4 && writeCount === 6, "WRITE_BUDGET", "Unexpected number of campaign writes occurred.");
  const finalFamilies = await familySnapshot();
  assert.deepEqual(finalFamilies.campaigns.find((row) => row.id === originalCampaign.id), originalCampaignSnapshot, "Protected original campaign changed.");
  const patchKeys = diagnostics.apiRequests.filter((row) => row.method === "PATCH" && row.path === `/api/planning/campaigns/${campaignId}`).map((row) => row.idempotencyKey);
  check(patchKeys.length === 5 && patchKeys.every((key) => UUID_RE.test(key)) && new Set([createReceiptKey, ...patchKeys]).size === 6 && writeKeys.size === 6, "IDEMPOTENCY", "Create/setup/UI writes did not carry six unique idempotency keys.");
  assertFamilyDelta(baseline, finalFamilies, campaignId, createReceiptKey, patchKeys);
  const familyDelta = familyDeltaEvidence(baseline, finalFamilies);
  const joins = finalFamilies.angleJoins.filter((row) => row.campaign_id === campaignId).sort((a, b) => a.position - b.position);
  check(joins.length === 5 && joins.every((row, index) => row.angle_id === angleIds[index] && row.position === index), "ANGLE_JOINS", "Five ordered angle joins were not persisted exactly once.");
  check(diagnostics.apiRequests.filter((row) => ["POST", "PATCH", "PUT", "DELETE"].includes(row.method)).length === 6, "WRITE_BUDGET", "Captured API evidence contains writes beyond the six authorized campaign mutations.");
  record("reload confirms persisted partial draft and exact family delta", { campaignId, state: afterReload.state, version: afterReload.version, currentStep: afterReload.currentStep, orderedAngleIds: joins.map((row) => row.angle_id), accountRefs: afterReload.accountRefs, campaignCreateRows: 1, campaignUpdateRows: 5, requestCount: updateCount, familyDelta });
  return { database: { oid: dbIdentity.oid, name: dbIdentity.name, owner: dbIdentity.owner, postmaster: dbIdentity.postmaster }, campaignId, createRequestId: created.requestId, setupRequestId: setup.requestId, angleIds, objectiveVersion: objectiveResponse.data.version, finalCampaign: afterReload, patchKeys, bootstrapPostCount: bootstrapCount, familyDelta, finalFamilyCounts: Object.fromEntries(Object.entries(finalFamilies).map(([name, rows]) => [name, rows.length])), status: "pass" };
}
async function closeResources() {
  cleanupDeadline = Math.min(cleanupDeadline ?? Number.POSITIVE_INFINITY, performance.now() + CLEANUP_BUDGET_MS);
  const resourceDeadline = cleanupDeadline - 1_500;
  const result = {};
  for (const [name, resource, close] of [["page", page, (x) => x.close()], ["context", context, (x) => x.close()], ["browser", browser, (x) => x.close()]]) {
    if (!resource) { result[name] = { acknowledged: true, skipped: true }; continue; }
    const remaining = Math.floor(resourceDeadline - performance.now());
    if (remaining <= 0) { holdLatched = true; result[name] = { acknowledged: false }; continue; }
    let timer;
    try {
      result[name] = await Promise.race([Promise.resolve().then(() => close(resource)).then(() => ({ acknowledged: true }), () => ({ acknowledged: false })), new Promise((resolve) => { timer = setTimeout(() => resolve({ acknowledged: false }), remaining); })]);
    } catch { result[name] = { acknowledged: false }; }
    finally { if (timer) clearTimeout(timer); }
    if (performance.now() > resourceDeadline) result[name] = { acknowledged: false };
    if (!result[name].acknowledged) holdLatched = true;
  }
  if (sql) {
    const remaining = Math.floor(resourceDeadline - performance.now());
    if (remaining < 1_000) { holdLatched = true; result.postgres = { acknowledged: false }; }
    else try { await sql.end({ timeout: Math.min(2, Math.floor(remaining / 1000)) }); result.postgres = { acknowledged: performance.now() <= resourceDeadline }; }
    catch { result.postgres = { acknowledged: false }; }
  } else result.postgres = { acknowledged: true, skipped: true };
  if (Object.values(result).some((item) => !item.acknowledged)) holdLatched = true;
  return result;
}
function writePrivateResult(result) {
  if (!grant?.outputDir) return { path: null, status: "hold", failure: { code: "REPORT_AUTHORITY", message: "No valid private output directory was granted." } };
  let file;
  let owned = false;
  const holdReport = (failure) => ({ ...result, status: "hold", failure: { code: "REPORT_UNCERTAIN", message: sanitize(failure?.message ?? "Private report did not settle within its deadline.") } });
  const write = (target, value, flag) => {
    const fd = fs.openSync(target, flag, 0o600);
    if (target === file && flag === "wx") owned = true;
    try { fs.writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, "utf8"); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
  };
  try {
    cleanupOpen();
    const directory = privateDirectory(grant.outputDir);
    file = path.join(directory, `partial-wizard-journey-${runId}.json`);
    write(file, result, "wx");
    privateFile(file, 0o600);
    if (performance.now() >= cleanupDeadline) {
      holdLatched = true;
      const held = holdReport(new Error("Report write crossed the shared cleanup deadline."));
      write(file, held, "w");
      privateFile(file, 0o600);
      return { path: file, status: "hold", failure: held.failure };
    }
    return { path: file, status: result.status };
  } catch (error) {
    holdLatched = true;
    const held = holdReport(error);
    if (owned) {
      try { write(file, held, "w"); privateFile(file, 0o600); return { path: file, status: "hold", failure: held.failure }; }
      catch {
        try { fs.unlinkSync(file); } catch { /* Remove only this run's uncertain report target. */ }
      }
    }
    return { path: null, status: "hold", failure: held.failure };
  }
}
async function main() {
  let result;
  let failure = null;
  const workStarted = performance.now();
  workDeadline = workStarted + WORK_BUDGET_MS;
  cleanupDeadline = workDeadline + CLEANUP_BUDGET_MS;
  try {
    const expiry = readGrant();
    const expiryRemaining = Math.max(0, expiry - Date.now());
    const expiryDeadline = performance.now() + expiryRemaining;
    workDeadline = Math.min(workDeadline, expiryDeadline - CLEANUP_BUDGET_MS);
    cleanupDeadline = Math.min(workDeadline + CLEANUP_BUDGET_MS, expiryDeadline);
    ensureWork();
    result = await runJourney();
  } catch (error) {
    failure = { code: error?.code ?? "JOURNEY", name: sanitize(error?.name), message: sanitize(error?.message) };
    if (error?.code === "REQUEST_UNCERTAIN" || error?.code === "WORK_DEADLINE" || error?.code === "HOLD") holdLatched = true;
  }
  const cleanup = await closeResources();
  let status = holdLatched || Object.values(cleanup).some((item) => !item.acknowledged) ? "hold" : failure ? "failed" : "pass";
  const report = {
    schema: "slowlane-partial-wizard-result/v1", runId, grantSha256: grantDigest ?? null,
    fixtureCommit: grant?.fixtureCommit ?? null, fixtureSha256: grant?.fixtureSha256 ?? null,
    applicationHarnessCommit: grant?.applicationHarnessCommit ?? null, productionCommit: grant?.productionCommit ?? null,
    appOrigin: APP_ORIGIN, workspaceId: WORKSPACE_ID, actorId: ACTOR_ID,
    startedAt: new Date(startedAt).toISOString(), finishedAt: new Date().toISOString(), elapsedMs: Date.now() - startedAt,
    ...(result ?? {}), cases, diagnostics, cleanup, failure, status,
  };
  const written = writePrivateResult(report);
  if (written.status === "hold") status = "hold";
  process.stdout.write(`${JSON.stringify({ report: written.path, status, cases: cases.length, elapsedMs: report.elapsedMs, failure: written.failure ?? failure })}\n`);
  if (status !== "pass") process.exitCode = 1;
}

if (process.argv.includes("--check")) {
  process.stdout.write("partial-wizard fixture syntax and import graph are valid\n");
} else {
  await main();
}
