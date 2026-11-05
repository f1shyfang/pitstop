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
const helperOptions = process.argv.slice(3);
if (helperOptions.some((option) => option !== '--response-loss')) throw new Error('Unknown workspace-pilot helper option.');
const responseLossMode = helperOptions.includes('--response-loss');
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
const requestMetadataTasks = new WeakMap();
const routeHandlerTasks = [];
const cdpHandlerTasks = new Set();
const cdpOutstandingRequestIds = new Set();
const browserWaitTasks = [];
let responseLossCdpSession = null;
let responseLossCdpListener = null;
let responseLossCdpUnresolved = false;
let responseLossCdpEnabled = false;
const responseLoss = { enabled: responseLossMode, claimed: false, upstreamStatus: null, forwarding: 'not-started', mutationOutcomeUncertain: false, uncertainWorkspaceRequests: [], browserRequestFailed: false, handlerError: null };
let primaryError = null;
const run = { status: 'failed', sourceRevision: null, stages: [], requests: [], actions: [], cleanup: { clerk: 'pending', local: 'pending', finalDoctor: 'pending' } };
if (responseLossMode) run.responseLoss = responseLoss;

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
  const pendingWorkspaceMutations = pendingWorkspaceMutationRecovery(responseLoss, responseLossMode);
  const unresolved = {
    ...owned,
    pendingWorkspaceMutation: responseLossMode && responseLoss.mutationOutcomeUncertain,
    pendingWorkspaceMutations,
    note: 'Exact-owned Clerk cleanup remains incomplete; retry only these recorded IDs after resolving any pending workspace mutation.',
  };
  await writePrivateJson(recoveryPath, unresolved);
  const persisted = JSON.parse(await readFile(recoveryPath, 'utf8'));
  const fileStat = await stat(recoveryPath);
  if ((fileStat.mode & 0o777) !== 0o600 || persisted.userId !== owned.userId || persisted.organizationId !== owned.organizationId || persisted.sessionId !== owned.sessionId) {
    throw new Error('Exact-owned Clerk recovery state could not be durably confirmed.');
  }
  if (JSON.stringify(persisted.pendingWorkspaceMutations) !== JSON.stringify(pendingWorkspaceMutations)) throw new Error('Pending workspace operation recovery IDs could not be durably confirmed.');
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

const safeApiErrorCodes = new Set(['UNAUTHENTICATED', 'NOT_FOUND', 'FORBIDDEN', 'VALIDATION_ERROR', 'CONFLICT', 'INVITATION_INVALID', 'RATE_LIMITED', 'PROVIDER_UNAVAILABLE', 'INTERNAL_ERROR']);
const safeFetchSites = new Set(['same-origin', 'same-site', 'cross-site', 'none']);

function safeRequestContext({ method, path: requestPath, origin, secFetchSite, contentType }, expectedOrigin) {
  let normalizedOrigin = 'absent';
  if (origin !== null && origin !== undefined && origin !== '') {
    try { normalizedOrigin = new URL(origin).origin; }
    catch { normalizedOrigin = 'invalid'; }
  }
  const normalizedFetchSite = secFetchSite === null || secFetchSite === undefined || secFetchSite === ''
    ? 'absent'
    : safeFetchSites.has(String(secFetchSite).toLowerCase()) ? String(secFetchSite).toLowerCase() : 'other';
  const normalizedContentType = contentType === null || contentType === undefined || contentType === ''
    ? 'absent'
    : String(contentType).split(';', 1)[0].trim().toLowerCase().slice(0, 80);
  return {
    method,
    path: requestPath,
    origin: normalizedOrigin,
    originMatchesRun: normalizedOrigin === expectedOrigin,
    secFetchSite: normalizedFetchSite,
    secFetchSiteObservation: normalizedFetchSite === 'absent' ? 'unavailable-from-playwright-request-api' : 'observed',
    contentType: normalizedContentType,
  };
}

function safeApiErrorEvidence(payload, contentType) {
  const normalizedContentType = String(contentType || '').split(';', 1)[0].trim().toLowerCase().slice(0, 80) || 'absent';
  if (normalizedContentType !== 'application/json') return { contentType: normalizedContentType, code: null, message: null, body: 'non-json-omitted' };
  const code = safeApiErrorCodes.has(payload?.error?.code) ? payload.error.code : null;
  const message = typeof payload?.error?.message === 'string' ? safeText(payload.error.message) : null;
  return { contentType: normalizedContentType, code, message };
}

