import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";

// This acceptance fixture is intentionally bound to Root's one local target.
// It never reads .env files, provider credentials, or signing keys.
const APP_ORIGIN = "http://127.0.0.1:3210";
const DATABASE_URL = "postgres://slowlane_test@127.0.0.1:55432/slowlane_test_user_flows_20261029";
const DATABASE_OID = "506874";
const POSTMASTER = "2026-10-28 23:02:18.473202+00";
const APP_REPOSITORY = "/workspace/slowlane-user-flows-e2e-cloud-20261029";
const EXPECTED_APP_SOURCE_FILE = "apps/web/src/modules/planning/infrastructure/identity-runtime.ts";
const EXPECTED_RUNNER_FILE = "apps/web/test-harness/user-flows-e2e/p1-journeys.mjs";
const PLAYWRIGHT_PACKAGE = "/opt/codex/cua_node/lib/node_modules/playwright/package.json";
const NODE_MODULES_REPOSITORY = "/workspace/slowlane-cloud-master/apps/web/package.json";
const REQUEST_TIMEOUT_MS = 10_000;
const WORK_BUDGET_MS = 180_000;
const CLEANUP_BUDGET_MS = 20_000;
const EXPECTED_DB_ROLE = "slowlane_test";
const MAIN_WORKSPACE_ID = "0cdc2de7-4b44-44b6-8caa-cdd9f7fd7642";
const MAIN_ACTOR_ID = "3435fde5-f553-4f6f-8985-db0128df896d";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SCRIPT_PATH = fileURLToPath(import.meta.url);
const FIXTURE_REPOSITORY = path.resolve(path.dirname(SCRIPT_PATH), "../../../..");
const runId = randomUUID();
const suffix = runId.replaceAll("-", "").slice(0, 12);
const cases = [];
let startedAt;
let workDeadline;
let cleanupDeadline;
let holdLatched = false;
let sql;
let browser;
let context;
let outsiderContext;
let triggerObjectsCreated = false;
let triggerRequestSettled = false;
let triggerCleanupAcknowledged = false;
let rollbackObjectNames = null;
let rollbackObjectEvidence = null;
let grant;
let grantDigest;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function hashFile(file) {
  return sha256(fs.readFileSync(file));
}

