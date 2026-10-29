import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const BASE_URL = "http://127.0.0.1:3210";
const ORIGIN = new URL(BASE_URL).origin;
const PLAYWRIGHT_PACKAGE = "/opt/codex/cua_node/lib/node_modules/playwright/package.json";
const CHROMIUM = "/usr/bin/chromium";
const FLOW_TIMEOUT_MS = 45_000;
const RUN_TIMEOUT_MS = 8 * 60_000;
const CALL_TIMEOUT_MS = 7_000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FLOW_SCOPES = new Set(["all", "planning", "campaign", "campaign-start", "campaign-angles", "goals", "preferences", "audiences", "intelligence", "advertising", "publishing", "performance", "provisioning"]);
const runId = randomUUID();
const suffix = runId.replaceAll("-", "").slice(0, 10);
const startedAt = Date.now();
const contextObservers = new WeakMap();

class CapabilityUnavailable extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function requiredOutputDirectory() {
  const value = process.env.USER_FLOWS_E2E_OUTPUT_DIR;
  if (!value || !path.isAbsolute(value))
    throw new Error("USER_FLOWS_E2E_OUTPUT_DIR must name Root's private output directory.");
  const before = fs.lstatSync(value);
  const real = fs.realpathSync(value);
  const after = fs.lstatSync(real);
  if (!before.isDirectory() || before.isSymbolicLink() || real !== value || after.isSymbolicLink())
    throw new Error("The output directory must be a physical directory, not a symlink.");
  if ((after.mode & 0o077) !== 0 || after.uid !== process.getuid())
    throw new Error("The output directory must be owned by this user and private (mode 0700 or stricter).");
  return real;
}

function browserEnv() {
  const allowed = ["PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL"];
  return Object.fromEntries(allowed.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
}

function assertSameOrigin(url) {
  const parsed = new URL(url);
  if (parsed.origin !== ORIGIN || parsed.protocol !== "http:" || parsed.username || parsed.password)
    throw new Error("Only the fixed local application origin is allowed.");
  return parsed;
}

function assertLocalWebSocket(url) {
  const parsed = new URL(url);
  if (!(["ws:", "wss:"].includes(parsed.protocol) && parsed.hostname === "127.0.0.1" && parsed.port === "3210" && !parsed.username && !parsed.password))
    throw new Error("Only the fixed local application websocket is allowed.");
}

async function installLocalOnlyRouting(context) {
  await context.route("**/*", async (route) => {
    try {
      assertSameOrigin(route.request().url());
      await route.continue();
    } catch {
      await route.abort("blockedbyclient");
    }
  });
  if (typeof context.routeWebSocket === "function") {
    await context.routeWebSocket("**/*", (socket) => {
      try {
        assertLocalWebSocket(socket.url());
        // Let the local Next dev server's HMR socket complete the real handshake.
        // Playwright forwards messages automatically after connecting upstream.
        socket.connectToServer();
      } catch {
        socket.close({ code: 1008, reason: "External network blocked by P1 harness" });
      }
    });
  }
}

async function api(context, endpoint, options = {}) {
  if (!endpoint.startsWith("/api/") || endpoint.startsWith("//"))
    throw new Error("Only same-origin application API paths are permitted.");
  const response = await context.request.fetch(`${ORIGIN}${endpoint}`, {
    ...options,
    timeout: CALL_TIMEOUT_MS,
    failOnStatusCode: false,
    maxRedirects: 0,
  });
  let envelope = null;
  try {
    envelope = await response.json();
  } catch {
    // A status-only result is retained; response bodies are never included in reports.
  }
  const method = String(options.method ?? "GET").toUpperCase();
  const requestPath = new URL(endpoint, ORIGIN).pathname;
  const observer = contextObservers.get(context);
  if (method === "GET" && observer)
    observer.readbacks.push({ method, path: requestPath, status: response.status() });
  if (response.status() >= 400 && observer)
    observer.apiFailures.push({
      method,
      path: requestPath,
      status: response.status(),
      errorCode: envelope?.error?.code ?? null,
      errorMessage: typeof envelope?.error?.message === "string" ? safeErrorMessage(new Error(envelope.error.message)) : null,
      classification: "pending",
      source: "direct-readback",
    });
  return {
    status: response.status(),
    data: envelope && typeof envelope === "object" ? envelope.data : undefined,
    errorCode: envelope?.error?.code,
    errorMessage: typeof envelope?.error?.message === "string" ? envelope.error.message : undefined,
  };
}

function prearmResponse(page, predicate, options) {
  // Resolve to a tagged outcome immediately so a failing click cannot leave a
  // later waitForResponse rejection unobserved.
  return page.waitForResponse(predicate, options).then(
    (response) => ({ response }),
    (error) => ({ error }),
  );
}

async function responseFrom(outcomePromise) {
  const outcome = await outcomePromise;
  if (outcome.error) throw outcome.error;
  return outcome.response;
}

async function getData(context, endpoint) {
  const result = await api(context, endpoint);
  assert.equal(result.status, 200, `GET ${new URL(endpoint, ORIGIN).pathname} returned ${result.status}`);
  assert.notEqual(result.data, undefined, `GET ${new URL(endpoint, ORIGIN).pathname} did not return data`);
  return result.data;
}

function workspaceScoped(endpoint, workspaceId) {
  const url = new URL(endpoint, ORIGIN);
  url.searchParams.set("workspaceId", workspaceId);
  return `${url.pathname}${url.search}`;
}

function scopeIncludes(requestedScope, journeyScope) {
  // Keep the existing `all` and `planning` runs unchanged. These campaign
  // acceptance slices run only when their exact closed scope is selected.
  if (["campaign-start", "campaign-angles"].includes(journeyScope)) return requestedScope === journeyScope;
  if (requestedScope === "all") return true;
  if (requestedScope === "planning") return ["goals", "preferences", "audiences", "campaign"].includes(journeyScope);
  return requestedScope === journeyScope;
}

function arrayFrom(value, field) {
  const rows = Array.isArray(value) ? value : value?.[field];
  assert.ok(Array.isArray(rows), `Expected an array at ${field}`);
  return rows;
}

function asId(value, label) {
  assert.ok(typeof value === "string" && value.length > 0, `${label} has no ID`);
  return value;
}

function pathOnly(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return "/";
  }
}

function safeFailure(error, page, responses) {
  if (error instanceof CapabilityUnavailable) return { status: "unsupported", reason: error.code };
  const latest = responses.slice(-5).map(({ path: requestPath, status }) => ({ path: requestPath, status }));
  return {
    status: "failed",
    errorType: ["TimeoutError", "UnexpectedApiFailure", "UnexpectedConsoleError", "PageError", "MissingUiWrite"].includes(error?.name)
      ? error.name
      : "JourneyAssertionError",
    message: safeErrorMessage(error),
    path: page ? pathOnly(page.url()) : "/",
    recentStatuses: latest,
  };
}

