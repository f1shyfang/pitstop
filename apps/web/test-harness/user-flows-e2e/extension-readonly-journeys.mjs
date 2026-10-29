import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

// A narrowly scoped, read-only acceptance journey for retained campaign step 2.
// It uses only the fixed local app and test database; it never reads env files,
// provider credentials, or credential-vault payloads.
const ORIGIN = "http://127.0.0.1:3210";
const DATABASE_URL = "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_user_flows_20261029";
const DATABASE_OID = "506874";
const POSTMASTER = "2026-10-28 23:02:18.473202+00";
const DATABASE_ROLE = "slowlane_test";
const APP_REPOSITORY = "/workspace/slowlane-user-flows-e2e-cloud-20261029";
const APP_PACKAGE = "/workspace/slowlane-cloud-master/apps/web/package.json";
const PLAYWRIGHT_PACKAGE = "/opt/codex/cua_node/lib/node_modules/playwright/package.json";
const MAIN_WORKSPACE_ID = "0cdc2de7-4b44-44b6-8caa-cdd9f7fd7642";
const OTHER_OWNED_WORKSPACE_ID = "d0f7d7e6-ba17-4d9f-94f0-0cbbe3c71c6e";
const ACTOR_ID = "3435fde5-f553-4f6f-8985-db0128df896d";
const CAMPAIGN_ID = "6be9ace5-76e7-4e5a-b74d-a39384f6c214";
const SCRIPT = fileURLToPath(import.meta.url);
const REPOSITORY = path.resolve(path.dirname(SCRIPT), "../../../..");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WORK_MS = 90_000;
const CLEANUP_MS = 20_000;
const REQUEST_MS = 8_000;
const runId = randomUUID();
const fixtureStarted = performance.now();
const cases = [];
const requests = [];
const failures = [];
const browserDiagnostics = {
  browserRequests: [],
  pageErrors: [],
  requestFailures: [],
  externalRequests: [],
  apiFailures: [],
  forbiddenWrites: [],
  matchedCancellations: [],
};
let grant;
let grantSha256;
let sql;
let browser;
let ownerContext;
let outsiderContext;
let workDeadline;
let cleanupDeadline;
let cleanupStarted = false;
let hold = false;

