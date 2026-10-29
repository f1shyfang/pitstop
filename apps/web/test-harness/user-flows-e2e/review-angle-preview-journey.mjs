import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

// Native, bounded proof for selected-angle detail previews on Review. The only
// business writes are one real campaign POST and one step-5 PATCH. Browser
// actions read only; no provider or secret data is read.
const ORIGIN = "http://127.0.0.1:3210";
const DATABASE_URL = "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_user_flows_20261029";
const DATABASE_OID = "506874";
const POSTMASTER = "2026-10-28 23:02:18.473202+00";
const DATABASE_ROLE = "slowlane_test";
const APP_REPOSITORY = "/workspace/slowlane-user-flows-e2e-cloud-20261029";
const APP_PACKAGE = "/workspace/slowlane-cloud-master/apps/web/package.json";
const PLAYWRIGHT_PACKAGE = "/opt/codex/cua_node/lib/node_modules/playwright/package.json";
const WORKSPACE_ID = "0cdc2de7-4b44-44b6-8caa-cdd9f7fd7642";
const ACTOR_ID = "3435fde5-f553-4f6f-8985-db0128df896d";
const AUDIENCE_ID = "7d982be9-7c36-4389-83d2-d023c1456921";
const SCRIPT = fileURLToPath(import.meta.url);
const REPOSITORY = path.resolve(path.dirname(SCRIPT), "../../../..");
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const WORK_MS = 90_000;
const CLEANUP_MS = 20_000;
const REPORT_RESERVE_MS = 2_000;
const REQUEST_MS = 8_000;
const runId = randomUUID();
const fixtureStarted = performance.now();
const cases = [];
const apiRequests = [];
const businessWrites = [];
const browserDiagnostics = {
  requests: [],
  requestFailures: [],
  apiFailures: [],
  pageErrors: [],
  consoleErrors: [],
  externalRequests: [],
  forbiddenWrites: [],
  matchedCancellations: [],
};
let grant;
let grantSha256;
let authorityValidated = false;
let sql;
let browser;
let ownerContext;
let workDeadline;
let absoluteDeadline;
let grantDeadline;
let cleanupDeadline;
let resourceCleanupDeadline;
let cleanupStarted = false;
let hold = false;
let campaignId = null;