function safeErrorMessage(error) {
  return String(error?.message ?? "Setup failed")
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[url]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[email]")
    .replace(/\b(cookie|token|secret|authorization|password)\s*[:=]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replace(/[\r\n\t\x00-\x1f\x7f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

function classifyApiFailures(failures, expectedApiFailures = []) {
  for (const failure of failures) {
    const expected = expectedApiFailures.some((entry) =>
      entry.method === failure.method && entry.path === failure.path && entry.status === failure.status && entry.errorCode === failure.errorCode &&
      (entry.errorMessage === undefined || entry.errorMessage === failure.errorMessage),
    );
    failure.classification = expected ? "expected" : "unexpected";
  }
}

function classifyConsoleErrors(errors, expectedApiFailures = [], apiFailures = []) {
  for (const error of errors) {
    const httpResource = /^Failed to load resource: the server responded with a status of ([1-5][0-9]{2}) \([A-Za-z ]+\)\.?$/.exec(error.privateText ?? "");
    const expected = httpResource && expectedApiFailures.some((entry) =>
      Number(httpResource[1]) === entry.status &&
      (error.privateText.includes(entry.path) || error.path === entry.path) &&
      apiFailures.some((failure) => failure.method === entry.method && failure.path === entry.path && failure.status === entry.status && failure.errorCode === entry.errorCode &&
        (entry.errorMessage === undefined || entry.errorMessage === failure.errorMessage)),
    );
    error.classification = expected ? "expected" : "unexpected";
    delete error.privateText;
  }
}

function record(name, subject = "owner") {
  return {
    name,
    subject,
    status: "pending",
    beganAt: new Date().toISOString(),
    endedAt: null,
    workspaceId: null,
    rowFamilies: [],
    ids: [],
    notes: [],
    uiWrites: [],
    apiFailures: [],
    readbacks: [],
    consoleErrors: [],
    pageErrors: [],
    blockedExternalRequests: 0,
  };
}

const closePromises = new WeakMap();

function originalClose(target) {
  let pending = closePromises.get(target);
  if (!pending) {
    pending = Promise.resolve().then(() => target.close());
    pending.catch(() => {});
    closePromises.set(target, pending);
  }
  return pending;
}

async function boundedClose(target, timeoutMs) {
  if (!target) return { attempted: false, acknowledged: true };
  if (!closePromises.has(target) && typeof target.isClosed === "function" && target.isClosed())
    return { attempted: false, acknowledged: true };
  const pending = originalClose(target);
  let timer;
  const settled = await Promise.race([
    pending.then(
      () => ({ acknowledged: true }),
      () => ({ acknowledged: false }),
    ),
    new Promise((resolve) => {
      timer = setTimeout(() => resolve({ acknowledged: false }), Math.max(1, timeoutMs));
    }),
  ]);
  clearTimeout(timer);
  return { attempted: true, acknowledged: settled.acknowledged };
}

async function waitForObservers(pending, timeoutMs = 1_000) {
  if (!pending.size) return true;
  let timer;
  const settled = await Promise.race([
    Promise.allSettled([...pending]).then(() => true),
    new Promise((resolve) => { timer = setTimeout(() => resolve(false), Math.max(1, timeoutMs)); }),
  ]);
  clearTimeout(timer);
  return settled;
}

async function withDeadline(page, operation, timeoutMs = FLOW_TIMEOUT_MS, onTimeout = () => {}) {
  page.setDefaultTimeout(Math.min(6_000, timeoutMs));
  page.setDefaultNavigationTimeout(Math.min(12_000, timeoutMs));
  let timer;
  const timed = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("FLOW_DEADLINE")), timeoutMs);
  });
  const work = Promise.resolve().then(operation);
  try {
    return await Promise.race([work, timed]);
  } catch (error) {
    if (error?.message === "FLOW_DEADLINE") {
      onTimeout();
      work.catch(() => {});
      await boundedClose(page, Math.min(1_000, RUN_TIMEOUT_MS - (Date.now() - startedAt)));
      throw Object.assign(new Error("FLOW_DEADLINE"), { name: "TimeoutError" });
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function waitForHeading(page, name) {
  await page.getByRole("heading", { name, exact: true }).waitFor({ state: "visible" });
}

async function runFlow({ browser, subject = "owner", name, workspaceId, action, report }) {
  const flowStartedAt = Date.now();
  const item = record(name, subject);
  item.workspaceId = workspaceId;
  let context;
  let page;
  let setupStage = "subject_validation";
  try {
    assert.ok(["owner", "member", "outsider"].includes(subject), "Journey subject is not an allowed harness identity");
    setupStage = "context_create";
    context = await browser.newContext({
      acceptDownloads: false,
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    setupStage = "subject_cookie";
    await context.addCookies([{ name: "sl_user_flows_subject", value: subject, url: BASE_URL, sameSite: "Lax" }]);
    setupStage = "local_network_policy";
    await installLocalOnlyRouting(context);
    setupStage = "page_create";
    page = await context.newPage();
  } catch (error) {
    item.status = "failed";
    item.reason = "journey_setup_failed";
    item.setupFailure = {
      stage: setupStage,
      errorType: error?.name === "AssertionError" ? "InvalidHarnessIdentity" : (error?.name === "Error" ? "SetupError" : "SetupFailure"),
      message: safeErrorMessage(error),
    };
    item.endedAt = new Date().toISOString();
    item.cleanup = {
      pageClose: await boundedClose(page, Math.min(1_000, RUN_TIMEOUT_MS - (Date.now() - startedAt))),
      contextClose: await boundedClose(context, Math.min(1_000, RUN_TIMEOUT_MS - (Date.now() - startedAt))),
    };
    if (!item.cleanup.pageClose.acknowledged || !item.cleanup.contextClose.acknowledged) {
      item.status = "hold";
      item.reason = "journey_setup_cleanup_unacknowledged";
    }
    report.flows.push(item);
    return item;
  }
  const responses = [];
  const writes = [];
  const writeRequests = new Map();
  const writeQueues = new Map();
  const apiFailures = [];
  const readbacks = [];
  const consoleErrors = [];
  const pageErrors = [];
  const pendingObservers = new Set();
  let blockedExternalRequests = 0;
  let terminal = false;
  const actionItem = structuredClone(item);
  contextObservers.set(context, { apiFailures, readbacks });
  const addPending = (promise) => {
    pendingObservers.add(promise);
    promise.catch(() => {}).finally(() => pendingObservers.delete(promise));
  };
  page.on("request", (request) => {
    const requestUrl = new URL(request.url());
    if (requestUrl.origin !== ORIGIN || !requestUrl.pathname.startsWith("/api/")) return;
    const method = request.method().toUpperCase();
    if (!["POST", "PUT", "PATCH", "DELETE"].includes(method)) return;
    const write = { method, path: requestUrl.pathname, status: null, errorCode: null, responseId: null };
    writes.push(write);
    writeRequests.set(request, write);
    const key = `${method}\u0000${requestUrl.pathname}`;
    const queue = writeQueues.get(key) ?? [];
    queue.push(write);
    writeQueues.set(key, queue);
  });
  page.on("response", (response) => {
    const responseUrl = new URL(response.url());
    if (responseUrl.origin === ORIGIN) {
      responses.push({ path: responseUrl.pathname, status: response.status() });
      if (responses.length > 30) responses.shift();
      const request = response.request();
      const method = request.method().toUpperCase();
      const pathName = responseUrl.pathname;
      const key = `${method}\u0000${pathName}`;
      const queued = writeQueues.get(key)?.find((entry) => entry.status === null);
      const write = writeRequests.get(request) ?? queued;
      if (write) {
        write.status = response.status();
        const observeWriteId = response.json().then((envelope) => {
          const candidates = [envelope?.data?.id, envelope?.data?.objective?.id, envelope?.data?.campaign?.id];
          const responseId = candidates.find((value) => typeof value === "string" && value.length > 0);
          if (responseId) write.responseId = responseId;
        }).catch(() => {});
        addPending(observeWriteId);
        const queue = writeQueues.get(key);
        if (queue) {
          const index = queue.indexOf(write);
          if (index >= 0) queue.splice(index, 1);
        }
      }
      if (response.status() >= 400 && pathName.startsWith("/api/")) {
        const failure = { method, path: pathName, status: response.status(), errorCode: null, errorMessage: null, classification: "pending" };
        apiFailures.push(failure);
        const observe = response.json().then((envelope) => {
          const code = envelope?.error?.code;
          failure.errorCode = typeof code === "string" ? code : null;
          const message = envelope?.error?.message;
          failure.errorMessage = typeof message === "string" ? safeErrorMessage(new Error(message)) : null;
          if (write) write.errorCode = failure.errorCode;
        }).catch(() => {});
        addPending(observe);
      }
    }
    if (responses.length > 30) responses.shift();
  });
  page.on("console", (message) => {
    if (message.type() === "error" && !terminal)
      consoleErrors.push({ type: "console_error", path: pathOnly(message.location().url || page.url()), privateText: message.text() });
  });
  page.on("pageerror", (error) => {
    if (!terminal) pageErrors.push({ name: error?.name === "TypeError" ? "TypeError" : "PageError" });
  });
  page.on("requestfailed", (request) => {
    if (terminal) return;
    try {
      if (new URL(request.url()).origin !== ORIGIN) blockedExternalRequests += 1;
    } catch {
      blockedExternalRequests += 1;
    }
  });
  try {
    const remainingRunMs = Math.max(1, RUN_TIMEOUT_MS - (Date.now() - startedAt));
    const remainingFlowMs = Math.max(1, FLOW_TIMEOUT_MS - (Date.now() - flowStartedAt));
    await withDeadline(page, async () => {
      await action({ page, context, item: actionItem });
      await waitForObservers(pendingObservers, Math.min(1_000, remainingFlowMs));
      classifyApiFailures(apiFailures, actionItem.expectedApiFailures ?? []);
      classifyConsoleErrors(consoleErrors, actionItem.expectedApiFailures ?? [], apiFailures);
      if (apiFailures.some((failure) => failure.classification === "unexpected"))
        throw Object.assign(new Error("UNEXPECTED_API_FAILURE"), { name: "UnexpectedApiFailure" });
      if (consoleErrors.some((error) => error.classification === "unexpected"))
        throw Object.assign(new Error("UNEXPECTED_CONSOLE_ERROR"), { name: "UnexpectedConsoleError" });
      if (pageErrors.length) throw Object.assign(new Error("PAGE_ERROR"), { name: "PageError" });
      if (writes.length < (actionItem.minimumUiWrites ?? 0))
        throw Object.assign(new Error("UI_WRITE_NOT_OBSERVED"), { name: "MissingUiWrite" });
      if (writes.some((write) => write.status === null))
        throw Object.assign(new Error("UI_WRITE_RESPONSE_NOT_OBSERVED"), { name: "MissingUiWrite" });
    }, Math.min(remainingFlowMs, remainingRunMs), () => { terminal = true; });
    terminal = true;
    Object.assign(item, structuredClone(actionItem));
    item.uiWrites = structuredClone(writes);
    item.apiFailures = structuredClone(apiFailures);
    item.readbacks = structuredClone(readbacks);
    item.consoleErrors = structuredClone(consoleErrors);
    item.pageErrors = structuredClone(pageErrors);
    item.blockedExternalRequests = blockedExternalRequests;
    item.status = item.terminalStatus ?? "pass";
  } catch (error) {
    terminal = true;
    await waitForObservers(pendingObservers, Math.min(1_000, RUN_TIMEOUT_MS - (Date.now() - startedAt)));
    classifyApiFailures(apiFailures, actionItem.expectedApiFailures ?? []);
    classifyConsoleErrors(consoleErrors, actionItem.expectedApiFailures ?? [], apiFailures);
    Object.assign(item, structuredClone(actionItem));
    Object.assign(item, safeFailure(error, page, responses));
    item.uiWrites = structuredClone(writes);
    item.apiFailures = structuredClone(apiFailures);
    item.readbacks = structuredClone(readbacks);
    item.consoleErrors = structuredClone(consoleErrors);
    item.pageErrors = structuredClone(pageErrors);
    item.blockedExternalRequests = blockedExternalRequests;
  } finally {
    item.endedAt = new Date().toISOString();
    item.cleanup = {
      pageClose: await boundedClose(page, Math.min(1_000, RUN_TIMEOUT_MS - (Date.now() - startedAt))),
      contextClose: await boundedClose(context, Math.min(1_000, RUN_TIMEOUT_MS - (Date.now() - startedAt))),
    };
    if (!item.cleanup.pageClose.acknowledged || !item.cleanup.contextClose.acknowledged) {
      item.status = "hold";
      item.reason = "flow_resource_close_unacknowledged";
    }
    delete item.minimumUiWrites;
    delete item.expectedApiFailures;
    delete item.terminalStatus;
    report.flows.push(item);
  }
  return item;
}

async function planningGoal(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Planning workspace goal save and readback",
    action: async ({ page, context, item }) => {
      item.minimumUiWrites = 1;
      await page.goto(`${BASE_URL}/strategy`, { waitUntil: "domcontentloaded" });
      await waitForHeading(page, "Strategy");
      const priorGoal = await getData(context, workspaceScoped("/api/planning/objective", workspaceId));
      await page.getByRole("button", { name: "Change", exact: true }).click();
      const goal = `P1 browser journey ${suffix}: find and serve customers`;
      await page.getByRole("textbox", { name: "Goal", exact: true }).fill(goal);
      const goalPath = "/api/planning/objective";
      const saveGoalResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "PATCH" && new URL(response.url()).pathname === goalPath,
      { timeout: CALL_TIMEOUT_MS });
      await page.getByRole("button", { name: "Save goal", exact: true }).click();
      const saveGoalResponse = await responseFrom(saveGoalResponsePromise);
      assert.equal(saveGoalResponse.status(), 200, `Goal save returned ${saveGoalResponse.status()}`);
      const goalRequest = await saveGoalResponse.request().postDataJSON();
      assert.equal(goalRequest.text, goal);
      assert.equal(goalRequest.expectedVersion, priorGoal?.version ?? null, "Goal save did not use the latest readback version");
      const goalEnvelope = await saveGoalResponse.json();
      assert.equal(goalEnvelope?.data?.text, goal, "Goal save response did not acknowledge the saved text");
      let savedGoal = await getData(context, workspaceScoped(goalPath, workspaceId));
      assert.equal(savedGoal.text, goal);
      item.rowFamilies.push("planning_objectives");
      if (savedGoal.id) item.ids.push({ family: "planning_objectives", id: asId(savedGoal.id, "objective") });
      await page.reload({ waitUntil: "domcontentloaded", timeout: 12_000 });
      await waitForHeading(page, "Strategy");
      const reloadedGoalSummary = page.locator(".goal-summary").filter({ hasText: goal });
      await reloadedGoalSummary.waitFor({ state: "visible" });
      const renderedGoalSummary = await reloadedGoalSummary.evaluate((element) => element.textContent ?? "");
      assert.ok(renderedGoalSummary.includes(goal), "Saved goal text was not present in the Strategy summary after UI reload");
    },
  });
}

async function planningPreferences(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Planning saved post preferences",
    action: async ({ page, context, item }) => {
      item.minimumUiWrites = 1;
      await page.goto(`${BASE_URL}/settings/post-choices`, { waitUntil: "domcontentloaded" });
      await waitForHeading(page, "Post choices");
      const before = await getData(context, workspaceScoped("/api/planning/preferences", workspaceId));
      const selected = before.people === "women" ? "Men only" : "Women only";
      await page.getByRole("button", { name: selected, exact: true }).click();
      await page.waitForFunction(async ({ expected, workspaceId: scopedWorkspaceId }) => {
        const query = new URLSearchParams({ workspaceId: scopedWorkspaceId });
        const response = await fetch(`/api/planning/preferences?${query}`, { cache: "no-store" });
        const body = await response.json();
        return response.ok && body.data?.people === expected;
      }, { expected: selected === "Women only" ? "women" : "men", workspaceId }, { timeout: 6_000 });
      const preferences = await getData(context, workspaceScoped("/api/planning/preferences", workspaceId));
      assert.equal(preferences.people, selected === "Women only" ? "women" : "men");
      item.rowFamilies.push("planning_preferences");
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForHeading(page, "Post choices");
      assert.equal(await page.getByRole("button", { name: selected, exact: true }).getAttribute("aria-pressed"), "true");
    },
  });
}

