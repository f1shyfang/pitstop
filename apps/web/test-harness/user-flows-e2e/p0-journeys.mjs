#!/usr/bin/env node
import { createRequire } from "node:module";
import { mkdirSync, writeFileSync, chmodSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const requirePlaywright = createRequire("/opt/codex/cua_node/lib/node_modules/playwright/package.json");
const { chromium } = requirePlaywright("playwright");
const ORIGIN = "http://127.0.0.1:3210";
const OUTPUT_DIR = process.env.SLOWLANE_USER_FLOWS_OUTPUT_DIR;
const RESUME_SCOPE = process.env.SLOWLANE_USER_FLOWS_SCOPE ?? "all";
const RESUME_WORKSPACE_ID = process.env.SLOWLANE_USER_FLOWS_RESUME_WORKSPACE_ID;
const RESUME_SCOPES = new Set(["all", "brand", "brand-products", "creative", "outsider", "independent"]);
const WHOLE_RUN_MS = 8 * 60_000;
const CLEANUP_RESERVE_MS = 20_000;
const SETTLE_RESERVE_MS = 5_000;
const WORK_RUN_MS = WHOLE_RUN_MS - CLEANUP_RESERVE_MS;
const CONTEXT_CLOSE_MS = 5_000;
const BROWSER_CLOSE_MS = 10_000;
const FLOW_MS = 45_000;
const SUBJECT_COOKIE = "sl_user_flows_subject";
const EXPECTED_EMAIL = (subject) => `${subject}@slowlane-e2e.invalid`;
const startedAt = Date.now();
const records = [];
const activeContexts = new Set();
let haltAfterBoundedTimeout = false;
const originalTasks = [];
const contextClosePromises = new WeakMap();
const flowStartedAt = new WeakMap();
const flowPages = new WeakMap();
const artifacts = {
  format: "slowlane-p0-user-flows-v1",
  origin: ORIGIN,
  startedAt: new Date(startedAt).toISOString(),
  results: records,
  identities: {},
  workspaces: [],
  invitations: [],
  brandProfiles: [],
  brandProducts: [],
  creativeDrafts: [],
  personas: [],
  apiStatuses: [],
  pageErrors: 0,
  blockedExternalRequests: 0,
  shutdown: [],
  holds: [],
  resume: null,
};

class FlowBlocked extends Error {}
class FlowFailure extends Error {}

function retainOriginal(label, promise) {
  const task = { label, state: "pending", promise };
  originalTasks.push(task);
  promise.then(
    () => { task.state = "fulfilled"; },
    () => { task.state = "rejected"; },
  );
  return task;
}

function armResponse(page, label, predicate, timeout = 12_000) {
  return retainOriginal(`response:${label}`, page.waitForResponse(predicate, { timeout })).promise;
}

function hold(reason, evidence = {}) {
  haltAfterBoundedTimeout = true;
  artifacts.holds.push({ reason, ...evidence });
  records.push({ name: "lifecycle cleanup", status: "hold", reason });
}

async function settleOriginalsBeforeReport() {
  const pending = originalTasks.filter((task) => task.state === "pending");
  if (!pending.length) return true;
  const remaining = Math.max(1, WHOLE_RUN_MS - (Date.now() - startedAt));
  let timer;
  const outcome = await Promise.race([
    Promise.allSettled(pending.map((task) => task.promise)).then(() => "settled"),
    new Promise((resolve) => { timer = setTimeout(() => resolve("timeout"), remaining); }),
  ]);
  clearTimeout(timer);
  if (outcome !== "settled") {
    const unsettled = originalTasks.filter((task) => task.state === "pending");
    hold("Original flow or browser cleanup work remained unsettled at the overall deadline.", { unsettled: unsettled.map(({ label }) => label) });
    return false;
  }
  return true;
}

async function boundedShutdown(kind, action, maxWaitMs) {
  const remaining = Math.max(1, Math.min(maxWaitMs, WHOLE_RUN_MS - (Date.now() - startedAt) - SETTLE_RESERVE_MS));
  const original = Promise.resolve().then(action);
  retainOriginal(`${kind}:original`, original);
  let timer;
  const outcome = await Promise.race([
    original.then(() => "settled", () => "rejected"),
    new Promise((resolve) => { timer = setTimeout(() => resolve("timeout"), remaining); }),
  ]);
  clearTimeout(timer);
  artifacts.shutdown.push({ kind, outcome });
  original.catch(() => {});
  if (outcome !== "settled") hold(`Original ${kind} shutdown did not receive a successful settlement.`, { kind, outcome });
  return outcome === "settled";
}

async function closeContext(context) {
  const prior = contextClosePromises.get(context);
  if (prior) return prior;
  const close = boundedShutdown("browser-context", () => context.close(), CONTEXT_CLOSE_MS);
  contextClosePromises.set(context, close);
  const closed = await close;
  if (closed) activeContexts.delete(context);
  return closed;
}

async function newRegisteredContext(browser, options) {
  if (haltAfterBoundedTimeout) throw new FlowBlocked("Runner HOLD latched before browser context creation.");
  const context = await browser.newContext(options);
  activeContexts.add(context);
  if (haltAfterBoundedTimeout) {
    await closeContext(context);
    throw new FlowBlocked("Runner HOLD latched while browser context creation was pending.");
  }
  return context;
}

async function launchBrowserBounded() {
  const remaining = WORK_RUN_MS - (Date.now() - startedAt);
  if (remaining <= 0) throw new FlowBlocked("The eight-minute whole-run deadline elapsed before Chromium launch.");
  const launch = chromium.launch({ headless: true, executablePath: "/usr/bin/chromium", args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  retainOriginal("chromium.launch", launch);
  let timer;
  let timedOut = false;
  launch.then((browser) => {
    if (timedOut) void boundedShutdown("late-browser-launch", () => browser.close(), BROWSER_CLOSE_MS);
  }).catch(() => {});
  try {
    return await Promise.race([
      launch,
      new Promise((_, reject) => { timer = setTimeout(() => { timedOut = true; hold("Chromium launch remained unsettled at the work deadline."); reject(new FlowBlocked("Chromium launch exceeded the eight-minute whole-run deadline.")); }, remaining); }),
    ]);
  } finally { clearTimeout(timer); }
}

function safePath(url) {
  try {
    const parsed = new URL(url, ORIGIN);
    return `${parsed.pathname}`;
  } catch {
    return "/<invalid-url>";
  }
}

function markJourneyStep(record, page, name, edge) {
  flowPages.set(record, page);
  record.steps ??= [];
  record.steps.push({
    name,
    edge,
    elapsedMs: Math.max(0, Date.now() - (flowStartedAt.get(record) ?? Date.now())),
    pathname: safePath(page.url()),
  });
}

async function captureHoldUiDiagnostics(page) {
  return page.evaluate(() => {
    const visible = (element) => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return (
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        Number(style.opacity) !== 0 &&
        rect.width > 0 &&
        rect.height > 0
      );
    };
    const exactVisibleText = (selector, expected) =>
      [...document.querySelectorAll(selector)].some(
        (element) => element.textContent?.trim() === expected && visible(element),
      );
    const exactVisibleButton = (expected) =>
      [...document.querySelectorAll("button")].some((element) => {
        const name = element.getAttribute("aria-label") ?? element.textContent?.trim() ?? "";
        return name === expected && visible(element);
      });
    return {
      pathname: window.location.pathname,
      headings: {
        brand: exactVisibleText("h1,h2,h3", "Brand"),
        products: exactVisibleText("h1,h2,h3", "Products"),
        studio: exactVisibleText("h1,h2,h3", "Studio"),
        influencers: exactVisibleText("h1,h2,h3", "Influencers"),
      },
      buttons: {
        addProduct: exactVisibleButton("Add product"),
        saveProduct: exactVisibleButton("Save product"),
        saveDraft: exactVisibleButton("Save draft"),
        newScriptRevision: exactVisibleButton("New script revision"),
        saveNewRevision: exactVisibleButton("Save new revision"),
        newInfluencer: exactVisibleButton("New influencer"),
        savePersona: exactVisibleButton("Save persona"),
      },
    };
  });
}

function assertRuntime() {
  if (!OUTPUT_DIR || !isAbsolute(OUTPUT_DIR))
    throw new Error("SLOWLANE_USER_FLOWS_OUTPUT_DIR must be an absolute root-owned private directory.");
  const output = resolve(OUTPUT_DIR);
  if (output === process.cwd() || output.startsWith(`${process.cwd()}/`))
    throw new Error("The private E2E report directory must be outside the repository.");
  if (!RESUME_SCOPES.has(RESUME_SCOPE)) throw new Error("SLOWLANE_USER_FLOWS_SCOPE must be all, brand, brand-products, creative, outsider, or independent.");
  if (RESUME_SCOPE !== "all" && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(RESUME_WORKSPACE_ID ?? ""))
    throw new Error("Resume scopes require SLOWLANE_USER_FLOWS_RESUME_WORKSPACE_ID as a UUID.");
  if (RESUME_SCOPE === "all" && RESUME_WORKSPACE_ID)
    throw new Error("SLOWLANE_USER_FLOWS_RESUME_WORKSPACE_ID requires a non-all scope.");
}

function apiPath(workspaceId, suffix) {
  return suffix.replaceAll(":workspaceId", encodeURIComponent(workspaceId));
}

async function apiGet(page, path) {
  if (!path.startsWith("/api/")) throw new Error("Verification requests must use a same-origin API path.");
  const result = await page.evaluate(async (pathname) => {
    const response = await fetch(pathname, { credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } });
    let body;
    try { body = await response.json(); } catch { body = null; }
    return { status: response.status, body };
  }, path);
  artifacts.apiStatuses.push({ method: "GET", path: safePath(path), status: result.status });
  if (result.status < 200 || result.status >= 300)
    throw new FlowFailure(`GET ${safePath(path)} returned HTTP ${result.status}.`);
  if (!result.body || typeof result.body !== "object" || !Object.hasOwn(result.body, "data"))
    throw new FlowFailure(`GET ${safePath(path)} did not return the standard API data envelope.`);
  return result.body.data;
}

function check(condition, message) {
  if (!condition) throw new FlowFailure(message);
}

function safeErrorMessage(error) {
  const name = error instanceof Error && /^[A-Za-z][A-Za-z0-9]*$/.test(error.name) ? error.name : "Error";
  const raw = error instanceof Error ? error.message : String(error ?? "Unexpected failure.");
  const sanitized = raw
    .replace(/https?:\/\/[^\s"'<>]+/giu, "<url>")
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/gu, "<email>")
    .replace(/\bBearer\s+[^\s,;]+/giu, "Bearer <redacted>")
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/gu, "<token>")
    .replace(/\b(authorization|access[_-]?token|refresh[_-]?token|invite[_-]?token|secret|cookie)\b\s*[:=]\s*["']?[^,;\s"']+/giu, "$1=<redacted>")
    .replace(/[\u0000-\u001f\u007f]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 600);
  return `${name}: ${sanitized || "No diagnostic message was supplied."}`;
}

async function expectStatus(page, path, expected) {
  const result = await page.evaluate(async (pathname) => {
    const response = await fetch(pathname, { credentials: "same-origin", cache: "no-store", headers: { accept: "application/json" } });
    return { status: response.status };
  }, path);
  artifacts.apiStatuses.push({ method: "GET", path: safePath(path), status: result.status });
  check(result.status === expected, `GET ${safePath(path)} returned HTTP ${result.status}, expected ${expected}.`);
}

function contextRecorder(context, page) {
  context.on("request", (request) => {
    let parsed;
    try { parsed = new URL(request.url()); } catch { artifacts.blockedExternalRequests++; return; }
    if (parsed.origin !== ORIGIN) artifacts.blockedExternalRequests++;
  });
  context.on("page", (nextPage) => {
    nextPage.on("pageerror", () => { artifacts.pageErrors++; });
  });
  page.on("pageerror", () => { artifacts.pageErrors++; });
  page.on("response", (response) => {
    const path = safePath(response.url());
    if (path.startsWith("/api/")) artifacts.apiStatuses.push({ method: response.request().method(), path, status: response.status() });
  });
  return context.route("**/*", async (route) => {
    let parsed;
    try { parsed = new URL(route.request().url()); } catch { artifacts.blockedExternalRequests++; await route.abort(); return; }
    if (parsed.origin !== ORIGIN) {
      artifacts.blockedExternalRequests++;
      await route.abort("blockedbyclient");
      return;
    }
    await route.continue();
  });
}

async function newSubjectPage(browser, subject) {
  const context = await newRegisteredContext(browser, {
    viewport: { width: 1440, height: 1000 },
    acceptDownloads: false,
    serviceWorkers: "block",
  });
  if (haltAfterBoundedTimeout) {
    await closeContext(context);
    throw new FlowBlocked("Runner HOLD latched before browser context setup completed.");
  }
  await context.addCookies([{
    name: SUBJECT_COOKIE,
    value: subject,
    url: ORIGIN,
    httpOnly: false,
    sameSite: "Lax",
  }]);
  if (haltAfterBoundedTimeout) {
    await closeContext(context);
    throw new FlowBlocked("Runner HOLD latched while configuring the browser context.");
  }
  const page = await context.newPage();
  if (haltAfterBoundedTimeout) {
    await closeContext(context);
    throw new FlowBlocked("Runner HOLD latched before the page could be used.");
  }
  await contextRecorder(context, page);
  return { context, page };
}

async function ready(page, expectedSubject) {
  await page.goto(`${ORIGIN}/settings/workspaces`, { waitUntil: "domcontentloaded", timeout: 12_000 });
  await page.locator("main").waitFor({ state: "visible", timeout: 10_000 });
  const signIn = page.getByRole("heading", { name: "Sign in to continue" });
  const identityHeading = await Promise.any([
    page.getByRole("heading", { name: "Your workspaces" }).waitFor({ state: "visible", timeout: 10_000 }).then(() => "workspaces"),
    page.getByRole("heading", { name: "Create or join a workspace" }).waitFor({ state: "visible", timeout: 10_000 }).then(() => "empty"),
  ]).catch(() => null);
  if (!identityHeading) {
    if (await signIn.count()) throw new FlowBlocked(`Synthetic ${expectedSubject} cookie was not accepted by the local test auth adapter.`);
    throw new FlowBlocked(`Synthetic ${expectedSubject} session did not reach the Identity workspace UI.`);
  }
  const me = await apiGet(page, "/api/identity/me");
  const actor = me?.actor ?? me?.user ?? null;
  check(actor && typeof actor.id === "string", `Synthetic ${expectedSubject} session has no API actor.`);
  check(actor.email === EXPECTED_EMAIL(expectedSubject), `Synthetic ${expectedSubject} API actor email did not match its configured E2E subject.`);
  artifacts.identities[expectedSubject] = { userId: actor.id, email: actor.email };
  return actor;
}

async function flow(name, run) {
  const record = { name, status: "running", startedAt: new Date().toISOString(), evidence: {}, steps: [] };
  flowStartedAt.set(record, Date.now());
  if (haltAfterBoundedTimeout) {
    record.status = "hold";
    record.reason = "A prior lifecycle HOLD stopped this journey before it started.";
    record.finishedAt = new Date().toISOString();
    records.push(record);
    return record;
  }
  records.push(record);
  let timer;
  try {
    const remaining = WORK_RUN_MS - (Date.now() - startedAt);
    if (remaining <= 0) throw new FlowBlocked("The eight-minute whole-run work deadline has elapsed.");
    const original = retainOriginal(`flow:${name}`, Promise.resolve().then(() => run(record))).promise;
    await Promise.race([
      original,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new FlowBlocked(`Flow exceeded ${Math.min(FLOW_MS, remaining)}ms boundary.`)), Math.min(FLOW_MS, remaining)); }),
    ]);
    record.status = haltAfterBoundedTimeout ? "hold" : "passed";
    if (haltAfterBoundedTimeout) record.reason = "A lifecycle HOLD occurred before this flow completed.";
  } catch (error) {
    const deadlineHold = error instanceof FlowBlocked && /Flow exceeded|deadline/.test(error.message);
    record.status = deadlineHold || haltAfterBoundedTimeout ? "hold" : error instanceof FlowBlocked ? "blocked" : "failed";
    record.reason = safeErrorMessage(error);
    if (deadlineHold)
      haltAfterBoundedTimeout = true;
    if (deadlineHold) {
      const page = flowPages.get(record);
      if (page) {
        try {
          record.holdUi = await captureHoldUiDiagnostics(page);
        } catch {
          record.holdUi = { capture: "unavailable" };
        }
      }
      await Promise.all([...activeContexts].map((context) => closeContext(context)));
    }
  } finally {
    clearTimeout(timer);
    record.finishedAt = new Date().toISOString();
  }
  return record;
}