function hash(value) { return createHash("sha256").update(value).digest("hex"); }
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
function check(condition, message) { bounded(); assert.ok(condition, message); }
function bounded() {
  const now = performance.now();
  if (!cleanupStarted && workDeadline && now >= workDeadline) throw new Error("WORK_DEADLINE");
  if (cleanupStarted && cleanupDeadline && now >= cleanupDeadline) throw new Error("SHARED_CLEANUP_DEADLINE");
}
function fixedUrl(value) {
  const url = new URL(value, ORIGIN);
  check(url.origin === ORIGIN && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port === "3210", "Only the fixed loopback origin is allowed.");
  check(url.pathname.startsWith("/api/"), "Only application API routes are allowed through the request helper.");
  return url;
}
function git(args) {
  const result = spawnSync("/usr/local/bin/git", args, {
    cwd: REPOSITORY,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
    encoding: "utf8", timeout: 8_000, maxBuffer: 1_000_000,
  });
  check(!result.error && result.status === 0, "A pinned source read failed.");
  return result.stdout.trim();
}
function privateFile(file, mode) {
  const st = fs.lstatSync(file);
  const real = fs.realpathSync(file);
  check(st.isFile() && !st.isSymbolicLink() && real === file, "A grant or evidence path is not a physical regular file.");
  const actual = fs.lstatSync(real);
  check(actual.uid === process.getuid() && (actual.mode & 0o777) === mode, "A private file has an unexpected owner or mode.");
}
function privateDirectory(dir) {
  const st = fs.lstatSync(dir);
  const real = fs.realpathSync(dir);
  check(st.isDirectory() && !st.isSymbolicLink() && real === dir, "Evidence directory is not physical.");
  const actual = fs.lstatSync(real);
  check(actual.uid === process.getuid() && (actual.mode & 0o777) === 0o700, "Evidence directory must be owned and mode 0700.");
}
function loadGrant() {
  const grantPath = process.env.SLOWLANE_EXTENSION_READONLY_GRANT;
  check(typeof grantPath === "string" && path.isAbsolute(grantPath), "SLOWLANE_EXTENSION_READONLY_GRANT must name a private absolute grant file.");
  privateFile(grantPath, 0o600);
  const raw = fs.readFileSync(grantPath, "utf8");
  grantSha256 = hash(raw);
  const parsed = JSON.parse(raw);
  const required = ["schema", "fixtureCommit", "fixtureSha256", "applicationHarnessCommit", "productionCommit", "outputDir", "expiresAt"];
  check(Object.keys(parsed).sort().join("\0") === required.sort().join("\0"), "Grant has an unexpected contract shape.");
  grant = parsed;
  check(grant.schema === "slowlane-extension-readonly-authority/v1", "Unrecognized grant schema.");
  check(grant.fixtureCommit === git(["rev-parse", "HEAD"]), "Fixture branch HEAD differs from the grant.");
  check(git(["status", "--porcelain", "--untracked-files=all"]) === "", "Fixture source must be committed and clean before execution.");
  check(hash(fs.readFileSync(SCRIPT)) === grant.fixtureSha256, "Fixture checksum differs from grant.");
  check(/^[0-9a-f]{40}$/i.test(grant.applicationHarnessCommit) && /^[0-9a-f]{40}$/i.test(grant.productionCommit), "Application source pin is malformed.");
  const expires = Date.parse(grant.expiresAt);
  check(Number.isFinite(expires) && expires > Date.now() && expires <= Date.now() + 10 * 60_000, "Grant is expired or has an unsafe lifetime.");
  privateDirectory(grant.outputDir);
  check(git(["-C", APP_REPOSITORY, "rev-parse", "HEAD"]) === grant.applicationHarnessCommit, "Application harness HEAD differs from grant.");
  check(git(["-C", APP_REPOSITORY, "diff", "--quiet", grant.productionCommit, grant.applicationHarnessCommit, "--", "apps/web/src", "apps/web/package.json"]) === "", "Production application source differs from the pinned running-app harness commit.");
  check(git(["-C", APP_REPOSITORY, "status", "--porcelain", "--untracked-files=all", "--", "apps/web/src", "apps/web/package.json"]) === "", "Application source has working-tree changes.");
  const consumedPath = path.join(grant.outputDir, `extension-readonly-grant-${grantSha256.slice(0, 20)}.consumed`);
  const consumedFd = fs.openSync(consumedPath, "wx", 0o600);
  try { fs.writeFileSync(consumedFd, `${new Date().toISOString()}\n`, "utf8"); fs.fsyncSync(consumedFd); } finally { fs.closeSync(consumedFd); }
  privateFile(consumedPath, 0o600);
  return expires;
}
function record(name, evidence = {}) { cases.push({ name, status: "pass", ...evidence }); }
function safePageError(error) {
  const rawName = typeof error?.name === "string" ? error.name : "Error";
  const name = /^[A-Za-z][A-Za-z0-9_]{0,40}$/.test(rawName) ? rawName : "Error";
  const text = String(error?.message ?? "")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/\b(cookie|token|secret|authorization|password|credential|key)\b\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/gi, "[id]")
    .replace(/["'`][^"'`\r\n]{1,160}["'`]/g, "[value]")
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .slice(0, 200);
  return { name, text };
}
function safeRequestFailureCode(request) {
  const raw = String(request.failure()?.errorText ?? "");
  const match = /(?:net::)?(ERR_[A-Z_]+)/i.exec(raw);
  return match ? match[1].toUpperCase() : "REQUEST_FAILED";
}
function canonicalActualQuery(url) {
  const entries = [...url.searchParams.entries()].sort(([leftKey, leftValue], [rightKey, rightValue]) =>
    leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue));
  return new URLSearchParams(entries).toString();
}
function safeQueryEvidence(url) {
  const entries = [...url.searchParams.entries()].map(([key, value]) => [
    key,
    key === "workspaceId" && value === MAIN_WORKSPACE_ID ? value
      : key === "kind" && ["organic", "paid", "both"].includes(value) ? value
        : key === "limit" && /^\d{1,3}$/.test(value) ? value
          : "[redacted]",
  ]);
  entries.sort(([leftKey, leftValue], [rightKey, rightValue]) => leftKey.localeCompare(rightKey) || leftValue.localeCompare(rightValue));
  return new URLSearchParams(entries).toString();
}
function readCancellationKey(event, actualQuery) {
  const allowedPaths = new Set([
    `/api/planning/campaigns/${CAMPAIGN_ID}`,
    "/api/planning/audiences",
    "/api/planning/objective",
  ]);
  if (event.pageEpoch !== 1 || event.method !== "GET" || !allowedPaths.has(event.path)) return null;
  const parameters = new URLSearchParams(actualQuery);
  if ([...parameters.entries()].length !== 1 || parameters.get("workspaceId") !== MAIN_WORKSPACE_ID) return null;
  return `${event.path}?workspaceId=${MAIN_WORKSPACE_ID}`;
}
function safeTransportErrorCode(error) {
  const raw = String(error?.message ?? error ?? "");
  const match = /(?:net::)?(ERR_[A-Z_]+)/i.exec(raw);
  return match ? match[1].toUpperCase() : "TRANSPORT_FAILED";
}

async function request(context, method, route, workspaceId, requestBody) {
  bounded();
  const url = fixedUrl(route);
  if (workspaceId) url.searchParams.set("workspaceId", workspaceId);
  const headers = { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin", Accept: "application/json" };
  if (requestBody !== undefined) headers["Content-Type"] = "application/json";
  const response = await context.request.fetch(url.toString(), {
    method, headers,
    ...(requestBody === undefined ? {} : { data: requestBody }),
    timeout: REQUEST_MS, maxRedirects: 0, failOnStatusCode: false,
  });
  bounded();
  let body = null;
  try { body = await response.json(); } catch { /* status itself remains evidence */ }
  bounded();
  const item = { method, path: url.pathname, query: Object.fromEntries(url.searchParams), status: response.status(), code: body?.error?.code ?? null };
  requests.push(item);
  if (item.status >= 400) failures.push(item);
  return { ...item, data: body?.data };
}
async function attestDatabase() {
  const postgres = createRequire(APP_PACKAGE)("postgres");
  sql = postgres(DATABASE_URL, { max: 1, prepare: false, connect_timeout: 5, idle_timeout: 0, lifetime: 0, connection: { statement_timeout: 4_000, lock_timeout: 2_000 } });
  const [db] = await sql`select d.oid::text as oid, pg_get_userbyid(d.datdba) as owner, current_user, session_user, inet_server_addr()::text as address, inet_server_port() as port, current_setting('server_version_num') as version, pg_postmaster_start_time()::text as postmaster from pg_database d where d.datname=current_database()`;
  check(db?.oid === DATABASE_OID && db.owner === DATABASE_ROLE && db.current_user === DATABASE_ROLE && db.session_user === DATABASE_ROLE && db.address === "172.17.0.2/32" && db.port === 5432 && db.version === "180006" && db.postmaster === POSTMASTER, "PostgreSQL target attestation failed.");
  const owned = await sql`select w.id::text as id from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=any(array[${MAIN_WORKSPACE_ID}::uuid,${OTHER_OWNED_WORKSPACE_ID}::uuid]) and w.owner_user_id=${ACTOR_ID}::uuid and m.user_id=${ACTOR_ID}::uuid order by w.id`;
  check(owned.length === 2, "Granted actor must own and belong to both workspaces.");
  record("fixed PostgreSQL target and owner membership", { databaseOid: db.oid, workspaceCount: owned.length });
}

// Select explicit non-secret metadata only. Credential payload bytes and token
// material are deliberately absent from every query.
async function snapshot() {
  bounded();
  const [accounts, vault, campaigns, angleJoins, accountJoins, receipts, audit] = await Promise.all([
    sql`select id::text,workspace_id::text,provider,display_name,handle,status,granted_scopes,mode_capabilities,credential_id::text,created_at::text,updated_at::text from publishing_accounts where workspace_id=any(array[${MAIN_WORKSPACE_ID}::uuid,${OTHER_OWNED_WORKSPACE_ID}::uuid]) order by workspace_id,id`,
    sql`select id::text,workspace_id::text,provider,purpose,subject_ref,key_id,payload_version,expires_at::text,revoked_at::text,revision,created_at::text,updated_at::text from publishing_credential_vault where workspace_id=any(array[${MAIN_WORKSPACE_ID}::uuid,${OTHER_OWNED_WORKSPACE_ID}::uuid]) order by workspace_id,id`,
    sql`select id::text,workspace_id::text,version,state,current_step,audience_id::text,channel from planning_campaigns where workspace_id=any(array[${MAIN_WORKSPACE_ID}::uuid,${OTHER_OWNED_WORKSPACE_ID}::uuid]) order by workspace_id,id`,
    sql`select workspace_id::text,campaign_id::text,angle_id::text,position from planning_campaign_angles where workspace_id=any(array[${MAIN_WORKSPACE_ID}::uuid,${OTHER_OWNED_WORKSPACE_ID}::uuid]) order by workspace_id,campaign_id,position,angle_id`,
    sql`select workspace_id::text,campaign_id::text,kind,account_id::text,source_version from planning_campaign_accounts where workspace_id=any(array[${MAIN_WORKSPACE_ID}::uuid,${OTHER_OWNED_WORKSPACE_ID}::uuid]) order by workspace_id,campaign_id,kind,account_id`,
    sql`select id::text,workspace_id::text,actor_id::text,operation,key::text,input_hash,result,created_at::text,expires_at::text from planning_idempotency where workspace_id=any(array[${MAIN_WORKSPACE_ID}::uuid,${OTHER_OWNED_WORKSPACE_ID}::uuid]) order by workspace_id,id`,
    sql`select id::text,workspace_id::text,action,target_type,target_id,actor_user_id::text,md5(metadata::text) as metadata_hash,created_at::text from identity_audit_events where workspace_id=any(array[${MAIN_WORKSPACE_ID}::uuid,${OTHER_OWNED_WORKSPACE_ID}::uuid]) order by workspace_id,created_at,id`,
  ]);
  const data = { accounts, vault, campaigns, angleJoins, accountJoins, receipts, audit };
  bounded();
  return { sha256: hash(canonical(data)), counts: Object.fromEntries(Object.entries(data).map(([key, rows]) => [key, rows.length])) };
}

function exactAccountProjection(items) {
  check(Array.isArray(items), "Account response items must be an array.");
  const allowed = ["id", "label", "connected", "usable", "version"].sort().join("\0");
  for (const item of items) {
    check(Object.keys(item).sort().join("\0") === allowed, "Account response contains an unexpected field.");
    check(UUID_RE.test(item.id) && typeof item.label === "string" && typeof item.connected === "boolean" && typeof item.usable === "boolean" && typeof item.version === "string", "Account response item has an invalid metadata projection.");
  }
}
function exactAccountEnvelope(value) {
  check(value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).sort().join("\0") === ["available", "items"].join("\0"), "Account data must contain only available and items.");
  check(value.available === true, "Organic accounts must be explicitly available.");
  exactAccountProjection(value.items);
}
async function settleBootstrapResponses(checks) {
  const remaining = workDeadline - performance.now();
  if (remaining <= 0) { hold = true; throw new Error("BOOTSTRAP_UNSETTLED"); }
  let timer;
  const all = Promise.all(checks).then((items) => ({ settled: true, items }));
  const outcome = await Promise.race([
    all,
    new Promise((resolve) => { timer = setTimeout(() => resolve({ settled: false }), remaining); }),
  ]);
  bounded();
  if (timer) clearTimeout(timer);
  if (!outcome.settled || outcome.items.some((item) => item.status !== 200)) {
    hold = true;
    throw new Error("BOOTSTRAP_UNSETTLED");
  }
  return outcome.items;
}
async function awaitWork(promise) {
  const remaining = workDeadline - performance.now();
  if (remaining <= 0) { hold = true; throw new Error("WORK_DEADLINE"); }
  let timer;
  const outcome = await Promise.race([
    Promise.resolve(promise).then((value) => ({ settled: true, value })),
    new Promise((resolve) => { timer = setTimeout(() => resolve({ settled: false }), remaining); }),
  ]);
  if (timer) clearTimeout(timer);
  if (!outcome.settled) { hold = true; throw new Error("WORK_DEADLINE"); }
  bounded();
  return outcome.value;
}
async function settleTrackedBrowserRequests(internals) {
  for (;;) {
    const sequence = browserDiagnostics.browserRequests.length;
    const pending = [...internals.values()].map((item) => item.settled);
    await awaitWork(Promise.all(pending));
    await awaitWork(new Promise((resolve) => setTimeout(resolve, 0)));
    if (browserDiagnostics.browserRequests.length === sequence) return;
  }
}
async function classifyBrowserCancellations(internals) {
  await settleTrackedBrowserRequests(internals);
  const aborted = browserDiagnostics.requestFailures.filter((item) => item.errorCode === "ERR_ABORTED");
  const cancelledKeys = new Set();
  const matchedFailureIds = new Set();
  const usedReplacementIds = new Set();
  const pairs = [];
  browserDiagnostics.matchedCancellations = pairs;
  for (const failure of aborted) {
    const failedRequest = browserDiagnostics.browserRequests.find((item) => item.requestId === failure.requestId);
    const failedInternals = internals.get(failure.requestId);
    const key = failedRequest && failedInternals ? readCancellationKey(failedRequest, failedInternals.actualQuery) : null;
    check(key !== null, "ERR_ABORTED request fell outside the exact reviewed cancellation boundary.");
    check(!cancelledKeys.has(key), "More than one ERR_ABORTED occurred for a reviewed cancellation key.");
    cancelledKeys.add(key);
    const replacements = browserDiagnostics.browserRequests.filter((candidate) => {
      if (candidate.sequence <= failedRequest.sequence || candidate.pageEpoch !== 1 || candidate.method !== "GET") return false;
      const candidateInternals = internals.get(candidate.requestId);
      return candidateInternals && readCancellationKey(candidate, candidateInternals.actualQuery) === key;
    });
    check(replacements.length === 1, "Each reviewed ERR_ABORTED must have exactly one later same-page GET replacement.");
    const replacement = replacements[0];
    check(!usedReplacementIds.has(replacement.requestId), "A browser replacement request cannot be reused for two cancellations.");
    usedReplacementIds.add(replacement.requestId);
    check(replacement.status === 200 && replacement.responseFinished === true, "The matching replacement GET must return 200 and finish its response transport.");
    matchedFailureIds.add(failure.requestId);
    pairs.push({
      cancelledRequestId: failedRequest.requestId,
      cancelledSequence: failedRequest.sequence,
      replacementRequestId: replacement.requestId,
      replacementSequence: replacement.sequence,
      pageEpoch: failedRequest.pageEpoch,
      method: failedRequest.method,
      path: failedRequest.path,
      canonicalQuery: failedRequest.canonicalQuery,
      cancelledErrorCode: failure.errorCode,
      replacementStatus: replacement.status,
      replacementResponseFinished: replacement.responseFinished,
    });
    browserDiagnostics.matchedCancellations = [...pairs];
  }
  check(browserDiagnostics.requestFailures.every((item) => matchedFailureIds.has(item.requestId)), "An unpaired browser request failure occurred.");
  return pairs;
}

async function run() {
  workDeadline = fixtureStarted + WORK_MS;
  const expiresAt = loadGrant();
  workDeadline = Math.min(workDeadline, fixtureStarted + expiresAt - Date.now() - CLEANUP_MS);
  bounded();
  await attestDatabase();
  bounded();
  const { chromium } = createRequire(PLAYWRIGHT_PACKAGE)("playwright");
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium", headless: true, timeout: 12_000,
    env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]])),
    args: ["--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-sync", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  bounded();
  ownerContext = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  outsiderContext = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  await ownerContext.addCookies([{ name: "sl_user_flows_subject", value: "owner", url: ORIGIN, sameSite: "Lax" }]);
  await outsiderContext.addCookies([{ name: "sl_user_flows_subject", value: "outsider", url: ORIGIN, sameSite: "Lax" }]);

  // Initialize permitted identity bootstrap before the read-only baselines.
  const init = await request(ownerContext, "POST", "/api/identity/bootstrap", undefined, {});
  check(init.status === 200, "Owner identity initialization failed.");
  const me = await request(ownerContext, "GET", "/api/identity/me");
  check(me.status === 200 && me.data?.actor?.id === ACTOR_ID && me.data?.selectedWorkspaceId === MAIN_WORKSPACE_ID, "Running app identity does not match the reviewed owner and primary workspace.");
  const workspaces = await request(ownerContext, "GET", "/api/identity/workspaces?limit=100");
  check(workspaces.status === 200 && Array.isArray(workspaces.data?.items), "Owner workspace list could not be read.");
  check(workspaces.data.items.some((item) => item.id === MAIN_WORKSPACE_ID && item.role === "owner") && workspaces.data.items.some((item) => item.id === OTHER_OWNED_WORKSPACE_ID && item.role === "owner"), "Running app does not show owner membership in both granted workspaces.");
  const before = await snapshot();
  const campaignRows = await sql`select id::text,version,state,current_step,audience_id::text,channel from planning_campaigns where workspace_id=${MAIN_WORKSPACE_ID}::uuid and id=${CAMPAIGN_ID}::uuid`;
  check(campaignRows.length === 1 && campaignRows[0].version === 2 && campaignRows[0].state === "draft" && campaignRows[0].current_step === 2 && campaignRows[0].channel === null, "Retained campaign is not at the reviewed draft step-2 state.");

  const bootstrapChecks = [];
  const page = await ownerContext.newPage();
  bounded();
  const browserRequestInternals = new Map();
  const browserRequestEventByRequest = new WeakMap();
  let browserRequestSequence = 0;
  let pageEpoch = 0;
  await ownerContext.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    const method = route.request().method().toUpperCase();
    if (url.origin !== ORIGIN) { browserDiagnostics.externalRequests.push({ origin: "[redacted-origin]", path: "[redacted-path]" }); await route.abort(); return; }
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method) && !(method === "POST" && url.pathname === "/api/identity/bootstrap")) {
      browserDiagnostics.forbiddenWrites.push({ method, path: url.pathname });
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
  page.on("pageerror", (error) => browserDiagnostics.pageErrors.push(safePageError(error)));
  function registerRequestFailure(request, errorCode) {
    const event = browserRequestEventByRequest.get(request);
    const internals = event && browserRequestInternals.get(event.requestId);
    if (!event || !internals || internals.failureRecorded) return;
    internals.failureRecorded = true;
    event.failureCode = errorCode;
    browserDiagnostics.requestFailures.push({
      requestId: event.requestId,
      sequence: event.sequence,
      pageEpoch: event.pageEpoch,
      method: event.method,
      path: event.path,
      canonicalQuery: event.canonicalQuery,
      errorCode,
    });
    internals.resolveSettled();
  }
  page.on("requestfailed", (request) => {
    registerRequestFailure(request, safeRequestFailureCode(request));
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.isNavigationRequest()) {
      try { if (request.frame() === page.mainFrame()) pageEpoch += 1; } catch { /* a detached navigation is still recorded in its current epoch */ }
    }
    const sequence = ++browserRequestSequence;
    const requestId = `page-request-${String(sequence).padStart(4, "0")}`;
    const sameOrigin = url.origin === ORIGIN;
    const event = {
      requestId,
      sequence,
      pageEpoch,
      method: request.method().toUpperCase(),
      path: sameOrigin ? url.pathname : "[redacted-path]",
      canonicalQuery: sameOrigin ? safeQueryEvidence(url) : "[redacted-query]",
      status: null,
      responseFinished: null,
    };
    let resolveSettled;
    const settled = new Promise((resolve) => { resolveSettled = resolve; });
    browserDiagnostics.browserRequests.push(event);
    browserRequestEventByRequest.set(request, event);
    browserRequestInternals.set(requestId, {
      actualQuery: sameOrigin ? canonicalActualQuery(url) : "",
      settled,
      resolveSettled,
      failureRecorded: false,
      finishPromise: null,
    });
    if (url.origin === ORIGIN && request.method().toUpperCase() === "POST" && url.pathname === "/api/identity/bootstrap") {
      bootstrapChecks.push(request.response().then((response) => ({ status: response?.status() ?? null })).catch(() => ({ status: null })));
    }
    if (url.origin === ORIGIN && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method().toUpperCase()) && url.pathname !== "/api/identity/bootstrap") {
      requests.push({ method: request.method().toUpperCase(), path: url.pathname, forbiddenBusinessWrite: true });
    }
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    const requestEvent = browserRequestEventByRequest.get(response.request());
    const requestInternals = requestEvent && browserRequestInternals.get(requestEvent.requestId);
    if (requestEvent && requestInternals) {
      requestEvent.status = response.status();
      requestInternals.finishPromise = response.finished().then((error) => {
        requestEvent.responseFinished = error === null;
        if (error) registerRequestFailure(response.request(), safeTransportErrorCode(error));
        else requestInternals.resolveSettled();
        return error;
      }).catch((error) => {
        requestEvent.responseFinished = false;
        registerRequestFailure(response.request(), safeTransportErrorCode(error));
        return error;
      });
    }
    if (url.origin === ORIGIN && response.status() >= 400) browserDiagnostics.apiFailures.push({
      requestId: requestEvent?.requestId ?? null,
      sequence: requestEvent?.sequence ?? null,
      pageEpoch: requestEvent?.pageEpoch ?? null,
      method: response.request().method().toUpperCase(),
      path: url.pathname,
      canonicalQuery: requestEvent?.canonicalQuery ?? safeQueryEvidence(url),
      status: response.status(),
    });
  });

  const primaryOrganic = await request(ownerContext, "GET", "/api/planning/accounts?kind=organic", MAIN_WORKSPACE_ID);
  check(primaryOrganic.status === 200, "Primary organic account route did not return available data.");
  exactAccountEnvelope(primaryOrganic.data);
  const organicAccountCounts = await sql`select workspace_id::text,count(*)::int as count from publishing_accounts where workspace_id=any(array[${MAIN_WORKSPACE_ID}::uuid,${OTHER_OWNED_WORKSPACE_ID}::uuid]) group by workspace_id`;
  check(organicAccountCounts.length === 0 && primaryOrganic.data.items.length === 0, "Primary empty Organic projection disagrees with the independently observed account metadata rows.");
  const otherOrganic = await request(ownerContext, "GET", "/api/planning/accounts?kind=organic", OTHER_OWNED_WORKSPACE_ID);
  check(otherOrganic.status === 200, "Other owned workspace organic account route did not return available data.");
  exactAccountEnvelope(otherOrganic.data);
  check(otherOrganic.data.items.length === 0, "Other owned workspace empty Organic projection disagrees with the independently observed account metadata rows.");
  const outsider = await request(outsiderContext, "GET", "/api/planning/accounts?kind=organic", MAIN_WORKSPACE_ID);
  check(outsider.status === 404 && outsider.code === "NOT_FOUND", "Outsider account lookup must be concealed with 404 NOT_FOUND.");
  const paid = await request(ownerContext, "GET", "/api/planning/accounts?kind=paid", MAIN_WORKSPACE_ID);
  check(paid.status === 503 && paid.code === "PROVIDER_UNAVAILABLE", "Paid account lookup must report canonical provider unavailability.");
  for (const route of ["/api/planning/accounts", "/api/planning/accounts?kind=invalid"]) {
    const invalid = await request(ownerContext, "GET", route, MAIN_WORKSPACE_ID);
    check(invalid.status === 422 && invalid.code === "VALIDATION_ERROR", "Missing or invalid account kind must return 422 VALIDATION_ERROR.");
  }
  check(failures.length === 4 && failures[0].status === 404 && failures[0].code === "NOT_FOUND" && failures[1].status === 503 && failures[1].code === "PROVIDER_UNAVAILABLE" && failures[2].status === 422 && failures[2].code === "VALIDATION_ERROR" && failures[3].status === 422 && failures[3].code === "VALIDATION_ERROR", "The direct negative account requests did not produce exactly the reviewed 404, 503, and two 422 outcomes.");
  record("read-only account API scope and canonical errors", { primaryCount: primaryOrganic.data.items.length, otherOwnedCount: otherOrganic.data.items.length });

  const campaignUrl = `${ORIGIN}/strategy/campaign/${encodeURIComponent(CAMPAIGN_ID)}`;
  await page.goto(campaignUrl, { waitUntil: "domcontentloaded", timeout: REQUEST_MS });
  await page.getByRole("heading", { name: "Where should this campaign run?", exact: true }).waitFor({ state: "visible", timeout: REQUEST_MS });
  check(new URL(page.url()).pathname === `/strategy/campaign/${CAMPAIGN_ID}`, "Browser navigated away from the retained campaign.");
  const organicButton = page.getByRole("button", { name: "organic", exact: true });
  check(await organicButton.count() === 1, "Organic channel control must be unique.");
  const organicResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.origin === ORIGIN && response.request().method() === "GET" && url.pathname === "/api/planning/accounts" && url.searchParams.get("kind") === "organic" && url.searchParams.get("workspaceId") === MAIN_WORKSPACE_ID;
  }, { timeout: REQUEST_MS });
  await organicButton.click();
  const organicResponse = await organicResponsePromise;
  check(organicResponse.status() === 200, "Organic channel selection did not load the owner account list.");
  const organicEnvelope = await organicResponse.json();
  exactAccountEnvelope(organicEnvelope?.data);
  check(await organicButton.getAttribute("aria-pressed") === "true", "Organic channel control did not become pressed.");
  check(await page.getByRole("button", { name: "Save and continue", exact: true }).count() === 1, "Expected step-two continue control is absent.");
  check((await page.getByRole("button", { name: "Save and continue", exact: true }).isEnabled()) === true, "Continue control is unexpectedly disabled.");
  check(browserDiagnostics.forbiddenWrites.length === 0 && requests.every((item) => !item.forbiddenBusinessWrite), "The UI attempted a business write.");
  check(browserDiagnostics.apiFailures.length === 0, "Unexpected API error occurred during the browser journey.");
  check(canonical(organicEnvelope.data.items) === canonical(primaryOrganic.data.items), "The Organic pill browser projection differs from the owner API projection.");
  await settleBootstrapResponses(bootstrapChecks);
  await settleTrackedBrowserRequests(browserRequestInternals);
  const cancellationPairs = await classifyBrowserCancellations(browserRequestInternals);
  check(browserDiagnostics.pageErrors.length === 0 && browserDiagnostics.externalRequests.length === 0, "Browser emitted a page error or external request.");
  const after = await snapshot();
  await settleBootstrapResponses(bootstrapChecks);
  await settleTrackedBrowserRequests(browserRequestInternals);
  const finalCancellationPairs = await classifyBrowserCancellations(browserRequestInternals);
  check(canonical(finalCancellationPairs) === canonical(cancellationPairs), "Browser cancellation pairs changed after the final metadata snapshot.");
  check(browserDiagnostics.pageErrors.length === 0 && browserDiagnostics.externalRequests.length === 0 && browserDiagnostics.apiFailures.length === 0 && browserDiagnostics.forbiddenWrites.length === 0, "A browser page error, external request, API failure, or forbidden write was observed.");
  bounded();
  check(before.sha256 === after.sha256, "Read-only journey changed account/vault, campaign, joins, receipts, or audit metadata.");
  record("step-two Organic pill opens read-only account list", { status: organicResponse.status(), itemCount: organicEnvelope.data.items.length, pressed: true, businessWrites: 0 });
  record("before/after metadata snapshot equality", { sha256: before.sha256, counts: before.counts });
  return { before, after };
}

async function cleanup() {
  cleanupDeadline ??= Math.min(workDeadline ? workDeadline + CLEANUP_MS : performance.now() + CLEANUP_MS, performance.now() + CLEANUP_MS);
  cleanupStarted = true;
  const results = {};
  for (const [name, value] of [["ownerContext", ownerContext], ["outsiderContext", outsiderContext], ["browser", browser]]) {
    if (!value) { results[name] = true; continue; }
    try {
      const remaining = cleanupDeadline - performance.now();
      if (remaining <= 0) throw new Error("deadline");
      let timer;
      try { await Promise.race([value.close(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("deadline")), remaining); })]); }
      finally { if (timer) clearTimeout(timer); }
      results[name] = true;
    } catch { results[name] = false; hold = true; }
  }
  if (sql) {
    try {
      const remaining = cleanupDeadline - performance.now();
      if (remaining <= 0) throw new Error("deadline");
      await sql.end({ timeout: Math.max(1, Math.floor(remaining / 1000)) });
      results.postgres = true;
    } catch { results.postgres = false; hold = true; }
  } else results.postgres = true;
  return results;
}

function writeReport(result) {
  bounded();
  privateDirectory(grant.outputDir);
  const target = path.join(grant.outputDir, `extension-readonly-journeys-${runId}.json`);
  const fd = fs.openSync(target, "wx", 0o600);
  try { fs.writeFileSync(fd, `${JSON.stringify(result, null, 2)}\n`, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  if (performance.now() >= cleanupDeadline) { fs.unlinkSync(target); hold = true; throw new Error("SHARED_CLEANUP_DEADLINE"); }
  privateFile(target, 0o600);
  return target;
}

async function main() {
  const started = new Date().toISOString();
  let error = null;
  let evidence = null;
  try { evidence = await run(); }
  catch (cause) {
    error = { code: cause?.message === "WORK_DEADLINE" ? "WORK_DEADLINE" : "FIXTURE_FAILURE", message: String(cause?.message ?? "Extension acceptance failed.").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 180) };
    if (error.code === "WORK_DEADLINE") hold = true;
  }
  cleanupDeadline ??= Math.min(workDeadline ? workDeadline + CLEANUP_MS : performance.now() + CLEANUP_MS, performance.now() + CLEANUP_MS);
  cleanupStarted = true;
  const cleanupResult = await cleanup();
  if (performance.now() >= cleanupDeadline) hold = true;
  const status = hold || Object.values(cleanupResult).some((ok) => !ok) ? "hold" : error ? "failed" : "pass";
  const browserDiagnosticsReport = {
    ...browserDiagnostics,
    counts: {
      browserRequests: browserDiagnostics.browserRequests.length,
      pageErrors: browserDiagnostics.pageErrors.length,
      requestFailures: browserDiagnostics.requestFailures.length,
      rawCancelledRequests: browserDiagnostics.requestFailures.filter((item) => item.errorCode === "ERR_ABORTED").length,
      externalRequests: browserDiagnostics.externalRequests.length,
      apiFailures: browserDiagnostics.apiFailures.length,
      forbiddenWrites: browserDiagnostics.forbiddenWrites.length,
      matchedCancellations: browserDiagnostics.matchedCancellations.length,
    },
  };
  const result = { schema: "slowlane-extension-acceptance-result/v1", runId, grantSha256, fixtureCommit: grant?.fixtureCommit ?? null, fixtureSha256: grant?.fixtureSha256 ?? null, applicationHarnessCommit: grant?.applicationHarnessCommit ?? null, productionCommit: grant?.productionCommit ?? null, workspaceId: MAIN_WORKSPACE_ID, otherOwnedWorkspaceId: OTHER_OWNED_WORKSPACE_ID, actorId: ACTOR_ID, campaignId: CAMPAIGN_ID, startedAt: started, finishedAt: new Date().toISOString(), status, cases, requests, failures, browserDiagnostics: browserDiagnosticsReport, evidence, cleanup: cleanupResult, error };
  try {
    const report = writeReport(result);
    process.stdout.write(`${JSON.stringify({ report, status, caseCount: cases.length })}\n`);
  } catch (cause) {
    hold = true;
    process.stdout.write(`${JSON.stringify({ report: null, status: "hold", reason: "shared_cleanup_deadline_or_report_uncertain" })}\n`);
    process.exitCode = 1;
    return;
  }
  if (status !== "pass") process.exitCode = 1;
}

if (process.argv.includes("--check")) process.stdout.write("extension read-only journey fixture syntax is available\n");
else await main();
