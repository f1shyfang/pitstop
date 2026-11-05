#!/usr/bin/env node
import { execFileSync } from "node:child_process";
// Zero-workspace W01 proof. Real TEST widget/session only; never seeds app identity.
import { createHash, randomUUID } from "node:crypto";
import {
  chmod,
  mkdir,
  open,
  readFile,
  realpath,
  rename,
  rm,
} from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const localFailures = new WeakMap();
function localFailure(code) {
  const error = new Error(code);
  localFailures.set(error, code);
  return error;
}
export function safeErrorCode(error) {
  return localFailures.get(error) || "UNCLASSIFIED_FAILURE";
}
export function safeSdkFailure(error) {
  let status = null;
  try {
    const value = Object.getOwnPropertyDescriptor(error, "status")?.value;
    if (Number.isInteger(value) && value >= 100 && value <= 599) status = value;
  } catch {
    // Never invoke error getters or retain external strings.
  }
  const category =
    status === 429
      ? "http-rate-limited"
      : status >= 400 && status <= 499
        ? "http-client-error"
        : status >= 500 && status <= 599
          ? "http-server-error"
          : "unclassified";
  return { status, category };
}
export function resolvedSignedOut(input) {
  return (
    input?.loaded === true && input.userId === null && input.sessionId === null
  );
}
export function authCompletionState(input, userId) {
  if (!userId || input?.loaded !== true || input.userId !== userId) return null;
  if (input.status === "active" && input.task === null) return "active";
  if (input.status === "pending" && input.task === "choose-organization")
    return "organization-task";
  return null;
}
const AUTH_COMPLETION_STEPS = new Set([
  "completion-poll",
  "completion-read",
  "organization-create",
  "organization-reload-check",
  "organization-reload",
  "organization-reload-continuity",
  "organization-choice-visible",
  "organization-choice-click",
  "active-session-poll",
  "session-capture",
  "workspace-navigation",
  "workspace-heading",
]);
export async function authCompletionStep(run, step, persist, operation) {
  if (!AUTH_COMPLETION_STEPS.has(step))
    throw localFailure("AUTH_COMPLETION_STEP_INVALID");
  run.authCompletionStep = step;
  await persist();
  return operation();
}
export function safeAuthCompletionProbe(observation, count, value, origin) {
  let route = signupRouteCategory(value, origin);
  try {
    const url = new URL(value);
    if (url.origin === origin && url.pathname === "/settings/workspaces")
      route = "workspace-settings";
  } catch {
    /* Only the closed invalid route category is retained. */
  }
  return {
    state: "observed",
    loaded: observation?.loaded === true,
    sessionStatus: ["active", "pending"].includes(observation?.sessionStatus)
      ? observation.sessionStatus
      : observation?.sessionStatus == null
        ? "missing"
        : "other",
    currentTask:
      observation?.currentTask === "choose-organization"
        ? "choose-organization"
        : observation?.currentTask == null
          ? "none"
          : "other",
    subjectMatches: observation?.subjectMatches === true,
    organizationChoiceCount:
      count === null
        ? "not-recorded"
        : count === 0 || count === 1
          ? count
          : Number.isSafeInteger(count) && count > 1
            ? "multiple"
            : "unavailable",
    route,
  };
}
export async function readAuthCompletionProbe(
  page,
  actor,
  origin,
  observe = (promise) => promise,
  timeout = 2000,
  revocation = false,
) {
  let timer,
    expired = false;
  try {
    const pending = Promise.resolve().then(async () => {
      const observation = await page.evaluate(
        (expectedUserId) => ({
          userPresent: globalThis.Clerk?.user != null,
          sessionPresent: globalThis.Clerk?.session != null,
          loaded: globalThis.Clerk?.loaded === true,
          sessionStatus: ["active", "pending"].includes(
            globalThis.Clerk?.session?.status,
          )
            ? globalThis.Clerk.session.status
            : globalThis.Clerk?.session?.status == null
              ? null
              : "other",
          currentTask:
            globalThis.Clerk?.session?.currentTask?.key ===
            "choose-organization"
              ? "choose-organization"
              : globalThis.Clerk?.session?.currentTask?.key == null
                ? null
                : "other",
          subjectMatches:
            typeof expectedUserId === "string" &&
            globalThis.Clerk?.session?.user?.id === expectedUserId,
        }),
        actor.userId,
      );
      if (expired) return { state: "unavailable" };
      const count = actor.organizationName
        ? await page.getByText(actor.organizationName, { exact: true }).count()
        : null;
      if (expired) return { state: "unavailable" };
      const probe = safeAuthCompletionProbe(
        observation,
        count,
        page.url(),
        origin,
      );
      if (!revocation) return probe;
      const emailVisible = await page
        .getByRole("textbox", { name: /email address/i })
        .isVisible();
      if (expired) return { state: "unavailable" };
      const signInHeadingVisible = await page
        .getByRole("heading", { name: "Sign in to continue", exact: true })
        .isVisible();
      if (expired) return { state: "unavailable" };
      const workspaceCount = await page
        .getByRole("heading", { name: "Your workspaces", exact: true })
        .count();
      if (expired) return { state: "unavailable" };
      return {
        ...probe,
        userPresent: observation?.userPresent === true,
        sessionPresent: observation?.sessionPresent === true,
        emailVisible: emailVisible === true,
        signInHeadingVisible: signInHeadingVisible === true,
        workspaceHeadingCount:
          workspaceCount === 0 || workspaceCount === 1
            ? workspaceCount
            : Number.isSafeInteger(workspaceCount) && workspaceCount > 1
              ? "multiple"
              : "unavailable",
      };
    });
    // Observation is read-only; runtime tracks it for existing teardown even if
    // the diagnostic deadline wins. No late continuation mutates retained state.
    observe(pending);
    return await Promise.race([
      pending,
      new Promise((resolve) => {
        timer = setTimeout(() => {
          expired = true;
          resolve({ state: "unavailable" });
        }, timeout);
      }),
    ]);
  } catch {
    return { state: "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}
const REVOCATION_STEPS = new Set([
  "revocation-reload",
  "revocation-clerk-signed-out",
  "revocation-sign-in-surface",
  "revocation-workspace-heading-absent",
]);
export async function revocationStep(run, name, persist, operation) {
  if (!REVOCATION_STEPS.has(name))
    throw localFailure("REVOCATION_STEP_INVALID");
  run.revocationStep = name;
  await persist();
  return operation();
}
export async function verifyRevocationUi({
  page,
  actor,
  origin,
  run,
  persist,
  expect,
  observe,
}) {
  delete run.revocationProbe;
  const step = (name, operation) =>
    revocationStep(run, name, persist, operation);
  try {
    await step("revocation-reload", () => page.reload());
    await step("revocation-clerk-signed-out", () =>
      expect
        .poll(
          async () =>
            resolvedSignedOut(
              await page.evaluate(() => ({
                loaded: globalThis.Clerk?.loaded === true,
                userId: globalThis.Clerk?.user?.id ?? null,
                sessionId: globalThis.Clerk?.session?.id ?? null,
              })),
            ),
          { timeout: 15000 },
        )
        .toBe(true),
    );
    await step("revocation-sign-in-surface", () =>
      expect
        .poll(
          async () => {
            const url = new URL(page.url());
            const signInWidget =
              url.origin === origin &&
              (url.pathname === "/sign-in" ||
                url.pathname.startsWith("/sign-in/")) &&
              (await page
                .getByRole("textbox", { name: /email address/i })
                .isVisible());
            const signedOutAccount = await page
              .getByRole("heading", {
                name: "Sign in to continue",
                exact: true,
              })
              .isVisible();
            return signInWidget || signedOutAccount;
          },
          { timeout: 15000 },
        )
        .toBe(true),
    );
    await step("revocation-workspace-heading-absent", () =>
      expect(
        page.getByRole("heading", { name: "Your workspaces", exact: true }),
      ).toHaveCount(0),
    );
  } catch (error) {
    // Diagnostics cannot replace the original failed await or its closed step.
    try {
      run.revocationProbe = await readAuthCompletionProbe(
        page,
        actor,
        origin,
        observe,
        2000,
        true,
      );
      await persist();
    } catch {
      /* The original failure remains primary; persist retains its own unknown. */
    }
    throw error;
  }
}
export function localAuthMutation(method, pathname) {
  // Exact observed widget route and source-tested Clerk proxy client endpoint.
  // Other proxy/auth mutations remain blocking until separately grounded.
  return (
    method === "POST" &&
    ["/sign-in/client-trust", "/__clerk/v1/client"].includes(pathname)
  );
}

export function mutationEndpointCategory(
  value,
  method,
  ownedOrigin,
  frontendOrigin,
) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return "unexpected-external";
    if (url.origin === ownedOrigin) return "owned-app";
    if (url.origin === frontendOrigin) return "expected-clerk-frontend";
    if (method === "POST" && url.origin === "https://clerk-telemetry.com") {
      if (url.pathname === "/v1/event") return "clerk-telemetry-event";
      if (url.pathname === "/v1/logs") return "clerk-telemetry-logs";
    }
    return "unexpected-external";
  } catch {
    return "unexpected-external";
  }
}

export function privateExternalEndpoint(value) {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol) || url.origin.length > 512)
      return { externalOrigin: null, externalPathSha256: null };
    // Private evidence only. Origin excludes credentials; paths, queries,
    // fragments, request bodies and headers are never retained here.
    return {
      externalOrigin: url.origin,
      externalPathSha256: createHash("sha256")
        .update(url.pathname)
        .digest("hex"),
    };
  } catch {
    return { externalOrigin: null, externalPathSha256: null };
  }
}

