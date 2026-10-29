import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

// Root-authorized API acceptance fixture. It never reads dotenv files or provider
// credentials and issues no database writes.
const APP_ORIGIN = "http://127.0.0.1:3210";
const DATABASE_URL = "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_user_flows_20261029";
const DATABASE_OID = "506874";
const POSTMASTER = "2026-10-28 23:02:18.473202+00";
const EXPECTED_DB_ROLE = "slowlane_test";
const WORKSPACE_ID = "0cdc2de7-4b44-44b6-8caa-cdd9f7fd7642";
const ACTIVE_AUDIENCE_ID = "7d982be9-7c36-4389-83d2-d023c1456921";
const NONEXISTENT_PUBLISHING_ACCOUNT_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const HEX_SOURCE_VERSION = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const APP_REPOSITORY = "/workspace/slowlane-user-flows-e2e-cloud-20261029";
const POSTGRES_PACKAGE = "/workspace/slowlane-cloud-master/apps/web/package.json";
const PLAYWRIGHT_PACKAGE = "/opt/codex/cua_node/lib/node_modules/playwright/package.json";
const REQUEST_TIMEOUT_MS = 8_000;
const WORK_BUDGET_MS = 90_000;
const CLEANUP_BUDGET_MS = 20_000;
const ABSOLUTE_BUDGET_MS = 110_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FIXTURE_PATH = fileURLToPath(import.meta.url);
const FIXTURE_REPOSITORY = path.resolve(path.dirname(FIXTURE_PATH), "../../../..");
const RUN_ID = randomUUID();
const cases = [];
let grant;
let grantDigest;
let sql;
let ownerContext;
let outsiderContext;
let startedAt;
let absoluteDeadline;
let workDeadline;
let cleanupDeadline;
let holdLatched = false;