async function createWorkspaceThroughUi(page, name) {
  const createPath = "/api/identity/workspaces";
  const priorIdentity = await apiGet(page, "/api/identity/me");
  const hadSelectedWorkspace = typeof priorIdentity.selectedWorkspaceId === "string";
  const createAck = armResponse(page, `workspace-create:${name}`, (response) => safePath(response.url()) === createPath && response.request().method() === "POST", 15_000);
  const selectionAck = hadSelectedWorkspace
    ? armResponse(page, `workspace-select-after-create:${name}`, (response) => safePath(response.url()) === "/api/identity/me/preferences" && response.request().method() === "PATCH", 15_000)
    : null;
  await page.getByRole("button", { name: "New workspace" }).click();
  await page.getByRole("textbox", { name: "Name" }).fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  const createdResponse = await createAck;
  check(createdResponse.status() >= 200 && createdResponse.status() < 300, "Workspace creation POST did not succeed.");
  const createdPayload = await createdResponse.json();
  const createdWorkspace = createdPayload?.data?.workspace;
  check(createdWorkspace?.id && createdWorkspace.name === name, "Workspace creation response did not confirm the requested workspace.");
  if (selectionAck) {
    const selectedResponse = await selectionAck;
    check(selectedResponse.status() >= 200 && selectedResponse.status() < 300, "Workspace creation did not complete its selected-workspace preference update.");
  }
  await page.locator(".toast").filter({ hasText: "Workspace created." }).waitFor({ state: "visible", timeout: 10_000 });
  await page.getByText(name, { exact: true }).first().waitFor({ state: "visible", timeout: 12_000 });
  const list = await apiGet(page, "/api/identity/workspaces?limit=100");
  const found = (list.items ?? []).find((item) => item.name === name);
  check(found?.id === createdWorkspace.id, `Created workspace ${name} was absent or inconsistent in GET /api/identity/workspaces.`);
  const selected = await apiGet(page, "/api/identity/me");
  check(selected.selectedWorkspaceId === createdWorkspace.id, "Workspace creation did not leave the created workspace selected in Identity.");
  artifacts.workspaces.push({ id: found.id, name, role: found.role });
  return found;
}

