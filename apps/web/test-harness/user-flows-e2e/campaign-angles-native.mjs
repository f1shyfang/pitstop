import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { performance } from "node:perf_hooks";
import { isDeepStrictEqual } from "node:util";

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
let objectiveRestorePending = false;
let grant;
let grantDigest;

function sha256(value) {
  return createHash("sha256").update(value).digest("hex");
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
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
  if (workDeadline && performance.now() >= workDeadline)
    fail("WORK_DEADLINE", "The fixture reached its bounded work deadline.");
}

function cleanupOpen() {
  if (cleanupDeadline === undefined || cleanupDeadline === null)
    cleanupDeadline = workDeadline ? Math.min(workDeadline + CLEANUP_BUDGET_MS, performance.now() + CLEANUP_BUDGET_MS) : performance.now() + CLEANUP_BUDGET_MS;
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
  const grantPath = process.env.SLOWLANE_CAMPAIGN_ANGLES_GRANT;
  if (!grantPath || !path.isAbsolute(grantPath)) fail("AUTHORITY", "SLOWLANE_CAMPAIGN_ANGLES_GRANT must be an absolute private grant path.");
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
  check(grant.schema === "slowlane-campaign-angles-native-authority/v1" && grant.schemaVersion === 1, "AUTHORITY", "The private grant schema is not recognized.");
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
    fields: envelope?.error?.fields,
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
  workOpen();
  const [angles, campaigns, joins, receipts, audits] = await Promise.all([
    sql`select to_jsonb(row_value) as row_data from planning_angles row_value where workspace_id=${workspaceId} order by id`,
    sql`select to_jsonb(row_value) as row_data from planning_campaigns row_value where workspace_id=${workspaceId} order by id`,
    sql`select to_jsonb(row_value) as row_data from planning_campaign_angles row_value where workspace_id=${workspaceId} order by campaign_id,position`,
    sql`select to_jsonb(row_value) as row_data from planning_idempotency row_value where workspace_id=${workspaceId} order by id`,
    sql`select to_jsonb(row_value) as row_data from identity_audit_events row_value where workspace_id=${workspaceId} order by id`,
  ]);
  return {
    planning_angles: angles.map((row) => row.row_data),
    planning_campaigns: campaigns.map((row) => row.row_data),
    planning_campaign_angles: joins.map((row) => row.row_data),
    planning_idempotency: receipts.map((row) => row.row_data),
    identity_audit_events: audits.map((row) => row.row_data),
  };
}

function compareFamilies(name, before, after) {
  check(isDeepStrictEqual(after, before), "FAMILY_MUTATION", `${name} changed a planning angle, campaign, join, receipt, or audit row.`);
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
  workOpen();
  const [campaigns, receipts, audits] = await Promise.all([
    sql`select to_jsonb(c) as row_data from planning_campaigns c where workspace_id=${workspaceId} and id=${campaignId}`,
    sql`select to_jsonb(r) as row_data from planning_idempotency r where workspace_id=${workspaceId} and actor_id=${actorId} and operation='campaign.create' and key=${key}`,
    sql`select to_jsonb(a) as row_data from identity_audit_events a where workspace_id=${workspaceId} and action='planning.campaign.created' and target_type='campaign' and target_id=${campaignId}`,
  ]);
  check(campaigns.length === 1 && receipts.length === 1 && audits.length === 1, "CAMPAIGN_PROOF", "Campaign, idempotency receipt, and audit event are not each present exactly once.");
  return { campaign: campaigns[0].row_data, receipt: receipts[0].row_data, audit: audits[0].row_data };
}

async function campaignPatchProof(workspaceId, actorId, campaignId, key, body) {
  workOpen();
  const [campaigns, receipts, audits] = await Promise.all([
    sql`select to_jsonb(c) as row_data from planning_campaigns c where workspace_id=${workspaceId} and id=${campaignId}`,
    sql`select to_jsonb(r) as row_data from planning_idempotency r where workspace_id=${workspaceId} and actor_id=${actorId} and operation=${`campaign.${campaignId}.patch`} and key=${key}`,
    sql`select to_jsonb(a) as row_data from identity_audit_events a join planning_campaigns c on c.workspace_id=a.workspace_id and c.id::text=a.target_id join planning_idempotency r on r.workspace_id=c.workspace_id and r.actor_id=${actorId} and r.operation=${`campaign.${campaignId}.patch`} and r.key=${key} where a.workspace_id=${workspaceId} and a.action='planning.campaign.updated' and a.target_type='campaign' and a.target_id=${campaignId} and a.created_at=c.updated_at and r.created_at=c.updated_at`,
  ]);
  check(campaigns.length === 1 && receipts.length === 1 && audits.length === 1, "CAMPAIGN_PATCH_PROOF", "Accepted campaign patch does not have one matching campaign, receipt, and same-transaction audit row.");
  const campaign = campaigns[0].row_data;
  const receipt = receipts[0].row_data;
  const audit = audits[0].row_data;
  const patchInput = Object.fromEntries(Object.entries({
    audienceId: body.audienceId?.toLowerCase(),
    objectiveText: body.objectiveText,
    angleIds: body.angleIds?.map((id) => id.toLowerCase()),
    accountRefs: body.accountRefs,
    channel: body.channel,
    format: body.format,
    pace: body.pace,
    spokenCaptions: body.spokenCaptions,
    currentStep: body.currentStep,
  }).filter(([, value]) => value !== undefined));
  const expectedDigest = sha256(canonicalJson({ expectedVersion: body.expectedVersion, patch: patchInput }));
  check(receipt.input_hash === expectedDigest && Number(receipt.result?.version) === Number(campaign.version) && receipt.result?.id === campaignId && receipt.created_at === campaign.updated_at && audit.created_at === campaign.updated_at && audit.actor_user_id === actorId, "CAMPAIGN_PATCH_PROOF", "Campaign patch receipt digest, result version, and same-transaction audit linkage did not match.");
  return { campaign, receipt, audit, digest: expectedDigest };
}

