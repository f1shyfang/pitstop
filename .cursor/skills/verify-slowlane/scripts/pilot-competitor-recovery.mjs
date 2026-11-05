#!/usr/bin/env node
// Owner recovery proof. This script is intentionally opt-in and has no mocked
// app route, fixture setter, provider configuration, or production credentials.
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

process.umask(0o077);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const runPath = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !path.isAbsolute(process.argv[2])) throw new Error('Pass an absolute isolated run manifest path.');
if (!process.env.VERIFY_TOOLS_DIR || !path.isAbsolute(process.env.VERIFY_TOOLS_DIR)) throw new Error('VERIFY_TOOLS_DIR must select the reviewed private E2E tools directory.');
const toolsDir = await realpath(process.env.VERIFY_TOOLS_DIR);
if (toolsDir !== await realpath('/tmp/mvp-workspace-response-loss-browser-20261105/e2e-tools')) throw new Error('Only the reviewed private two-key adapter is permitted.');
const require = createRequire(path.join(toolsDir, 'package.json'));
const { createClerkClient } = require('@clerk/backend');
const postgres = require('postgres');
const { chromium, expect } = require('@playwright/test');
const { loadAppEnvironment } = await import(pathToFileURL(path.join(toolsDir, 'scripts/env.mjs')).href);

const evidence = path.dirname(runPath);
const run = { status: 'failed', stages: [], requests: [], actions: [], cleanup: { clerk: 'pending', local: 'pending' }, emptyInventoryOnly: true, historicalComposition: 'disclosed f7234fd22a49b04c0d1dac0c5101845afeca6333 fixture' };
let state, clerk, browser, context, page, fixturePath, fixtureClaimed = false, fixtureConflict = false, signedIn = false;
let actor = { purpose: 'pilot-competitor-recovery', userId: null, organizationId: null, organizationOwnerId: null, sessionId: null };
let mutationUnknown = false, lifecycleUnknown = false, fixtureProvisioningUnknown = false;
let failureStage = 'preflight';
const requestLedger = new WeakMap();
const trackedTasks = new Set();
let recoveryWrite = Promise.resolve();