async function planningAudience(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Planning audience create and server readback",
    action: async ({ page, context, item }) => {
      item.minimumUiWrites = 1;
      await page.goto(`${BASE_URL}/strategy/new`, { waitUntil: "domcontentloaded" });
      await waitForHeading(page, "New campaign");
      const label = `P1 audience ${suffix}`;
      await page.getByRole("textbox", { name: "New audience", exact: true }).fill(label);
      const createResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === "/api/planning/audiences",
      { timeout: CALL_TIMEOUT_MS });
      await page.getByRole("button", { name: "Add audience", exact: true }).click();
      const createResponse = await responseFrom(createResponsePromise);
      assert.equal(createResponse.status(), 200, `Audience create returned ${createResponse.status()}`);
      assert.deepEqual(await createResponse.request().postDataJSON(), { label });
      const createEnvelope = await createResponse.json();
      const createdAudienceId = asId(createEnvelope?.data?.id, "created audience");
      await page.waitForFunction(() => [...document.querySelectorAll("label")].some((element) =>
        element.textContent?.trim().startsWith("New audience") && element.querySelector("input")?.value === "",
      ), null, { timeout: 6_000 });
      const data = await getData(context, workspaceScoped("/api/planning/audiences", workspaceId));
      const audience = arrayFrom(data, "items").find((row) => row.id === createdAudienceId);
      assert.ok(audience, "New audience was not present in the server readback");
      assert.equal(audience.id, createdAudienceId, "Audience readback did not match the create response ID");
      assert.equal(audience.label, label, "Audience readback label did not match the submitted label");
      const createdAudienceLabel = page.locator(".info-row strong").getByText(label, { exact: true });
      await createdAudienceLabel.waitFor({ state: "visible" });
      item.rowFamilies.push("planning_audiences");
      item.ids.push({ family: "planning_audiences", id: asId(audience.id, "audience") });
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForHeading(page, "New campaign");
      await page.locator(".info-row strong").getByText(label, { exact: true }).waitFor({ state: "visible" });
      const reloadedRows = arrayFrom(await getData(context, workspaceScoped("/api/planning/audiences", workspaceId)), "items");
      const reloadedAudience = reloadedRows.find((row) => row.id === audience.id);
      assert.ok(reloadedAudience, "Created audience ID was not present after UI reload");
      assert.equal(reloadedAudience.label, label, "Created audience label did not survive UI reload");
    },
  });
}

async function planningCampaign(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Planning manual campaign and angle draft",
    action: async ({ page, context, item }) => {
      item.minimumUiWrites = 1;
      const audienceLabel = `P1 audience ${suffix}`;
      await page.goto(`${BASE_URL}/strategy/new`, { waitUntil: "domcontentloaded" });
      await waitForHeading(page, "New campaign");
      const activeAudiences = arrayFrom(await getData(context, workspaceScoped("/api/planning/audiences", workspaceId)), "items")
        .filter((row) => row.active);
      const selectedAudience = activeAudiences.find((row) => row.label === audienceLabel) ?? activeAudiences[0];
      if (!selectedAudience) throw new CapabilityUnavailable("no_active_audience_available");
      const audienceRow = page.locator(".info-row").filter({ hasText: selectedAudience.label });
      const startCampaignResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === "/api/planning/campaigns",
      { timeout: CALL_TIMEOUT_MS });
      await audienceRow.getByRole("button", { name: "Plan for this audience", exact: true }).click();
      const startCampaignResponse = await responseFrom(startCampaignResponsePromise);
      assert.equal(startCampaignResponse.status(), 200, `Campaign start returned ${startCampaignResponse.status()}`);
      const startCampaignBody = await startCampaignResponse.request().postDataJSON();
      assert.equal(startCampaignBody.audienceId, selectedAudience.id, "Campaign start did not use the selected audience ID");
      const startedCampaignEnvelope = await startCampaignResponse.json();
      const startedCampaignId = asId(startedCampaignEnvelope?.data?.id, "started campaign");
      await page.getByRole("heading", { name: "Choose an audience and five distinct angles", exact: true }).waitFor({ state: "visible" });
      assert.equal(new URL(page.url()).pathname.split("/").filter(Boolean).at(-1), startedCampaignId, "Campaign planner route did not match the create response ID");
      await page.getByLabel("Audience", { exact: true }).selectOption({ label: selectedAudience.label });
      const angleNames = [];
      for (let index = 1; index <= 5; index += 1) {
        const angleName = `P1 angle ${index} ${suffix}`;
        angleNames.push(angleName);
        await page.getByLabel("Angle name", { exact: true }).fill(angleName);
        const angleDescription = `A source-backed message angle for ${angleName}.`;
        await page.getByLabel("What it says", { exact: true }).fill(angleDescription);
        const angleResponsePromise = prearmResponse(page, (response) =>
          response.request().method() === "POST" && new URL(response.url()).pathname === "/api/planning/angles",
        { timeout: CALL_TIMEOUT_MS });
        await page.getByRole("button", { name: "Add angle", exact: true }).click();
        const angleResponse = await responseFrom(angleResponsePromise);
        assert.equal(angleResponse.status(), 200, `Angle create returned ${angleResponse.status()}`);
        const angleRequest = await angleResponse.request().postDataJSON();
        assert.deepEqual(angleRequest, { audienceId: selectedAudience.id, name: angleName, description: angleDescription });
        const angleEnvelope = await angleResponse.json();
        const angleResponseId = asId(angleEnvelope?.data?.id, "created angle");
        await page.getByText(angleName, { exact: true }).waitFor({ state: "visible" });
        const currentAngleData = await getData(context, workspaceScoped(`/api/planning/angles?audienceId=${encodeURIComponent(selectedAudience.id)}`, workspaceId));
        const savedAngle = arrayFrom(currentAngleData, "items").find((row) => row.name === angleName);
        assert.ok(savedAngle, `Angle ${angleName} was not present in the server readback`);
        assert.equal(savedAngle.id, angleResponseId, `Angle ${angleName} readback did not match the create response ID`);
        item.rowFamilies.push("planning_angles");
        item.ids.push({ family: "planning_angles", id: asId(savedAngle.id, "angle") });
      // The ID is retained below after every angle has been independently read back.
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByRole("heading", { name: "Choose an audience and five distinct angles", exact: true }).waitFor({ state: "visible" });
        await page.getByLabel("Audience", { exact: true }).selectOption({ label: selectedAudience.label });
      }
      const angleData = await getData(context, workspaceScoped(`/api/planning/angles?audienceId=${encodeURIComponent(selectedAudience.id)}`, workspaceId));
      const angleRows = arrayFrom(angleData, "items");
      for (const name of angleNames) {
        assert.ok(angleRows.some((row) => row.name === name), `Angle ${name} was not present in server readback`);
      }
      for (const name of angleNames) {
        await page.locator("label.checkbox-row").filter({ hasText: name }).locator("input[type=checkbox]").check();
      }
      const campaignPath = `/api/planning/campaigns/${encodeURIComponent(startedCampaignId)}`;
      const saveCampaignStep = async (nextStep, buttonName) => {
        const saveResponsePromise = prearmResponse(page, (response) =>
          response.request().method() === "PATCH" && new URL(response.url()).pathname === campaignPath,
        { timeout: CALL_TIMEOUT_MS });
        await page.getByRole("button", { name: buttonName, exact: true }).click();
        const saveResponse = await responseFrom(saveResponsePromise);
        assert.equal(saveResponse.status(), 200, `Campaign save returned ${saveResponse.status()}`);
        const saveRequest = await saveResponse.request().postDataJSON();
        assert.equal(saveRequest.currentStep, nextStep, `Campaign save did not target step ${nextStep}`);
        assert.equal(saveRequest.audienceId, selectedAudience.id, "Campaign save did not retain the selected audience");
        const saveEnvelope = await saveResponse.json();
        assert.equal(saveEnvelope?.data?.currentStep, nextStep, `Campaign response did not confirm step ${nextStep}`);
        const savedStep = await getData(context, workspaceScoped(campaignPath, workspaceId));
        assert.equal(savedStep.currentStep, nextStep, `Campaign readback did not confirm step ${nextStep}`);
      };
      await saveCampaignStep(2, "Save and continue");
      await page.getByRole("heading", { name: "Where should this campaign run?", exact: true }).waitFor({ state: "visible" });
      await page.getByRole("button", { name: "organic", exact: true }).click();
      await saveCampaignStep(3, "Save and continue");
      await page.getByRole("heading", { name: "Choose real connected accounts", exact: true }).waitFor({ state: "visible" });
      await saveCampaignStep(4, "Save and continue");
      await page.getByRole("heading", { name: "Choose format and pace", exact: true }).waitFor({ state: "visible" });
      await page.getByRole("button", { name: "mix", exact: true }).click();
      await page.getByRole("button", { name: "daily", exact: true }).click();
      await saveCampaignStep(5, "Save and continue");
      await page.getByRole("heading", { name: "Review your draft", exact: true }).waitFor({ state: "visible" });
      await saveCampaignStep(5, "Save draft");
      const campaignId = new URL(page.url()).pathname.split("/").filter(Boolean).at(-1);
      asId(campaignId, "campaign route");
      const campaigns = arrayFrom(await getData(context, workspaceScoped("/api/planning/campaigns", workspaceId)), "items");
      const campaign = campaigns.find((row) => row.id === campaignId);
      assert.ok(campaign, "Saved campaign draft was not present in the server readback");
      item.rowFamilies.push("planning_campaigns");
      item.ids.push({ family: "planning_campaigns", id: asId(campaign.id, "campaign") });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Plan a campaign", exact: true }).waitFor({ state: "visible" });
      const saved = await getData(context, workspaceScoped(`/api/planning/campaigns/${encodeURIComponent(campaign.id)}`, workspaceId));
      assert.equal(saved.state, "draft");
      assert.equal(saved.currentStep, 5);
      assert.equal(saved.angleIds.length, 5);
      assert.ok(angleNames.every((name) => angleRows.some((angle) => angle.name === name && saved.angleIds.includes(angle.id))));
      item.notes.push("campaign remains a draft; review approval and scheduling were not activated");
    },
  });
}