// The environment supplies instance ownership; a successful observed loader binds
// its CID to this owned surface. Neither a Protect suffix nor a 204 is authority.
const PROTECT_CID = /^1-[a-z2-7]{26}-[a-z2-7]{26}$/;
export function protectConfiguration(
  environment,
  frontendOrigin,
  publishableKeySha256,
) {
  const loaders = environment?.protect_config?.loaders;
  const loader = loaders?.[0];
  const src = loader?.attributes?.src;
  const match =
    typeof src === "string" &&
    /^https:\/\/cdn\.protect\.clerk\.com\/(ins_[A-Za-z0-9]+)\/c\/\{cid\}\/bootstrap\.js\?v=\{sdkver\}$/.exec(
      src,
    );
  if (
    !/^https:\/\/[a-z0-9.-]+\.clerk\.accounts\.dev$/.test(frontendOrigin) ||
    !/^[a-f0-9]{64}$/.test(publishableKeySha256) ||
    !Array.isArray(loaders) ||
    loaders.length !== 1 ||
    !match ||
    loader.target !== "head" ||
    loader.type !== "script" ||
    loader.attributes.type !== "module" ||
    Object.keys(loader).sort().join() !== "attributes,target,type" ||
    Object.keys(loader.attributes).sort().join() !== "src,type"
  )
    throw localFailure("PROTECT_CONFIG_UNRECOGNIZED");
  return {
    protocol: "owned-clerk-protect-v1",
    frontendOrigin,
    publishableKeySha256,
    instanceId: match[1],
    loader: {
      target: "head",
      type: "script",
      attributes: { src, type: "module" },
    },
  };
}
export async function readProtectConfiguration(
  frontendOrigin,
  publishableKeySha256,
  fetcher = fetch,
) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetcher(`${frontendOrigin}/v1/environment`, {
      method: "GET",
      redirect: "error",
      credentials: "omit",
      signal: controller.signal,
    });
    if (response.status !== 200 || !response.body)
      throw localFailure("PROTECT_ENVIRONMENT_RESPONSE");
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 262144) throw localFailure("PROTECT_ENVIRONMENT_TOO_LARGE");
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return protectConfiguration(parsed, frontendOrigin, publishableKeySha256);
  } finally {
    clearTimeout(timer);
  }
}
export function protectLoaderObservation(
  value,
  method,
  configuration,
  surface,
) {
  if (!configuration || method !== "GET") return null;
  try {
    const url = new URL(value);
    if (
      url.origin !== "https://cdn.protect.clerk.com" ||
      url.username ||
      url.password ||
      url.hash
    )
      return null;
    const prefix = `/${configuration.instanceId}/c/`;
    if (
      !url.pathname.startsWith(prefix) ||
      !url.pathname.endsWith("/bootstrap.js")
    )
      return null;
    const cid = url.pathname.slice(prefix.length, -"/bootstrap.js".length);
    if (!PROTECT_CID.test(cid) || !/^\?v=\d+\.\d+\.\d+$/.test(url.search))
      return null;
    return {
      surface,
      cid,
      sdkVersion: url.search.slice(3),
      ...privateExternalEndpoint(value),
      status: null,
      transport: "awaiting-finish",
    };
  } catch {
    return null;
  }
}
export function protectReportBinding(
  value,
  method,
  configuration,
  loaders,
  surface,
) {
  if (!configuration || method !== "POST") return null;
  try {
    const url = new URL(value);
    if (
      url.protocol !== "https:" ||
      url.port ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null;
    const suffix = "-p.client.protect.clerk.com";
    if (!url.hostname.endsWith(suffix)) return null;
    const cid = url.hostname.slice(0, -suffix.length);
    if (
      !PROTECT_CID.test(cid) ||
      url.pathname !== `/${configuration.instanceId}/c/${cid}/probe`
    )
      return null;
    if (
      !loaders.some(
        (l) =>
          l.surface === surface &&
          l.cid === cid &&
          l.status === 200 &&
          l.transport === "finished",
      )
    )
      return null;
    return {
      protocol: "owned-clerk-protect-report-v1",
      cid,
      scheme: url.protocol,
      port: url.port,
      hasCredentials: Boolean(url.username || url.password),
      hasQuery: Boolean(url.search),
      hasFragment: Boolean(url.hash),
    };
  } catch {
    return null;
  }
}

export function signupRouteCategory(value, origin) {
  try {
    const url = new URL(value);
    if (url.origin !== origin) return "foreign-origin";
    if (url.pathname === "/") return "landing";
    if (url.pathname === "/sign-up" || url.pathname.startsWith("/sign-up/"))
      return "sign-up";
    if (url.pathname === "/sign-in" || url.pathname.startsWith("/sign-in/"))
      return "sign-in";
    return "other";
  } catch {
    return "invalid";
  }
}
export async function waitForSignupEntry(
  page,
  origin,
  observe,
  onProbe,
  timeout = 30000,
) {
  const deadline = Date.now() + timeout;
  const probe = {
    route: "other",
    phase: "route",
    clerkLoaded: false,
    emailVisible: false,
    continueVisible: false,
  };
  const record = () => {
    probe.route = signupRouteCategory(page.url(), origin);
    onProbe({ ...probe });
  };
  const remaining = () => {
    const value = deadline - Date.now();
    if (value <= 0) throw localFailure("SIGNUP_ENTRY_TIMEOUT");
    return value;
  };
  try {
    record();
    await observe(
      page.waitForURL(
        (url) => signupRouteCategory(url.href, origin) === "sign-up",
        { timeout: remaining() },
      ),
      timeout,
    );
    probe.phase = "widget";
    record();
    await observe(
      page.waitForFunction(() => globalThis.Clerk?.loaded === true, null, {
        timeout: remaining(),
      }),
      timeout,
    );
    probe.clerkLoaded = true;
    record();
    await observe(
      page
        .locator('input[name="emailAddress"]')
        .waitFor({ state: "visible", timeout: remaining() }),
      timeout,
    );
    probe.emailVisible = true;
    record();
    await observe(
      page
        .getByRole("button", { name: "Continue", exact: true })
        .waitFor({ state: "visible", timeout: remaining() }),
      timeout,
    );
    probe.continueVisible = true;
    record();
    if (probe.route !== "sign-up") throw localFailure("SIGNUP_ENTRY_CHANGED");
    probe.phase = "ready";
    record();
  } catch {
    record();
    throw localFailure(
      probe.phase === "route"
        ? "SIGNUP_ROUTE_NOT_READY"
        : "SIGNUP_WIDGET_NOT_READY",
    );
  }
}

export function signupEmailPrepared(
  input,
  expectedEmail,
  expectedAttemptId,
  now = Date.now(),
) {
  const verification = input?.verifications?.emailAddress;
  return Boolean(
    expectedEmail?.endsWith("+clerk_test@example.com") &&
      expectedAttemptId &&
      input?.id === expectedAttemptId &&
      input.emailAddress === expectedEmail &&
      input.status === "missing_requirements" &&
      Array.isArray(input.unverifiedFields) &&
      input.unverifiedFields.includes("email_address") &&
      verification?.strategy === "email_code" &&
      verification.status === "unverified" &&
      verification.error === null &&
      Number.isFinite(verification.expireAt) &&
      verification.expireAt > now,
  );
}
export function assertZeroState(snapshot, subjects) {
  if (
    !snapshot ||
    !Array.isArray(subjects) ||
    new Set(subjects.map((s) => s.userId)).size !== subjects.length ||
    subjects.some((s) => !s.userId)
  )
    throw localFailure("ZERO_SUBJECTS");
  if (
    snapshot.actors.length !== subjects.length ||
    snapshot.preferences.length !== subjects.length
  )
    throw localFailure("ZERO_ACTOR_COUNT");
  if (new Set(snapshot.actors.map((a) => a.id)).size !== subjects.length)
    throw localFailure("ZERO_ACTOR_DISTINCT");
  for (const subject of subjects) {
    const actor = snapshot.actors.find(
      (a) => a.clerk_user_id === subject.userId,
    );
    if (
      !actor ||
      (subject.actorId && actor.id !== subject.actorId) ||
      actor.email !== subject.email.toLowerCase()
    )
      throw localFailure("ZERO_ACTOR_BINDING");
    const prefs = snapshot.preferences.filter((p) => p.user_id === actor.id);
    if (
      prefs.length !== 1 ||
      prefs[0].selected_workspace_id !== null ||
      prefs[0].version < 1
    )
      throw localFailure("ZERO_PREFERENCES");
  }
  const required = [
    "identity_workspaces",
    "identity_memberships",
    "identity_workspace_preferences",
    "identity_member_preferences",
    "identity_operations",
    "identity_audit_events",
    "billing_pilot_grants",
    "billing_pilot_actor_slots",
  ];
  if (
    required.some((t) => snapshot.counts[t] !== 0) ||
    Object.values(snapshot.counts).some((n) => n !== 0)
  )
    throw localFailure("ZERO_UNEXPECTED_TENANT_STATE");
}
export function isUnknownBootstrap(entry, origin) {
  return (
    entry.origin === origin &&
    entry.method === "POST" &&
    entry.path === "/api/identity/bootstrap" &&
    entry.validEmptyBody === true &&
    entry.state === "unobserved" &&
    entry.status === null &&
    (entry.transport === "awaiting-finish" ||
      entry.transport === "document-cancellation")
  );
}
export function ownedSession(session, subject) {
  return Boolean(
    session &&
      session.id &&
      session.userId === subject.userId &&
      typeof session.status === "string",
  );
}

const CACHE_ACTION_SOURCE_HASH =
  "0024a67c69cafa514a031efb6d02a84f943ad430820ccc67c2c7201c72d8665b";
const CACHE_ACTION_WORKER = "app/sign-in/[[...sign-in]]/page";
export function cacheActionProjection(
  manifest,
  actionId,
  source,
  sourceHash,
  manifestHash,
) {
  const matches = Object.entries(manifest.node || {}).filter(
    ([, item]) => item.exportedName === "invalidateCacheAction",
  );
  if (
    !/^[a-f0-9]{42}$/.test(actionId || "") ||
    sourceHash !== CACHE_ACTION_SOURCE_HASH ||
    !/^[a-f0-9]{64}$/.test(manifestHash || "") ||
    matches.length !== 1 ||
    matches[0][0] !== actionId ||
    matches[0][1].filename !== source ||
    !Object.hasOwn(matches[0][1].workers || {}, CACHE_ACTION_WORKER) ||
    Object.values(manifest.edge || {}).some(
      (item) => item.exportedName === "invalidateCacheAction",
    ) ||
    Object.hasOwn(manifest.edge || {}, actionId)
  )
    throw localFailure("CACHE_ACTION_BINDING_INVALID");
  return {
    protocol: "owned-clerk-cache-invalidation-v1",
    actionId,
    source,
    sourceHash,
    manifestHash,
    exportedName: "invalidateCacheAction",
    worker: CACHE_ACTION_WORKER,
  };
}
export function cacheActionTransport(entry) {
  return (
    Number.isInteger(entry.status) &&
    entry.status >= 200 &&
    entry.status < 300 &&
    entry.transport === "finished" &&
    entry.responseType === "text/x-component"
  );
}
async function boundedLocalBytes(filename, maxBytes) {
  const file = await open(filename, "r");
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > maxBytes)
      throw localFailure("CACHE_ACTION_FILE_INVALID");
    const bytes = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(bytes, 0, bytes.length, 0);
    if (bytesRead !== stat.size || bytesRead > maxBytes)
      throw localFailure("CACHE_ACTION_FILE_INVALID");
    return bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}