async function privateJson(file, value, exclusive = false) {
  if (exclusive) {
    const h = await open(file, 'wx', 0o600); fixtureClaimed = true;
    try { await h.writeFile(`${JSON.stringify(value, null, 2)}\n`); await h.sync(); } finally { await h.close(); }
    await chmod(file, 0o600); const dir = await open(path.dirname(file), 'r'); try { await dir.sync(); } finally { await dir.close(); } return;
  }
  const temp = `${file}.tmp-${process.pid}`;
  const h = await open(temp, 'wx', 0o600);
  try { await h.writeFile(`${JSON.stringify(value, null, 2)}\n`); await h.sync(); } finally { await h.close(); }
  await chmod(temp, 0o600); await rename(temp, file); await chmod(file, 0o600);
  const dir = await open(path.dirname(file), 'r'); try { await dir.sync(); } finally { await dir.close(); }
}
function track(promise) { const task = Promise.resolve(promise).then(value => ({ ok: true, value }), error => ({ ok: false, error })); trackedTasks.add(task); task.finally(() => trackedTasks.delete(task)); return task; }
async function bounded(promise, timeoutMs = 30_000) {
  const observed = track(promise); let timer;
  try {
    const result = await Promise.race([observed, new Promise(resolve => { timer = setTimeout(() => resolve({ ok: false, error: new Error('Bounded operation timed out.') }), timeoutMs); })]);
    if (!result.ok) throw result.error;
    return result.value;
  } finally { clearTimeout(timer); }
}
function persistRequestLedger() {
  // Serialize writes so a newly observed request cannot overwrite an older
  // unresolved intent or race another atomic rename.
  recoveryWrite = recoveryWrite.then(() => privateJson(path.join(evidence, 'clerk-fixture-recovery.json'), { ...actor, requests: run.requests.map(r => ({ ...r })), lifecycleUnknown })).catch(() => { mutationUnknown = true; });
  track(recoveryWrite);
}
function bootstrapCommitObserved(entry) {
  return entry.method === 'POST' && entry.path === '/api/identity/bootstrap' && entry.status === 200 && entry.serverOutcome === 'committed-before-response';
}
function observeMutationResponse(entry, status) {
  entry.status = status;
  if (entry.method === 'POST' && entry.path === '/api/identity/bootstrap' && status === 200) {
    // bootstrap() awaits actor provisioning and bootstrapWithDb's transaction;
    // identityRoute awaits that handler before constructing its JSON 200.
    // This proves this exact request's server work committed, not body delivery.
    entry.serverOutcome = 'committed-before-response';
    entry.state = 'settled';
  } else if (status >= 500) {
    entry.serverOutcome = 'unknown'; entry.state = 'unknown'; mutationUnknown = true;
  } else {
    entry.serverOutcome = 'response-observed-awaiting-finish';
  }
}
async function drain(timeoutMs = 10_000) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const pending = [...trackedTasks];
    if (!pending.length && run.requests.every(r => r.state === 'settled')) return true;
    if (pending.length) await Promise.race([Promise.allSettled(pending), new Promise(resolve => setTimeout(resolve, 50))]);
    else await new Promise(resolve => setTimeout(resolve, 50));
  }
  mutationUnknown = true; return false;
}
function control(verb) {
  return execFileSync('python3', [path.join(root, '.cursor/skills/verify-slowlane/scripts/control.py'), verb, runPath], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
}
function lifecycle(phase) {
  lifecycleUnknown = true;
  const result = execFileSync('python3', [path.join(root, '.cursor/skills/verify-slowlane/scripts/pilot-recovery-lifecycle.py'), phase, runPath], { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  lifecycleUnknown = false; return result;
}
function safeError(error) { return { name: /^[A-Za-z][A-Za-z0-9]{0,31}$/u.test(error?.name || '') ? error.name : 'Error', message: 'Journey failed; inspect private redacted evidence and run logs.' }; }
async function action(name, fn) { run.actions.push({ name, phase: 'before', path: new URL(page.url()).pathname }); await fn(); run.actions.push({ name, phase: 'after', path: new URL(page.url()).pathname }); }
async function pageEvidence(name) {
  if (!page || !state || !signedIn || !actor.userId || new URL(page.url()).origin !== state.url || !/^\/(?:settings\/workspaces|brand)\/?$/u.test(new URL(page.url()).pathname)) return;
  const subject = await bounded(page.evaluate(() => globalThis.Clerk?.user?.id || globalThis.Clerk?.client?.user?.id || null)).catch(() => null);
  if (subject !== actor.userId) return;
  const png = path.join(evidence, `${name}.png`); await page.screenshot({ path: png, fullPage: true }); await chmod(png, 0o600);
  const aria = path.join(evidence, `${name}.aria.txt`); await writeFile(aria, await page.locator('body').ariaSnapshot(), { mode: 0o600 }); await chmod(aria, 0o600);
}
async function apiGet(route) { return bounded(page.evaluate(async (url) => { const r = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(15_000), credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } }); return { status: r.status, body: await r.json() }; }, route)); }
async function readOnlyDb(workspaceId, actorId) {
  const sql = postgres(state.database, { max: 1, prepare: false, connect_timeout: 5, idle_timeout: 5, connection: { default_transaction_read_only: 'on', statement_timeout: 10000 } });
  try {
    const tables = await sql`select table_name from information_schema.tables where table_schema='public' and table_name like 'billing_pilot_%' order by table_name`;
    const rows = {};
    for (const { table_name } of tables) {
      // Keep exact rows private to the mode-0600 evidence directory; never query
      // or serialize credentials, auth tables, or unrelated application data.
      const cols = await sql`select column_name from information_schema.columns where table_schema='public' and table_name=${table_name} order by ordinal_position`;
      if (!cols.some((c) => c.column_name === 'workspace_id')) continue;
      const quoted = '"' + table_name.replaceAll('"', '""') + '"';
      rows[table_name] = await sql.unsafe(`select to_jsonb(t) as row from ${quoted} t where workspace_id=$1::uuid order by to_jsonb(t)::text`, [workspaceId]);
    }
    const ops = await sql`select operation_id::text, purpose, result_workspace_id::text from identity_operations where actor_user_id=${actorId} and result_workspace_id=${workspaceId} order by created_at`;
    const audits = await sql`select to_jsonb(t) as row from identity_audit_events t where workspace_id=${workspaceId} order by id`;
    const owners = await sql`select w.id::text, w.owner_user_id::text, m.user_id::text from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=${workspaceId} and m.user_id=${actorId}`;
    return { tables: rows, identityOperations: ops, audits: audits.map(r => r.row), owners };
  } finally { await sql.end({ timeout: 5 }); }
}
function tableRows(snapshot, table) { return (snapshot?.tables?.[table] || []).map((entry) => entry.row); }
function requireFact(ok, message) { if (!ok) throw new Error(message); }
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function assertBaseline(before) {
  const grants = tableRows(before, 'billing_pilot_grants'), slots = tableRows(before, 'billing_pilot_actor_slots');
  const headers = tableRows(before, 'billing_pilot_opening_headers');
  const creates = before.identityOperations.filter(o => o.purpose === 'workspace_create');
  requireFact(grants.length === 1 && slots.length === 1 && headers.length === 1 && creates.length === 1 && before.identityOperations.length === 1, 'Exactly one original grant, slot, header and creation intent required.');
  const g = grants[0], slot = slots[0], h = headers[0], op = creates[0];
  requireFact(g.workspace_id === run.workspaceId && g.issued_by === run.actorId && g.source === 'workspace_create' && g.state === 'active' && g.source_operation_id === op.operation_id && op.operation_id === run.requests.find(r => r.kind === 'workspace-create')?.operationId, 'Original grant must bind actual UI creation operation.');
  requireFact(slot.grant_id === g.id && slot.actor_id === run.actorId && slot.source_operation_id === op.operation_id && slot.workspace_id === g.workspace_id, 'Permanent slot provenance mismatch.');
  requireFact(before.owners.length === 1 && before.owners[0].owner_user_id === run.actorId && before.owners[0].user_id === run.actorId, 'Exact owner membership missing.');
  requireFact(h.sequence === 1 && h.predecessor_id === null && h.source_kind === 'initial_enrollment' && h.grant_id === g.id && h.recovery_operation_id === null, 'Original immutable opening missing.');
  const snapshots = tableRows(before, 'billing_pilot_opening_meter_snapshots');
  requireFact(snapshots.length === 5 && snapshots.every(x => x.header_id === h.id), 'Original capacity evidence incomplete.');
  requireFact(snapshots.find(x => x.meter === 'storage.bytes')?.totals_state === 'verified', 'Original storage must be verified.');
  const c = snapshots.find(x => x.meter === 'intelligence.competitors');
  requireFact(c?.totals_state === 'unavailable' && c.reason === 'missing_source_binding', 'Original competitors must lack source binding.');
}
function assertPersistedRecovery(before, after, operationId) {
  assertBaseline(before);
  const original = tableRows(before, 'billing_pilot_opening_headers')[0];
  const headers = tableRows(after, 'billing_pilot_opening_headers');
  const header = headers.find(row => row.recovery_operation_id === operationId);
  requireFact(headers.length === 2 && header && header.sequence === 2 && header.predecessor_id === original.id && header.source_kind === 'reconciliation' && header.grant_id === original.grant_id && header.issuer_actor_id === run.actorId && header.cutover_at === original.cutover_at, 'Recovery header linkage mismatch.');
  const p = header.provenance, manifest = p.source_stage_manifest;
  requireFact(p.protocol === 'mvp-current-competitor-v1' && p.observation_mode === 'current_inventory' && p.operation_id === operationId && p.original_header_id === original.id && p.predecessor_header_id === original.id && p.collector_id === 'intelligence.competitors.current.v1' && p.collector_source_hash === header.collector_source_hash && header.collector_source_hash === run.recoveryCollector.sha256 && p.active_competitors === '0' && p.archived_competitors === '0', 'Recovery provenance mismatch.');
  requireFact(manifest?.source_kind === 'intelligence_competitor' && manifest.exhausted === true && manifest.entry_count === 0 && manifest.first_source_id === null && manifest.last_source_id === null, 'Complete empty source manifest required.');
  const receipt = run.receipt?.receipt;
  requireFact(run.receipt?.delivery === 'accepted' && receipt?.evidenceId === header.id && receipt.workspaceId === run.workspaceId && receipt.grantId === header.grant_id && receipt.observedAt === p.observed_at && receipt.activeCompetitors === '0' && receipt.archivedCompetitors === '0', 'Actual accepted receipt must bind durable evidence.');
  const intents = after.identityOperations.filter(row => row.purpose === 'pilot_competitor_recovery');
  requireFact(intents.length === 1 && intents[0].operation_id === operationId && intents[0].result_workspace_id === run.workspaceId && after.identityOperations.length === before.identityOperations.length + 1, 'Exactly one matching recovery intent required.');
  const newAudits = after.audits.filter(a => !before.audits.some(b => b.id === a.id));
  requireFact(newAudits.length === 1 && newAudits[0].id === header.audit_id && newAudits[0].actor_user_id === run.actorId && newAudits[0].actor_kind === 'user' && newAudits[0].workspace_id === run.workspaceId && newAudits[0].action === 'billing.pilot.opening_recorded' && newAudits[0].target_type === 'pilot_grant' && newAudits[0].target_id === header.grant_id && newAudits[0].metadata.opening_id === header.id && newAudits[0].metadata.sequence === 2, 'Exactly one correlated recovery audit required.');
  const snapshots = tableRows(after, 'billing_pilot_opening_meter_snapshots').filter(x => x.header_id === header.id);
  requireFact(snapshots.length === 1 && snapshots[0].meter === 'intelligence.competitors' && snapshots[0].totals_state === 'verified' && snapshots[0].used === 0 && snapshots[0].held === 0 && snapshots[0].entry_count === 0 && snapshots[0].reason === null && snapshots[0].header_sequence === 2, 'Exactly one verified empty competitor snapshot required.');
  for (const table of ['billing_pilot_opening_headers', 'billing_pilot_opening_meter_snapshots', 'billing_pilot_opening_entries']) {
    const currentOriginal = tableRows(after, table).filter(x => table === 'billing_pilot_opening_headers' ? x.id === original.id : x.header_id === original.id);
    requireFact(equal(tableRows(before, table), currentOriginal), 'Original opening evidence changed.');
  }
  for (const table of ['billing_pilot_grants', 'billing_pilot_actor_slots', 'billing_pilot_opening_entries', 'billing_pilot_resource_allocations', 'billing_pilot_allocation_generations']) requireFact(equal(tableRows(before, table), tableRows(after, table)), `Immutable grant/slot or empty allocation inventory changed: ${table}.`);
  const beforeUsage = tableRows(before, 'billing_pilot_usage'), afterUsage = tableRows(after, 'billing_pilot_usage');
  const c = afterUsage.find(row => row.meter === 'intelligence.competitors');
  requireFact(c?.totals_state === 'verified' && c.used === 0 && c.held === 0 && c.meter_limit === 10 && c.opening_header_id === header.id && c.opening_meter_sequence === 2, 'Usage did not adopt verified successor.');
  requireFact(afterUsage.length === beforeUsage.length && equal(beforeUsage.filter(x => x.meter !== 'intelligence.competitors'), afterUsage.filter(x => x.meter !== 'intelligence.competitors')), 'Other meter snapshots or pointers changed.');
}
async function signIn({ email, password, organizationName, setupClerkTestingToken }) {
  await bounded(setupClerkTestingToken({ page })); await page.goto(`${state.url}/sign-in`);
  await page.getByRole('textbox', { name: /email address/i }).fill(email);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('textbox', { name: /password/i }).fill(password);
  await page.getByRole('button', { name: /^(?:Continue|Sign in)$/i }).click();
  const otp = page.getByRole('textbox', { name: 'Enter verification code', exact: true });
  const org = page.getByText(organizationName, { exact: true });
  const taskReady = async () => !page.url().includes('/sign-in') || await org.isVisible().catch(() => false) || await otp.isVisible().catch(() => false);
  await expect.poll(taskReady, { timeout: 30_000 }).toBe(true);
  if (await otp.isVisible().catch(() => false)) {
    const expectedAttemptId = await bounded(page.evaluate(() => typeof globalThis.Clerk?.client?.signIn?.id === 'string' ? globalThis.Clerk.client.signIn.id : null));
    if (!expectedAttemptId) throw new Error('Clerk email verification attempt ID was unavailable.');
    const { isPreparedClerkEmailCode } = await import(pathToFileURL(path.join(toolsDir, 'scripts/clerk-email-code-readiness.mjs')).href);
    await page.waitForFunction(isPreparedClerkEmailCode, { expectedIdentifier: email, expectedAttemptId }, { timeout: 15_000 });
    await otp.fill('424242');
    await expect.poll(async () => !page.url().includes('/sign-in') || await org.isVisible().catch(() => false), { timeout: 30_000 }).toBe(true);
  }
  if (page.url().includes('/sign-in')) { await expect(org).toBeVisible(); await org.click(); }
  await expect.poll(() => page.url(), { timeout: 30_000 }).not.toContain('/sign-in');
  const subject = await bounded(page.evaluate(() => globalThis.Clerk?.user?.id || globalThis.Clerk?.client?.user?.id || null));
  if (subject !== actor.userId) throw new Error('Signed-in Clerk subject differs from exact owned TEST user.');
  const sessionId = await bounded(page.evaluate(() => globalThis.Clerk?.session?.id || globalThis.Clerk?.client?.session?.id || null));
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('Signed-in Clerk session ID was not observable for cleanup.');
  actor.sessionId = sessionId; await privateJson(fixturePath, actor); signedIn = true;
  await page.goto(`${state.url}/settings/workspaces`);
  await expect(page.getByRole('heading', { name: 'Your workspaces', exact: true })).toBeVisible();
}