function hash(value) { return createHash("sha256").update(value).digest("hex"); }
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  return JSON.stringify(value);
}
function bounded() {
  const now = performance.now();
  if (hold && !cleanupStarted) throw new Error("HOLD");
  if (!cleanupStarted && workDeadline && now >= workDeadline) throw new Error("WORK_DEADLINE");
  if (cleanupStarted && resourceCleanupDeadline && now >= resourceCleanupDeadline) throw new Error("SHARED_CLEANUP_DEADLINE");
}
function requestTimeout() {
  bounded();
  return Math.max(1, Math.floor(Math.min(REQUEST_MS, workDeadline - performance.now())));
}
function check(condition, message) { bounded(); assert.ok(condition, message); }
function record(name, detail = {}) { cases.push({ name, status: "pass", ...detail }); }
function fixedUrl(value) {
  const url = new URL(value, ORIGIN);
  check(url.origin === ORIGIN && url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port === "3210", "Only the fixed loopback origin is allowed.");
  check(url.pathname.startsWith("/api/"), "Only same-origin application API paths are allowed.");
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
  check(st.isFile() && !st.isSymbolicLink() && real === file, "Grant/evidence path is not a physical regular file.");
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
  const grantPath = process.env.SLOWLANE_ANGLE_REVIEW_PREVIEW_GRANT;
  check(typeof grantPath === "string" && path.isAbsolute(grantPath), "SLOWLANE_ANGLE_REVIEW_PREVIEW_GRANT must name a private absolute grant file.");
  privateFile(grantPath, 0o600);
  const raw = fs.readFileSync(grantPath, "utf8");
  grantSha256 = hash(raw);
  grant = JSON.parse(raw);
  const keys = ["schema", "fixtureCommit", "fixtureSha256", "applicationHarnessCommit", "productionCommit", "outputDir", "expiresAt"];
  check(Object.keys(grant).sort().join("\0") === keys.sort().join("\0"), "Grant has an unexpected contract shape.");
  check(grant.schema === "slowlane-angle-review-preview-authority/v1", "Grant schema is not recognized.");
  check(grant.fixtureCommit === git(["rev-parse", "HEAD"]), "Fixture commit differs from grant.");
  check(git(["status", "--porcelain", "--untracked-files=all"]) === "", "Fixture source must be committed and clean.");
  check(hash(fs.readFileSync(SCRIPT)) === grant.fixtureSha256, "Fixture checksum differs from grant.");
  check(/^[0-9a-f]{40}$/i.test(grant.applicationHarnessCommit) && /^[0-9a-f]{40}$/i.test(grant.productionCommit), "Application source pins are malformed.");
  const expires = Date.parse(grant.expiresAt);
  check(Number.isFinite(expires) && expires > Date.now() && expires <= Date.now() + 10 * 60_000, "Grant is expired or has an unsafe lifetime.");
  privateDirectory(grant.outputDir);
  check(git(["-C", APP_REPOSITORY, "rev-parse", "HEAD"]) === grant.applicationHarnessCommit, "Running application harness HEAD differs from grant.");
  check(git(["-C", APP_REPOSITORY, "diff", "--quiet", grant.productionCommit, grant.applicationHarnessCommit, "--", "apps/web/src", "apps/web/package.json"]) === "", "Production source differs from the running-app source pin.");
  check(git(["-C", APP_REPOSITORY, "status", "--porcelain", "--untracked-files=all", "--", "apps/web/src", "apps/web/package.json"]) === "", "Running application source has working-tree changes.");
  const consumed = path.join(grant.outputDir, `angle-review-preview-grant-${grantSha256.slice(0, 20)}.consumed`);
  const fd = fs.openSync(consumed, "wx", 0o600);
  try { fs.writeFileSync(fd, `${new Date().toISOString()}\n`, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  privateFile(consumed, 0o600);
  authorityValidated = true;
  return expires;
}

async function apiRequest(context, method, route, { workspaceId = WORKSPACE_ID, body, key } = {}) {
  bounded();
  const url = fixedUrl(route);
  if (workspaceId) url.searchParams.set("workspaceId", workspaceId);
  const headers = { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin", Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (key) headers["Idempotency-Key"] = key;
  const mutating = ["POST", "PATCH", "PUT", "DELETE"].includes(method);
  let response;
  try { response = await waitWork(context.request.fetch(url.toString(), {
    method,
    headers,
    ...(body === undefined ? {} : { data: body }),
    timeout: Math.max(1, Math.min(REQUEST_MS, workDeadline - performance.now())),
    maxRedirects: 0,
    failOnStatusCode: false,
  })); } catch (error) {
    if (mutating) {
      hold = true;
      const uncertainItem = { method, path: url.pathname, canonicalQuery: safeQuery(url), status: null, code: "REQUEST_UNCERTAIN", requestId: null, responseDataSha256: null };
      apiRequests.push(uncertainItem); if (!(method === "POST" && url.pathname === "/api/identity/bootstrap")) businessWrites.push(uncertainItem);
      const uncertain = new Error("REQUEST_UNCERTAIN"); uncertain.code = "REQUEST_UNCERTAIN"; throw uncertain;
    }
    throw error;
  }
  bounded();
  let envelope;
  try { envelope = await waitWork(response.json()); } catch (error) {
    if (mutating) {
      hold = true;
      const uncertainItem = { method, path: url.pathname, canonicalQuery: safeQuery(url), status: response.status(), code: "REQUEST_UNCERTAIN", requestId: null, responseDataSha256: null };
      apiRequests.push(uncertainItem); if (!(method === "POST" && url.pathname === "/api/identity/bootstrap")) businessWrites.push(uncertainItem);
      const uncertain = new Error("REQUEST_UNCERTAIN"); uncertain.code = "REQUEST_UNCERTAIN"; throw uncertain;
    }
    throw error;
  }
  bounded();
  try {
    if (response.status() < 400) {
      check(envelope && Object.keys(envelope).sort().join("\0") === "data\0meta" && envelope.meta && Object.keys(envelope.meta).sort().join("\0") === "requestId" && typeof envelope.meta.requestId === "string", `${method} ${url.pathname} returned a malformed successful API envelope.`);
    } else {
      check(envelope && Object.keys(envelope).sort().join("\0") === "error" && envelope.error && typeof envelope.error.code === "string" && typeof envelope.error.message === "string" && typeof envelope.error.requestId === "string", `${method} ${url.pathname} returned a malformed API error envelope.`);
    }
  } catch (error) {
    if (mutating && (response.status() < 400 || response.status() >= 500)) {
      hold = true;
      const uncertainItem = { method, path: url.pathname, canonicalQuery: safeQuery(url), status: response.status(), code: "REQUEST_UNCERTAIN", requestId: null, responseDataSha256: hash(canonical(envelope?.data ?? null)) };
      apiRequests.push(uncertainItem); if (!(method === "POST" && url.pathname === "/api/identity/bootstrap")) businessWrites.push(uncertainItem);
      const uncertain = new Error("REQUEST_UNCERTAIN"); uncertain.code = "REQUEST_UNCERTAIN"; throw uncertain;
    }
    throw error;
  }
  const item = {
    method,
    path: url.pathname,
    canonicalQuery: safeQuery(url),
    status: response.status(),
    code: envelope?.error?.code ?? null,
    requestId: envelope?.meta?.requestId ?? envelope?.error?.requestId ?? null,
    responseDataSha256: hash(canonical(envelope?.data ?? null)),
  };
  apiRequests.push(item);
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method) && !(method === "POST" && url.pathname === "/api/identity/bootstrap")) businessWrites.push(item);
  if (mutating && response.status() >= 500) { hold = true; const uncertain = new Error("REQUEST_UNCERTAIN"); uncertain.code = "REQUEST_UNCERTAIN"; throw uncertain; }
  return { ...item, data: envelope?.data };
}
function safeQuery(url) {
  const entries = [...url.searchParams.entries()].map(([key, value]) => [
    key,
    key === "workspaceId" && value === WORKSPACE_ID ? value
      : key === "audienceId" && value === AUDIENCE_ID ? value
        : key === "kind" && ["organic", "paid", "both"].includes(value) ? value
          : "[redacted]",
  ]);
  entries.sort(([ka, va], [kb, vb]) => ka.localeCompare(kb) || va.localeCompare(vb));
  return new URLSearchParams(entries).toString();
}
function actualCanonicalQuery(url) {
  const entries = [...url.searchParams.entries()].sort(([ka, va], [kb, vb]) => ka.localeCompare(kb) || va.localeCompare(vb));
  return new URLSearchParams(entries).toString();
}
function safeErrorCode(text) {
  const match = /(?:net::)?(ERR_[A-Z_]+)/i.exec(String(text ?? ""));
  return match ? match[1].toUpperCase() : "REQUEST_FAILED";
}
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
function readCancellationKey(event, actualQuery) {
  const expectedPaths = new Set([
    `/api/planning/campaigns/${event.campaignId}`,
    "/api/planning/audiences",
    "/api/planning/objective",
    "/api/planning/angles",
  ]);
  if (!((event.phase === "initial-load" && event.pageEpoch === 1) || (event.phase === "refresh" && event.pageEpoch === 2)) || event.method !== "GET" || !expectedPaths.has(event.path)) return null;
  const params = new URLSearchParams(actualQuery);
  const pairs = [...params.entries()];
  if (pairs.some(([key]) => key === "cursor" || key === "pageSize")) return null;
  if (event.path === "/api/planning/angles") {
    if (pairs.length !== 2 || params.get("workspaceId") !== WORKSPACE_ID || params.get("audienceId") !== AUDIENCE_ID) return null;
    return `${event.path}?audienceId=${AUDIENCE_ID}&workspaceId=${WORKSPACE_ID}`;
  }
  if (pairs.length !== 1 || params.get("workspaceId") !== WORKSPACE_ID) return null;
  return `${event.path}?workspaceId=${WORKSPACE_ID}`;
}

async function attestDatabase() {
  const postgres = createRequire(APP_PACKAGE)("postgres");
  sql = postgres(DATABASE_URL, {
    max: 1, prepare: false, connect_timeout: 5, idle_timeout: 0, lifetime: 0,
    connection: { statement_timeout: 5_000, lock_timeout: 3_000 },
  });
  const [db] = await waitWork(sql`select d.oid::text as oid, pg_get_userbyid(d.datdba) as owner, current_user, session_user, current_schema() as schema, inet_server_addr()::text as address, inet_server_port() as port, current_setting('server_version_num') as version, pg_postmaster_start_time()::text as postmaster from pg_database d where d.datname=current_database()`);
  check(db?.oid === DATABASE_OID && db.owner === DATABASE_ROLE && db.current_user === DATABASE_ROLE && db.session_user === DATABASE_ROLE && db.schema === "public" && db.address === "172.17.0.2/32" && db.port === 5432 && db.version === "180006" && db.postmaster === POSTMASTER, "PostgreSQL target attestation failed.");
  const membership = await waitWork(sql`select w.id::text from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=${WORKSPACE_ID}::uuid and w.owner_user_id=${ACTOR_ID}::uuid and m.user_id=${ACTOR_ID}::uuid`);
  check(membership.length === 1, "Pinned actor must own and belong to the primary workspace.");
  record("fixed PostgreSQL target and ownership", { databaseOid: db.oid, member: true });
}

async function snapshot(campaignId) {
  bounded();
  const [angles, campaigns, angleJoins, accountJoins, briefs, receipts, recommendationReceipts, audit] = await waitWork(Promise.all([
    sql`select id::text,workspace_id::text,audience_id::text,name,description,normalized_name,provenance,version,request_id::text,created_by::text,created_at::text,updated_at::text,archived_at::text from planning_angles where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select id::text,workspace_id::text,version,state,current_step,audience_id::text,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,review_brief_id::text,created_by::text,created_at::text,updated_at::text,archived_at::text from planning_campaigns where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select workspace_id::text,campaign_id::text,angle_id::text,position from planning_campaign_angles where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,position,angle_id`,
    sql`select workspace_id::text,campaign_id::text,kind,account_id::text,source_version from planning_campaign_accounts where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,kind,account_id`,
    sql`select id::text,workspace_id::text,campaign_id::text,revision,source_campaign_version,schema_version,md5(snapshot::text) as snapshot_hash,created_by::text,created_at::text from planning_briefs where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,revision,id`,
    sql`select to_jsonb(r) as row_data from planning_idempotency r where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select id::text,workspace_id::text,request_key::text,input_hash,recommendation_id::text,source_version,campaign_id::text,created_at::text from planning_recommendation_receipts where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select id::text,workspace_id::text,actor_user_id::text,actor_kind,action,target_type,target_id,metadata::text as metadata_json,created_at::text from identity_audit_events where workspace_id=${WORKSPACE_ID}::uuid order by id`,
  ]));
  const families = {
    angles, campaigns, angleJoins, accountJoins, briefs,
    receipts: receipts.map((row) => row.row_data), recommendationReceipts,
    audit: audit.map(({ metadata_json, ...row }) => ({ ...row, metadata_sha256: hash(metadata_json) })),
  };
  const campaign = campaigns.find((row) => row.id === campaignId);
  const joins = angleJoins.filter((row) => row.campaign_id === campaignId).map((row) => ({ angleId: row.angle_id, position: row.position }));
  const target = {
    campaign: campaign && {
      id: campaign.id,
      version: campaign.version,
      state: campaign.state,
      current_step: campaign.current_step,
      audience_id: campaign.audience_id,
      channel: campaign.channel,
      format: campaign.format,
      pace: campaign.pace,
      spoken_captions: campaign.spoken_captions,
    },
    joins,
  };
  bounded();
  return {
    sha256: hash(canonical(families)),
    counts: Object.fromEntries(Object.entries(families).map(([name, rows]) => [name, rows.length])),
    campaign: target,
    families,
  };
}

function assertAppendOnlySetup(before, after, expectedCampaignId, orderedAngleIds) {
  const expectedAdds = { angles: 0, campaigns: 1, angleJoins: 5, accountJoins: 0, briefs: 0, receipts: 2, recommendationReceipts: 0, audit: 2 };
  for (const [family, oldRows] of Object.entries(before.families)) {
    const newRows = after.families[family];
    const keyOf = (row) => row.id ?? canonical(row);
    const oldKeys = new Set(oldRows.map(keyOf));
    const preserved = newRows.filter((row) => oldKeys.has(keyOf(row)));
    const additions = newRows.filter((row) => !oldKeys.has(keyOf(row)));
    check(canonical(preserved) === canonical(oldRows), `Setup modified or removed pre-existing ${family} rows.`);
    check(additions.length === expectedAdds[family], `Setup added an unexpected number of ${family} rows.`);
  }
  const targetJoins = after.families.angleJoins.filter((row) => row.campaign_id === expectedCampaignId).map((row) => row.angle_id);
  check(canonical(targetJoins) === canonical(orderedAngleIds), "Setup did not create exactly five ordered angle joins.");
  check(after.campaign.campaign?.id === expectedCampaignId && after.campaign.campaign.version === 2 && after.campaign.campaign.current_step === 5 && after.campaign.campaign.state === "draft", "Setup did not persist the fresh v2 Review draft.");
}

async function waitWork(promise) {
  const remaining = workDeadline - performance.now();
  if (remaining <= 0) { hold = true; throw new Error("WORK_DEADLINE"); }
  let timer;
  let result;
  try {
    result = await Promise.race([
      Promise.resolve(promise).then((value) => ({ settled: true, value })),
      new Promise((resolve) => { timer = setTimeout(() => resolve({ settled: false }), remaining); }),
    ]);
  } finally { if (timer) clearTimeout(timer); }
  if (!result.settled) { hold = true; throw new Error("WORK_DEADLINE"); }
  bounded();
  return result.value;
}
async function settleBootstrap(checks) {
  const statuses = await waitWork(Promise.all(checks));
  check(statuses.every((item) => item.status === 200 && item.finished === true), "Every observed page identity bootstrap must return 200 and finish transport successfully.");
  return statuses;
}
async function settleBrowserRequests(internals) {
  for (;;) {
    const count = browserDiagnostics.requests.length;
    await waitWork(Promise.all([...internals.values()].map((item) => item.settled)));
    await waitWork(new Promise((resolve) => setTimeout(resolve, 0)));
    if (browserDiagnostics.requests.length === count) return;
  }
}
async function classifyReadCancellations(internals) {
  await settleBrowserRequests(internals);
  const aborted = browserDiagnostics.requestFailures.filter((item) => item.errorCode === "ERR_ABORTED");
  const cancelledKeys = new Set();
  const matchedFailures = new Set();
  const replacementsUsed = new Set();
  const pairs = [];
  browserDiagnostics.matchedCancellations = pairs;
  for (const failed of aborted) {
    const event = browserDiagnostics.requests.find((item) => item.requestId === failed.requestId);
    const internal = internals.get(failed.requestId);
    const endpointKey = event && internal ? readCancellationKey(event, internal.actualQuery) : null;
    const key = endpointKey === null ? null : `${event.phase}:${event.pageEpoch}:${endpointKey}`;
    check(key !== null, "ERR_ABORTED request fell outside the exact initial-load or refresh read boundary.");
    check(!cancelledKeys.has(key), "More than one ERR_ABORTED occurred for the same phase, page epoch, and read key.");
    cancelledKeys.add(key);
    const replacements = browserDiagnostics.requests.filter((candidate) => {
      if (candidate.sequence <= event.sequence || candidate.phase !== event.phase || candidate.pageEpoch !== event.pageEpoch || candidate.method !== "GET") return false;
      const candidateInternal = internals.get(candidate.requestId);
      return candidateInternal && readCancellationKey(candidate, candidateInternal.actualQuery) === endpointKey;
    });
    check(replacements.length === 1, "Each initial-load cancellation must have one later same-page, same-scope GET replacement.");
    const replacement = replacements[0];
    check(!replacementsUsed.has(replacement.requestId), "A replacement browser request cannot be reused.");
    replacementsUsed.add(replacement.requestId);
    check(replacement.status === 200 && replacement.responseFinished === true, "A matching replacement GET must return 200 and finish transport successfully.");
    matchedFailures.add(failed.requestId);
    pairs.push({
      cancelledRequestId: event.requestId,
      cancelledSequence: event.sequence,
      replacementRequestId: replacement.requestId,
      replacementSequence: replacement.sequence,
      pageEpoch: event.pageEpoch,
      phase: event.phase,
      method: event.method,
      path: event.path,
      canonicalQuery: event.canonicalQuery,
      cancelledErrorCode: failed.errorCode,
      replacementStatus: replacement.status,
      replacementResponseFinished: replacement.responseFinished,
    });
    browserDiagnostics.matchedCancellations = [...pairs];
  }
  check(browserDiagnostics.requestFailures.every((item) => matchedFailures.has(item.requestId)), "An unmatched browser request failure occurred.");
  return pairs;
}

async function run() {
  workDeadline = fixtureStarted + WORK_MS;
  const expiresAt = loadGrant();
  grantDeadline = fixtureStarted + expiresAt - Date.now();
  absoluteDeadline = Math.min(fixtureStarted + WORK_MS + CLEANUP_MS, grantDeadline);
  workDeadline = Math.min(fixtureStarted + WORK_MS, absoluteDeadline - CLEANUP_MS);
  bounded();
  await attestDatabase();
  bounded();
  const { chromium } = createRequire(PLAYWRIGHT_PACKAGE)("playwright");
  browser = await waitWork(chromium.launch({
    executablePath: "/usr/bin/chromium", headless: true, timeout: requestTimeout(),
    env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"].filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]])),
    args: ["--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-sync", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  }));
  bounded();
  ownerContext = await waitWork(browser.newContext({ serviceWorkers: "block", acceptDownloads: false }));
  await waitWork(ownerContext.addCookies([{ name: "sl_user_flows_subject", value: "owner", url: ORIGIN, sameSite: "Lax" }]));
  let totalBootstrapPosts = 0;
  const initialBootstrap = await apiRequest(ownerContext, "POST", "/api/identity/bootstrap", { body: {} });
  totalBootstrapPosts += 1;
  check(initialBootstrap.status === 200, "Owner identity bootstrap did not return 200.");
  const me = await apiRequest(ownerContext, "GET", "/api/identity/me", { workspaceId: null });
  check(me.status === 200 && me.data?.actor?.id === ACTOR_ID && me.data?.selectedWorkspaceId === WORKSPACE_ID, "Running app identity differs from the pinned owner workspace.");
  const workspaces = await apiRequest(ownerContext, "GET", "/api/identity/workspaces?limit=100", { workspaceId: null });
  check(workspaces.status === 200 && workspaces.data?.items?.some((row) => row.id === WORKSPACE_ID && row.role === "owner"), "Running app does not report owner access to the pinned workspace.");

  const firstPage = await apiRequest(ownerContext, "GET", `/api/planning/angles?audienceId=${encodeURIComponent(AUDIENCE_ID)}`);
  check(firstPage.status === 200 && Array.isArray(firstPage.data?.items) && firstPage.data.items.length === 25 && typeof firstPage.data.nextCursor === "string" && firstPage.data.nextCursor.length > 0, "Angle page one did not match the source default-25 pagination contract.");
  const expectedCursor = firstPage.data.nextCursor;
  const pageTwoRoute = `/api/planning/angles?audienceId=${encodeURIComponent(AUDIENCE_ID)}&cursor=${encodeURIComponent(expectedCursor)}`;
  const secondPage = await apiRequest(ownerContext, "GET", pageTwoRoute);
  check(secondPage.status === 200 && Array.isArray(secondPage.data?.items) && secondPage.data.items.length > 0, "Angle page two did not return older rows.");
  const firstPageIds = firstPage.data.items.map((item) => item.id);
  check(new Set(firstPageIds).size === firstPageIds.length && secondPage.data.items.every((item) => !firstPageIds.includes(item.id)), "Angle pages overlap or contain duplicate IDs.");
  const olderEligible = secondPage.data.items.filter((item) => item.audienceId === AUDIENCE_ID && item.active === true && typeof item.description === "string" && item.description.trim().length > 0);
  check(olderEligible.length >= 5, "Page two contains fewer than five eligible existing angles; no setup writes were sent.");
  const selectedOlderAngles = olderEligible.slice(0, 5);
  const selectedOlderIds = selectedOlderAngles.map((item) => item.id);
  check(new Set(selectedOlderIds).size === 5 && selectedOlderIds.every((id) => !firstPageIds.includes(id)), "Five unique older selections could not be established.");
  const beforeSetup = await snapshot(null);

  const createKey = randomUUID();
  const createCampaign = await apiRequest(ownerContext, "POST", "/api/planning/campaigns", {
    body: { audienceId: AUDIENCE_ID }, key: createKey,
  });
  check(createCampaign.status === 200 && UUID_RE.test(createCampaign.data?.id ?? "") && createCampaign.data.state === "draft" && createCampaign.data.version === 1 && createCampaign.data.currentStep === 1 && createCampaign.data.audienceId === AUDIENCE_ID, "Authorized campaign creation did not produce a version-1 step-1 draft.");
  campaignId = createCampaign.data.id;
  const patchBody = {
    expectedVersion: 1,
    audienceId: AUDIENCE_ID,
    objectiveText: "Build an organic campaign for the selected audience.",
    angleIds: selectedOlderIds,
    accountRefs: [],
    channel: "organic",
    format: "mix",
    pace: "daily",
    spokenCaptions: true,
    currentStep: 5,
  };
  const patchKey = randomUUID();
  const patchCampaign = await apiRequest(ownerContext, "PATCH", `/api/planning/campaigns/${encodeURIComponent(campaignId)}`, {
    body: patchBody, key: patchKey,
  });
  check(patchCampaign.status === 200 && patchCampaign.data?.id === campaignId && patchCampaign.data.version === 2 && patchCampaign.data.currentStep === 5 && patchCampaign.data.state === "draft", "Authorized Review setup patch did not produce version 2.");
  check(businessWrites.length === 2 && businessWrites[0].method === "POST" && businessWrites[0].path === "/api/planning/campaigns" && businessWrites[1].method === "PATCH" && businessWrites[1].path === `/api/planning/campaigns/${campaignId}` && businessWrites.every((item) => item.status === 200), "Pre-baseline setup did not perform exactly the authorized POST and PATCH.");
  const campaignPath = `/api/planning/campaigns/${encodeURIComponent(campaignId)}`;
  const setupReadback = await apiRequest(ownerContext, "GET", campaignPath);
  check(setupReadback.status === 200 && setupReadback.data?.id === campaignId && setupReadback.data.version === 2 && setupReadback.data.currentStep === 5 && setupReadback.data.audienceId === AUDIENCE_ID && setupReadback.data.objectiveText === patchBody.objectiveText && canonical(setupReadback.data.angleIds) === canonical(selectedOlderIds) && setupReadback.data.accountRefs?.length === 0, "Persisted setup draft did not preserve the Review step and exact five older selected IDs in order.");
  check(businessWrites.length === 2, "An unauthorized setup business write occurred.");
  const before = await snapshot(campaignId);
  assertAppendOnlySetup(beforeSetup, before, campaignId, selectedOlderIds);
  const addedReceipts = before.families.receipts.filter((row) => !beforeSetup.families.receipts.some((old) => old.id === row.id));
  const addedAudits = before.families.audit.filter((row) => !beforeSetup.families.audit.some((old) => old.id === row.id));
  check(addedReceipts.length === 2 && addedReceipts.some((row) => row.workspace_id === WORKSPACE_ID && row.actor_id === ACTOR_ID && row.operation === "campaign.create" && row.key === createKey) && addedReceipts.some((row) => row.workspace_id === WORKSPACE_ID && row.actor_id === ACTOR_ID && row.operation === `campaign.${campaignId}.patch` && row.key === patchKey), "Setup receipts do not match the exact owner, workspace, operations, and two request keys.");
  check(addedAudits.length === 2 && addedAudits.some((row) => row.workspace_id === WORKSPACE_ID && row.actor_user_id === ACTOR_ID && row.actor_kind === "user" && row.action === "planning.campaign.created" && row.target_type === "campaign" && row.target_id === campaignId) && addedAudits.some((row) => row.workspace_id === WORKSPACE_ID && row.actor_user_id === ACTOR_ID && row.actor_kind === "user" && row.action === "planning.campaign.updated" && row.target_type === "campaign" && row.target_id === campaignId), "Setup audits do not match the exact owner, workspace, actions, kinds, and campaign target.");
  record("exact setup row deltas", {
    beforeCounts: beforeSetup.counts,
    afterSetupCounts: before.counts,
    addedRows: { campaigns: 1, angleJoins: 5, receipts: 2, audit: 2 },
    idempotencyKeys: { create: createKey, patch: patchKey },
    receiptOperations: addedReceipts.map((row) => row.operation),
    auditActions: addedAudits.map((row) => row.action),
    persistedCampaign: { id: campaignId, version: 2, currentStep: 5, state: "draft", audienceId: AUDIENCE_ID, objectiveText: patchBody.objectiveText },
    orderedAngleIds: selectedOlderIds,
  });

  const bootstrapChecks = [];
  const bootstrapRouteEvidence = [];
  const bootstrapPostsBeforePage = totalBootstrapPosts;
  let requestSequence = 0;
  let pageEpoch = 0;
  let pagePhase = "initial-load";
  let pageBootstrapRouteCount = 0;
  const requestByObject = new WeakMap();
  const requestInternals = new Map();
  const page = await waitWork(ownerContext.newPage());
  await waitWork(ownerContext.route("**/*", async (route) => {
    try { bounded(); } catch { await route.abort("timedout"); return; }
    const url = new URL(route.request().url());
    const method = route.request().method().toUpperCase();
    if (url.origin !== ORIGIN) {
      browserDiagnostics.externalRequests.push({ requestId: `route-${browserDiagnostics.externalRequests.length + 1}`, origin: "[redacted-origin]", path: "[redacted-path]" });
      await route.abort();
      return;
    }
    if (["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      if (method === "POST" && url.pathname === "/api/identity/bootstrap") {
        pageBootstrapRouteCount += 1;
        const headers = await waitWork(route.request().allHeaders());
        let body = null;
        try { body = JSON.parse(route.request().postData() ?? ""); } catch { /* rejected below */ }
        let mainFrame = false;
        try { mainFrame = route.request().frame() === page.mainFrame(); } catch { /* rejected below */ }
        const allowedBootstrap = (pagePhase === "initial-load" || pagePhase === "refresh") && pageBootstrapRouteCount <= 2 && bootstrapPostsBeforePage + pageBootstrapRouteCount <= 3 && url.search === "" && headers.origin === ORIGIN && headers.referer === `${ORIGIN}/strategy/campaign/${campaignId}` && (headers["content-type"] ?? "").startsWith("application/json") && body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 0 && mainFrame;
        bootstrapRouteEvidence.push({ phase: pagePhase, pageBootstrapOrdinal: pageBootstrapRouteCount, sameOrigin: true, noQuery: url.search === "", originHeader: headers.origin === ORIGIN, campaignReferer: headers.referer === `${ORIGIN}/strategy/campaign/${campaignId}`, emptyJsonBody: Boolean(body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length === 0), mainFrame });
        if (!allowedBootstrap) {
          browserDiagnostics.forbiddenWrites.push({ method, path: url.pathname, reason: "bootstrap_limit" });
          await route.abort("blockedbyclient");
          return;
        }
      } else {
        browserDiagnostics.forbiddenWrites.push({ method, path: url.pathname, phase: pagePhase });
        await route.abort("blockedbyclient");
        return;
      }
    }
    try { bounded(); await route.continue(); } catch { await route.abort("timedout"); }
  }));
  function recordFailedRequest(request, code) {
    const event = requestByObject.get(request);
    const internal = event && requestInternals.get(event.requestId);
    if (!event || !internal || internal.failureRecorded) return;
    internal.failureRecorded = true;
    browserDiagnostics.requestFailures.push({ requestId: event.requestId, sequence: event.sequence, pageEpoch: event.pageEpoch, phase: event.phase, method: event.method, path: event.path, canonicalQuery: event.canonicalQuery, errorCode: code });
    internal.resolveSettled();
  }
  page.on("pageerror", (error) => browserDiagnostics.pageErrors.push(safePageError(error)));
  page.on("console", (message) => { if (message.type() === "error") browserDiagnostics.consoleErrors.push(safePageError({ message: message.text() })); });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.isNavigationRequest()) {
      try { if (request.frame() === page.mainFrame()) pageEpoch += 1; } catch { /* preserve the current phase/epoch evidence */ }
    }
    const sequence = ++requestSequence;
    const requestId = `angle-page-request-${String(sequence).padStart(4, "0")}`;
    const sameOrigin = url.origin === ORIGIN;
    const event = {
      requestId,
      sequence,
      pageEpoch,
      phase: pagePhase,
      method: request.method().toUpperCase(),
      path: sameOrigin ? url.pathname : "[redacted-path]",
      canonicalQuery: sameOrigin ? safeQuery(url) : "[redacted-query]",
      campaignId,
      status: null,
      responseFinished: null,
    };
    let resolveSettled;
    const settled = new Promise((resolve) => { resolveSettled = resolve; });
    browserDiagnostics.requests.push(event);
    requestByObject.set(request, event);
    requestInternals.set(requestId, { actualQuery: sameOrigin ? actualCanonicalQuery(url) : "", settled, resolveSettled, failureRecorded: false, finishPromise: null });
    if (sameOrigin && request.method().toUpperCase() === "POST" && url.pathname === "/api/identity/bootstrap") {
      totalBootstrapPosts += 1;
      bootstrapChecks.push(request.response().then(async (response) => ({ status: response?.status() ?? null, finished: response ? (await response.finished()) === null : false })).catch(() => ({ status: null, finished: false })));
    }
    if (sameOrigin && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method().toUpperCase()) && url.pathname !== "/api/identity/bootstrap") {
      browserDiagnostics.forbiddenWrites.push({ method: request.method().toUpperCase(), path: url.pathname, phase: pagePhase });
    }
  });
  page.on("requestfailed", (request) => recordFailedRequest(request, safeErrorCode(request.failure()?.errorText)));
  page.on("response", (response) => {
    const url = new URL(response.url());
    const requestEvent = requestByObject.get(response.request());
    const internal = requestEvent && requestInternals.get(requestEvent.requestId);
    if (requestEvent && internal) {
      requestEvent.status = response.status();
      internal.finishPromise = response.finished().then((error) => {
        requestEvent.responseFinished = error === null;
        if (error) recordFailedRequest(response.request(), safeErrorCode(error));
        else internal.resolveSettled();
        return error;
      }).catch((error) => {
        requestEvent.responseFinished = false;
        recordFailedRequest(response.request(), safeErrorCode(error));
        return error;
      });
    }
    if (url.origin === ORIGIN && response.status() >= 400) browserDiagnostics.apiFailures.push({
      requestId: requestEvent?.requestId ?? null,
      sequence: requestEvent?.sequence ?? null,
      pageEpoch: requestEvent?.pageEpoch ?? null,
      phase: requestEvent?.phase ?? pagePhase,
      method: response.request().method().toUpperCase(),
      path: url.pathname,
      canonicalQuery: requestEvent?.canonicalQuery ?? safeQuery(url),
      status: response.status(),
    });
  });

  const firstPageResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.origin === ORIGIN && response.request().method() === "GET" && url.pathname === "/api/planning/angles" && url.searchParams.get("audienceId") === AUDIENCE_ID && url.searchParams.get("workspaceId") === WORKSPACE_ID && !url.searchParams.has("cursor") && !url.searchParams.has("pageSize");
  }, { timeout: requestTimeout() });
  await waitWork(page.goto(`${ORIGIN}/strategy/campaign/${encodeURIComponent(campaignId)}`, { waitUntil: "domcontentloaded", timeout: requestTimeout() }));
  await waitWork(page.getByRole("heading", { name: "Review your draft", exact: true }).waitFor({ state: "visible", timeout: requestTimeout() }));
  const firstPageResponse = await waitWork(firstPageResponsePromise);
  check(firstPageResponse.status() === 200, "Campaign UI initial angles page did not return 200.");
  const uiFirstEnvelope = await waitWork(firstPageResponse.json());
  const uiFirstPage = uiFirstEnvelope?.data;
  check(Array.isArray(uiFirstPage?.items) && uiFirstPage.items.length === 25 && typeof uiFirstPage.nextCursor === "string" && uiFirstPage.nextCursor.length > 0, "Campaign UI did not render source-default page 1 with an opaque next cursor.");
  check(canonical(uiFirstPage.items) === canonical(firstPage.data.items), "UI first-page DTOs differ from the owner-scoped setup read.");
  await waitWork(page.getByRole("button", { name: "Load more angle details", exact: true }).waitFor({ state: "visible", timeout: requestTimeout() }));
  check(await page.locator("label.checkbox-row").count() === 0, "Review must not expose the editable angle-selection controls.");
  check(await page.getByRole("button", { name: "Load more angle details", exact: true }).count() === 1, "Review must expose exactly one Load more angle details button.");
  const selectedSummary = page.locator("ul.angle-summary-list > li");
  const expectedPlaceholders = selectedOlderIds.map((_, index) => `Selected angle ${index + 1} (Not loaded yet)`);
  await waitWork(page.getByText(expectedPlaceholders[0], { exact: true }).waitFor({ state: "visible", timeout: requestTimeout() }));
  const renderedInitialSummary = await selectedSummary.allTextContents();
  check(canonical(renderedInitialSummary.map((value) => value.trim())) === canonical(expectedPlaceholders), "Review must show all five ordered unresolved selected-angle placeholders after page one loads.");
  check(renderedInitialSummary.every((value) => !value.includes("Not set")), "A selected angle preview collapsed to Not set.");
  for (const selected of selectedOlderAngles) {
    check(!firstPageIds.includes(selected.id), "An older selected ID unexpectedly appears on page 1.");
  }

  await settleBrowserRequests(requestInternals);
  const initialPairs = await classifyReadCancellations(requestInternals);
  check(browserDiagnostics.apiFailures.length === 0 && browserDiagnostics.pageErrors.length === 0 && browserDiagnostics.consoleErrors.length === 0 && browserDiagnostics.externalRequests.length === 0 && browserDiagnostics.forbiddenWrites.length === 0, "Initial Review page emitted an API error, page error, console error, external request, or forbidden write.");
  check(totalBootstrapPosts <= 3, "Identity bootstrap exceeded the bounded initial-load and refresh allowance.");
  const initialBootstrapResults = await settleBootstrap(bootstrapChecks);
  check(bootstrapRouteEvidence.length === pageBootstrapRouteCount && pageBootstrapRouteCount <= 2, "Browser bootstrap route evidence is incomplete or exceeds the initial-load/refresh allowance.");
  record("qualified initial identity bootstrap", { routes: bootstrapRouteEvidence, results: initialBootstrapResults });
  const baselineCampaign = await apiRequest(ownerContext, "GET", campaignPath);
  check(baselineCampaign.status === 200 && baselineCampaign.data.version === 2 && baselineCampaign.data.currentStep === 5 && baselineCampaign.data.objectiveText === patchBody.objectiveText && canonical(baselineCampaign.data.angleIds) === canonical(selectedOlderIds), "Read-only browser baseline campaign detail differs from the Review setup.");
  check(before.campaign.campaign?.version === 2 && before.campaign.campaign.current_step === 5 && canonical(before.campaign.joins.map((item) => item.angleId)) === canonical(selectedOlderIds), "Native baseline does not contain the step-5 version-2 draft and exact ordered older joins.");

  // No cancellation allowance applies during the single explicit detail-page click.
  pagePhase = "load-more-details";
  const loadMore = page.getByRole("button", { name: "Load more angle details", exact: true });
  const pageTwoResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.origin === ORIGIN && response.request().method() === "GET" && url.pathname === "/api/planning/angles" && url.searchParams.get("audienceId") === AUDIENCE_ID && url.searchParams.get("workspaceId") === WORKSPACE_ID && url.searchParams.get("cursor") === uiFirstPage.nextCursor && !url.searchParams.has("pageSize");
  }, { timeout: requestTimeout() });
  await waitWork(loadMore.click({ timeout: requestTimeout() }));
  const pageTwoResponse = await waitWork(pageTwoResponsePromise);
  check(pageTwoResponse.status() === 200, "Load more angles did not return a successful page-two GET.");
  const actualPageTwoUrl = new URL(pageTwoResponse.request().url());
  const actualPageTwoCursor = actualPageTwoUrl.searchParams.get("cursor");
  check(actualPageTwoCursor === uiFirstPage.nextCursor, "Load more angles did not send the exact opaque cursor from the browser's first-page response.");
  const uiSecondEnvelope = await waitWork(pageTwoResponse.json());
  const uiSecondPage = uiSecondEnvelope?.data;
  check(Array.isArray(uiSecondPage?.items) && canonical(uiSecondPage.items) === canonical(secondPage.data.items), "UI page-two DTOs differ from the pre-setup owner API page.");
  const expectedLoadedDetails = selectedOlderAngles.map((angle) => `${angle.name}: ${angle.description}`);
  await waitWork(page.getByText(expectedLoadedDetails[0], { exact: true }).waitFor({ state: "visible", timeout: requestTimeout() }));
  const loadedSummary = await selectedSummary.allTextContents();
  check(canonical(loadedSummary.map((value) => value.trim())) === canonical(expectedLoadedDetails), "Loaded Review previews differ from the selected angle names/descriptions or persisted selection order.");
  check(new Set(loadedSummary).size === 5 && await selectedSummary.count() === 5, "Loaded Review preview contains duplicate or missing selected entries.");
  check(browserDiagnostics.forbiddenWrites.length === 0 && businessWrites.length === 2, "Loading angle details caused a business write beyond the declared setup pair.");
  check(browserDiagnostics.apiFailures.length === 0 && browserDiagnostics.pageErrors.length === 0 && browserDiagnostics.consoleErrors.length === 0 && browserDiagnostics.externalRequests.length === 0, "Loading angle details emitted an API error, page error, console error, or external request.");
  await settleBrowserRequests(requestInternals);
  check(browserDiagnostics.requestFailures.every((item) => item.phase === "initial-load"), "The Load more detail phase may not contain an aborted or failed request.");
  const cursorRequests = () => browserDiagnostics.requests.filter((item) => item.path === "/api/planning/angles" && new URLSearchParams(requestInternals.get(item.requestId)?.actualQuery ?? "").has("cursor"));
  check(cursorRequests().length === 1, "The explicit Load more click must produce exactly one cursor GET and no automatic pagination.");
  check(totalBootstrapPosts <= 3, "Identity bootstrap exceeded the bounded initial-load and refresh allowance.");
  await settleBootstrap(bootstrapChecks);
  const afterLoad = await snapshot(campaignId);
  check(afterLoad.sha256 === before.sha256, "Read-only detail loading changed the full planning-family snapshot.");

  pagePhase = "refresh";
  const refreshPageResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.origin === ORIGIN && response.request().method() === "GET" && url.pathname === "/api/planning/angles" && url.searchParams.get("audienceId") === AUDIENCE_ID && url.searchParams.get("workspaceId") === WORKSPACE_ID && !url.searchParams.has("cursor") && !url.searchParams.has("pageSize");
  }, { timeout: requestTimeout() });
  await waitWork(page.reload({ waitUntil: "domcontentloaded", timeout: requestTimeout() }));
  await waitWork(page.getByRole("heading", { name: "Review your draft", exact: true }).waitFor({ state: "visible", timeout: requestTimeout() }));
  const refreshPageResponse = await waitWork(refreshPageResponsePromise);
  check(refreshPageResponse.status() === 200, "Review refresh page-one angle GET did not return 200.");
  await waitWork(page.getByText(expectedPlaceholders[0], { exact: true }).waitFor({ state: "visible", timeout: requestTimeout() }));
  const renderedRefreshedSummary = await selectedSummary.allTextContents();
  check(canonical(renderedRefreshedSummary.map((value) => value.trim())) === canonical(expectedPlaceholders), "Refresh did not retain five ordered persisted selections as explicit page-one unresolved placeholders.");
  check(cursorRequests().length === 1, "Refresh must not issue another cursor GET.");
  check(totalBootstrapPosts <= 3, "Identity bootstrap exceeded the bounded initial-load and refresh allowance.");
  const allBootstrapResults = await settleBootstrap(bootstrapChecks);
  await settleBrowserRequests(requestInternals);
  check(bootstrapRouteEvidence.length === pageBootstrapRouteCount && pageBootstrapRouteCount <= 2 && totalBootstrapPosts <= 3, "Initial-load and refresh bootstrap evidence exceeded its exact bounded allowance.");
  record("qualified initial and refresh identity bootstrap", { routes: bootstrapRouteEvidence, results: allBootstrapResults });
  const afterRefresh = await snapshot(campaignId);
  const afterCampaign = await apiRequest(ownerContext, "GET", campaignPath);
  await settleBrowserRequests(requestInternals);
  await settleBootstrap(bootstrapChecks);
  const finalPairs = await classifyReadCancellations(requestInternals);
  check(cursorRequests().length === 1, "Final drained browser evidence must contain exactly one cursor GET across Load more and refresh.");
  check(browserDiagnostics.apiFailures.length === 0 && browserDiagnostics.pageErrors.length === 0 && browserDiagnostics.consoleErrors.length === 0 && browserDiagnostics.externalRequests.length === 0 && browserDiagnostics.forbiddenWrites.length === 0, "Final drained refresh evidence includes an API failure, page error, console error, external request, or forbidden write.");
  const finalCancelledIds = new Set(finalPairs.map((pair) => pair.cancelledRequestId));
  check(initialPairs.every((pair) => finalCancelledIds.has(pair.cancelledRequestId)), "An initial-load cancellation pair disappeared from final readback.");
  check(afterCampaign.status === 200 && afterCampaign.data.version === 2 && afterCampaign.data.currentStep === 5 && afterCampaign.data.objectiveText === patchBody.objectiveText && canonical(afterCampaign.data.angleIds) === canonical(selectedOlderIds), "Read-only refresh changed persisted Review draft state or ordered IDs.");
  check(before.sha256 === afterLoad.sha256 && before.sha256 === afterRefresh.sha256, "Read-only detail loading or refresh changed angles, campaigns, joins, receipts, briefs, or audit metadata.");
  check(browserDiagnostics.requestFailures.length === finalPairs.length, "A failed request occurred outside a qualified initial-load or refresh cancellation.");
  check(browserDiagnostics.forbiddenWrites.length === 0 && browserDiagnostics.consoleErrors.length === 0 && businessWrites.length === 2, "Read-only Review preview exceeded setup writes or emitted a console error.");
  record("step-five Review preview and ordered older-angle details", {
    firstPageCount: uiFirstPage.items.length,
    secondPageCount: uiSecondPage.items.length,
    selectedOlderIds,
    selectedAngleNames: selectedOlderAngles.map((angle) => angle.name),
    selectedAnglePreviews: expectedLoadedDetails,
    cursorSha256: hash(uiFirstPage.nextCursor),
    sentCursorSha256: hash(actualPageTwoCursor),
    sentCursorMatchesOpaqueNextCursor: actualPageTwoCursor === uiFirstPage.nextCursor,
    browserPageTwoStatus: pageTwoResponse.status(),
    businessWrites: businessWrites.map(({ method, path }) => ({ method, path })),
  });
  record("read-only metadata equality after Review detail load and refresh", { sha256: before.sha256, counts: before.counts, campaignVersion: afterRefresh.campaign.campaign?.version, currentStep: afterRefresh.campaign.campaign?.current_step, orderedAngleIds: afterRefresh.campaign.joins.map((item) => item.angleId) });
  const publicSnapshot = ({ sha256, counts, campaign }) => ({ sha256, counts, campaign });
  return { beforeSetup: publicSnapshot(beforeSetup), before: publicSnapshot(before), afterLoad: publicSnapshot(afterLoad), afterRefresh: publicSnapshot(afterRefresh) };
}