async function verifyWorkspaceSelected(page, workspaceId) {
  const me = await apiGet(page, "/api/identity/me");
  check(me.selectedWorkspaceId === workspaceId || me.preferences?.selectedWorkspaceId === workspaceId,
    "GET /api/identity/me did not confirm the UI-selected workspace.");
}

async function identityFlow(browser) {
  const { context, page } = await newSubjectPage(browser, "owner");
  try {
    const actor = await ready(page, "owner");
    check(actor.email === EXPECTED_EMAIL("owner"), "Owner subject did not resolve to the expected E2E email.");
    const initial = await apiGet(page, "/api/identity/workspaces?limit=100");
    if ((initial.items ?? []).length) throw new FlowBlocked("P0 workspace bootstrap requires a clean subject with no existing workspaces.");
    const stamp = `${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
    const firstName = `P0 owner ${stamp}`;
    const first = await createWorkspaceThroughUi(page, firstName);
    await verifyWorkspaceSelected(page, first.id);
    await page.reload({ waitUntil: "domcontentloaded" });
    const persisted = await apiGet(page, `/api/identity/workspaces/${encodeURIComponent(first.id)}`);
    check(persisted.workspace?.name === firstName, "Workspace name did not survive reload/API read.");

    await page.getByRole("button", { name: "Rename" }).click();
    const renamed = `${firstName} renamed`;
    const renameInput = page.getByRole("textbox", { name: "Workspace name" });
    await renameInput.fill(renamed);
    const actualRenameInputValue = await renameInput.inputValue();
    check(actualRenameInputValue === renamed, "Workspace rename input did not contain the requested name immediately before Save.");
    const renamePath = `/api/identity/workspaces/${encodeURIComponent(first.id)}`;
    const renameAck = armResponse(page, "workspace-rename", (response) => safePath(response.url()) === safePath(renamePath) && response.request().method() === "PATCH");
    await page.getByRole("button", { name: "Save name" }).click();
    const renameResponse = await renameAck;
    check(renameResponse.status() >= 200 && renameResponse.status() < 300, "Workspace rename PATCH did not succeed.");
    const renamePayload = renameResponse.request().postDataJSON();
    check(renamePayload?.name === renamed && renamePayload?.version === persisted.version,
      "Workspace rename PATCH payload did not match the typed name and canonical pre-rename version.");
    artifacts.workspaceRename = {
      inputValue: actualRenameInputValue,
      payload: { name: renamePayload.name, version: renamePayload.version },
    };
    await page.locator(".toast").filter({ hasText: "Workspace name saved." }).waitFor({ state: "visible", timeout: 8_000 });
    const afterRename = await apiGet(page, `/api/identity/workspaces/${encodeURIComponent(first.id)}`);
    check(afterRename.workspace?.name === renamed, "Renamed workspace was not persisted by the real API.");

    const secondName = `P0 workspace isolation ${stamp}`;
    const second = await createWorkspaceThroughUi(page, secondName);
    await verifyWorkspaceSelected(page, second.id);
    await page.goto(`${ORIGIN}/settings/language`, { waitUntil: "domcontentloaded" });
    const prefsPath = `/api/identity/workspaces/${encodeURIComponent(second.id)}/preferences`;
    const preferencesAck = armResponse(page, "workspace-language", (response) => safePath(response.url()) === safePath(prefsPath) && response.request().method() === "PATCH");
    await page.getByLabel("Language").selectOption("French");
    const preferencesResponse = await preferencesAck;
    check(preferencesResponse.status() >= 200 && preferencesResponse.status() < 300, "Workspace language PATCH did not succeed.");
    await page.getByLabel("Language").waitFor({ state: "visible" });
    await page.waitForFunction(() => {
      const select = document.querySelector("#identity-language");
      return select instanceof HTMLSelectElement && select.value === "French" && !select.disabled;
    });
    const preferences = await apiGet(page, prefsPath);
    check(preferences.workspace?.language === "French", "Workspace language change did not persist through its API.");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByLabel("Language").waitFor({ state: "visible" });
    check(await page.getByLabel("Language").inputValue() === "French", "Workspace language did not survive reload.");

    await page.goto(`${ORIGIN}/settings/members`, { waitUntil: "domcontentloaded" });
    const inviteEmail = EXPECTED_EMAIL("member");
    const invitationCollectionPath = `/api/identity/workspaces/${encodeURIComponent(second.id)}/invitations`;
    const inviteAck = armResponse(page, "member-invitation-create", (response) => safePath(response.url()) === safePath(invitationCollectionPath) && response.request().method() === "POST");
    await page.getByRole("textbox", { name: "Invite email" }).fill(inviteEmail);
    await page.getByRole("button", { name: "Send invitation" }).click();
    const inviteResponse = await inviteAck;
    check(inviteResponse.status() >= 200 && inviteResponse.status() < 300, "Member invitation POST did not succeed.");
    await page.locator(".toast").filter({ hasText: "Invitation queued." }).waitFor({ state: "visible", timeout: 8_000 });
    await page.getByText(inviteEmail, { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
    const invitationPage = await apiGet(page, `/api/identity/workspaces/${encodeURIComponent(second.id)}/invitations?limit=100`);
    const invitation = (invitationPage.items ?? []).find((item) => item.email === inviteEmail && item.status === "pending");
    check(invitation?.id, "UI-created invitation was not visible in the actual invitation API.");
    artifacts.invitations.push({ id: invitation.id, workspaceId: second.id, email: inviteEmail, status: invitation.status, deliveryStatus: invitation.deliveryStatus });
    const revokeEmail = `revoked-${Date.now()}@slowlane-e2e.invalid`;
    const revokeInviteAck = armResponse(page, "revocation-test-invitation-create", (response) => safePath(response.url()) === safePath(invitationCollectionPath) && response.request().method() === "POST");
    await page.getByRole("textbox", { name: "Invite email" }).fill(revokeEmail);
    await page.getByRole("button", { name: "Send invitation" }).click();
    const revokeInviteResponse = await revokeInviteAck;
    check(revokeInviteResponse.status() >= 200 && revokeInviteResponse.status() < 300, "Revocation-test invitation POST did not succeed.");
    await page.locator(".toast").filter({ hasText: "Invitation queued." }).waitFor({ state: "visible", timeout: 8_000 });
    await page.getByText(revokeEmail, { exact: true }).waitFor({ state: "visible", timeout: 10_000 });
    const invitationsBeforeRevoke = await apiGet(page, `/api/identity/workspaces/${encodeURIComponent(second.id)}/invitations?limit=100`);
    const revokeInvitation = (invitationsBeforeRevoke.items ?? []).find((item) => item.email === revokeEmail && item.status === "pending");
    check(revokeInvitation?.id, "Second UI-created invitation was not visible before revocation.");
    artifacts.invitations.push({ id: revokeInvitation.id, workspaceId: second.id, email: revokeEmail, status: revokeInvitation.status });
    const revokePath = `${invitationCollectionPath}/${encodeURIComponent(revokeInvitation.id)}/revoke`;
    const revokeAck = armResponse(page, "invitation-revoke", (response) => safePath(response.url()) === safePath(revokePath) && response.request().method() === "POST");
    await page.locator(".info-row").filter({ hasText: revokeEmail }).getByRole("button", { name: "Revoke" }).click();
    const revokeResponse = await revokeAck;
    check(revokeResponse.status() >= 200 && revokeResponse.status() < 300, "Invitation revoke POST did not succeed.");
    await page.locator(".toast").filter({ hasText: "Invitation revoked." }).waitFor({ state: "visible", timeout: 8_000 });
    const afterRevoke = await apiGet(page, `/api/identity/workspaces/${encodeURIComponent(second.id)}/invitations?limit=100`);
    const revoked = (afterRevoke.items ?? []).find((item) => item.id === revokeInvitation.id);
    check(revoked?.status === "revoked", "UI invitation revocation did not persist.");
    artifacts.invitations.at(-1).status = revoked.status;

    await page.reload({ waitUntil: "domcontentloaded" });
    const selectedPage = await apiGet(page, "/api/identity/me");
    check(selectedPage.selectedWorkspaceId === second.id || selectedPage.preferences?.selectedWorkspaceId === second.id,
      "Selected workspace preference did not survive reload.");

    await page.goto(`${ORIGIN}/settings/workspaces`, { waitUntil: "domcontentloaded" });
    const selectAck = armResponse(page, "primary-workspace-select", (response) => safePath(response.url()) === "/api/identity/me/preferences" && response.request().method() === "PATCH");
    await page.locator(".info-row").filter({ hasText: renamed }).getByRole("button", { name: "Switch", exact: true }).click();
    const selectedResponse = await selectAck;
    check(selectedResponse.status() >= 200 && selectedResponse.status() < 300, "Primary workspace selection PATCH did not succeed.");
    await page.locator(".toast").filter({ hasText: `Switched to ${renamed}.` }).waitFor({ state: "visible", timeout: 8_000 });
    await verifyWorkspaceSelected(page, first.id);

    // Acceptance requires a signed token that the public UI does not expose. Never read signing keys or query the database here.

    await page.locator("button.account-menu").click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await page.getByRole("heading", { name: "Sign in to continue" }).waitFor({ state: "visible", timeout: 8_000 });
    await expectStatus(page, "/api/identity/me", 401);
  } finally {
    await closeContext(context);
  }
}

async function anonymousControls(browser) {
  for (const mode of ["missing", "unknown"]) {
    await flow(`anonymous-${mode}-is-logged-out`, async (record) => {
      const context = await newRegisteredContext(browser, { viewport: { width: 1280, height: 900 }, serviceWorkers: "block" });
      try {
        if (mode === "unknown") await context.addCookies([{ name: SUBJECT_COOKIE, value: "unknown", url: ORIGIN, httpOnly: false, sameSite: "Lax" }]);
        if (haltAfterBoundedTimeout) throw new FlowBlocked("Runner HOLD latched during anonymous cookie setup.");
        const page = await context.newPage();
        if (haltAfterBoundedTimeout) throw new FlowBlocked("Runner HOLD latched during anonymous page creation.");
        await contextRecorder(context, page);
        await page.goto(`${ORIGIN}/home`, { waitUntil: "domcontentloaded", timeout: 12_000 });
        await page.getByRole("heading", { name: "Sign in to continue" }).waitFor({ state: "visible", timeout: 12_000 });
        await expectStatus(page, "/api/identity/me", 401);
        record.evidence = { api: "/api/identity/me", expectedStatus: 401 };
      } finally { await closeContext(context); }
    });
  }
}

async function brandProfileFlow(browser, workspace, record) {
  const { context, page } = await newSubjectPage(browser, "owner");
  flowPages.set(record, page);
  let staleContext;
  try {
    await ready(page, "owner");
    await page.goto(`${ORIGIN}/brand`, { waitUntil: "domcontentloaded" });
    await page.getByRole("heading", { name: "Brand" }).waitFor({ state: "visible" });
    let profile = await apiGet(page, `/api/brand/${encodeURIComponent(workspace.id)}/profile`);
    const beforeName = profile.fields?.name?.value ?? "";
    const brandName = `P0 Brand ${Date.now()}`;
    const brandProfilePath = `/api/brand/${encodeURIComponent(workspace.id)}/profile`;
    await page.getByRole("button", { name: /^Name/ }).click();
    await page.getByRole("textbox", { name: "Name" }).fill(brandName);
    const brandNameAck = armResponse(page, "brand-name-profile-patch", (response) => safePath(response.url()) === safePath(brandProfilePath) && response.request().method() === "PATCH");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const brandNameResponse = await brandNameAck;
    let brandNameRequestBody = null;
    try { brandNameRequestBody = brandNameResponse.request().postDataJSON(); } catch {}
    let brandNameResponseBody = null;
    try { brandNameResponseBody = await brandNameResponse.json(); } catch {}
    const brandNameError = brandNameResponseBody?.error;
    artifacts.brandProfiles.push({ workspaceId: workspace.id, commandDiagnostic: {
      precedingGetRevision: profile.revision ?? null,
      requestExpectedRevision: brandNameRequestBody?.expectedRevision ?? brandNameRequestBody?.revision ?? null,
      responseStatus: brandNameResponse.status(),
      responseErrorCode: typeof brandNameError?.code === "string" ? safeErrorMessage(new Error(brandNameError.code)).slice(0, 120) : null,
      responseErrorMessage: brandNameError?.message ? safeErrorMessage(new Error(brandNameError.message)) : null,
    } });
    check(brandNameResponse.status() >= 200 && brandNameResponse.status() < 300, "Brand name PATCH did not succeed.");
    await page.locator(".toast").filter({ hasText: "Brand details saved." }).waitFor({ state: "visible", timeout: 8_000 });
    profile = await apiGet(page, brandProfilePath);
    check(profile.fields?.name?.value === brandName && profile.revision > 0, "Brand profile UI save did not persist a new revision.");
    artifacts.brandProfiles.push({ workspaceId: workspace.id, revision: profile.revision, name: brandName });

    staleContext = await newSubjectPage(browser, "owner");
    await ready(staleContext.page, "owner");
    await staleContext.page.goto(`${ORIGIN}/brand`, { waitUntil: "domcontentloaded" });
    await staleContext.page.getByRole("heading", { name: "Brand" }).waitFor({ state: "visible" });
    await staleContext.page.getByRole("button", { name: /^What you do/ }).click();
    const staleValue = `P0 stale profile draft ${Date.now()}`;
    await staleContext.page.getByRole("textbox", { name: "What you do" }).fill(staleValue);

    await page.getByRole("button", { name: /^What you do/ }).click();
    const currentValue = `P0 current profile ${Date.now()}`;
    await page.getByRole("textbox", { name: "What you do" }).fill(currentValue);
    const currentProfileAck = armResponse(page, "brand-profile-current-patch", (response) => safePath(response.url()) === safePath(brandProfilePath) && response.request().method() === "PATCH");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const currentProfileResponse = await currentProfileAck;
    check(currentProfileResponse.status() >= 200 && currentProfileResponse.status() < 300, "Current Brand profile PATCH did not succeed.");
    await page.locator(".toast").filter({ hasText: "Brand details saved." }).waitFor({ state: "visible", timeout: 8_000 });
    await page.getByRole("button", { name: new RegExp(`^What you do\\s+${currentValue}`) }).waitFor({ state: "visible", timeout: 8_000 });
    const stalePrecedingGet = await apiGet(staleContext.page, brandProfilePath);
    const staleProfileAck = armResponse(staleContext.page, "brand-profile-stale-patch", (response) => safePath(response.url()) === safePath(brandProfilePath) && response.request().method() === "PATCH");
    await staleContext.page.getByRole("button", { name: "Save", exact: true }).click();
    const staleProfileResponse = await staleProfileAck;
    let staleRequestBody = null;
    try { staleRequestBody = staleProfileResponse.request().postDataJSON(); } catch {}
    let staleResponseBody = null;
    try { staleResponseBody = await staleProfileResponse.json(); } catch {}
    const staleError = staleResponseBody?.error;
    const staleEvidence = {
      precedingGetRevision: stalePrecedingGet.revision ?? null,
      requestExpectedRevision: staleRequestBody?.expectedRevision ?? staleRequestBody?.revision ?? null,
      responseStatus: staleProfileResponse.status(),
      responseErrorCode: typeof staleError?.code === "string" ? safeErrorMessage(new Error(staleError.code)).slice(0, 120) : null,
      responseErrorMessage: staleError?.message ? safeErrorMessage(new Error(staleError.message)) : null,
    };
    const brandRecord = records.findLast((item) => item.name === "Brand profile, rules and revision conflicts");
    if (brandRecord) brandRecord.conflictDiagnostic = staleEvidence;
    artifacts.brandProfiles.push({ workspaceId: workspace.id, conflictDiagnostic: staleEvidence });
    check(staleProfileResponse.status() === 409, "Stale Brand profile PATCH did not return a revision conflict.");
    const rebaseDialog = staleContext.page.getByRole("dialog");
    await rebaseDialog.getByRole("button", { name: "Reload current version" }).waitFor({ state: "visible", timeout: 8_000 });
    const rebaseReadAck = armResponse(staleContext.page, "brand-profile-rebase-read", (response) => safePath(response.url()) === safePath(brandProfilePath) && response.request().method() === "GET");
    await rebaseDialog.getByRole("button", { name: "Reload current version" }).click();
    const rebaseReadResponse = await rebaseReadAck;
    check(rebaseReadResponse.status() >= 200 && rebaseReadResponse.status() < 300, "Brand rebase GET did not succeed.");
    await rebaseDialog.getByRole("button", { name: "Reload current version" }).waitFor({ state: "hidden", timeout: 8_000 });
    const rebased = await apiGet(staleContext.page, `/api/brand/${encodeURIComponent(workspace.id)}/profile`);
    check(rebased.fields?.whatYouDo?.value === currentValue, "Brand conflict reload did not show the current API revision.");

    const ruleText = `P0 factual rule ${Date.now()}`;
    await page.getByLabel("Add a do rule").fill(ruleText);
    const rulesPath = `/api/brand/${encodeURIComponent(workspace.id)}/rules`;
    const addRuleAck = armResponse(page, "brand-rule-create", (response) => safePath(response.url()) === safePath(rulesPath) && response.request().method() === "POST");
    await page.getByLabel("Add a do rule").press("Enter");
    const addRuleResponse = await addRuleAck;
    check(addRuleResponse.status() >= 200 && addRuleResponse.status() < 300, "Brand rule POST did not succeed.");
    await page.getByText(ruleText, { exact: true }).waitFor({ state: "visible", timeout: 8_000 });
    profile = await apiGet(page, `/api/brand/${encodeURIComponent(workspace.id)}/profile`);
    const rule = (profile.rules ?? []).find((item) => item.text === ruleText);
    check(rule?.id, "Brand rule was not persisted by the API.");
    const ruleDeletePath = `/api/brand/${encodeURIComponent(workspace.id)}/rules/${encodeURIComponent(rule.id)}`;
    const ruleDeleteResponse = armResponse(page, "brand-rule-delete", (response) =>
      safePath(response.url()) === safePath(ruleDeletePath) && response.request().method() === "DELETE",
    );
    await page.getByRole("button", { name: `Remove Do: ${ruleText}` }).click();
    const deletedRuleResponse = await ruleDeleteResponse;
    check(deletedRuleResponse.status() >= 200 && deletedRuleResponse.status() < 300, "Brand rule DELETE did not succeed.");
    await page.locator(".info-row").filter({ hasText: ruleText }).waitFor({ state: "detached", timeout: 8_000 });
    const noRule = await apiGet(page, `/api/brand/${encodeURIComponent(workspace.id)}/profile`);
    check(!(noRule.rules ?? []).some((item) => item.id === rule.id), "Brand rule removal did not persist.");

    record.evidence = {
      workspaceId: workspace.id,
      revision: noRule.revision,
      profileName: brandName,
      ruleRemoved: !(noRule.rules ?? []).some((item) => item.id === rule.id),
      conflictStatus: staleEvidence.responseStatus,
    };
  } finally {
    if (staleContext) await closeContext(staleContext.context);
    await closeContext(context);
  }
}

async function brandProductsFlow(browser, workspace, record) {
  const { context, page } = await newSubjectPage(browser, "owner");
  flowPages.set(record, page);
  try {
    markJourneyStep(record, page, "brand.products.ready", "before");
    await ready(page, "owner");
    markJourneyStep(record, page, "brand.products.ready", "after");
    markJourneyStep(record, page, "brand.products.goto", "before");
    await page.goto(`${ORIGIN}/brand/products`, { waitUntil: "domcontentloaded" });
    markJourneyStep(record, page, "brand.products.goto", "after");
    markJourneyStep(record, page, "brand.products.heading", "before");
    await page.getByRole("heading", { name: "Products" }).waitFor({ state: "visible" });
    markJourneyStep(record, page, "brand.products.heading", "after");
    markJourneyStep(record, page, "brand.products.open-form", "before");
    await page.getByRole("button", { name: "Add product" }).click();
    markJourneyStep(record, page, "brand.products.open-form", "after");
    const productName = `P0 keep ${Date.now()}`;
    markJourneyStep(record, page, "brand.products.fill-name", "before");
    await page.getByRole("textbox", { name: "Product name" }).fill(productName);
    markJourneyStep(record, page, "brand.products.fill-name", "after");
    markJourneyStep(record, page, "brand.products.fill-description", "before");
    await page.getByRole("textbox", { name: "Description" }).fill("Persisted E2E product; no photo or provider action.");
    markJourneyStep(record, page, "brand.products.fill-description", "after");
    const productsPath = `/api/brand/${encodeURIComponent(workspace.id)}/products`;
    const productCreateAck = armResponse(page, "brand-kept-product-create", (response) => safePath(response.url()) === safePath(productsPath) && response.request().method() === "POST");
    markJourneyStep(record, page, "brand.products.save-click", "before");
    await page.getByRole("button", { name: "Save product" }).click();
    markJourneyStep(record, page, "brand.products.save-click", "after");
    markJourneyStep(record, page, "brand.products.save-ack", "before");
    const productCreateResponse = await productCreateAck;
    markJourneyStep(record, page, "brand.products.save-ack", "after");
    check(productCreateResponse.status() >= 200 && productCreateResponse.status() < 300, "Kept Brand product POST did not succeed.");
    await page.locator(".toast").filter({ hasText: "Product saved." }).waitFor({ state: "visible", timeout: 8_000 });
    await page.getByText(productName, { exact: true }).waitFor({ state: "visible", timeout: 8_000 });
    const productsResponse = await apiGet(page, `/api/brand/${encodeURIComponent(workspace.id)}/products`);
    const products = Array.isArray(productsResponse) ? productsResponse : productsResponse.products;
    const product = (products ?? []).find((item) => item.name === productName);
    check(product?.id, "Created product was not persisted by the product API.");
    artifacts.brandProducts.push({ workspaceId: workspace.id, id: product.id, name: product.name, keepActive: true });

    markJourneyStep(record, page, "brand.archive-product.open-form", "before");
    await page.getByRole("button", { name: "Add product" }).click();
    markJourneyStep(record, page, "brand.archive-product.open-form", "after");
    const archivedProductName = `P0 archive ${Date.now()}`;
    markJourneyStep(record, page, "brand.archive-product.fill-name", "before");
    await page.getByRole("textbox", { name: "Product name" }).fill(archivedProductName);
    markJourneyStep(record, page, "brand.archive-product.fill-name", "after");
    const archiveProductCreateAck = armResponse(page, "brand-archive-test-product-create", (response) => safePath(response.url()) === safePath(productsPath) && response.request().method() === "POST");
    markJourneyStep(record, page, "brand.archive-product.save-click", "before");
    await page.getByRole("button", { name: "Save product" }).click();
    markJourneyStep(record, page, "brand.archive-product.save-click", "after");
    markJourneyStep(record, page, "brand.archive-product.save-ack", "before");
    const archiveProductCreateResponse = await archiveProductCreateAck;
    markJourneyStep(record, page, "brand.archive-product.save-ack", "after");
    check(archiveProductCreateResponse.status() >= 200 && archiveProductCreateResponse.status() < 300, "Archive-test product POST did not succeed.");
    await page.locator(".toast").filter({ hasText: "Product saved." }).waitFor({ state: "visible", timeout: 8_000 });
    await page.getByText(archivedProductName, { exact: true }).waitFor({ state: "visible", timeout: 8_000 });
    const archiveProducts = await apiGet(page, `/api/brand/${encodeURIComponent(workspace.id)}/products`);
    const archiveProductList = Array.isArray(archiveProducts) ? archiveProducts : archiveProducts.products;
    const archiveProduct = (archiveProductList ?? []).find((item) => item.name === archivedProductName);
    check(archiveProduct?.id, "Second product was not created before archive check.");
    const archivePath = `${productsPath}/${encodeURIComponent(archiveProduct.id)}`;
    const archiveAck = armResponse(page, "brand-archive-test-product-delete", (response) => safePath(response.url()) === safePath(archivePath) && response.request().method() === "DELETE");
    await page.locator(".info-row").filter({ hasText: archivedProductName }).getByRole("button", { name: "Remove" }).click();
    const archiveResponse = await archiveAck;
    check(archiveResponse.status() >= 200 && archiveResponse.status() < 300, "Archive-test product DELETE did not succeed.");
    await page.locator(".toast").filter({ hasText: "Product removed from active products." }).waitFor({ state: "visible", timeout: 8_000 });
    await page.locator(".info-row").filter({ hasText: archivedProductName }).waitFor({ state: "detached", timeout: 8_000 });
    const afterArchiveProducts = await apiGet(page, `/api/brand/${encodeURIComponent(workspace.id)}/products`);
    const afterArchiveList = Array.isArray(afterArchiveProducts) ? afterArchiveProducts : afterArchiveProducts.products;
    check(!(afterArchiveList ?? []).some((item) => item.id === archiveProduct.id), "Product removal did not archive it from the active product API.");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByText(productName, { exact: true }).waitFor({ state: "visible", timeout: 8_000 });
    if (workspace.isolationId) {
      const isolatedWorkspace = await apiGet(page, `/api/brand/${encodeURIComponent(workspace.isolationId)}/profile`);
      check(!isolatedWorkspace.products?.some((item) => item.id === product.id), "Brand product leaked across workspace scope.");
    }
    const finalProfile = await apiGet(page, `/api/brand/${encodeURIComponent(workspace.id)}/profile`);
    check(finalProfile.products?.some((item) => item.id === product.id && !item.archivedAt), "Kept P1 product is not active after reload.");
    record.evidence = {
      workspaceId: workspace.id,
      productId: product.id,
      profileRevision: finalProfile.revision,
      productPreservedForP1: true,
      isolationWorkspaceId: workspace.isolationId ?? null,
    };
  } finally {
    await closeContext(context);
  }
}

async function creativeDraftFlow(browser, workspace, record) {
  const { context, page } = await newSubjectPage(browser, "owner");
  flowPages.set(record, page);
  try {
    markJourneyStep(record, page, "creative.draft.ready", "before");
    await ready(page, "owner");
    markJourneyStep(record, page, "creative.draft.ready", "after");
    const capabilities = await apiGet(page, `/api/workspaces/${encodeURIComponent(workspace.id)}/creative/capabilities`);
    markJourneyStep(record, page, "creative.catalog.goto", "before");
    await page.goto(`${ORIGIN}/studio/create`, { waitUntil: "domcontentloaded" });
    markJourneyStep(record, page, "creative.catalog.goto", "after");
    markJourneyStep(record, page, "creative.catalog.heading", "before");
    await page.getByRole("heading", { name: "Studio", exact: true }).waitFor({ state: "visible" });
    markJourneyStep(record, page, "creative.catalog.heading", "after");
    const formats = page.locator("a.format-card");
    markJourneyStep(record, page, "creative.catalog.format", "before");
    await formats.first().waitFor({ state: "visible", timeout: 8_000 });
    const href = await formats.first().getAttribute("href");
    check(href?.startsWith("/studio/create/"), "Studio catalog had no source-backed format link.");
    markJourneyStep(record, page, "creative.catalog.format", "after");
    markJourneyStep(record, page, "creative.draft.goto-format", "before");
    await page.goto(`${ORIGIN}${href}`, { waitUntil: "domcontentloaded" });
    markJourneyStep(record, page, "creative.draft.goto-format", "after");
    const title = `P0 offline draft ${Date.now()}`;
    markJourneyStep(record, page, "creative.draft.fill-title", "before");
    await page.getByLabel("Draft title").fill(title);
    markJourneyStep(record, page, "creative.draft.fill-title", "after");
    const scriptBox = page.getByLabel(/Script or prompt|Prompt/);
    markJourneyStep(record, page, "creative.draft.fill-script", "before");
    await scriptBox.fill("Local draft text for offline Creative acceptance. No generation request.");
    markJourneyStep(record, page, "creative.draft.fill-script", "after");
    const creativeCollectionPath = `/api/workspaces/${encodeURIComponent(workspace.id)}/creative/creatives`;
    const creativeCreateAck = armResponse(page, "creative-draft-create", (response) => safePath(response.url()) === safePath(creativeCollectionPath) && response.request().method() === "POST", 15_000);
    const variantCreateAck = armResponse(page, "creative-draft-variant-create", (response) => {
      const path = safePath(response.url());
      return path.startsWith(`${creativeCollectionPath}/`) && path.endsWith("/variants") && response.request().method() === "POST";
    }, 15_000);
    markJourneyStep(record, page, "creative.draft.save-click", "before");
    await page.getByRole("button", { name: "Save draft" }).click();
    markJourneyStep(record, page, "creative.draft.save-click", "after");
    markJourneyStep(record, page, "creative.draft.save-ack", "before");
    const creativeResponse = await creativeCreateAck;
    markJourneyStep(record, page, "creative.draft.save-ack", "after");
    markJourneyStep(record, page, "creative.draft.variant-ack", "before");
    const variantResponse = await variantCreateAck;
    markJourneyStep(record, page, "creative.draft.variant-ack", "after");
    check(creativeResponse.status() === 201, "Creative draft POST did not return 201.");
    check(variantResponse.status() === 201, "Creative draft variant POST did not return 201.");
    const creativeCreated = (await creativeResponse.json())?.data?.creative;
    const variantCreated = (await variantResponse.json())?.data?.variant;
    check(creativeCreated?.id && variantCreated?.creativeId === creativeCreated.id, "Creative save responses did not identify one draft and its variant.");
    await page.getByText(/Saved draft [0-9a-f-]+ · version \d+/).waitFor({ state: "visible", timeout: 10_000 });
    const listPath = `/api/workspaces/${encodeURIComponent(workspace.id)}/creative/creatives?limit=100`;
    markJourneyStep(record, page, "creative.draft.readback", "before");
    const list = await apiGet(page, listPath);
    const creative = (list.creatives ?? []).find((item) => item.id === creativeCreated.id && item.title === title);
    check(creative?.id, "Saved Creative draft was not visible in its actual workspace API.");
    const details = await apiGet(page, `/api/workspaces/${encodeURIComponent(workspace.id)}/creative/creatives/${encodeURIComponent(creative.id)}`);
    const variantsRead = await apiGet(page, `/api/workspaces/${encodeURIComponent(workspace.id)}/creative/creatives/${encodeURIComponent(creative.id)}/variants`);
    check(details.creative?.id === creative.id && (variantsRead.variants ?? []).some((variant) => variant.id === variantCreated.id), "Creative draft/variant did not persist through real APIs.");
    markJourneyStep(record, page, "creative.draft.readback", "after");
    markJourneyStep(record, page, "creative.library.goto", "before");
    await page.goto(`${ORIGIN}/studio/library`, { waitUntil: "domcontentloaded" });
    markJourneyStep(record, page, "creative.library.goto", "after");
    markJourneyStep(record, page, "creative.library.heading", "before");
    await page.getByRole("heading", { name: "Studio", exact: true }).waitFor({ state: "visible" });
    await page.getByText(title, { exact: true }).waitFor({ state: "visible", timeout: 8_000 });
    markJourneyStep(record, page, "creative.library.heading", "after");
    const noGeneration = Array.isArray(capabilities)
      ? capabilities.every((capability) => capability.available !== true)
      : !(capabilities.capabilities ?? []).some((capability) => capability.available === true);
    check(noGeneration, "Generation capability was active; runner refuses generation, quotes or charge actions.");
    check((variantsRead.variants ?? []).every((variant) => !variant.job), "Offline draft unexpectedly has a generation job.");
    const evidence = {
      workspaceId: workspace.id,
      creativeId: creative.id,
      title,
      creativeVersion: details.creative.version,
      variantIds: variantsRead.variants.map((variant) => variant.id),
      generationCapabilityUnavailable: noGeneration,
    };
    artifacts.creativeDrafts.push({ ...evidence, generationRequested: false });
    record.evidence = evidence;
    return evidence;
  } finally {
    await closeContext(context);
  }
}

async function creativeScriptFlow(browser, workspace, record, draft) {
  const creativeId = draft?.creativeId;
  if (typeof creativeId !== "string" || typeof draft?.title !== "string" || !draft.title || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(creativeId))
    throw new FlowBlocked("The same-run Creative draft ID is unavailable; script revision is blocked.");
  const { context, page } = await newSubjectPage(browser, "owner");
  flowPages.set(record, page);
  try {
    markJourneyStep(record, page, "creative.script.ready", "before");
    await ready(page, "owner");
    markJourneyStep(record, page, "creative.script.ready", "after");
    const creativePath = `/api/workspaces/${encodeURIComponent(workspace.id)}/creative/creatives/${encodeURIComponent(creativeId)}`;
    const variantsPath = `${creativePath}/variants`;
    markJourneyStep(record, page, "creative.script.prerequisite-read", "before");
    const details = await apiGet(page, creativePath);
    const variants = await apiGet(page, variantsPath);
    check(details.creative?.id === creativeId && (variants.variants ?? []).length > 0, "Same-run Creative draft or variant was unavailable for script revision.");
    markJourneyStep(record, page, "creative.script.prerequisite-read", "after");
    markJourneyStep(record, page, "creative.script.library-goto", "before");
    await page.goto(`${ORIGIN}/studio/library`, { waitUntil: "domcontentloaded" });
    markJourneyStep(record, page, "creative.script.library-goto", "after");
    await page.getByRole("heading", { name: "Studio", exact: true }).waitFor({ state: "visible" });
    markJourneyStep(record, page, "creative.script.select-draft", "before");
    await page.getByText(draft.title, { exact: true }).waitFor({ state: "visible", timeout: 8_000 });
    await page.getByText(draft.title, { exact: true }).click();
    markJourneyStep(record, page, "creative.script.select-draft", "after");
    const scriptCollectionPath = `${creativePath}/scripts`;
    const revisionText = `Revised offline script ${Date.now()}`;
    markJourneyStep(record, page, "creative.script.open-revision", "before");
    await page.getByRole("button", { name: "New script revision" }).click();
    markJourneyStep(record, page, "creative.script.open-revision", "after");
    markJourneyStep(record, page, "creative.script.fill-revision", "before");
    await page.getByRole("textbox", { name: "New script revision" }).fill(revisionText);
    markJourneyStep(record, page, "creative.script.fill-revision", "after");
    const scriptPostResponse = armResponse(page, "creative-script-revision-create", (response) =>
      safePath(response.url()) === safePath(scriptCollectionPath) && response.request().method() === "POST",
    );
    markJourneyStep(record, page, "creative.script.save-click", "before");
    await page.getByRole("button", { name: "Save new revision" }).click();
    markJourneyStep(record, page, "creative.script.save-click", "after");
    markJourneyStep(record, page, "creative.script.save-ack", "before");
    const scriptResponse = await scriptPostResponse;
    markJourneyStep(record, page, "creative.script.save-ack", "after");
    check(scriptResponse.status() === 201, "Creative script revision POST did not return 201.");
    const scriptResult = await scriptResponse.json();
    const savedScript = scriptResult?.data?.script;
    check(typeof savedScript?.id === "string" && savedScript.body === revisionText, "Creative script POST response did not contain the saved revision.");
    markJourneyStep(record, page, "creative.script.readback", "before");
    const savedScriptReadback = await apiGet(page, `${scriptCollectionPath}/${encodeURIComponent(savedScript.id)}`);
    check(savedScriptReadback.script?.id === savedScript.id && savedScriptReadback.script.body === revisionText && savedScriptReadback.script.revision === savedScript.revision,
      "Creative script revision did not persist through its exact-script GET.");
    const afterScriptCreative = await apiGet(page, creativePath);
    check(afterScriptCreative.creative?.version === details.creative.version + 1,
      "Script append did not advance the Creative version exactly once.");
    markJourneyStep(record, page, "creative.script.readback", "after");
    await page.getByText(/Version \d+ ·/).waitFor({ state: "visible", timeout: 8_000 });
    await page.getByRole("button", { name: /Close/ }).first().click();
    record.evidence = {
      workspaceId: workspace.id,
      creativeId,
      scriptId: savedScript.id,
      scriptRevision: savedScript.revision,
      creativeVersionAfterScript: afterScriptCreative.creative.version,
    };
  } finally {
    await closeContext(context);
  }
}

async function creativePersonaFlow(browser, workspace, record) {
  const { context, page } = await newSubjectPage(browser, "owner");
  flowPages.set(record, page);
  try {
    markJourneyStep(record, page, "creative.persona.ready", "before");
    await ready(page, "owner");
    markJourneyStep(record, page, "creative.persona.ready", "after");
    markJourneyStep(record, page, "creative.persona.goto", "before");
    await page.goto(`${ORIGIN}/studio/influencers`, { waitUntil: "domcontentloaded" });
    markJourneyStep(record, page, "creative.persona.goto", "after");
    await page.getByRole("heading", { name: "Influencers" }).waitFor({ state: "visible" });
    markJourneyStep(record, page, "creative.persona.open-form", "before");
    await page.getByRole("button", { name: "New influencer" }).first().click();
    markJourneyStep(record, page, "creative.persona.open-form", "after");
    const personaName = `P0 persona ${Date.now()}`;
    const form = page.getByRole("dialog");
    markJourneyStep(record, page, "creative.persona.fill-fields", "before");
    await form.getByRole("textbox", { name: "Name" }).fill(personaName);
    await form.getByLabel("Gender").selectOption("Woman");
    await form.getByLabel("Additional details").fill("Offline profile only; no training or generated base image.");
    markJourneyStep(record, page, "creative.persona.fill-fields", "after");
    const personaPath = `/api/workspaces/${encodeURIComponent(workspace.id)}/creative/personas`;
    const personaCreateAck = armResponse(page, "creative-persona-create", (response) => safePath(response.url()) === safePath(personaPath) && response.request().method() === "POST");
    markJourneyStep(record, page, "creative.persona.save-click", "before");
    await form.getByRole("button", { name: "Save persona" }).click();
    markJourneyStep(record, page, "creative.persona.save-click", "after");
    markJourneyStep(record, page, "creative.persona.save-ack", "before");
    const personaCreateResponse = await personaCreateAck;
    markJourneyStep(record, page, "creative.persona.save-ack", "after");
    check(personaCreateResponse.status() === 201, "Persona creation POST did not return 201.");
    const personaCreated = (await personaCreateResponse.json())?.data?.persona;
    check(personaCreated?.name === personaName, "Persona creation response did not confirm the requested persona.");
    await page.getByText(personaName, { exact: true }).waitFor({ state: "visible", timeout: 8_000 });
    markJourneyStep(record, page, "creative.persona.readback", "before");
    const personaResponse = await apiGet(page, `/api/workspaces/${encodeURIComponent(workspace.id)}/creative/personas?limit=100`);
    const persona = (personaResponse.personas ?? []).find((item) => item.id === personaCreated.id && item.name === personaName);
    check(persona?.id, "Persona profile was not persisted through its actual API.");
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByText(personaName, { exact: true }).waitFor({ state: "visible", timeout: 8_000 });
    markJourneyStep(record, page, "creative.persona.readback", "after");
    const evidence = { workspaceId: workspace.id, personaId: persona.id, name: persona.name, trainingRequested: false, baseMediaAttached: false };
    artifacts.personas.push(evidence);
    record.evidence = evidence;
    record.note = "Persona create/read are covered; source UI has no update/delete control. No training action or base image is fabricated.";
  } finally {
    await closeContext(context);
  }
}

async function outsiderFlow(browser, workspace) {
  const { context, page } = await newSubjectPage(browser, "outsider");
  try {
    await ready(page, "outsider");
    await expectStatus(page, `/api/identity/workspaces/${encodeURIComponent(workspace.id)}`, 404);
    const current = records.findLast((item) => item.name === "Outsider workspace isolation");
    if (current) current.evidence = { workspaceId: workspace.id, status: 404 };
  } finally { await closeContext(context); }
}

async function resumeOwnerWorkspace(browser, workspaceId) {
  const { context, page } = await newSubjectPage(browser, "owner");
  try {
    await ready(page, "owner");
    const workspaces = await apiGet(page, "/api/identity/workspaces?limit=100");
    const workspace = (workspaces.items ?? []).find((item) => item.id === workspaceId);
    check(workspace?.id && workspace.role === "owner", "Resume workspace is not present as an owner workspace for the authenticated actor.");
    const detail = await apiGet(page, `/api/identity/workspaces/${encodeURIComponent(workspaceId)}`);
    check(detail.workspace?.id === workspaceId && detail.workspace.name === workspace.name, "Resume workspace detail did not match the actual workspace list.");
    const beforeSelection = await apiGet(page, "/api/identity/me");
    if (beforeSelection.selectedWorkspaceId !== workspaceId) {
      const selectAck = armResponse(page, "resume-workspace-select", (response) => safePath(response.url()) === "/api/identity/me/preferences" && response.request().method() === "PATCH");
      await page.locator(".info-row").filter({ hasText: workspace.name }).getByRole("button", { name: "Switch", exact: true }).click();
      const selectResponse = await selectAck;
      check(selectResponse.status() >= 200 && selectResponse.status() < 300, "Resume workspace selection PATCH did not succeed.");
      await page.locator(".toast").filter({ hasText: `Switched to ${workspace.name}.` }).waitFor({ state: "visible", timeout: 8_000 });
    }
    await verifyWorkspaceSelected(page, workspaceId);
    artifacts.workspaces.push({ id: workspace.id, name: workspace.name, role: workspace.role });
    return { id: workspace.id, name: workspace.name, role: workspace.role };
  } finally { await closeContext(context); }
}

async function runResumeJourneys(browser, scope, workspace) {
  const runIndependent = scope === "independent" || scope === "all";
  const selectedWorkspace = { id: workspace.id, isolationId: workspace.isolationId ?? null };
  if (scope === "brand" || runIndependent)
    await flow("Brand profile, rules and revision conflicts", async (record) => {
      await brandProfileFlow(browser, selectedWorkspace, record);
      if (!selectedWorkspace.isolationId)
        record.note = "Resume scope reuses the root-validated owner workspace; cross-workspace isolation is not asserted in this single-workspace resume flow.";
    });
  if (!haltAfterBoundedTimeout && (scope === "brand" || scope === "brand-products" || runIndependent)) {
    const result = await flow("Brand product creation and active-product persistence", async (record) => {
      await brandProductsFlow(browser, selectedWorkspace, record);
      if (!selectedWorkspace.isolationId)
        record.note = "Resume scope reuses the root-validated owner workspace; cross-workspace product isolation is not asserted.";
    });
    if (result.status === "failed") artifacts.results.push({ name: "P1 brand product prerequisite", status: "blocked", reason: "No active P0 product was confirmed for the selected workspace." });
  }
  if (!haltAfterBoundedTimeout && (scope === "creative" || runIndependent)) {
    const draftResult = await flow("Creative draft and library persistence", async (record) => {
      await creativeDraftFlow(browser, workspace, record);
    });
    const sameRunDraft = draftResult.status === "passed" ? draftResult.evidence : null;
    await flow("Creative script revision and exact readback", async (record) => {
      await creativeScriptFlow(browser, workspace, record, sameRunDraft);
    });
    if (!haltAfterBoundedTimeout)
      await flow("Creative persona create and read persistence", async (record) => {
        await creativePersonaFlow(browser, workspace, record);
      });
  }
  if (!haltAfterBoundedTimeout && (scope === "outsider" || runIndependent))
    await flow("Outsider workspace isolation", async () => outsiderFlow(browser, workspace));
}

async function writeReport() {
  const output = resolve(OUTPUT_DIR);
  mkdirSync(output, { recursive: true, mode: 0o700 });
  chmodSync(output, 0o700);
  artifacts.finishedAt = new Date().toISOString();
  artifacts.durationMs = Date.now() - startedAt;
  const filename = `${output}/p0-journeys-${startedAt}.json`;
  writeFileSync(filename, `${JSON.stringify(artifacts, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  chmodSync(filename, 0o600);
  process.stdout.write(`${JSON.stringify({ report: filename, results: records.map(({ name, status }) => ({ name, status })), pageErrors: artifacts.pageErrors, externalRequestsBlocked: artifacts.blockedExternalRequests })}\n`);
}

async function main() {
  assertRuntime();
  const browser = await launchBrowserBounded();
  let primaryWorkspace;
  let isolationWorkspace;
  try {
    if (RESUME_SCOPE !== "all") {
      artifacts.resume = { scope: RESUME_SCOPE, workspaceId: RESUME_WORKSPACE_ID, identityBootstrap: "not rerun; preserve the original report separately" };
      records.push({ name: "Identity bootstrap", status: "skipped", reason: "Resume scope runs only selected post-Identity journeys; it does not rerun or replace the original Identity receipt." });
      const resumeResult = await flow("Resume existing owner workspace", async (record) => {
        primaryWorkspace = await resumeOwnerWorkspace(browser, RESUME_WORKSPACE_ID);
        record.evidence = { workspaceId: primaryWorkspace.id, role: primaryWorkspace.role, selectedWorkspaceId: primaryWorkspace.id };
      });
      if (!haltAfterBoundedTimeout && resumeResult.status === "passed" && primaryWorkspace)
        await runResumeJourneys(browser, RESUME_SCOPE, primaryWorkspace);
    } else {
    await anonymousControls(browser);
    const identityResult = haltAfterBoundedTimeout ? { status: "blocked" } : await flow("Identity bootstrap, workspace selection, preferences and invitation revoke", async (record) => {
      await identityFlow(browser);
      const ws = artifacts.workspaces;
      check(ws.length >= 2, "Identity flow did not create both workspaces through the UI.");
      primaryWorkspace = ws[0];
      isolationWorkspace = ws[1];
      record.evidence = { primaryWorkspaceId: primaryWorkspace.id, selectedWorkspaceId: primaryWorkspace.id, languageWorkspaceId: isolationWorkspace.id, pendingInvitationId: artifacts.invitations[0]?.id ?? null, revokedInvitationId: artifacts.invitations.at(-1)?.id ?? null };
      const memberInviteObserved = artifacts.invitations.some((item) => item.email === EXPECTED_EMAIL("member") && item.status === "pending");
      const revokeObserved = artifacts.invitations.some((item) => item.email?.startsWith("revoked-") && item.status === "revoked");
      record.note = `Invitation creation observed: ${memberInviteObserved}; invitation revocation observed: ${revokeObserved}. Acceptance and member-only 403 require the root-owned token helper. Runner does not query DB or read signing keys.`;
    });
    if (!haltAfterBoundedTimeout && identityResult.status === "passed" && primaryWorkspace && isolationWorkspace) {
      await runResumeJourneys(browser, "all", {
        id: primaryWorkspace.id,
        isolationId: isolationWorkspace.id,
      });
    }
    if (!haltAfterBoundedTimeout) {
      await flow("Member role and invitation acceptance", async () => {
        const memberContext = await newSubjectPage(browser, "member");
        try {
          await ready(memberContext.page, "member");
          const pendingObserved = artifacts.invitations.some((item) => item.email === EXPECTED_EMAIL("member") && item.status === "pending");
          const revokeObserved = artifacts.invitations.some((item) => item.email?.startsWith("revoked-") && item.status === "revoked");
          throw new FlowBlocked(`Member acceptance needs the root-owned token helper; invitation creation observed: ${pendingObserved}; invitation revocation observed: ${revokeObserved}. This runner does not query the database or read invitation signing keys.`);
        } finally { await closeContext(memberContext.context); }
      });
      if (records.some((item) => item.name === "Member role and invitation acceptance" && item.status === "blocked"))
        records.push({ name: "active member owner-only 403", status: "blocked", reason: "No invitation token was made available through the public UI; no membership is seeded or bypassed." });
    }
    }
  } finally {
    await Promise.all([...activeContexts].map((context) => closeContext(context)));
    await boundedShutdown("browser", () => browser.close(), BROWSER_CLOSE_MS);
    await settleOriginalsBeforeReport();
    await writeReport();
  }
  if (records.some((item) => item.status === "failed" || item.status === "hold")) process.exitCode = 1;
}

main().catch(async (error) => {
  const safe = safeErrorMessage(error);
  records.push({ name: "runner", status: haltAfterBoundedTimeout ? "hold" : error instanceof FlowBlocked ? "blocked" : "failed", reason: safe });
  await settleOriginalsBeforeReport();
  try { await writeReport(); } catch { process.stderr.write("P0 runner failed before a private report could be written.\n"); }
  process.exitCode = haltAfterBoundedTimeout || !(error instanceof FlowBlocked) ? 1 : 0;
});

export { apiPath, safePath };

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) void 0;
