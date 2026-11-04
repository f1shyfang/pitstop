#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const sourceRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const toolsDir = path.resolve(process.env.VERIFY_TOOLS_DIR || path.join(sourceRoot, '.slowlane/e2e-tools'));
const runPath = path.resolve(process.argv[2] || '');
if (!process.argv[2] || !path.isAbsolute(process.argv[2])) throw new Error('Pass the absolute isolated Slowlane run manifest path.');
const require = createRequire(path.join(toolsDir, 'package.json'));
const { createClerkClient } = require('@clerk/backend');
const { clerkSetup, setupClerkTestingToken } = require('@clerk/testing/playwright');
const { chromium, expect } = require('@playwright/test');
const postgres = require('postgres');

const { loadAppEnvironment } = await import(pathToFileURL(path.join(toolsDir, 'scripts/env.mjs')).href);
if (path.resolve(process.cwd()) !== toolsDir) throw new Error('Run this helper from the private E2E tools directory.');
const clerkEnvFile = '/Users/mf/dev/fastlane-proj/apps/web/.env.local';
let clerk;
const evidenceDir = path.dirname(runPath);
const resultPath = path.join(evidenceDir, 'workspace-pilot-result.json');
let state;
let browser;
let context;
let page;
let signedIn = false;
let owned = { purpose: 'atomic-workspace-pilot', userId: null, organizationId: null, organizationOwnerId: null, sessionId: null };
let fixturePath;
let fixtureManifestClaimed = false;
let fixtureManifestConflict = false;
let stage = 'preflight';
let runValidated = false;
let recoveryDurable = false;
let requestLedgerSettlements = [];
const trackedRequests = new WeakMap();
let primaryError = null;
const run = { status: 'failed', sourceRevision: null, stages: [], requests: [], actions: [], cleanup: { clerk: 'pending', local: 'pending', finalDoctor: 'pending' } };

function privateJsonPath(base, name) { return path.join(base, name); }