async function planningCampaignStart(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Planning campaign start from an existing active audience",
    action: async ({ page, context, item }) => {
      item.minimumUiWrites = 1;
      item.expectedApiFailures = [{
        method: "GET",
        path: "/api/planning/angles",
        status: 503,
        errorCode: "PROVIDER_UNAVAILABLE",
        errorMessage: "The required domain service is not bound. Existing Planning data is unchanged.",
      }];
      const expectedAudienceId = process.env.USER_FLOWS_E2E_CAMPAIGN_START_AUDIENCE_ID;
      assert.match(expectedAudienceId ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        "Campaign-start scope requires Root's exact active audience ID.");
      await page.goto(`${BASE_URL}/strategy/new`, { waitUntil: "domcontentloaded" });
      await waitForHeading(page, "New campaign");
      const audiences = arrayFrom(await getData(context, workspaceScoped("/api/planning/audiences", workspaceId)), "items");
      const selectedAudience = audiences.find((row) => row.id === expectedAudienceId && row.active === true);
      assert.ok(selectedAudience, "Root-selected audience is not active in the owner workspace.");
      const exactAudienceLabel = page.locator("strong").getByText(selectedAudience.label, { exact: true });
      await exactAudienceLabel.waitFor({ state: "visible" });
      assert.equal(await exactAudienceLabel.count(), 1, "The exact selected audience label must be uniquely visible.");
      const audienceRow = page.locator(".info-row").filter({ has: exactAudienceLabel });
      await audienceRow.waitFor({ state: "visible" });
      assert.equal(await audienceRow.count(), 1, "The selected audience must belong to exactly one visible row.");
      const writes = [];
      const identityBootstrapResponses = [];
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.origin === ORIGIN && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method().toUpperCase()))
          writes.push({ method: request.method().toUpperCase(), path: url.pathname });
      });
      page.on("response", (response) => {
        const url = new URL(response.url());
        if (url.origin === ORIGIN && response.request().method().toUpperCase() === "POST" && url.pathname === "/api/identity/bootstrap")
          identityBootstrapResponses.push(response.status());
      });
      const angleReadPromise = page.waitForResponse((response) =>
        response.request().method() === "GET" && new URL(response.url()).origin === ORIGIN &&
        new URL(response.url()).pathname === "/api/planning/angles" &&
        new URL(response.url()).searchParams.get("audienceId") === selectedAudience.id,
      { timeout: CALL_TIMEOUT_MS }).then((response) => ({ response }), (error) => ({ error }));
      const startResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === "/api/planning/campaigns",
      { timeout: CALL_TIMEOUT_MS });
      await audienceRow.getByRole("button", { name: "Plan for this audience", exact: true }).click();
      const startResponse = await responseFrom(startResponsePromise);
      assert.equal(startResponse.status(), 200, `Campaign start returned ${startResponse.status()}`);
      assert.deepEqual(await startResponse.request().postDataJSON(), { audienceId: selectedAudience.id });
      const startEnvelope = await startResponse.json();
      const created = startEnvelope?.data;
      const campaignId = asId(created?.id, "started campaign");
      assert.equal(created.audienceId, selectedAudience.id);
      assert.equal(created.state, "draft");
      assert.equal(created.version, 1);
      assert.equal(created.currentStep, 1);
      assert.deepEqual(created.audienceSnapshot, { label: selectedAudience.label, version: selectedAudience.version });
      await page.getByRole("heading", { name: "Choose an audience and five distinct angles", exact: true }).waitFor({ state: "visible" });
      assert.equal(new URL(page.url()).pathname, `/strategy/campaign/${campaignId}`);

      const campaignPath = workspaceScoped(`/api/planning/campaigns/${encodeURIComponent(campaignId)}`, workspaceId);
      const assertDraftReadback = async () => {
        const saved = await getData(context, campaignPath);
        assert.equal(saved.id, campaignId);
        assert.equal(saved.state, "draft");
        assert.equal(saved.audienceId, selectedAudience.id);
        assert.deepEqual(saved.audienceSnapshot, { label: selectedAudience.label, version: selectedAudience.version });
        assert.equal(saved.currentStep, 1);
        assert.equal(saved.version, 1);
        assert.deepEqual(saved.angleIds, []);
      };
      await assertDraftReadback();

      const angleOutcome = await angleReadPromise;
      if (angleOutcome.error) throw angleOutcome.error;
      const angleResponse = angleOutcome.response;
      assert.equal(angleResponse.status(), 503, `Angle read returned ${angleResponse.status()}`);
      const angleEnvelope = await angleResponse.json();
      assert.equal(angleEnvelope?.error?.code, "PROVIDER_UNAVAILABLE");
      assert.equal(angleEnvelope?.error?.message, "The required domain service is not bound. Existing Planning data is unchanged.");
      await page.getByRole("alert").filter({ hasText: "The required domain service is not bound. Existing Planning data is unchanged." }).waitFor({ state: "visible" });

      const reloadedAngleReadPromise = page.waitForResponse((response) =>
        response.request().method() === "GET" && new URL(response.url()).origin === ORIGIN &&
        new URL(response.url()).pathname === "/api/planning/angles" &&
        new URL(response.url()).searchParams.get("audienceId") === selectedAudience.id,
      { timeout: CALL_TIMEOUT_MS }).then((response) => ({ response }), (error) => ({ error }));
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Choose an audience and five distinct angles", exact: true }).waitFor({ state: "visible" });
      assert.equal(new URL(page.url()).pathname, `/strategy/campaign/${campaignId}`);
      await assertDraftReadback();
      const reloadedAngleOutcome = await reloadedAngleReadPromise;
      if (reloadedAngleOutcome.error) throw reloadedAngleOutcome.error;
      assert.equal(reloadedAngleOutcome.response.status(), 503, `Reloaded angle read returned ${reloadedAngleOutcome.response.status()}`);
      const reloadedAngleEnvelope = await reloadedAngleOutcome.response.json();
      assert.equal(reloadedAngleEnvelope?.error?.code, "PROVIDER_UNAVAILABLE");
      assert.equal(reloadedAngleEnvelope?.error?.message, "The required domain service is not bound. Existing Planning data is unchanged.");
      const campaignStartWrites = writes.filter((write) => write.method === "POST" && write.path === "/api/planning/campaigns");
      const bootstrapWrites = writes.filter((write) => write.method === "POST" && write.path === "/api/identity/bootstrap");
      const unexpectedWrites = writes.filter((write) =>
        !((write.method === "POST" && write.path === "/api/planning/campaigns") ||
          (write.method === "POST" && write.path === "/api/identity/bootstrap")),
      );
      assert.deepEqual(campaignStartWrites, [{ method: "POST", path: "/api/planning/campaigns" }], "Campaign-start UI did not perform exactly one campaign start.");
      assert.equal(bootstrapWrites.length, 1, "Campaign-start reload did not perform exactly one local identity bootstrap.");
      assert.deepEqual(identityBootstrapResponses, [200], "The allowed identity bootstrap POST did not return 200 exactly once.");
      assert.deepEqual(unexpectedWrites, [], "Campaign-start UI performed an unexpected business or identity write.");
      item.notes.push("one POST /api/identity/bootstrap returned 200 during the reload; the sole Planning write was POST /api/planning/campaigns");

      item.rowFamilies.push("planning_campaigns");
      item.ids.push({ family: "planning_campaigns", id: campaignId });
      item.capabilities = [
        { name: "campaign start draft", status: "pass", evidence: "POST response plus detail readback before and after reload" },
        { name: "angle selection", status: "blocked", reason: "angles_binding_unavailable" },
      ];
      item.terminalStatus = "blocked";
      item.reason = "angles_binding_unavailable";
      item.notes.push("campaign start is accepted and the version-1 draft persists with its audience snapshot; the full campaign flow stops at the source-identified unavailable angles GET. No angle or later-step writes were sent.");
    },
  });
}