async function cleanup() {
  cleanupStarted = true;
  cleanupDeadline = Math.min(cleanupDeadline ?? Infinity, absoluteDeadline ?? Infinity, grantDeadline ?? Infinity, performance.now() + CLEANUP_MS);
  resourceCleanupDeadline = cleanupDeadline - REPORT_RESERVE_MS;
  const results = {};
  for (const [name, resource] of [["ownerContext", ownerContext], ["browser", browser]]) {
    if (!resource) { results[name] = true; continue; }
    const remaining = resourceCleanupDeadline - performance.now();
    if (remaining <= 0) { results[name] = false; hold = true; continue; }
    let timer;
    try {
      await Promise.race([resource.close(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("deadline")), remaining); })]);
      results[name] = true;
    } catch { results[name] = false; hold = true; }
    finally { if (timer) clearTimeout(timer); }
  }
  if (sql) {
    try {
      const remaining = resourceCleanupDeadline - performance.now();
      if (remaining <= 0) throw new Error("deadline");
      await sql.end({ timeout: Math.max(1, Math.floor(remaining / 1000)) });
      results.postgres = true;
    } catch { results.postgres = false; hold = true; }
  } else results.postgres = true;
  return results;
}

function writeReport(result) {
  if (!authorityValidated || !grant?.outputDir) throw new Error("REPORT_AUTHORITY: no validated report directory was granted.");
  if (performance.now() >= cleanupDeadline) {
    hold = true;
    result.status = "hold";
    result.failure ??= { code: "REPORT_DEADLINE", message: "The shared cleanup/report deadline was exceeded." };
  }
  const directoryStat = fs.lstatSync(grant.outputDir);
  assert.ok(directoryStat.isDirectory() && !directoryStat.isSymbolicLink() && fs.realpathSync(grant.outputDir) === grant.outputDir && directoryStat.uid === process.getuid() && (directoryStat.mode & 0o777) === 0o700, "Evidence directory is not private and physical.");
  const target = path.join(grant.outputDir, `angle-review-preview-journey-${runId}.json`);
  const fd = fs.openSync(target, "wx", 0o600);
  try { fs.writeFileSync(fd, `${JSON.stringify(result, null, 2)}\n`, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  if (performance.now() >= cleanupDeadline) {
    hold = true;
    result.status = "hold";
    result.failure ??= { code: "REPORT_DEADLINE", message: "The shared cleanup/report deadline was exceeded." };
    const holdFd = fs.openSync(target, "w", 0o600);
    try { fs.writeFileSync(holdFd, `${JSON.stringify(result, null, 2)}\n`, "utf8"); fs.fsyncSync(holdFd); } finally { fs.closeSync(holdFd); }
  }
  const reportStat = fs.lstatSync(target);
  assert.ok(reportStat.isFile() && !reportStat.isSymbolicLink() && reportStat.uid === process.getuid() && (reportStat.mode & 0o777) === 0o600, "Report file permissions are unsafe.");
  return target;
}

async function main() {
  const startedAt = new Date().toISOString();
  let failure = null;
  let evidence = null;
  try { evidence = await run(); }
  catch (cause) {
    failure = {
      code: typeof cause?.code === "string" ? cause.code : cause?.message === "WORK_DEADLINE" ? "WORK_DEADLINE" : "FIXTURE_FAILURE",
      message: String(cause?.message ?? "Angle Review preview journey failed.").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 180),
    };
    if (failure.code === "WORK_DEADLINE") hold = true;
  }
  const cleanupResult = await cleanup();
  if (performance.now() >= cleanupDeadline) hold = true;
  const diagnostics = {
    ...browserDiagnostics,
    counts: {
      requests: browserDiagnostics.requests.length,
      requestFailures: browserDiagnostics.requestFailures.length,
      rawCancelledRequests: browserDiagnostics.requestFailures.filter((item) => item.errorCode === "ERR_ABORTED").length,
      matchedCancellations: browserDiagnostics.matchedCancellations.length,
      apiFailures: browserDiagnostics.apiFailures.length,
      pageErrors: browserDiagnostics.pageErrors.length,
      consoleErrors: browserDiagnostics.consoleErrors.length,
      externalRequests: browserDiagnostics.externalRequests.length,
      forbiddenWrites: browserDiagnostics.forbiddenWrites.length,
      totalBusinessWrites: businessWrites.length,
      bootstrapPosts: apiRequests.filter((item) => item.method === "POST" && item.path === "/api/identity/bootstrap").length + browserDiagnostics.requests.filter((item) => item.method === "POST" && item.path === "/api/identity/bootstrap").length,
    },
  };
  const status = hold || Object.values(cleanupResult).some((ok) => !ok) ? "hold" : failure ? "failed" : "pass";
  const result = {
    schema: "slowlane-angle-review-preview-native-result/v1",
    runId,
    grantSha256,
    fixtureCommit: grant?.fixtureCommit ?? null,
    fixtureSha256: grant?.fixtureSha256 ?? null,
    applicationHarnessCommit: grant?.applicationHarnessCommit ?? null,
    productionCommit: grant?.productionCommit ?? null,
    workspaceId: WORKSPACE_ID,
    actorId: ACTOR_ID,
    audienceId: AUDIENCE_ID,
    campaignId,
    startedAt,
    finishedAt: new Date().toISOString(),
    status,
    cases,
    apiRequests,
    businessWrites,
    browserDiagnostics: diagnostics,
    evidence,
    cleanup: cleanupResult,
    failure,
  };
  try {
    const report = writeReport(result);
    process.stdout.write(`${JSON.stringify({ report, status: result.status, caseCount: cases.length })}\n`);
  } catch (error) {
    const reportFailure = { code: "REPORT_UNCERTAIN", message: String(error?.message ?? "Private report write failed.").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b(cookie|token|secret|authorization|password|credential|key)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 160) };
    process.stdout.write(`${JSON.stringify({ report: null, status: "hold", failure, reportFailure })}\n`);
    process.exitCode = 1;
    return;
  }
  if (result.status !== "pass") process.exitCode = 1;
}

if (process.argv.includes("--check")) process.stdout.write("angle review preview native fixture syntax is available\n");
else await main();