function fail(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function workOpen() {
  if (holdLatched) fail("HOLD", "The fixture is latched in HOLD.");
  if (workDeadline && performance.now() >= workDeadline - CLEANUP_BUDGET_MS)
    fail("WORK_DEADLINE", "The fixture reached its bounded work deadline.");
}

function cleanupOpen() {
  if (cleanupDeadline === undefined || cleanupDeadline === null)
    cleanupDeadline = workDeadline ? Math.min(workDeadline, performance.now() + CLEANUP_BUDGET_MS) : performance.now() + CLEANUP_BUDGET_MS;
  if (performance.now() >= cleanupDeadline) {
    holdLatched = true;
    fail("HOLD", "The shared cleanup deadline expired; preserving unresolved resources for Root inspection.");
  }
  return cleanupDeadline;
}

function check(condition, code, message) {
  workOpen();
  if (!condition) fail(code, message);
}

function privateRegularFile(file, mode) {
  const before = fs.lstatSync(file);
  const real = fs.realpathSync(file);
  const after = fs.lstatSync(real);
  if (!(before.isFile() && !before.isSymbolicLink() && real === file && after.isFile() && !after.isSymbolicLink())) fail("UNSAFE_PATH", "A required file is not a physical regular file.");
  if (!(after.uid === process.getuid() && (after.mode & 0o777) === mode)) fail("UNSAFE_PERMISSIONS", "A required private file has unexpected owner or permissions.");
  return real;
}

function privateDirectory(directory) {
  const before = fs.lstatSync(directory);
  const real = fs.realpathSync(directory);
  const after = fs.lstatSync(real);
  if (!(before.isDirectory() && !before.isSymbolicLink() && real === directory && after.isDirectory() && !after.isSymbolicLink())) fail("UNSAFE_PATH", "The output directory is not physical.");
  if (!(after.uid === process.getuid() && (after.mode & 0o777) === 0o700)) fail("UNSAFE_PERMISSIONS", "The output directory must be owned by this user and mode 0700.");
  return real;
}

function sourceGit(repository, args) {
  const env = { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C", LC_ALL: "C" };
  const result = spawnSync("/usr/local/bin/git", args, {
    cwd: repository,
    env,
    encoding: "utf8",
    timeout: 8_000,
    maxBuffer: 1_000_000,
  });
  if (result.error || result.status !== 0) fail("SOURCE_ATTESTATION", "A pinned source read failed.");
  return result.stdout.trim();
}

function exactKeys(value, keys) {
  return value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0");
}

function readAndValidateGrant() {
  const grantPath = process.env.SLOWLANE_CAMPAIGN_START_GRANT;
  if (!grantPath || !path.isAbsolute(grantPath)) fail("AUTHORITY", "SLOWLANE_CAMPAIGN_START_GRANT must be an absolute private grant path.");
  privateRegularFile(grantPath, 0o600);
  const raw = fs.readFileSync(grantPath, "utf8");
  grantDigest = sha256(raw);
  let parsed;
  try { parsed = JSON.parse(raw); } catch { fail("AUTHORITY", "The private grant is not valid JSON."); }
  const requiredKeys = [
    "schema", "schemaVersion", "fixtureCommit", "fixtureSha256", "runnerSha256",
    "applicationHarnessCommit", "applicationSource", "applicationSourceFile",
    "workspaceId", "foreignWorkspaceId", "actorId", "databaseUrl", "databaseOid",
    "databaseOwner", "currentUser", "sessionUser", "serverAddress", "serverPort",
    "serverVersionNum", "postmaster", "appOrigin", "expiresAt", "outputDirectory",
  ];
  if (!exactKeys(parsed, requiredKeys)) fail("AUTHORITY", "The private grant has an unexpected contract shape.");
  grant = parsed;
  check(grant.schema === "slowlane-campaign-start-native-authority/v1" && grant.schemaVersion === 1, "AUTHORITY", "The private grant schema is not recognized.");
  check(grant.fixtureCommit === sourceGit(FIXTURE_REPOSITORY, ["rev-parse", "HEAD"]), "FIXTURE_SOURCE", "Fixture HEAD does not match Root's grant.");
  check(sourceGit(FIXTURE_REPOSITORY, ["status", "--porcelain", "--untracked-files=all"]) === "", "FIXTURE_SOURCE", "Fixture source is not clean.");
  check(hashFile(SCRIPT_PATH) === grant.fixtureSha256, "FIXTURE_SOURCE", "Native fixture file SHA-256 does not match Root's grant.");
  check(hashFile(path.join(FIXTURE_REPOSITORY, EXPECTED_RUNNER_FILE)) === grant.runnerSha256, "FIXTURE_SOURCE", "Browser journey file SHA-256 does not match Root's grant.");
  check(grant.applicationHarnessCommit === sourceGit(APP_REPOSITORY, ["rev-parse", "HEAD"]), "APP_SOURCE", "Running-app HEAD does not match Root's grant.");
  check(/^[0-9a-f]{40}$/i.test(grant.applicationSource), "APP_SOURCE", "Production source commit is not a full Git SHA.");
  const sourcePaths = ["apps/web/src", "apps/web/package.json"];
  check(sourceGit(APP_REPOSITORY, ["diff", "--quiet", grant.applicationSource, grant.applicationHarnessCommit, "--", ...sourcePaths]) === "", "APP_SOURCE", "Production source differs from the running app source.");
  check(sourceGit(APP_REPOSITORY, ["status", "--porcelain", "--untracked-files=all", "--", ...sourcePaths]) === "", "APP_SOURCE", "Running application source has working-tree changes.");
  check(exactKeys(grant.applicationSourceFile, ["path", "sha256"]) && grant.applicationSourceFile.path === EXPECTED_APP_SOURCE_FILE && /^[a-f0-9]{64}$/i.test(grant.applicationSourceFile.sha256), "APP_SOURCE", "Pinned production runtime file metadata is invalid.");
  check(hashFile(path.join(APP_REPOSITORY, EXPECTED_APP_SOURCE_FILE)) === grant.applicationSourceFile.sha256, "APP_SOURCE", "Running production runtime file hash differs from Root's grant.");
  check(grant.workspaceId === MAIN_WORKSPACE_ID && grant.actorId === MAIN_ACTOR_ID, "AUTHORITY", "Primary owner identity is outside the granted target.");
  check(UUID_RE.test(grant.foreignWorkspaceId) && grant.foreignWorkspaceId !== grant.workspaceId, "AUTHORITY", "Foreign workspace ID is invalid.");
  check(grant.databaseUrl === DATABASE_URL && grant.databaseOid === DATABASE_OID && grant.databaseOwner === EXPECTED_DB_ROLE && grant.currentUser === EXPECTED_DB_ROLE && grant.sessionUser === EXPECTED_DB_ROLE, "DATABASE_TARGET", "Database URL, OID, or role does not match the granted local target.");
  check(grant.serverAddress === "172.17.0.2/32" && grant.serverPort === 5432 && grant.serverVersionNum === "180006" && grant.postmaster === POSTMASTER, "DATABASE_TARGET", "Postgres server identity does not match the granted local target.");
  check(grant.appOrigin === APP_ORIGIN, "APP_ORIGIN", "Only the fixed local app origin is permitted.");
  const expiresAt = Date.parse(grant.expiresAt);
  check(Number.isFinite(expiresAt) && expiresAt > Date.now() && expiresAt <= Date.now() + 60 * 60_000, "AUTHORITY_EXPIRED", "The private grant is expired or has an unsafe lifetime.");
  privateDirectory(grant.outputDirectory);
  return { expiresAt };
}

function assertOrigin(endpoint) {
  const url = new URL(endpoint, APP_ORIGIN);
  if (url.origin !== APP_ORIGIN || url.protocol !== "http:" || url.hostname !== "127.0.0.1" || url.port !== "3210" || url.username || url.password)
    fail("APP_ORIGIN", "A request escaped the fixed loopback app origin.");
  if (!url.pathname.startsWith("/api/")) fail("APP_ORIGIN", "Only same-origin application API paths are permitted.");
  return url;
}

async function request(method, endpoint, { workspaceId, body, key, subject = "owner", onSettled } = {}) {
  workOpen();
  const url = assertOrigin(endpoint);
  if (workspaceId) url.searchParams.set("workspaceId", workspaceId);
  const headers = {
    Origin: APP_ORIGIN,
    "Sec-Fetch-Site": "same-origin",
    Accept: "application/json",
  };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (key) headers["Idempotency-Key"] = key;
  if (subject !== "owner" && subject !== "outsider") fail("AUTHORITY", "The fixture supports only owner and outsider identities.");
  const selectedContext = subject === "outsider" ? outsiderContext : context;
  if (!selectedContext) fail("AUTHORITY", "The requested identity context was not created.");
  const response = await selectedContext.request.fetch(url.toString(), {
    method,
    headers,
    ...(body === undefined ? {} : { data: body }),
    timeout: REQUEST_TIMEOUT_MS,
    failOnStatusCode: false,
    maxRedirects: 0,
  }).catch((error) => {
    holdLatched = true;
    fail("REQUEST_UNCERTAIN", `The ${subject} ${method} request did not settle within its bounded transport window.`);
  });
  onSettled?.();
  workOpen();
  let envelope = null;
  try { envelope = await response.json(); } catch { /* status remains evidence */ }
  return {
    method,
    path: url.pathname,
    status: response.status(),
    code: typeof envelope?.error?.code === "string" ? envelope.error.code : null,
    message: typeof envelope?.error?.message === "string" ? envelope.error.message : null,
    data: envelope?.data,
  };
}

function recordCase(name, status, evidence = {}) {
  cases.push({ name, status, ...evidence });
}

function expectResponse(name, response, status, code = null) {
  check(response.status === status && (code === null || response.code === code), "API_CONTRACT", `${name} returned an unexpected status or error code.`);
  recordCase(name, "pass", { method: response.method, path: response.path, httpStatus: response.status, errorCode: response.code });
}

async function readApi(endpoint, workspaceId, subject = "owner") {
  const result = await request("GET", endpoint, { workspaceId, subject });
  check(result.status === 200, "READBACK", `GET ${result.path} returned ${result.status}.`);
  return result.data;
}

async function createAudience(workspaceId, label) {
  const response = await request("POST", "/api/planning/audiences", {
    workspaceId,
    body: { label },
    key: randomUUID(),
  });
  expectResponse(`seed ${workspaceId === grant.workspaceId ? "primary" : "foreign"} active audience`, response, 200);
  check(UUID_RE.test(response.data?.id ?? "") && response.data.active === true && response.data.label === label, "SEED_AUDIENCE", "The existing Planning audience route did not return the expected active audience.");
  return response.data;
}

async function archiveAudience(workspaceId, audience) {
  const response = await request("POST", `/api/planning/audiences/${encodeURIComponent(audience.id)}/archive`, {
    workspaceId,
    body: { expectedVersion: audience.version },
    key: randomUUID(),
  });
  expectResponse("archive synthetic audience through existing Planning route", response, 200);
  check(response.data?.id === audience.id && response.data.archived === true, "AUDIENCE_ARCHIVE", "Planning archive response did not match the seeded audience.");
}

async function renameAudience(workspaceId, audience, newName) {
  const before = await readApi(`/api/intelligence/workspaces/${encodeURIComponent(workspaceId)}/audiences`, workspaceId);
  const items = before.items.map((item) => item.id === audience.id
    ? { id: item.id, name: newName, description: item.description }
    : { id: item.id, name: item.name, description: item.description });
  check(items.some((item) => item.id === audience.id), "AUDIENCE_RENAME", "The seeded audience was absent from the Intelligence list.");
  const response = await request("PUT", `/api/intelligence/workspaces/${encodeURIComponent(workspaceId)}/audiences`, {
    workspaceId,
    body: { expectedSetVersion: before.setVersion, items },
    key: randomUUID(),
  });
  expectResponse("rename synthetic audience through existing Intelligence route", response, 200);
  const renamed = response.data?.items?.find((item) => item.id === audience.id);
  check(renamed?.name === newName && renamed.version > audience.version, "AUDIENCE_RENAME", "Intelligence readback did not confirm the rename/version change.");
  return { ...audience, label: renamed.name, version: renamed.version };
}

function campaignEndpoint() {
  return "/api/planning/campaigns";
}

async function createCampaign(workspaceId, audienceId, key, bodyOverride, onSettled) {
  return request("POST", campaignEndpoint(), {
    workspaceId,
    body: bodyOverride === undefined ? { audienceId } : bodyOverride,
    key,
    onSettled,
  });
}

function cleanupCheck(condition, message) {
  cleanupOpen();
  if (!condition) {
    holdLatched = true;
    fail("HOLD", message);
  }
}

async function primaryFamilies(workspaceId) {
  const [campaigns, receipts, audits] = await Promise.all([
    sql`select to_jsonb(row_value) as row_data from planning_campaigns row_value where workspace_id=${workspaceId} order by id`,
    sql`select to_jsonb(row_value) as row_data from planning_idempotency row_value where workspace_id=${workspaceId} order by id`,
    sql`select to_jsonb(row_value) as row_data from identity_audit_events row_value where workspace_id=${workspaceId} order by id`,
  ]);
  return {
    planning_campaigns: campaigns.map((row) => row.row_data),
    planning_idempotency: receipts.map((row) => row.row_data),
    identity_audit_events: audits.map((row) => row.row_data),
  };
}

function compareFamilies(name, before, after) {
  assert.deepEqual(after, before, `${name} changed a planning_campaigns, planning_idempotency, or identity_audit_events row.`);
  recordCase(name, "pass", { families: Object.fromEntries(Object.entries(before).map(([family, rows]) => [family, { rowCount: rows.length, beforeSha256: sha256(JSON.stringify(rows)), afterSha256: sha256(JSON.stringify(after[family])) }])) });
}

function assertCreateFamilyDelta(name, before, after, campaignId, key) {
  const oldCampaignIds = new Set(before.planning_campaigns.map((row) => row.id));
  const oldReceiptIds = new Set(before.planning_idempotency.map((row) => row.id));
  const oldAuditIds = new Set(before.identity_audit_events.map((row) => row.id));
  const newCampaigns = after.planning_campaigns.filter((row) => !oldCampaignIds.has(row.id));
  const newReceipts = after.planning_idempotency.filter((row) => !oldReceiptIds.has(row.id));
  const newAudits = after.identity_audit_events.filter((row) => !oldAuditIds.has(row.id));
  check(newCampaigns.length === 1 && newCampaigns[0].id === campaignId, "CAMPAIGN_DB_DELTA", `${name} did not add exactly one campaign row.`);
  check(newReceipts.length === 1 && newReceipts[0].operation === "campaign.create" && newReceipts[0].key === key, "CAMPAIGN_DB_DELTA", `${name} did not add exactly one campaign receipt.`);
  check(newAudits.length === 1 && newAudits[0].action === "planning.campaign.created" && newAudits[0].target_id === campaignId, "CAMPAIGN_DB_DELTA", `${name} did not add exactly one campaign audit row.`);
  const unchanged = (beforeRows, afterRows, ids) => beforeRows.every((row) => {
    const current = afterRows.find((candidate) => ids.has(candidate.id) && candidate.id === row.id);
    return current && JSON.stringify(current) === JSON.stringify(row);
  });
  check(unchanged(before.planning_campaigns, after.planning_campaigns, oldCampaignIds) && unchanged(before.planning_idempotency, after.planning_idempotency, oldReceiptIds) && unchanged(before.identity_audit_events, after.identity_audit_events, oldAuditIds), "CAMPAIGN_DB_DELTA", `${name} changed a pre-existing row in a campaign, receipt, or audit family.`);
  recordCase(name, "pass", { campaignId, newCampaignRows: newCampaigns.length, newReceiptRows: newReceipts.length, newAuditRows: newAudits.length, existingRowsUnchanged: true });
}

async function campaignProof(workspaceId, actorId, campaignId, key) {
  const [campaigns, receipts, audits] = await Promise.all([
    sql`select to_jsonb(c) as row_data from planning_campaigns c where workspace_id=${workspaceId} and id=${campaignId}`,
    sql`select to_jsonb(r) as row_data from planning_idempotency r where workspace_id=${workspaceId} and actor_id=${actorId} and operation='campaign.create' and key=${key}`,
    sql`select to_jsonb(a) as row_data from identity_audit_events a where workspace_id=${workspaceId} and action='planning.campaign.created' and target_type='campaign' and target_id=${campaignId}`,
  ]);
  check(campaigns.length === 1 && receipts.length === 1 && audits.length === 1, "CAMPAIGN_PROOF", "Campaign, idempotency receipt, and audit event are not each present exactly once.");
  return { campaign: campaigns[0].row_data, receipt: receipts[0].row_data, audit: audits[0].row_data };
}

async function attestDatabase() {
  const postgres = createRequire(NODE_MODULES_REPOSITORY)("postgres");
  sql = postgres(DATABASE_URL, {
    max: 1,
    prepare: false,
    connect_timeout: 5,
    idle_timeout: 0,
    lifetime: 0,
    connection: { statement_timeout: 5_000, lock_timeout: 3_000 },
  });
  const [identity] = await sql`
    select d.oid::text as database_oid,
           current_database() as database_name,
           pg_get_userbyid(d.datdba) as database_owner,
           current_user,
           session_user,
           current_schema() as current_schema,
           inet_server_addr()::text as server_address,
           inet_server_port() as server_port,
           current_setting('server_version_num') as server_version_num,
           pg_postmaster_start_time()::text as postmaster
      from pg_database d where d.datname=current_database()`;
  check(identity && identity.database_oid === DATABASE_OID && identity.database_name === "slowlane_test_user_flows_20261029" && identity.database_owner === EXPECTED_DB_ROLE && identity.current_user === EXPECTED_DB_ROLE && identity.session_user === EXPECTED_DB_ROLE && identity.current_schema === "public" && identity.server_address === "172.17.0.2/32" && identity.server_port === 5432 && identity.server_version_num === "180006" && identity.postmaster === POSTMASTER, "DATABASE_TARGET", "Connected PostgreSQL identity differs from the private grant.");
  recordCase("PostgreSQL target identity", "pass", { databaseOid: identity.database_oid, databaseName: identity.database_name, databaseOwner: identity.database_owner, serverAddress: identity.server_address, serverPort: identity.server_port, serverVersionNum: identity.server_version_num, postmaster: identity.postmaster });
  const owners = await sql`
    select w.id::text as workspace_id,
           w.owner_user_id::text as owner_user_id,
           m.user_id::text as member_user_id
      from identity_workspaces w
      join identity_memberships m on m.workspace_id=w.id
     where w.id=any(array[${grant.workspaceId}::uuid,${grant.foreignWorkspaceId}::uuid])
       and w.owner_user_id=${grant.actorId}::uuid and m.user_id=${grant.actorId}::uuid
     order by w.id`;
  check(owners.length === 2 && owners.some((row) => row.workspace_id === grant.workspaceId) && owners.some((row) => row.workspace_id === grant.foreignWorkspaceId) && owners.every((row) => row.owner_user_id === grant.actorId && row.member_user_id === grant.actorId), "DATABASE_OWNERSHIP", "The granted actor is not the real owner and member of both fixture workspaces.");
  recordCase("workspace ownership and membership join", "pass", { workspaceIds: owners.map((row) => row.workspace_id).sort(), actorId: grant.actorId });
  return identity;
}

async function attestOwnerAndWorkspaces() {
  const me = await readApi("/api/identity/me", null);
  const workspacesResponse = await request("GET", "/api/identity/workspaces?limit=100");
  check(workspacesResponse.status === 200, "IDENTITY", "Owner workspaces could not be read.");
  const workspaceRows = Array.isArray(workspacesResponse.data?.items) ? workspacesResponse.data.items : [];
  const primary = workspaceRows.find((row) => row.id === grant.workspaceId);
  const foreign = workspaceRows.find((row) => row.id === grant.foreignWorkspaceId);
  check(me.actor?.id === grant.actorId && me.selectedWorkspaceId === grant.workspaceId && primary?.role === "owner" && foreign?.role === "owner", "IDENTITY", "The granted actor does not own both fixture workspaces in the running app.");
  recordCase("owner/workspace API identity", "pass", { actorId: me.actor.id, workspaceId: primary.id, foreignWorkspaceId: foreign.id });
  const activeAudience = (await readApi("/api/planning/audiences", grant.workspaceId)).items.find((row) => row.active === true);
  check(activeAudience && UUID_RE.test(activeAudience.id), "OUTSIDER_BOUNDARY", "No existing active audience is available for the outsider mutation boundary check.");
  const before = await primaryFamilies(grant.workspaceId);
  const outsiderRead = await request("GET", "/api/planning/campaigns", { workspaceId: grant.workspaceId, subject: "outsider" });
  check(outsiderRead.status === 404 && outsiderRead.code === "NOT_FOUND", "OUTSIDER_BOUNDARY", "The outsider context did not receive the source-defined workspace-not-found response.");
  compareFamilies("outsider cannot read owner campaign list", before, await primaryFamilies(grant.workspaceId));
  recordCase("outsider owner-workspace read denial", "pass", { method: outsiderRead.method, path: outsiderRead.path, httpStatus: outsiderRead.status, errorCode: outsiderRead.code });
  const outsiderWrite = await request("POST", "/api/planning/campaigns", { workspaceId: grant.workspaceId, subject: "outsider", key: randomUUID(), body: { audienceId: activeAudience.id } });
  check(outsiderWrite.status === 404 && outsiderWrite.code === "NOT_FOUND", "OUTSIDER_BOUNDARY", "The outsider context did not receive the source-defined mutation denial.");
  compareFamilies("outsider cannot create a campaign in owner workspace", before, await primaryFamilies(grant.workspaceId));
  recordCase("outsider campaign-start mutation denial", "pass", { method: outsiderWrite.method, path: outsiderWrite.path, httpStatus: outsiderWrite.status, errorCode: outsiderWrite.code });
}

async function assertInvalidCreate(name, workspaceId, audienceId, key, expectedStatus, expectedCode) {
  const before = await primaryFamilies(workspaceId);
  const response = await createCampaign(workspaceId, audienceId, key);
  check(response.status === expectedStatus && response.code === expectedCode, "INVALID_AUDIENCE", `${name} returned an unexpected status or error code.`);
  const after = await primaryFamilies(workspaceId);
  compareFamilies(name, before, after);
}

async function assertCampaignCreation(workspaceId, actorId, audience, key, options = {}) {
  const beforeFamilies = await primaryFamilies(workspaceId);
  const response = await createCampaign(workspaceId, audience.id, key);
  expectResponse(options.caseName ?? "active audience campaign start", response, 200);
  const data = response.data;
  check(UUID_RE.test(data?.id ?? "") && data.state === "draft" && data.version === 1 && data.currentStep === 1 && data.audienceId === audience.id && data.objectiveText === null && data.objectiveVersion === null && data.audienceSnapshot?.label === audience.label && data.audienceSnapshot?.version === audience.version, "CAMPAIGN_DTO", "Campaign response did not retain the audience snapshot in a version-1 draft.");
  const detail = await readApi(`/api/planning/campaigns/${encodeURIComponent(data.id)}`, workspaceId);
  check(detail.id === data.id && detail.state === "draft" && detail.version === 1 && detail.currentStep === 1 && detail.audienceId === audience.id && detail.objectiveText === null && detail.objectiveVersion === null && detail.audienceSnapshot?.label === audience.label && detail.audienceSnapshot?.version === audience.version && Array.isArray(detail.angleIds) && detail.angleIds.length === 0, "CAMPAIGN_READBACK", "Campaign detail did not preserve the selected audience and empty angle set.");
  const proof = await campaignProof(workspaceId, actorId, data.id, key);
  assertCreateFamilyDelta(`${options.caseName ?? "active audience campaign start"} complete row delta`, beforeFamilies, await primaryFamilies(workspaceId), data.id, key);
  check(proof.campaign.audience_id === audience.id && proof.campaign.audience_snapshot?.label === audience.label && Number(proof.campaign.audience_snapshot?.version) === Number(audience.version) && proof.campaign.state === "draft" && Number(proof.campaign.version) === 1 && Number(proof.campaign.current_step) === 1, "CAMPAIGN_DB_PROOF", "Persisted campaign does not match the response snapshot.");
  check(proof.receipt.result?.id === data.id && proof.audit.target_id === data.id && proof.audit.actor_user_id === actorId, "CAMPAIGN_DB_PROOF", "Idempotency or audit rows do not reference the committed campaign.");
  assert.deepEqual(proof.receipt.result, data, "Idempotency receipt did not retain the original public campaign DTO.");
  check(proof.receipt.input_hash === sha256(JSON.stringify({ audienceId: audience.id })), "CAMPAIGN_DB_PROOF", "Campaign idempotency hash did not use the canonical audience ID input.");
  check(proof.campaign.objective_text === null && proof.campaign.objective_version === null, "CAMPAIGN_DB_PROOF", "Campaign start unexpectedly wrote an objective snapshot.");
  recordCase(options.caseName ?? "active audience campaign start", "pass", { campaignId: data.id, audienceId: audience.id, audienceLabel: audience.label, audienceVersion: audience.version, rowFamiliesExactlyOnce: true });
  return { responseData: data, campaignId: data.id, proof };
}

async function assertEmptyBodyCampaign(workspaceId, actorId, key, caseName) {
  const beforeFamilies = await primaryFamilies(workspaceId);
  const response = await createCampaign(workspaceId, null, key, {});
  expectResponse(caseName, response, 200);
  const data = response.data;
  check(UUID_RE.test(data?.id ?? "") && data.state === "draft" && data.version === 1 && data.currentStep === 1 && data.audienceId === null && data.audienceSnapshot === null, "EMPTY_BODY_CAMPAIGN", "Empty-body start did not produce the source-supported no-audience draft.");
  const detail = await readApi(`/api/planning/campaigns/${encodeURIComponent(data.id)}`, workspaceId);
  check(detail.id === data.id && detail.state === "draft" && detail.version === 1 && detail.currentStep === 1 && detail.audienceId === null && detail.audienceSnapshot === null && Array.isArray(detail.angleIds) && detail.angleIds.length === 0, "EMPTY_BODY_CAMPAIGN", "No-audience draft detail readback did not match the create response.");
  const proof = await campaignProof(workspaceId, actorId, data.id, key);
  assertCreateFamilyDelta(`${caseName} complete row delta`, beforeFamilies, await primaryFamilies(workspaceId), data.id, key);
  check(proof.campaign.audience_id === null && proof.campaign.audience_snapshot === null && proof.receipt.result?.id === data.id && proof.audit.target_id === data.id && proof.audit.actor_user_id === actorId, "EMPTY_BODY_CAMPAIGN", "No-audience draft did not retain its single campaign/receipt/audit tuple.");
  recordCase(caseName, "pass", { campaignId: data.id, audienceId: null, rowFamiliesExactlyOnce: true });
  return { responseData: data, campaignId: data.id, proof };
}

function triggerNames() {
  const functionName = `slownative_campaign_fail_${suffix}`;
  const triggerName = `slownative_campaign_fail_${suffix}`;
  check(/^[a-z][a-z0-9_]{1,62}$/.test(functionName) && /^[a-z][a-z0-9_]{1,62}$/.test(triggerName), "DDL_GUARD", "Generated test object name failed validation.");
  return { functionName, triggerName };
}

async function installRollbackFault(workspaceId) {
  const { functionName, triggerName } = triggerNames();
  rollbackObjectNames = { functionName, triggerName };
  const collision = await sql`
    select 'function' as kind, p.oid::text as oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname=${functionName}
    union all
    select 'trigger' as kind, t.oid::text as oid from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relname='identity_audit_events' and t.tgname=${triggerName}`;
  check(collision.length === 0, "DDL_COLLISION", "A run-unique trigger or function name already exists; nothing was changed.");
  try {
    await sql.begin(async (tx) => {
      workOpen();
      await tx.unsafe(`CREATE FUNCTION public."${functionName}"() RETURNS trigger LANGUAGE plpgsql AS $campaign_start_rollback$
BEGIN
  IF NEW.workspace_id = '${workspaceId}'::uuid AND NEW.action = 'planning.campaign.created' THEN
    RAISE EXCEPTION 'SLOWLANE_CAMPAIGN_START_ROLLBACK_TEST' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$campaign_start_rollback$`);
      workOpen();
      await tx.unsafe(`CREATE TRIGGER "${triggerName}" BEFORE INSERT ON public.identity_audit_events FOR EACH ROW EXECUTE FUNCTION public."${functionName}"()`);
      workOpen();
    });
    workOpen();
  } catch {
    // A failed commit acknowledgement cannot prove whether both DDL objects
    // became visible. Stop and preserve the target for Root inspection.
    triggerObjectsCreated = true;
    holdLatched = true;
    fail("HOLD", "Rollback DDL transaction did not settle cleanly; preserving the target for Root inspection.");
  }
  triggerObjectsCreated = true;
  const [catalog] = await sql`
    select p.oid::text as function_oid,
           pg_get_userbyid(p.proowner) as function_owner,
           pg_get_userbyid(c.relowner) as relation_owner,
           pg_get_functiondef(p.oid) as function_definition,
           t.oid::text as trigger_oid,
           t.tgfoid::text as trigger_function_oid,
           t.tgrelid::text as trigger_relation_oid,
           'public.identity_audit_events'::regclass::oid::text as expected_relation_oid,
           pg_get_triggerdef(t.oid) as trigger_definition
      from pg_proc p
      join pg_namespace n on n.oid=p.pronamespace
      join pg_trigger t on t.tgfoid=p.oid
      join pg_class c on c.oid=t.tgrelid
      join pg_namespace rn on rn.oid=c.relnamespace
     where n.nspname='public' and p.proname=${functionName} and p.pronargs=0
       and rn.nspname='public' and c.relname='identity_audit_events' and t.tgname=${triggerName} and not t.tgisinternal`;
  check(catalog && catalog.function_owner === EXPECTED_DB_ROLE && catalog.relation_owner === EXPECTED_DB_ROLE && catalog.trigger_function_oid === catalog.function_oid && catalog.trigger_relation_oid === catalog.expected_relation_oid && catalog.function_definition.includes(`NEW.workspace_id = '${workspaceId}'::uuid`) && catalog.function_definition.includes("NEW.action = 'planning.campaign.created'") && catalog.function_definition.includes("SLOWLANE_CAMPAIGN_START_ROLLBACK_TEST") && catalog.trigger_definition.includes("BEFORE INSERT") && catalog.trigger_definition.includes("identity_audit_events"), "DDL_ATTESTATION", "Created rollback objects differ from the exact guarded definitions.");
  rollbackObjectEvidence = { functionName, functionOid: catalog.function_oid, triggerName, triggerOid: catalog.trigger_oid, relationOid: catalog.trigger_relation_oid, definitionsSha256: sha256(`${catalog.function_definition}\n${catalog.trigger_definition}`) };
  recordCase("conditional rollback fault installed", "pass", { functionName, functionOid: catalog.function_oid, triggerName, triggerOid: catalog.trigger_oid, relationOid: catalog.trigger_relation_oid });
  return { functionName, triggerName, catalog };
}

async function cleanupRollbackFault(objects) {
  cleanupOpen();
  cleanupCheck(triggerRequestSettled, "Rollback request has not settled; retaining exact test objects for Root inspection.");
  cleanupOpen();
  const [catalog] = await sql`
    select p.oid::text as function_oid,
           pg_get_userbyid(p.proowner) as function_owner,
           pg_get_userbyid(c.relowner) as relation_owner,
           pg_get_functiondef(p.oid) as function_definition,
           t.oid::text as trigger_oid,
           t.tgfoid::text as trigger_function_oid,
           t.tgrelid::text as trigger_relation_oid,
           'public.identity_audit_events'::regclass::oid::text as expected_relation_oid,
           pg_get_triggerdef(t.oid) as trigger_definition
      from pg_proc p join pg_namespace n on n.oid=p.pronamespace
      join pg_trigger t on t.tgfoid=p.oid join pg_class c on c.oid=t.tgrelid
      join pg_namespace rn on rn.oid=c.relnamespace
     where n.nspname='public' and p.proname=${objects.functionName} and p.pronargs=0
       and rn.nspname='public' and c.relname='identity_audit_events' and t.tgname=${objects.triggerName} and not t.tgisinternal`;
  cleanupOpen();
  cleanupCheck(catalog && catalog.function_oid === objects.catalog.function_oid && catalog.trigger_oid === objects.catalog.trigger_oid && catalog.function_owner === EXPECTED_DB_ROLE && catalog.relation_owner === EXPECTED_DB_ROLE && catalog.trigger_function_oid === catalog.function_oid && catalog.trigger_relation_oid === catalog.expected_relation_oid && catalog.function_definition === objects.catalog.function_definition && catalog.trigger_definition === objects.catalog.trigger_definition, "Rollback objects no longer match the created OIDs and definitions; preserving them for Root inspection.");
  cleanupOpen();
  await sql.begin(async (tx) => {
    cleanupOpen();
    const statementTimeoutMs = Math.max(1, Math.min(5_000, Math.floor(cleanupDeadline - performance.now())));
    await tx.unsafe(`SET LOCAL statement_timeout = ${statementTimeoutMs}`);
    cleanupOpen();
    await tx.unsafe(`DROP TRIGGER "${objects.triggerName}" ON public.identity_audit_events`);
    cleanupOpen();
    await tx.unsafe(`DROP FUNCTION public."${objects.functionName}"()`);
    cleanupOpen();
  });
  cleanupOpen();
  const absent = await sql`
    select count(*)::int as count from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname=${objects.functionName}
    union all
    select count(*)::int as count from pg_trigger t join pg_class c on c.oid=t.tgrelid join pg_namespace n on n.oid=c.relnamespace
     where n.nspname='public' and c.relname='identity_audit_events' and t.tgname=${objects.triggerName}`;
  cleanupOpen();
  cleanupCheck(absent.length === 2 && absent.every((row) => row.count === 0), "Created rollback objects remain after exact cleanup.");
  triggerCleanupAcknowledged = true;
  rollbackObjectEvidence = { ...rollbackObjectEvidence, cleanupAcknowledged: true };
  recordCase("conditional rollback fault exact cleanup", "pass", { functionOid: objects.catalog.function_oid, triggerOid: objects.catalog.trigger_oid, absentAfterDrop: true });
}

async function runAcceptance() {
  const { expiresAt } = readAndValidateGrant();
  startedAt = Date.now();
  workDeadline = Math.min(performance.now() + WORK_BUDGET_MS, performance.now() + Math.max(0, expiresAt - Date.now()));
  const databaseIdentity = await attestDatabase();
  const playwrightRequire = createRequire(PLAYWRIGHT_PACKAGE);
  const { chromium } = playwrightRequire("playwright");
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    timeout: 15_000,
    env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"].filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]])),
    args: ["--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-sync", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  await context.addCookies([{ name: "sl_user_flows_subject", value: "owner", url: APP_ORIGIN, sameSite: "Lax" }]);
  outsiderContext = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  await outsiderContext.addCookies([{ name: "sl_user_flows_subject", value: "outsider", url: APP_ORIGIN, sameSite: "Lax" }]);

  // All subsequent HTTP is built from assertOrigin() and uses this owner cookie.
  await attestOwnerAndWorkspaces();
  const labelA = `Native campaign audience A ${suffix}`;
  const labelB = `Native campaign audience B ${suffix}`;
  const labelReplay = `Native campaign replay ${suffix}`;
  const labelForeign = `Native campaign foreign ${suffix}`;
  const audienceA = await createAudience(grant.workspaceId, labelA);
  const audienceB = await createAudience(grant.workspaceId, labelB);
  const replayAudience = await createAudience(grant.workspaceId, labelReplay);
  const foreignAudience = await createAudience(grant.foreignWorkspaceId, labelForeign);
  recordCase("foreign fixture audience retained in separately owned workspace", "pass", { foreignWorkspaceId: grant.foreignWorkspaceId, audienceId: foreignAudience.id });

  const campaignKeyA = randomUUID();
  const campaignA = await assertCampaignCreation(grant.workspaceId, grant.actorId, audienceA, campaignKeyA, { caseName: "active audience creates persisted snapshot draft" });
  const uppercaseKey = randomUUID();
  const uppercaseId = audienceA.id.toUpperCase();
  const beforeUppercaseCreate = await primaryFamilies(grant.workspaceId);
  const uppercaseCreate = await createCampaign(grant.workspaceId, uppercaseId, uppercaseKey);
  expectResponse("uppercase audience UUID is canonicalized", uppercaseCreate, 200);
  check(uppercaseCreate.data.audienceId === audienceA.id && uppercaseCreate.data.audienceSnapshot?.label === audienceA.label && uppercaseCreate.data.audienceSnapshot?.version === audienceA.version, "UUID_CANONICALIZATION", "Uppercase UUID create did not use the canonical audience identity and snapshot.");
  assertCreateFamilyDelta("uppercase audience UUID creates one canonical campaign row tuple", beforeUppercaseCreate, await primaryFamilies(grant.workspaceId), uppercaseCreate.data.id, uppercaseKey);
  const beforeCaseReplay = await primaryFamilies(grant.workspaceId);
  const lowercaseReplay = await createCampaign(grant.workspaceId, audienceA.id, uppercaseKey);
  expectResponse("lowercase retry replays uppercase UUID create", lowercaseReplay, 200);
  assert.deepEqual(lowercaseReplay.data, uppercaseCreate.data, "Case-normalized UUID retry did not return the original campaign DTO.");
  const uppercaseProof = await campaignProof(grant.workspaceId, grant.actorId, uppercaseCreate.data.id, uppercaseKey);
  check(uppercaseProof.campaign.audience_id === audienceA.id && uppercaseProof.audit.target_id === uppercaseCreate.data.id, "UUID_CANONICALIZATION", "Uppercase UUID path did not persist one canonical campaign/audit tuple.");
  assert.deepEqual(uppercaseProof.receipt.result, uppercaseCreate.data, "Uppercase UUID idempotency receipt did not retain the original public DTO.");
  check(uppercaseProof.receipt.input_hash === sha256(JSON.stringify({ audienceId: audienceA.id })), "UUID_CANONICALIZATION", "Uppercase input did not hash the canonical audience ID.");
  compareFamilies("lowercase replay after uppercase create leaves full families unchanged", beforeCaseReplay, await primaryFamilies(grant.workspaceId));
  recordCase("uppercase audience UUID and lowercase same-key replay are canonical", "pass", { campaignId: uppercaseCreate.data.id, audienceId: audienceA.id });
  const renamedAudience = await renameAudience(grant.workspaceId, audienceA, `${labelA} renamed`);
  const beforeRenameReplay = await primaryFamilies(grant.workspaceId);
  const afterRenameReplay = await createCampaign(grant.workspaceId, audienceA.id, campaignKeyA);
  expectResponse("same-key replay after audience rename", afterRenameReplay, 200);
  assert.deepEqual(afterRenameReplay.data, campaignA.responseData, "Replay after rename did not return the original immutable response DTO.");
  const afterRenameProof = await campaignProof(grant.workspaceId, grant.actorId, campaignA.campaignId, campaignKeyA);
  assert.deepEqual(afterRenameProof, campaignA.proof, "Replay after rename changed campaign, receipt, or audit rows.");
  compareFamilies("replay after rename leaves full families unchanged", beforeRenameReplay, await primaryFamilies(grant.workspaceId));
  recordCase("same-key replay after audience rename", "pass", { campaignId: campaignA.campaignId, originalSnapshot: campaignA.responseData.audienceSnapshot, renamedAudienceVersion: renamedAudience.version, singleCampaignReceiptAudit: true });

  const beforeCrossAudience = await primaryFamilies(grant.workspaceId);
  const crossAudience = await createCampaign(grant.workspaceId, audienceB.id, campaignKeyA);
  expectResponse("same idempotency key with a different audience conflicts", crossAudience, 409, "CONFLICT");
  const proofAfterConflict = await campaignProof(grant.workspaceId, grant.actorId, campaignA.campaignId, campaignKeyA);
  assert.deepEqual(proofAfterConflict, campaignA.proof, "Conflicting different-audience retry changed the original committed rows.");
  compareFamilies("different-audience conflict leaves full families unchanged", beforeCrossAudience, await primaryFamilies(grant.workspaceId));
  recordCase("different audience with same key does not create or replace campaign", "pass", { campaignId: campaignA.campaignId, errorCode: crossAudience.code });

  const emptyFirstKey = randomUUID();
  const emptyFirstStart = await assertEmptyBodyCampaign(grant.workspaceId, grant.actorId, emptyFirstKey, "empty body creates source-supported no-audience draft");
  const beforeEmptyFirstConflict = await primaryFamilies(grant.workspaceId);
  const emptyFirstConflict = await createCampaign(grant.workspaceId, audienceB.id, emptyFirstKey);
  expectResponse("audience body conflicts after empty-body campaign start", emptyFirstConflict, 409, "CONFLICT");
  compareFamilies("audience retry after empty-body create cannot mutate campaign families", beforeEmptyFirstConflict, await primaryFamilies(grant.workspaceId));
  assert.deepEqual(await campaignProof(grant.workspaceId, grant.actorId, emptyFirstStart.campaignId, emptyFirstKey), emptyFirstStart.proof, "Audience conflict changed the original no-audience campaign tuple.");

  const emptySecondKey = randomUUID();
  const emptySecondStart = await assertCampaignCreation(grant.workspaceId, grant.actorId, audienceB, emptySecondKey, { caseName: "audience campaign for reverse empty-body conflict" });
  const beforeEmptySecondConflict = await primaryFamilies(grant.workspaceId);
  const emptySecondConflict = await createCampaign(grant.workspaceId, null, emptySecondKey, {});
  expectResponse("empty body conflicts after audience campaign start", emptySecondConflict, 409, "CONFLICT");
  compareFamilies("empty-body retry after audience create cannot mutate campaign families", beforeEmptySecondConflict, await primaryFamilies(grant.workspaceId));
  assert.deepEqual(await campaignProof(grant.workspaceId, grant.actorId, emptySecondStart.campaignId, emptySecondKey), emptySecondStart.proof, "Empty-body conflict changed the original audience campaign tuple.");

  await assertInvalidCreate("malformed audience UUID rejected without writes", grant.workspaceId, "not-a-uuid", randomUUID(), 422, "VALIDATION_ERROR");
  await assertInvalidCreate("nonexistent audience UUID rejected without writes", grant.workspaceId, randomUUID(), randomUUID(), 404, "NOT_FOUND");
  await assertInvalidCreate("foreign workspace audience is inaccessible through primary workspace", grant.workspaceId, foreignAudience.id, randomUUID(), 404, "NOT_FOUND");

  const archivedAudience = await createAudience(grant.workspaceId, `Native campaign archived ${suffix}`);
  await archiveAudience(grant.workspaceId, archivedAudience);
  await assertInvalidCreate("archived audience cannot start a campaign", grant.workspaceId, archivedAudience.id, randomUUID(), 404, "NOT_FOUND");

  const replayKey = randomUUID();
  const archivedReplay = await assertCampaignCreation(grant.workspaceId, grant.actorId, replayAudience, replayKey, { caseName: "campaign create before archive replay" });
  const replayAudienceNow = await readApi("/api/planning/audiences", grant.workspaceId);
  const replayActiveRow = replayAudienceNow.items.find((row) => row.id === replayAudience.id);
  check(replayActiveRow && replayActiveRow.active, "AUDIENCE_ARCHIVE", "Replay audience became inactive before archive test.");
  await archiveAudience(grant.workspaceId, replayActiveRow);
  const beforeArchiveReplay = await primaryFamilies(grant.workspaceId);
  const afterArchiveReplay = await createCampaign(grant.workspaceId, replayAudience.id, replayKey);
  expectResponse("same-key replay after audience archive", afterArchiveReplay, 200);
  assert.deepEqual(afterArchiveReplay.data, archivedReplay.responseData, "Replay after archive did not return the original immutable response DTO.");
  assert.deepEqual(await campaignProof(grant.workspaceId, grant.actorId, archivedReplay.campaignId, replayKey), archivedReplay.proof, "Replay after archive changed campaign, receipt, or audit rows.");
  compareFamilies("replay after archive leaves full families unchanged", beforeArchiveReplay, await primaryFamilies(grant.workspaceId));
  recordCase("same-key replay after audience archive", "pass", { campaignId: archivedReplay.campaignId, originalSnapshot: archivedReplay.responseData.audienceSnapshot, singleCampaignReceiptAudit: true });

  // Save complete family snapshots before the one deliberately failed HTTP write.
  const beforeRollback = await primaryFamilies(grant.workspaceId);
  const objects = await installRollbackFault(grant.workspaceId);
  const rollbackKey = randomUUID();
  let rollbackResponse;
  try {
    rollbackResponse = await createCampaign(grant.workspaceId, audienceB.id, rollbackKey, undefined, () => { triggerRequestSettled = true; });
  check(rollbackResponse.status === 503 && rollbackResponse.code === "FOUNDATION_UNAVAILABLE" && rollbackResponse.message === "Planning is temporarily unavailable for this workspace.", "ROLLBACK_FAULT", "Conditional audit fault did not produce the source-defined planning service failure.");
    const afterRollback = await primaryFamilies(grant.workspaceId);
    compareFamilies("audit failure rolls back complete campaign/idempotency/audit families", beforeRollback, afterRollback);
    recordCase("conditional audit fault returns expected failure", "pass", { method: rollbackResponse.method, path: rollbackResponse.path, httpStatus: rollbackResponse.status, errorCode: rollbackResponse.code });
  } catch (error) {
    if (!triggerRequestSettled) holdLatched = true;
    throw error;
  } finally {
    if (triggerRequestSettled) await cleanupRollbackFault(objects);
    else holdLatched = true;
  }

  const finishedAt = new Date().toISOString();
  return {
    schema: "slowlane-campaign-start-native-result/v1",
    runId,
    grantSha256: grantDigest,
    fixtureCommit: grant.fixtureCommit,
    fixtureSha256: grant.fixtureSha256,
    runnerSha256: grant.runnerSha256,
    applicationHarnessCommit: grant.applicationHarnessCommit,
    applicationSource: grant.applicationSource,
    applicationSourceFile: grant.applicationSourceFile,
    appOrigin: APP_ORIGIN,
    database: { oid: databaseIdentity.database_oid, name: databaseIdentity.database_name, owner: databaseIdentity.database_owner, postmaster: databaseIdentity.postmaster },
    primaryWorkspaceId: grant.workspaceId,
    foreignWorkspaceId: grant.foreignWorkspaceId,
    actorId: grant.actorId,
    createdAudienceIds: [audienceA.id, audienceB.id, replayAudience.id, foreignAudience.id, archivedAudience.id],
    createdCampaignIds: [campaignA.campaignId, uppercaseCreate.data.id, emptyFirstStart.campaignId, emptySecondStart.campaignId, archivedReplay.campaignId],
    cases,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt,
    elapsedMs: Date.now() - startedAt,
    triggerCleanupAcknowledged,
    rollbackObjects: rollbackObjectEvidence ?? rollbackObjectNames,
    status: "pass",
  };
}

async function closeResources() {
  let deadline;
  try { deadline = cleanupOpen(); } catch { deadline = cleanupDeadline; }
  if (deadline === undefined || deadline === null) deadline = performance.now();
  const cleanup = {};
  for (const [name, resource, close] of [
    ["outsiderContext", outsiderContext, (value) => value.close()],
    ["browserContext", context, (value) => value.close()],
    ["browser", browser, (value) => value.close()],
  ]) {
    if (!resource) { cleanup[name] = { acknowledged: true, skipped: true }; continue; }
    try {
      const remaining = Math.max(1, Math.floor(deadline - performance.now()));
      if (deadline <= performance.now()) {
        cleanup[name] = { acknowledged: false };
        holdLatched = true;
        continue;
      }
      let timer;
      const closePromise = Promise.resolve().then(() => close(resource)).then(
        () => ({ acknowledged: true }),
        () => ({ acknowledged: false }),
      );
      try {
        cleanup[name] = await Promise.race([
          closePromise,
          new Promise((resolve) => { timer = setTimeout(() => resolve({ acknowledged: false }), remaining); }),
        ]);
        if (performance.now() > deadline) cleanup[name] = { acknowledged: false };
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch {
      cleanup[name] = { acknowledged: false };
    }
  }
  if (sql) {
    try {
      const remainingMs = deadline - performance.now();
      if (remainingMs <= 0) {
        cleanup.postgresConnection = { acknowledged: false };
        holdLatched = true;
      } else {
        await sql.end({ timeout: Math.max(1, Math.min(2, Math.floor(remainingMs / 1000))) });
        cleanup.postgresConnection = { acknowledged: performance.now() <= deadline };
        if (!cleanup.postgresConnection.acknowledged) holdLatched = true;
      }
    } catch {
      cleanup.postgresConnection = { acknowledged: false };
    }
  } else cleanup.postgresConnection = { acknowledged: true, skipped: true };
  if (Object.values(cleanup).some((item) => !item.acknowledged)) holdLatched = true;
  return cleanup;
}

function writePrivateResult(result) {
  if (!grant?.outputDirectory) return null;
  const directory = privateDirectory(grant.outputDirectory);
  const file = path.join(directory, `campaign-start-native-${runId}.json`);
  const serialized = `${JSON.stringify(result, null, 2)}\n`;
  const fd = fs.openSync(file, "wx", 0o600);
  try { fs.writeFileSync(fd, serialized, { encoding: "utf8" }); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  privateRegularFile(file, 0o600);
  return file;
}

async function main() {
  let result;
  let failure = null;
  try {
    result = await runAcceptance();
  } catch (error) {
    failure = {
      code: typeof error?.code === "string" ? error.code : "FIXTURE_FAILURE",
      message: String(error?.message ?? "Campaign-start native fixture failed.").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 200),
    };
    if (failure.code === "REQUEST_UNCERTAIN" || failure.code === "WORK_DEADLINE" || failure.code === "HOLD") holdLatched = true;
    cleanupDeadline ??= workDeadline ? Math.min(workDeadline, performance.now() + CLEANUP_BUDGET_MS) : (performance.now() + CLEANUP_BUDGET_MS);
  }
  const cleanup = await closeResources();
  const status = holdLatched || (triggerObjectsCreated && !triggerCleanupAcknowledged) || Object.values(cleanup).some((item) => !item.acknowledged) ? "hold" : failure ? "failed" : "pass";
  result = {
    ...(result ?? {}),
    schema: "slowlane-campaign-start-native-result/v1",
    runId,
    grantSha256: grantDigest ?? null,
    fixtureCommit: grant?.fixtureCommit ?? null,
    fixtureSha256: grant?.fixtureSha256 ?? null,
    runnerSha256: grant?.runnerSha256 ?? null,
    applicationHarnessCommit: grant?.applicationHarnessCommit ?? null,
    applicationSource: grant?.applicationSource ?? null,
    workspaceId: grant?.workspaceId ?? null,
    foreignWorkspaceId: grant?.foreignWorkspaceId ?? null,
    actorId: grant?.actorId ?? null,
    startedAt: startedAt ? new Date(startedAt).toISOString() : new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    elapsedMs: startedAt ? Date.now() - startedAt : 0,
    cases,
    cleanup,
    failure,
    rollbackObjects: rollbackObjectEvidence ?? rollbackObjectNames,
    rollbackObjectsPreservedForInspection: triggerObjectsCreated && !triggerCleanupAcknowledged,
    status,
  };
  try {
    const reportPath = writePrivateResult(result);
    process.stdout.write(`${JSON.stringify({ report: reportPath, status, caseCount: cases.length, elapsedMs: result.elapsedMs })}\n`);
  } catch (writeError) {
    process.stderr.write(`Could not write private campaign-start evidence: ${writeError?.message ?? "unknown error"}\n`);
    process.exitCode = 1;
    return;
  }
  if (status !== "pass") process.exitCode = 1;
}

if (process.argv.includes("--check")) {
  process.stdout.write("campaign-start native fixture syntax and import graph are valid\n");
} else {
  await main();
}
