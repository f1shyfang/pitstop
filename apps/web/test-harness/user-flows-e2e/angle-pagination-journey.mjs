import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

// Native, bounded proof for the campaign angle Load more control. The only
// business writes are one real campaign POST and one step-1 PATCH, completed
// before the read-only browser baseline. No provider or secret data is read.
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
  externalRequests: [],
  forbiddenWrites: [],
  matchedCancellations: [],
};
let grant;
let grantSha256;
let sql;
let browser;
let ownerContext;
let workDeadline;
let cleanupDeadline;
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
  if (!cleanupStarted && workDeadline && now >= workDeadline) throw new Error("WORK_DEADLINE");
  if (cleanupStarted && cleanupDeadline && now >= cleanupDeadline) throw new Error("SHARED_CLEANUP_DEADLINE");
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
  const grantPath = process.env.SLOWLANE_ANGLE_PAGINATION_GRANT;
  check(typeof grantPath === "string" && path.isAbsolute(grantPath), "SLOWLANE_ANGLE_PAGINATION_GRANT must name a private absolute grant file.");
  privateFile(grantPath, 0o600);
  const raw = fs.readFileSync(grantPath, "utf8");
  grantSha256 = hash(raw);
  grant = JSON.parse(raw);
  const keys = ["schema", "fixtureCommit", "fixtureSha256", "applicationHarnessCommit", "productionCommit", "outputDir", "expiresAt"];
  check(Object.keys(grant).sort().join("\0") === keys.sort().join("\0"), "Grant has an unexpected contract shape.");
  check(grant.schema === "slowlane-angle-pagination-authority/v1", "Grant schema is not recognized.");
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
  const consumed = path.join(grant.outputDir, `angle-pagination-grant-${grantSha256.slice(0, 20)}.consumed`);
  const fd = fs.openSync(consumed, "wx", 0o600);
  try { fs.writeFileSync(fd, `${new Date().toISOString()}\n`, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  privateFile(consumed, 0o600);
  return expires;
}

async function apiRequest(context, method, route, { workspaceId = WORKSPACE_ID, body, key } = {}) {
  bounded();
  const url = fixedUrl(route);
  if (workspaceId) url.searchParams.set("workspaceId", workspaceId);
  const headers = { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin", Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (key) headers["Idempotency-Key"] = key;
  const response = await context.request.fetch(url.toString(), {
    method,
    headers,
    ...(body === undefined ? {} : { data: body }),
    timeout: REQUEST_MS,
    maxRedirects: 0,
    failOnStatusCode: false,
  });
  bounded();
  let envelope = null;
  try { envelope = await response.json(); } catch { /* retain status evidence */ }
  bounded();
  const item = {
    method,
    path: url.pathname,
    canonicalQuery: safeQuery(url),
    status: response.status(),
    code: envelope?.error?.code ?? null,
  };
  apiRequests.push(item);
  if (["POST", "PATCH", "PUT", "DELETE"].includes(method) && !(method === "POST" && url.pathname === "/api/identity/bootstrap")) businessWrites.push(item);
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
function readCancellationKey(event, actualQuery, initialPhase) {
  const expectedPaths = new Set([
    `/api/planning/campaigns/${event.campaignId}`,
    "/api/planning/audiences",
    "/api/planning/objective",
    "/api/planning/angles",
  ]);
  if (event.phase !== initialPhase || event.pageEpoch !== 1 || event.method !== "GET" || !expectedPaths.has(event.path)) return null;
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
  const [db] = await sql`select d.oid::text as oid, pg_get_userbyid(d.datdba) as owner, current_user, session_user, current_schema() as schema, inet_server_addr()::text as address, inet_server_port() as port, current_setting('server_version_num') as version, pg_postmaster_start_time()::text as postmaster from pg_database d where d.datname=current_database()`;
  check(db?.oid === DATABASE_OID && db.owner === DATABASE_ROLE && db.current_user === DATABASE_ROLE && db.session_user === DATABASE_ROLE && db.schema === "public" && db.address === "172.17.0.2/32" && db.port === 5432 && db.version === "180006" && db.postmaster === POSTMASTER, "PostgreSQL target attestation failed.");
  const membership = await sql`select w.id::text from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=${WORKSPACE_ID}::uuid and w.owner_user_id=${ACTOR_ID}::uuid and m.user_id=${ACTOR_ID}::uuid`;
  check(membership.length === 1, "Pinned actor must own and belong to the primary workspace.");
  record("fixed PostgreSQL target and ownership", { databaseOid: db.oid, member: true });
}

async function snapshot(campaignId) {
  bounded();
  const [angles, campaigns, angleJoins, accountJoins, briefs, receipts, recommendationReceipts, audit] = await Promise.all([
    sql`select id::text,workspace_id::text,audience_id::text,name,description,normalized_name,provenance,version,request_id::text,created_by::text,created_at::text,updated_at::text,archived_at::text from planning_angles where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select id::text,workspace_id::text,version,state,current_step,audience_id::text,objective_text,objective_version,audience_snapshot,channel,format,pace,spoken_captions,review_brief_id::text,created_by::text,created_at::text,updated_at::text,archived_at::text from planning_campaigns where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select workspace_id::text,campaign_id::text,angle_id::text,position from planning_campaign_angles where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,position,angle_id`,
    sql`select workspace_id::text,campaign_id::text,kind,account_id::text,source_version from planning_campaign_accounts where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,kind,account_id`,
    sql`select id::text,workspace_id::text,campaign_id::text,revision,source_campaign_version,schema_version,md5(snapshot::text) as snapshot_hash,created_by::text,created_at::text from planning_briefs where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,revision,id`,
    sql`select id::text,workspace_id::text,actor_id::text,operation,key::text,input_hash,md5(coalesce(result::text,'')) as result_hash,created_at::text,expires_at::text from planning_idempotency where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select id::text,workspace_id::text,request_key::text,input_hash,recommendation_id::text,source_version,campaign_id::text,created_at::text from planning_recommendation_receipts where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select id::text,workspace_id::text,action,target_type,target_id,actor_user_id::text,md5(metadata::text) as metadata_hash,created_at::text from identity_audit_events where workspace_id=${WORKSPACE_ID}::uuid order by created_at,id`,
  ]);
  const families = { angles, campaigns, angleJoins, accountJoins, briefs, receipts, recommendationReceipts, audit };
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
  };
}

async function waitWork(promise) {
  const remaining = workDeadline - performance.now();
  if (remaining <= 0) { hold = true; throw new Error("WORK_DEADLINE"); }
  let timer;
  const result = await Promise.race([
    Promise.resolve(promise).then((value) => ({ settled: true, value })),
    new Promise((resolve) => { timer = setTimeout(() => resolve({ settled: false }), remaining); }),
  ]);
  if (timer) clearTimeout(timer);
  if (!result.settled) { hold = true; throw new Error("WORK_DEADLINE"); }
  bounded();
  return result.value;
}
async function settleBootstrap(checks) {
  const statuses = await waitWork(Promise.all(checks));
  check(statuses.every((item) => item.status === 200), "Every observed page identity bootstrap must settle with 200.");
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
async function classifyInitialCancellations(internals) {
  await settleBrowserRequests(internals);
  const initialPhase = "initial-load";
  const aborted = browserDiagnostics.requestFailures.filter((item) => item.errorCode === "ERR_ABORTED");
  const cancelledKeys = new Set();
  const matchedFailures = new Set();
  const replacementsUsed = new Set();
  const pairs = [];
  browserDiagnostics.matchedCancellations = pairs;
  for (const failed of aborted) {
    const event = browserDiagnostics.requests.find((item) => item.requestId === failed.requestId);
    const internal = internals.get(failed.requestId);
    const key = event && internal ? readCancellationKey(event, internal.actualQuery, initialPhase) : null;
    check(key !== null, "ERR_ABORTED request fell outside the exact initial-load boundary.");
    check(!cancelledKeys.has(key), "More than one ERR_ABORTED occurred for an initial-load read key.");
    cancelledKeys.add(key);
    const replacements = browserDiagnostics.requests.filter((candidate) => {
      if (candidate.sequence <= event.sequence || candidate.phase !== initialPhase || candidate.pageEpoch !== 1 || candidate.method !== "GET") return false;
      const candidateInternal = internals.get(candidate.requestId);
      return candidateInternal && readCancellationKey(candidate, candidateInternal.actualQuery, initialPhase) === key;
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
  await ownerContext.addCookies([{ name: "sl_user_flows_subject", value: "owner", url: ORIGIN, sameSite: "Lax" }]);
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
  check(secondPage.data.nextCursor === null, "The bounded native journey requires page two to be the final page; no setup writes were sent.");
  const firstPageIds = firstPage.data.items.map((item) => item.id);
  check(new Set(firstPageIds).size === firstPageIds.length && secondPage.data.items.every((item) => !firstPageIds.includes(item.id)), "Angle pages overlap or contain duplicate IDs.");
  const olderEligible = secondPage.data.items.filter((item) => item.audienceId === AUDIENCE_ID && item.active === true && typeof item.description === "string" && item.description.trim().length > 0);
  check(olderEligible.length >= 5, "Page two contains fewer than five eligible existing angles; no setup writes were sent.");
  const selectedOlderAngles = olderEligible.slice(0, 5);
  const selectedOlderIds = selectedOlderAngles.map((item) => item.id);
  check(new Set(selectedOlderIds).size === 5 && selectedOlderIds.every((id) => !firstPageIds.includes(id)), "Five unique older selections could not be established.");

  const createCampaign = await apiRequest(ownerContext, "POST", "/api/planning/campaigns", {
    body: { audienceId: AUDIENCE_ID }, key: randomUUID(),
  });
  check(createCampaign.status === 200 && UUID_RE.test(createCampaign.data?.id ?? "") && createCampaign.data.state === "draft" && createCampaign.data.version === 1 && createCampaign.data.currentStep === 1 && createCampaign.data.audienceId === AUDIENCE_ID, "Authorized campaign creation did not produce a version-1 step-1 draft.");
  campaignId = createCampaign.data.id;
  const patchBody = {
    expectedVersion: 1,
    audienceId: AUDIENCE_ID,
    objectiveText: null,
    angleIds: selectedOlderIds,
    accountRefs: [],
    channel: null,
    format: null,
    pace: null,
    spokenCaptions: null,
    currentStep: 1,
  };
  const patchCampaign = await apiRequest(ownerContext, "PATCH", `/api/planning/campaigns/${encodeURIComponent(campaignId)}`, {
    body: patchBody, key: randomUUID(),
  });
  check(patchCampaign.status === 200 && patchCampaign.data?.id === campaignId && patchCampaign.data.version === 2 && patchCampaign.data.currentStep === 1 && patchCampaign.data.state === "draft", "Authorized step-1 setup patch did not produce version 2.");
  check(businessWrites.length === 2 && businessWrites[0].method === "POST" && businessWrites[0].path === "/api/planning/campaigns" && businessWrites[1].method === "PATCH" && businessWrites[1].path === `/api/planning/campaigns/${campaignId}` && businessWrites.every((item) => item.status === 200), "Pre-baseline setup did not perform exactly the authorized POST and PATCH.");
  const campaignPath = `/api/planning/campaigns/${encodeURIComponent(campaignId)}`;
  const setupReadback = await apiRequest(ownerContext, "GET", campaignPath);
  check(setupReadback.status === 200 && setupReadback.data?.id === campaignId && setupReadback.data.version === 2 && setupReadback.data.currentStep === 1 && setupReadback.data.audienceId === AUDIENCE_ID && canonical(setupReadback.data.angleIds) === canonical(selectedOlderIds) && setupReadback.data.accountRefs?.length === 0, "Persisted setup draft did not preserve the exact five older selected IDs and their order.");
  check(businessWrites.length === 2, "An unauthorized setup business write occurred.");

  const bootstrapChecks = [];
  const bootstrapPostsBeforePage = totalBootstrapPosts;
  let requestSequence = 0;
  let pageEpoch = 0;
  let pagePhase = "initial-load";
  let pageBootstrapRouteCount = 0;
  const requestByObject = new WeakMap();
  const requestInternals = new Map();
  const page = await ownerContext.newPage();
  await ownerContext.route("**/*", async (route) => {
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
        if (bootstrapPostsBeforePage + pageBootstrapRouteCount > 2) {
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
    await route.continue();
  });
  function recordFailedRequest(request, code) {
    const event = requestByObject.get(request);
    const internal = event && requestInternals.get(event.requestId);
    if (!event || !internal || internal.failureRecorded) return;
    internal.failureRecorded = true;
    browserDiagnostics.requestFailures.push({ requestId: event.requestId, sequence: event.sequence, pageEpoch: event.pageEpoch, phase: event.phase, method: event.method, path: event.path, canonicalQuery: event.canonicalQuery, errorCode: code });
    internal.resolveSettled();
  }
  page.on("pageerror", (error) => browserDiagnostics.pageErrors.push(safePageError(error)));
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
      bootstrapChecks.push(request.response().then((response) => ({ status: response?.status() ?? null })).catch(() => ({ status: null })));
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
  }, { timeout: REQUEST_MS });
  await page.goto(`${ORIGIN}/strategy/campaign/${encodeURIComponent(campaignId)}`, { waitUntil: "domcontentloaded", timeout: REQUEST_MS });
  await page.getByRole("heading", { name: "Choose an audience and five distinct angles", exact: true }).waitFor({ state: "visible", timeout: REQUEST_MS });
  const firstPageResponse = await firstPageResponsePromise;
  check(firstPageResponse.status() === 200, "Campaign UI initial angles page did not return 200.");
  const uiFirstEnvelope = await firstPageResponse.json();
  const uiFirstPage = uiFirstEnvelope?.data;
  check(Array.isArray(uiFirstPage?.items) && uiFirstPage.items.length === 25 && typeof uiFirstPage.nextCursor === "string" && uiFirstPage.nextCursor.length > 0, "Campaign UI did not render source-default page 1 with an opaque next cursor.");
  check(canonical(uiFirstPage.items) === canonical(firstPage.data.items), "UI first-page DTOs differ from the owner-scoped setup read.");
  for (const angle of firstPage.data.items) {
    const exactName = page.locator("strong").getByText(angle.name, { exact: true });
    await exactName.waitFor({ state: "visible", timeout: REQUEST_MS });
    check(await exactName.count() === 1, "A first-page angle row must appear exactly once.");
  }
  check(await page.locator("label.checkbox-row").count() === firstPage.data.items.length, "First-page UI has duplicate or missing angle checkbox rows.");
  check(await page.getByRole("button", { name: "Load more angles", exact: true }).count() === 1, "Load more angles must be visible exactly once while a cursor remains.");
  const selectionSummary = page.getByText(/^Selected 5 of at least 5\. Angle descriptions are saved with this audience\.$/);
  const initialOlderSelected = await selectionSummary.count();
  check(initialOlderSelected === 1, "Step 1 must retain all five persisted older selections before page 2 is visible.");
  for (const selected of selectedOlderAngles) {
    check(!firstPageIds.includes(selected.id), "An older selected ID unexpectedly appears on page 1.");
  }

  await settleBrowserRequests(requestInternals);
  const initialPairs = await classifyInitialCancellations(requestInternals);
  check(browserDiagnostics.apiFailures.length === 0 && browserDiagnostics.pageErrors.length === 0 && browserDiagnostics.externalRequests.length === 0 && browserDiagnostics.forbiddenWrites.length === 0, "Initial campaign page emitted an API error, page error, external request, or forbidden write.");
  check(totalBootstrapPosts <= 2, "Identity bootstrap exceeded the two-post limit.");
  await settleBootstrap(bootstrapChecks);
  const baselineCampaign = await apiRequest(ownerContext, "GET", campaignPath);
  check(baselineCampaign.status === 200 && baselineCampaign.data.version === 2 && baselineCampaign.data.currentStep === 1 && canonical(baselineCampaign.data.angleIds) === canonical(selectedOlderIds), "Read-only browser baseline campaign detail differs from setup.");
  const before = await snapshot(campaignId);
  check(before.campaign.campaign?.version === 2 && before.campaign.campaign.current_step === 1 && canonical(before.campaign.joins.map((item) => item.angleId)) === canonical(selectedOlderIds), "Native baseline does not contain the step-1 version-2 draft and exact ordered older joins.");

  // Phase is changed before the click, so only initial-load requests can ever
  // qualify for the narrowly paired workspace-refresh cancellation exception.
  pagePhase = "pagination-click";
  const loadMore = page.getByRole("button", { name: "Load more angles", exact: true });
  const pageTwoResponsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.origin === ORIGIN && response.request().method() === "GET" && url.pathname === "/api/planning/angles" && url.searchParams.get("audienceId") === AUDIENCE_ID && url.searchParams.get("workspaceId") === WORKSPACE_ID && url.searchParams.get("cursor") === uiFirstPage.nextCursor && !url.searchParams.has("pageSize");
  }, { timeout: REQUEST_MS });
  await loadMore.click();
  const pageTwoResponse = await pageTwoResponsePromise;
  check(pageTwoResponse.status() === 200, "Load more angles did not return a successful page-two GET.");
  const actualPageTwoUrl = new URL(pageTwoResponse.request().url());
  const actualPageTwoCursor = actualPageTwoUrl.searchParams.get("cursor");
  check(actualPageTwoCursor === uiFirstPage.nextCursor, "Load more angles did not send the exact opaque cursor from the browser's first-page response.");
  const uiSecondEnvelope = await pageTwoResponse.json();
  const uiSecondPage = uiSecondEnvelope?.data;
  check(Array.isArray(uiSecondPage?.items) && canonical(uiSecondPage.items) === canonical(secondPage.data.items), "UI page-two DTOs differ from the pre-setup owner API page.");
  const finalPageLastName = secondPage.data.items.at(-1)?.name;
  check(typeof finalPageLastName === "string", "Final page has no visible angle name.");
  await page.locator("label.checkbox-row strong").getByText(finalPageLastName, { exact: true }).waitFor({ state: "visible", timeout: REQUEST_MS });
  await page.getByRole("button", { name: "Load more angles", exact: true }).waitFor({ state: "detached", timeout: REQUEST_MS });
  check(await loadMore.count() === 0, "Load more control must disappear after the last page is loaded.");
  const allRows = [...uiFirstPage.items, ...uiSecondPage.items];
  const allIds = allRows.map((item) => item.id);
  check(new Set(allIds).size === allIds.length, "Loaded pages contain a duplicate angle ID.");
  check(await page.locator("label.checkbox-row").count() === allIds.length, "Loaded UI contains duplicate or missing angle checkbox rows.");
  const renderedNames = await page.locator("label.checkbox-row strong").allTextContents();
  const expectedNames = allRows.map((item) => item.name);
  check(canonical(renderedNames) === canonical(expectedNames), "Rendered angle rows differ from the exact first-page then page-two response order.");
  for (const angle of secondPage.data.items) {
    const exactName = page.locator("strong").getByText(angle.name, { exact: true });
    check(await exactName.count() === 1, "Each older page-two angle must render exactly once.");
  }
  for (const selected of selectedOlderAngles) {
    const exactName = page.locator("strong").getByText(selected.name, { exact: true });
    check(await exactName.count() === 1, "Each selected older angle must render exactly once after loading page 2.");
    const row = page.locator("label.checkbox-row").filter({ has: exactName });
    check(await row.count() === 1 && await row.locator('input[type="checkbox"]').isChecked(), "A persisted older selection must appear checked on its loaded page.");
  }
  check(await selectionSummary.count() === 1, "Pagination changed the selected-ID count.");
  check(browserDiagnostics.forbiddenWrites.length === 0 && businessWrites.length === 2, "Pagination caused a business write beyond the declared setup pair.");
  check(browserDiagnostics.apiFailures.length === 0 && browserDiagnostics.pageErrors.length === 0 && browserDiagnostics.externalRequests.length === 0, "Pagination emitted an API error, page error, or external request.");
  await settleBrowserRequests(requestInternals);
  const allowedInitialFailureIds = new Set(initialPairs.map((pair) => pair.cancelledRequestId));
  check(browserDiagnostics.requestFailures.every((item) => allowedInitialFailureIds.has(item.requestId)), "Pagination phase may not contain aborted or failed requests.");
  check(totalBootstrapPosts <= 2, "Identity bootstrap exceeded the two-post limit.");
  await settleBootstrap(bootstrapChecks);
  const after = await snapshot(campaignId);
  const afterCampaign = await apiRequest(ownerContext, "GET", campaignPath);
  await settleBrowserRequests(requestInternals);
  await settleBootstrap(bootstrapChecks);
  const finalPairs = await classifyInitialCancellations(requestInternals);
  check(canonical(finalPairs) === canonical(initialPairs), "Cancellation pairs changed after final readback.");
  check(afterCampaign.status === 200 && afterCampaign.data.version === 2 && afterCampaign.data.currentStep === 1 && canonical(afterCampaign.data.angleIds) === canonical(selectedOlderIds), "Read-only pagination changed the campaign or its ordered selected IDs.");
  check(before.sha256 === after.sha256, "Read-only pagination changed angles, campaign rows, joins, receipts, briefs, or audit metadata.");
  check(browserDiagnostics.requestFailures.length === initialPairs.length, "A failure occurred outside the matched initial-load cancellation pairs.");
  check(browserDiagnostics.forbiddenWrites.length === 0 && businessWrites.length === 2, "Read-only pagination exceeded the one-POST/one-PATCH setup allowance.");
  record("existing angle page-two pagination and older selected IDs", {
    firstPageCount: uiFirstPage.items.length,
    secondPageCount: uiSecondPage.items.length,
    firstPageIds: firstPage.data.items.map((item) => item.id),
    secondPageIds: secondPage.data.items.map((item) => item.id),
    uiFirstPageIds: uiFirstPage.items.map((item) => item.id),
    uiSecondPageIds: uiSecondPage.items.map((item) => item.id),
    selectedOlderIds,
    cursorSha256: hash(uiFirstPage.nextCursor),
    sentCursorSha256: hash(actualPageTwoCursor),
    sentCursorMatchesOpaqueNextCursor: actualPageTwoCursor === uiFirstPage.nextCursor,
    browserPageTwoStatus: pageTwoResponse.status(),
    businessWrites: businessWrites.map(({ method, path }) => ({ method, path })),
  });
  record("read-only metadata equality after paging", { sha256: before.sha256, counts: before.counts, campaignVersion: after.campaign.campaign?.version, orderedAngleIds: after.campaign.joins.map((item) => item.angleId) });
  return { before, after };
}

async function cleanup() {
  cleanupDeadline ??= Math.min(workDeadline ? workDeadline + CLEANUP_MS : performance.now() + CLEANUP_MS, performance.now() + CLEANUP_MS);
  cleanupStarted = true;
  const results = {};
  for (const [name, resource] of [["ownerContext", ownerContext], ["browser", browser]]) {
    if (!resource) { results[name] = true; continue; }
    const remaining = cleanupDeadline - performance.now();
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
  const target = path.join(grant.outputDir, `angle-pagination-journey-${runId}.json`);
  const fd = fs.openSync(target, "wx", 0o600);
  try { fs.writeFileSync(fd, `${JSON.stringify(result, null, 2)}\n`, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  if (performance.now() >= cleanupDeadline) { fs.unlinkSync(target); hold = true; throw new Error("SHARED_CLEANUP_DEADLINE"); }
  privateFile(target, 0o600);
  return target;
}

async function main() {
  const startedAt = new Date().toISOString();
  let failure = null;
  let evidence = null;
  try { evidence = await run(); }
  catch (cause) {
    failure = {
      code: cause?.message === "WORK_DEADLINE" ? "WORK_DEADLINE" : "FIXTURE_FAILURE",
      message: String(cause?.message ?? "Angle pagination journey failed.").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 180),
    };
    if (failure.code === "WORK_DEADLINE") hold = true;
  }
  cleanupDeadline ??= Math.min(workDeadline ? workDeadline + CLEANUP_MS : performance.now() + CLEANUP_MS, performance.now() + CLEANUP_MS);
  cleanupStarted = true;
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
      externalRequests: browserDiagnostics.externalRequests.length,
      forbiddenWrites: browserDiagnostics.forbiddenWrites.length,
      totalBusinessWrites: businessWrites.length,
      bootstrapPosts: apiRequests.filter((item) => item.method === "POST" && item.path === "/api/identity/bootstrap").length + browserDiagnostics.requests.filter((item) => item.method === "POST" && item.path === "/api/identity/bootstrap").length,
    },
  };
  const status = hold || Object.values(cleanupResult).some((ok) => !ok) ? "hold" : failure ? "failed" : "pass";
  const result = {
    schema: "slowlane-angle-pagination-native-result/v1",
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
    process.stdout.write(`${JSON.stringify({ report, status, caseCount: cases.length })}\n`);
  } catch {
    process.stdout.write(`${JSON.stringify({ report: null, status: "hold", reason: "shared_cleanup_deadline_or_report_uncertain" })}\n`);
    process.exitCode = 1;
    return;
  }
  if (status !== "pass") process.exitCode = 1;
}

if (process.argv.includes("--check")) process.stdout.write("angle pagination native fixture syntax is available\n");
else await main();
