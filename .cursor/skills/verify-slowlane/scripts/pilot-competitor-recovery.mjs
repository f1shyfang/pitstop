#!/usr/bin/env node
// Owner recovery proof. This script is intentionally opt-in and has no mocked
// app route, fixture setter, provider configuration, or production credentials.
import { createHash, randomUUID } from 'node:crypto';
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

// Preserve the installed Playwright defaults: Chromium does not promise to merge
// repeated feature switches. Fail closed if the reviewed bundle layout changes.
async function recoveryChromiumArgs() {
  const bundle = await readFile(path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib/coreBundle.js'), 'utf8');
  const marker = '"packages/playwright-core/src/server/chromium/chromiumSwitches.ts"() {';
  const section = bundle.split(marker);
  if (section.length !== 2) throw new Error('Unrecognized Playwright Chromium switches module.');
  const match = section[1].match(/^\s*"use strict";\s*disabledFeatures = \[([\s\S]*?)\]\.filter\(Boolean\);/);
  if (!match) throw new Error('Unrecognized Playwright disabled features.');
  const literal = match[1].split('\n').filter(line => !line.trim().startsWith('//')).join('\n');
  const defaults = JSON.parse(`[${literal}]`);
  if (!Array.isArray(defaults) || defaults.length < 1 || defaults.some(value => typeof value !== 'string' || !/^[A-Za-z0-9]+$/.test(value))) throw new Error('Invalid Playwright disabled features.');
  return [`--disable-features=${[...new Set([...defaults, 'WebUIOmniboxPopup', 'WebUIOmniboxAimPopup'])].join(',')}`];
}

const evidence = path.dirname(runPath);
const run = { status: 'failed', stages: [], requests: [], actions: [], cleanup: { clerk: 'pending', local: 'pending' }, emptyInventoryOnly: true, historicalComposition: 'disclosed f7234fd22a49b04c0d1dac0c5101845afeca6333 fixture' };
let state, clerk, browser, context, page, fixturePath, fixtureClaimed = false, fixtureConflict = false, signedIn = false;
let actor = { purpose: 'pilot-competitor-recovery', userId: null, organizationId: null, organizationOwnerId: null, sessionId: null };
let mutationUnknown = false, lifecycleUnknown = false, fixtureProvisioningUnknown = false;
let failureStage = 'preflight';
const requestLedger = new WeakMap();
const trackedTasks = new Set();
const taskKinds = new WeakMap();
const diagnosticErrors = new WeakMap();
const DIAGNOSTIC_CODES = new Set([
  'ASSERTION_FAILED', 'STOP_PROOF_PRECONDITION', 'FREEZE_PROBE_FAILED',
  'FREEZE_SURFACE_MISMATCH', 'FREEZE_NAVIGATION_FAILED', 'FREEZE_NOT_QUIET',
  'FREEZE_OBSERVER_DRAIN_FAILED', 'FREEZE_STICKY_UNKNOWN', 'SURFACE_OBSERVER_START_FAILED', 'SURFACE_FREEZE_FAILED',
]);
function diagnosticError(code) {
  const error = new Error('Verification gate failed.');
  diagnosticErrors.set(error, DIAGNOSTIC_CODES.has(code) ? code : 'ASSERTION_FAILED');
  return error;
}
function markMutationUnknown(code, entry = null, ownedPageEvent = null) {
  mutationUnknown = true;
  const allowed = new Set(['LEDGER_PERSIST_FAILED', 'LEDGER_PERSIST_ENOSPC', 'LEDGER_PERSIST_EEXIST', 'LEDGER_PERSIST_EACCES', 'LEDGER_PERSIST_EIO', 'LEDGER_PERSIST_ENOENT', 'MUTATION_5XX', 'DRAIN_TASKS_PENDING', 'DRAIN_UNRESOLVED_MUTATION', 'UNEXPECTED_PAGE_EVENT', 'UNEXPECTED_WORKER_EVENT', 'MUTATION_WHILE_FROZEN', 'INVALID_BOOTSTRAP_INTENT', 'INVALID_OPERATION_INTENT', 'FINISH_WITHOUT_RESPONSE', 'RESPONSE_LOOKUP_FAILED', 'TRANSPORT_FAILURE', 'CONTEXT_CLOSE_FAILED', 'BROWSER_CLOSE_FAILED', 'SURFACE_OBSERVER_LOST', 'UNSUPPORTED_TARGET', 'TARGET_OWNERSHIP_AMBIGUOUS', 'TARGET_TRACKING_GAP', 'SURFACE_TRACKING_OVERFLOW', 'WORKER_WHILE_FROZEN', 'WORKER_TRACKING_GAP', 'SURFACE_INVENTORY_MISMATCH']);
  const reasons = run.mutationUnknownReasons ||= [];
  if (reasons.length >= 32) { run.additionalUnknownReasonCount = (run.additionalUnknownReasonCount || 0) + 1; return; }
  reasons.push({ code: allowed.has(code) ? code : 'UNCLASSIFIED_UNKNOWN', stage: failureStage, requestIndex: entry ? run.requests.indexOf(entry) : null, ...(typeof ownedPageEvent === 'boolean' ? { eventWasOwnedPage: ownedPageEvent } : {}) });
}
function freezeProbe(phase) {
  const probes = run.freezeDiagnostics ||= [];
  const probe = { phase, frozen, mutationUnknown, fixtureProvisioningUnknown, lifecycleUnknown, pendingTaskCount: trackedTasks.size, pendingTaskKinds: [...trackedTasks].map(task => taskKinds.get(task) || 'unspecified').slice(0, 32), unresolvedRequestIndexes: run.requests.flatMap((entry, index) => requestResolved(entry) ? [] : [index]).slice(0, 32), blockingRequestIndexes: run.requests.flatMap((entry, index) => requestResolved(entry) || unobservedBootstrap(entry) ? [] : [index]).slice(0, 32) };
  if (probes.length < 24) probes.push(probe);
  try {
    const contexts = browser.contexts(); const pages = context.pages();
    probe.browserConnected = browser.isConnected();
    probe.contextCount = contexts.length; probe.soleContextIsOwned = contexts.length === 1 && contexts[0] === context;
    probe.pageCount = pages.length; probe.solePageIsOwned = pages.length === 1 && pages[0] === page;
    probe.pageClosed = page.isClosed(); probe.pageIsAboutBlank = page.url() === 'about:blank';
    probe.dedicatedWorkerCount = page.workers().length; probe.serviceWorkerCount = context.serviceWorkers().length;
    probe.surfaceObserverStarted = workerObservation.startedBeforeNavigation; probe.surfaceObserverHealthy = workerObservation.healthy; probe.unsupportedTargetsSeen = workerObservation.unsupportedTargetsSeen;
    probe.completed = true;
    return probe;
  } catch {
    probe.completed = false;
    throw diagnosticError('FREEZE_PROBE_FAILED');
  }
}
// Dedicated and nested workers are observed through two independent lifetime
// inventories. CDP catches shared/service/unknown targets that Playwright's
// context mutation events do not cover. IDs stay in memory; evidence uses indices.
let browserCdp, pageCdp, ownedContextId, ownedPageTargetId, observerClosingAllowed = false;
const workerRecords = new WeakMap(), targetRecords = new Map();
const workerObservation = { protocol: 'owned-dedicated-workers-v1', startedBeforeNavigation: false, healthy: true, observerLosses: 0, unsupportedTargetsSeen: 0, workers: [], targets: [] };
run.workerObservation = workerObservation;
const TARGET_FILTER = [{ type: 'browser', exclude: true }, { type: 'tab', exclude: true }, {}];
function surfaceLost() {
  workerObservation.healthy = false; workerObservation.observerLosses++;
  markMutationUnknown('SURFACE_OBSERVER_LOST');
}
function unsupportedSurface(code = 'UNSUPPORTED_TARGET') {
  workerObservation.unsupportedTargetsSeen++;
  markMutationUnknown(code);
}
function observeDedicatedWorker(worker) {
  if (workerRecords.has(worker)) { markMutationUnknown('WORKER_TRACKING_GAP'); return; }
  if (workerObservation.workers.length >= 256) { markMutationUnknown('SURFACE_TRACKING_OVERFLOW'); return; }
  const record = { index: workerObservation.workers.length, closed: false };
  workerRecords.set(worker, record); workerObservation.workers.push(record);
  if (!workerObservation.startedBeforeNavigation) markMutationUnknown('WORKER_TRACKING_GAP');
  if (frozen) markMutationUnknown('WORKER_WHILE_FROZEN');
  worker.on('close', () => { record.closed = true; });
}
function observeTarget(info, baseline = false, fromChange = false) {
  if (!info || typeof info.targetId !== 'string') { surfaceLost(); return; }
  let record = targetRecords.get(info.targetId);
  const supportedType = ['page', 'iframe', 'worker'].includes(info.type);
  const type = supportedType || ['shared_worker', 'service_worker'].includes(info.type) ? info.type : 'unsupported';
  if (!record) {
    if (fromChange && workerObservation.startedBeforeNavigation) markMutationUnknown('TARGET_TRACKING_GAP');
    if (targetRecords.size >= 512) { markMutationUnknown('SURFACE_TRACKING_OVERFLOW'); return; }
    record = { index: targetRecords.size, type, closed: false, owned: info.browserContextId === ownedContextId };
    targetRecords.set(info.targetId, record); workerObservation.targets.push(record);
    if (frozen && type !== 'page') markMutationUnknown('WORKER_WHILE_FROZEN');
  } else if (record.closed || record.type !== type) {
    markMutationUnknown('TARGET_TRACKING_GAP');
  }
  if (!supportedType) {
    if (!record.unsupported) { record.unsupported = true; unsupportedSurface(); }
  } else if (!record.owned || (type === 'page' && info.targetId !== ownedPageTargetId) || info.subtype) {
    if (!record.ownershipRejected) { record.ownershipRejected = true; unsupportedSurface('TARGET_OWNERSHIP_AMBIGUOUS'); }
  }
  if (baseline && type !== 'page') markMutationUnknown('TARGET_TRACKING_GAP');
}
function observeTargetClosed(targetId) {
  const record = targetRecords.get(targetId);
  if (!record) { if (!observerClosingAllowed) markMutationUnknown('TARGET_TRACKING_GAP'); return; }
  record.closed = true;
  if (targetId === ownedPageTargetId && !observerClosingAllowed) surfaceLost();
}
async function startSurfaceObserver() {
  browser.on('disconnected', () => { if (!observerClosingAllowed) surfaceLost(); });
  context.on('close', () => { if (!observerClosingAllowed) surfaceLost(); });
  context.on('serviceworker', () => unsupportedSurface());
  try {
    requireFact(page.url() === 'about:blank' && run.requests.length === 0 && page.workers().length === 0 && context.serviceWorkers().length === 0, 'Observer must start before navigation.');
    pageCdp = await bounded(context.newCDPSession(page));
    // This installed Playwright runtime emits CDPSession "close", not the
    // historical "Disconnected" event (verified in its local client source).
    pageCdp.on('close', () => { if (!observerClosingAllowed) surfaceLost(); });
    const { targetInfo } = await bounded(pageCdp.send('Target.getTargetInfo'));
    requireFact(targetInfo.type === 'page' && typeof targetInfo.browserContextId === 'string' && targetInfo.browserContextId && typeof targetInfo.targetId === 'string', 'Owned page target identity unavailable.');
    ownedContextId = targetInfo.browserContextId; ownedPageTargetId = targetInfo.targetId;
    browserCdp = await bounded(browser.newBrowserCDPSession());
    browserCdp.on('close', () => { if (!observerClosingAllowed) surfaceLost(); });
    browserCdp.on('Target.targetCreated', ({ targetInfo }) => observeTarget(targetInfo));
    browserCdp.on('Target.targetInfoChanged', ({ targetInfo }) => observeTarget(targetInfo, false, true));
    browserCdp.on('Target.targetDestroyed', ({ targetId }) => observeTargetClosed(targetId));
    browserCdp.on('Target.targetCrashed', () => surfaceLost());
    await bounded(browserCdp.send('Target.setDiscoverTargets', { discover: true, filter: TARGET_FILTER }));
    const { targetInfos } = await bounded(browserCdp.send('Target.getTargets', { filter: TARGET_FILTER }));
    for (const info of targetInfos) observeTarget(info, true);
    requireFact(targetInfos.length === 1 && targetInfos[0].targetId === ownedPageTargetId && workerObservation.healthy && !mutationUnknown, 'Unexpected baseline browser execution surface.');
    workerObservation.startedBeforeNavigation = true;
  } catch {
    surfaceLost(); throw diagnosticError('SURFACE_OBSERVER_START_FAILED');
  }
}
function surfaceProof(snapshot) {
  const targets = workerObservation.targets;
  const dedicated = targets.filter(t => t.type === 'worker');
  const currentIds = new Set(snapshot.map(info => info.targetId));
  const liveIds = [...targetRecords].filter(([, record]) => !record.closed).map(([id]) => id);
  const inventoryMatch = currentIds.size === liveIds.length && liveIds.every(id => currentIds.has(id));
  return { protocol: workerObservation.protocol, startedBeforeNavigation: workerObservation.startedBeforeNavigation, discoveryHealthy: workerObservation.healthy, observerLosses: workerObservation.observerLosses, unsupportedTargetsSeen: workerObservation.unsupportedTargetsSeen, workersSeen: workerObservation.workers.length, workersClosed: workerObservation.workers.filter(w => w.closed).length, dedicatedTargetsSeen: dedicated.length, dedicatedTargetsClosed: dedicated.filter(t => t.closed).length, livePageWorkers: page.workers().length, liveServiceWorkers: context.serviceWorkers().length, liveDedicatedTargets: snapshot.filter(t => t.type === 'worker').length, liveSharedServiceTargets: snapshot.filter(t => ['shared_worker', 'service_worker'].includes(t.type)).length, liveIframeTargets: snapshot.filter(t => t.type === 'iframe').length, inventoryMatch };
}
function surfaceProofComplete(proof) {
  return proof.startedBeforeNavigation && proof.discoveryHealthy && proof.observerLosses === 0 && proof.unsupportedTargetsSeen === 0 && proof.workersSeen === proof.workersClosed && proof.workersSeen === proof.dedicatedTargetsSeen && proof.dedicatedTargetsSeen === proof.dedicatedTargetsClosed && proof.livePageWorkers === 0 && proof.liveServiceWorkers === 0 && proof.liveDedicatedTargets === 0 && proof.liveSharedServiceTargets === 0 && proof.liveIframeTargets === 0 && proof.inventoryMatch;
}
async function attestFrozenSurfaces() {
  const deadline = Date.now() + 10_000;
  try {
    while (Date.now() < deadline) {
      const { targetInfos } = await bounded(browserCdp.send('Target.getTargets', { filter: TARGET_FILTER }), 5000);
      // Snapshot discovery supplements the lifetime observer; it cannot erase a
      // previously observed unsupported target or substitute for a missing event.
      for (const info of targetInfos) {
        if (!targetRecords.has(info.targetId)) markMutationUnknown('TARGET_TRACKING_GAP');
        observeTarget(info);
      }
      const proof = surfaceProof(targetInfos); run.lastSurfaceProof = proof;
      if (!workerObservation.healthy || workerObservation.unsupportedTargetsSeen || mutationUnknown) throw diagnosticError('SURFACE_FREEZE_FAILED');
      if (surfaceProofComplete(proof)) return proof;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    markMutationUnknown('SURFACE_INVENTORY_MISMATCH');
    throw diagnosticError('SURFACE_FREEZE_FAILED');
  } catch (error) {
    if (diagnosticErrors.get(error) !== 'SURFACE_FREEZE_FAILED') surfaceLost();
    throw diagnosticError('SURFACE_FREEZE_FAILED');
  }
}
let recoveryWrite = Promise.resolve();
let frozen = false, stoppedPhase = null;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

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
function track(promise, kind = 'unspecified') { const task = Promise.resolve(promise).then(value => ({ ok: true, value }), error => ({ ok: false, error })); trackedTasks.add(task); taskKinds.set(task, ['bounded-operation', 'ledger-write', 'request-response', 'response-wait'].includes(kind) ? kind : 'unspecified'); task.finally(() => trackedTasks.delete(task)); return task; }
async function bounded(promise, timeoutMs = 30_000) {
  const observed = track(promise, 'bounded-operation'); let timer;
  try {
    const result = await Promise.race([observed, new Promise(resolve => { timer = setTimeout(() => resolve({ ok: false, error: new Error('Bounded operation timed out.') }), timeoutMs); })]);
    if (!result.ok) throw result.error;
    return result.value;
  } finally { clearTimeout(timer); }
}
function persistRequestLedger() {
  // Serialize writes so a newly observed request cannot overwrite an older
  // unresolved intent or race another atomic rename.
  recoveryWrite = recoveryWrite.then(() => privateJson(path.join(evidence, 'clerk-fixture-recovery.json'), { ...actor, requests: run.requests.map(r => ({ ...r })), lifecycleUnknown })).catch(error => { markMutationUnknown(['ENOSPC', 'EEXIST', 'EACCES', 'EIO', 'ENOENT'].includes(error?.code) ? `LEDGER_PERSIST_${error.code}` : 'LEDGER_PERSIST_FAILED'); });
  track(recoveryWrite, 'ledger-write');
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
    entry.serverOutcome = 'unknown'; entry.state = 'unknown'; markMutationUnknown('MUTATION_5XX', entry);
  } else {
    entry.serverOutcome = 'response-observed-awaiting-finish';
  }
}
function unobservedBootstrap(entry) {
  return entry.dispatchObserved === true && entry.state === 'unobserved' && entry.origin === state.url && entry.method === 'POST' && entry.path === '/api/identity/bootstrap' && entry.status === null && entry.serverOutcome === 'unobserved' && !entry.invalidIntent && (entry.transport === 'awaiting-finish' || (entry.transport === 'failed' && entry.failureKind === 'document-cancellation'));
}
function requestResolved(entry) {
  return (entry.state === 'settled' && Number.isInteger(entry.status) && entry.status >= 200 && entry.status < 500 && !entry.invalidIntent) || (unobservedBootstrap(entry) && entry.reconciliation?.disposition === 'quiesced-and-state-verified');
}
async function drain(timeoutMs = 10_000, allowUnobservedForInspection = false) {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const pending = [...trackedTasks];
    if (!pending.length && run.requests.every(r => requestResolved(r) || (allowUnobservedForInspection && unobservedBootstrap(r)))) return true;
    if (pending.length) await Promise.race([Promise.allSettled(pending), new Promise(resolve => setTimeout(resolve, 50))]);
    else await new Promise(resolve => setTimeout(resolve, 50));
  }
  // The narrow unobserved bootstrap class is not waived: only the stopped
  // readback procedure below can give it a separate reconciliation disposition.
  if (trackedTasks.size) markMutationUnknown('DRAIN_TASKS_PENDING');
  if (run.requests.some(r => !requestResolved(r) && !unobservedBootstrap(r))) markMutationUnknown('DRAIN_UNRESOLVED_MUTATION');
  return false;
}
async function freezeOwnedPage() {
  const before = freezeProbe('before-surface-gate');
  requireFact(before.contextCount === 1 && before.soleContextIsOwned && before.pageCount === 1 && before.solePageIsOwned, 'Unexpected owned browser surface; preserve state.', 'FREEZE_SURFACE_MISMATCH');
  try { await page.goto('about:blank'); }
  catch {
    freezeProbe('navigation-failed');
    throw diagnosticError('FREEZE_NAVIGATION_FAILED');
  }
  frozen = true;
  const parked = freezeProbe('after-navigation');
  requireFact(parked.pageIsAboutBlank && parked.dedicatedWorkerCount === 0 && parked.serviceWorkerCount === 0, 'Owned browser work was not frozen.', 'FREEZE_NOT_QUIET');
  run.surfaceFreezeProof = await attestFrozenSurfaces();
  const drained = await drain(10_000, true);
  freezeProbe(drained ? 'after-observer-drain' : 'observer-drain-failed');
  requireFact(drained, 'Observers or non-bootstrap mutations did not drain after freeze.', 'FREEZE_OBSERVER_DRAIN_FAILED');
  requireFact(!mutationUnknown && !fixtureProvisioningUnknown && !lifecycleUnknown, 'An unknown non-bootstrap effect cannot be reconciled.', 'FREEZE_STICKY_UNKNOWN');
  run.freeze = { page: 'about:blank', contexts: 1, pages: 1, dedicatedWorkers: 0, serviceWorkers: 0 };
}
async function reconcileStopped(phase) {
  requireFact(['current', 'final'].includes(phase) && run.before && run.workspaceId && run.actorId, 'Stopped proof requires the real UI workspace baseline.', 'STOP_PROOF_PRECONDITION');
  await freezeOwnedPage();
  lifecycle(`stop-${phase}`); stoppedPhase = phase;
  state = JSON.parse(await readFile(runPath, 'utf8'));
  const database = await readOnlyDb(run.workspaceId, run.actorId, true);
  assertOwnedIdentity(database);
  if (phase === 'current') {
    assertBaseline(database);
    requireFact(equal(durable(database), durable(run.before)), 'Historical state changed before stopped readback.');
  } else {
    requireFact(run.afterReload && run.status === 'passed', 'Final reconciliation requires accepted recovery and reload proof.');
    assertPersistedRecovery(run.before, database, run.recoveryOperationId);
    requireFact(equal(durable(database), durable(run.afterReload)), 'Accepted recovery evidence changed before stopped readback.');
  }
  const stopBytes = await readFile(path.join(evidence, `recovery-stop-${phase}.json`));
  const stop = JSON.parse(stopBytes);
  requireFact(stop.status === 'stopped-attested' && stop.revision === state.revision && stop.pid === state.pid && stop.started === state.started && stop.postgres.otherSessions === 0 && stop.postgres.dataDirectory === database.attestation.dataDirectory, 'Stopped readback attestation mismatch.');
  const proof = { status: 'verified-while-stopped', phase, revision: state.revision, stopSha256: sha256(stopBytes), assertions: phase === 'current' ? 'original-owner-grant-baseline' : 'accepted-recovery-lineage-and-reload', clerkUserId: actor.userId, actorId: run.actorId, workspaceId: run.workspaceId, freeze: run.freeze, surfaceObserver: run.surfaceFreezeProof, database, requests: run.requests.map(r => ({ ...r })), limitation: 'Unobserved bootstrap delivery and individual writes are not proven.' };
  const proofPath = path.join(evidence, `recovery-state-${phase}.json`);
  await privateJson(proofPath, proof);
  const proofHash = sha256(await readFile(proofPath));
  for (const entry of run.requests.filter(unobservedBootstrap)) entry.reconciliation = { disposition: 'quiesced-and-state-verified', phase, proofSha256: proofHash };
  run.reconciliations = [...(run.reconciliations || []), { phase, proofSha256: proofHash, stopSha256: proof.stopSha256, limitation: proof.limitation }];
  persistRequestLedger();
  requireFact(await drain() && !mutationUnknown, 'New ambiguity appeared during stopped readback.');
}
function control(verb) {
  return execFileSync('python3', [path.join(root, '.cursor/skills/verify-slowlane/scripts/control.py'), verb, runPath], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] });
}
function lifecycle(phase) {
  lifecycleUnknown = true;
  const result = execFileSync('python3', [path.join(root, '.cursor/skills/verify-slowlane/scripts/pilot-recovery-lifecycle.py'), phase, runPath], { encoding: 'utf8', timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] });
  lifecycleUnknown = false; return result;
}
function safeError(error) { return { reasonCode: diagnosticErrors.get(error) || 'UNCLASSIFIED_FAILURE', name: /^[A-Za-z][A-Za-z0-9]{0,31}$/u.test(error?.name || '') ? error.name : 'Error', message: 'Journey failed; inspect private redacted evidence and run logs.' }; }
async function action(name, fn) { run.actions.push({ name, phase: 'before', path: new URL(page.url()).pathname }); await fn(); run.actions.push({ name, phase: 'after', path: new URL(page.url()).pathname }); }
async function pageEvidence(name) {
  if (!page || !state || !signedIn || !actor.userId || new URL(page.url()).origin !== state.url || !/^\/(?:settings\/workspaces|brand)\/?$/u.test(new URL(page.url()).pathname)) return;
  const subject = await bounded(page.evaluate(() => globalThis.Clerk?.user?.id || globalThis.Clerk?.client?.user?.id || null)).catch(() => null);
  if (subject !== actor.userId) return;
  const png = path.join(evidence, `${name}.png`); await page.screenshot({ path: png, fullPage: true }); await chmod(png, 0o600);
  const aria = path.join(evidence, `${name}.aria.txt`); await writeFile(aria, await page.locator('body').ariaSnapshot(), { mode: 0o600 }); await chmod(aria, 0o600);
}
async function apiGet(route) { return bounded(page.evaluate(async (url) => { const r = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(15_000), credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } }); return { status: r.status, body: await r.json() }; }, route)); }
async function readOnlyDb(workspaceId, actorId, stopped = false) {
  const sql = postgres(state.database, { max: 1, prepare: false, connect_timeout: 5, idle_timeout: 5, connection: { default_transaction_read_only: 'on', statement_timeout: 10000 } });
  try {
    const attest = async () => {
      const [facts] = await sql`select current_setting('data_directory') as data_directory, (select count(*)::int from pg_stat_activity where datname=current_database() and pid<>pg_backend_pid()) as other_sessions`;
      requireFact(await realpath(facts.data_directory) === await realpath(path.join(state.scratch, 'pg')) && facts.other_sessions === 0, 'Stopped owned database is not quiescent.');
      return { dataDirectory: facts.data_directory, otherSessions: facts.other_sessions };
    };
    const attestation = stopped ? await attest() : undefined;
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
    const ops = await sql`select actor_user_id::text, operation_id::text, purpose, result_workspace_id::text from identity_operations where actor_user_id=${actorId} or result_workspace_id=${workspaceId} order by created_at, operation_id`;
    const audits = await sql`select to_jsonb(t) as row from identity_audit_events t where workspace_id=${workspaceId} order by id`;
    const owners = await sql`select w.id::text, w.owner_user_id::text, m.user_id::text from identity_workspaces w join identity_memberships m on m.workspace_id=w.id where w.id=${workspaceId} order by m.user_id`;
    const actorMapping = await sql`select id::text, clerk_user_id from users where id=${actorId} or clerk_user_id=${actor.userId} order by id`;
    const preferences = await sql`select user_id::text, selected_workspace_id::text, version from identity_preferences where user_id=${actorId}`;
    const workspaces = await sql`select id::text, owner_user_id::text from identity_workspaces order by id`;
    const actorGrants = await sql`select id::text, workspace_id::text from billing_pilot_grants where issued_by=${actorId} order by id`;
    const actorSlots = await sql`select grant_id::text, workspace_id::text from billing_pilot_actor_slots where actor_id=${actorId} order by grant_id`;
    if (stopped) requireFact(equal(attestation, await attest()), 'Stopped database attestation changed during readback.');
    return { tables: rows, identityOperations: ops, audits: audits.map(r => r.row), owners, identity: { actorMapping, preferences, workspaces, actorGrants, actorSlots }, ...(stopped ? { attestation } : {}) };
  } finally { await sql.end({ timeout: 5 }); }
}
function tableRows(snapshot, table) { return (snapshot?.tables?.[table] || []).map((entry) => entry.row); }
function requireFact(ok, message, diagnosticCode) { if (!ok) { if (diagnosticCode) throw diagnosticError(diagnosticCode); throw new Error(message); } }
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const durable = ({ identity, attestation, ...proof }) => proof;
function assertOwnedIdentity(snapshot) {
  const i = snapshot.identity;
  requireFact(equal(i.actorMapping, [{ id: run.actorId, clerk_user_id: actor.userId }]), 'Exact Clerk-to-local actor mapping mismatch.');
  requireFact(i.preferences.length === 1 && i.preferences[0].user_id === run.actorId && i.preferences[0].selected_workspace_id === run.workspaceId && i.preferences[0].version >= 1, 'Exact selected workspace preferences missing.');
  requireFact(equal(i.workspaces, [{ id: run.workspaceId, owner_user_id: run.actorId }]) && i.actorGrants.length === 1 && i.actorGrants[0].workspace_id === run.workspaceId && i.actorSlots.length === 1 && i.actorSlots[0].workspace_id === run.workspaceId && i.actorSlots[0].grant_id === i.actorGrants[0].id, 'Extra or mismatched owned workspace/grant/slot.');
}
function assertBaseline(before) {
  assertOwnedIdentity(before);
  for (const table of ['billing_pilot_opening_entries', 'billing_pilot_resource_allocations', 'billing_pilot_allocation_generations']) requireFact(tableRows(before, table).length === 0, 'Historical empty fixture has unexpected inventory/allocation evidence.');
  const grants = tableRows(before, 'billing_pilot_grants'), slots = tableRows(before, 'billing_pilot_actor_slots');
  const headers = tableRows(before, 'billing_pilot_opening_headers');
  const creates = before.identityOperations.filter(o => o.purpose === 'workspace_create');
  requireFact(grants.length === 1 && slots.length === 1 && headers.length === 1 && creates.length === 1 && before.identityOperations.length === 1, 'Exactly one original grant, slot, header and creation intent required.');
  const g = grants[0], slot = slots[0], h = headers[0], op = creates[0];
  requireFact(g.workspace_id === run.workspaceId && g.issued_by === run.actorId && g.source === 'workspace_create' && g.state === 'active' && g.source_operation_id === op.operation_id && op.actor_user_id === run.actorId && op.operation_id === run.requests.find(r => r.kind === 'workspace-create')?.operationId, 'Original grant must bind actual UI creation operation.');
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
  assertBaseline(before); assertOwnedIdentity(after);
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
  requireFact(intents.length === 1 && intents[0].operation_id === operationId && intents[0].actor_user_id === run.actorId && intents[0].result_workspace_id === run.workspaceId && after.identityOperations.length === before.identityOperations.length + 1, 'Exactly one matching recovery intent required.');
  const newAudits = after.audits.filter(a => !before.audits.some(b => b.id === a.id));
  const identityAudits = newAudits.filter(a => a.action === 'identity.workspace.pilot_competitor_recovered');
  const billingAudits = newAudits.filter(a => a.action === 'billing.pilot.opening_recorded');
  requireFact(newAudits.length === 2 && identityAudits.length === 1 && billingAudits.length === 1, 'Exactly one identity and one billing recovery audit required.');
  const identityAudit = identityAudits[0], billingAudit = billingAudits[0];
  requireFact(identityAudit.actor_user_id === run.actorId && identityAudit.actor_kind === 'user' && identityAudit.workspace_id === run.workspaceId && identityAudit.target_type === 'workspace' && identityAudit.target_id === run.workspaceId && equal(identityAudit.metadata, {}), 'Recovery identity audit tuple mismatch.');
  requireFact(billingAudit.id === header.audit_id && billingAudit.actor_user_id === run.actorId && billingAudit.actor_kind === 'user' && billingAudit.workspace_id === run.workspaceId && billingAudit.target_type === 'pilot_grant' && billingAudit.target_id === header.grant_id && billingAudit.metadata?.opening_id === header.id && billingAudit.metadata?.sequence === 2, 'Recovery billing audit/header correlation mismatch.');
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
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined, args: await recoveryChromiumArgs() });
  context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } }); page = await context.newPage(); page.setDefaultTimeout(30_000);
  context.on('page', observedPage => { markMutationUnknown('UNEXPECTED_PAGE_EVENT', null, observedPage === page); });
  page.on('worker', observeDedicatedWorker);
  context.on('request', req => {
    const u = new URL(req.url());
    if (u.origin !== state.url || ['GET', 'HEAD', 'OPTIONS'].includes(req.method())) return;
    const kind = req.method() === 'POST' && u.pathname === '/api/identity/workspaces' ? 'workspace-create' : req.method() === 'POST' && u.pathname === `/api/billing/workspaces/${run.workspaceId}/pilot/competitor-recovery` ? 'competitor-recovery' : 'other-mutation';
    const entry = { kind, origin: u.origin, method: req.method(), path: u.pathname, dispatchObserved: true, state: 'unobserved', status: null, operationId: null, transport: 'awaiting-finish', serverOutcome: 'unobserved' };
    run.requests.push(entry); requestLedger.set(req, entry);
    if (frozen) markMutationUnknown('MUTATION_WHILE_FROZEN', entry);
    if (u.pathname === '/api/identity/bootstrap') {
      try { const body = JSON.parse(req.postData() || 'null'); requireFact(req.method() === 'POST' && body && !Array.isArray(body) && Object.keys(body).length === 0, 'Invalid bootstrap intent.'); }
      catch { entry.invalidIntent = true; markMutationUnknown('INVALID_BOOTSTRAP_INTENT', entry); }
    }
    if (kind !== 'other-mutation') {
      try {
        const body = JSON.parse(req.postData() || '{}'); entry.operationId = typeof body.operationId === 'string' ? body.operationId : null;
        requireFact(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(entry.operationId || ''), 'Missing real operation UUID.');
        if (kind === 'competitor-recovery') { requireFact(Object.keys(body).length === 1, 'Unexpected recovery request fields.'); run.recoveryOperationId = entry.operationId; }
      } catch { entry.invalidIntent = true; markMutationUnknown('INVALID_OPERATION_INTENT', entry); }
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
      if (e.state === 'unknown') markMutationUnknown(e.status === null ? 'FINISH_WITHOUT_RESPONSE' : 'MUTATION_5XX', e);
      persistRequestLedger();
    }).catch(() => {
      if (!bootstrapCommitObserved(e)) { e.state = 'unknown'; markMutationUnknown('RESPONSE_LOOKUP_FAILED', e); }
      persistRequestLedger();
    }), 'request-response');
  });
  context.on('requestfailed', req => {
    const e = requestLedger.get(req); if (!e) return;
    e.transport = 'failed';
    e.failureKind = req.failure()?.errorText === 'net::ERR_ABORTED' ? 'document-cancellation' : 'other-transport-failure';
    if (!bootstrapCommitObserved(e) && !unobservedBootstrap(e)) { e.state = 'unknown'; markMutationUnknown('TRANSPORT_FAILURE', e); }
    persistRequestLedger();
  });
  failureStage = 'start-owned-browser-surface-observer';
  await startSurfaceObserver();
  failureStage = 'real-clerk-test-sign-in';
  await signIn({ email, password, organizationName: orgName, setupClerkTestingToken });
  failureStage = 'ui-workspace-creation';
  const workspaceName = `Recovery ${runId}`; const section = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Create a workspace', exact: true }) });
  await section.getByRole('button', { name: 'New workspace', exact: true }).click(); await section.getByRole('textbox', { name: 'Name', exact: true }).fill(workspaceName);
  const createResponse = track(page.waitForResponse(r => new URL(r.url()).origin === state.url && new URL(r.url()).pathname === '/api/identity/workspaces' && r.request().method() === 'POST', { timeout: 30_000 }), 'response-wait');
  await action('create-workspace-with-historical-storage-collector', () => section.getByRole('button', { name: 'Create workspace', exact: true }).click()); const created = await createResponse;
  if (!created.ok || created.value.status() !== 200) throw new Error(`Workspace UI creation did not return HTTP 200.`);
  if (!await drain(10_000, true) || run.requests.filter(r => r.kind === 'workspace-create').length !== 1 || run.requests.find(r => r.kind === 'workspace-create')?.state !== 'settled' || run.requests.find(r => r.kind === 'workspace-create')?.status !== 200) throw new Error('Workspace-create operation ID and request did not settle exactly once.');
  const list = await apiGet('/api/identity/workspaces'); const workspace = list.body?.data?.items?.find(w => w.name === workspaceName);
  if (list.status !== 200 || !workspace || workspace.role !== 'owner') throw new Error('UI-created workspace is not confirmed with owner membership.');
  run.workspaceId = workspace.id; const me = await apiGet('/api/identity/me'); requireFact(me.status === 200 && typeof me.body?.data?.actor?.id === 'string', 'Actor lookup failed.'); run.actorId = me.body.data.actor.id;
  run.before = await readOnlyDb(workspace.id, run.actorId); assertBaseline(run.before);
  await pageEvidence('owner-recovery-workspace-created');
  failureStage = 'stop-and-verify-historical-state';
  await reconcileStopped('current');
  failureStage = 'restore-current-composition';
  lifecycle('current'); stoppedPhase = null; frozen = false;
  state = JSON.parse(await readFile(runPath, 'utf8'));
  run.stages.push({ id: 'restore-current-composition-after-stopped-state-proof', status: 'passed' });
  failureStage = 'owner-recovery-ui';
  await page.goto(`${state.url}/brand`);
  await expect(page.getByRole('heading', { name: 'Free pilot storage', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Restore competitor capacity tracking', exact: true })).toBeVisible();
  const resumedSubject = await bounded(page.evaluate(() => globalThis.Clerk?.user?.id || globalThis.Clerk?.client?.user?.id || null));
  const resumedMe = await apiGet('/api/identity/me');
  requireFact(resumedSubject === actor.userId && resumedMe.status === 200 && resumedMe.body?.data?.actor?.id === run.actorId && resumedMe.body.data.selectedWorkspaceId === workspace.id, 'Normal resumed subject/selected workspace mismatch.');
  const initialSummary = await apiGet(`/api/billing/workspaces/${workspace.id}/pilot`);
  if (initialSummary.status !== 200 || initialSummary.body?.data?.meters?.['storage.bytes']?.totals?.state !== 'verified') throw new Error('Resumed pilot storage eligibility failed.');
  const competitor = initialSummary.body?.data?.meters?.['intelligence.competitors'];
  if (competitor?.totals?.state !== 'unavailable' || competitor.totals.reason !== 'missing_source_binding') throw new Error('Historical enrollment did not produce the expected unavailable competitor capacity.');
  const before = run.before;
  requireFact(equal(durable(before), durable(await readOnlyDb(workspace.id, run.actorId))), 'Composition restart changed persisted historical evidence.');
  const check = page.getByRole('checkbox', { name: /i understand and want to record the current competitor inventory/i });
  await action('acknowledge-current-inventory-disclosure', () => check.check());
  const post = track(page.waitForResponse(r => new URL(r.url()).origin === state.url && new URL(r.url()).pathname === `/api/billing/workspaces/${workspace.id}/pilot/competitor-recovery` && r.request().method() === 'POST', { timeout: 30_000 }), 'response-wait');
  await action('explicitly-record-current-competitor-inventory', () => page.getByRole('button', { name: 'Record current inventory', exact: true }).click());
  const observed = await post;
  requireFact(observed.ok && observed.value.status() === 200, 'Recovery did not return HTTP 200.');
  requireFact(await drain(10_000, true), 'Recovery network work did not settle.');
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
  requireFact(equal(durable(afterDb), durable(run.afterReload)), 'Durable evidence changed after reload.');
  requireFact(await drain(10_000, true), 'Reload network did not settle.');
  await pageEvidence('owner-recovery-after-reload');
  if (run.requests.filter(x => x.kind === 'competitor-recovery').length !== 1) throw new Error('More than one recovery POST was observed.');
  run.stages.push({ id: 'brand-owner-empty-inventory-recovery-post-200-reload', status: 'passed', emptyInventoryOnly: true });
  run.status = 'passed';
} catch (error) {
  run.failedStage = failureStage; run.error = safeError(error); if (page) await pageEvidence('owner-recovery-failure').catch(() => {});
} finally {
  let stoppedVerified = false;
  if (run.status === 'passed') {
    try { await reconcileStopped('final'); stoppedVerified = true; run.cleanup.finalAttestation = 'stopped-state-verified'; }
    catch (error) { run.status = 'failed'; run.failedStage = 'final-stop-and-state-proof'; run.error = safeError(error); run.cleanup.finalAttestation = 'failed-preserved'; }
  }
  // Only a verified, frozen, stopped final state permits expected observer
  // shutdown. Any earlier disconnect remains sticky and cannot authorize cleanup.
  observerClosingAllowed = stoppedVerified && !mutationUnknown && workerObservation.healthy && surfaceProofComplete(run.surfaceFreezeProof);
  if (context) await bounded(context.close(), 10_000).catch(() => { markMutationUnknown('CONTEXT_CLOSE_FAILED'); });
  if (pageCdp) await bounded(pageCdp.detach(), 5000).catch(() => { if (!observerClosingAllowed) surfaceLost(); });
  if (browserCdp) await bounded(browserCdp.detach(), 5000).catch(() => { if (!observerClosingAllowed) surfaceLost(); });
  if (browser) await bounded(browser.close(), 10_000).catch(() => { markMutationUnknown('BROWSER_CLOSE_FAILED'); });
  const drained = await drain();
  const unknown = fixtureProvisioningUnknown || lifecycleUnknown || mutationUnknown || !drained || run.requests.some(r => !requestResolved(r));
  if (!stoppedVerified || unknown) {
    run.cleanup.clerk = 'quarantined-unverified-state'; run.cleanup.local = 'preserved-for-exact-resolution';
    run.quarantine = { requests: run.requests.map(entry => ({ ...entry })), mutationUnknown, mutationUnknownReasons: run.mutationUnknownReasons || [], lifecycleUnknown, fixtureProvisioningUnknown, stoppedPhase, note: 'Preserve exact fixtures and local state; individual unobserved bootstrap outcomes remain unproven.' };
    if (fixtureClaimed) await privateJson(path.join(evidence, 'clerk-fixture-recovery.json'), { ...actor, quarantine: run.quarantine }).catch(() => { run.cleanup.recovery = 'failed-scratch-preserved'; });
  } else if (fixtureClaimed && clerk) {
    try {
      if (actor.sessionId) { await bounded(clerk.sessions.revokeSession(actor.sessionId)); actor.sessionId = null; await privateJson(fixturePath, actor); }
      if (actor.organizationId) { await bounded(clerk.organizations.deleteOrganization(actor.organizationId)); actor.organizationId = null; await privateJson(fixturePath, actor); }
      if (actor.userId) { await bounded(clerk.users.deleteUser(actor.userId)); actor.userId = null; await privateJson(fixturePath, actor); }
      requireFact(await drain() && !mutationUnknown, 'Cleanup work did not settle.');
      await rm(fixturePath, { force: true }); await rm(path.join(evidence, 'clerk-fixture-recovery.json'), { force: true }); run.cleanup.clerk = 'passed';
    } catch { run.cleanup.clerk = 'failed-preserve-exact-fixture-ids'; }
    if (run.cleanup.clerk === 'passed') {
      try { lifecycle('cleanup-stopped'); run.cleanup.local = 'passed'; run.cleanup.finalDoctor = 'not-applicable-server-stopped'; }
      catch { run.cleanup.local = 'failed-preserved'; }
    } else run.cleanup.local = 'preserved-for-fixture-cleanup';
  }
  run.bootstrapObservationLimit = 'Reconciled bootstrap requests remain individually unobserved: neither delivery nor their particular profile/preference writes are certified.';
  run.status = run.status === 'passed' && run.cleanup.clerk === 'passed' && run.cleanup.local === 'passed' ? 'passed' : 'failed';
  await privateJson(path.join(evidence, 'pilot-competitor-recovery-result.json'), run).catch(() => {});
}

if (run.status !== 'passed') { console.error(`FAIL owner recovery at ${run.failedStage || failureStage}; private evidence retained.`); process.exitCode = 1; }
else console.log('PASS owner recovery browser proof; owned TEST fixtures and isolated run cleaned.');