async function planningCampaignAnglesFirstStep(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Planning manual angles and first campaign step",
    action: async ({ page, context, item }) => {
      item.minimumUiWrites = 7;
      const expectedAudienceId = process.env.USER_FLOWS_E2E_CAMPAIGN_ANGLES_AUDIENCE_ID;
      assert.match(expectedAudienceId ?? "", /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
        "Campaign-angles scope requires Root's exact active audience ID.");
      await page.goto(`${BASE_URL}/strategy/new`, { waitUntil: "domcontentloaded" });
      await waitForHeading(page, "New campaign");
      const writes = [];
      const identityBootstrapStatuses = [];
      // The initial page load may bootstrap identity. Start the business-write
      // fence after that settled UI load; the reload bootstrap remains counted.
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (url.origin === ORIGIN && ["POST", "PUT", "PATCH", "DELETE"].includes(request.method().toUpperCase()))
          writes.push({ method: request.method().toUpperCase(), path: url.pathname });
      });
      page.on("response", (response) => {
        const url = new URL(response.url());
        if (url.origin === ORIGIN && response.request().method().toUpperCase() === "POST" && url.pathname === "/api/identity/bootstrap")
          identityBootstrapStatuses.push(response.status());
      });
      const audiences = arrayFrom(await getData(context, workspaceScoped("/api/planning/audiences", workspaceId)), "items");
      const selectedAudience = audiences.find((row) => row.id === expectedAudienceId && row.active === true);
      assert.ok(selectedAudience, "Root-selected audience is not active in the owner workspace.");
      const exactAudienceLabel = page.locator("strong").getByText(selectedAudience.label, { exact: true });
      await exactAudienceLabel.waitFor({ state: "visible" });
      assert.equal(await exactAudienceLabel.count(), 1, "The exact selected audience label must be uniquely visible.");
      const audienceRow = page.locator(".info-row").filter({ has: exactAudienceLabel });
      await audienceRow.waitFor({ state: "visible" });
      assert.equal(await audienceRow.count(), 1, "The selected audience must belong to exactly one visible row.");

      const createResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === "/api/planning/campaigns",
      { timeout: CALL_TIMEOUT_MS });
      await audienceRow.getByRole("button", { name: "Plan for this audience", exact: true }).click();
      const createResponse = await responseFrom(createResponsePromise);
      assert.equal(createResponse.status(), 200, `Campaign start returned ${createResponse.status()}`);
      assert.deepEqual(await createResponse.request().postDataJSON(), { audienceId: selectedAudience.id });
      const createEnvelope = await createResponse.json();
      const campaignId = asId(createEnvelope?.data?.id, "started campaign");
      assert.match(campaignId, UUID_RE, "Campaign create did not return a UUID.");
      assert.equal(createEnvelope.data.audienceId, selectedAudience.id);
      assert.equal(createEnvelope.data.state, "draft");
      assert.equal(createEnvelope.data.currentStep, 1);
      await page.getByRole("heading", { name: "Choose an audience and five distinct angles", exact: true }).waitFor({ state: "visible" });
      assert.equal(new URL(page.url()).pathname, `/strategy/campaign/${campaignId}`);

      const anglesPath = `/api/planning/angles?audienceId=${encodeURIComponent(selectedAudience.id)}`;
      const names = Array.from({ length: 5 }, (_, index) => `Native UI angle ${index + 1} ${suffix}`);
      const descriptions = names.map((name) => `A concrete manual message angle for ${name}.`);
      const angleIds = [];
      for (let index = 0; index < names.length; index += 1) {
        const angleName = names[index];
        const description = descriptions[index];
        await page.getByLabel("Angle name", { exact: true }).fill(angleName);
        await page.getByLabel("What it says", { exact: true }).fill(description);
        const angleResponsePromise = prearmResponse(page, (response) =>
          response.request().method() === "POST" && new URL(response.url()).pathname === "/api/planning/angles",
        { timeout: CALL_TIMEOUT_MS });
        await page.getByRole("button", { name: "Add angle", exact: true }).click();
        const angleResponse = await responseFrom(angleResponsePromise);
        assert.equal(angleResponse.status(), 200, `Manual angle create returned ${angleResponse.status()}`);
        assert.deepEqual(await angleResponse.request().postDataJSON(), { audienceId: selectedAudience.id, name: angleName, description });
        const angleEnvelope = await angleResponse.json();
        const angleId = asId(angleEnvelope?.data?.id, `manual angle ${index + 1}`);
        assert.match(angleId, UUID_RE, `Manual angle ${index + 1} did not return a UUID.`);
        angleIds.push(angleId);
        const exactAngleName = page.locator("strong").getByText(angleName, { exact: true });
        await exactAngleName.waitFor({ state: "visible" });
        assert.equal(await exactAngleName.count(), 1, `Manual angle ${index + 1} label must be unique and exact.`);
        const angleRow = page.locator("label.checkbox-row").filter({ has: exactAngleName });
        await angleRow.waitFor({ state: "visible" });
        assert.equal(await angleRow.count(), 1, `Manual angle ${index + 1} must belong to exactly one checkbox row.`);
        assert.equal(await angleRow.locator('input[type="checkbox"]').isChecked(), true,
          `New manual angle ${index + 1} was not automatically selected in the UI.`);
      }

      const angleData = await getData(context, workspaceScoped(anglesPath, workspaceId));
      const angleRows = arrayFrom(angleData, "items");
      const uiAngles = names.map((name, index) => {
        const angle = angleRows.find((row) => row.id === angleIds[index]);
        assert.ok(angle, `Fresh angle ${index + 1} was absent from the audience angle GET.`);
        assert.equal(angle.name, name);
        assert.equal(angle.description, descriptions[index]);
        assert.equal(angle.audienceId, selectedAudience.id);
        assert.equal(angle.provenance, "manual");
        assert.equal(angle.active, true);
        return angle;
      });
      const visibleAngleRows = page.locator("label.checkbox-row");
      assert.ok(await visibleAngleRows.count() >= 5, "The five fresh manual angle rows were not visible in the current UI page.");

      const campaignPath = `/api/planning/campaigns/${encodeURIComponent(campaignId)}`;
      const beforeSave = await getData(context, workspaceScoped(campaignPath, workspaceId));
      const workspaceGoal = await getData(context, workspaceScoped("/api/planning/objective", workspaceId));
      assert.equal(beforeSave.version, 1);
      const patchBody = {
        expectedVersion: beforeSave.version,
        audienceId: selectedAudience.id,
        objectiveText: beforeSave.objectiveText ?? workspaceGoal?.text ?? null,
        angleIds,
        accountRefs: [],
        channel: beforeSave.channel,
        format: beforeSave.format,
        pace: beforeSave.pace,
        spokenCaptions: beforeSave.spokenCaptions,
        currentStep: 2,
      };
      const patchResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "PATCH" && new URL(response.url()).pathname === campaignPath,
      { timeout: CALL_TIMEOUT_MS });
      await page.getByRole("button", { name: "Save and continue", exact: true }).click();
      const patchResponse = await responseFrom(patchResponsePromise);
      assert.equal(patchResponse.status(), 200, `Campaign step-1 save returned ${patchResponse.status()}`);
      assert.deepEqual(await patchResponse.request().postDataJSON(), patchBody);
      const patchEnvelope = await patchResponse.json();
      assert.equal(patchEnvelope?.data?.id, campaignId);
      assert.equal(patchEnvelope?.data?.version, 2);
      assert.equal(patchEnvelope?.data?.currentStep, 2);
      assert.equal(patchEnvelope?.data?.audienceId, selectedAudience.id);
      await page.getByRole("heading", { name: "Where should this campaign run?", exact: true }).waitFor({ state: "visible" });
      const saved = await getData(context, workspaceScoped(campaignPath, workspaceId));
      const assertSavedStep = (campaign) => {
        assert.equal(campaign.id, campaignId);
        assert.equal(campaign.state, "draft");
        assert.equal(campaign.version, 2);
        assert.equal(campaign.currentStep, 2);
        assert.equal(campaign.audienceId, selectedAudience.id);
        assert.deepEqual(campaign.audienceSnapshot, { label: selectedAudience.label, version: selectedAudience.version });
        assert.deepEqual(campaign.angleIds, angleIds);
      };
      assertSavedStep(saved);
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Where should this campaign run?", exact: true }).waitFor({ state: "visible" });
      assert.equal(new URL(page.url()).pathname, `/strategy/campaign/${campaignId}`);
      assertSavedStep(await getData(context, workspaceScoped(campaignPath, workspaceId)));

      const allowedWrites = [
        { method: "POST", path: "/api/planning/campaigns" },
        ...names.map(() => ({ method: "POST", path: "/api/planning/angles" })),
        { method: "PATCH", path: campaignPath },
      ];
      const businessWrites = writes.filter((write) => write.path !== "/api/identity/bootstrap");
      assert.deepEqual(businessWrites, allowedWrites, "First-step UI performed an unexpected campaign or angle write.");
      const bootstrapWrites = writes.filter((write) => write.method === "POST" && write.path === "/api/identity/bootstrap");
      assert.ok(bootstrapWrites.length <= 1, "First-step UI performed more than one identity bootstrap.");
      assert.equal(identityBootstrapStatuses.length, bootstrapWrites.length, "Observed identity bootstrap request/response counts differ.");
      assert.ok(identityBootstrapStatuses.every((status) => status === 200), "The allowed identity bootstrap did not return 200.");
      assert.deepEqual(writes.filter((write) => write.path === "/api/identity/bootstrap" && write.method !== "POST"), [], "Identity bootstrap used an unexpected method.");

      item.rowFamilies.push("planning_campaigns", "planning_angles", "planning_campaign_angles");
      item.ids.push({ family: "planning_campaigns", id: campaignId }, ...uiAngles.map((angle) => ({ family: "planning_angles", id: angle.id })));
      item.capabilities = [
        { name: "manual angle create and list", status: "pass", angleCount: uiAngles.length },
        { name: "save and reload first campaign step", status: "pass", campaignId, currentStep: 2, selectedAngleCount: angleIds.length },
      ];
      item.notes.push(`The first campaign step saved five fresh manual angles and reloaded at Where should this campaign run?. One identity bootstrap POST returned ${identityBootstrapStatuses.length ? identityBootstrapStatuses[0] : "none"}. Older angle pages are not exposed in the current wizard; the API pagination remains a native fixture assertion. Account, provider, review and later-step actions were not activated.`);
    },
  });
}

async function intelligenceCompetitor(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Intelligence Radar competitor create and readback",
    action: async ({ page, context, item }) => {
      item.minimumUiWrites = 1;
      await page.goto(`${BASE_URL}/radar`, { waitUntil: "domcontentloaded" });
      await waitForHeading(page, "Radar");
      await page.getByRole("button", { name: "Add competitor", exact: true }).click();
      const competitorsDrawer = page.getByRole("dialog", { name: "Your competitors", exact: true });
      await competitorsDrawer.waitFor({ state: "visible" });
      const competitorHeading = competitorsDrawer.getByRole("heading", { name: /^Competitors(?:\s+\d+)?$/ });
      const competitorHeader = competitorHeading.locator("xpath=..");
      await competitorHeader.getByRole("button", { name: "Add", exact: true }).click();
      const addCompetitorDialog = page.getByRole("dialog", { name: "Add a competitor", exact: true });
      await addCompetitorDialog.waitFor({ state: "visible" });
      const name = `P1 competitor ${suffix}`;
      await addCompetitorDialog.getByRole("textbox", { name: "Name", exact: true }).fill(name);
      const website = `p1-${suffix}.example.test`;
      const normalizedWebsite = `https://${website}`;
      await addCompetitorDialog.getByRole("textbox", { name: "Website", exact: true }).fill(website);
      const competitorSaveResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === `/api/intelligence/workspaces/${encodeURIComponent(workspaceId)}/competitors`,
      { timeout: CALL_TIMEOUT_MS });
      await addCompetitorDialog.getByRole("button", { name: "Add competitor", exact: true }).click();
      const competitorResponse = await responseFrom(competitorSaveResponsePromise);
      assert.equal(competitorResponse.status(), 201, `Competitor create returned ${competitorResponse.status()}`);
      assert.deepEqual(await competitorResponse.request().postDataJSON(), { name, website, metaPageId: null });
      const competitorEnvelope = await competitorResponse.json();
      const competitorResponseId = asId(competitorEnvelope?.data?.id, "created competitor");
      assert.equal(competitorEnvelope.data.name, name, "Competitor create response name did not match the submitted name");
      assert.equal(competitorEnvelope.data.website, normalizedWebsite, "Competitor create response website did not match the normalized website");
      const rows = arrayFrom(await getData(context, `/api/intelligence/workspaces/${encodeURIComponent(workspaceId)}/competitors`), "items");
      const row = rows.find((candidate) => candidate.name === name);
      assert.ok(row, "Competitor was not present in server readback");
      assert.equal(row.id, competitorResponseId, "Competitor readback did not match the create response ID");
      assert.equal(row.name, name, "Competitor readback name did not match the submitted name");
      assert.equal(row.website, normalizedWebsite, "Competitor readback website did not match the normalized website");
      item.rowFamilies.push("intelligence_competitors");
      item.ids.push({ family: "intelligence_competitors", id: asId(row.id, "competitor") });
      await addCompetitorDialog.waitFor({ state: "hidden" });
      const createdCompetitorRow = competitorsDrawer.locator("button.competitor-row")
        .filter({ has: page.getByText(name, { exact: true }) });
      await createdCompetitorRow.waitFor({ state: "visible" });
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForHeading(page, "Radar");
      await page.getByRole("button", { name: "Your competitors", exact: true }).click();
      const reloadedCompetitorsDrawer = page.getByRole("dialog", { name: "Your competitors", exact: true });
      await reloadedCompetitorsDrawer.waitFor({ state: "visible" });
      const reloadedCompetitorRow = reloadedCompetitorsDrawer.locator("button.competitor-row")
        .filter({ has: page.getByText(name, { exact: true }) });
      await reloadedCompetitorRow.waitFor({ state: "visible" });
      const reloadedRows = arrayFrom(await getData(context, `/api/intelligence/workspaces/${encodeURIComponent(workspaceId)}/competitors`), "items");
      const reloadedRow = reloadedRows.find((candidate) => candidate.id === row.id);
      assert.ok(reloadedRow, "Competitor was not present in the server readback after UI reload");
      assert.equal(reloadedRow.name, name, "Competitor name did not survive UI reload");
      assert.equal(reloadedRow.website, normalizedWebsite, "Competitor website did not survive UI reload");
      await reloadedCompetitorsDrawer.getByRole("button", { name: "Close", exact: true }).click();
      await reloadedCompetitorsDrawer.waitFor({ state: "hidden" });
    },
  });
}