async function angleProof(workspaceId, actorId, angleId, key) {
  workOpen();
  const [angles, receipts, audits] = await Promise.all([
    sql`select to_jsonb(a) as row_data from planning_angles a where workspace_id=${workspaceId} and id=${angleId}`,
    sql`select to_jsonb(r) as row_data from planning_idempotency r where workspace_id=${workspaceId} and actor_id=${actorId} and key=${key}`,
    sql`select to_jsonb(a) as row_data from identity_audit_events a where workspace_id=${workspaceId} and target_id=${angleId}`,
  ]);
  check(angles.length === 1 && receipts.length === 1 && audits.length === 1, "ANGLE_PROOF", "Angle, idempotency receipt, and audit event are not each present exactly once.");
  const angle = angles[0].row_data;
  const receipt = receipts[0].row_data;
  const audit = audits[0].row_data;
  const expectedInputHash = sha256(canonicalJson({ audienceId: String(angle.audience_id).toLowerCase(), name: angle.name, description: angle.description }));
  check(angle.provenance === "manual" && angle.audience_id && receipt.operation === "angle.create" && receipt.result?.id === angleId && receipt.input_hash === expectedInputHash && audit.actor_user_id === actorId && audit.action === "planning.angle.created", "ANGLE_PROOF", "Persisted manual angle rows do not match their canonical receipt hash and audit evidence.");
  return { angle, receipt, audit };
}

async function attestDatabase() {
  workOpen();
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
  workOpen();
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
  recordCase("outsider campaign-angles mutation denial", "pass", { method: outsiderWrite.method, path: outsiderWrite.path, httpStatus: outsiderWrite.status, errorCode: outsiderWrite.code });
}

function triggerNames() {
  const functionName = `slownative_angles_fail_${suffix}`;
  const triggerName = `slownative_angles_fail_${suffix}`;
  check(/^[a-z][a-z0-9_]{1,62}$/.test(functionName) && /^[a-z][a-z0-9_]{1,62}$/.test(triggerName), "DDL_GUARD", "Generated test object name failed validation.");
  return { functionName, triggerName };
}