async function withTimeout(promise, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${label} timed out.`)), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function observeBrowserWait(promise, label) {
  const observed = promise.then(
    (value) => ({ status: 'fulfilled', value }),
    (error) => ({ status: 'rejected', error }),
  );
  browserWaitTasks.push({ label, promise: observed });
  return observed;
}

function serverOutcomeSafeForCleanup(outcome) {
  return !outcome.mutationOutcomeUncertain && outcome.forwarding !== 'dispatched-awaiting-response' && outcome.forwarding !== 'in-flight' && outcome.forwarding !== 'outcome-unknown';
}

function markUncertainWorkspaceRequest(entry) {
  responseLoss.mutationOutcomeUncertain = true;
  const record = {
    attempt: entry.attempt,
    name: entry.intent?.name ?? null,
    operationId: entry.intent?.operationId ?? null,
  };
  const duplicate = responseLoss.uncertainWorkspaceRequests.some((candidate) => candidate.attempt === record.attempt && candidate.operationId === record.operationId);
  if (!duplicate) responseLoss.uncertainWorkspaceRequests.push(record);
}

function pendingWorkspaceMutationRecovery(outcome, enabled) {
  return enabled && outcome.mutationOutcomeUncertain ? outcome.uncertainWorkspaceRequests : [];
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
  if (!responseLossMode) {
    await Promise.allSettled(requestLedgerSettlements);
    return;
  }
  if (run.requests.some((entry) => entry.state === 'pending')) throw new Error('Workspace create request ledger did not settle.');
  await withTimeout(Promise.allSettled(requestLedgerSettlements), 5_000, 'Workspace request ledger settlement');
  if (routeHandlerTasks.length) await withTimeout(Promise.allSettled(routeHandlerTasks), 25_000, 'Workspace response-loss forwarding settlement');
  while (cdpHandlerTasks.size) await withTimeout(Promise.allSettled([...cdpHandlerTasks]), 10_000, 'Workspace CDP interception handler settlement');
  if (responseLossCdpUnresolved || cdpOutstandingRequestIds.size) throw new Error('Workspace CDP response interception remains unresolved.');
  if (browserWaitTasks.length) await withTimeout(Promise.all(browserWaitTasks.map((task) => task.promise)), 35_000, 'Workspace browser response wait settlement');
}

async function disableResponseLossCdp() {
  if (!responseLossCdpSession) return;
  if (responseLossCdpUnresolved) throw new Error('Unresolved CDP response work blocks interception shutdown.');
  if (cdpOutstandingRequestIds.size) throw new Error('A paused CDP request remains unanswered.');
  // Keep the listener installed until Fetch.disable is acknowledged. Events already delivered
  // during shutdown add tracked tasks; drain again before removing the listener/session.
  if (responseLossCdpEnabled) {
    try { await withTimeout(responseLossCdpSession.send('Fetch.disable'), 5_000, 'Disable response-stage interception'); }
    catch (error) { responseLossCdpUnresolved = true; throw error; }
    responseLossCdpEnabled = false;
  }
  while (cdpHandlerTasks.size) await withTimeout(Promise.allSettled([...cdpHandlerTasks]), 10_000, 'Drain CDP events after interception shutdown');
  if (responseLossCdpUnresolved || cdpOutstandingRequestIds.size) throw new Error('CDP shutdown left unresolved paused requests.');
  responseLossCdpSession.off('Fetch.requestPaused', responseLossCdpListener);
  try { await withTimeout(responseLossCdpSession.detach(), 5_000, 'Detach response-stage CDP session'); }
  catch (error) { responseLossCdpUnresolved = true; throw error; }
  responseLossCdpSession = null;
  responseLossCdpListener = null;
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
  const responsePromise = observeBrowserWait(page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.origin === state.url && url.pathname === '/api/identity/workspaces' && response.request().method() === 'POST';
  }, { timeout: 30_000 }), `create response for ${name}`);
  await action(`submit-create-${name}`, () => section.getByRole('button', { name: 'Create workspace', exact: true }).click());
  const responseOutcome = await responsePromise;
  if (responseOutcome.status !== 'fulfilled') throw responseOutcome.error;
  const response = responseOutcome.value;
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

async function createViaUiWithResponseLoss(name) {
  const section = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Create a workspace', exact: true }) });
  const input = section.getByRole('textbox', { name: 'Name', exact: true });
  const submit = section.getByRole('button', { name: 'Create workspace', exact: true });
  await action(`open-create-form-${name}`, async () => {
    await section.getByRole('button', { name: 'New workspace', exact: true }).click();
    await input.fill(name);
  });
  const originalForm = await input.evaluateHandle((element) => element.closest('form'));
  let resolveFirstPause;
  const firstPause = new Promise((resolve) => { resolveFirstPause = resolve; });
  let firstPauseSettled = false;
  const finishFirstPause = (result) => {
    if (firstPauseSettled) return;
    firstPauseSettled = true;
    resolveFirstPause(result);
  };
  const expectedName = name.trim().normalize('NFC');
  const targetPath = '/api/identity/workspaces';
  const session = await context.newCDPSession(page);
  responseLossCdpSession = session;
  const cdpUrlPattern = `${state.url}${targetPath}`;
  const handlePaused = async (event) => {
    cdpOutstandingRequestIds.add(event.requestId);
    let eventUrl;
    try { eventUrl = new URL(event.request.url); }
    catch {
      await withTimeout(session.send('Fetch.continueRequest', { requestId: event.requestId }), 3_000, 'Continue unrelated paused request');
      cdpOutstandingRequestIds.delete(event.requestId);
      return;
    }
    const isTargetPost = eventUrl.origin === state.url && eventUrl.pathname === targetPath && event.request.method === 'POST';
    const atResponseStage = event.responseStatusCode !== undefined || event.responseErrorReason !== undefined;
    if (!isTargetPost || !atResponseStage || responseLoss.claimed) {
      await withTimeout(session.send('Fetch.continueRequest', { requestId: event.requestId }), 3_000, 'Continue unrelated paused request');
      cdpOutstandingRequestIds.delete(event.requestId);
      return;
    }

    // Claim synchronously before any await so only one browser response can be the injected fault.
    responseLoss.claimed = true;
    responseLoss.forwarding = 'in-flight';
    const ledgerCandidates = run.requests.filter((entry) => entry.method === 'POST' && entry.path === targetPath && entry.state === 'pending');
    const ledgerEntry = ledgerCandidates.length === 1 ? ledgerCandidates[0] : null;
    const settleClaimedResponse = async () => {
      let responseDefinite = false;
      let bodyReadInFlight = false;
      let resolutionCommandStarted = false;
      try {
        if (!ledgerEntry || ledgerEntry.attempt !== 1 || !ledgerEntry.intent || ledgerEntry.intent.parse || ledgerEntry.intent.name !== expectedName ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(ledgerEntry.intent.operationId || '')) {
          throw new Error('The first CDP response could not be correlated to exactly one matching pending UI create request.');
        }
        const metadataTask = requestMetadataTasks.get(ledgerEntry);
        if (metadataTask) await withTimeout(metadataTask, 3_000, 'Actual browser request metadata capture');
        if (!ledgerEntry.requestContext || !ledgerEntry.requestContext.originMatchesRun ||
          (ledgerEntry.requestContext.secFetchSite !== 'absent' && ledgerEntry.requestContext.secFetchSite !== 'same-origin')) {
          throw new Error('The actual browser request metadata did not confirm the run Origin and an allowed same-origin fetch-site observation.');
        }
        // CDP pauses only the response and does not edit/reissue the request. A null
        // Playwright header lookup is recorded as unavailable, not asserted absent on-wire.
        responseLoss.requestContext = ledgerEntry.requestContext;
        if (event.request.postData !== undefined) {
          let interceptedIntent;
          try { interceptedIntent = JSON.parse(event.request.postData); }
          catch { throw new Error('The paused browser request body was not valid JSON.'); }
          if (interceptedIntent?.name?.trim?.().normalize('NFC') !== expectedName || interceptedIntent?.operationId !== ledgerEntry.intent.operationId) {
            throw new Error('The CDP request body did not match the actual first UI create ledger entry.');
          }
        } else if (event.request.hasPostData === true) {
          throw new Error('The paused browser request body could not be independently correlated.');
        }
        responseLoss.operationId = ledgerEntry.intent.operationId;
        responseLoss.normalizedName = ledgerEntry.intent.name;
        responseLoss.requestContext = ledgerEntry.requestContext || null;
        if (event.responseErrorReason || event.responseStatusCode === undefined) {
          responseLoss.forwarding = 'outcome-unknown';
          markUncertainWorkspaceRequest(ledgerEntry);
          resolutionCommandStarted = true;
          await withTimeout(session.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' }), 3_000, 'Fail transport-error request');
          responseLoss.pageDelivery = 'failed-after-transport-error';
          finishFirstPause({ kind: 'unknown', reason: 'response-error' });
          return;
        }
        const status = event.responseStatusCode;
        responseLoss.upstreamStatus = status;
        responseDefinite = true;
        responseLoss.forwarding = 'response-received';
        const contentType = (event.responseHeaders || []).find((header) => header.name.toLowerCase() === 'content-type')?.value || '';
        responseLoss.upstreamContentType = contentType.split(';', 1)[0].trim().toLowerCase().slice(0, 80) || 'absent';
        const isRedirect = [301, 302, 303, 307, 308].includes(status) || (event.responseHeaders || []).some((header) => header.name.toLowerCase() === 'location');
        if (isRedirect || status !== 200) {
          responseLoss.upstreamError = { status, redirect: isRedirect, contentType: responseLoss.upstreamContentType, code: null, message: null };
          resolutionCommandStarted = true;
          await withTimeout(session.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' }), 3_000, 'Fail non-success response');
          responseLoss.pageDelivery = 'failed-after-definite-non-success-response';
          finishFirstPause({ kind: 'definite-non-success', status });
          return;
        }
        if (responseLoss.upstreamContentType !== 'application/json') throw new Error('The actual browser create response was not JSON.');
        // Do not race this command and then alter/disable the paused request: timeout means it remains unresolved.
        const bodyCommand = session.send('Fetch.getResponseBody', { requestId: event.requestId });
        bodyCommand.catch(() => {});
        bodyReadInFlight = true;
        const bodyResult = await withTimeout(bodyCommand, 8_000, 'Actual browser response body retrieval');
        bodyReadInFlight = false;
        let bodyText;
        try { bodyText = bodyResult.base64Encoded ? Buffer.from(bodyResult.body, 'base64').toString('utf8') : bodyResult.body; }
        catch { throw new Error('The actual browser response body could not be decoded.'); }
        let payload;
        try { payload = JSON.parse(bodyText); }
        catch { throw new Error('The actual browser response body was not valid JSON.'); }
        const workspace = payload?.data?.workspace;
        if (!workspace || typeof workspace.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(workspace.id) || workspace.name !== expectedName || workspace.role !== 'owner') {
          throw new Error('The actual browser response did not contain the expected committed workspace.');
        }
        responseLoss.workspaceId = workspace.id;
        responseLoss.upstreamWorkspaceRole = workspace.role;
        responseLoss.upstreamBodyValidated = true;
        responseLoss.forwarding = 'confirmed-success';
        resolutionCommandStarted = true;
        await withTimeout(session.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' }), 3_000, 'Fail actual successful browser response');
        responseLoss.pageDelivery = 'failed-after-actual-upstream-200';
        finishFirstPause({ kind: 'actual-200-failed-to-browser', status, workspaceId: workspace.id });
      } catch (error) {
        responseLoss.handlerError = safeError(error);
        if (!responseDefinite || bodyReadInFlight || error?.message?.includes('timed out') && responseLoss.forwarding === 'in-flight') {
          responseLoss.forwarding = 'outcome-unknown';
          responseLossCdpUnresolved = true;
          markUncertainWorkspaceRequest(ledgerEntry || { attempt: 1, intent: { name: expectedName, operationId: null } });
        } else if (resolutionCommandStarted) {
          responseLossCdpUnresolved = true;
        } else if (responseLoss.forwarding !== 'confirmed-success') {
          responseLoss.forwarding = 'response-received';
          try {
            resolutionCommandStarted = true;
            await withTimeout(session.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' }), 3_000, 'Resolve failed proof response');
          } catch { responseLossCdpUnresolved = true; }
        }
        finishFirstPause({ kind: responseLossCdpUnresolved ? 'unknown' : 'failed', error: responseLoss.handlerError });
      } finally {
        if (!responseLossCdpUnresolved) cdpOutstandingRequestIds.delete(event.requestId);
      }
    };
    await settleClaimedResponse();
  };
  responseLossCdpListener = (event) => {
    const task = Promise.resolve().then(() => handlePaused(event)).catch((error) => {
      responseLoss.handlerError = safeError(error);
      responseLossCdpUnresolved = true;
      responseLoss.forwarding = 'outcome-unknown';
      finishFirstPause({ kind: 'unknown', error: responseLoss.handlerError });
    }).finally(() => cdpHandlerTasks.delete(task));
    task.catch(() => {});
    cdpHandlerTasks.add(task);
  };
  session.on('Fetch.requestPaused', responseLossCdpListener);
  await withTimeout(session.send('Fetch.enable', { patterns: [{ urlPattern: cdpUrlPattern, requestStage: 'Response' }] }), 5_000, 'Enable response-stage interception');
  responseLossCdpEnabled = true;
  const failedRequest = observeBrowserWait(page.waitForEvent('requestfailed', {
    timeout: 20_000,
    predicate: (request) => {
      try {
        const url = new URL(request.url());
        return url.origin === state.url && url.pathname === '/api/identity/workspaces' && request.method() === 'POST';
      } catch { return false; }
    },
  }), 'intentional first request failure');
  await action('submit-first-create-then-fail-actual-browser-response', () => submit.click());
  const [pauseOutcome, failedOutcome] = await Promise.all([
    withTimeout(firstPause, 25_000, 'Actual browser workspace response interception'),
    withTimeout(failedRequest, 25_000, 'Intentionally failed actual browser request'),
  ]);
  if (failedOutcome.status !== 'fulfilled') throw failedOutcome.error;
  const failed = failedOutcome.value;
  if (pauseOutcome.kind !== 'actual-200-failed-to-browser' || responseLoss.upstreamStatus !== 200 || !responseLoss.upstreamBodyValidated || !responseLoss.pageDelivery || !failed) throw new Error('The first actual browser request did not prove a committed upstream 200 followed by failed browser delivery.');
  responseLoss.browserRequestFailed = true;
  await expect(page.getByRole('main').getByRole('alert')).toBeVisible({ timeout: 15_000 });
  responseLoss.errorNoticeObserved = true;
  await expect(submit).toBeEnabled({ timeout: 15_000 });
  await expect(input).toHaveValue(name, { timeout: 5_000 });
  if (!await input.isVisible() || !await submit.isVisible()) throw new Error('The original workspace create form did not remain available for exact retry.');
  const sameFormMounted = await input.evaluate((element, form) => element.closest('form') === form && form?.isConnected, originalForm);
  if (!sameFormMounted) throw new Error('The workspace create form remounted or changed after the lost response.');
  await savePageEvidence('pilot-response-lost-before-retry');
  await originalForm.dispose();
  await disableResponseLossCdp();

  const retryResponsePromise = observeBrowserWait(page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.origin === state.url && url.pathname === '/api/identity/workspaces' && response.request().method() === 'POST';
  }, { timeout: 30_000 }), 'exact retry response');
  await action('retry-same-workspace-intent-through-existing-form', () => submit.click());
  const retryResponseOutcome = await withTimeout(retryResponsePromise, 35_000, 'Exact workspace create retry response');
  if (retryResponseOutcome.status !== 'fulfilled') throw retryResponseOutcome.error;
  const retryResponse = retryResponseOutcome.value;
  if (retryResponse.status() !== 200) throw new Error(`Exact workspace create retry returned HTTP ${retryResponse.status()}.`);
  const retryBody = retryResponse.request().postData() || 'null';
  const retryIntent = JSON.parse(retryBody);
  if (retryIntent.name?.trim().normalize('NFC') !== responseLoss.normalizedName || retryIntent.operationId !== responseLoss.operationId) throw new Error('The retry changed the original workspace name or operation UUID.');
  const retryPayload = await withTimeout(retryResponse.json(), 5_000, 'Workspace retry response parsing');
  const retryWorkspace = retryPayload?.data?.workspace;
  if (!retryWorkspace || retryWorkspace.id !== responseLoss.workspaceId || retryWorkspace.name !== responseLoss.normalizedName || retryWorkspace.role !== 'owner') throw new Error('The retry response did not return the exact upstream-committed workspace.');
  const row = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Your workspaces', exact: true }) }).locator('.info-row').filter({ has: page.getByText(name, { exact: true }) });
  await expect(row.getByRole('button', { name: 'Current workspace', exact: true })).toBeVisible();
  const list = await browserRead('/api/identity/workspaces');
  const persisted = list.body?.data?.items?.find((item) => item.id === responseLoss.workspaceId);
  if (list.status !== 200 || !persisted || persisted.name !== responseLoss.normalizedName || persisted.role !== 'owner') throw new Error('Read-only API did not list the exact workspace returned by both real responses.');
  responseLoss.retryStatus = retryResponse.status();
  responseLoss.retryWorkspaceIdMatchesUpstream = true;
  await savePageEvidence('pilot-response-loss-same-intent-retried');
  return persisted;
}

async function readOnlyDatabase(actorId, workspaceIds, responseLossProof = null) {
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
    const auditEvidence = responseLossProof ? await Promise.all(workspaceIds.map(async (workspaceId) => {
      const [audits, openings] = await Promise.all([
        sql`select id::text, action, target_type, target_id, metadata from identity_audit_events where actor_user_id=${actorId} and workspace_id=${workspaceId} and action in ('identity.workspace.created','billing.pilot.granted','billing.pilot.opening_recorded') order by action, id`,
        sql`select id::text, grant_id::text, audit_id::text, sequence::text as sequence, source_kind from billing_pilot_opening_headers where issuer_actor_id=${actorId} and workspace_id=${workspaceId} order by sequence, id`,
      ]);
      return { workspaceId, audits, openings };
    })) : null;
    const workspaceSet = new Set(workspaceIds);
    const sourceWorkspaceSet = new Set(sourceRows.map((row) => row.result_workspace_id));
    const grantWorkspaceSet = new Set(grantRows.map((row) => row.workspace_id));
    const slotWorkspaceSet = new Set(slotRows.map((row) => row.workspace_id));
    let valid = actorRows.length === 1 && actorRows[0].clerk_user_id === owned.userId && sourceRows.length === 2 && grantRows.length === 2 && slotRows.length === 2 &&
      joined[0].workspace_count === 2 && joined[0].owner_memberships === 2 && joined[0].workspace_defaults === 2 && joined[0].member_defaults === 2 &&
      baseline[0].workspace_count === 2 && baseline[0].actor_workspace_count === 2 &&
      [...workspaceSet].every((id) => sourceWorkspaceSet.has(id) && grantWorkspaceSet.has(id) && slotWorkspaceSet.has(id)) &&
      grantRows.every((grant) => grant.state === 'active' && grantWorkspaceSet.has(grant.workspace_id) && slotRows.some((slot) => slot.workspace_id === grant.workspace_id && slot.grant_id === grant.id && slot.source_operation_id === grant.source_operation_id)) &&
      sourceRows.every((source) => sourceWorkspaceSet.has(source.result_workspace_id) && grantRows.some((grant) => grant.workspace_id === source.result_workspace_id && grant.source_operation_id === source.operation_id)) &&
      slotRows.map((slot) => Number(slot.slot_ordinal)).sort().join(',') === '1,2' && slotRows.every((slot) => slot.actor_id === actorId);
    let responseLossAuditProof = null;
    if (responseLossProof) {
      const auditSetsValid = auditEvidence.every(({ workspaceId, audits, openings }) => {
        const creation = audits.filter((row) => row.action === 'identity.workspace.created');
        const granted = audits.filter((row) => row.action === 'billing.pilot.granted');
        const opening = audits.filter((row) => row.action === 'billing.pilot.opening_recorded');
        const grant = grantRows.find((row) => row.workspace_id === workspaceId);
        const header = openings[0];
        return creation.length === 1 && creation[0].target_type === 'workspace' && creation[0].target_id === workspaceId &&
          granted.length === 1 && granted[0].target_type === 'pilot_grant' && granted[0].target_id === grant?.id &&
          opening.length === 1 && opening[0].target_type === 'pilot_grant' && opening[0].target_id === grant?.id &&
          openings.length === 1 && header?.grant_id === grant?.id && header?.sequence === '1' && header?.source_kind === 'initial_enrollment' &&
          header?.audit_id === opening[0].id && opening[0].metadata?.opening_id === header?.id && Number(opening[0].metadata?.sequence) === 1;
      });
      const originalOperation = sourceRows.filter((row) => row.operation_id === responseLossProof.operationId);
      const originalGrant = grantRows.filter((row) => row.source_operation_id === responseLossProof.operationId);
      const originalSlot = slotRows.filter((row) => row.source_operation_id === responseLossProof.operationId);
      const originalLineageValid = originalOperation.length === 1 && originalOperation[0].result_workspace_id === responseLossProof.workspaceId &&
        originalGrant.length === 1 && originalGrant[0].workspace_id === responseLossProof.workspaceId &&
        originalSlot.length === 1 && originalSlot[0].workspace_id === responseLossProof.workspaceId;
      responseLossAuditProof = {
        status: auditSetsValid && originalLineageValid ? 'passed' : 'failed',
        perWorkspace: auditEvidence.map(({ workspaceId, audits, openings }) => ({
          workspaceId,
          workspaceCreatedAuditCount: audits.filter((row) => row.action === 'identity.workspace.created').length,
          pilotGrantedAuditCount: audits.filter((row) => row.action === 'billing.pilot.granted').length,
          openingHeaderCount: openings.length,
          openingSequence: openings[0]?.sequence ?? null,
          openingSourceKind: openings[0]?.source_kind ?? null,
          openingRecordedAuditCount: audits.filter((row) => row.action === 'billing.pilot.opening_recorded').length,
          openingAuditMatchesHeader: openings.length === 1 && audits.some((row) => row.id === openings[0].audit_id && row.action === 'billing.pilot.opening_recorded' && row.metadata?.opening_id === openings[0].id),
        })),
        originalOperationMatchCount: originalOperation.length,
        originalGrantMatchCount: originalGrant.length,
        originalSlotMatchCount: originalSlot.length,
      };
      valid &&= auditSetsValid && originalLineageValid;
    }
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
      ...(responseLossAuditProof ? { responseLossAuditProof } : {}),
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
      if (responseLossMode) {
        try {
          const body = JSON.parse(request.postData() || 'null');
          entry.intent = { name: typeof body?.name === 'string' ? body.name.trim().normalize('NFC') : null, operationId: typeof body?.operationId === 'string' ? body.operationId : null };
        } catch { entry.intent = { parse: 'failed' }; }
      }
      run.requests.push(entry);
      trackedRequests.set(request, entry);
      if (responseLossMode && entry.attempt === 1) {
        // Playwright's request event means the actual browser POST has been dispatched.
        // Until a definite response-stage result is observed, a later transport failure
        // cannot establish whether the server committed the operation.
        responseLoss.forwarding = 'dispatched-awaiting-response';
        responseLoss.operationId = entry.intent?.operationId ?? null;
        responseLoss.normalizedName = entry.intent?.name ?? null;
        const metadataTask = Promise.all([
          request.headerValue('origin'),
          request.headerValue('sec-fetch-site'),
          request.headerValue('content-type'),
        ]).then(([origin, secFetchSite, contentType]) => {
          entry.requestContext = safeRequestContext({ method: 'POST', path: url.pathname, origin, secFetchSite, contentType }, state.url);
        }).catch(() => { entry.requestContext = { method: 'POST', path: url.pathname, metadata: 'unavailable' }; });
        requestMetadataTasks.set(entry, metadataTask);
        requestLedgerSettlements.push(metadataTask);
      }
    } catch {}
  });
  page.on('requestfinished', (request) => {
    const entry = trackedRequests.get(request);
    if (!entry) return;
    const settled = request.response().then((response) => {
      entry.state = 'finished';
      entry.status = response?.status() ?? null;
      if (responseLossMode && entry.status !== null && entry.attempt === 1 && responseLoss.forwarding === 'dispatched-awaiting-response') {
        responseLoss.upstreamStatus = entry.status;
        responseLoss.forwarding = 'response-received';
      } else if (responseLossMode && entry.status !== null && entry.attempt > 1) responseLoss.lastOrdinaryRequestOutcome = 'response-received';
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
    if (responseLossMode && entry.attempt === 1) {
      responseLoss.browserRequestFailed = true;
      if (responseLoss.forwarding === 'dispatched-awaiting-response' || responseLoss.forwarding === 'in-flight') {
        responseLoss.forwarding = 'outcome-unknown';
        markUncertainWorkspaceRequest(entry);
      } else if (responseLoss.forwarding === 'outcome-unknown') {
        markUncertainWorkspaceRequest(entry);
      }
    } else if (responseLossMode) {
      responseLoss.ordinaryRequestOutcome = 'unknown';
      responseLoss.uncertainAttempt = entry.attempt;
      markUncertainWorkspaceRequest(entry);
    }
  });
  page.on('pageerror', (error) => run.pageErrors = [...(run.pageErrors || []), safeText(error.message)]);
  await signIn({ email, password, organizationName });
  run.stages.push({ id: 'real-clerk-test-ui-sign-in', status: 'passed' });

  stage = 'two-workspace-ui-lifecycle';
  const firstName = `Pilot first ${runId}`;
  const secondName = `Pilot second ${runId}`;
  const deniedName = `Pilot denied ${runId}`;
  const first = responseLossMode ? await createViaUiWithResponseLoss(firstName) : await createViaUi(firstName);
  if (responseLossMode) {
    await settleCreateRequests();
    const firstAttempts = run.requests.filter((entry) => entry.method === 'POST' && entry.path === '/api/identity/workspaces');
    if (firstAttempts.length !== 2 || firstAttempts[0].state !== 'failed' || firstAttempts[1].state !== 'finished' || firstAttempts[1].status !== 200 ||
      firstAttempts[0].intent?.name !== responseLoss.normalizedName || firstAttempts[1].intent?.name !== responseLoss.normalizedName ||
      firstAttempts[0].intent?.operationId !== responseLoss.operationId || firstAttempts[1].intent?.operationId !== responseLoss.operationId ||
      !responseLoss.browserRequestFailed || responseLoss.upstreamStatus !== 200 || responseLoss.workspaceId !== first.id) {
      throw new Error('The request ledger did not prove upstream commit, lost first browser response and exact-key successful replay.');
    }
    responseLoss.firstBrowserAttempt = { state: firstAttempts[0].state, status: firstAttempts[0].status, failure: firstAttempts[0].failure };
    responseLoss.retryBrowserAttempt = { state: firstAttempts[1].state, status: firstAttempts[1].status };
    run.stages.push({ id: 'real-commit-response-loss-exact-retry', status: 'passed', upstreamStatus: responseLoss.upstreamStatus, retryStatus: responseLoss.retryStatus, sameWorkspace: true, sameOperationId: true });
  }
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
  if (responseLossMode) {
    const attempts = createAttempts;
    if (attempts.length !== 4 || attempts[0].state !== 'failed' || attempts[1].state !== 'finished' || attempts[1].status !== 200 ||
      attempts[2].state !== 'finished' || attempts[2].status !== 200 || attempts[3].state !== 'finished' || attempts[3].status !== 409 ||
      attempts[2].intent?.name !== secondName || attempts[3].intent?.name !== deniedName ||
      attempts.slice(0, 2).some((entry) => entry.intent?.operationId !== responseLoss.operationId || entry.intent?.name !== responseLoss.normalizedName)) {
      throw new Error('Captured response-loss request ledger did not contain one failed delivery, exact replay, second create and third-slot conflict.');
    }
    responseLoss.requestLedgerValidated = true;
  } else {
    const createStatuses = createAttempts.map((entry) => entry.status).sort((a, b) => a - b);
    if (createStatuses.join(',') !== '200,200,409' || createAttempts.length !== 3 || createAttempts.some((entry) => entry.state !== 'finished' || entry.status === null)) throw new Error('Captured workspace create request ledger did not contain exactly two completed successes and one completed slot-limit conflict.');
  }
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
  run.database = await readOnlyDatabase(actor.body.data.actor.id, [first.id, second.id], responseLossMode ? responseLoss : null);
  if (responseLossMode) responseLoss.databaseAuditProof = run.database.responseLossAuditProof?.status || 'failed';
  run.stages.push({ id: 'read-only-api-and-db-grant-slot-provenance', status: 'passed' });
} catch (error) {
  primaryError = safeError(error);
  run.failedStage = stage;
  if (error?.evidence) run.database = error.evidence;
  if (signedIn) await savePageEvidence('pilot-failure').catch(() => { run.failureEvidence = 'capture-failed'; });
} finally {
  let networkSettledForCleanup = true;
  try { await settleCreateRequests(); }
  catch {
    networkSettledForCleanup = false;
    if (responseLossMode) run.cleanup.networkSettlement = 'failed';
  }
  if (responseLossCdpSession && !responseLossCdpUnresolved) {
    try { await disableResponseLossCdp(); }
    catch { networkSettledForCleanup = false; if (responseLossMode) run.cleanup.networkSettlement = 'failed-cdp-shutdown'; }
  } else if (responseLossCdpSession && responseLossCdpUnresolved) {
    networkSettledForCleanup = false;
    if (responseLossMode) run.cleanup.networkSettlement = 'blocked-unresolved-cdp-request';
  }
  if (context) await context.close().catch(() => {});
  if (browser) await browser.close().catch(() => {});
  if (!networkSettledForCleanup) {
    try { await settleCreateRequests(); networkSettledForCleanup = true; }
    catch { if (responseLossMode) run.cleanup.networkSettlement = 'failed-after-browser-close'; }
  }
  if (responseLossMode && networkSettledForCleanup) run.cleanup.networkSettlement = 'passed';
  if (responseLossMode && (responseLoss.forwarding === 'dispatched-awaiting-response' || responseLoss.forwarding === 'in-flight')) {
    responseLoss.forwarding = 'outcome-unknown';
  }
  if (responseLossMode && (responseLoss.forwarding === 'outcome-unknown' || run.requests.some((entry) => entry.state === 'pending'))) {
    for (const entry of run.requests.filter((request) => request.state === 'pending')) markUncertainWorkspaceRequest(entry);
    if (responseLoss.forwarding === 'outcome-unknown' && !responseLoss.uncertainWorkspaceRequests.some((entry) => entry.attempt === 1)) {
      markUncertainWorkspaceRequest({ attempt: 1, intent: { name: responseLoss.normalizedName ?? null, operationId: responseLoss.operationId ?? null } });
    }
  }
  const serverOutcomeSafe = !responseLossMode || serverOutcomeSafeForCleanup(responseLoss);
  if (responseLossMode) run.cleanup.serverOutcome = serverOutcomeSafe ? 'settled-or-no-mutation' : 'unknown-blocked';
  if (fixturePath && fixtureManifestClaimed && clerk && networkSettledForCleanup && serverOutcomeSafe) {
    try { await cleanupClerk(); }
    catch { run.cleanup.clerk = 'failed'; }
    if (run.cleanup.clerk !== 'passed') {
      try { await persistRecoveryDurably(); }
      catch { run.cleanup.recovery = 'failed'; }
    }
  } else {
    run.cleanup.clerk = fixtureManifestConflict ? 'blocked-existing-manifest' : fixtureManifestClaimed && !serverOutcomeSafe ? 'blocked-uncertain-server-outcome' : fixtureManifestClaimed && !networkSettledForCleanup ? 'blocked-pending-network-work' : 'not-started';
    if (fixturePath && fixtureManifestClaimed && clerk && (!networkSettledForCleanup || !serverOutcomeSafe)) {
      try { await persistRecoveryDurably(); }
      catch { run.cleanup.recovery = 'failed'; }
    }
  }
  const canRemoveScratchFixtureManifest = !fixtureManifestConflict && (!fixtureManifestClaimed || run.cleanup.clerk === 'passed' || (recoveryDurable && serverOutcomeSafe));
  if (fixturePath && fixtureManifestClaimed && runValidated && (run.cleanup.clerk === 'passed' || (recoveryDurable && serverOutcomeSafe))) await rm(fixturePath, { force: true }).catch(() => {});
  if (state && !state.cleaned && runValidated && canRemoveScratchFixtureManifest && networkSettledForCleanup && serverOutcomeSafe) {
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
  } else if (runValidated && !serverOutcomeSafe) {
    run.cleanup.local = 'blocked-uncertain-server-outcome';
    run.cleanup.finalDoctor = 'not-run';
  } else if (runValidated && !canRemoveScratchFixtureManifest) {
    run.cleanup.local = 'blocked-unresolved-fixture';
    run.cleanup.finalDoctor = 'not-run';
  } else if (runValidated && !networkSettledForCleanup) {
    run.cleanup.local = 'blocked-pending-network-work';
    run.cleanup.finalDoctor = 'not-run';
  } else {
    run.cleanup.local = 'not-started';
    run.cleanup.finalDoctor = 'not-run';
  }
  const expectedStageCount = responseLossMode ? 6 : 5;
  run.status = !primaryError && run.stages.length === expectedStageCount && run.cleanup.clerk === 'passed' && run.cleanup.local === 'passed' && run.cleanup.finalDoctor === 'passed' && (!responseLossMode || (run.cleanup.networkSettlement === 'passed' && serverOutcomeSafe)) ? 'passed' : 'failed';
  if (primaryError) run.error = primaryError;
  await writePrivateJson(resultPath, run).catch(() => {});
}

if (run.status !== 'passed') {
  console.error(`FAIL workspace-pilot browser journey at ${run.failedStage || 'cleanup-or-preflight'}; redacted evidence retained.`);
  process.exitCode = 1;
} else {
  console.log('PASS workspace-pilot browser journey; exact Clerk fixture and isolated local run cleaned.');
}