async function advertisingOfflineDraft(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Advertising offline campaign, ad set, budget validation, and ad draft capability",
    action: async ({ page, context, item }) => {
      item.minimumUiWrites = 3;
      await page.goto(`${BASE_URL}/settings/integrations/ad-account`, { waitUntil: "domcontentloaded" });
      await waitForHeading(page, "Integrations");
      await waitForHeading(page, "Paid advertising");
      const campaignName = `P1 offline campaign ${suffix}`;
      await page.getByRole("textbox", { name: "New campaign draft", exact: true }).fill(campaignName);
      const createResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === `/api/advertising/${encodeURIComponent(workspaceId)}/campaigns`,
      { timeout: CALL_TIMEOUT_MS });
      await page.getByRole("button", { name: "Create offline draft", exact: true }).click();
      const createResponse = await responseFrom(createResponsePromise);
      assert.equal(createResponse.status(), 200, `Offline campaign create returned ${createResponse.status()}`);
      assert.deepEqual(await createResponse.request().postDataJSON(), { name: campaignName });
      const createEnvelope = await createResponse.json();
      const createdCampaignId = asId(createEnvelope?.data?.id, "created advertising campaign");
      const campaignRows = arrayFrom(await getData(context, `/api/advertising/${encodeURIComponent(workspaceId)}/campaigns`), "items");
      const campaign = campaignRows.find((row) => row.name === campaignName);
      assert.ok(campaign, "Offline campaign was not present in server readback");
      assert.equal(campaign.id, createdCampaignId, "Campaign readback did not match the create response ID");
      await page.getByRole("listitem").filter({ hasText: campaignName }).waitFor({ state: "visible" });
      item.rowFamilies.push("advertising_campaigns");
      item.ids.push({ family: "advertising_campaigns", id: asId(campaign.id, "advertising campaign") });

      const openCampaign = async () => {
        await page.reload({ waitUntil: "domcontentloaded" });
        await waitForHeading(page, "Integrations");
        await page.getByRole("heading", { name: "Paid advertising", exact: true }).waitFor({ state: "visible" });
        await page.getByLabel("Open campaign draft", { exact: true }).selectOption(campaign.id);
        await page.getByRole("heading", { name: "Draft details", exact: true }).waitFor({ state: "visible" });
      };
      await openCampaign();
      const editedName = `${campaignName} edited`;
      await page.getByLabel("Campaign name", { exact: true }).fill(editedName);
      const detailPath = `/api/advertising/${encodeURIComponent(workspaceId)}/campaigns/${encodeURIComponent(campaign.id)}`;
      const saveNameResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "PUT" && new URL(response.url()).pathname === detailPath,
      { timeout: CALL_TIMEOUT_MS });
      await page.getByRole("button", { name: "Save name", exact: true }).click();
      const saveNameResponse = await responseFrom(saveNameResponsePromise);
      assert.equal(saveNameResponse.status(), 200, `Campaign name save returned ${saveNameResponse.status()}`);
      const saveNameBody = await saveNameResponse.request().postDataJSON();
      assert.equal(saveNameBody.campaign?.name, editedName);
      let detail = await getData(context, detailPath);
      assert.equal(detail.name, editedName);
      await openCampaign();
      assert.equal(await page.getByLabel("Campaign name", { exact: true }).inputValue(), editedName, "Campaign name did not survive reload");

      const adSetName = `P1 ad set ${suffix}`;
      await page.getByLabel("New ad set", { exact: true }).fill(adSetName);
      await page.getByLabel("Country code", { exact: true }).fill("US");
      const adSetPath = `${detailPath}/ad-sets`;
      const addAdSetResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "POST" && new URL(response.url()).pathname === adSetPath,
      { timeout: CALL_TIMEOUT_MS });
      await page.getByRole("button", { name: "Add ad set", exact: true }).click();
      const addAdSetResponse = await responseFrom(addAdSetResponsePromise);
      assert.equal(addAdSetResponse.status(), 200, `Ad set create returned ${addAdSetResponse.status()}`);
      const addAdSetBody = await addAdSetResponse.request().postDataJSON();
      assert.equal(addAdSetBody.adSet?.name, adSetName);
      assert.deepEqual(addAdSetBody.adSet?.targeting?.geo_locations?.countries, ["US"]);
      const addAdSetEnvelope = await addAdSetResponse.json();
      const createdAdSetId = asId(addAdSetEnvelope?.data?.id, "created ad set");
      detail = await getData(context, detailPath);
      const adSet = detail.adSets.find((row) => row.name === adSetName);
      assert.ok(adSet, "Ad set was not present in server readback");
      assert.equal(adSet.id, createdAdSetId, "Ad set readback did not match the create response ID");
      item.rowFamilies.push("advertising_ad_sets");
      item.ids.push({ family: "advertising_ad_sets", id: asId(adSet.id, "ad set") });
      await openCampaign();
      await page.getByRole("heading", { name: new RegExp(`^${adSetName}`) }).waitFor({ state: "visible" });

      await page.getByLabel("Budget amount", { exact: true }).fill("-1");
      item.expectedApiFailures = [...(item.expectedApiFailures ?? []), {
        method: "PUT",
        path: new URL(detailPath, ORIGIN).pathname,
        status: 400,
        errorCode: "VALIDATION_ERROR",
      }];
      const invalidBudgetResponse = prearmResponse(page, (response) => {
        const url = new URL(response.url());
        return response.request().method() === "PUT" && url.pathname === detailPath && response.status() === 400;
      }, { timeout: CALL_TIMEOUT_MS });
      await page.getByRole("button", { name: "Save budget and schedule", exact: true }).click();
      const validationResponse = await responseFrom(invalidBudgetResponse);
      assert.equal(validationResponse.status(), 400, "Invalid budget did not receive the source-defined validation response");
      detail = await getData(context, detailPath);
      assert.equal(detail.amountMinor, null, "Invalid budget changed the server draft");
      item.notes.push("invalid budget input was rejected and readback remained unchanged");
      await openCampaign();

      const imagesResponse = await api(context, `/api/advertising/${encodeURIComponent(workspaceId)}/creative-assets`);
      if (imagesResponse.status === 503 && imagesResponse.errorCode === "PROVIDER_UNAVAILABLE") {
        item.expectedApiFailures = [...(item.expectedApiFailures ?? []), {
          method: "GET",
          path: `/api/advertising/${encodeURIComponent(workspaceId)}/creative-assets`,
          status: 503,
          errorCode: "PROVIDER_UNAVAILABLE",
        }];
      } else {
        assert.equal(imagesResponse.status, 200, `Creative asset read returned ${imagesResponse.status}`);
      }
      const images = imagesResponse.data;
      if (imagesResponse.status === 200 && Array.isArray(images) && images.length > 0) {
        const asset = images[0];
        await page.getByLabel("New ad", { exact: true }).fill(`P1 ad ${suffix}`);
        await page.getByLabel("Ready image", { exact: true }).selectOption(asset.id);
        const adSetSelect = page.getByLabel("Ad set", { exact: true });
        await adSetSelect.selectOption(adSet.id);
        const selectedAdSetId = await adSetSelect.inputValue();
        const adPath = `${detailPath}/ad-sets/${encodeURIComponent(selectedAdSetId)}/ads`;
        const addAdResponsePromise = prearmResponse(page, (response) =>
          response.request().method() === "POST" && new URL(response.url()).pathname === adPath,
          { timeout: CALL_TIMEOUT_MS });
        await page.getByRole("button", { name: "Save ad draft", exact: true }).click();
        const addAdResponse = await responseFrom(addAdResponsePromise);
        assert.equal(addAdResponse.status(), 200, `Ad draft create returned ${addAdResponse.status()}`);
        const addAdBody = await addAdResponse.request().postDataJSON();
        assert.equal(addAdBody.ad?.name, `P1 ad ${suffix}`);
        assert.equal(addAdBody.ad?.creativeReference, asset.id);
        const addAdEnvelope = await addAdResponse.json();
        const createdAdId = asId(addAdEnvelope?.data?.id, "created ad draft");
        detail = await getData(context, detailPath);
        const ad = detail.adSets.flatMap((set) => set.ads).find((row) => row.name === `P1 ad ${suffix}`);
        assert.ok(ad, "Ad draft was not present in server readback");
        assert.equal(ad.id, createdAdId, "Ad readback did not match the create response ID");
        item.rowFamilies.push("advertising_ads");
        item.ids.push({ family: "advertising_ads", id: asId(ad.id, "ad draft") });
        await openCampaign();
        const adArchivePath = `${detailPath}/ad-sets/${encodeURIComponent(adSet.id)}/ads/${encodeURIComponent(ad.id)}`;
        const archiveAdBody = { expectedRevision: detail.revision };
        const archiveAdResponsePromise = prearmResponse(page, (response) =>
          response.request().method() === "DELETE" && new URL(response.url()).pathname === adArchivePath,
        { timeout: CALL_TIMEOUT_MS });
        page.once("dialog", (dialog) => void dialog.accept());
        await page.locator("li").filter({ hasText: `P1 ad ${suffix}` }).getByRole("button", { name: "Archive", exact: true }).click();
        const archiveAdResponse = await responseFrom(archiveAdResponsePromise);
        assert.equal(archiveAdResponse.status(), 200, `Ad archive returned ${archiveAdResponse.status()}`);
        assert.deepEqual(await archiveAdResponse.request().postDataJSON(), archiveAdBody);
        detail = await getData(context, detailPath);
        const archivedAd = detail.adSets.flatMap((set) => set.ads).find((row) => row.id === ad.id);
        assert.ok(archivedAd?.archivedAt, "Archived ad state was not present in server readback");
        await openCampaign();
        await page.locator("li").filter({ hasText: `P1 ad ${suffix} · archived` }).waitFor({ state: "visible" });
      } else {
        item.notes.push("ad draft creation unsupported: no ready Creative image was available; provider activation remains disabled");
        item.capabilities = [{ name: "ad draft create", status: "unsupported", reason: imagesResponse.status === 503 ? "creative_assets_unavailable" : "no_ready_creative_image" }];
        item.terminalStatus = "unsupported";
      }

      page.once("dialog", (dialog) => void dialog.accept());
      const setSection = page.getByRole("heading", { name: new RegExp(`P1 ad set ${suffix}`) });
      const archiveSetPath = `${detailPath}/ad-sets/${encodeURIComponent(adSet.id)}`;
      const archiveSetResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "DELETE" && new URL(response.url()).pathname === archiveSetPath,
      { timeout: CALL_TIMEOUT_MS });
      await setSection.locator("xpath=following-sibling::button[1]").click();
      const archiveSetResponse = await responseFrom(archiveSetResponsePromise);
      assert.equal(archiveSetResponse.status(), 200, `Ad set archive returned ${archiveSetResponse.status()}`);
      assert.deepEqual(await archiveSetResponse.request().postDataJSON(), { expectedRevision: detail.revision });
      detail = await getData(context, detailPath);
      assert.ok(detail.adSets.find((row) => row.id === adSet.id)?.archivedAt, "Archived ad set state was not persisted");
      await openCampaign();
      await page.getByRole("heading", { name: new RegExp(`${adSetName}.*archived`) }).waitFor({ state: "visible" });
      await page.reload({ waitUntil: "domcontentloaded" });
      await waitForHeading(page, "Integrations");
      await waitForHeading(page, "Paid advertising");
      const editedCampaignListItem = page.getByRole("listitem").filter({
        has: page.locator("strong").getByText(editedName, { exact: true }),
      });
      await editedCampaignListItem.waitFor({ state: "visible" });
      assert.equal(await editedCampaignListItem.count(), 1, "Edited campaign was not uniquely visible in the campaign list");
      const editedCampaignListText = editedCampaignListItem.getByText(editedName, { exact: true });
      await editedCampaignListText.waitFor({ state: "visible" });
      assert.equal(await editedCampaignListText.count(), 1, "Edited campaign name was not uniquely visible in its list item");
      item.rowFamilies.push("advertising_campaigns");
      item.notes.push("the settings UI has no ad edit control in this revision");
    },
  });
}