async function installRollbackFault(workspaceId) {
  workOpen();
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
      await tx.unsafe(`CREATE FUNCTION public."${functionName}"() RETURNS trigger LANGUAGE plpgsql AS $campaign_angles_rollback$
BEGIN
  IF NEW.workspace_id = '${workspaceId}'::uuid AND NEW.action IN ('planning.angle.created','planning.campaign.updated') THEN
    RAISE EXCEPTION 'SLOWLANE_CAMPAIGN_ANGLES_ROLLBACK_TEST' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$campaign_angles_rollback$`);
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
  check(catalog && catalog.function_owner === EXPECTED_DB_ROLE && catalog.relation_owner === EXPECTED_DB_ROLE && catalog.trigger_function_oid === catalog.function_oid && catalog.trigger_relation_oid === catalog.expected_relation_oid && catalog.function_definition.includes(`NEW.workspace_id = '${workspaceId}'::uuid`) && catalog.function_definition.includes("planning.angle.created") && catalog.function_definition.includes("planning.campaign.updated") && catalog.function_definition.includes("SLOWLANE_CAMPAIGN_ANGLES_ROLLBACK_TEST") && catalog.trigger_definition.includes("BEFORE INSERT") && catalog.trigger_definition.includes("identity_audit_events"), "DDL_ATTESTATION", "Created rollback objects differ from the exact guarded definitions.");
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

async function createManualAngle(workspaceId, audienceId, name, description, key = randomUUID()) {
  return request("POST", "/api/planning/angles", { workspaceId, body: { audienceId, name, description }, key });
}

async function listAngles(workspaceId, audienceId, query = "") {
  const suffix = query ? `&${query}` : "";
  return readApi(`/api/planning/angles?audienceId=${encodeURIComponent(audienceId)}${suffix}`, workspaceId);
}

async function runAcceptance() {
  const { expiresAt } = readAndValidateGrant();
  startedAt = Date.now();
  workDeadline = Math.min(performance.now() + WORK_BUDGET_MS, performance.now() + Math.max(0, expiresAt - Date.now()) - CLEANUP_BUDGET_MS);
  const databaseIdentity = await attestDatabase();
  const playwrightRequire = createRequire(PLAYWRIGHT_PACKAGE);
  const { chromium } = playwrightRequire("playwright");
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium", headless: true, timeout: 15_000,
    env: Object.fromEntries(["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"].filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]])),
    args: ["--disable-background-networking", "--disable-component-update", "--disable-default-apps", "--disable-sync", "--no-first-run", "--no-default-browser-check", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  });
  context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  await context.addCookies([{ name: "sl_user_flows_subject", value: "owner", url: APP_ORIGIN, sameSite: "Lax" }]);
  outsiderContext = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false });
  await outsiderContext.addCookies([{ name: "sl_user_flows_subject", value: "outsider", url: APP_ORIGIN, sameSite: "Lax" }]);
  await attestOwnerAndWorkspaces();

  const audienceA = await createAudience(grant.workspaceId, `Native angles A ${suffix}`);
  const audienceB = await createAudience(grant.workspaceId, `Native angles B ${suffix}`);
  const replayAudience = await createAudience(grant.workspaceId, `Native angles replay ${suffix}`);
  const foreignAudience = await createAudience(grant.foreignWorkspaceId, `Native angles foreign ${suffix}`);
  const createdAngles = [];
  const names = [];
  const descriptions = [];
  for (let i = 0; i < 26; i += 1) {
    const name = i === 0 ? `Native Manual Angle ${suffix}` : `Native angle ${String(i + 1).padStart(2, "0")} ${suffix}`;
    const description = i === 6 ? "" : `Synthetic bounded native description ${i + 1} ${suffix}`;
    const response = await createManualAngle(grant.workspaceId, audienceA.id, name, description);
    expectResponse(`create native manual angle ${i + 1}`, response, 200);
    check(UUID_RE.test(response.data?.id ?? "") && response.data.audienceId === audienceA.id && response.data.name === name && response.data.description === description && response.data.provenance === "manual" && response.data.active === true, "ANGLE_DTO", "Manual angle response did not match its exact synthetic request.");
    createdAngles.push(response.data);
    names.push(name);
    descriptions.push(description);
  }
  check(createdAngles.length <= 40, "FIXTURE_CAP", "The fixture exceeded the 40 newly persisted angle cap.");
  recordCase("native angle fixture row cap", "pass", { newlyCreatedAngles: createdAngles.length, maximum: 40, audiences: 4, maximumAudiences: 4 });

  const defaultPage = await listAngles(grant.workspaceId, audienceA.id);
  check(defaultPage.items.length === 25 && typeof defaultPage.nextCursor === "string", "ANGLE_PAGINATION", "Default angle page did not return 25 rows and a next cursor.");
  const nextPage = await listAngles(grant.workspaceId, audienceA.id, `cursor=${encodeURIComponent(defaultPage.nextCursor)}`);
  check(nextPage.items.length === 1 && nextPage.nextCursor === null, "ANGLE_PAGINATION", "Second page did not return the single remaining fixture row.");
  const firstIds = defaultPage.items.map((row) => row.id);
  const secondIds = nextPage.items.map((row) => row.id);
  check(new Set([...firstIds, ...secondIds]).size === 26 && createdAngles.every((row) => firstIds.includes(row.id) || secondIds.includes(row.id)), "ANGLE_PAGINATION", "Paginated angle rows overlap or omit fixture IDs.");
  workOpen();
  const expectedOrder = await sql`select id::text as id from planning_angles where workspace_id=${grant.workspaceId} and audience_id=${audienceA.id}::uuid and archived_at is null order by created_at desc,id desc`;
  check(JSON.stringify([...firstIds, ...secondIds]) === JSON.stringify(expectedOrder.map((row) => row.id)), "ANGLE_PAGINATION", "Angle pages do not match exact descending PostgreSQL created_at/id ordering.");
  const one = await listAngles(grant.workspaceId, audienceA.id, "pageSize=1");
  const hundred = await listAngles(grant.workspaceId, audienceA.id, "pageSize=100");
  check(one.items.length === 1 && hundred.items.length === 26 && hundred.nextCursor === null, "ANGLE_PAGINATION", "Page-size bounds 1 and 100 did not return expected rows.");
  for (const value of ["0", "101", "nope"]) {
    const invalid = await request("GET", `/api/planning/angles?audienceId=${audienceA.id}&pageSize=${value}`, { workspaceId: grant.workspaceId });
    expectResponse(`invalid angle page size ${value}`, invalid, 422, "VALIDATION_ERROR");
  }
  const wrongAudienceCursor = await request("GET", `/api/planning/angles?audienceId=${audienceB.id}&cursor=${encodeURIComponent(defaultPage.nextCursor)}`, { workspaceId: grant.workspaceId });
  expectResponse("cursor is bound to a different audience", wrongAudienceCursor, 422, "VALIDATION_ERROR");
  const foreignWorkspaceCursor = await request("GET", `/api/planning/angles?audienceId=${foreignAudience.id}&cursor=${encodeURIComponent(defaultPage.nextCursor)}`, { workspaceId: grant.foreignWorkspaceId });
  expectResponse("cursor is bound to a different workspace", foreignWorkspaceCursor, 422, "VALIDATION_ERROR");
  recordCase("bounded keyset pagination and cursor scope", "pass", { firstPage: 25, secondPage: 1, pageSizeOne: 1, pageSizeHundred: 26, totalFixtureAngles: 26 });

  const duplicate = await createManualAngle(grant.workspaceId, audienceA.id, `  ${names[0].toUpperCase()}  `, "Equivalent normalized name", randomUUID());
  expectResponse("same-audience normalized-name conflict", duplicate, 409, "CONFLICT");
  check(typeof duplicate.fields?.name === "string" && duplicate.fields?.existingAngleId === createdAngles[0].id, "ANGLE_CONFLICT_FEEDBACK", "Conflict did not identify the accessible existing same-audience angle.");
  const crossAudience = await createManualAngle(grant.workspaceId, audienceB.id, names[0], "Same name is allowed in another audience.");
  expectResponse("cross-audience same normalized name allowed", crossAudience, 200);
  check(crossAudience.data.audienceId === audienceB.id && crossAudience.data.id !== createdAngles[0].id, "ANGLE_SCOPE", "Cross-audience angle was not independently created.");
  const foreignAngle = await createManualAngle(grant.foreignWorkspaceId, foreignAudience.id, `Foreign angle ${suffix}`, "Foreign workspace synthetic row.");
  expectResponse("foreign workspace manual angle seed", foreignAngle, 200);
  const foreignDenied = await request("GET", `/api/planning/angles?audienceId=${foreignAudience.id}`, { workspaceId: grant.workspaceId });
  expectResponse("foreign audience is inaccessible in primary workspace", foreignDenied, 404, "NOT_FOUND");
  const missingAudience = await request("GET", `/api/planning/angles?audienceId=${randomUUID()}`, { workspaceId: grant.workspaceId });
  expectResponse("missing audience angle list denied", missingAudience, 404, "NOT_FOUND");
  const malformedAudience = await request("GET", "/api/planning/angles?audienceId=bad", { workspaceId: grant.workspaceId });
  expectResponse("malformed audience angle list rejected", malformedAudience, 422, "VALIDATION_ERROR");
  for (const [name, description] of [["", "empty name"], ["x".repeat(121), "too long"], [`Bad description ${suffix}`, "x".repeat(2001)]]) {
    const invalid = await createManualAngle(grant.workspaceId, audienceA.id, name, description);
    expectResponse("manual angle input bound rejected", invalid, 422, "VALIDATION_ERROR");
  }

  const beforeOutsider = await primaryFamilies(grant.workspaceId);
  const outsiderCreate = await request("POST", "/api/planning/angles", { workspaceId: grant.workspaceId, subject: "outsider", key: randomUUID(), body: { audienceId: audienceA.id, name: `Outsider angle ${suffix}`, description: "Must be denied." } });
  expectResponse("outsider manual angle mutation denied", outsiderCreate, 404, "NOT_FOUND");
  compareFamilies("outsider angle mutation leaves complete planning families unchanged", beforeOutsider, await primaryFamilies(grant.workspaceId));

  const replayKey = randomUUID();
  const replayCreate = await createManualAngle(grant.workspaceId, audienceA.id, `Replay angle ${suffix}`, "Immutable request-only replay.", replayKey);
  expectResponse("manual angle create before replay", replayCreate, 200);
  const beforeAngleReplay = await primaryFamilies(grant.workspaceId);
  const replay = await createManualAngle(grant.workspaceId, audienceA.id, `Replay angle ${suffix}`, "Immutable request-only replay.", replayKey);
  expectResponse("same-key angle create replay", replay, 200);
  assert.deepEqual(replay.data, replayCreate.data, "Angle idempotency replay changed the stored response DTO.");
  compareFamilies("same-key angle replay leaves all families unchanged", beforeAngleReplay, await primaryFamilies(grant.workspaceId));
  const replayProof = await angleProof(grant.workspaceId, grant.actorId, replayCreate.data.id, replayKey);
  assert.deepEqual(replayProof.receipt.result, replayCreate.data, "Angle receipt did not persist the exact public DTO.");
  check(replayProof.audit.target_id === replayCreate.data.id, "ANGLE_PROOF", "Angle audit event did not target the created manual angle.");
  const beforeAngleKeyConflict = await primaryFamilies(grant.workspaceId);
  const conflictingReplay = await createManualAngle(grant.workspaceId, audienceA.id, `Different replay ${suffix}`, "Different payload.", replayKey);
  expectResponse("different angle payload with same key conflicts", conflictingReplay, 409, "CONFLICT");
  compareFamilies("different angle payload conflict leaves all families unchanged", beforeAngleKeyConflict, await primaryFamilies(grant.workspaceId));

  const archivedReplayKey = randomUUID();
  const archivedReplayName = `Replay through mutable audience ${suffix}`;
  const archivedReplayCreate = await createManualAngle(grant.workspaceId, replayAudience.id, archivedReplayName, "Original immutable angle receipt.", archivedReplayKey);
  expectResponse("angle replay fixture create", archivedReplayCreate, 200);
  const replayCampaignKey = randomUUID();
  const replayCampaignCreate = await createCampaign(grant.workspaceId, replayAudience.id, replayCampaignKey);
  expectResponse("campaign patch replay fixture create", replayCampaignCreate, 200);
  const replayCampaignId = replayCampaignCreate.data.id;
  const replayCampaignPath = `/api/planning/campaigns/${replayCampaignId}`;
  const replayCampaignInitial = await readApi(replayCampaignPath, grant.workspaceId);
  const replayObjective = await readApi("/api/planning/objective", grant.workspaceId);
  const replayPatchKey = randomUUID();
  const replayPatchBody = {
    expectedVersion: replayCampaignInitial.version,
    audienceId: replayAudience.id,
    objectiveText: replayCampaignInitial.objectiveText ?? replayObjective?.text ?? null,
    angleIds: [archivedReplayCreate.data.id],
    accountRefs: [],
    channel: replayCampaignInitial.channel,
    format: replayCampaignInitial.format,
    pace: replayCampaignInitial.pace,
    spokenCaptions: replayCampaignInitial.spokenCaptions,
    currentStep: 1,
  };
  const replayPatchResponse = await request("PATCH", replayCampaignPath, { workspaceId: grant.workspaceId, key: replayPatchKey, body: replayPatchBody });
  expectResponse("campaign patch replay fixture save", replayPatchResponse, 200);
  const replayCampaignSaved = await readApi(replayCampaignPath, grant.workspaceId);
  check(replayCampaignSaved.version === replayCampaignInitial.version + 1 && replayCampaignSaved.audienceId === replayAudience.id && replayCampaignSaved.audienceSnapshot?.label === replayAudience.label && replayCampaignSaved.audienceSnapshot?.version === replayAudience.version && replayCampaignSaved.angleIds.length === 1 && replayCampaignSaved.angleIds[0] === archivedReplayCreate.data.id, "CAMPAIGN_PATCH_REPLAY_FIXTURE", "Bound campaign patch did not persist its audience snapshot and selected angle.");
  const replayPatchProof = await campaignPatchProof(grant.workspaceId, grant.actorId, replayCampaignId, replayPatchKey, replayPatchBody);
  recordCase("bound campaign patch has canonical receipt hash and one same-transaction audit", "pass", { campaignId: replayCampaignId, version: replayCampaignSaved.version, requestDigest: replayPatchProof.digest, auditId: replayPatchProof.audit.id, receiptId: replayPatchProof.receipt.id });
  const renamedReplayAudience = await renameAudience(grant.workspaceId, replayAudience, `Renamed angle audience ${suffix}`);
  const renamedFreshBody = { ...replayPatchBody, expectedVersion: replayCampaignSaved.version };
  delete renamedFreshBody.angleIds;
  const renamedFreshKey = randomUUID();
  const renamedFreshSave = await request("PATCH", replayCampaignPath, { workspaceId: grant.workspaceId, key: renamedFreshKey, body: renamedFreshBody });
  expectResponse("fresh same-audience omitted-angle save after rename", renamedFreshSave, 200);
  const renamedFreshDetail = await readApi(replayCampaignPath, grant.workspaceId);
  check(renamedFreshDetail.audienceSnapshot?.label === replayAudience.label && renamedFreshDetail.audienceSnapshot?.version === replayAudience.version && renamedFreshDetail.angleIds.length === 1 && renamedFreshDetail.angleIds[0] === archivedReplayCreate.data.id, "CAMPAIGN_RENAME_SNAPSHOT", "Fresh same-audience save after rename replaced the original audience snapshot or angle join.");
  const renamedFreshProof = await campaignPatchProof(grant.workspaceId, grant.actorId, replayCampaignId, renamedFreshKey, renamedFreshBody);
  recordCase("fresh same-audience omitted-angle save after rename preserves original snapshot and joins", "pass", { campaignId: replayCampaignId, version: renamedFreshDetail.version, requestDigest: renamedFreshProof.digest });
  const beforeRenameReplay = await primaryFamilies(grant.workspaceId);
  const afterRenameReplay = await createManualAngle(grant.workspaceId, replayAudience.id, archivedReplayName, "Original immutable angle receipt.", archivedReplayKey);
  expectResponse("angle idempotency replay after audience rename", afterRenameReplay, 200);
  assert.deepEqual(afterRenameReplay.data, archivedReplayCreate.data, "Angle replay after audience rename changed its stored DTO.");
  compareFamilies("angle replay after rename leaves full families unchanged", beforeRenameReplay, await primaryFamilies(grant.workspaceId));
  const beforePatchRenameReplay = await primaryFamilies(grant.workspaceId);
  const patchAfterRename = await request("PATCH", replayCampaignPath, { workspaceId: grant.workspaceId, key: replayPatchKey, body: replayPatchBody });
  expectResponse("campaign patch request-only replay after audience rename", patchAfterRename, 200);
  assert.deepEqual(patchAfterRename.data, replayPatchResponse.data, "Campaign patch replay after audience rename changed the original response.");
  compareFamilies("campaign patch replay after rename leaves full families unchanged", beforePatchRenameReplay, await primaryFamilies(grant.workspaceId));
  await archiveAudience(grant.workspaceId, renamedReplayAudience);
  const beforeArchiveReplay = await primaryFamilies(grant.workspaceId);
  const afterArchiveReplay = await createManualAngle(grant.workspaceId, replayAudience.id, archivedReplayName, "Original immutable angle receipt.", archivedReplayKey);
  expectResponse("angle idempotency replay after audience archive", afterArchiveReplay, 200);
  assert.deepEqual(afterArchiveReplay.data, archivedReplayCreate.data, "Angle replay after audience archive changed its stored DTO.");
  compareFamilies("angle replay after archive leaves full families unchanged", beforeArchiveReplay, await primaryFamilies(grant.workspaceId));
  const beforePatchArchiveReplay = await primaryFamilies(grant.workspaceId);
  const patchAfterArchive = await request("PATCH", replayCampaignPath, { workspaceId: grant.workspaceId, key: replayPatchKey, body: replayPatchBody });
  expectResponse("campaign patch request-only replay after audience archive", patchAfterArchive, 200);
  assert.deepEqual(patchAfterArchive.data, replayPatchResponse.data, "Campaign patch replay after audience archive changed the original response.");
  compareFamilies("campaign patch replay after archive leaves full families unchanged", beforePatchArchiveReplay, await primaryFamilies(grant.workspaceId));
  const freshKeyAfterArchive = await request("PATCH", replayCampaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: { ...replayPatchBody, expectedVersion: renamedFreshDetail.version } });
  expectResponse("fresh campaign patch key cannot resolve archived audience", freshKeyAfterArchive, 404, "NOT_FOUND");
  compareFamilies("fresh-key archived audience denial leaves full families unchanged", beforePatchArchiveReplay, await primaryFamilies(grant.workspaceId));
  const archivedReplayProof = await angleProof(grant.workspaceId, grant.actorId, archivedReplayCreate.data.id, archivedReplayKey);
  assert.deepEqual(archivedReplayProof.receipt.result, archivedReplayCreate.data, "Archived-audience replay changed the stored receipt DTO.");
  recordCase("angle receipt replays after rename and archive", "pass", { angleId: archivedReplayCreate.data.id, originalAudienceVersion: replayAudience.version, renamedAudienceVersion: renamedReplayAudience.version });
  for (const [name, targetAudienceId] of [
    ["malformed audience UUID", "not-a-uuid"],
    ["missing audience UUID", randomUUID()],
    ["foreign workspace audience", foreignAudience.id],
    ["archived audience", replayAudience.id],
  ]) {
    const before = await primaryFamilies(grant.workspaceId);
    const rejected = await createManualAngle(grant.workspaceId, targetAudienceId, `Rejected ${suffix} ${name}`, "Must not persist.");
    expectResponse(`manual angle create rejects ${name}`, rejected, targetAudienceId === "not-a-uuid" ? 422 : 404, targetAudienceId === "not-a-uuid" ? "VALIDATION_ERROR" : "NOT_FOUND");
    compareFamilies(`manual angle create rejection for ${name} leaves all families unchanged`, before, await primaryFamilies(grant.workspaceId));
  }

  const campaignKey = randomUUID();
  const campaignBefore = await primaryFamilies(grant.workspaceId);
  const campaignCreate = await createCampaign(grant.workspaceId, audienceA.id, campaignKey);
  expectResponse("campaign for angle selection invariants", campaignCreate, 200);
  const campaignId = campaignCreate.data.id;
  check(campaignCreate.data.state === "draft" && campaignCreate.data.version === 1 && campaignCreate.data.currentStep === 1 && campaignCreate.data.audienceId === audienceA.id && campaignCreate.data.audienceSnapshot?.label === audienceA.label && campaignCreate.data.audienceSnapshot?.version === audienceA.version, "CAMPAIGN_DTO", "Campaign fixture did not start as an immutable audience-snapshot draft.");
  const campaignCreationProof = await campaignProof(grant.workspaceId, grant.actorId, campaignId, campaignKey);
  assertCreateFamilyDelta("angle selection campaign creation has one campaign/receipt/audit tuple", campaignBefore, await primaryFamilies(grant.workspaceId), campaignId, campaignKey);
  assert.deepEqual(campaignCreationProof.receipt.result, campaignCreate.data, "Campaign idempotency receipt did not persist the public create DTO.");
  check(campaignCreationProof.campaign.audience_id === audienceA.id && campaignCreationProof.audit.actor_user_id === grant.actorId, "CAMPAIGN_PROOF", "Campaign persisted audience or audit actor did not match the owner request.");
  const campaignPath = `/api/planning/campaigns/${campaignId}`;
  const angleIds = createdAngles.slice(0, 6).map((row) => row.id);
  const initial = await readApi(campaignPath, grant.workspaceId);
  const objectiveBefore = await readApi("/api/planning/objective", grant.workspaceId);
  const patch = (current, ids, step) => ({ expectedVersion: current.version, audienceId: audienceA.id, objectiveText: current.objectiveText ?? objectiveBefore?.text ?? null, angleIds: ids, accountRefs: [], channel: current.channel, format: current.format, pace: current.pace, spokenCaptions: current.spokenCaptions, currentStep: step });
  const beforeOutsiderPatch = await primaryFamilies(grant.workspaceId);
  const outsiderPatch = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, subject: "outsider", key: randomUUID(), body: patch(initial, [], 1) });
  expectResponse("outsider campaign PATCH mutation denied", outsiderPatch, 404, "NOT_FOUND");
  compareFamilies("outsider campaign PATCH denial leaves complete planning families unchanged", beforeOutsiderPatch, await primaryFamilies(grant.workspaceId));
  const partialKey = randomUUID();
  const partialBody = patch(initial, angleIds.slice(0, 4), 1);
  const savePartial = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: partialKey, body: partialBody });
  expectResponse("incomplete first-step draft remains saveable", savePartial, 200);
  const partialDetail = await readApi(campaignPath, grant.workspaceId);
  check(savePartial.data.version === initial.version + 1 && savePartial.data.currentStep === 1 && partialDetail.angleIds.length === 4 && partialDetail.angleIds.every((id, index) => id === angleIds[index]), "CAMPAIGN_STEP", "Partial first-step save did not preserve four ordered selections.");
  const archivedAngle = createdAngles[25];
  workOpen();
  const archivedAngleResult = await sql`
    update planning_angles set archived_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp()
     where id=${archivedAngle.id}::uuid and workspace_id=${grant.workspaceId}::uuid
       and audience_id=${audienceA.id}::uuid and created_by=${grant.actorId}::uuid
       and name=${archivedAngle.name} and version=${archivedAngle.version} and archived_at is null
     returning id::text,version,archived_at`;
  check(archivedAngleResult.length === 1, "FIXTURE_PREPARATION", "The exact newly created angle could not be safely archived for validation.");
  recordCase("owned synthetic angle archived for advanced-step rejection", "pass", { angleId: archivedAngle.id, resultingVersion: archivedAngleResult[0].version });
  const beforeInvalid = await primaryFamilies(grant.workspaceId);
  const invalidAdvanced = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: patch(savePartial.data, angleIds.slice(0, 4), 2) });
  expectResponse("advanced step rejects fewer than five angles", invalidAdvanced, 422, "VALIDATION_ERROR");
  compareFamilies("four-angle advanced-step rejection is transactionally unchanged", beforeInvalid, await primaryFamilies(grant.workspaceId));
  for (const invalidIds of [
    [...angleIds.slice(0, 4), createdAngles[6].id],
    [...angleIds.slice(0, 4), createdAngles[25].id],
    [angleIds[0], angleIds[0], ...angleIds.slice(1, 4)],
    [angleIds[0], angleIds[0].toUpperCase(), angleIds[1], angleIds[2], angleIds[3]],
    [...angleIds.slice(0, 4), crossAudience.data.id],
    [...angleIds.slice(0, 4), foreignAngle.data.id],
  ]) {
    const before = await primaryFamilies(grant.workspaceId);
    const rejected = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: patch(savePartial.data, invalidIds, 2) });
    expectResponse("invalid advanced-step angle selection rejected", rejected, 422, "VALIDATION_ERROR");
    compareFamilies("invalid advanced-step selection leaves complete families unchanged", before, await primaryFamilies(grant.workspaceId));
  }
  const saveFive = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: patch(savePartial.data, angleIds.slice(0, 5).map((id) => id.toUpperCase()), 2) });
  expectResponse("five selected angles advance first step", saveFive, 200);
  const fiveDetail = await readApi(campaignPath, grant.workspaceId);
  check(saveFive.data.currentStep === 2 && fiveDetail.currentStep === 2 && fiveDetail.angleIds.length === 5, "CAMPAIGN_STEP", "Five-angle save did not advance to step 2.");
  const beforeStaleVersion = await primaryFamilies(grant.workspaceId);
  const staleVersion = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: patch(savePartial.data, angleIds.slice(0, 5), 2) });
  expectResponse("stale campaign version is rejected", staleVersion, 409, "CONFLICT");
  compareFamilies("stale campaign version rejection leaves full families unchanged", beforeStaleVersion, await primaryFamilies(grant.workspaceId));
  const saveSix = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: patch(saveFive.data, angleIds, 2) });
  expectResponse("six selected angles are accepted", saveSix, 200);
  const sixDetail = await readApi(campaignPath, grant.workspaceId);
  check(saveSix.data.currentStep === 2 && sixDetail.currentStep === 2 && sixDetail.angleIds.length === 6, "CAMPAIGN_STEP", "Six-angle save was not retained.");
  workOpen();
  const joined = await sql`select position,angle_id::text as angle_id from planning_campaign_angles where workspace_id=${grant.workspaceId} and campaign_id=${campaignId} order by position`;
  check(joined.length === 6 && joined.every((row, i) => Number(row.position) === i && row.angle_id === angleIds[i]), "CAMPAIGN_JOIN_ORDER", "Persisted campaign-angle join order differs from the requested order.");
  check(fiveDetail.angleIds.every((id, index) => id === angleIds[index]), "CAMPAIGN_ANGLE_CANONICALIZATION", "Uppercase angle UUIDs were not stored in canonical lowercase form.");
  const omittedAngleIdsBody = { ...patch(saveSix.data, angleIds, 2) };
  delete omittedAngleIdsBody.angleIds;
  const omittedAngleIdsSave = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: omittedAngleIdsBody });
  expectResponse("same-audience campaign save may omit angleIds", omittedAngleIdsSave, 200);
  const omittedAngleIdsDetail = await readApi(campaignPath, grant.workspaceId);
  check(omittedAngleIdsDetail.audienceId === audienceA.id && omittedAngleIdsDetail.version === omittedAngleIdsSave.data.version && omittedAngleIdsDetail.audienceSnapshot?.label === audienceA.label && omittedAngleIdsDetail.audienceSnapshot?.version === audienceA.version && JSON.stringify(omittedAngleIdsDetail.angleIds) === JSON.stringify(angleIds), "CAMPAIGN_ANGLE_PRESERVATION", "Omitting angleIds changed the same-audience snapshot or ordered join selection.");
  recordCase("same-audience omitted-angleIds patch preserves snapshot and ordered joins", "pass", { campaignId, version: omittedAngleIdsDetail.version, selectedAngleCount: omittedAngleIdsDetail.angleIds.length });
  const beforePatchReplay = await primaryFamilies(grant.workspaceId);
  const differentPatchBody = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: partialKey, body: { ...partialBody, angleIds: angleIds.slice(0, 3) } });
  expectResponse("same campaign key with different patch payload conflicts", differentPatchBody, 409, "CONFLICT");
  compareFamilies("different campaign patch payload leaves full families unchanged", beforePatchReplay, await primaryFamilies(grant.workspaceId));
  const partialReplay = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: partialKey, body: partialBody });
  expectResponse("campaign partial-save request replays after later updates", partialReplay, 200);
  assert.deepEqual(partialReplay.data, savePartial.data, "Campaign patch replay did not return the original stored response after the campaign changed.");
  compareFamilies("campaign patch replay after later version changes adds no rows", beforePatchReplay, await primaryFamilies(grant.workspaceId));
  const changedObjectiveText = `Native angle replay objective ${suffix}`;
  const objectiveChanged = await request("PATCH", "/api/planning/objective", { workspaceId: grant.workspaceId, key: randomUUID(), body: { expectedVersion: objectiveBefore?.version ?? null, text: changedObjectiveText } });
  objectiveRestorePending = true;
  expectResponse("workspace objective version changes through Planning route", objectiveChanged, 200);
  const objectiveAfter = await readApi("/api/planning/objective", grant.workspaceId);
  check(objectiveAfter.text === changedObjectiveText && objectiveAfter.version > (objectiveBefore?.version ?? 0), "OBJECTIVE_MUTATION", "Planning objective route did not advance its version.");
  const beforeObjectiveReplay = await primaryFamilies(grant.workspaceId);
  const objectiveReplay = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: partialKey, body: partialBody });
  expectResponse("campaign request-only replay after objective version change", objectiveReplay, 200);
  assert.deepEqual(objectiveReplay.data, savePartial.data, "Objective mutation changed the stored campaign patch replay DTO.");
  compareFamilies("objective-version replay leaves all angle/campaign families unchanged", beforeObjectiveReplay, await primaryFamilies(grant.workspaceId));
  if (typeof objectiveBefore?.text === "string") {
    const restored = await request("PATCH", "/api/planning/objective", { workspaceId: grant.workspaceId, key: randomUUID(), body: { expectedVersion: objectiveAfter.version, text: objectiveBefore.text } });
    expectResponse("restore original workspace objective text", restored, 200);
    check(restored.data.text === objectiveBefore.text, "OBJECTIVE_RESTORE", "Original workspace objective text could not be restored.");
  }
  objectiveRestorePending = false;
  recordCase("campaign request-only replay survives objective version change", "pass", { originalCampaignPatchVersion: savePartial.data.version, objectiveVersionBefore: objectiveBefore?.version ?? null, objectiveVersionAfter: objectiveAfter.version, originalTextRestored: typeof objectiveBefore?.text === "string" });

  const beforeAudienceSwitch = await primaryFamilies(grant.workspaceId);
  const wrongAudienceStep = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: { ...patch(omittedAngleIdsSave.data, angleIds, 2), expectedVersion: omittedAngleIdsSave.data.version, audienceId: audienceB.id } });
  expectResponse("changing audience with retained angle selection rejected", wrongAudienceStep, 422, "VALIDATION_ERROR");
  compareFamilies("invalid audience switch with selections leaves all families unchanged", beforeAudienceSwitch, await primaryFamilies(grant.workspaceId));
  const wrongAudienceStepTwo = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: { ...patch(omittedAngleIdsSave.data, [], 2), expectedVersion: omittedAngleIdsSave.data.version, audienceId: audienceB.id } });
  expectResponse("changing audience cannot advance at the same time", wrongAudienceStepTwo, 422, "VALIDATION_ERROR");
  compareFamilies("invalid audience switch with step advance leaves all families unchanged", beforeAudienceSwitch, await primaryFamilies(grant.workspaceId));
  const switched = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: { ...patch(omittedAngleIdsSave.data, [], 1), expectedVersion: omittedAngleIdsSave.data.version, audienceId: audienceB.id } });
  expectResponse("changing audience at first step resets angle selection", switched, 200);
  const switchedDetail = await readApi(campaignPath, grant.workspaceId);
  check(switchedDetail.audienceId === audienceB.id && switchedDetail.audienceSnapshot?.label === audienceB.label && switchedDetail.angleIds.length === 0, "CAMPAIGN_AUDIENCE_RESET", "Changing audience did not reset the snapshot and selected angles.");
  const cleared = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: { ...patch(switched.data, [], 1), expectedVersion: switched.data.version, audienceId: null } });
  expectResponse("clearing audience at first step clears snapshot and joins", cleared, 200);
  const clearedDetail = await readApi(campaignPath, grant.workspaceId);
  check(clearedDetail.audienceId === null && clearedDetail.audienceSnapshot === null && clearedDetail.angleIds.length === 0, "CAMPAIGN_AUDIENCE_RESET", "Clearing audience did not clear snapshot and angle joins.");

  const reattached = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: { ...patch(cleared.data, [], 1), expectedVersion: cleared.data.version, audienceId: audienceA.id } });
  expectResponse("reattach audience before rollback fault proof", reattached, 200);
  const reattachedDetail = await readApi(campaignPath, grant.workspaceId);
  check(reattachedDetail.audienceId === audienceA.id && reattachedDetail.angleIds.length === 0 && reattachedDetail.currentStep === 1, "CAMPAIGN_AUDIENCE_RESET", "Campaign was not safely reattached to an active audience before rollback proof.");
  const restoreSelection = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: patch(reattached.data, angleIds, 2) });
  expectResponse("reattached campaign selects active angles before retention gate", restoreSelection, 200);
  const restoredSelectionDetail = await readApi(campaignPath, grant.workspaceId);
  check(restoredSelectionDetail.angleIds.length === 6 && restoredSelectionDetail.angleIds.every((id, index) => id === angleIds[index]), "CAMPAIGN_ANGLE_RESTORE", "Active campaign selection could not be prepared for retained-angle validation.");
  const retainedArchivedAngle = createdAngles[0];
  workOpen();
  const retainedArchiveResult = await sql`
    update planning_angles set archived_at=clock_timestamp(),version=version+1,updated_at=clock_timestamp()
     where id=${retainedArchivedAngle.id}::uuid and workspace_id=${grant.workspaceId}::uuid
       and audience_id=${audienceA.id}::uuid and created_by=${grant.actorId}::uuid
       and name=${retainedArchivedAngle.name} and version=${retainedArchivedAngle.version} and archived_at is null
     returning id::text,version,archived_at`;
  check(retainedArchiveResult.length === 1, "FIXTURE_PREPARATION", "The exact newly created selected angle could not be safely archived for retained-join validation.");
  const beforeRetainedGate = await primaryFamilies(grant.workspaceId);
  const omittedRetainedBody = { ...patch(restoreSelection.data, angleIds, 2) };
  delete omittedRetainedBody.angleIds;
  const retainedGate = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: omittedRetainedBody });
  expectResponse("advanced step rejects an archived angle retained by omitted selection", retainedGate, 422, "VALIDATION_ERROR");
  compareFamilies("retained archived-angle rejection leaves all families unchanged", beforeRetainedGate, await primaryFamilies(grant.workspaceId));
  const repairSelection = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: patch(restoreSelection.data, angleIds.slice(1), 2) });
  expectResponse("campaign can replace the archived retained angle", repairSelection, 200);
  const repairedSelectionDetail = await readApi(campaignPath, grant.workspaceId);
  check(repairedSelectionDetail.angleIds.length === 5 && repairedSelectionDetail.angleIds.every((id, index) => id === angleIds[index + 1]), "CAMPAIGN_ANGLE_REPAIR", "Campaign did not retain the five remaining active ordered angles.");

  const archivedAudienceList = await request("GET", `/api/planning/angles?audienceId=${replayAudience.id}`, { workspaceId: grant.workspaceId });
  expectResponse("archived audience angle list denied", archivedAudienceList, 404, "NOT_FOUND");

  const beforeRollback = await primaryFamilies(grant.workspaceId);
  const objects = await installRollbackFault(grant.workspaceId);
  try {
    triggerRequestSettled = false;
    const angleFault = await request("POST", "/api/planning/angles", { workspaceId: grant.workspaceId, body: { audienceId: audienceA.id, name: `Rollback angle ${suffix}`, description: "Audit trigger rollback proof." }, key: randomUUID(), onSettled: () => { triggerRequestSettled = true; } });
    check(angleFault.status === 503 && angleFault.code === "FOUNDATION_UNAVAILABLE" && angleFault.message === "Planning is temporarily unavailable for this workspace.", "ROLLBACK_FAULT", "Angle audit fault did not produce the source-defined failure.");
    compareFamilies("angle audit failure rolls back all five row families", beforeRollback, await primaryFamilies(grant.workspaceId));
    recordCase("angle audit rollback returns expected failure", "pass", { httpStatus: angleFault.status, errorCode: angleFault.code });
    const beforePatchFault = await primaryFamilies(grant.workspaceId);
    const current = await readApi(campaignPath, grant.workspaceId);
    triggerRequestSettled = false;
    const patchFault = await request("PATCH", campaignPath, { workspaceId: grant.workspaceId, key: randomUUID(), body: patch(current, angleIds.slice(1), 2), onSettled: () => { triggerRequestSettled = true; } });
    check(patchFault.status === 503 && patchFault.code === "FOUNDATION_UNAVAILABLE" && patchFault.message === "Planning is temporarily unavailable for this workspace.", "ROLLBACK_FAULT", "Campaign update audit fault did not produce the source-defined failure.");
    compareFamilies("campaign update audit failure rolls back all five row families", beforePatchFault, await primaryFamilies(grant.workspaceId));
    recordCase("campaign update audit rollback returns expected failure", "pass", { httpStatus: patchFault.status, errorCode: patchFault.code });
  } catch (error) {
    if (!triggerRequestSettled) holdLatched = true;
    throw error;
  } finally {
    if (triggerRequestSettled) await cleanupRollbackFault(objects);
    else holdLatched = true;
  }

  const finishedAt = new Date().toISOString();
  return {
    schema: "slowlane-campaign-angles-native-result/v1", runId, grantSha256: grantDigest,
    fixtureCommit: grant.fixtureCommit, fixtureSha256: grant.fixtureSha256, runnerSha256: grant.runnerSha256,
    applicationHarnessCommit: grant.applicationHarnessCommit, applicationSource: grant.applicationSource,
    applicationSourceFile: grant.applicationSourceFile, appOrigin: APP_ORIGIN,
    database: { oid: databaseIdentity.database_oid, name: databaseIdentity.database_name, owner: databaseIdentity.database_owner, postmaster: databaseIdentity.postmaster },
    primaryWorkspaceId: grant.workspaceId, foreignWorkspaceId: grant.foreignWorkspaceId, actorId: grant.actorId,
    createdAudienceIds: [audienceA.id, audienceB.id, replayAudience.id, foreignAudience.id], uiAudienceId: audienceA.id,
    createdAngleIds: [...createdAngles.map((row) => row.id), crossAudience.data.id, foreignAngle.data.id, replayCreate.data.id, archivedReplayCreate.data.id],
    createdCampaignIds: [campaignId, replayCampaignId], syntheticAngleCount: createdAngles.length + 4, syntheticAudienceCount: 4, syntheticCampaignCount: 2,
    cases, startedAt: new Date(startedAt).toISOString(), finishedAt, elapsedMs: Date.now() - startedAt,
    triggerCleanupAcknowledged, rollbackObjects: rollbackObjectEvidence ?? rollbackObjectNames, status: "pass",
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
  const file = path.join(directory, `campaign-angles-native-${runId}.json`);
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
    if (objectiveRestorePending) holdLatched = true;
    cleanupDeadline ??= workDeadline ? Math.min(workDeadline + CLEANUP_BUDGET_MS, performance.now() + CLEANUP_BUDGET_MS) : (performance.now() + CLEANUP_BUDGET_MS);
  }
  const cleanup = await closeResources();
  const status = holdLatched || (triggerObjectsCreated && !triggerCleanupAcknowledged) || Object.values(cleanup).some((item) => !item.acknowledged) ? "hold" : failure ? "failed" : "pass";
  result = {
    ...(result ?? {}),
    schema: "slowlane-campaign-angles-native-result/v1",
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
    objectiveRestorePending,
    status,
  };
  try {
    const reportPath = writePrivateResult(result);
    process.stdout.write(`${JSON.stringify({ report: reportPath, status, caseCount: cases.length, elapsedMs: result.elapsedMs })}\n`);
  } catch (writeError) {
    process.stderr.write(`Could not write private campaign-angles evidence: ${writeError?.message ?? "unknown error"}\n`);
    process.exitCode = 1;
    return;
  }
  if (status !== "pass") process.exitCode = 1;
}

if (process.argv.includes("--check")) {
  process.stdout.write("campaign-angles native fixture syntax and import graph are valid\n");
} else {
  await main();
}