function sha256(value) { return createHash("sha256").update(value).digest("hex"); }
function fail(code, message) { const error = new Error(message); error.code = code; throw error; }
function workOpen() {
  if (holdLatched) fail("HOLD", "The fixture is latched in HOLD.");
  if (workDeadline && performance.now() >= workDeadline) fail("WORK_DEADLINE", "The bounded fixture work deadline expired.");
}
function check(condition, code, message) { workOpen(); if (!condition) fail(code, message); }
function cleanupOpen() {
  if (cleanupDeadline === undefined) cleanupDeadline = Math.min(performance.now() + CLEANUP_BUDGET_MS, absoluteDeadline ?? (performance.now() + CLEANUP_BUDGET_MS));
  if (performance.now() >= cleanupDeadline) { holdLatched = true; fail("HOLD", "The shared cleanup deadline expired; unresolved resources remain for Root inspection."); }
  return cleanupDeadline;
}
function exactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
}
function privateFile(file, mode) {
  const before = fs.lstatSync(file);
  const real = fs.realpathSync(file);
  const actual = fs.lstatSync(real);
  check(before.isFile() && !before.isSymbolicLink() && real === file && actual.isFile() && !actual.isSymbolicLink(), "UNSAFE_PATH", "A required private file is not a physical regular file.");
  check(actual.uid === process.getuid() && (actual.mode & 0o777) === mode, "UNSAFE_PERMISSIONS", "A required private file has an unexpected owner or mode.");
}
function privateDirectory(directory) {
  const before = fs.lstatSync(directory);
  const real = fs.realpathSync(directory);
  const actual = fs.lstatSync(real);
  check(before.isDirectory() && !before.isSymbolicLink() && real === directory && actual.isDirectory() && !actual.isSymbolicLink(), "UNSAFE_PATH", "The evidence directory is not physical.");
  check(actual.uid === process.getuid() && (actual.mode & 0o777) === 0o700, "UNSAFE_PERMISSIONS", "The evidence directory must be owned and mode 0700.");
}
function git(repository, args) {
  const result = spawnSync("/usr/local/bin/git", args, {
    cwd: repository,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
    encoding: "utf8", timeout: 8_000, maxBuffer: 1_000_000,
  });
  check(!result.error && result.status === 0, "SOURCE_ATTESTATION", "A pinned source read failed.");
  return result.stdout.trim();
}
function validateGrant() {
  const grantPath = process.env.SLOWLANE_ACCOUNT_SAVE_GUARDS_GRANT;
  check(typeof grantPath === "string" && path.isAbsolute(grantPath), "AUTHORITY", "SLOWLANE_ACCOUNT_SAVE_GUARDS_GRANT must name an absolute private grant file.");
  privateFile(grantPath, 0o600);
  const raw = fs.readFileSync(grantPath, "utf8");
  grantDigest = sha256(raw);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { fail("AUTHORITY", "The private grant is not valid JSON."); }
  const keys = ["schema", "fixtureCommit", "fixtureSha256", "applicationHarnessCommit", "productionCommit", "outputDir", "expiresAt", "ownerActorId", "outsiderActorId"];
  check(exactKeys(parsed, keys), "AUTHORITY", "The grant has an unexpected contract shape.");
  grant = parsed;
  check(grant.schema === "slowlane-account-save-guards-authority/v1", "AUTHORITY", "The private grant schema is not recognized.");
  check(grant.fixtureCommit === git(FIXTURE_REPOSITORY, ["rev-parse", "HEAD"]), "FIXTURE_SOURCE", "Fixture HEAD does not match Root's grant.");
  check(git(FIXTURE_REPOSITORY, ["status", "--porcelain", "--untracked-files=all"]) === "", "FIXTURE_SOURCE", "Fixture source must be committed and clean before execution.");
  check(sha256(fs.readFileSync(FIXTURE_PATH)) === grant.fixtureSha256, "FIXTURE_SOURCE", "Fixture checksum differs from Root's grant.");
  check(/^[0-9a-f]{40}$/i.test(grant.applicationHarnessCommit) && /^[0-9a-f]{40}$/i.test(grant.productionCommit), "APP_SOURCE", "Application source pins are malformed.");
  check(git(APP_REPOSITORY, ["rev-parse", "HEAD"]) === grant.applicationHarnessCommit, "APP_SOURCE", "Running application HEAD differs from Root's grant.");
  check(git(APP_REPOSITORY, ["diff", "--quiet", grant.productionCommit, grant.applicationHarnessCommit, "--", "apps/web/src", "apps/web/package.json"]) === "", "APP_SOURCE", "Production application source differs from the running-app harness commit.");
  check(git(APP_REPOSITORY, ["status", "--porcelain", "--untracked-files=all", "--", "apps/web/src", "apps/web/package.json"]) === "", "APP_SOURCE", "Running application source has working-tree changes.");
  check(grant.ownerActorId === "3435fde5-f553-4f6f-8985-db0128df896d" && grant.outsiderActorId === "ecb29af4-ad68-4005-862d-11fb33432bc8", "AUTHORITY", "Granted actors do not match the fixed fixture identities.");
  const expiresAt = Date.parse(grant.expiresAt);
  check(Number.isFinite(expiresAt) && expiresAt > Date.now() && expiresAt <= Date.now() + ABSOLUTE_BUDGET_MS, "AUTHORITY_EXPIRED", "Grant is expired or its lifetime exceeds the absolute fixture budget.");
  privateDirectory(grant.outputDir);
  return expiresAt;
}
function fixedUrl(endpoint) {
  const url = new URL(endpoint, APP_ORIGIN);
  if (url.origin !== APP_ORIGIN || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.port !== "3210" || url.username || url.password || !url.pathname.startsWith("/api/"))
    fail("APP_ORIGIN", "Only fixed loopback application API requests are permitted.");
  return url;
}
async function request(context, method, endpoint, { body, key } = {}) {
  workOpen();
  const url = fixedUrl(endpoint);
  if (method !== "GET") check(typeof key === "string" && UUID_RE.test(key), "FIXTURE_INPUT", "Every mutation requires a run-unique UUID idempotency key.");
  const headers = { Origin: APP_ORIGIN, "Sec-Fetch-Site": "same-origin", Accept: "application/json" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (key) headers["Idempotency-Key"] = key;
  const response = await context.fetch(url.toString(), {
    method, headers, ...(body === undefined ? {} : { data: body }), timeout: REQUEST_TIMEOUT_MS, maxRedirects: 0,
  }).catch(() => { holdLatched = true; fail("REQUEST_UNCERTAIN", `The ${method} ${url.pathname} request did not settle within its bounded transport window.`); });
  workOpen();
  let envelope = null;
  try { envelope = await response.json(); } catch { /* status remains evidence */ }
  return { method, path: url.pathname, status: response.status(), code: envelope?.error?.code ?? null, data: envelope?.data };
}
function record(name, response, expectedStatus, expectedCode = null) {
  check(response.status === expectedStatus && (expectedCode === null || response.code === expectedCode), "API_CONTRACT", `${name} returned an unexpected status or error code.`);
  cases.push({ name, status: "pass", method: response.method, path: response.path, httpStatus: response.status, errorCode: response.code });
}
async function readApi(endpoint) {
  const response = await request(ownerContext, "GET", endpoint);
  check(response.status === 200, "READBACK", `GET ${response.path} returned ${response.status}.`);
  return response.data;
}
async function attestDatabase() {
  const postgres = createRequire(POSTGRES_PACKAGE)("postgres");
  sql = postgres(DATABASE_URL, { max: 1, prepare: false, connect_timeout: 5, idle_timeout: 0, lifetime: 0, connection: { statement_timeout: 4_000, lock_timeout: 2_000 } });
  const [identity] = await sql`select d.oid::text as oid, current_database() as database_name, pg_get_userbyid(d.datdba) as owner, current_user, session_user, current_schema() as schema_name, inet_server_addr()::text as address, inet_server_port() as port, current_setting('server_version_num') as version, pg_postmaster_start_time()::text as postmaster from pg_database d where d.datname=current_database()`;
  check(identity?.oid === DATABASE_OID && identity.database_name === "slowlane_test_user_flows_20261029" && identity.owner === EXPECTED_DB_ROLE && identity.current_user === EXPECTED_DB_ROLE && identity.session_user === EXPECTED_DB_ROLE && identity.schema_name === "public" && identity.address === "172.17.0.2/32" && identity.port === 5432 && identity.version === "180006" && identity.postmaster === POSTMASTER, "DATABASE_TARGET", "PostgreSQL identity differs from the fixed local target.");
  const members = await sql`select w.id::text as workspace_id,w.owner_user_id::text as owner_id,m.user_id::text as member_id,m.role from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=${WORKSPACE_ID}::uuid and w.owner_user_id=${grant.ownerActorId}::uuid and m.user_id=${grant.ownerActorId}::uuid`;
  check(members.length === 1 && members[0].role === "owner", "DATABASE_MEMBERSHIP", "The granted owner does not own and belong to the fixed workspace.");
  const outsiderMemberships = await sql`select count(*)::int as count from identity_memberships where workspace_id=${WORKSPACE_ID}::uuid and user_id=${grant.outsiderActorId}::uuid`;
  check(outsiderMemberships[0]?.count === 0, "DATABASE_MEMBERSHIP", "The outsider unexpectedly has a membership in the owner workspace.");
  cases.push({ name: "fixed PostgreSQL target and actor membership proof", status: "pass", databaseOid: identity.oid, workspaceId: WORKSPACE_ID, ownerActorId: grant.ownerActorId, outsiderMembershipCount: outsiderMemberships[0].count });
}
async function attestActors() {
  const ownerMe = await readApi("/api/identity/me");
  const ownerWorkspaces = await request(ownerContext, "GET", "/api/identity/workspaces?limit=100");
  check(ownerWorkspaces.status === 200, "IDENTITY", "Owner workspace membership could not be read.");
  const ownerRow = (ownerWorkspaces.data?.items ?? []).find((item) => item.id === WORKSPACE_ID);
  check(ownerMe?.actor?.id === grant.ownerActorId && ownerMe.selectedWorkspaceId === WORKSPACE_ID && ownerRow?.role === "owner", "IDENTITY", "The current owner API identity does not match the grant and workspace membership.");
  const outsiderMe = await request(outsiderContext, "GET", "/api/identity/me");
  check(outsiderMe.status === 200 && outsiderMe.data?.actor?.id === grant.outsiderActorId, "IDENTITY", "The outsider API identity does not match the grant.");
  cases.push({ name: "current owner and outsider API identity", status: "pass", ownerActorId: ownerMe.actor.id, workspaceId: ownerRow.id, ownerRole: ownerRow.role, outsiderActorId: outsiderMe.data.actor.id });
}
async function projectedFamilies() {
  const [campaigns, accountJoins, receipts, audits] = await Promise.all([
    sql`select to_jsonb(c) as row_data from planning_campaigns c where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select to_jsonb(a) as row_data from planning_campaign_accounts a where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,kind,account_id`,
    sql`select to_jsonb(r) as row_data from planning_idempotency r where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select id::text,workspace_id::text,actor_user_id::text,action,target_type,target_id,md5(metadata::text) as metadata_sha256,created_at::text from identity_audit_events where workspace_id=${WORKSPACE_ID}::uuid order by id`,
  ]);
  return {
    planning_campaigns: campaigns.map((row) => row.row_data),
    planning_campaign_accounts: accountJoins.map((row) => row.row_data),
    planning_idempotency: receipts.map((row) => row.row_data),
    identity_audit_events: audits,
  };
}
async function unchanged(name, before) {
  const after = await projectedFamilies();
  assert.deepEqual(after, before, `${name} changed a projected campaign, account-join, receipt, or audit family.`);
  cases.push({ name, status: "pass", familyCounts: Object.fromEntries(Object.entries(before).map(([family, rows]) => [family, rows.length])), projectedFamiliesUnchanged: true });
}
async function requireDenial(name, response, status, code, before) {
  record(name, response, status, code);
  await unchanged(`${name} leaves projected database families unchanged`, before);
}
async function runAcceptance() {
  startedAt = Date.now();
  absoluteDeadline = performance.now() + ABSOLUTE_BUDGET_MS;
  const expiresAt = validateGrant();
  workDeadline = Math.min(performance.now() + WORK_BUDGET_MS, absoluteDeadline, performance.now() + Math.max(0, expiresAt - Date.now()));
  await attestDatabase();
  const { request: playwrightRequest } = createRequire(PLAYWRIGHT_PACKAGE)("playwright");
  ownerContext = await playwrightRequest.newContext({ extraHTTPHeaders: { Cookie: "sl_user_flows_subject=owner" } });
  outsiderContext = await playwrightRequest.newContext({ extraHTTPHeaders: { Cookie: "sl_user_flows_subject=outsider" } });
  await attestActors();

  const organic = await readApi(`/api/planning/accounts?kind=organic&workspaceId=${WORKSPACE_ID}`);
  check(organic?.available === true && Array.isArray(organic.items) && organic.items.length === 0, "ORGANIC_READ", "The real organic account source must be available with an empty result.");
  const audiences = await readApi(`/api/planning/audiences?workspaceId=${WORKSPACE_ID}`);
  check(Array.isArray(audiences?.items) && audiences.items.some((item) => item.id === ACTIVE_AUDIENCE_ID && item.active === true), "AUDIENCE_READ", "The specified audience must be confirmed active through the actual Planning API.");
  const organicCount = await sql`select count(*)::int as count from publishing_accounts where workspace_id=${WORKSPACE_ID}::uuid`;
  check(organicCount[0]?.count === 0, "ORGANIC_READ", "The fixed workspace contains a Publishing account row; no fake ready account is permitted.");
  cases.push({ name: "actual organic source is available and empty", status: "pass", available: organic.available, itemCount: organic.items.length, sqlPublishingAccountRows: organicCount[0].count });

  const beforeCreate = await projectedFamilies();
  const createKey = randomUUID();
  const created = await request(ownerContext, "POST", `/api/planning/campaigns?workspaceId=${WORKSPACE_ID}`, { body: {}, key: createKey });
  record("empty campaign create", created, 200);
  const campaignId = created.data?.id;
  check(UUID_RE.test(campaignId ?? "") && created.data.version === 1 && created.data.state === "draft" && created.data.currentStep === 1 && created.data.audienceId === null && created.data.objectiveText === null, "CAMPAIGN_CREATE", "Empty-body POST did not return a fresh version-1 draft.");
  const afterCreate = await projectedFamilies();
  const priorCampaigns = new Set(beforeCreate.planning_campaigns.map((row) => row.id));
  const newCampaigns = afterCreate.planning_campaigns.filter((row) => !priorCampaigns.has(row.id));
  const newCreateReceipts = afterCreate.planning_idempotency.filter((row) => row.workspace_id === WORKSPACE_ID && row.actor_id === grant.ownerActorId && row.operation === "campaign.create" && row.key === createKey);
  const newCreateAudits = afterCreate.identity_audit_events.filter((row) => row.target_id === campaignId && row.action === "campaign.created" && row.actor_user_id === grant.ownerActorId);
  check(newCampaigns.length === 1 && newCampaigns[0].id === campaignId && newCreateReceipts.length === 1 && newCreateAudits.length === 1, "CAMPAIGN_CREATE", "POST did not produce exactly one campaign, receipt, and audit row.");
  check(afterCreate.planning_campaign_accounts.length === beforeCreate.planning_campaign_accounts.length, "CAMPAIGN_CREATE", "Empty campaign creation unexpectedly created account joins.");
  cases.push({ name: "POST persists exactly one fresh draft, receipt, and audit", status: "pass", campaignId, version: Number(newCampaigns[0].version), receiptCount: newCreateReceipts.length, auditCount: newCreateAudits.length });

  const patchKey = randomUUID();
  const acceptedBody = { expectedVersion: 1, accountRefs: [], audienceId: null, objectiveText: "A valid native account-save guard draft objective", currentStep: 1 };
  const patched = await request(ownerContext, "PATCH", `/api/planning/campaigns/${campaignId}?workspaceId=${WORKSPACE_ID}`, { body: acceptedBody, key: patchKey });
  record("legacy owner campaign save", patched, 200);
  check(patched.data?.id === campaignId && patched.data.version === 2 && patched.data.state === "draft" && patched.data.currentStep === 1 && patched.data.audienceId === null && patched.data.objectiveText === acceptedBody.objectiveText, "CAMPAIGN_PATCH", "Accepted owner PATCH did not return the expected version-2 draft.");
  const afterPatch = await projectedFamilies();
  const campaignRow = afterPatch.planning_campaigns.find((row) => row.id === campaignId);
  const patchReceipts = afterPatch.planning_idempotency.filter((row) => row.workspace_id === WORKSPACE_ID && row.actor_id === grant.ownerActorId && row.operation === `campaign.${campaignId}.patch` && row.key === patchKey);
  const patchAudits = afterPatch.identity_audit_events.filter((row) => row.target_id === campaignId && row.action === "campaign.updated" && row.actor_user_id === grant.ownerActorId);
  check(campaignRow && Number(campaignRow.version) === 2 && campaignRow.objective_text === acceptedBody.objectiveText && campaignRow.audience_id === null && Number(campaignRow.current_step) === 1 && patchReceipts.length === 1 && patchAudits.length === 1, "CAMPAIGN_PATCH", "Accepted PATCH did not persist exactly one version-2 campaign, receipt, and audit.");
  check(afterPatch.planning_campaign_accounts.length === afterCreate.planning_campaign_accounts.length, "CAMPAIGN_PATCH", "Empty accountRefs unexpectedly created account joins.");
  cases.push({ name: "accepted PATCH persists the single applied version", status: "pass", campaignId, version: 2, receiptCount: patchReceipts.length, auditCount: patchAudits.length });

  const beforeReplay = await projectedFamilies();
  const replay = await request(ownerContext, "PATCH", `/api/planning/campaigns/${campaignId}?workspaceId=${WORKSPACE_ID}`, { body: acceptedBody, key: patchKey });
  record("exact same-key PATCH replay", replay, 200);
  check(replay.data?.id === campaignId && replay.data.version === 2 && replay.data.objectiveText === acceptedBody.objectiveText, "IDEMPOTENCY_REPLAY", "Exact PATCH replay did not return the original version-2 result.");
  await unchanged("exact same-key PATCH replay leaves projected database families unchanged", beforeReplay);

  const denials = [
    ["nonexistent Publishing row with omitted audience", { expectedVersion: 2, accountRefs: [{ kind: "organic", id: NONEXISTENT_PUBLISHING_ACCOUNT_ID, sourceVersion: HEX_SOURCE_VERSION }], objectiveText: acceptedBody.objectiveText, currentStep: 1 }],
    ["nonexistent Publishing row with null audience", { expectedVersion: 2, audienceId: null, accountRefs: [{ kind: "organic", id: NONEXISTENT_PUBLISHING_ACCOUNT_ID, sourceVersion: HEX_SOURCE_VERSION }], objectiveText: acceptedBody.objectiveText, currentStep: 1 }],
    ["nonexistent Publishing row with active audience", { expectedVersion: 2, audienceId: ACTIVE_AUDIENCE_ID, accountRefs: [{ kind: "organic", id: NONEXISTENT_PUBLISHING_ACCOUNT_ID, sourceVersion: HEX_SOURCE_VERSION }], objectiveText: acceptedBody.objectiveText, currentStep: 1 }],
    ["alphabetic UUID case duplicate angle selection", { expectedVersion: 2, audienceId: null, angleIds: ["abcdefab-cdef-4abc-8def-abcdefabcdef", "ABCDEFAB-CDEF-4ABC-8DEF-ABCDEFABCDEF"], objectiveText: acceptedBody.objectiveText, currentStep: 1 }],
    ["paid Publishing reference remains unavailable", { expectedVersion: 2, audienceId: null, accountRefs: [{ kind: "paid", id: NONEXISTENT_PUBLISHING_ACCOUNT_ID, sourceVersion: "1" }], objectiveText: acceptedBody.objectiveText, currentStep: 1 }],
    ["numeric account sourceVersion rejected", { expectedVersion: 2, audienceId: null, accountRefs: [{ kind: "organic", id: NONEXISTENT_PUBLISHING_ACCOUNT_ID, sourceVersion: 7 }], objectiveText: acceptedBody.objectiveText, currentStep: 1 }],
  ];
  for (const [name, body] of denials) {
    const before = await projectedFamilies();
    const response = await request(ownerContext, "PATCH", `/api/planning/campaigns/${campaignId}?workspaceId=${WORKSPACE_ID}`, { body, key: randomUUID() });
    const expected = name === "paid Publishing reference remains unavailable" ? [503, "PROVIDER_UNAVAILABLE"] : [422, "VALIDATION_ERROR"];
    await requireDenial(name, response, expected[0], expected[1], before);
  }

  const beforeOutsider = await projectedFamilies();
  const outsider = await request(outsiderContext, "PATCH", `/api/planning/campaigns/${campaignId}?workspaceId=${WORKSPACE_ID}`, { body: acceptedBody, key: randomUUID() });
  await requireDenial("outsider cannot PATCH owner campaign", outsider, 404, "NOT_FOUND", beforeOutsider);

  const beforeChangedReplay = await projectedFamilies();
  const changedReplay = await request(ownerContext, "PATCH", `/api/planning/campaigns/${campaignId}?workspaceId=${WORKSPACE_ID}`, { body: { ...acceptedBody, objectiveText: "Changed payload with the accepted save key" }, key: patchKey });
  await requireDenial("changed body with accepted PATCH key conflicts", changedReplay, 409, "CONFLICT", beforeChangedReplay);

  check(denials.length + 2 === 8, "FIXTURE_BUDGET", "The planned denial count changed unexpectedly.");
  const final = await projectedFamilies();
  const finalCampaignRows = final.planning_campaigns.filter((row) => row.id === campaignId);
  const receiptRows = final.planning_idempotency.filter((row) => row.workspace_id === WORKSPACE_ID && row.actor_id === grant.ownerActorId && ((row.operation === "campaign.create" && row.key === createKey) || (row.operation === `campaign.${campaignId}.patch` && row.key === patchKey)));
  const auditRows = final.identity_audit_events.filter((row) => row.target_id === campaignId && ["campaign.created", "campaign.updated"].includes(row.action) && row.actor_user_id === grant.ownerActorId);
  check(finalCampaignRows.length === 1 && Number(finalCampaignRows[0].version) === 2 && receiptRows.length === 2 && auditRows.length === 2, "FINAL_COUNTS", "Final campaign, receipt, or audit counts differ from the one-create/one-applied-patch cap.");
  check(cases.filter((item) => item.name === "empty campaign create").length === 1 && cases.filter((item) => item.name === "legacy owner campaign save").length === 1 && cases.filter((item) => item.name === "exact same-key PATCH replay").length === 1, "FIXTURE_BUDGET", "Mutation budget was exceeded.");
  cases.push({ name: "final mutation caps and persisted row counts", status: "pass", campaignRows: finalCampaignRows.length, appliedReceipts: receiptRows.length, auditRows: auditRows.length, acceptedPatchReplayCount: 1, denialCount: 8 });
  return { campaignId, workspaceId: WORKSPACE_ID, cases };
}
async function closeResources() {
  cleanupDeadline ??= Math.min(performance.now() + CLEANUP_BUDGET_MS, absoluteDeadline ?? (performance.now() + CLEANUP_BUDGET_MS));
  const cleanup = {};
  for (const [name, resource, close] of [
    ["ownerRequestContext", ownerContext, (value, timeout) => value.dispose({ reason: `fixture cleanup ${timeout}ms` })],
    ["outsiderRequestContext", outsiderContext, (value, timeout) => value.dispose({ reason: `fixture cleanup ${timeout}ms` })],
    ["postgres", sql, (value, timeout) => value.end({ timeout: Math.max(1, Math.floor(timeout / 1000)) })],
  ]) {
    if (!resource) { cleanup[name] = { acknowledged: true, skipped: true }; continue; }
    const remaining = cleanupOpen() - performance.now();
    let timer;
    try {
      cleanup[name] = await Promise.race([
        Promise.resolve().then(() => close(resource, remaining)).then(() => ({ acknowledged: true })),
        new Promise((resolve) => { timer = setTimeout(() => resolve({ acknowledged: false }), Math.max(1, remaining)); }),
      ]);
    } catch { cleanup[name] = { acknowledged: false }; }
    finally { if (timer) clearTimeout(timer); }
    if (!cleanup[name].acknowledged) holdLatched = true;
  }
  return cleanup;
}
function writeReport(result) {
  const reportPath = path.join(grant.outputDir, `account-save-guards-${RUN_ID}.json`);
  const fd = fs.openSync(reportPath, "wx", 0o600);
  try { fs.writeFileSync(fd, `${JSON.stringify(result, null, 2)}\n`, "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  privateFile(reportPath, 0o600);
  return reportPath;
}
async function main() {
  let result;
  let failure = null;
  try { result = await runAcceptance(); }
  catch (error) {
    failure = { code: typeof error?.code === "string" ? error.code : "FIXTURE_FAILURE", message: String(error?.message ?? "Account-save guard fixture failed.").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b(cookie|token|secret|authorization|password|credential|key)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 200) };
    if (["REQUEST_UNCERTAIN", "WORK_DEADLINE", "HOLD"].includes(failure.code)) holdLatched = true;
  }
  const cleanup = await closeResources();
  const status = holdLatched || Object.values(cleanup).some((entry) => !entry.acknowledged) ? "hold" : failure ? "failed" : "pass";
  const report = {
    schema: "slowlane-account-save-guards-result/v1", runId: RUN_ID,
    grantSha256: grantDigest ?? null, fixtureCommit: grant?.fixtureCommit ?? null, fixtureSha256: grant?.fixtureSha256 ?? null,
    applicationHarnessCommit: grant?.applicationHarnessCommit ?? null, productionCommit: grant?.productionCommit ?? null,
    workspaceId: WORKSPACE_ID, ownerActorId: grant?.ownerActorId ?? null, outsiderActorId: grant?.outsiderActorId ?? null,
    startedAt: startedAt ? new Date(startedAt).toISOString() : new Date().toISOString(), finishedAt: new Date().toISOString(),
    elapsedMs: startedAt ? Date.now() - startedAt : 0, cases, cleanup, failure, status,
  };
  try {
    const reportPath = writeReport(report);
    process.stdout.write(`${JSON.stringify({ report: reportPath, status, caseCount: cases.length, elapsedMs: report.elapsedMs })}\n`);
  } catch (error) {
    process.stderr.write(`Could not write private account-save evidence: ${String(error?.message ?? "unknown error").slice(0, 160)}\n`);
    process.exitCode = 1;
    return;
  }
  if (status !== "pass") process.exitCode = 1;
}

if (process.argv.includes("--check")) {
  process.stdout.write("account-save guard fixture syntax and import graph are valid\n");
} else {
  await main();
}