async function publishingRequestAndReads(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Publishing platform request, connections, and draft reads",
    action: async ({ page, context, item }) => {
      item.minimumUiWrites = 1;
      await page.goto(`${BASE_URL}/settings/integrations`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Where Relay posts", exact: true }).waitFor({ state: "visible" });
      const requestPath = `/api/publishing/workspaces/${encodeURIComponent(workspaceId)}/requests`;
      const responsePromise = prearmResponse(page, (response) => response.request().method() === "POST" && new URL(response.url()).pathname === requestPath, { timeout: 8_000 });
      await page.getByRole("button", { name: "Request a platform", exact: true }).click();
      const requestForm = page.locator("form.section-space");
      await requestForm.waitFor({ state: "visible" });
      await requestForm.locator("select").selectOption("other");
      await requestForm.locator("textarea").fill(`P1 platform support request ${suffix}`);
      await page.getByRole("button", { name: "Save request", exact: true }).click();
      const response = await responseFrom(responsePromise);
      assert.ok(response.status() >= 200 && response.status() < 300, `Platform request returned ${response.status()}`);
      let envelope;
      try { envelope = await response.json(); } catch { envelope = null; }
      const requestId = envelope?.data?.id ?? envelope?.data?.request?.id;
      if (requestId) item.ids.push({ family: "publishing_platform_requests", id: asId(requestId, "platform request") });
      item.rowFamilies.push("publishing_platform_requests");
      await page.getByText("Platform request saved.", { exact: true }).waitFor({ state: "visible" });
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("button", { name: "Request a platform", exact: true }).waitFor({ state: "visible" });
      item.notes.push("platform requests are POST-only in this source; Root must verify the emitted request ID in the database");

      const accounts = await getData(context, `/api/publishing/workspaces/${encodeURIComponent(workspaceId)}/accounts`);
      item.rowFamilies.push("publishing_accounts");
      for (const row of arrayFrom(accounts, "items")) item.ids.push({ family: "publishing_accounts", id: asId(row.id, "publishing account") });
      await page.goto(`${BASE_URL}/strategy/calendar`, { waitUntil: "domcontentloaded" });
      await page.locator(".calendar-toolbar h2").waitFor({ state: "visible" });
      const drafts = await getData(context, `/api/publishing/workspaces/${encodeURIComponent(workspaceId)}/drafts`);
      item.rowFamilies.push("publishing_drafts");
      for (const draft of arrayFrom(drafts, "items")) item.ids.push({ family: "publishing_drafts", id: asId(draft.id, "publishing draft") });
      item.notes.push("Strategy calendar currently reads the Publishing draft list; it is not evidence of a real scheduled calendar");
    },
  });
}

async function performanceReadFilters(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Performance scoped analytics and filters (read-only)",
    action: async ({ page, context, item }) => {
      const entitlementMessage = "Analytics requires an eligible plan";
      const performanceBase = `/api/workspaces/${encodeURIComponent(workspaceId)}/performance`;
      const deniedPaths = ["analytics", "conversions", "learnings", "decisions"].map((resource) => `${performanceBase}/${resource}`);
      item.expectedApiFailures = deniedPaths.map((path) => ({
        method: "GET", path, status: 402, errorCode: "FORBIDDEN", errorMessage: entitlementMessage,
      }));
      const browserAnalyticsResponsePromise = prearmResponse(page, (response) =>
        response.request().method() === "GET" && new URL(response.url()).pathname === `${performanceBase}/analytics`,
      { timeout: CALL_TIMEOUT_MS });
      await page.goto(`${BASE_URL}/analytics`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Observed performance", exact: true }).waitFor({ state: "visible" });
      const defaultRangeTo = new Date();
      defaultRangeTo.setUTCHours(0, 0, 0, 0);
      defaultRangeTo.setUTCDate(defaultRangeTo.getUTCDate() + 1);
      const defaultRangeFrom = new Date(defaultRangeTo);
      defaultRangeFrom.setUTCDate(defaultRangeFrom.getUTCDate() - 28);
      const defaultQuery = new URLSearchParams({ from: defaultRangeFrom.toISOString(), to: defaultRangeTo.toISOString() });
      const defaultSummary = await api(context, `${performanceBase}/analytics?${defaultQuery}`);
      const browserAnalyticsResponse = await responseFrom(browserAnalyticsResponsePromise);
      assert.equal(browserAnalyticsResponse.status(), defaultSummary.status, "Dashboard analytics response disagreed with the same-workspace readback");
      if (defaultSummary.status === 402 && defaultSummary.errorCode === "FORBIDDEN" && defaultSummary.errorMessage === entitlementMessage) {
        assert.equal(browserAnalyticsResponse.status(), 402, "Dashboard did not surface the actual billing denial response");
        const browserEnvelope = await browserAnalyticsResponse.json();
        assert.equal(browserEnvelope?.error?.code, "FORBIDDEN");
        assert.equal(browserEnvelope?.error?.message, entitlementMessage);
        item.terminalStatus = "blocked";
        item.reason = "billing_entitlement_denied";
        item.capabilities = [{ name: "performance analytics", status: "blocked", reason: "billing_entitlement_denied" }];
        item.notes.push("Dashboard and same-workspace reads returned the exact 402/FORBIDDEN eligible-plan denial; no analytics data was reported as read successfully.");
        return;
      }
      assert.equal(defaultSummary.status, 200, `Default analytics read returned ${defaultSummary.status}`);
      const initialSources = defaultSummary.data?.sources ?? [];
      item.metrics = { defaultSourceCount: Array.isArray(initialSources) ? initialSources.length : 0 };
      await page.getByText(/Range .* · .* ·/).waitFor({ state: "visible", timeout: CALL_TIMEOUT_MS });
      const range = page.getByLabel("Range", { exact: false });
      const platform = page.getByLabel("Platform", { exact: false });
      await range.selectOption("7");
      const summaryResponse = prearmResponse(page, (response) => {
        const url = new URL(response.url());
        return response.request().method() === "GET" && url.pathname === `/api/workspaces/${workspaceId}/performance/analytics` && url.searchParams.get("platform") === "meta";
      }, { timeout: CALL_TIMEOUT_MS });
      await platform.selectOption("meta");
      await page.getByRole("button", { name: "Refresh", exact: true }).waitFor({ state: "visible" });
      const summaryHttp = await responseFrom(summaryResponse);
      assert.equal(summaryHttp.status(), 200, `Filtered analytics read returned ${summaryHttp.status()}`);
      const summaryEnvelope = await summaryHttp.json();
      const summary = { status: summaryHttp.status(), data: summaryEnvelope?.data };
      item.metrics.scopedSourceCount = Array.isArray(summary.data?.sources) ? summary.data.sources.length : 0;
      const query = new URL(summaryHttp.url()).searchParams;
      query.delete("platform");
      await page.getByText(/Range .* · .* ·/).waitFor({ state: "visible", timeout: 8_000 }).catch(() => {});
      item.rowFamilies.push("performance_analytics");
      for (const source of summary.data?.sources ?? []) if (source.id) item.ids.push({ family: "performance_sources", id: source.id });
      const conversions = await api(context, `/api/workspaces/${encodeURIComponent(workspaceId)}/performance/conversions?${query.toString()}`);
      assert.equal(conversions.status, 200, `Conversion read returned ${conversions.status}`);
      item.rowFamilies.push("performance_conversions");
      for (const row of arrayFrom(conversions.data, "items")) if (row.source_event_id) item.ids.push({ family: "performance_conversions", id: row.source_event_id });
      const learning = await getData(context, `/api/workspaces/${encodeURIComponent(workspaceId)}/performance/learnings`);
      item.rowFamilies.push("performance_learnings");
      for (const row of arrayFrom(learning, "items")) item.ids.push({ family: "performance_learnings", id: asId(row.id, "learning") });
      const decisions = await getData(context, `/api/workspaces/${encodeURIComponent(workspaceId)}/performance/decisions`);
      item.rowFamilies.push("performance_decisions");
      for (const row of arrayFrom(decisions, "items")) item.ids.push({ family: "performance_decisions", id: asId(row.id, "decision") });
      item.notes.push("verified dashboard's default all-platform range and the selected 7-day Meta range");
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Observed performance", exact: true }).waitFor({ state: "visible" });
      item.notes.push("read-only: no sync, acquisition, learning refresh, or proposal mutation was triggered");
    },
  });
}

