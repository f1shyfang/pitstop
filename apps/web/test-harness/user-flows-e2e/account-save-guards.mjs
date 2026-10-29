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
const REPORT_RESERVE_MS = 2_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FIXTURE_PATH = fileURLToPath(import.meta.url);
const FIXTURE_REPOSITORY = path.resolve(path.dirname(FIXTURE_PATH), "../../../..");
const RUN_ID = randomUUID();
const cases = [];
const apiResponses = [];
let grant;
let grantDigest;
let sql;
let ownerContext;
let outsiderContext;
let startedAt;
let absoluteDeadline;
let workDeadline;
let cleanupDeadline;
let resourceCleanupDeadline;
let authorityValidated = false;
let holdLatched = false;

function sha256(value) { return createHash("sha256").update(value).digest("hex"); }
function fail(code, message) { const error = new Error(message); error.code = code; throw error; }
function workOpen() {
  if (holdLatched) fail("HOLD", "The fixture is latched in HOLD.");
  if (workDeadline && performance.now() >= workDeadline) fail("WORK_DEADLINE", "The bounded fixture work deadline expired.");
}
async function awaitWork(operation, label) {
  workOpen();
  const remaining = Math.floor(workDeadline - performance.now());
  if (remaining <= 0) { holdLatched = true; fail("HOLD", `${label} reached the shared work deadline with unsettled work.`); }
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => { holdLatched = true; const error = new Error(`${label} did not settle before the shared work deadline.`); error.code = "HOLD"; reject(error); }, remaining);
  });
  try { return await Promise.race([operation, deadline]); }
  finally { if (timer) clearTimeout(timer); }
}
function check(condition, code, message) { workOpen(); if (!condition) fail(code, message); }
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
  workOpen();
  const remaining = Math.max(1, Math.floor(workDeadline - performance.now()));
  const result = spawnSync("/usr/local/bin/git", args, {
    cwd: repository,
    env: { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "C", LC_ALL: "C" },
    encoding: "utf8", timeout: Math.min(8_000, remaining), maxBuffer: 1_000_000,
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
  const consumedPath = `${grantPath}.consumed`;
  const consumedFd = fs.openSync(consumedPath, "wx", 0o600);
  try { fs.writeFileSync(consumedFd, `${JSON.stringify({ schema: "slowlane-account-save-guards-consumed/v1", runId: RUN_ID, grantSha256: grantDigest, consumedAt: new Date().toISOString() })}\n`, "utf8"); fs.fsyncSync(consumedFd); }
  finally { fs.closeSync(consumedFd); }
  privateFile(consumedPath, 0o600);
  authorityValidated = true;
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
  const requestTimeout = Math.max(1, Math.min(REQUEST_TIMEOUT_MS, Math.floor(workDeadline - performance.now())));
  const response = await awaitWork(context.fetch(url.toString(), {
    method, headers, ...(body === undefined ? {} : { data: body }), timeout: requestTimeout, maxRedirects: 0,
  }).catch(() => { holdLatched = true; fail("REQUEST_UNCERTAIN", `The ${method} ${url.pathname} request did not settle within its bounded transport window.`); }), `${method} ${url.pathname} request`);
  workOpen();
  let envelope;
  try { envelope = await awaitWork(response.json(), `${method} ${url.pathname} response parsing`); }
  catch (error) { if (error?.code === "HOLD") throw error; fail("API_ENVELOPE", `${method} ${url.pathname} returned an unreadable JSON response.`); }
  const status = response.status();
  if (!envelope || typeof envelope !== "object" || Array.isArray(envelope)) fail("API_ENVELOPE", `${method} ${url.pathname} returned an invalid response envelope.`);
  const requestId = status >= 400 ? envelope.error?.requestId : envelope.meta?.requestId;
  if (typeof requestId !== "string" || !UUID_RE.test(requestId)) fail("API_ENVELOPE", `${method} ${url.pathname} omitted its request ID.`);
  if (status >= 400) {
    const errorKeys = envelope.error && typeof envelope.error === "object" && !Array.isArray(envelope.error) ? Object.keys(envelope.error).sort() : [];
    const expectedErrorKeys = ["code", "message", "requestId"];
    if (Object.keys(envelope).sort().join("\0") !== "error" || ![expectedErrorKeys, [...expectedErrorKeys, "fields"].sort()].some((keys) => keys.join("\0") === errorKeys.join("\0")) || typeof envelope.error.code !== "string" || typeof envelope.error.message !== "string") fail("API_ENVELOPE", `${method} ${url.pathname} returned a malformed error envelope.`);
    if (envelope.error.fields !== undefined && (!envelope.error.fields || typeof envelope.error.fields !== "object" || Array.isArray(envelope.error.fields) || Object.values(envelope.error.fields).some((value) => typeof value !== "string"))) fail("API_ENVELOPE", `${method} ${url.pathname} returned malformed field errors.`);
  } else if (Object.keys(envelope).sort().join("\0") !== ["data", "meta"].join("\0") || !envelope.meta || Object.keys(envelope.meta).sort().join("\0") !== "requestId") fail("API_ENVELOPE", `${method} ${url.pathname} returned a malformed success envelope.`);
  apiResponses.push({ method, path: url.pathname, status, requestId, errorCode: envelope.error?.code ?? null, errorFields: envelope.error?.fields ?? null, responseEnvelope: envelope });
  return { method, path: url.pathname, status, code: envelope.error?.code ?? null, requestId, data: envelope.data, error: envelope.error ?? null, meta: envelope.meta ?? null, envelope };
}
function record(name, response, expectedStatus, expectedCode = null) {
  check(response.status === expectedStatus && (expectedCode === null || response.code === expectedCode), "API_CONTRACT", `${name} returned an unexpected status or error code.`);
  cases.push({ name, status: "pass", method: response.method, path: response.path, httpStatus: response.status, requestId: response.requestId, errorCode: response.code, errorFields: response.error?.fields ?? null, responseEnvelope: response.envelope });
}
async function readApi(endpoint) {
  const response = await request(ownerContext, "GET", endpoint);
  check(response.status === 200, "READBACK", `GET ${response.path} returned ${response.status}.`);
  return response.data;
}
async function attestDatabase() {
  const postgres = createRequire(POSTGRES_PACKAGE)("postgres");
  sql = postgres(DATABASE_URL, { max: 1, prepare: false, connect_timeout: 5, idle_timeout: 0, lifetime: 0, connection: { statement_timeout: 4_000, lock_timeout: 2_000 } });
  const [identity] = await awaitWork(sql`select d.oid::text as oid, current_database() as database_name, pg_get_userbyid(d.datdba) as owner, current_user, session_user, current_schema() as schema_name, inet_server_addr()::text as address, inet_server_port() as port, current_setting('server_version_num') as version, pg_postmaster_start_time()::text as postmaster from pg_database d where d.datname=current_database()`, "PostgreSQL target attestation");
  check(identity?.oid === DATABASE_OID && identity.database_name === "slowlane_test_user_flows_20261029" && identity.owner === EXPECTED_DB_ROLE && identity.current_user === EXPECTED_DB_ROLE && identity.session_user === EXPECTED_DB_ROLE && identity.schema_name === "public" && identity.address === "172.17.0.2/32" && identity.port === 5432 && identity.version === "180006" && identity.postmaster === POSTMASTER, "DATABASE_TARGET", "PostgreSQL identity differs from the fixed local target.");
  const members = await awaitWork(sql`select w.id::text as workspace_id,w.owner_user_id::text as owner_id,m.user_id::text as member_id,(w.owner_user_id=m.user_id) as owner_membership from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=${WORKSPACE_ID}::uuid and w.owner_user_id=${grant.ownerActorId}::uuid and m.user_id=${grant.ownerActorId}::uuid`, "PostgreSQL owner membership proof");
  check(members.length === 1 && members[0].owner_membership === true, "DATABASE_MEMBERSHIP", "The granted owner does not own and belong to the fixed workspace.");
  const outsiderMemberships = await awaitWork(sql`select count(*)::int as count from identity_memberships where workspace_id=${WORKSPACE_ID}::uuid and user_id=${grant.outsiderActorId}::uuid`, "PostgreSQL outsider membership proof");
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
  const [campaigns, angleJoins, accountJoins, receipts, audits, publishingAccounts, credentialVault] = await awaitWork(Promise.all([
    sql`select to_jsonb(c) as row_data from planning_campaigns c where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select to_jsonb(a) as row_data from planning_campaign_angles a where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,position,angle_id`,
    sql`select to_jsonb(a) as row_data from planning_campaign_accounts a where workspace_id=${WORKSPACE_ID}::uuid order by campaign_id,kind,account_id`,
    sql`select to_jsonb(r) as row_data from planning_idempotency r where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select id::text,workspace_id::text,actor_user_id::text,actor_kind,action,target_type,target_id,metadata::text as metadata_json,created_at::text from identity_audit_events where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select id::text,workspace_id::text,provider,provider_subject,display_name,handle,status,granted_scopes,mode_capabilities,credential_id::text,created_at::text,updated_at::text from publishing_accounts where workspace_id=${WORKSPACE_ID}::uuid order by id`,
    sql`select id::text,workspace_id::text,provider,purpose,subject_ref,key_id,payload_version,expires_at::text,revoked_at::text,revision,created_at::text,updated_at::text from publishing_credential_vault where workspace_id=${WORKSPACE_ID}::uuid order by id`,
  ]), "PostgreSQL projected family snapshot");
  return {
    planning_campaigns: campaigns.map((row) => row.row_data),
    planning_campaign_angles: angleJoins.map((row) => row.row_data),
    planning_campaign_accounts: accountJoins.map((row) => row.row_data),
    planning_idempotency: receipts.map((row) => row.row_data),
    identity_audit_events: audits.map(({ metadata_json, ...row }) => ({ ...row, metadata_sha256: sha256(metadata_json) })),
    publishing_accounts: publishingAccounts.map(({ id, workspace_id, ...metadata }) => ({ id, workspace_id, metadata_sha256: sha256(JSON.stringify(metadata)) })),
    publishing_credential_vault: credentialVault.map(({ id, workspace_id, ...metadata }) => ({ id, workspace_id, metadata_sha256: sha256(JSON.stringify(metadata)) })),
  };
}
async function unchanged(name, before) {
  const after = await projectedFamilies();
  assert.deepEqual(after, before, `${name} changed a projected campaign, account-join, receipt, or audit family.`);
  cases.push({ name, status: "pass", familyCounts: Object.fromEntries(Object.entries(before).map(([family, rows]) => [family, rows.length])), projectedFamiliesUnchanged: true });
}
function familyKey(name, row) {
  if (["planning_campaigns", "planning_idempotency", "identity_audit_events", "publishing_accounts", "publishing_credential_vault"].includes(name)) return row.id;
  if (name === "planning_campaign_angles") return `${row.workspace_id}:${row.campaign_id}:${row.angle_id}`;
  if (name === "planning_campaign_accounts") return `${row.workspace_id}:${row.campaign_id}:${row.kind}:${row.account_id}`;
  fail("FIXTURE_INTERNAL", `Unknown projected family ${name}.`);
}
function familyDelta(before, after) {
  return Object.fromEntries(Object.keys(before).map((name) => {
    const oldRows = new Map(before[name].map((row) => [familyKey(name, row), row]));
    const newRows = new Map(after[name].map((row) => [familyKey(name, row), row]));
    return [name, {
      added: [...newRows].filter(([key]) => !oldRows.has(key)).map(([, row]) => row),
      removed: [...oldRows].filter(([key]) => !newRows.has(key)).map(([, row]) => row),
      changed: [...newRows].filter(([key, row]) => oldRows.has(key) && !isDeepEqual(row, oldRows.get(key))).map(([, row]) => row),
    }];
  }));
}
function isDeepEqual(left, right) { return JSON.stringify(left) === JSON.stringify(right); }
function assertOnlyExpectedDelta(name, before, after, { campaignId, createKey, patchKey, allowCampaignUpdate = false }) {
  const delta = familyDelta(before, after);
  const campaignChanges = delta.planning_campaigns;
  check(campaignChanges.removed.length === 0, "DB_DELTA", `${name} deleted a campaign row.`);
  check(campaignChanges.added.length === (allowCampaignUpdate ? 0 : 1) && (allowCampaignUpdate || campaignChanges.added[0]?.id === campaignId), "DB_DELTA", `${name} did not add exactly the expected campaign row.`);
  check(campaignChanges.changed.length === (allowCampaignUpdate ? 1 : 0) && (!allowCampaignUpdate || campaignChanges.changed[0]?.id === campaignId), "DB_DELTA", `${name} changed an unexpected campaign row.`);
  for (const family of ["planning_campaign_angles", "planning_campaign_accounts", "publishing_accounts", "publishing_credential_vault"]) check(delta[family].added.length === 0 && delta[family].removed.length === 0 && delta[family].changed.length === 0, "DB_DELTA", `${name} changed ${family}.`);
  check(delta.planning_idempotency.added.length === 1 && delta.planning_idempotency.removed.length === 0 && delta.planning_idempotency.changed.length === 0, "DB_DELTA", `${name} did not add exactly one immutable receipt.`);
  const receipt = delta.planning_idempotency.added[0];
  check(receipt && (patchKey ? receipt.operation === `campaign.${campaignId}.patch` && receipt.key === patchKey : receipt.operation === "campaign.create" && receipt.key === createKey), "DB_DELTA", `${name} added a receipt with the wrong operation or key.`);
  check(delta.identity_audit_events.added.length === 1 && delta.identity_audit_events.removed.length === 0 && delta.identity_audit_events.changed.length === 0, "DB_DELTA", `${name} did not add exactly one immutable audit event.`);
  const audit = delta.identity_audit_events.added[0];
  check(audit.target_id === campaignId && audit.actor_user_id === grant.ownerActorId && audit.action === (patchKey ? "planning.campaign.updated" : "planning.campaign.created"), "DB_DELTA", `${name} added an audit event with the wrong action or target.`);
  return Object.fromEntries(Object.entries(delta).map(([family, changes]) => [family, {
    added: changes.added.length, removed: changes.removed.length, changed: changes.changed.length,
  }]));
}
async function requireDenial(name, response, status, code, before) {
  record(name, response, status, code);
  if (name.startsWith("nonexistent Publishing row")) check(response.error?.fields?.accountRefs === "Choose an available connected account.", "API_FIELDS", `${name} did not report the missing accountRefs field contract.`);
  await unchanged(`${name} leaves projected database families unchanged`, before);
}
async function runAcceptance() {
  const workStarted = performance.now();
  startedAt = Date.now();
  absoluteDeadline = workStarted + ABSOLUTE_BUDGET_MS;
  workDeadline = workStarted + WORK_BUDGET_MS;
  const expiresAt = validateGrant();
  const expiryDeadline = performance.now() + Math.max(0, expiresAt - Date.now());
  workDeadline = Math.min(workStarted + WORK_BUDGET_MS, expiryDeadline - CLEANUP_BUDGET_MS);
  cleanupDeadline = Math.min(absoluteDeadline, expiryDeadline);
  resourceCleanupDeadline = cleanupDeadline - REPORT_RESERVE_MS;
  workOpen();
  await awaitWork(attestDatabase(), "PostgreSQL target attestation and membership proof");
  const { request: playwrightRequest } = await awaitWork(Promise.resolve().then(() => createRequire(PLAYWRIGHT_PACKAGE)("playwright")), "Playwright request API loading");
  ownerContext = await awaitWork(playwrightRequest.newContext({ extraHTTPHeaders: { Cookie: "sl_user_flows_subject=owner" } }), "owner API context creation");
  outsiderContext = await awaitWork(playwrightRequest.newContext({ extraHTTPHeaders: { Cookie: "sl_user_flows_subject=outsider" } }), "outsider API context creation");
  await attestActors();

  const organic = await readApi(`/api/planning/accounts?kind=organic&workspaceId=${WORKSPACE_ID}`);
  check(organic?.available === true && Array.isArray(organic.items) && organic.items.length === 0, "ORGANIC_READ", "The real organic account source must be available with an empty result.");
  const audiences = await readApi(`/api/planning/audiences?workspaceId=${WORKSPACE_ID}`);
  check(Array.isArray(audiences?.items) && audiences.items.some((item) => item.id === ACTIVE_AUDIENCE_ID && item.active === true), "AUDIENCE_READ", "The specified audience must be confirmed active through the actual Planning API.");
  const organicCount = await awaitWork(sql`select count(*)::int as count from publishing_accounts where workspace_id=${WORKSPACE_ID}::uuid`, "Publishing account row count");
  const credentialMetadataCount = await awaitWork(sql`select count(*)::int as count from publishing_credential_vault where workspace_id=${WORKSPACE_ID}::uuid`, "Publishing credential metadata row count");
  check(organicCount[0]?.count === 0, "ORGANIC_READ", "The fixed workspace contains a Publishing account row; no fake ready account is permitted.");
  cases.push({ name: "actual organic source is available and empty", status: "pass", available: organic.available, itemCount: organic.items.length, sqlPublishingAccountRows: organicCount[0].count, sqlCredentialMetadataRows: credentialMetadataCount[0].count });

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
  const newCreateAudits = afterCreate.identity_audit_events.filter((row) => row.target_id === campaignId && row.action === "planning.campaign.created" && row.actor_user_id === grant.ownerActorId);
  check(newCampaigns.length === 1 && newCampaigns[0].id === campaignId && newCreateReceipts.length === 1 && newCreateAudits.length === 1, "CAMPAIGN_CREATE", "POST did not produce exactly one campaign, receipt, and audit row.");
  check(newCreateReceipts[0].result?.id === campaignId && Number(newCreateReceipts[0].result.version) === 1 && newCreateAudits[0].target_type === "campaign", "CAMPAIGN_CREATE", "POST receipt or audit did not point to the returned version-1 campaign.");
  const createDelta = assertOnlyExpectedDelta("empty campaign POST", beforeCreate, afterCreate, { campaignId, createKey });
  cases.push({ name: "POST persists exactly one fresh draft, receipt, and audit", status: "pass", campaignId, version: Number(newCampaigns[0].version), receiptCount: newCreateReceipts.length, auditCount: newCreateAudits.length, familyDelta: createDelta });

  const patchKey = randomUUID();
  const acceptedBody = { expectedVersion: 1, accountRefs: [], audienceId: null, objectiveText: "A valid native account-save guard draft objective", currentStep: 1 };
  const patched = await request(ownerContext, "PATCH", `/api/planning/campaigns/${campaignId}?workspaceId=${WORKSPACE_ID}`, { body: acceptedBody, key: patchKey });
  record("legacy owner campaign save", patched, 200);
  check(patched.data?.id === campaignId && patched.data.version === 2 && patched.data.state === "draft" && patched.data.currentStep === 1 && patched.data.audienceId === null && patched.data.objectiveText === acceptedBody.objectiveText, "CAMPAIGN_PATCH", "Accepted owner PATCH did not return the expected version-2 draft.");
  const afterPatch = await projectedFamilies();
  const campaignRow = afterPatch.planning_campaigns.find((row) => row.id === campaignId);
  const patchReceipts = afterPatch.planning_idempotency.filter((row) => row.workspace_id === WORKSPACE_ID && row.actor_id === grant.ownerActorId && row.operation === `campaign.${campaignId}.patch` && row.key === patchKey);
  const patchAudits = afterPatch.identity_audit_events.filter((row) => row.target_id === campaignId && row.action === "planning.campaign.updated" && row.actor_user_id === grant.ownerActorId);
  check(campaignRow && Number(campaignRow.version) === 2 && campaignRow.objective_text === acceptedBody.objectiveText && campaignRow.audience_id === null && Number(campaignRow.current_step) === 1 && patchReceipts.length === 1 && patchAudits.length === 1, "CAMPAIGN_PATCH", "Accepted PATCH did not persist exactly one version-2 campaign, receipt, and audit.");
  check(patchReceipts[0].result?.id === campaignId && Number(patchReceipts[0].result.version) === 2 && patchAudits[0].target_type === "campaign", "CAMPAIGN_PATCH", "Accepted PATCH receipt or audit did not point to the returned version-2 campaign.");
  const patchDelta = assertOnlyExpectedDelta("accepted owner PATCH", afterCreate, afterPatch, { campaignId, patchKey, allowCampaignUpdate: true });
  cases.push({ name: "accepted PATCH persists the single applied version", status: "pass", campaignId, version: 2, receiptCount: patchReceipts.length, auditCount: patchAudits.length, familyDelta: patchDelta });

  const beforeReplay = await projectedFamilies();
  const replay = await request(ownerContext, "PATCH", `/api/planning/campaigns/${campaignId}?workspaceId=${WORKSPACE_ID}`, { body: acceptedBody, key: patchKey });
  record("exact same-key PATCH replay", replay, 200);
  assert.deepEqual(replay.data, patched.data, "Exact PATCH replay did not return the exact original DTO.");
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
  const auditRows = final.identity_audit_events.filter((row) => row.target_id === campaignId && ["planning.campaign.created", "planning.campaign.updated"].includes(row.action) && row.actor_user_id === grant.ownerActorId);
  check(finalCampaignRows.length === 1 && Number(finalCampaignRows[0].version) === 2 && receiptRows.length === 2 && auditRows.length === 2, "FINAL_COUNTS", "Final campaign, receipt, or audit counts differ from the one-create/one-applied-patch cap.");
  check(cases.filter((item) => item.name === "empty campaign create").length === 1 && cases.filter((item) => item.name === "legacy owner campaign save").length === 1 && cases.filter((item) => item.name === "exact same-key PATCH replay").length === 1, "FIXTURE_BUDGET", "Mutation budget was exceeded.");
  cases.push({ name: "final mutation caps and persisted row counts", status: "pass", campaignRows: finalCampaignRows.length, appliedReceipts: receiptRows.length, auditRows: auditRows.length, acceptedPatchReplayCount: 1, denialCount: 8 });
  return { campaignId, workspaceId: WORKSPACE_ID, cases };
}
async function closeResources() {
  cleanupDeadline = Math.min(cleanupDeadline ?? Number.POSITIVE_INFINITY, performance.now() + CLEANUP_BUDGET_MS, absoluteDeadline ?? Number.POSITIVE_INFINITY);
  resourceCleanupDeadline = cleanupDeadline - REPORT_RESERVE_MS;
  const cleanup = {};
  for (const [name, resource, close] of [
    ["ownerRequestContext", ownerContext, (value) => value.dispose()],
    ["outsiderRequestContext", outsiderContext, (value) => value.dispose()],
    ["postgres", sql, (value, remaining) => value.end({ timeout: Math.max(1, Math.min(5, Math.floor(remaining / 1000))) })],
  ]) {
    if (!resource) { cleanup[name] = { acknowledged: true, skipped: true }; continue; }
    const remaining = Math.floor(resourceCleanupDeadline - performance.now());
    if (remaining <= 0) { cleanup[name] = { acknowledged: false }; holdLatched = true; continue; }
    let timer;
    try {
      cleanup[name] = await Promise.race([
        Promise.resolve().then(() => close(resource, remaining)).then(() => ({ acknowledged: true }), () => ({ acknowledged: false })),
        new Promise((resolve) => { timer = setTimeout(() => resolve({ acknowledged: false }), remaining); }),
      ]);
      if (performance.now() > resourceCleanupDeadline) cleanup[name] = { acknowledged: false };
    } catch { cleanup[name] = { acknowledged: false }; }
    finally { if (timer) clearTimeout(timer); }
    if (!cleanup[name].acknowledged) holdLatched = true;
  }
  return cleanup;
}
function assertPrivateReportDirectory(directory) {
  const before = fs.lstatSync(directory);
  const real = fs.realpathSync(directory);
  const after = fs.lstatSync(real);
  if (!before.isDirectory() || before.isSymbolicLink() || real !== directory || after.isSymbolicLink() || after.uid !== process.getuid() || (after.mode & 0o777) !== 0o700) fail("REPORT_AUTHORITY", "The granted report directory is no longer an owned physical mode-0700 directory.");
}
function writeReport(result) {
  if (!authorityValidated || !grant?.outputDir) return { path: null, acknowledged: false, failure: "No validated output directory was granted." };
  const reportPath = path.join(grant.outputDir, `account-save-guards-${RUN_ID}.json`);
  let created = false;
  const serialize = (value) => `${JSON.stringify(value, null, 2)}\n`;
  const write = (value, flag) => {
    const fd = fs.openSync(reportPath, flag, 0o600);
    if (flag === "wx") created = true;
    try { fs.writeFileSync(fd, serialize(value), "utf8"); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  };
  try {
    assertPrivateReportDirectory(grant.outputDir);
    if (performance.now() >= cleanupDeadline) holdLatched = true;
    write(result, "wx");
    const st = fs.lstatSync(reportPath);
    if (!st.isFile() || st.isSymbolicLink() || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o600) fail("REPORT_AUTHORITY", "The result file failed its private mode-0600 check.");
    if (performance.now() >= cleanupDeadline) holdLatched = true;
    if (holdLatched && result.status !== "hold") {
      write({ ...result, status: "hold", failure: result.failure ?? { code: "REPORT_DEADLINE", message: "The shared cleanup/report deadline was exceeded." } }, "w");
      return { path: reportPath, acknowledged: true, status: "hold" };
    }
    return { path: reportPath, acknowledged: true, status: result.status };
  } catch (error) {
    holdLatched = true;
    if (created) {
      try {
        const reportFailure = { code: "REPORT_UNCERTAIN", message: String(error?.message ?? "The report write did not settle safely.").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 160) };
        write({ ...result, status: "hold", failure: result.failure ?? reportFailure, reportFailure }, "w");
        return { path: reportPath, acknowledged: true, status: "hold" };
      } catch { /* Keep this run-owned path for Root inspection. */ }
    }
    return { path: null, acknowledged: false, status: "hold", failure: String(error?.message ?? "Private report write failed.").slice(0, 160) };
  }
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
  let status = holdLatched || Object.values(cleanup).some((entry) => !entry.acknowledged) ? "hold" : failure ? "failed" : "pass";
  const report = {
    schema: "slowlane-account-save-guards-result/v1", runId: RUN_ID,
    grantSha256: grantDigest ?? null, fixtureCommit: grant?.fixtureCommit ?? null, fixtureSha256: grant?.fixtureSha256 ?? null,
    applicationHarnessCommit: grant?.applicationHarnessCommit ?? null, productionCommit: grant?.productionCommit ?? null,
    workspaceId: WORKSPACE_ID, ownerActorId: grant?.ownerActorId ?? null, outsiderActorId: grant?.outsiderActorId ?? null,
    startedAt: startedAt ? new Date(startedAt).toISOString() : new Date().toISOString(), finishedAt: new Date().toISOString(),
    elapsedMs: startedAt ? Date.now() - startedAt : 0, cases, apiResponses, cleanup, failure, status,
  };
  const written = writeReport(report);
  if (!written.acknowledged) {
    const reportFailure = { code: "REPORT_UNCERTAIN", message: String(written.failure ?? "Private report write failed.").replace(/https?:\/\/[^\s"'<>]+/gi, "[url]").replace(/\b(cookie|token|secret|authorization|password|credential|key)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]").replace(/[\r\n\t\x00-\x1f\x7f]/g, " ").slice(0, 160) };
    process.stderr.write(`${JSON.stringify({ report: null, status: "hold", failure, reportFailure })}\n`);
    process.exitCode = 1;
    return;
  }
  if (written.status === "hold") status = "hold";
  process.stdout.write(`${JSON.stringify({ report: written.path, status, caseCount: cases.length, elapsedMs: report.elapsedMs })}\n`);
  if (status !== "pass") process.exitCode = 1;
}

if (process.argv.includes("--check")) {
  process.stdout.write("account-save guard fixture syntax and import graph are valid\n");
} else {
  await main();
}