try {
  await mkdir(evidence, { recursive: true, mode: 0o700 }); await chmod(evidence, 0o700);
  state = JSON.parse(await readFile(runPath, 'utf8'));
  run.recoveryCollector = JSON.parse(await readFile(path.join(root, 'apps/web/src/modules/intelligence/infrastructure/pilot-competitor-recovery-source.json'), 'utf8'));
  if (state.cleaned || !state.url || !state.scratch || !state.database || !state.pid) throw new Error('Manifest is not an active isolated Slowlane run.');
  if (process.env.PILOT_RECOVERY_EXPECTED_REVISION !== state.revision) throw new Error('Run revision does not match the approved source pin.');
  const ready = JSON.parse(control('doctor').trim().split('\n').at(-1));
  if (ready.status !== 'ready-public' || ready.workspace_count !== 0) throw new Error('Initial isolated Doctor must show an empty ready run.');
  run.sourceRevision = state.revision; run.stages.push({ id: 'initial-current-doctor-empty', status: 'passed' });
  await chmod(runPath, 0o600);
  const clerkEnvFile = '/Users/mf/dev/fastlane-proj/apps/web/.env.local';
  if (process.env.SLOWLANE_E2E_CLERK_ENV_FILE !== clerkEnvFile) throw new Error('The exact approved original Clerk TEST env-file path must be selected.');
  process.chdir(toolsDir);
  loadAppEnvironment();
  if (!process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith('pk_test_') || !process.env.CLERK_SECRET_KEY?.startsWith('sk_test_')) throw new Error('Both explicitly allowlisted Clerk TEST keys are required.');
  clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
  // Historical wiring is installed before any identity or app fixtures exist.
  failureStage = 'historical-composition-transition';
  lifecycle('historical'); run.stages.push({ id: 'attested-historical-composition-cold-restart', status: 'passed' });
  const runId = randomUUID().replaceAll('-', '').slice(0, 10);
  fixturePath = path.join(state.scratch, 'clerk-fixtures.json');
  try { await privateJson(fixturePath, actor, true); } catch (error) { if (error?.code === 'EEXIST') fixtureConflict = true; throw error; }
  const email = `recovery-${runId}+clerk_test@example.com`;
  const password = `Recovery-${randomUUID()}-Aa9!`;
  const orgName = `Recovery ${runId}`;
  fixtureProvisioningUnknown = true;
  await bounded(clerk.users.createUser({ emailAddress: [email], emailAddressIdentificationStatus: ['verified'], password, firstName: 'Slowlane', lastName: `Recovery ${runId}` }).then(async user => { actor.userId = user.id; actor.organizationOwnerId = user.id; await privateJson(fixturePath, actor); }));
  await bounded(clerk.organizations.createOrganization({ name: orgName, createdBy: actor.userId }).then(async org => { actor.organizationId = org.id; await privateJson(fixturePath, actor); }));
  fixtureProvisioningUnknown = false;
  process.env.CLERK_PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  const { clerkSetup, setupClerkTestingToken } = require('@clerk/testing/playwright'); await bounded(clerkSetup());
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 } }); page = await context.newPage(); page.setDefaultTimeout(30_000);
  context.on('request', req => {
    const u = new URL(req.url());
    if (u.origin !== state.url || ['GET', 'HEAD', 'OPTIONS'].includes(req.method())) return;
    const kind = req.method() === 'POST' && u.pathname === '/api/identity/workspaces' ? 'workspace-create' : req.method() === 'POST' && u.pathname === `/api/billing/workspaces/${run.workspaceId}/pilot/competitor-recovery` ? 'competitor-recovery' : 'other-mutation';
    const entry = { kind, method: req.method(), path: u.pathname, state: 'dispatched', status: null, operationId: null, transport: 'awaiting-finish', serverOutcome: 'unobserved' };
    run.requests.push(entry); requestLedger.set(req, entry);
    if (kind !== 'other-mutation') {
      try {
        const body = JSON.parse(req.postData() || '{}'); entry.operationId = typeof body.operationId === 'string' ? body.operationId : null;
        requireFact(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(entry.operationId || ''), 'Missing real operation UUID.');
        if (kind === 'competitor-recovery') { requireFact(Object.keys(body).length === 1, 'Unexpected recovery request fields.'); run.recoveryOperationId = entry.operationId; }
      } catch { entry.invalidIntent = true; mutationUnknown = true; }
    }
    persistRequestLedger();
  });
  // Observe the owned context, including requests started by a document that
  // navigates away. A response event is distinct from body delivery completion.
  context.on('response', response => {
    const e = requestLedger.get(response.request()); if (!e) return;
    observeMutationResponse(e, response.status()); persistRequestLedger();
  });
  context.on('requestfinished', req => {
    const e = requestLedger.get(req); if (!e) return;
    e.transport = 'finished';
    track(req.response().then(response => {
      if (response) observeMutationResponse(e, response.status());
      e.state = e.status !== null && e.status < 500 ? 'settled' : 'unknown';
      if (e.state === 'unknown') mutationUnknown = true;
      persistRequestLedger();
    }).catch(() => {
      if (!bootstrapCommitObserved(e)) { e.state = 'unknown'; mutationUnknown = true; }
      persistRequestLedger();
    }));
  });
  context.on('requestfailed', req => {
    const e = requestLedger.get(req); if (!e) return;
    e.transport = 'failed';
    if (!bootstrapCommitObserved(e)) { e.state = 'unknown'; mutationUnknown = true; }
    persistRequestLedger();
  });
  failureStage = 'real-clerk-test-sign-in';
  await signIn({ email, password, organizationName: orgName, setupClerkTestingToken });
  failureStage = 'ui-workspace-creation';
  const workspaceName = `Recovery ${runId}`; const section = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Create a workspace', exact: true }) });
  await section.getByRole('button', { name: 'New workspace', exact: true }).click(); await section.getByRole('textbox', { name: 'Name', exact: true }).fill(workspaceName);
  const createResponse = track(page.waitForResponse(r => new URL(r.url()).origin === state.url && new URL(r.url()).pathname === '/api/identity/workspaces' && r.request().method() === 'POST', { timeout: 30_000 }));
  await action('create-workspace-with-historical-storage-collector', () => section.getByRole('button', { name: 'Create workspace', exact: true }).click()); const created = await createResponse;
  if (!created.ok || created.value.status() !== 200) throw new Error(`Workspace UI creation did not return HTTP 200.`);
  if (!await drain() || run.requests.filter(r => r.kind === 'workspace-create').length !== 1 || run.requests.find(r => r.kind === 'workspace-create')?.state !== 'settled' || run.requests.find(r => r.kind === 'workspace-create')?.status !== 200) throw new Error('Workspace-create operation ID and request did not settle exactly once.');
  const list = await apiGet('/api/identity/workspaces'); const workspace = list.body?.data?.items?.find(w => w.name === workspaceName);
  if (list.status !== 200 || !workspace || workspace.role !== 'owner') throw new Error('UI-created workspace is not confirmed with owner membership.');
  run.workspaceId = workspace.id; const me = await apiGet('/api/identity/me'); requireFact(me.status === 200 && typeof me.body?.data?.actor?.id === 'string', 'Actor lookup failed.'); run.actorId = me.body.data.actor.id;
  run.before = await readOnlyDb(workspace.id, run.actorId); assertBaseline(run.before);
  await pageEvidence('owner-recovery-workspace-created');
  requireFact(await drain(), 'Mutation work did not settle before restart.');
  await page.goto('about:blank');
  requireFact(await drain(), 'Mutation work did not settle after parking.');
  failureStage = 'restore-current-composition';
  lifecycle('current'); run.stages.push({ id: 'restore-current-composition-after-create-settled-cold-restart', status: 'passed' });
  failureStage = 'owner-recovery-ui';
  await page.goto(`${state.url}/brand`);
  await expect(page.getByRole('heading', { name: 'Free pilot storage', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Restore competitor capacity tracking', exact: true })).toBeVisible();
  const initialSummary = await apiGet(`/api/billing/workspaces/${workspace.id}/pilot`);
  if (initialSummary.status !== 200) throw new Error('Pilot summary read failed.');
  const competitor = initialSummary.body?.data?.meters?.['intelligence.competitors'];
  if (competitor?.totals?.state !== 'unavailable' || competitor.totals.reason !== 'missing_source_binding') throw new Error('Historical enrollment did not produce the expected unavailable competitor capacity.');
  const before = run.before;
  requireFact(equal(before, await readOnlyDb(workspace.id, run.actorId)), 'Composition restart changed persisted historical evidence.');
  const check = page.getByRole('checkbox', { name: /i understand and want to record the current competitor inventory/i });
  await action('acknowledge-current-inventory-disclosure', () => check.check());
  const post = track(page.waitForResponse(r => new URL(r.url()).origin === state.url && new URL(r.url()).pathname === `/api/billing/workspaces/${workspace.id}/pilot/competitor-recovery` && r.request().method() === 'POST', { timeout: 30_000 }));
  await action('explicitly-record-current-competitor-inventory', () => page.getByRole('button', { name: 'Record current inventory', exact: true }).click());
  const observed = await post;
  requireFact(observed.ok && observed.value.status() === 200, 'Recovery did not return HTTP 200.');
  requireFact(await drain(), 'Recovery network work did not settle.');
  const recoveryRequests = run.requests.filter(r => r.kind === 'competitor-recovery');
  requireFact(recoveryRequests.length === 1 && recoveryRequests[0].state === 'settled' && !recoveryRequests[0].invalidIntent, 'Exactly one actual valid recovery POST required.');
  run.receipt = (await bounded(observed.value.json())).data;
  await expect(page.getByRole('heading', { name: 'Saved competitor inventory receipt', exact: true })).toBeVisible();
  await expect(page.getByText(/was 0 active and 0 archived competitors/i)).toBeVisible();
  await expect(page.getByText(/0 active and 0 held; limit 10, 10 remaining/i)).toBeVisible();
  await pageEvidence('owner-recovery-accepted');
  failureStage = 'recovery-persistence-and-reload';
  const after = await apiGet(`/api/billing/workspaces/${workspace.id}/pilot`);
  if (after.status !== 200 || after.body?.data?.meters?.['intelligence.competitors']?.totals?.state !== 'verified' || after.body.data.meters['intelligence.competitors'].totals.used !== '0') throw new Error('Persisted summary did not show verified empty inventory.');
  const afterDb = await readOnlyDb(workspace.id, run.actorId); run.after = afterDb;
  assertPersistedRecovery(before, afterDb, run.recoveryOperationId);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Free pilot storage', exact: true })).toBeVisible();
  await expect(page.getByText(/Pilot storage is active\. Limit:/)).toBeVisible();
  const reloaded = await apiGet(`/api/billing/workspaces/${workspace.id}/pilot`);
  const current = reloaded.body?.data?.meters?.['intelligence.competitors'];
  requireFact(reloaded.status === 200 && current?.totals?.state === 'verified' && current.totals.used === '0' && current.totals.held === '0', 'Reloaded summary must remain verified and empty.');
  await expect(page.getByRole('heading', { name: 'Restore competitor capacity tracking', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Record current inventory', exact: true })).toHaveCount(0);
  run.afterReload = await readOnlyDb(workspace.id, run.actorId);
  assertPersistedRecovery(before, run.afterReload, run.recoveryOperationId);
  requireFact(equal(afterDb, run.afterReload), 'Durable evidence changed after reload.');
  requireFact(await drain(), 'Reload network did not settle.');
  await pageEvidence('owner-recovery-after-reload');
  if (run.requests.filter(x => x.kind === 'competitor-recovery').length !== 1) throw new Error('More than one recovery POST was observed.');
  run.stages.push({ id: 'brand-owner-empty-inventory-recovery-post-200-reload', status: 'passed', emptyInventoryOnly: true });
  run.status = 'passed';
} catch (error) {
  run.failedStage = failureStage; run.error = safeError(error); if (page) await pageEvidence('owner-recovery-failure').catch(() => {});
} finally {
  const drained = await drain();
  // Stop this owned document from starting new work before cleanup. A bootstrap
  // with no observed response remains unknown even if navigation cancels it.
  if (page && drained) await page.goto('about:blank').catch(() => { mutationUnknown = true; });
  if (context) await bounded(context.close(), 10_000).catch(() => { mutationUnknown = true; }); if (browser) await bounded(browser.close(), 10_000).catch(() => { mutationUnknown = true; });
  const finalDrained = await drain();
  const unknown = fixtureProvisioningUnknown || lifecycleUnknown || mutationUnknown || !drained || !finalDrained || run.requests.some(r => r.state !== 'settled');
  if (unknown) {
    run.cleanup.clerk = 'quarantined-unknown-mutation'; run.cleanup.local = 'preserved-for-exact-operation-resolution';
    run.quarantine = { requests: run.requests.map(entry => ({ ...entry })), operations: run.requests.filter(r => r.kind !== 'other-mutation').map(({ kind, operationId, state }) => ({ kind, operationId, state })), lifecycleUnknown, fixtureProvisioningUnknown, note: 'Do not delete the owned local fixture or Clerk identity until the exact operation outcome is resolved.' };
    if (fixtureClaimed) await privateJson(path.join(evidence, 'clerk-fixture-recovery.json'), { ...actor, quarantine: run.quarantine }).catch(() => { run.cleanup.recovery = 'failed-scratch-preserved'; });
  } else if (fixtureClaimed && clerk) {
    try {
      if (actor.sessionId) { await bounded(clerk.sessions.revokeSession(actor.sessionId)); actor.sessionId = null; await privateJson(fixturePath, actor); }
      if (actor.organizationId) { await bounded(clerk.organizations.deleteOrganization(actor.organizationId)); actor.organizationId = null; await privateJson(fixturePath, actor); }
      if (actor.userId) { await bounded(clerk.users.deleteUser(actor.userId)); actor.userId = null; await privateJson(fixturePath, actor); }
      requireFact(await drain(), 'Cleanup network work did not settle.');
      await rm(fixturePath, { force: true }); await rm(path.join(evidence, 'clerk-fixture-recovery.json'), { force: true }); run.cleanup.clerk = 'passed';
    } catch { run.cleanup.clerk = 'failed-preserve-exact-fixture-ids'; }
    if (run.cleanup.clerk === 'passed') {
      try { const doctor = JSON.parse(control('doctor').trim().split('\n').at(-1)); if (doctor.status !== 'ready-public') throw new Error('Doctor failed'); control('cleanup'); run.cleanup.local = 'passed'; }
      catch { run.cleanup.local = 'failed-preserved'; }
    } else run.cleanup.local = 'preserved-for-fixture-cleanup';
  } else { run.cleanup.clerk = fixtureConflict ? 'blocked-existing-manifest' : 'not-started'; run.cleanup.local = 'preserved'; }
  run.status = run.status === 'passed' && run.cleanup.clerk === 'passed' && run.cleanup.local === 'passed' ? 'passed' : 'failed';
  await privateJson(path.join(evidence, 'pilot-competitor-recovery-result.json'), run).catch(() => {});
}
if (run.status !== 'passed') { console.error(`FAIL owner recovery at ${run.failedStage || failureStage}; private evidence retained.`); process.exitCode = 1; }
else console.log('PASS owner recovery browser proof; owned TEST fixtures and isolated run cleaned.');