async function provisioningReadOnly(browser, workspaceId, report) {
  return runFlow({
    browser, workspaceId, report, name: "Provisioning orders, accounts, and provider availability (read-only)",
    action: async ({ page, context, item }) => {
      await page.goto(`${BASE_URL}/settings/warmed-accounts`, { waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Warmed accounts", exact: true }).waitFor({ state: "visible" });
      const base = `/api/provisioning/${encodeURIComponent(workspaceId)}`;
      const [orders, accounts, offers] = await Promise.all([
        api(context, `${base}/orders`), api(context, `${base}/accounts`), api(context, `${base}/offers?platform=tiktok`),
      ]);
      assert.equal(orders.status, 200, `Orders read returned ${orders.status}`);
      assert.equal(accounts.status, 200, `Accounts read returned ${accounts.status}`);
      item.rowFamilies.push("provisioning_orders", "provisioning_assignments", "provisioning_offers");
      for (const row of arrayFrom(orders.data, "items")) item.ids.push({ family: "provisioning_orders", id: asId(row.id, "order") });
      for (const row of arrayFrom(accounts.data, "items")) item.ids.push({ family: "provisioning_assignments", id: asId(row.id, "assignment") });
      if (offers.status !== 200) {
        assert.equal(offers.status, 503, `Offers read returned ${offers.status}`);
        assert.equal(offers.errorCode, "PROVIDER_UNAVAILABLE", "Only the explicit provider-unavailable response is an unsupported offer state");
        item.expectedApiFailures = [...(item.expectedApiFailures ?? []), {
          method: "GET",
          path: `${base}/offers`,
          status: 503,
          errorCode: "PROVIDER_UNAVAILABLE",
        }];
        item.notes.push(`offers are unavailable (HTTP ${offers.status}; ${offers.errorCode ?? "no error code"}); no order or purchase was attempted`);
        item.capabilities = [{ name: "provider offers", status: "unsupported", reason: "provider_unavailable" }];
        item.terminalStatus = "unsupported";
        await page.getByText(/Supplier catalogue is unavailable/).waitFor({ state: "visible" });
      } else {
        for (const row of arrayFrom(offers.data, "items")) item.ids.push({ family: "provisioning_offers", id: asId(row.id, "offer") });
        await page.getByText(/No verified offers were returned|Offers show factual supplier attributes/).waitFor({ state: "visible" });
      }
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.getByRole("heading", { name: "Warmed accounts", exact: true }).waitFor({ state: "visible" });
    },
  });
}

function writeReport(directory, report) {
  for (const flow of report.flows) {
    flow.rowFamilies = [...new Set(flow.rowFamilies)];
    flow.ids = [...new Map(flow.ids.map((entry) => [`${entry.family}:${entry.id}`, entry])).values()];
    delete flow.terminalStatus;
  }
  const file = path.join(directory, `p1-user-flows-${runId}.json`);
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8" });
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return file;
}

async function main() {
  const outputDirectory = requiredOutputDirectory();
  const requireFromPlaywright = createRequire(PLAYWRIGHT_PACKAGE);
  const { chromium } = requireFromPlaywright("playwright");
  const requestedScope = process.env.USER_FLOWS_E2E_SCOPE ?? "all";
  const report = {
    schema: "slowlane-user-flows-p1-e2e/v1",
    runId,
    baseUrl: BASE_URL,
    startedAt: new Date(startedAt).toISOString(),
    endedAt: null,
    elapsedMs: null,
    scope: requestedScope,
    identity: { status: "pending", actorId: null, workspaceId: null, workspaceRole: null },
    flows: [],
    coverageLimits: [
      "Billing and live-auth journeys are excluded.",
      "Intelligence audiences have an API/client editor component but no reachable app route in this revision; no browser route is fabricated.",
      "Planning angle create is reachable, but this UI exposes no angle edit/archive control in this revision.",
      "Platform requests have no GET route in this revision; the actual POST response ID is emitted for Root database verification.",
      "Provider-backed publishing, performance acquisition, and provisioning purchases are never initiated.",
    ],
  };
  const journeyDefinitions = [
    { scope: "goals", name: "Planning workspace goal save and readback", run: (browser, workspaceId, report) => planningGoal(browser, workspaceId, report) },
    { scope: "preferences", name: "Planning saved post preferences", run: (browser, workspaceId, report) => planningPreferences(browser, workspaceId, report) },
    { scope: "audiences", name: "Planning audience create and server readback", run: (browser, workspaceId, report) => planningAudience(browser, workspaceId, report) },
    { scope: "campaign", name: "Planning manual campaign and angle draft", run: (browser, workspaceId, report) => planningCampaign(browser, workspaceId, report) },
    { scope: "campaign-start", name: "Planning campaign start from an existing active audience", run: (browser, workspaceId, report) => planningCampaignStart(browser, workspaceId, report) },
    { scope: "campaign-angles", name: "Planning manual angles and first campaign step", run: (browser, workspaceId, report) => planningCampaignAnglesFirstStep(browser, workspaceId, report) },
    { scope: "intelligence", name: "Intelligence Radar competitor create and readback", run: (browser, workspaceId, report) => intelligenceCompetitor(browser, workspaceId, report) },
    { scope: "advertising", name: "Advertising offline campaign, ad set, budget validation, and ad draft capability", run: (browser, workspaceId, report) => advertisingOfflineDraft(browser, workspaceId, report) },
    { scope: "publishing", name: "Publishing platform request, connections, and draft reads", run: (browser, workspaceId, report) => publishingRequestAndReads(browser, workspaceId, report) },
    { scope: "performance", name: "Performance scoped analytics and filters (read-only)", run: (browser, workspaceId, report) => performanceReadFilters(browser, workspaceId, report) },
    { scope: "provisioning", name: "Provisioning orders, accounts, and provider availability (read-only)", run: (browser, workspaceId, report) => provisioningReadOnly(browser, workspaceId, report) },
  ];
  const selectedJourneyDefinitions = journeyDefinitions.filter((journey) =>
    !["campaign-start", "campaign-angles"].includes(journey.scope) || requestedScope === journey.scope,
  );
  if (!FLOW_SCOPES.has(requestedScope)) {
    report.status = "failed";
    report.scopeError = "USER_FLOWS_E2E_SCOPE is outside the closed supported scope list";
    report.endedAt = new Date().toISOString();
    report.elapsedMs = Date.now() - startedAt;
    const reportPath = writeReport(outputDirectory, report);
    process.stdout.write(`${JSON.stringify({ report: reportPath, counts: {}, identity: "not_checked", status: report.status, elapsedMs: report.elapsedMs })}\n`);
    process.exitCode = 1;
    return;
  }
  const browser = await chromium.launch({
    executablePath: CHROMIUM,
    headless: true,
    timeout: 15_000,
    env: browserEnv(),
    args: [
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-default-apps",
      "--disable-sync",
      "--no-first-run",
      "--no-default-browser-check",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
  });
  try {
    const identityContext = await browser.newContext({ serviceWorkers: "block" });
    await identityContext.addCookies([{ name: "sl_user_flows_subject", value: "owner", url: BASE_URL, sameSite: "Lax" }]);
    await installLocalOnlyRouting(identityContext);
    const identityPage = await identityContext.newPage();
    await identityPage.goto(`${BASE_URL}/home`, { waitUntil: "domcontentloaded", timeout: 12_000 });
    const me = await api(identityContext, "/api/identity/me");
    const workspaces = await api(identityContext, "/api/identity/workspaces?limit=100");
    report.identityApiReads = [
      { method: "GET", path: "/api/identity/me", status: me.status, errorCode: me.errorCode ?? null },
      { method: "GET", path: "/api/identity/workspaces", status: workspaces.status, errorCode: workspaces.errorCode ?? null },
    ];
    if (me.status !== 200 || workspaces.status !== 200) {
      report.identity = { status: "blocked", reason: "owner_identity_not_ready" };
      report.flows.push(...selectedJourneyDefinitions.map((journey) => ({
        ...record(journey.name),
        status: scopeIncludes(requestedScope, journey.scope) ? "blocked" : "not_run",
        reason: scopeIncludes(requestedScope, journey.scope) ? "owner_identity_not_ready" : "scope_filter_excluded",
      })));
    } else {
      const actor = me.data?.actor;
      const workspaceRows = arrayFrom(workspaces.data, "items");
      const workspaceId = me.data?.selectedWorkspaceId ?? workspaceRows[0]?.id;
      const chosenWorkspace = workspaceRows.find((row) => row.id === workspaceId);
      if (!actor?.id || !workspaceId || !chosenWorkspace) {
        report.identity = { status: "blocked", reason: "active_owner_workspace_missing" };
        report.flows.push({ ...record("all user journeys"), status: "blocked", reason: "active_owner_workspace_missing" });
      } else {
        assert.match(workspaceId, /^[0-9a-f-]{36}$/i, "Workspace ID was not a UUID");
        let ownerUiReady = true;
        try {
          await identityPage.waitForFunction((name) => {
            const selector = document.querySelector(".workspace-select");
            const main = document.querySelector(".main-panel")?.textContent ?? "";
            return Boolean(selector?.textContent?.includes(name)) && !/Sign in to continue|Workspace identity could not be loaded/.test(main);
          }, chosenWorkspace.name, { timeout: 8_000 });
        } catch {
          ownerUiReady = false;
          report.identity = { status: "blocked", reason: "owner_ui_identity_not_ready", actorId: actor.id, workspaceId, workspaceRole: chosenWorkspace.role };
          report.flows.push({ ...record("all user journeys"), status: "blocked", reason: "owner_ui_identity_not_ready" });
        }
        if (ownerUiReady) {
          report.identity = {
            status: chosenWorkspace.role === "owner" ? "ready" : "blocked",
            actorId: actor.id,
            workspaceId,
            workspaceRole: chosenWorkspace.role,
          };
          if (chosenWorkspace.role !== "owner") {
            report.flows.push({ ...record("all user journeys"), status: "blocked", reason: "active_workspace_is_not_owner" });
          } else {
            for (const journey of selectedJourneyDefinitions) {
              if (!scopeIncludes(requestedScope, journey.scope)) {
                report.flows.push({ ...record(journey.name), status: "not_run", reason: "scope_filter_excluded", workspaceId });
                continue;
              }
              if (Date.now() - startedAt >= RUN_TIMEOUT_MS) {
                report.flows.push({ ...record(journey.name), status: "blocked", reason: "whole_run_deadline_reached", workspaceId });
                continue;
              }
              await journey.run(browser, workspaceId, report);
            }
            report.flows.push(requestedScope === "all" || requestedScope === "intelligence"
              ? { ...record("Intelligence audience editor"), status: "unsupported", reason: "no_reachable_app_route_in_reviewed_source", workspaceId }
              : { ...record("Intelligence audience editor"), status: "not_run", reason: "scope_filter_excluded", workspaceId });
          }
        }
      }
    }
    report.cleanup = {
      ...(report.cleanup ?? {}),
      identityContextClose: await boundedClose(identityContext, Math.min(1_000, RUN_TIMEOUT_MS - (Date.now() - startedAt))),
    };
  } finally {
    report.cleanup = {
      ...(report.cleanup ?? {}),
      browserClose: await boundedClose(browser, Math.min(2_000, RUN_TIMEOUT_MS - (Date.now() - startedAt))),
    };
    report.endedAt = new Date().toISOString();
    report.elapsedMs = Date.now() - startedAt;
  }
  const unacknowledgedShutdown = [report.cleanup?.identityContextClose, report.cleanup?.browserClose]
    .some((observation) => observation && !observation.acknowledged) || report.flows.some((flow) =>
      flow.cleanup && (!flow.cleanup.pageClose.acknowledged || !flow.cleanup.contextClose.acknowledged),
    );
  if (unacknowledgedShutdown) {
    report.status = "hold";
    report.holdReasons = ["identity context or browser close was not acknowledged within the bounded cleanup window"];
    for (const flow of report.flows) {
      if (flow.status === "pass") {
        flow.status = "hold";
        flow.reason = "overall_browser_cleanup_unacknowledged";
      }
    }
  } else if (report.identity.status === "ready") {
    report.status = "observed_unreviewed";
  } else {
    report.status = "blocked";
  }
  const reportPath = writeReport(outputDirectory, report);
  const counts = report.flows.reduce((all, flow) => {
    all[flow.status] = (all[flow.status] ?? 0) + 1;
    return all;
  }, {});
  process.stdout.write(`${JSON.stringify({ report: reportPath, counts, identity: report.identity.status, status: report.status, elapsedMs: report.elapsedMs })}\n`);
}

main().catch((error) => {
  process.stderr.write(`${JSON.stringify({ status: "harness_error", errorType: error?.name ?? "Error" })}\n`);
  process.exitCode = 1;
});