export async function readCacheActionBinding(scratch, actionId) {
  const web = path.join(scratch, "repo/apps/web");
  const source = await realpath(
    path.join(
      web,
      "node_modules/@clerk/nextjs/dist/esm/app-router/server-actions.js",
    ),
  );
  const sourceBytes = await boundedLocalBytes(source, 16384);
  const manifestBytes = await boundedLocalBytes(
    path.join(web, ".next/dev/server/server-reference-manifest.json"),
    1048576,
  );
  const manifest = JSON.parse(manifestBytes.toString("utf8"));
  for (const item of Object.values(manifest.node || {})) {
    if (item.exportedName === "invalidateCacheAction")
      item.filename = await realpath(path.resolve(web, item.filename));
  }
  return cacheActionProjection(
    manifest,
    actionId,
    source,
    createHash("sha256").update(sourceBytes).digest("hex"),
    createHash("sha256").update(manifestBytes).digest("hex"),
  );
}

async function main() {
  process.umask(0o077);
  const root = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../../../..",
  );
  const runPath = process.argv[2];
  requireFact(runPath && path.isAbsolute(runPath), "MANIFEST_REQUIRED");
  const evidence = path.dirname(runPath);
  const toolsDir = await realpath(process.env.VERIFY_TOOLS_DIR || "");
  requireFact(
    toolsDir ===
      (await realpath(
        "/tmp/mvp-workspace-response-loss-browser-20261105/e2e-tools",
      )),
    "TOOLS_PATH",
  );
  const require = createRequire(path.join(toolsDir, "package.json"));
  const { chromium, expect } = require("@playwright/test");
  const { createClerkClient } = require("@clerk/backend");
  const postgres = require("postgres");
  const run = {
    status: "failed",
    stages: [],
    requests: [],
    protectLoaders: [],
    authEffects: [],
    snapshots: [],
    cleanup: {},
  };
  const actors = ["signup-A", "second-B"].map((purpose) => ({
    purpose,
    email: `session-${randomUUID()}+clerk_test@example.com`,
    password: `Session-${randomUUID()}-Aa9!`,
    userId: null,
    actorId: null,
    organizationId: null,
    organizationOwnerId: null,
    sessions: [],
  }));
  const contexts = [],
    pages = [],
    pageSessions = [],
    trackedTasks = new Set();
  let state,
    clerk,
    clerkFrontendOrigin,
    browser,
    fixturePath,
    fixtureClaimed = false,
    frozen = false,
    mutationUnknown = false,
    fixtureProvisioningUnknown = false,
    lifecycleUnknown = false,
    stoppedVerified = false,
    ledgerWrite = Promise.resolve();
  let failureStage = "preflight";
  function requireFact(ok, code) {
    if (!ok) throw localFailure(code);
  }
  function markMutationUnknown(code) {
    mutationUnknown = true;
    run.unknownReasons ||= [];
    const reasons = run.unknownReasons;
    if (reasons.length < 64) reasons.push({ stage: failureStage, code });
  }
  function track(promise) {
    const observed = Promise.resolve(promise).then(
      (value) => ({ ok: true, value }),
      () => ({ ok: false }),
    );
    trackedTasks.add(observed);
    observed.finally(() => trackedTasks.delete(observed));
    return observed;
  }
  async function bounded(promise, timeout = 30000) {
    const observed = track(promise);
    let timer;
    try {
      const r = await Promise.race([
        observed,
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ ok: false }), timeout);
        }),
      ]);
      requireFact(r.ok, "BOUNDED_OPERATION_FAILED");
      return r.value;
    } finally {
      clearTimeout(timer);
    }
  }
  async function privateJson(file, value, exclusive = false) {
    const temp = exclusive ? file : `${file}.tmp-${process.pid}`;
    const h = await open(temp, "wx", 0o600);
    try {
      await h.writeFile(JSON.stringify(value, null, 2) + "\n");
      await h.sync();
    } finally {
      await h.close();
    }
    if (!exclusive) await rename(temp, file);
    await chmod(file, 0o600);
    const dir = await open(path.dirname(file), "r");
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
  }
  function persist() {
    ledgerWrite = ledgerWrite
      .then(() =>
        privateJson(fixturePath, {
          actors,
          authEffects: run.authEffects,
          requests: run.requests,
          protectConfiguration: run.protectConfiguration,
          protectLoaders: run.protectLoaders,
          authCompletionStep: run.authCompletionStep,
          authCompletionProbe: run.authCompletionProbe,
          revocationStep: run.revocationStep,
          revocationProbe: run.revocationProbe,
        }),
      )
      .catch(() => {
        markMutationUnknown("LEDGER_WRITE_FAILED");
        throw localFailure("LEDGER_WRITE_FAILED");
      });
    track(ledgerWrite);
    return ledgerWrite;
  }
  async function durableAuthBarrier() {
    await persist();
    if (
      run.requests.some((e) => e.cacheActionCandidate && e.state !== "settled")
    )
      await drain(true);
    requireFact(!mutationUnknown, "AUTH_MUTATION_UNKNOWN");
  }
  async function authEffect(kind, actor, fn, accept) {
    const entry = { kind, actor: actor.purpose, state: "pending" };
    run.authEffects.push(entry);
    await durableAuthBarrier();
    fixtureProvisioningUnknown = true;
    await bounded(
      Promise.resolve()
        .then(fn)
        .catch(async (error) => {
          entry.sdkFailure = safeSdkFailure(error);
          try {
            await persist();
          } catch {
            // Diagnostic persistence must not replace the operation failure.
          }
          throw error;
        })
        .then(async (result) => {
          await accept(result);
          entry.state = "known";
          await persist();
        }),
    );
    fixtureProvisioningUnknown = false;
  }
  async function deleteExact(promise) {
    try {
      return await promise;
    } catch (error) {
      if (error?.status === 404) return { alreadyAbsent: true };
      throw error;
    }
  }
  function lifecycle(phase) {
    lifecycleUnknown = true;
    const out = execFileSync(
      "python3",
      [
        path.join(
          root,
          ".cursor/skills/verify-slowlane/scripts/identity-session-lifecycle.py",
        ),
        phase,
        runPath,
      ],
      { encoding: "utf8", timeout: 60000, stdio: ["ignore", "pipe", "pipe"] },
    );
    lifecycleUnknown = false;
    return out;
  }
  async function sessionChromiumArgs() {
    const bundle = await readFile(
      path.join(
        path.dirname(require.resolve("playwright-core/package.json")),
        "lib/coreBundle.js",
      ),
      "utf8",
    );
    const marker =
      '"packages/playwright-core/src/server/chromium/chromiumSwitches.ts"() {';
    const section = bundle.split(marker);
    if (section.length !== 2)
      throw localFailure("Unrecognized Playwright Chromium switches module.");
    const match = section[1].match(
      /^\s*"use strict";\s*disabledFeatures = \[([\s\S]*?)\]\.filter\(Boolean\);/,
    );
    if (!match)
      throw localFailure("Unrecognized Playwright disabled features.");
    const literal = match[1]
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    const defaults = JSON.parse(`[${literal}]`);
    if (
      !Array.isArray(defaults) ||
      defaults.length < 1 ||
      defaults.some(
        (value) => typeof value !== "string" || !/^[A-Za-z0-9]+$/.test(value),
      )
    )
      throw localFailure("Invalid Playwright disabled features.");
    return [
      `--disable-features=${[...new Set([...defaults, "WebUIOmniboxPopup", "WebUIOmniboxAimPopup"])].join(",")}`,
    ];
  }

  // Dedicated and nested workers are observed through two independent lifetime
  // inventories. CDP catches shared/service/unknown targets that Playwright's
  // context mutation events do not cover. IDs stay in memory; evidence uses indices.
  let browserCdp,
    observerClosingAllowed = false;
  const ownedPages = new Map();
  const workerRecords = new WeakMap(),
    targetRecords = new Map();
  const workerObservation = {
    protocol: "owned-dedicated-workers-v1",
    startedBeforeNavigation: false,
    healthy: true,
    observerLosses: 0,
    unsupportedTargetsSeen: 0,
    workers: [],
    targets: [],
  };
  run.workerObservation = workerObservation;
  const TARGET_FILTER = [
    { type: "browser", exclude: true },
    { type: "tab", exclude: true },
    {},
  ];
  function surfaceLost() {
    workerObservation.healthy = false;
    workerObservation.observerLosses++;
    markMutationUnknown("SURFACE_OBSERVER_LOST");
  }
  function unsupportedSurface(code = "UNSUPPORTED_TARGET") {
    workerObservation.unsupportedTargetsSeen++;
    markMutationUnknown(code);
  }
  function observeDedicatedWorker(worker) {
    if (workerRecords.has(worker)) {
      markMutationUnknown("WORKER_TRACKING_GAP");
      return;
    }
    if (workerObservation.workers.length >= 256) {
      markMutationUnknown("SURFACE_TRACKING_OVERFLOW");
      return;
    }
    const record = { index: workerObservation.workers.length, closed: false };
    workerRecords.set(worker, record);
    workerObservation.workers.push(record);
    if (!workerObservation.startedBeforeNavigation)
      markMutationUnknown("WORKER_TRACKING_GAP");
    if (frozen) markMutationUnknown("WORKER_WHILE_FROZEN");
    worker.on("close", () => {
      record.closed = true;
    });
  }
  function observeTarget(info, baseline = false, fromChange = false) {
    if (!info || typeof info.targetId !== "string") {
      surfaceLost();
      return;
    }
    let record = targetRecords.get(info.targetId);
    const supportedType = ["page", "iframe", "worker"].includes(info.type);
    const type =
      supportedType || ["shared_worker", "service_worker"].includes(info.type)
        ? info.type
        : "unsupported";
    if (!record) {
      if (fromChange && workerObservation.startedBeforeNavigation)
        markMutationUnknown("TARGET_TRACKING_GAP");
      if (targetRecords.size >= 512) {
        markMutationUnknown("SURFACE_TRACKING_OVERFLOW");
        return;
      }
      record = {
        index: targetRecords.size,
        type,
        closed: false,
        owned: [...ownedPages.values()].includes(info.browserContextId),
      };
      targetRecords.set(info.targetId, record);
      workerObservation.targets.push(record);
      if (frozen && type !== "page") markMutationUnknown("WORKER_WHILE_FROZEN");
    } else if (record.closed || record.type !== type) {
      markMutationUnknown("TARGET_TRACKING_GAP");
    }
    if (!supportedType) {
      if (!record.unsupported) {
        record.unsupported = true;
        unsupportedSurface();
      }
    } else if (
      !record.owned ||
      ![...ownedPages.values()].includes(info.browserContextId) ||
      (type === "page" &&
        ownedPages.get(info.targetId) !== info.browserContextId) ||
      info.subtype
    ) {
      if (!record.ownershipRejected) {
        record.ownershipRejected = true;
        unsupportedSurface("TARGET_OWNERSHIP_AMBIGUOUS");
      }
    }
    if (baseline && type !== "page") markMutationUnknown("TARGET_TRACKING_GAP");
  }
  function observeTargetClosed(targetId) {
    const record = targetRecords.get(targetId);
    if (!record) {
      if (!observerClosingAllowed) markMutationUnknown("TARGET_TRACKING_GAP");
      return;
    }
    record.closed = true;
    if (ownedPages.has(targetId) && !observerClosingAllowed) surfaceLost();
  }
  async function startSurfaceObserver() {
    browser.on("disconnected", () => {
      if (!observerClosingAllowed) surfaceLost();
    });
    requireFact(
      pages.length === 2 && browser.contexts().length === 2,
      "SURFACE_BASELINE",
    );
    for (let index = 0; index < contexts.length; index++) {
      const context = contexts[index],
        page = pages[index];
      context.on("close", () => {
        if (!observerClosingAllowed) surfaceLost();
      });
      context.on("serviceworker", () => unsupportedSurface());
      context.on("page", () => unsupportedSurface());
      page.on("worker", observeDedicatedWorker);
      requireFact(
        page.url() === "about:blank" &&
          !pages.reduce((n, p) => n + p.workers().length, 0) &&
          !contexts.reduce((n, c) => n + c.serviceWorkers().length, 0),
        "SURFACE_BASELINE",
      );
      const session = await bounded(context.newCDPSession(page));
      pageSessions.push(session);
      session.on("close", () => {
        if (!observerClosingAllowed) surfaceLost();
      });
      const { targetInfo } = await bounded(
        session.send("Target.getTargetInfo"),
      );
      requireFact(
        targetInfo.type === "page" &&
          targetInfo.browserContextId &&
          targetInfo.targetId &&
          !targetInfo.subtype,
        "SURFACE_BASELINE",
      );
      ownedPages.set(targetInfo.targetId, targetInfo.browserContextId);
    }
    requireFact(
      ownedPages.size === 2 && new Set(ownedPages.values()).size === 2,
      "SURFACE_BASELINE",
    );
    browserCdp = await bounded(browser.newBrowserCDPSession());
    browserCdp.on("close", () => {
      if (!observerClosingAllowed) surfaceLost();
    });
    browserCdp.on("Target.targetCreated", ({ targetInfo }) =>
      observeTarget(targetInfo),
    );
    browserCdp.on("Target.targetInfoChanged", ({ targetInfo }) =>
      observeTarget(targetInfo, false, true),
    );
    browserCdp.on("Target.targetDestroyed", ({ targetId }) =>
      observeTargetClosed(targetId),
    );
    browserCdp.on("Target.targetCrashed", () => surfaceLost());
    await bounded(
      browserCdp.send("Target.setDiscoverTargets", {
        discover: true,
        filter: TARGET_FILTER,
      }),
    );
    const { targetInfos } = await bounded(
      browserCdp.send("Target.getTargets", { filter: TARGET_FILTER }),
    );
    for (const info of targetInfos) observeTarget(info, true);
    requireFact(
      targetInfos.length === 2 &&
        targetInfos.every((t) => ownedPages.has(t.targetId)) &&
        !mutationUnknown,
      "SURFACE_BASELINE",
    );
    workerObservation.startedBeforeNavigation = true;
  }
  function surfaceProof(snapshot) {
    const targets = workerObservation.targets;
    const dedicated = targets.filter((t) => t.type === "worker");
    const currentIds = new Set(snapshot.map((info) => info.targetId));
    const liveIds = [...targetRecords]
      .filter(([, record]) => !record.closed)
      .map(([id]) => id);
    const inventoryMatch =
      currentIds.size === liveIds.length &&
      liveIds.every((id) => currentIds.has(id));
    return {
      protocol: workerObservation.protocol,
      startedBeforeNavigation: workerObservation.startedBeforeNavigation,
      discoveryHealthy: workerObservation.healthy,
      observerLosses: workerObservation.observerLosses,
      unsupportedTargetsSeen: workerObservation.unsupportedTargetsSeen,
      workersSeen: workerObservation.workers.length,
      workersClosed: workerObservation.workers.filter((w) => w.closed).length,
      dedicatedTargetsSeen: dedicated.length,
      dedicatedTargetsClosed: dedicated.filter((t) => t.closed).length,
      livePageWorkers: pages.reduce((n, p) => n + p.workers().length, 0),
      liveServiceWorkers: contexts.reduce(
        (n, c) => n + c.serviceWorkers().length,
        0,
      ),
      liveDedicatedTargets: snapshot.filter((t) => t.type === "worker").length,
      liveSharedServiceTargets: snapshot.filter((t) =>
        ["shared_worker", "service_worker"].includes(t.type),
      ).length,
      liveIframeTargets: snapshot.filter((t) => t.type === "iframe").length,
      inventoryMatch,
    };
  }
  function surfaceProofComplete(proof) {
    return (
      proof.startedBeforeNavigation &&
      proof.discoveryHealthy &&
      proof.observerLosses === 0 &&
      proof.unsupportedTargetsSeen === 0 &&
      proof.workersSeen === proof.workersClosed &&
      proof.workersSeen === proof.dedicatedTargetsSeen &&
      proof.dedicatedTargetsSeen === proof.dedicatedTargetsClosed &&
      proof.livePageWorkers === 0 &&
      proof.liveServiceWorkers === 0 &&
      proof.liveDedicatedTargets === 0 &&
      proof.liveSharedServiceTargets === 0 &&
      proof.liveIframeTargets === 0 &&
      proof.inventoryMatch
    );
  }
  async function attestFrozenSurfaces() {
    const deadline = Date.now() + 10_000;
    try {
      while (Date.now() < deadline) {
        const { targetInfos } = await bounded(
          browserCdp.send("Target.getTargets", { filter: TARGET_FILTER }),
          5000,
        );
        // Snapshot discovery supplements the lifetime observer; it cannot erase a
        // previously observed unsupported target or substitute for a missing event.
        for (const info of targetInfos) {
          if (!targetRecords.has(info.targetId))
            markMutationUnknown("TARGET_TRACKING_GAP");
          observeTarget(info);
        }
        const proof = surfaceProof(targetInfos);
        run.lastSurfaceProof = proof;
        if (
          !workerObservation.healthy ||
          workerObservation.unsupportedTargetsSeen ||
          mutationUnknown
        )
          throw localFailure("SURFACE_FREEZE_FAILED");
        if (surfaceProofComplete(proof)) return proof;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      markMutationUnknown("SURFACE_INVENTORY_MISMATCH");
      throw localFailure("SURFACE_FREEZE_FAILED");
    } catch (error) {
      if (error.message !== "SURFACE_FREEZE_FAILED") surfaceLost();
      throw localFailure("SURFACE_FREEZE_FAILED");
    }
  }
  function attachLedger(context, surface) {
    const entries = new WeakMap();
    const loaderEntries = new WeakMap();
    const actionTasks = new WeakMap();
    const responseTasks = new WeakMap();
    context.on("request", (request) => {
      const loader = protectLoaderObservation(
        request.url(),
        request.method(),
        run.protectConfiguration,
        surface,
      );
      if (loader) {
        if (run.protectLoaders.length >= 64)
          markMutationUnknown("PROTECT_LOADER_OVERFLOW");
        else {
          run.protectLoaders.push(loader);
          loaderEntries.set(request, loader);
        }
        persist();
      }
      if (["GET", "HEAD", "OPTIONS"].includes(request.method())) return;
      const url = new URL(request.url()),
        local = url.origin === state.url;
      const protect = protectReportBinding(
        request.url(),
        request.method(),
        run.protectConfiguration,
        run.protectLoaders,
        surface,
      );
      if (!local && url.origin !== clerkFrontendOrigin && !protect)
        markMutationUnknown("UNEXPECTED_EXTERNAL_MUTATION");
      const entry = {
        surface,
        protect,
        // Diagnostic only: telemetry remains an unexpected, blocking origin.
        endpointCategory: protect
          ? "owned-clerk-protect-report"
          : mutationEndpointCategory(
              request.url(),
              request.method(),
              state.url,
              clerkFrontendOrigin,
            ),
        ...(!local && url.origin !== clerkFrontendOrigin
          ? privateExternalEndpoint(request.url())
          : {}),
        foreignOriginMatched: !local && url.origin === clerkFrontendOrigin,
        origin: local ? state.url : "external-auth",
        path: local ? url.pathname : "auth-request",
        method: request.method(),
        status: null,
        state: "unobserved",
        transport: "awaiting-finish",
        validEmptyBody: false,
      };
      const cacheCandidate =
        local &&
        entry.method === "POST" &&
        url.pathname === "/sign-in" &&
        !url.search &&
        !url.hash &&
        !url.username &&
        !url.password;
      if (cacheCandidate) {
        entry.cacheActionCandidate = true;
        const task = bounded(
          (async () => {
            const actionId = await request.headerValue("next-action");
            const accept = await request.headerValue("accept");
            requireFact(
              accept === "text/x-component",
              "CACHE_ACTION_HEADERS_INVALID",
            );
            entry.cacheAction = await readCacheActionBinding(
              state.scratch,
              actionId,
            );
            entry.actionId = actionId;
            entry.accept = accept;
            entry.endpointCategory = "owned-clerk-cache-invalidation";
          })(),
          5000,
        ).catch(() => {
          entry.state = "unknown";
          markMutationUnknown("CACHE_ACTION_BINDING_INVALID");
        });
        actionTasks.set(request, task);
        track(task);
      }
      if (local && !cacheCandidate) {
        try {
          const body = JSON.parse(request.postData() || "null");
          entry.validEmptyBody =
            entry.method === "POST" &&
            entry.path === "/api/identity/bootstrap" &&
            body !== null &&
            !Array.isArray(body) &&
            typeof body === "object" &&
            Object.keys(body).length === 0;
        } catch {}
        if (
          !entry.validEmptyBody &&
          !localAuthMutation(entry.method, entry.path)
        )
          markMutationUnknown("UNEXPECTED_APP_MUTATION");
      }
      if (frozen) markMutationUnknown("MUTATION_WHILE_FROZEN");
      entries.set(request, entry);
      if (run.requests.length >= 2048) markMutationUnknown("LEDGER_OVERFLOW");
      else run.requests.push(entry);
      persist();
    });
    context.on("response", (response) => {
      const loader = loaderEntries.get(response.request());
      if (loader) {
        loader.status = response.status();
        persist();
      }
      const entry = entries.get(response.request());
      if (!entry) return;
      entry.status = response.status();
      if (actionTasks.has(response.request())) {
        const task = bounded(response.headerValue("content-type"), 5000)
          .then((value) => {
            entry.responseType =
              typeof value === "string" &&
              value.split(";", 1)[0].trim().toLowerCase() === "text/x-component"
                ? "text/x-component"
                : "other";
          })
          .catch(() => markMutationUnknown("CACHE_ACTION_RESPONSE_UNKNOWN"));
        responseTasks.set(response.request(), task);
        track(task);
      }
      if (entry.status >= 500) {
        entry.state = "unknown";
        markMutationUnknown("MUTATION_5XX");
      } else if (entry.validEmptyBody && entry.status === 200) {
        entry.state = "settled";
        entry.serverOutcome = "committed-before-response";
      }
      persist();
    });
    context.on("requestfinished", (request) => {
      const loader = loaderEntries.get(request);
      if (loader) {
        loader.transport = "finished";
        persist();
      }
      const entry = entries.get(request);
      if (!entry) return;
      entry.transport = "finished";
      if (actionTasks.has(request)) {
        const task = bounded(
          (async () => {
            await actionTasks.get(request);
            requireFact(
              responseTasks.has(request),
              "CACHE_ACTION_RESPONSE_UNKNOWN",
            );
            await responseTasks.get(request);
            requireFact(
              entry.cacheAction && cacheActionTransport(entry),
              "CACHE_ACTION_TRANSPORT_UNKNOWN",
            );
            entry.state = "settled";
            // Known invocation and finished RSC transport; business/UI proofs remain separate.
            await persist();
          })(),
          5000,
        ).catch(() => {
          entry.state = "unknown";
          markMutationUnknown("CACHE_ACTION_TRANSPORT_UNKNOWN");
        });
        track(task);
        return;
      }
      if (entry.status >= 200 && entry.status < (entry.protect ? 300 : 500))
        entry.state = "settled";
      else {
        entry.state = "unknown";
        markMutationUnknown("FINISH_WITHOUT_KNOWN_RESPONSE");
      }
      persist();
    });
    context.on("requestfailed", (request) => {
      const loader = loaderEntries.get(request);
      if (loader) {
        loader.transport = "failed";
        persist();
      }
      const entry = entries.get(request);
      if (!entry) return;
      const cancelled = /ERR_ABORTED|NS_BINDING_ABORTED/i.test(
        request.failure()?.errorText || "",
      );
      entry.transport = cancelled ? "document-cancellation" : "failed";
      if (
        !(entry.validEmptyBody && entry.status === 200) &&
        !isUnknownBootstrap(entry, state.url)
      ) {
        entry.state = "unknown";
        markMutationUnknown("MUTATION_TRANSPORT_FAILED");
      }
      persist();
    });
  }
  async function drain(allowBootstrap = false) {
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline) {
      if (
        !trackedTasks.size &&
        run.requests.every(
          (e) =>
            e.state === "settled" ||
            (allowBootstrap && isUnknownBootstrap(e, state.url)) ||
            e.disposition === "quiesced-and-state-verified",
        )
      )
        return;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw localFailure("NETWORK_NOT_DRAINED");
  }
  async function api(page, endpoint, method = "GET") {
    return bounded(
      page.evaluate(
        async ({ endpoint, method }) => {
          const response = await fetch(endpoint, {
            method,
            credentials: "same-origin",
            cache: "no-store",
            signal: AbortSignal.timeout(15000),
            headers: {
              accept: "application/json",
              ...(method === "POST"
                ? { "content-type": "application/json" }
                : {}),
            },
            ...(method === "POST" ? { body: "{}" } : {}),
          });
          return { status: response.status, body: await response.json() };
        },
        { endpoint, method },
      ),
    );
  }
  async function database() {
    const connection = postgres(state.database, {
      max: 1,
      prepare: false,
      connect_timeout: 5,
      idle_timeout: 5,
      connection: {
        default_transaction_read_only: "on",
        statement_timeout: 10000,
      },
    });
    try {
      return await connection.begin("read only", async (sql) => {
        const actors =
          await sql`select id::text,clerk_user_id,email from users order by clerk_user_id`;
        const preferences =
          await sql`select user_id::text,selected_workspace_id::text,version from identity_preferences order by user_id`;
        const required = [
          "identity_workspaces",
          "identity_memberships",
          "identity_workspace_preferences",
          "identity_member_preferences",
          "identity_operations",
          "identity_audit_events",
          "billing_pilot_grants",
          "billing_pilot_actor_slots",
        ];
        const tables =
          await sql`select distinct table_name from information_schema.columns where table_schema='public' and table_name like 'billing_pilot_%' and column_name='workspace_id'`;
        const counts = {};
        for (const table of new Set([
          ...required,
          ...tables.map((t) => t.table_name),
        ])) {
          requireFact(/^[a-z_]+$/.test(table), "TABLE_IDENTIFIER");
          const [row] = await sql.unsafe(
            `select count(*)::int as count from "${table}"`,
          );
          counts[table] = row.count;
        }
        return { actors, preferences, counts };
      });
    } finally {
      await connection.end({ timeout: 5 });
    }
  }
  async function snapshot(label, expected) {
    await drain(true);
    const value = await bounded(database(), 30000);
    assertZeroState(value, expected);
    run.snapshots.push({ label, database: value });
    return value;
  }
  async function captureSession(page, actor) {
    const observed = await bounded(
      page.evaluate(() => ({
        userId: globalThis.Clerk?.user?.id || null,
        sessionId: globalThis.Clerk?.session?.id || null,
      })),
    );
    requireFact(
      observed.userId === actor.userId && observed.sessionId,
      "SESSION_SUBJECT",
    );
    if (!actor.sessions.includes(observed.sessionId)) {
      actor.sessions.push(observed.sessionId);
      await persist();
    }
    const session = await bounded(
      clerk.sessions.getSession(observed.sessionId),
    );
    requireFact(
      ownedSession(session, actor) &&
        session.id === observed.sessionId &&
        session.status === "active",
      "SESSION_OWNERSHIP",
    );
    if (!actor.sessions.includes(session.id)) {
      actor.sessions.push(session.id);
      await persist();
    }
    return session.id;
  }
  async function ensureOrg(actor) {
    if (actor.organizationId) return false;
    actor.organizationName = `Session ${actor.purpose} ${randomUUID()}`;
    await authEffect(
      "create-owned-organization",
      actor,
      () =>
        clerk.organizations.createOrganization({
          name: actor.organizationName,
          createdBy: actor.userId,
        }),
      async (org) => {
        requireFact(
          org.id && org.createdBy === actor.userId,
          "ORGANIZATION_OWNERSHIP",
        );
        actor.organizationId = org.id;
        actor.organizationOwnerId = actor.userId;
      },
    );
    return true;
  }
  async function finishAuth(page, actor, allowOrganizationReload = false) {
    const step = (name, operation) =>
      authCompletionStep(run, name, persist, operation);
    const completion = async () =>
      authCompletionState(
        await page.evaluate(() => ({
          loaded: globalThis.Clerk?.loaded === true,
          userId: globalThis.Clerk?.session?.user?.id ?? null,
          status: globalThis.Clerk?.session?.status ?? null,
          task: globalThis.Clerk?.session?.currentTask?.key ?? null,
        })),
        actor.userId,
      );
    try {
      await step("completion-poll", () =>
        expect.poll(completion, { timeout: 30000 }).not.toBe(null),
      );
      const observed = await step("completion-read", completion);
      requireFact(observed !== null, "AUTH_COMPLETION_CHANGED");
      if (observed === "organization-task") {
        actor.organizationTaskObserved = true;
        const created = await step("organization-create", () =>
          ensureOrg(actor),
        );
        if (created && allowOrganizationReload) {
          const readPending = () =>
            bounded(
              page.evaluate(() => ({
                loaded: globalThis.Clerk?.loaded === true,
                sessionId: globalThis.Clerk?.session?.id ?? null,
                userId: globalThis.Clerk?.session?.user?.id ?? null,
                status: globalThis.Clerk?.session?.status ?? null,
                task: globalThis.Clerk?.session?.currentTask?.key ?? null,
              })),
              30000,
            );
          const route = page.url();
          const before = await step("organization-reload-check", async () => {
            const current = await readPending();
            const url = new URL(route);
            requireFact(
              url.origin === state.url &&
                (url.pathname === "/sign-up" ||
                  url.pathname.startsWith("/sign-up/")) &&
                actor.organizationId &&
                actor.organizationOwnerId === actor.userId &&
                typeof current.sessionId === "string" &&
                current.sessionId.length > 0 &&
                authCompletionState(current, actor.userId) ===
                  "organization-task",
              "ORGANIZATION_RELOAD_PRECONDITION",
            );
            actor.organizationTaskSessionId = current.sessionId;
            return current;
          });
          await step("organization-reload", async () => {
            await durableAuthBarrier();
            await drain();
            requireFact(
              page.url() === route,
              "ORGANIZATION_RELOAD_ROUTE_CHANGED",
            );
            await bounded(
              page.reload({ timeout: 30000, waitUntil: "domcontentloaded" }),
              30000,
            );
          });
          await step("organization-reload-continuity", async () => {
            await bounded(
              page.waitForFunction(
                () => globalThis.Clerk?.loaded === true,
                null,
                { timeout: 30000 },
              ),
              30000,
            );
            const after = await readPending();
            requireFact(
              page.url() === route &&
                after.sessionId === before.sessionId &&
                authCompletionState(after, actor.userId) ===
                  "organization-task",
              "ORGANIZATION_RELOAD_CONTINUITY",
            );
          });
        }
        const choice = page.getByText(actor.organizationName, { exact: true });
        await step("organization-choice-visible", () =>
          expect(choice).toBeVisible(),
        );
        await step("organization-choice-click", async () => {
          await durableAuthBarrier();
          await choice.click();
        });
      }
      await step("active-session-poll", () =>
        expect
          .poll(
            () =>
              page.evaluate(() => globalThis.Clerk?.session?.status || null),
            { timeout: 30000 },
          )
          .toBe("active"),
      );
      await step("session-capture", () => captureSession(page, actor));
      await step("workspace-navigation", async () => {
        await durableAuthBarrier();
        await page.goto(`${state.url}/settings/workspaces`);
      });
      await step("workspace-heading", () =>
        expect(
          page.getByRole("heading", { name: "Your workspaces", exact: true }),
        ).toBeVisible(),
      );
    } catch (error) {
      run.authCompletionProbe = await readAuthCompletionProbe(
        page,
        actor,
        state.url,
        track,
      );
      // A diagnostic write failure must not replace the original failed await.
      try {
        await persist();
      } catch {
        /* persist already marks its unknown ledger failure. */
      }
      throw error;
    }
  }
  async function signIn(page, actor, setupClerkTestingToken) {
    const effect = {
      kind: "ui-sign-in",
      actor: actor.purpose,
      state: "pending",
    };
    run.authEffects.push(effect);
    await durableAuthBarrier();
    fixtureProvisioningUnknown = true;
    await bounded(setupClerkTestingToken({ page }));
    await page.goto(`${state.url}/sign-in`);
    await page
      .getByRole("textbox", { name: /email address/i })
      .fill(actor.email);
    await durableAuthBarrier();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.getByRole("textbox", { name: /password/i }).fill(actor.password);
    await durableAuthBarrier();
    await page.getByRole("button", { name: /^(?:Continue|Sign in)$/i }).click();
    const otp = page.getByRole("textbox", {
      name: "Enter verification code",
      exact: true,
    });
    await expect
      .poll(
        async () =>
          !page.url().includes("/sign-in") ||
          (await otp.isVisible().catch(() => false)) ||
          (actor.organizationName &&
            (await page
              .getByText(actor.organizationName, { exact: true })
              .isVisible()
              .catch(() => false))),
        { timeout: 30000 },
      )
      .toBe(true);
    if (await otp.isVisible().catch(() => false)) {
      const expectedAttemptId = await page.evaluate(
        () => globalThis.Clerk?.client?.signIn?.id || null,
      );
      const { isPreparedClerkEmailCode } = await import(
        pathToFileURL(
          path.join(toolsDir, "scripts/clerk-email-code-readiness.mjs"),
        ).href
      );
      await page.waitForFunction(
        isPreparedClerkEmailCode,
        { expectedIdentifier: actor.email, expectedAttemptId },
        { timeout: 15000 },
      );
      await durableAuthBarrier();
      await otp.fill("424242");
    }
    await finishAuth(page, actor);
    effect.state = "known";
    await persist();
    fixtureProvisioningUnknown = false;
  }
  async function assertCurrent(page, actor) {
    await captureSession(page, actor);
    const response = await api(page, "/api/identity/me");
    requireFact(
      response.status === 200 &&
        response.body?.data?.actor?.id &&
        response.body.data.selectedWorkspaceId === null,
      "ME_EMPTY_SUBJECT",
    );
    if (actor.actorId)
      requireFact(
        actor.actorId === response.body.data.actor.id,
        "RETURNING_ACTOR_CHANGED",
      );
    actor.actorId = response.body.data.actor.id;
    await persist();
    const listed = await api(page, "/api/identity/workspaces");
    requireFact(
      listed.status === 200 &&
        Array.isArray(listed.body?.data?.items) &&
        listed.body.data.items.length === 0,
      "WORKSPACES_NOT_EMPTY",
    );
  }
  async function safeVisual(page, actor, label) {
    requireFact(
      new URL(page.url()).origin === state.url &&
        new URL(page.url()).pathname === "/settings/workspaces",
      "VISUAL_SCOPE",
    );
    requireFact(
      (await page.evaluate(() => globalThis.Clerk?.user?.id || null)) ===
        actor.userId,
      "VISUAL_SUBJECT",
    );
    await page.screenshot({
      path: path.join(evidence, `${label}.png`),
      fullPage: true,
      mask: [
        page.locator("input"),
        page.getByText(actor.email, { exact: true }),
      ],
    });
    await chmod(path.join(evidence, `${label}.png`), 0o600);
  }
  async function repeatBootstrap(page, actor) {
    const response = await api(page, "/api/identity/bootstrap", "POST");
    requireFact(
      response.status === 200 &&
        response.body?.data?.actor?.id === actor.actorId &&
        response.body.data.selectedWorkspaceId === null &&
        response.body.data.workspaces.length === 0,
      "REPEAT_BOOTSTRAP",
    );
    run.stages.push({
      id: `observed-repeat-${actor.purpose}`,
      status: "passed",
    });
  }
  async function signup(page, actor, setupClerkTestingToken) {
    const existing = await bounded(
      clerk.users.getUserList({ emailAddress: [actor.email], limit: 2 }),
    );
    requireFact(
      existing.totalCount === 0 && existing.data.length === 0,
      "SIGNUP_EMAIL_ALREADY_PRESENT",
    );
    await durableAuthBarrier();
    await bounded(setupClerkTestingToken({ page }));
    await page.goto(state.url);
    await page.getByRole("link", { name: "Get started", exact: true }).click();
    await waitForSignupEntry(page, state.url, bounded, (probe) => {
      run.signupEntry = probe;
    });
    for (const [name, value] of [
      ["emailAddress", actor.email],
      ["password", actor.password],
      ["firstName", "Slowlane"],
      ["lastName", "Synthetic"],
      ["username", `session${randomUUID().replaceAll("-", "")}`],
    ]) {
      const input = page.locator(`input[name="${name}"]`);
      if (await input.isVisible().catch(() => false)) await input.fill(value);
      else if (name === "emailAddress")
        throw localFailure("SIGNUP_EMAIL_FIELD_MISSING");
    }
    requireFact(
      !(await page
        .locator('input[name="phoneNumber"]')
        .isVisible()
        .catch(() => false)) &&
        !(await page
          .locator('input[name="legalAccepted"]')
          .isVisible()
          .catch(() => false)),
      "SIGNUP_UNSUPPORTED_REQUIREMENT",
    );
    const effect = {
      kind: "ui-signup",
      actor: actor.purpose,
      state: "pending",
    };
    run.authEffects.push(effect);
    fixtureProvisioningUnknown = true;
    await persist();
    await durableAuthBarrier();
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    const deadline = Date.now() + 45000;
    let filled = false;
    while (Date.now() < deadline) {
      const s = await bounded(
        page.evaluate(() => {
          const s = globalThis.Clerk?.client?.signUp,
            v = s?.verifications?.emailAddress;
          return {
            id: s?.id,
            emailAddress: s?.emailAddress,
            status: s?.status,
            unverifiedFields: s?.unverifiedFields,
            createdUserId: s?.createdUserId,
            createdSessionId: s?.createdSessionId,
            userId: globalThis.Clerk?.user?.id,
            verifications: {
              emailAddress: {
                strategy: v?.strategy,
                status: v?.status,
                error: v?.error === null ? null : "present",
                expireAt:
                  v?.expireAt instanceof Date ? v.expireAt.getTime() : null,
              },
            },
          };
        }),
      );
      if (s.id) {
        requireFact(
          !actor.signupAttemptId || actor.signupAttemptId === s.id,
          "SIGNUP_ATTEMPT_CHANGED",
        );
        if (!actor.signupAttemptId) {
          actor.signupAttemptId = s.id;
          await persist();
        }
      }
      if (s.createdUserId || s.userId) {
        const id = s.createdUserId || s.userId;
        requireFact(
          !actor.userId || actor.userId === id,
          "SIGNUP_SUBJECT_CHANGED",
        );
        actor.userId = id;
        if (s.createdSessionId && !actor.sessions.includes(s.createdSessionId))
          actor.sessions.push(s.createdSessionId);
        await persist();
        const user = await bounded(clerk.users.getUser(id));
        requireFact(
          user.id === id &&
            user.emailAddresses.some(
              (e) =>
                e.emailAddress === actor.email &&
                e.verification?.status === "verified",
            ),
          "SIGNUP_OWNERSHIP",
        );
        actor.userId = id;
        if (s.createdSessionId && !actor.sessions.includes(s.createdSessionId))
          actor.sessions.push(s.createdSessionId);
        effect.state = "known";
        await persist();
        fixtureProvisioningUnknown = false;
        await finishAuth(page, actor, true);
        return;
      }
      if (
        !filled &&
        signupEmailPrepared(s, actor.email, actor.signupAttemptId)
      ) {
        actor.signupAttemptId = s.id;
        await persist();
        const otp = page.getByRole("textbox", {
          name: "Enter verification code",
          exact: true,
        });
        await expect(otp).toBeVisible();
        await durableAuthBarrier();
        await otp.fill("424242");
        filled = true;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    throw localFailure("SIGNUP_UNRESOLVED");
  }
  async function freeze() {
    requireFact(
      browser.contexts().length === 2 &&
        contexts.every(
          (c, i) => c.pages().length === 1 && c.pages()[0] === pages[i],
        ),
      "UNOWNED_SURFACE",
    );
    for (const page of pages) await page.goto("about:blank");
    frozen = true;
    run.surfaceFreezeProof = await attestFrozenSurfaces();
    await drain(true);
    requireFact(
      !mutationUnknown && !fixtureProvisioningUnknown && !lifecycleUnknown,
      "FREEZE_UNKNOWN",
    );
    run.freeze = {
      pages: 2,
      contexts: 2,
      page: "about:blank",
      dedicatedWorkers: 0,
      serviceWorkers: 0,
    };
  }
  try {
    await mkdir(evidence, { recursive: true, mode: 0o700 });
    await chmod(evidence, 0o700);
    state = JSON.parse(await readFile(runPath, "utf8"));
    requireFact(
      state.revision === process.env.IDENTITY_SESSION_EXPECTED_REVISION &&
        !state.cleaned,
      "SOURCE_PIN",
    );
    lifecycle("init");
    requireFact(
      process.env.SLOWLANE_E2E_CLERK_ENV_FILE ===
        "/Users/mf/dev/fastlane-proj/apps/web/.env.local",
      "CLERK_ENV_PATH",
    );
    process.chdir(toolsDir);
    const { loadAppEnvironment } = await import(
      pathToFileURL(path.join(toolsDir, "scripts/env.mjs")).href
    );
    loadAppEnvironment();
    requireFact(
      process.env.CLERK_SECRET_KEY?.startsWith("sk_test_") &&
        process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_"),
      "TEST_KEYS_REQUIRED",
    );
    const frontend = Buffer.from(
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY.slice("pk_test_".length),
      "base64",
    )
      .toString("utf8")
      .replace(/\$$/, "");
    requireFact(
      /^[a-z0-9.-]+\.clerk\.accounts\.dev$/.test(frontend),
      "CLERK_TEST_FRONTEND",
    );
    clerkFrontendOrigin = `https://${frontend}`;
    run.protectConfiguration = await readProtectConfiguration(
      clerkFrontendOrigin,
      createHash("sha256")
        .update(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY)
        .digest("hex"),
    );
    await privateJson(
      path.join(evidence, "protect-configuration.json"),
      run.protectConfiguration,
      true,
    );
    clerk = createClerkClient({
      secretKey: process.env.CLERK_SECRET_KEY,
      telemetry: { disabled: true },
    });
    fixturePath = path.join(state.scratch, "clerk-fixtures.json");
    await privateJson(
      fixturePath,
      { actors, authEffects: [], requests: [] },
      true,
    );
    fixtureClaimed = true;
    await snapshot("empty-baseline", []);
    process.env.CLERK_PUBLISHABLE_KEY =
      process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
    const {
      clerkSetup,
      setupClerkTestingToken,
    } = require("@clerk/testing/playwright");
    await bounded(clerkSetup());
    requireFact(
      path.isAbsolute(process.env.CHROMIUM_EXECUTABLE_PATH || ""),
      "EXACT_BROWSER_REQUIRED",
    );
    requireFact(
      (await realpath(process.env.CHROMIUM_EXECUTABLE_PATH)) ===
        (await realpath(
          "/tmp/slowlane-e2e-playwright-20261105/chromium-1248/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing",
        )),
      "UNREVIEWED_BROWSER_PATH",
    );
    browser = await chromium.launch({
      headless: true,
      executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
      args: await sessionChromiumArgs(),
    });
    for (let i = 0; i < 2; i++) {
      const c = await browser.newContext({ serviceWorkers: "block" });
      const p = await c.newPage();
      p.setDefaultTimeout(30000);
      contexts.push(c);
      pages.push(p);
      attachLedger(c, i === 0 ? "signup-A" : "second-B");
    }
    await startSurfaceObserver();
    const [a, b] = actors,
      [pa, pb] = pages;
    failureStage = "signup-A";
    await signup(pa, a, setupClerkTestingToken);
    await assertCurrent(pa, a);
    await snapshot("first-A", [a]);
    await safeVisual(pa, a, "first-A");
    run.stages.push({ id: "actual-ui-signup-A", status: "passed" });
    failureStage = "repeat-A";
    const repeatUrl = pa.url();
    requireFact(
      new URL(repeatUrl).origin === state.url &&
        new URL(repeatUrl).pathname === "/settings/workspaces",
      "REPEAT_ROUTE",
    );
    const repeatSessionId = await captureSession(pa, a);
    await bounded(pa.reload({ timeout: 30000 }), 30000);
    await bounded(
      pa.waitForFunction(
        ({ userId, sessionId }) =>
          globalThis.Clerk?.loaded === true &&
          globalThis.Clerk?.user?.id === userId &&
          globalThis.Clerk?.session?.status === "active" &&
          globalThis.Clerk?.session?.id === sessionId,
        { userId: a.userId, sessionId: repeatSessionId },
        { timeout: 30000 },
      ),
      30000,
    );
    requireFact(pa.url() === repeatUrl, "REPEAT_ROUTE_CHANGED");
    await assertCurrent(pa, a);
    await repeatBootstrap(pa, a);
    await snapshot("repeat-A", [a]);
    failureStage = "revoke-A";
    const oldSession = await captureSession(pa, a);
    await authEffect(
      "revoke-actual-session",
      a,
      () => clerk.sessions.revokeSession(oldSession),
      async (session) => {
        requireFact(
          ownedSession(session, a) &&
            session.id === oldSession &&
            session.status === "revoked",
          "REVOKE_RESULT",
        );
      },
    );
    const revoked = await bounded(clerk.sessions.getSession(oldSession));
    requireFact(
      ownedSession(revoked, a) && revoked.status === "revoked",
      "REVOKE_READBACK",
    );
    const began = Date.now();
    run.revocationTimeline = [];
    let denied = false;
    while (Date.now() - began < 120000) {
      const remaining = 120000 - (Date.now() - began);
      if (remaining < 16000) break;
      const response = await api(pa, "/api/identity/me");
      run.revocationTimeline.push({
        elapsedMs: Date.now() - began,
        status: response.status,
      });
      if (response.status === 401) {
        denied = true;
        break;
      }
      requireFact(
        response.status === 200 && response.body?.data?.actor?.id === a.actorId,
        "REVOKE_UNEXPECTED_RESPONSE",
      );
      await new Promise((r) => setTimeout(r, 1000));
    }
    requireFact(denied, "REVOKE_DENIAL_TIMEOUT");
    await verifyRevocationUi({
      page: pa,
      actor: a,
      origin: state.url,
      run,
      persist,
      expect,
      observe: track,
    });
    run.revocationUi = {
      clerkLoadedSignedOut: true,
      resolvedSignInSurfaceVisible: true,
      readyWorkspaceHeadingAbsent: true,
    };
    await snapshot("revoked-A", [a]);
    run.stages.push({ id: "actual-session-revocation-401", status: "passed" });
    failureStage = "return-A";
    await signIn(pa, a, setupClerkTestingToken);
    requireFact(
      (await captureSession(pa, a)) !== oldSession,
      "SESSION_NOT_REPLACED",
    );
    await assertCurrent(pa, a);
    await repeatBootstrap(pa, a);
    await snapshot("return-A", [a]);
    run.stages.push({
      id: "return-A-new-session-same-actor",
      status: "passed",
    });
    failureStage = "second-B";
    await authEffect(
      "create-second-user",
      b,
      () =>
        clerk.users.createUser({
          emailAddress: [b.email],
          emailAddressIdentificationStatus: ["verified"],
          password: b.password,
          firstName: "Slowlane",
          lastName: "Synthetic",
        }),
      async (user) => {
        requireFact(
          user.id &&
            user.emailAddresses.some((e) => e.emailAddress === b.email),
          "SECOND_USER_OWNERSHIP",
        );
        b.userId = user.id;
      },
    );
    await ensureOrg(b);
    await signIn(pb, b, setupClerkTestingToken);
    await assertCurrent(pb, b);
    requireFact(
      a.userId !== b.userId && a.actorId !== b.actorId,
      "SECOND_ACTOR_DISTINCT",
    );
    await repeatBootstrap(pb, b);
    const secondUrl = pb.url();
    requireFact(
      new URL(secondUrl).origin === state.url &&
        new URL(secondUrl).pathname === "/settings/workspaces",
      "SECOND_ROUTE",
    );
    const secondSessionId = await captureSession(pb, b);
    await bounded(pb.reload({ timeout: 30000 }), 30000);
    await bounded(
      pb.waitForFunction(
        ({ userId, sessionId }) =>
          globalThis.Clerk?.loaded === true &&
          globalThis.Clerk?.user?.id === userId &&
          globalThis.Clerk?.session?.status === "active" &&
          globalThis.Clerk?.session?.id === sessionId,
        { userId: b.userId, sessionId: secondSessionId },
        { timeout: 30000 },
      ),
      30000,
    );
    requireFact(pb.url() === secondUrl, "SECOND_ROUTE_CHANGED");
    await assertCurrent(pb, b);
    await assertCurrent(pa, a);
    await snapshot("two-actors", [a, b]);
    await safeVisual(pa, a, "return-A");
    await safeVisual(pb, b, "second-B");
    run.stages.push({
      id: "two-distinct-zero-workspace-actors",
      status: "passed",
    });
    failureStage = "stopped-proof";
    await freeze();
    lifecycle("stop");
    const final = await snapshot("stopped-final", actors);
    const stopBytes = await readFile(path.join(evidence, "session-stop.json"));
    const proof = {
      status: "verified-while-stopped",
      revision: state.revision,
      stopSha256: createHash("sha256").update(stopBytes).digest("hex"),
      actors: actors.map(({ userId, actorId, email }) => ({
        userId,
        actorId,
        email,
      })),
      database: final,
      freeze: run.freeze,
      surfaceObserver: run.surfaceFreezeProof,
      protectConfiguration: run.protectConfiguration,
      protectLoaders: run.protectLoaders,
      requests: run.requests.map((e) => ({ ...e })),
      authEffects: run.authEffects,
    };
    await privateJson(path.join(evidence, "session-state.json"), proof, true);
    lifecycle("verify");
    stoppedVerified = true;
    for (const entry of run.requests)
      if (isUnknownBootstrap(entry, state.url))
        entry.disposition = "quiesced-and-state-verified";
    await persist();
    await drain();
    run.status = "passed";
  } catch (error) {
    run.failedStage = failureStage;
    run.error = {
      reasonCode: safeErrorCode(error),
    };
  } finally {
    observerClosingAllowed = stoppedVerified && !mutationUnknown;
    for (const context of contexts)
      try {
        await bounded(context.close(), 10000);
      } catch {
        markMutationUnknown("CONTEXT_CLOSE_FAILED");
      }
    if (browser)
      try {
        await bounded(browser.close(), 10000);
      } catch {
        markMutationUnknown("BROWSER_CLOSE_FAILED");
      }
    if (
      stoppedVerified &&
      !mutationUnknown &&
      !fixtureProvisioningUnknown &&
      !lifecycleUnknown
    ) {
      try {
        for (const actor of actors) {
          for (const id of actor.sessions) {
            const session = await bounded(
              deleteExact(clerk.sessions.getSession(id)),
            );
            if (!session.alreadyAbsent)
              requireFact(
                ownedSession(session, actor),
                "CLEANUP_SESSION_OWNERSHIP",
              );
            if (session.status === "active")
              await authEffect(
                "cleanup-session",
                actor,
                () => clerk.sessions.revokeSession(id),
                async (s) =>
                  requireFact(
                    ownedSession(s, actor) && s.status === "revoked",
                    "CLEANUP_REVOKE",
                  ),
              );
          }
          if (actor.organizationId) {
            requireFact(
              actor.organizationOwnerId === actor.userId &&
                actor.organizationId,
              "CLEANUP_ORG_OWNERSHIP",
            );
            await authEffect(
              "cleanup-organization",
              actor,
              () =>
                deleteExact(
                  clerk.organizations.deleteOrganization(actor.organizationId),
                ),
              async () => {
                actor.organizationDeleted = true;
              },
            );
          } else {
            requireFact(
              actor.organizationOwnerId === null &&
                !run.authEffects.some(
                  (e) =>
                    e.actor === actor.purpose &&
                    e.kind === "create-owned-organization",
                ),
              "CLEANUP_ORG_UNRECORDED",
            );
          }
          await authEffect(
            "cleanup-user",
            actor,
            () => deleteExact(clerk.users.deleteUser(actor.userId)),
            async () => {
              actor.userDeleted = true;
            },
          );
        }
        await drain();
        requireFact(
          !fixtureProvisioningUnknown && !mutationUnknown,
          "CLEANUP_UNKNOWN",
        );
        await rm(fixturePath);
        lifecycle("cleanup");
        run.cleanup = { clerk: "passed", local: "passed" };
      } catch {
        run.status = "failed";
        run.cleanup = { clerk: "preserved-unknown", local: "preserved" };
      }
    } else {
      run.status = "failed";
      run.cleanup = { clerk: "quarantined", local: "preserved" };
    }
    try {
      await drain(true);
    } catch {
      run.status = "failed";
      run.pendingTaskCount = trackedTasks.size;
    }
    if (fixtureClaimed && run.cleanup.clerk !== "passed") {
      try {
        await persist();
      } catch {
        run.ledgerPersistenceFailed = true;
      }
    }
    run.status =
      run.status === "passed" && !mutationUnknown ? "passed" : "failed";
    await privateJson(
      path.join(evidence, "identity-session-bootstrap-result.json"),
      run,
    );
  }
  if (run.status !== "passed") process.exitCode = 1;
}
if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await main().catch(() => {
    process.stderr.write("IDENTITY_SESSION_HELPER_FAILED\n");
    process.exitCode = 1;
  });