async function writePrivateJson(file, data) {
  const temporary = `${file}.tmp-${process.pid}`;
  const handle = await open(temporary, 'w', 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(data, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(temporary, 0o600);
  await rename(temporary, file);
  await chmod(file, 0o600);
  const directory = await open(path.dirname(file), 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}

async function createPrivateJsonExclusive(file, data) {
  const handle = await open(file, 'wx', 0o600);
  fixtureManifestClaimed = true;
  try {
    await handle.writeFile(`${JSON.stringify(data, null, 2)}\n`);
    await handle.sync();
  } finally {
    await handle.close();
  }
  await chmod(file, 0o600);
  const directory = await open(path.dirname(file), 'r');
  try { await directory.sync(); } finally { await directory.close(); }
}

async function persistRecoveryDurably() {
  const recoveryPath = path.join(evidenceDir, 'clerk-fixture-recovery.json');
  const unresolved = { ...owned, note: 'Exact-owned Clerk cleanup remains incomplete; retry only these recorded IDs.' };
  await writePrivateJson(recoveryPath, unresolved);
  const persisted = JSON.parse(await readFile(recoveryPath, 'utf8'));
  const fileStat = await stat(recoveryPath);
  if ((fileStat.mode & 0o777) !== 0o600 || persisted.userId !== owned.userId || persisted.organizationId !== owned.organizationId || persisted.sessionId !== owned.sessionId) {
    throw new Error('Exact-owned Clerk recovery state could not be durably confirmed.');
  }
  recoveryDurable = true;
  run.clerkRecovery = { unresolvedUser: Boolean(owned.userId), unresolvedOrganization: Boolean(owned.organizationId), unresolvedSession: Boolean(owned.sessionId) };
}

function safeError(error) {
  const name = /^[A-Za-z][A-Za-z0-9]{0,31}$/u.test(error?.name || '') ? error.name : 'Error';
  return { name, message: 'The browser journey failed; inspect the private run logs and redacted evidence.' };
}

function safeText(text) {
  return String(text || '')
    .replace(/https?:\/\/\S+/giu, '[url]')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/gu, '[email]')
    .replace(/\b(?:pk|sk)_(?:test|live)_[A-Za-z0-9_-]+\b/gu, '[key]')
    .replace(/\bBearer\s+\S+/giu, 'Bearer [redacted]')
    .replace(/\b[A-Za-z0-9_-]{36,}\b/gu, '[redacted]')
    .slice(0, 160);
}

function control(command) {
  return execFileSync('python3', [path.join(sourceRoot, '.cursor/skills/verify-slowlane/scripts/control.py'), command, runPath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

async function savePageEvidence(name) {
  if (!page || !signedIn) return;
  const current = new URL(page.url());
  if (current.origin !== state.url || current.pathname.startsWith('/sign-in')) return;
  await page.screenshot({ path: path.join(evidenceDir, `${name}.png`), fullPage: true });
  await chmod(path.join(evidenceDir, `${name}.png`), 0o600);
  await writeFile(path.join(evidenceDir, `${name}.aria.txt`), await page.locator('body').ariaSnapshot(), { mode: 0o600 });
  await chmod(path.join(evidenceDir, `${name}.aria.txt`), 0o600);
}

async function settleCreateRequests() {
  const deadline = Date.now() + 5_000;
  while (run.requests.some((entry) => entry.state === 'pending') && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await Promise.allSettled(requestLedgerSettlements);
}

async function action(name, callback) {
  run.actions.push({ name, phase: 'before', path: new URL(page.url()).pathname });
  await callback();
  run.actions.push({ name, phase: 'after', path: new URL(page.url()).pathname });
}

async function browserRead(pathname) {
  return page.evaluate(async (url) => {
    const response = await fetch(url, { method: 'GET', credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } });
    return { status: response.status, body: await response.json() };
  }, pathname);
}

async function signIn(user) {
  await setupClerkTestingToken({ page });
  await page.goto(`${state.url}/sign-in`);
  await page.getByRole('textbox', { name: /email address/i }).fill(user.email);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.getByRole('textbox', { name: /password/i }).fill(user.password);
  await page.getByRole('button', { name: /^(?:Continue|Sign in)$/i }).click();
  const otp = page.getByRole('textbox', { name: 'Enter verification code', exact: true });
  const org = page.getByText(user.organizationName, { exact: true });
  const signedInOrTask = async () => !page.url().includes('/sign-in') || await org.isVisible().catch(() => false) || await otp.isVisible().catch(() => false);
  await expect.poll(signedInOrTask, { timeout: 30_000 }).toBe(true);
  if (await otp.isVisible().catch(() => false)) {
    const expectedAttemptId = await page.evaluate(() => {
      const id = globalThis.Clerk?.client?.signIn?.id;
      return typeof id === 'string' ? id : null;
    });
    const { isPreparedClerkEmailCode } = await import(pathToFileURL(path.join(toolsDir, 'scripts/clerk-email-code-readiness.mjs')).href);
    await page.waitForFunction(isPreparedClerkEmailCode, { expectedIdentifier: user.email, expectedAttemptId }, { timeout: 15_000 });
    await otp.fill('424242');
    const signedInOrOrganization = async () => !page.url().includes('/sign-in') || await org.isVisible().catch(() => false);
    await expect.poll(signedInOrOrganization, { timeout: 30_000 }).toBe(true);
  }
  if (page.url().includes('/sign-in')) {
    await expect(org).toBeVisible();
    await org.click();
  }
  await expect.poll(() => page.url(), { timeout: 30_000 }).not.toContain('/sign-in');
  const clerkUserId = await page.evaluate(() => globalThis.Clerk?.user?.id || globalThis.Clerk?.client?.user?.id || null);
  if (clerkUserId !== owned.userId) throw new Error('Signed-in Clerk subject does not match the exact owned test actor.');
  signedIn = true;
  owned.browserClerkUserId = clerkUserId;
  const sessionId = await page.evaluate(() => globalThis.Clerk?.session?.id || globalThis.Clerk?.client?.session?.id || null);
  if (typeof sessionId !== 'string' || !sessionId) throw new Error('Signed-in Clerk session ID was not observable for exact cleanup.');
  owned.sessionId = sessionId;
  await writePrivateJson(fixturePath, owned);
  await page.goto(`${state.url}/settings/workspaces`);
  await expect(page.getByRole('heading', { name: 'Your workspaces', exact: true })).toBeVisible();
}

async function createViaUi(name, expectedStatus = 200) {
  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Create a workspace', exact: true }) });
  await action(`open-create-form-${name}`, async () => {
    await section.getByRole('button', { name: 'New workspace', exact: true }).click();
    await section.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  });
  const responsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.origin === state.url && url.pathname === '/api/identity/workspaces' && response.request().method() === 'POST';
  }, { timeout: 30_000 });
  await action(`submit-create-${name}`, () => section.getByRole('button', { name: 'Create workspace', exact: true }).click());
  const response = await responsePromise;
  const status = response.status();
  if (status !== expectedStatus) throw new Error(`Unexpected workspace create status ${status}; expected ${expectedStatus}.`);
  if (status === 200) {
    const row = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Your workspaces', exact: true }) }).locator('.info-row').filter({ has: page.getByText(name, { exact: true }) });
    await expect(row.getByRole('button', { name: 'Current workspace', exact: true })).toBeVisible();
    const list = await browserRead('/api/identity/workspaces');
    if (list.status !== 200) throw new Error(`Workspace list read failed with HTTP ${list.status}.`);
    const workspace = list.body?.data?.items?.find((item) => item.name === name);
    if (!workspace || workspace.role !== 'owner') throw new Error('Created workspace was not listed with owner membership.');
    return workspace;
  }
  const alert = page.getByRole('alert').filter({ hasText: /used both free pilot workspace slots/i });
  await expect(alert).toHaveCount(1);
  await expect(alert).toBeVisible();
  await expect(alert).toHaveText('This actor has used both free pilot workspace slots.');
  const list = await browserRead('/api/identity/workspaces');
  if (list.status !== 200 || list.body?.data?.items?.some((item) => item.name === name)) throw new Error('Denied third workspace appeared in the persisted workspace list.');
  return null;
}

async function readOnlyDatabase(actorId, workspaceIds) {
  const sql = postgres(state.database, { max: 1, prepare: false, connect_timeout: 5, idle_timeout: 5 });
  try {
    const [actorRows, sourceRows, grantRows, slotRows, joined, baseline] = await Promise.all([
      sql`select id, clerk_user_id from users where id=${actorId}`,
      sql`select operation_id::text, result_workspace_id::text from identity_operations where actor_user_id=${actorId} and purpose='workspace_create' order by created_at, operation_id`,
      sql`select g.id::text, g.workspace_id::text, g.policy_version, g.policy_hash, g.source_operation_id::text, g.state from billing_pilot_grants g where g.issued_by=${actorId} and g.source='workspace_create' order by g.workspace_id`,
      sql`select actor_id, slot_ordinal, workspace_id::text, grant_id::text, source_operation_id::text from billing_pilot_actor_slots where actor_id=${actorId} order by slot_ordinal`,
      sql`select count(*)::int as workspace_count, count(distinct m.workspace_id)::int as owner_memberships, count(distinct wp.workspace_id)::int as workspace_defaults, count(distinct mp.workspace_id)::int as member_defaults from identity_workspaces w left join identity_memberships m on m.workspace_id=w.id and m.user_id=${actorId} left join identity_workspace_preferences wp on wp.workspace_id=w.id left join identity_member_preferences mp on mp.workspace_id=w.id and mp.user_id=${actorId} where w.owner_user_id=${actorId}`,
      sql`select count(*)::int as workspace_count, count(*) filter (where w.owner_user_id=${actorId})::int as actor_workspace_count from identity_workspaces w`,
    ]);
    const workspaceSet = new Set(workspaceIds);
    const sourceWorkspaceSet = new Set(sourceRows.map((row) => row.result_workspace_id));
    const grantWorkspaceSet = new Set(grantRows.map((row) => row.workspace_id));
    const slotWorkspaceSet = new Set(slotRows.map((row) => row.workspace_id));
    const valid = actorRows.length === 1 && actorRows[0].clerk_user_id === owned.userId && sourceRows.length === 2 && grantRows.length === 2 && slotRows.length === 2 &&
      joined[0].workspace_count === 2 && joined[0].owner_memberships === 2 && joined[0].workspace_defaults === 2 && joined[0].member_defaults === 2 &&
      baseline[0].workspace_count === 2 && baseline[0].actor_workspace_count === 2 &&
      [...workspaceSet].every((id) => sourceWorkspaceSet.has(id) && grantWorkspaceSet.has(id) && slotWorkspaceSet.has(id)) &&
      grantRows.every((grant) => grant.state === 'active' && grantWorkspaceSet.has(grant.workspace_id) && slotRows.some((slot) => slot.workspace_id === grant.workspace_id && slot.grant_id === grant.id && slot.source_operation_id === grant.source_operation_id)) &&
      sourceRows.every((source) => sourceWorkspaceSet.has(source.result_workspace_id) && grantRows.some((grant) => grant.workspace_id === source.result_workspace_id && grant.source_operation_id === source.operation_id)) &&
      slotRows.map((slot) => Number(slot.slot_ordinal)).sort().join(',') === '1,2' && slotRows.every((slot) => slot.actor_id === actorId);
    const evidence = {
      status: valid ? 'passed' : 'failed',
      actorUserRowCount: actorRows.length,
      clerkSubjectMatchesActorRow: actorRows[0]?.clerk_user_id === owned.userId,
      workspaceCount: baseline[0].workspace_count,
      actorWorkspaceCount: baseline[0].actor_workspace_count,
      ownerMembershipCount: joined[0].owner_memberships,
      workspaceDefaultCount: joined[0].workspace_defaults,
      memberDefaultCount: joined[0].member_defaults,
      workspaceIds: [...workspaceIds],
      sourceOperationCount: sourceRows.length,
      sourceWorkspaceIds: sourceRows.map((row) => row.result_workspace_id),
      grantCount: grantRows.length,
      grants: grantRows,
      permanentSlotCount: slotRows.length,
      slots: slotRows,
      noThirdWorkspaceAfterDenial: baseline[0].workspace_count === 2 && sourceRows.length === 2 && grantRows.length === 2 && slotRows.length === 2,
    };
    if (!valid) throw Object.assign(new Error('Read-only database grant, provenance, defaults or cap invariant failed.'), { evidence });
    return evidence;
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function cleanupClerk() {
  const failures = [];
  if (owned.organizationId) {
    try { await clerk.organizations.deleteOrganization(owned.organizationId); owned.organizationId = null; await writePrivateJson(fixturePath, owned); }
    catch (error) { if (error?.status === 404) { owned.organizationId = null; await writePrivateJson(fixturePath, owned); } else failures.push('organization'); }
  }
  if (owned.sessionId) {
    try { await clerk.sessions.revokeSession(owned.sessionId); owned.sessionId = null; await writePrivateJson(fixturePath, owned); }
    catch (error) { if (error?.status === 404) { owned.sessionId = null; await writePrivateJson(fixturePath, owned); } else failures.push('session'); }
  }
  if (owned.userId && !owned.organizationId) {
    try { await clerk.users.deleteUser(owned.userId); owned.userId = null; await writePrivateJson(fixturePath, owned); }
    catch (error) { if (error?.status === 404) { owned.userId = null; await writePrivateJson(fixturePath, owned); } else failures.push('user'); }
  }
  if (!failures.length && !owned.organizationId && !owned.sessionId && !owned.userId) {
    await rm(fixturePath, { force: true });
    run.cleanup.clerk = 'passed';
    return true;
  }
  run.cleanup.clerk = 'failed';
  run.clerkRecovery = { ...owned, organizationOwnerId: owned.organizationId ? owned.organizationOwnerId : null, unresolved: failures };
  return false;
}

try {
  await mkdir(evidenceDir, { recursive: true, mode: 0o700 });
  await chmod(evidenceDir, 0o700);
  state = JSON.parse(await readFile(runPath, 'utf8'));
  if (state.cleaned || !state.url || !state.scratch || !state.database || !state.pid) throw new Error('Run manifest is not an active isolated Slowlane instance.');
  const origin = new URL(state.url);
  if (origin.protocol !== 'http:' || origin.hostname !== '127.0.0.1' || origin.username || origin.password) throw new Error('Run manifest origin is not an isolated loopback URL.');
  run.sourceRevision = state.revision;
  const initialDoctor = control('doctor');
  const ready = JSON.parse(initialDoctor.trim().split('\n').at(-1));
  runValidated = true;
  await chmod(runPath, 0o600);
  await chmod(path.join(evidenceDir, 'doctor.json'), 0o600);
  if (ready.status !== 'ready-public' || ready.workspace_count !== 0) throw new Error('Fresh isolated browser run did not have the expected empty workspace baseline.');
  if (process.env.WORKSPACE_PILOT_EXPECTED_REVISION !== state.revision) throw new Error('Isolated run source revision does not match the Root-approved pin.');
  run.stages.push({ id: 'isolated-doctor-before-fixtures', status: 'passed', workspaceBaseline: ready.workspace_count, migrations: ready.migrations });
  if (process.env.SLOWLANE_E2E_CLERK_ENV_FILE !== clerkEnvFile) throw new Error('The explicitly allowlisted Clerk TEST key file was not selected.');
  loadAppEnvironment();
  process.env.CLERK_PUBLISHABLE_KEY = process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
  clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
  fixturePath = privateJsonPath(state.scratch, 'clerk-fixtures.json');
  await mkdir(path.join(state.scratch, '.private'), { recursive: true, mode: 0o700 });
  await chmod(path.join(state.scratch, '.private'), 0o700);
  try { await createPrivateJsonExclusive(fixturePath, owned); }
  catch (error) {
    if (error?.code === 'EEXIST') fixtureManifestConflict = true;
    throw error;
  }
  stage = 'clerk-fixture-and-real-sign-in';
  const runId = randomUUID().replaceAll('-', '').slice(0, 10);
  const email = `pilot-${runId}+clerk_test@example.com`;
  if (Buffer.byteLength(email.split('@')[0], 'utf8') > 64) throw new Error('Synthetic Clerk TEST email local part exceeds 64 bytes.');
  const password = `Pilot-${randomUUID()}-Aa9!`;
  const organizationName = `Workspace pilot ${runId}`;
  await clerkSetup();
  const user = await clerk.users.createUser({ emailAddress: [email], emailAddressIdentificationStatus: ['verified'], password, firstName: 'Slowlane', lastName: `Pilot ${runId}` });
  owned.userId = user.id;
  owned.organizationOwnerId = user.id;
  await writePrivateJson(fixturePath, owned);
  const organization = await clerk.organizations.createOrganization({ name: organizationName, createdBy: user.id });
  owned.organizationId = organization.id;
  await writePrivateJson(fixturePath, owned);
  if (organization.createdBy && organization.createdBy !== user.id) throw new Error('Clerk TEST organization ownership verification failed.');
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
  context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  page = await context.newPage();
  page.setDefaultTimeout(30_000);
  page.on('request', (request) => {
    try {
      const url = new URL(request.url());
      if (url.origin !== state.url || url.pathname !== '/api/identity/workspaces' || request.method() !== 'POST') return;
      const entry = { attempt: run.requests.length + 1, method: 'POST', path: url.pathname, state: 'pending', status: null };
      run.requests.push(entry);
      trackedRequests.set(request, entry);
    } catch {}
  });
  page.on('requestfinished', (request) => {
    const entry = trackedRequests.get(request);
    if (!entry) return;
    const settled = request.response().then((response) => {
      entry.state = 'finished';
      entry.status = response?.status() ?? null;
    }).catch(() => {
      entry.state = 'finished';
      entry.status = null;
    });
    requestLedgerSettlements.push(settled);
  });
  page.on('requestfailed', (request) => {
    const entry = trackedRequests.get(request);
    if (!entry) return;
    entry.state = 'failed';
    entry.failure = 'request-failed';
  });
  page.on('pageerror', (error) => run.pageErrors = [...(run.pageErrors || []), safeText(error.message)]);
  await signIn({ email, password, organizationName });
  run.stages.push({ id: 'real-clerk-test-ui-sign-in', status: 'passed' });

  stage = 'two-workspace-ui-lifecycle';
  const firstName = `Pilot first ${runId}`;
  const secondName = `Pilot second ${runId}`;
  const deniedName = `Pilot denied ${runId}`;
  const first = await createViaUi(firstName);
  await savePageEvidence('pilot-first-workspace-created');
  const renamedName = `Pilot renamed ${runId}`;
  const detail = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Workspace details', exact: true }) });
  await action('rename-first-workspace', async () => {
    await detail.getByRole('button', { name: 'Rename', exact: true }).click();
    await detail.getByRole('textbox', { name: 'Workspace name', exact: true }).fill(renamedName);
    await detail.getByRole('button', { name: 'Save name', exact: true }).click();
  });
  await expect(detail.getByText(renamedName, { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('button.workspace-select')).toContainText(renamedName);
  await savePageEvidence('pilot-first-workspace-renamed-after-reload');
  const second = await createViaUi(secondName);
  await savePageEvidence('pilot-second-workspace-created');
  const selector = page.locator('button.workspace-select');
  await action('switch-via-sidebar', async () => {
    await selector.click();
    await page.getByRole('button', { name: renamedName, exact: true }).click();
  });
  await expect(selector).toContainText(renamedName);
  const rows = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Your workspaces', exact: true }) });
  await action('switch-via-settings', async () => {
    await rows.locator('.info-row').filter({ has: page.getByText(secondName, { exact: true }) }).getByRole('button', { name: 'Switch', exact: true }).click();
  });
  await expect(selector).toContainText(secondName);
  await page.reload();
  await expect(selector).toContainText(secondName);
  const selected = await browserRead('/api/identity/me');
  if (selected.status !== 200 || selected.body?.data?.selectedWorkspaceId !== second.id) throw new Error('Selected workspace did not persist through reload.');
  await savePageEvidence('pilot-selected-second-after-reload');
  run.stages.push({ id: 'create-rename-select-reload-ui', status: 'passed', workspaceIds: [first.id, second.id] });

  stage = 'third-workspace-ui-denial';
  await page.goto(`${state.url}/settings/workspaces`);
  await createViaUi(deniedName, 409);
  await savePageEvidence('pilot-third-workspace-denied');
  await settleCreateRequests();
  const createAttempts = run.requests.filter((entry) => entry.method === 'POST' && entry.path === '/api/identity/workspaces');
  const createStatuses = createAttempts.map((entry) => entry.status).sort((a, b) => a - b);
  if (createStatuses.join(',') !== '200,200,409' || createAttempts.length !== 3 || createAttempts.some((entry) => entry.state !== 'finished' || entry.status === null)) throw new Error('Captured workspace create request ledger did not contain exactly two completed successes and one completed slot-limit conflict.');
  run.stages.push({ id: 'third-fresh-create-safe-conflict-no-row', status: 'passed' });

  stage = 'read-only-api-and-database-corroboration';
  const actor = await browserRead('/api/identity/me');
  if (actor.status !== 200 || typeof actor.body?.data?.actor?.id !== 'string') throw new Error('Authenticated actor identity read failed.');
  const workspaceList = await browserRead('/api/identity/workspaces');
  if (workspaceList.status !== 200) throw new Error(`Read-only workspace list failed with HTTP ${workspaceList.status}.`);
  const ownedWorkspaces = (workspaceList.body?.data?.items || []).filter((item) => [first.id, second.id].includes(item.id));
  if (ownedWorkspaces.length !== 2 || !ownedWorkspaces.some((item) => item.name === renamedName) || !ownedWorkspaces.some((item) => item.name === secondName)) throw new Error('Read-only workspace list did not corroborate the two UI-created rows.');
  const summaries = [];
  for (const workspace of ownedWorkspaces) {
    const response = await browserRead(`/api/billing/workspaces/${workspace.id}/pilot`);
    if (response.status !== 200 || response.body?.data?.state !== 'active') throw new Error(`Read-only pilot summary for workspace ${workspace.id} was not active.`);
    summaries.push({ workspaceId: workspace.id, state: response.body.data.state, policyVersion: response.body.data.policyVersion, policyHash: response.body.data.policyHash, meters: response.body.data.meters, provisioning: response.body.data.provisioning });
  }
  run.readOnlyApi = { selectedWorkspaceId: actor.body.data.selectedWorkspaceId, workspaces: ownedWorkspaces.map(({ id, name, role }) => ({ id, name, role })), pilotSummaries: summaries };
  run.database = await readOnlyDatabase(actor.body.data.actor.id, [first.id, second.id]);
  run.stages.push({ id: 'read-only-api-and-db-grant-slot-provenance', status: 'passed' });
} catch (error) {
  primaryError = safeError(error);
  run.failedStage = stage;
  if (error?.evidence) run.database = error.evidence;
  if (signedIn) await savePageEvidence('pilot-failure').catch(() => { run.failureEvidence = 'capture-failed'; });
} finally {
  await settleCreateRequests();
  if (context) await context.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (fixturePath && fixtureManifestClaimed && clerk) {
    try { await cleanupClerk(); }
    catch { run.cleanup.clerk = 'failed'; }
    if (run.cleanup.clerk !== 'passed') {
      try { await persistRecoveryDurably(); }
      catch { run.cleanup.recovery = 'failed'; }
    }
  } else {
    run.cleanup.clerk = fixtureManifestConflict ? 'blocked-existing-manifest' : 'not-started';
  }
  const canRemoveScratchFixtureManifest = !fixtureManifestConflict && (!fixtureManifestClaimed || run.cleanup.clerk === 'passed' || recoveryDurable);
  if (fixturePath && fixtureManifestClaimed && runValidated && (run.cleanup.clerk === 'passed' || recoveryDurable)) await rm(fixturePath, { force: true }).catch(() => {});
  if (state && !state.cleaned && runValidated && canRemoveScratchFixtureManifest) {
    try {
      const finalDoctor = JSON.parse(control('doctor').trim().split('\n').at(-1));
      await chmod(path.join(evidenceDir, 'doctor.json'), 0o600);
      run.cleanup.finalDoctor = finalDoctor.status === 'ready-public' ? 'passed' : 'failed';
    } catch { run.cleanup.finalDoctor = 'failed'; }
    try {
      control('cleanup');
      await chmod(runPath, 0o600);
      run.cleanup.local = 'passed';
    } catch { run.cleanup.local = 'failed'; }
  } else if (runValidated && !canRemoveScratchFixtureManifest) {
    run.cleanup.local = 'blocked-unresolved-fixture';
    run.cleanup.finalDoctor = 'not-run';
  } else {
    run.cleanup.local = 'not-started';
    run.cleanup.finalDoctor = 'not-run';
  }
  run.status = !primaryError && run.stages.length === 5 && run.cleanup.clerk === 'passed' && run.cleanup.local === 'passed' && run.cleanup.finalDoctor === 'passed' ? 'passed' : 'failed';
  if (primaryError) run.error = primaryError;
  await writePrivateJson(resultPath, run).catch(() => {});
}

if (run.status !== 'passed') {
  console.error(`FAIL workspace-pilot browser journey at ${run.failedStage || 'cleanup-or-preflight'}; redacted evidence retained.`);
  process.exitCode = 1;
} else {
  console.log('PASS workspace-pilot browser journey; exact Clerk fixture and isolated local run cleaned.');
}
