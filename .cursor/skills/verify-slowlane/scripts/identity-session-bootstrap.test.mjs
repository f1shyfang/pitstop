import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import {
  safeSdkFailure,
  assertZeroState,
  cacheActionProjection,
  cacheActionTransport,
  isUnknownBootstrap,
  mutationEndpointCategory,
  ownedSession,
  privateExternalEndpoint,
  protectConfiguration,
  protectLoaderObservation,
  protectReportBinding,
  readProtectConfiguration,
  signupEmailPrepared,
} from "./identity-session-bootstrap.mjs";

const email = "owned+clerk_test@example.com",
  attempt = "attempt-owned";
const signup = () => ({
  id: attempt,
  emailAddress: email,
  status: "missing_requirements",
  unverifiedFields: ["email_address"],
  verifications: {
    emailAddress: {
      strategy: "email_code",
      status: "unverified",
      error: null,
      expireAt: 2000,
    },
  },
});
test("actual signup readiness shape is distinct from sign-in", () => {
  assert.equal(signupEmailPrepared(signup(), email, attempt, 1000), true);
});
for (const [label, edit] of [
  ["wrong attempt", (s) => (s.id = "other")],
  ["wrong email", (s) => (s.emailAddress = "other+clerk_test@example.com")],
  ["signin status", (s) => (s.status = "needs_client_trust")],
  ["no unverified email", (s) => (s.unverifiedFields = [])],
  [
    "wrong strategy",
    (s) => (s.verifications.emailAddress.strategy = "email_link"),
  ],
  ["not prepared", (s) => (s.verifications.emailAddress.status = null)],
  ["error", (s) => (s.verifications.emailAddress.error = {})],
  ["expired", (s) => (s.verifications.emailAddress.expireAt = 500)],
  ["missing expiry", (s) => (s.verifications.emailAddress.expireAt = null)],
  ["completed", (s) => (s.status = "complete")],
])
  test(`signup rejects ${label}`, () => {
    const s = signup();
    edit(s);
    assert.equal(signupEmailPrepared(s, email, attempt, 1000), false);
  });
test("never permits non-test OTP or missing original attempt", () => {
  assert.equal(
    signupEmailPrepared(signup(), "real@example.com", attempt, 1000),
    false,
  );
  assert.equal(signupEmailPrepared(signup(), email, null, 1000), false);
});
const subjects = [
  { userId: "clerk-a", actorId: "actor-a", email },
  {
    userId: "clerk-b",
    actorId: "actor-b",
    email: "second+clerk_test@example.com",
  },
];
const zero = () => ({
  actors: subjects.map((a) => ({
    id: a.actorId,
    clerk_user_id: a.userId,
    email: a.email,
  })),
  preferences: subjects.map((a) => ({
    user_id: a.actorId,
    selected_workspace_id: null,
    version: 1,
  })),
  counts: Object.fromEntries(
    [
      "identity_workspaces",
      "identity_memberships",
      "identity_workspace_preferences",
      "identity_member_preferences",
      "identity_operations",
      "identity_audit_events",
      "billing_pilot_grants",
      "billing_pilot_actor_slots",
    ].map((t) => [t, 0]),
  ),
});
test("two exact distinct subjects with no implicit tenants", () =>
  assert.doesNotThrow(() => assertZeroState(zero(), subjects)));
for (const [label, edit] of [
  ["extra actor", (s) => s.actors.push({ ...s.actors[0] })],
  ["extra preference", (s) => s.preferences.push({ ...s.preferences[0] })],
  ["actor swap", (s) => (s.actors[0].clerk_user_id = "clerk-b")],
  ["wrong mirror", (s) => (s.actors[0].email = "other")],
  [
    "selected workspace",
    (s) => (s.preferences[0].selected_workspace_id = "workspace"),
  ],
  ["workspace created", (s) => (s.counts.identity_workspaces = 1)],
  ["grant created", (s) => (s.counts.billing_pilot_grants = 1)],
  ["missing count", (s) => delete s.counts.identity_memberships],
])
  test(`zero state rejects ${label}`, () => {
    const s = zero();
    edit(s);
    assert.throws(() => assertZeroState(s, subjects));
  });
test("only exact empty bootstrap may retain unobserved outcome", () => {
  const e = {
    origin: "http://local",
    method: "POST",
    path: "/api/identity/bootstrap",
    validEmptyBody: true,
    state: "unobserved",
    status: null,
    transport: "awaiting-finish",
  };
  assert.equal(isUnknownBootstrap(e, "http://local"), true);
  for (const change of [
    { origin: "external-auth" },
    { path: "/other" },
    { validEmptyBody: false },
    { status: 500 },
    { state: "unknown" },
    { transport: "failed" },
  ])
    assert.equal(
      isUnknownBootstrap({ ...e, ...change }, "http://local"),
      false,
    );
});
test("session must belong to exact recorded subject", () => {
  assert.equal(
    ownedSession(
      { id: "session", userId: "clerk-a", status: "active" },
      subjects[0],
    ),
    true,
  );
  assert.equal(
    ownedSession(
      { id: "session", userId: "clerk-b", status: "active" },
      subjects[0],
    ),
    false,
  );
  assert.equal(
    ownedSession({ userId: "clerk-a", status: "active" }, subjects[0]),
    false,
  );
});
// Test-only isolation of observer declarations; production never evaluates source.
const source = await readFile(
  new URL("./identity-session-bootstrap.mjs", import.meta.url),
  "utf8",
);
const observer = source.slice(
  source.indexOf("// Dedicated and nested workers"),
  source.indexOf("  function attachLedger"),
);
function sandbox() {
  const reasons = [],
    env = {
      run: {},
      frozen: false,
      mutationUnknown: false,
      markMutationUnknown: (code) => {
        reasons.push(code);
        env.mutationUnknown = true;
      },
      pages: [{ workers: () => [] }, { workers: () => [] }],
      contexts: [{ serviceWorkers: () => [] }, { serviceWorkers: () => [] }],
      setTimeout,
    };
  vm.createContext(env);
  vm.runInContext(
    observer +
      "\nownedPages.set('page-a','context-a');ownedPages.set('page-b','context-b');workerObservation.startedBeforeNavigation=true;",
    env,
  );
  return { env, reasons };
}
test("exact registry permits only declared page/context pairs", () => {
  const { env, reasons } = sandbox();
  env.observeTarget({
    targetId: "page-a",
    browserContextId: "context-a",
    type: "page",
  });
  env.observeTarget({
    targetId: "page-b",
    browserContextId: "context-b",
    type: "page",
  });
  assert.equal(reasons.length, 0);
  env.observeTarget({
    targetId: "page-a",
    browserContextId: "context-b",
    type: "page",
  });
  assert.ok(reasons.includes("TARGET_OWNERSHIP_AMBIGUOUS"));
});
for (const type of ["shared_worker", "service_worker", "browser_ui"])
  test(`sticky rejection of ${type}`, () => {
    const { env, reasons } = sandbox();
    env.observeTarget({
      targetId: "unsupported",
      browserContextId: "context-a",
      type,
    });
    env.observeTargetClosed("unsupported");
    assert.ok(reasons.includes("UNSUPPORTED_TARGET"));
    assert.equal(env.mutationUnknown, true);
  });
test("observer loss cannot be erased by later inventory", () => {
  const { env, reasons } = sandbox();
  env.surfaceLost();
  assert.equal(env.mutationUnknown, true);
  assert.ok(reasons.includes("SURFACE_OBSERVER_LOST"));
});
test("no production runtime evaluation, fixture auth injection or workspace mutation", () => {
  assert.doesNotMatch(
    source,
    /\beval\(|runInNewContext|runInContext|sessions\.createSession|sessions\.getToken|\.addCookies\(/,
  );
  assert.match(source, /getSession\(oldSession\)/);
  assert.match(source, /IDENTITY_SESSION_EXPECTED_REVISION/);
});

test("unknown Backend creation is recorded once and never retried or made cleanup-ready", async () => {
  const fragment = source.slice(
    source.indexOf("async function authEffect("),
    source.indexOf("async function deleteExact("),
  );
  const env = {
    safeSdkFailure,
    run: { authEffects: [] },
    fixtureProvisioningUnknown: false,
    persist: async () => {},
    durableAuthBarrier: async () => {},
    bounded: (p) => p,
  };
  vm.createContext(env);
  vm.runInContext(fragment, env);
  let calls = 0;
  await assert.rejects(
    env.authEffect(
      "create-second-user",
      { purpose: "second-B" },
      async () => {
        calls++;
        throw Error("controlled unknown");
      },
      async () => {},
    ),
  );
  assert.equal(calls, 1);
  assert.equal(env.fixtureProvisioningUnknown, true);
  assert.equal(env.run.authEffects[0].state, "pending");
});

const { resolvedSignedOut, localAuthMutation, safeErrorCode } = await import(
  "./identity-session-bootstrap.mjs"
);
test("loaded signed-out predicate rejects missing SDK, loading and stale identity", () => {
  assert.equal(
    resolvedSignedOut({ loaded: true, userId: null, sessionId: null }),
    true,
  );
  for (const value of [
    undefined,
    {},
    { loaded: false, userId: null, sessionId: null },
    { loaded: true, userId: "a", sessionId: null },
    { loaded: true, userId: null, sessionId: "old" },
    { loaded: true },
  ])
    assert.equal(resolvedSignedOut(value), false);
  assert.match(source, /resolvedSignInSurfaceVisible: true/);
  assert.match(source, /name: "Sign in to continue", exact: true/);
});
test("external messages never become diagnostic codes, even identical to a gate", () => {
  for (const message of [
    "SYNTHETIC_SENSITIVE_SENTINEL",
    "ZERO_SUBJECTS",
    "LEDGER_WRITE_FAILED",
  ])
    assert.equal(safeErrorCode(Error(message)), "UNCLASSIFIED_FAILURE");
  try {
    assertZeroState(null, []);
  } catch (error) {
    assert.equal(safeErrorCode(error), "ZERO_SUBJECTS");
  }
});
function persistenceHarness(failAt) {
  let writes = 0;
  const env = {
    actors: [],
    run: { authEffects: [], requests: [] },
    fixturePath: "synthetic",
    ledgerWrite: Promise.resolve(),
    mutationUnknown: false,
    fixtureProvisioningUnknown: false,
    privateJson: async () => {
      if (++writes === failAt) throw Error("synthetic disk failure");
    },
    track: (p) =>
      p.then(
        () => {},
        () => {},
      ),
    bounded: (p) => p,
    markMutationUnknown: () => {
      env.mutationUnknown = true;
    },
    localFailure: (code) => Error(code),
    requireFact: (ok, code) => {
      if (!ok) throw Error(code);
    },
  };
  vm.createContext(env);
  vm.runInContext(
    source.slice(
      source.indexOf("  function persist()"),
      source.indexOf("  async function deleteExact"),
    ),
    env,
  );
  return env;
}
test("pending write failure blocks effect and all subsequent effects", async () => {
  const env = persistenceHarness(1);
  let calls = 0;
  for (let i = 0; i < 2; i++)
    await assert.rejects(
      env.authEffect(
        "synthetic",
        {},
        async () => {
          calls++;
        },
        async () => {},
      ),
    );
  assert.equal(calls, 0);
  assert.equal(env.mutationUnknown, true);
});
test("post-result write failure keeps returned ownership and blocks next effect", async () => {
  const env = persistenceHarness(2);
  let calls = 0;
  const actor = { purpose: "signup-A" };
  await assert.rejects(
    env.authEffect(
      "synthetic",
      actor,
      async () => {
        calls++;
        return { id: "owned" };
      },
      async (r) => {
        actor.userId = r.id;
      },
    ),
  );
  await assert.rejects(
    env.authEffect(
      "next",
      actor,
      async () => {
        calls++;
      },
      async () => {},
    ),
  );
  assert.equal(calls, 1);
  assert.equal(actor.userId, "owned");
  assert.equal(env.fixtureProvisioningUnknown, true);
});
test("actual signup pending-write barrier cannot submit on ledger failure", async () => {
  const env = persistenceHarness(1);
  let clicks = 0;
  env.actor = { purpose: "signup-A" };
  env.page = {
    getByRole: () => ({
      click: async () => {
        clicks++;
      },
    }),
  };
  const start = source.indexOf(
    "    const effect = {",
    source.indexOf("  async function signup"),
  );
  const end = source.indexOf("    const deadline", start);
  await assert.rejects(
    vm.runInContext("(async()=>{" + source.slice(start, end) + "})()", env),
  );
  assert.equal(clicks, 0);
});
function ledgerHarness() {
  const handlers = {},
    env = {
      state: { url: "http://owned" },
      clerkFrontendOrigin: "https://auth.example",
      URL,
      frozen: false,
      run: { requests: [], protectLoaders: [] },
      persist: () => {},
      localAuthMutation,
      mutationEndpointCategory,
      privateExternalEndpoint,
      protectLoaderObservation,
      protectReportBinding,
      isUnknownBootstrap,
      markMutationUnknown: () => {
        env.unknown = true;
      },
    };
  vm.createContext(env);
  vm.runInContext(
    source.slice(
      source.indexOf("  function attachLedger"),
      source.indexOf("  async function drain"),
    ),
    env,
  );
  env.attachLedger({ on: (event, fn) => (handlers[event] = fn) }, "signup-A");
  return { env, handlers };
}
for (const pathname of ["/sign-in/client-trust", "/__clerk/v1/client"])
  test(`exact local auth ${pathname} requires observed completion`, () => {
    const { env, handlers } = ledgerHarness();
    const request = {
      method: () => "POST",
      url: () => "http://owned" + pathname,
      postData: () => null,
      failure: () => ({ errorText: "ERR_ABORTED" }),
    };
    handlers.request(request);
    assert.equal(env.unknown, undefined);
    assert.equal(env.run.requests[0].state, "unobserved");
    handlers.response({ request: () => request, status: () => 200 });
    assert.equal(env.run.requests[0].state, "unobserved");
    handlers.requestfinished(request);
    assert.equal(env.run.requests[0].state, "settled");
    assert.equal(env.unknown, undefined);
    const other = ledgerHarness();
    other.handlers.request(request);
    other.handlers.requestfailed(request);
    assert.equal(other.env.unknown, true);
    const failed = ledgerHarness();
    failed.handlers.request(request);
    failed.handlers.response({ request: () => request, status: () => 500 });
    assert.equal(failed.env.unknown, true);
  });
test("no broad same-origin auth prefix or method waiver", () => {
  for (const pathname of [
    "/sign-in/other",
    "/__clerk/v1/other",
    "/__clerk/v1/client/other",
    "/api/identity/workspaces",
  ]) {
    assert.equal(localAuthMutation("POST", pathname), false);
    const { env, handlers } = ledgerHarness();
    handlers.request({
      method: () => "POST",
      url: () => "http://owned" + pathname,
      postData: () => null,
    });
    assert.equal(env.unknown, true);
  }
  assert.equal(localAuthMutation("DELETE", "/__clerk/v1/client"), false);
});

const { authCompletionState } = await import(
  "./identity-session-bootstrap.mjs"
);
test("A organization creation requires actual owned pending organization task", () => {
  assert.equal(
    authCompletionState(
      { loaded: true, userId: "a", status: "active", task: null },
      "a",
    ),
    "active",
  );
  assert.equal(
    authCompletionState(
      {
        loaded: true,
        userId: "a",
        status: "pending",
        task: "choose-organization",
      },
      "a",
    ),
    "organization-task",
  );
  for (const state of [
    {
      loaded: false,
      userId: "a",
      status: "pending",
      task: "choose-organization",
    },
    {
      loaded: true,
      userId: "b",
      status: "pending",
      task: "choose-organization",
    },
    { loaded: true, userId: "a", status: "pending", task: "setup-mfa" },
    {
      loaded: true,
      userId: "a",
      status: "active",
      task: "choose-organization",
    },
    {},
  ])
    assert.equal(authCompletionState(state, "a"), null);
});

test("original immediate entry check reproduces delayed Next SPA navigation race", async () => {
  let url = "http://owned/";
  const page = { url: () => url, click: async () => {} };
  await page.click();
  assert.equal(new URL(page.url()).pathname.startsWith("/sign-up"), false);
  url = "http://owned/sign-up?synthetic=discarded";
  assert.equal(new URL(page.url()).pathname.startsWith("/sign-up"), true);
});

const { signupRouteCategory, waitForSignupEntry } = await import(
  "./identity-session-bootstrap.mjs"
);
function signupEntryPage({
  route = "http://owned/sign-up?discarded=synthetic",
  loaded = true,
  email = true,
  button = true,
  finalRoute = null,
} = {}) {
  let current = "http://owned/";
  const calls = [];
  return {
    calls,
    url: () => current,
    waitForURL: async (predicate) => {
      calls.push("route");
      await Promise.resolve();
      current = route;
      if (!predicate(new URL(current))) throw Error("synthetic route timeout");
    },
    waitForFunction: async (predicate) => {
      calls.push("loaded");
      if (
        !vm.runInNewContext("(" + predicate.toString() + ")()", {
          Clerk: loaded ? { loaded: true } : undefined,
        })
      )
        throw Error("synthetic loading timeout");
    },
    locator: () => ({
      waitFor: async () => {
        calls.push("email");
        if (!email) throw Error("synthetic field timeout");
      },
    }),
    getByRole: () => ({
      waitFor: async () => {
        calls.push("button");
        if (!button) throw Error("synthetic button timeout");
        if (finalRoute) current = finalRoute;
      },
    }),
  };
}
test("entry waits for delayed same-origin SPA route and positive loaded widget before fields", async () => {
  const page = signupEntryPage(),
    probes = [];
  await waitForSignupEntry(
    page,
    "http://owned",
    (p) => p,
    (p) => probes.push(p),
  );
  assert.deepEqual(page.calls, ["route", "loaded", "email", "button"]);
  assert.deepEqual(probes.at(-1), {
    route: "sign-up",
    phase: "ready",
    clerkLoaded: true,
    emailVisible: true,
    continueVisible: true,
  });
  assert.doesNotMatch(JSON.stringify(probes), /discarded|synthetic|http/);
});
for (const [name, options, code] of [
  ["landing", { route: "http://owned/" }, "SIGNUP_ROUTE_NOT_READY"],
  ["foreign", { route: "http://foreign/sign-up" }, "SIGNUP_ROUTE_NOT_READY"],
  [
    "lookalike path",
    { route: "http://owned/sign-up-other" },
    "SIGNUP_ROUTE_NOT_READY",
  ],
  ["unloaded SDK", { loaded: false }, "SIGNUP_WIDGET_NOT_READY"],
  ["missing email", { email: false }, "SIGNUP_WIDGET_NOT_READY"],
  ["missing Continue", { button: false }, "SIGNUP_WIDGET_NOT_READY"],
  [
    "route changed during widget wait",
    { finalRoute: "http://owned/sign-in" },
    "SIGNUP_WIDGET_NOT_READY",
  ],
])
  test(`entry rejects ${name} without form input or submit`, async () => {
    const page = signupEntryPage(options),
      probes = [];
    await assert.rejects(
      waitForSignupEntry(
        page,
        "http://owned",
        (p) => p,
        (p) => probes.push(p),
      ),
      (error) => safeErrorCode(error) === code,
    );
    assert.notEqual(probes.at(-1).phase, "ready");
  });
test("route diagnostic uses only closed categories and discards URL details", () => {
  for (const [value, category] of [
    ["http://owned/sign-up?secret=synthetic", "sign-up"],
    ["http://owned/sign-up/nested", "sign-up"],
    ["http://owned/sign-in", "sign-in"],
    ["http://owned/unrecognized-secret", "other"],
    ["invalid sensitive string", "invalid"],
  ])
    assert.equal(signupRouteCategory(value, "http://owned"), category);
});

test("fixed Clerk telemetry opt-out survives exact isolated env reconstruction without widening keys", () => {
  const script = `import ast,types
from pathlib import Path
root=ast.parse(Path(${JSON.stringify(new URL("./control.py", import.meta.url).pathname)}).read_text())
assignment=next(n for n in ast.walk(root) if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='env' for t in n.targets) and isinstance(n.value,ast.DictComp))
keys=next(ast.literal_eval(n.value) for n in ast.walk(root) if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='clerk_keys' for t in n.targets))
assert keys == ['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY', 'NEXT_PUBLIC_CLERK_SIGN_IN_URL', 'NEXT_PUBLIC_CLERK_SIGN_UP_URL', 'NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL', 'NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL']
flag='NEXT_PUBLIC_CLERK_TELEMETRY_DISABLED'
updates=[kw for n in ast.walk(root) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and isinstance(n.func.value,ast.Name) and n.func.value.id=='env' and n.func.attr=='update' for kw in n.keywords if kw.arg==flag]
assert len(updates)==1 and ast.literal_eval(updates[0].value)=='true'
for supplied in ['true','false','arbitrary-synthetic']:
 source={'PATH':'synthetic',flag:supplied,'UNRELATED_SECRET':'synthetic'}
 env=eval(compile(ast.Expression(assignment.value),'<pure reconstruction>','eval'),{'os':types.SimpleNamespace(environ=source)})
 env.update({k:v for k,v in source.items() if k in keys})
 assert flag not in env and 'UNRELATED_SECRET' not in env
 env[flag]=ast.literal_eval(updates[0].value)
 assert env[flag]=='true'
`;
  assert.equal(
    execFileSync("python3", ["-B", "-c", script], { encoding: "utf8" }),
    "",
  );
});
test("actual Backend constructor options disable telemetry explicitly", () => {
  const expression = source.match(
    /clerk = createClerkClient\(([\s\S]*?)\);/,
  )[1];
  const options = vm.runInNewContext("(" + expression + ")", {
    process: { env: { CLERK_SECRET_KEY: "synthetic-test-only" } },
  });
  assert.equal(options.telemetry.disabled, true);
  assert.equal(options.secretKey, "synthetic-test-only");
});
for (const [url, method, category] of [
  ["http://owned/api/identity/bootstrap", "POST", "owned-app"],
  ["https://auth.example/v1/client", "POST", "expected-clerk-frontend"],
  ["https://clerk-telemetry.com/v1/event", "POST", "clerk-telemetry-event"],
  [
    "https://clerk-telemetry.com/v1/logs?discarded=synthetic#discarded",
    "POST",
    "clerk-telemetry-logs",
  ],
  ["https://sub.clerk-telemetry.com/v1/event", "POST", "unexpected-external"],
  [
    "https://clerk-telemetry.com.evil.example/v1/event",
    "POST",
    "unexpected-external",
  ],
  ["https://clerk-telemetry.com:444/v1/event", "POST", "unexpected-external"],
  ["http://clerk-telemetry.com/v1/event", "POST", "unexpected-external"],
  ["https://clerk-telemetry.com/v1/event/other", "POST", "unexpected-external"],
  ["https://clerk-telemetry.com/v1/event", "DELETE", "unexpected-external"],
  [
    "https://synthetic@clerk-telemetry.com/v1/event",
    "POST",
    "unexpected-external",
  ],
  ["invalid", "POST", "unexpected-external"],
])
  test(`closed endpoint category ${method} ${category} for synthetic case`, () => {
    assert.equal(
      mutationEndpointCategory(
        url,
        method,
        "http://owned",
        "https://auth.example",
      ),
      category,
    );
  });
test("actual ledger keeps observed telemetry POST204 sticky unknown and retains no URL/query/body", () => {
  const { env, handlers } = ledgerHarness();
  const request = {
    method: () => "POST",
    url: () =>
      "https://clerk-telemetry.com/v1/event?synthetic_secret=discarded",
    postData: () => "synthetic_sensitive_body",
  };
  handlers.request(request);
  handlers.response({ request: () => request, status: () => 204 });
  handlers.requestfinished(request);
  const entry = env.run.requests[0];
  assert.equal(entry.endpointCategory, "clerk-telemetry-event");
  assert.equal(entry.foreignOriginMatched, false);
  assert.equal(entry.state, "settled");
  assert.equal(entry.status, 204);
  assert.equal(env.unknown, true);
  assert.doesNotMatch(
    JSON.stringify(entry),
    /synthetic_secret|discarded|synthetic_sensitive_body/,
  );
});

test("unexpected request retains private origin and path fingerprint without credentials", () => {
  const { env, handlers } = ledgerHarness();
  const request = {
    method: () => "POST",
    url: () =>
      "https://secret-user:secret-password@diagnostic.example/private-secret-path?secret-query=secret-value#secret-fragment",
    postData: () => "secret-body",
  };
  handlers.request(request);
  const entry = env.run.requests[0];
  assert.equal(entry.externalOrigin, "https://diagnostic.example");
  assert.match(entry.externalPathSha256, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(
    JSON.stringify(entry),
    /secret-user|secret-password|private-secret-path|secret-query|secret-value|secret-fragment|secret-body/,
  );
  assert.equal(env.unknown, true);
});

test("private endpoint fingerprint excludes query and fragment", () => {
  assert.deepEqual(
    privateExternalEndpoint("https://example.test/path?first=secret#one"),
    privateExternalEndpoint("https://example.test/path?second=other#two"),
  );
  assert.notEqual(
    privateExternalEndpoint("https://example.test/path").externalPathSha256,
    privateExternalEndpoint("https://example.test/other").externalPathSha256,
  );
});
for (const value of [
  "invalid URL",
  "data:text/plain,secret",
  "file:///secret",
]) {
  test(`private endpoint rejects unsupported shape ${value.split(":")[0]}`, () => {
    assert.deepEqual(privateExternalEndpoint(value), {
      externalOrigin: null,
      externalPathSha256: null,
    });
  });
}

const protectCid = `1-${"a".repeat(26)}-${"b".repeat(26)}`;
const protectEnvironment = () => ({
  protect_config: {
    loaders: [
      {
        target: "head",
        type: "script",
        attributes: {
          src: "https://cdn.protect.clerk.com/ins_synthetic/c/{cid}/bootstrap.js?v={sdkver}",
          type: "module",
        },
      },
    ],
  },
});
const protectConfig = () =>
  protectConfiguration(
    protectEnvironment(),
    "https://owned.clerk.accounts.dev",
    "a".repeat(64),
  );
const loaderUrl = `https://cdn.protect.clerk.com/ins_synthetic/c/${protectCid}/bootstrap.js?v=6.40.0`;
const reportUrl = `https://${protectCid}-p.client.protect.clerk.com/ins_synthetic/c/${protectCid}/probe`;
function protectedLedger() {
  const h = ledgerHarness();
  h.env.run.protectConfiguration = protectConfig();
  const req = { url: () => loaderUrl, method: () => "GET" };
  h.handlers.request(req);
  h.handlers.response({ request: () => req, status: () => 200 });
  h.handlers.requestfinished(req);
  return h;
}
test("fresh environment parser rejects changed or multiple loader shapes", () => {
  assert.equal(protectConfig().instanceId, "ins_synthetic");
  for (const edit of [
    (e) => e.protect_config.loaders.push(e.protect_config.loaders[0]),
    (e) => (e.protect_config.loaders[0].attributes.type = "classic"),
    (e) => (e.protect_config.loaders[0].attributes.src += "&other=x"),
    (e) => (e.protect_config.loaders[0].unexpected = true),
  ]) {
    const e = protectEnvironment();
    edit(e);
    assert.throws(() =>
      protectConfiguration(
        e,
        "https://owned.clerk.accounts.dev",
        "a".repeat(64),
      ),
    );
  }
});
test("public environment GET has no credentials, redirect following or unbounded body", async () => {
  let options;
  const fetcher = async (url, o) => {
    assert.equal(url, "https://owned.clerk.accounts.dev/v1/environment");
    options = o;
    return new Response(JSON.stringify(protectEnvironment()));
  };
  assert.equal(
    (
      await readProtectConfiguration(
        "https://owned.clerk.accounts.dev",
        "a".repeat(64),
        fetcher,
      )
    ).instanceId,
    "ins_synthetic",
  );
  assert.equal(options.credentials, "omit");
  assert.equal(options.redirect, "error");
  assert.equal(options.method, "GET");
  assert.equal(options.headers, undefined);
  await assert.rejects(
    readProtectConfiguration(
      "https://owned.clerk.accounts.dev",
      "a".repeat(64),
      async () => new Response("x".repeat(262145)),
    ),
  );
  await assert.rejects(
    readProtectConfiguration(
      "https://owned.clerk.accounts.dev",
      "a".repeat(64),
      async () => new Response("{}", { status: 403 }),
    ),
  );
});
test("report requires same-surface finished configured loader then finished successful transport", () => {
  const h = protectedLedger();
  const req = { url: () => reportUrl, method: () => "POST" };
  h.handlers.request(req);
  assert.equal(h.env.unknown, undefined);
  assert.equal(h.env.run.requests[0].state, "unobserved");
  h.handlers.response({ request: () => req, status: () => 204 });
  assert.equal(h.env.run.requests[0].state, "unobserved");
  h.handlers.requestfinished(req);
  assert.equal(h.env.run.requests[0].state, "settled");
  assert.equal(
    h.env.run.requests[0].endpointCategory,
    "owned-clerk-protect-report",
  );
  assert.equal(h.env.unknown, undefined);
});
for (const [label, alter] of [
  ["wrong instance", (u) => u.replace("ins_synthetic", "ins_foreign")],
  [
    "wrong cid",
    (u) => u.replace(protectCid, `1-${"c".repeat(26)}-${"d".repeat(26)}`),
  ],
  ["suffix lookalike", (u) => u.replace(".com/", ".com.evil/")],
  ["extra label", (u) => u.replace("https://", "https://extra.")],
  ["http", (u) => u.replace("https:", "http:")],
  ["port", (u) => u.replace(".com/", ".com:444/")],
  ["credentials", (u) => u.replace("https://", "https://secret@")],
  ["query", (u) => u + "?token=discarded"],
  ["fragment", (u) => u + "#discarded"],
  ["extra path", (u) => u + "/extra"],
])
  test(`Protect rejects ${label}`, () => {
    const h = protectedLedger();
    const req = { url: () => alter(reportUrl), method: () => "POST" };
    h.handlers.request(req);
    assert.equal(h.env.unknown, true);
    assert.equal(h.env.run.requests[0].protect, null);
  });
for (const status of [400, 403, 500])
  test(`Protect status ${status} stays blocking`, () => {
    const h = protectedLedger();
    const req = { url: () => reportUrl, method: () => "POST" };
    h.handlers.request(req);
    h.handlers.response({ request: () => req, status: () => status });
    h.handlers.requestfinished(req);
    assert.equal(h.env.unknown, true);
    assert.equal(h.env.run.requests[0].state, "unknown");
  });
test("Protect failed transport and missing/wrong-surface loader cannot authorize report", () => {
  const h = protectedLedger();
  const req = {
    url: () => reportUrl,
    method: () => "POST",
    failure: () => ({ errorText: "ERR_ABORTED" }),
  };
  h.handlers.request(req);
  h.handlers.response({ request: () => req, status: () => 204 });
  h.handlers.requestfailed(req);
  assert.equal(h.env.unknown, true);
  const loader = h.env.run.protectLoaders[0];
  for (const edit of [
    (l) => (l.surface = "second-B"),
    (l) => (l.transport = "awaiting-finish"),
    (l) => (l.status = 403),
  ]) {
    const l = { ...loader };
    edit(l);
    assert.equal(
      protectReportBinding(reportUrl, "POST", protectConfig(), [l], "signup-A"),
      null,
    );
  }
  assert.equal(
    protectReportBinding(
      reportUrl,
      "DELETE",
      protectConfig(),
      [loader],
      "signup-A",
    ),
    null,
  );
  assert.equal(
    protectReportBinding(reportUrl, "POST", protectConfig(), [], "signup-A"),
    null,
  );
});

test("CID grammar and loader URL shape remain exact", () => {
  for (const url of [
    loaderUrl.replace("1-", "2-"),
    loaderUrl.replace("a".repeat(26), "0".repeat(26)),
    loaderUrl.replace("ins_synthetic", "ins_other"),
    loaderUrl + "&extra=x",
    loaderUrl.replace("https:", "http:"),
    loaderUrl.replace(".com/", ".com:444/"),
    loaderUrl.replace("https://", "https://secret@"),
    loaderUrl + "#fragment",
  ]) {
    assert.equal(
      protectLoaderObservation(url, "GET", protectConfig(), "signup-A"),
      null,
    );
  }
});

const { authCompletionStep, safeAuthCompletionProbe, readAuthCompletionProbe } =
  await import("./identity-session-bootstrap.mjs");
const completionSteps = [
  "completion-poll",
  "completion-read",
  "organization-create",
  "organization-choice-visible",
  "organization-choice-click",
  "active-session-poll",
  "session-capture",
  "workspace-navigation",
  "workspace-heading",
];
function completionHarness(
  failedStep,
  probeFails = false,
  persistFails = false,
  reloadOptions = null,
) {
  const run = {},
    persisted = [],
    actions = [];
  const secret = "SENSITIVE_EMAIL_TOKEN_URL_ERROR_SENTINEL";
  const primary = new Error(secret);
  const actor = {
    userId: "owned-user",
    organizationName: "Owned exact organization",
    purpose: "signup-A",
  };
  let probing = false;
  let reloads = 0,
    creates = 0,
    clicks = 0;
  const sequence = [];
  async function action() {
    await Promise.resolve();
    assert.equal(persisted.at(-1), run.authCompletionStep);
    actions.push(run.authCompletionStep);
    if (run.authCompletionStep === failedStep) throw primary;
  }
  const page = {
    evaluate: async (_fn, arg) => {
      if (arg !== undefined) {
        probing = true;
        if (probeFails) throw new Error(secret);
        return {
          loaded: true,
          sessionStatus: "pending",
          currentTask: "choose-organization",
          subjectMatches: true,
        };
      }
      await action();
      return run.authCompletionStep === "active-session-poll"
        ? "active"
        : {
            sessionId: "pending-original",
            loaded: true,
            userId: "owned-user",
            status: "pending",
            task: "choose-organization",
          };
    },
    getByText: (name, options) => {
      assert.equal(name, actor.organizationName);
      assert.deepEqual({ ...options }, { exact: true });
      return {
        choice: true,
        click: async () => {
          clicks++;
          sequence.push("click");
          await action();
        },
        count: async () =>
          reloadOptions && reloadOptions.cached !== false && reloads === 0
            ? 0
            : 1,
      };
    },
    getByRole: () => ({}),
    goto: action,
    reload: async () => {
      reloads++;
      sequence.push("reload");
      await action();
    },
    waitForFunction: action,
    url: () => `http://owned/sign-up?email=${secret}#${secret}`,
  };
  const expectFake = (locator) => ({
    toBeVisible: async () => {
      if (
        locator.choice &&
        reloadOptions &&
        reloadOptions.cached !== false &&
        reloads === 0
      )
        throw new Error("cached empty organization choice");
      sequence.push("visible");
      await action();
    },
  });
  expectFake.poll = (callback) => ({
    not: {
      toBe: async () => {
        await callback();
      },
    },
    toBe: async () => {
      await callback();
    },
  });
  const env = {
    run,
    state: { url: "http://owned" },
    authCompletionStep,
    authCompletionState,
    readAuthCompletionProbe,
    track: (promise) => {
      promise.catch(() => {});
      return promise;
    },
    persist: async () => {
      if (probing && persistFails) throw new Error(secret);
      persisted.push(run.authCompletionStep);
    },
    ensureOrg: async () => {
      await action();
      if (!reloadOptions) return false;
      creates++;
      actor.organizationId = "owned-org";
      actor.organizationOwnerId = actor.userId;
      return true;
    },
    drain: async () => {
      sequence.push("drain");
    },
    bounded: (promise) => promise,
    URL,
    captureSession: action,
    durableAuthBarrier: async () => {},
    requireFact: (ok) => {
      if (!ok) throw new Error("unexpected fixture fact");
    },
    expect: expectFake,
  };
  vm.createContext(env);
  vm.runInContext(
    source.slice(
      source.indexOf("  async function finishAuth("),
      source.indexOf("  async function signIn("),
    ),
    env,
  );
  return {
    run,
    persisted,
    actions,
    primary,
    secret,
    call: () => env.finishAuth(page, actor, Boolean(reloadOptions)),
    env,
    page,
    actor,
    sequence,
    counts: () => ({ reloads, creates, clicks }),
  };
}
for (const step of completionSteps)
  test(`finishAuth durably retains pending ${step} across asynchronous rejection`, async () => {
    const h = completionHarness(step);
    await assert.rejects(h.call(), (error) => error === h.primary);
    assert.equal(h.run.authCompletionStep, step);
    assert.equal(h.persisted.at(-1), step);
    assert.equal(h.run.authCompletionProbe.state, "observed");
    assert.equal(h.run.authCompletionProbe.organizationChoiceCount, 1);
    assert.equal(JSON.stringify(h.run).includes(h.secret), false);
  });
test("finishAuth successful sequence durably records each unchanged stage in order", async () => {
  const h = completionHarness();
  await h.call();
  assert.deepEqual(h.persisted, completionSteps);
  assert.equal(h.run.authCompletionStep, "workspace-heading");
  assert.equal(h.run.authCompletionProbe, undefined);
});
function installNavigationBarrier(h, drain) {
  h.run.requests = [];
  const capture = h.env.captureSession;
  h.env.captureSession = async (...args) => {
    await capture(...args);
    h.run.requests.push({ cacheActionCandidate: true, state: "dispatched" });
  };
  h.env.drain = drain;
  h.env.mutationUnknown = false;
  vm.runInContext(
    source.slice(
      source.indexOf("  async function durableAuthBarrier("),
      source.indexOf("  async function authEffect("),
    ),
    h.env,
  );
}
test("finishAuth drains an observed in-flight cache action before workspace navigation", async () => {
  const h = completionHarness();
  let release;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  let drains = 0,
    navigations = 0;
  h.page.goto = async () => {
    navigations++;
  };
  installNavigationBarrier(h, async (allowBootstrap) => {
    assert.equal(allowBootstrap, true);
    drains++;
    await pending;
  });
  const completion = h.call();
  completion.catch(() => {});
  try {
    for (let n = 0; n < 100 && !drains && !navigations; n++)
      await Promise.resolve();
    assert.equal(h.run.authCompletionStep, "workspace-navigation");
    assert.equal(drains, 1);
    assert.equal(navigations, 0);
    h.run.requests[0].state = "settled";
  } finally {
    release();
    await completion;
  }
  assert.equal(navigations, 1);
});
for (const failure of ["lost-transport", "sticky-unknown"])
  test(`finishAuth does not navigate after cache action ${failure}`, async () => {
    const h = completionHarness();
    let navigations = 0;
    h.page.goto = async () => {
      navigations++;
    };
    installNavigationBarrier(h, async () => {
      if (failure === "lost-transport") throw h.primary;
      h.run.requests[0].state = "settled";
      h.env.mutationUnknown = true;
    });
    h.env.requireFact = (ok) => {
      if (!ok) throw h.primary;
    };
    await assert.rejects(h.call(), (error) => error === h.primary);
    assert.equal(navigations, 0);
    assert.equal(h.run.authCompletionStep, "workspace-navigation");
  });
test("finishAuth failed probe or diagnostic persistence never replaces primary failure", async () => {
  for (const [probeFails, persistFails] of [
    [true, false],
    [false, true],
  ]) {
    const h = completionHarness(
      "organization-choice-click",
      probeFails,
      persistFails,
    );
    await assert.rejects(h.call(), (error) => error === h.primary);
    assert.equal(h.run.authCompletionStep, "organization-choice-click");
    assert.equal(
      h.run.authCompletionProbe.state,
      probeFails ? "unavailable" : "observed",
    );
    assert.equal(JSON.stringify(h.run).includes(h.secret), false);
  }
});
test("completion step rejects unknown tags and persistence failure before running UI action", async () => {
  const run = {};
  let touched = false;
  await assert.rejects(
    authCompletionStep(
      run,
      "secret@example.com",
      async () => {},
      async () => {
        touched = true;
      },
    ),
  );
  assert.equal(run.authCompletionStep, undefined);
  const primary = new Error("private persistence failure");
  await assert.rejects(
    authCompletionStep(
      run,
      "organization-choice-click",
      async () => {
        throw primary;
      },
      async () => {
        touched = true;
      },
    ),
    (error) => error === primary,
  );
  assert.equal(run.authCompletionStep, "organization-choice-click");
  assert.equal(touched, false);
});
test("safe completion probe is closed and strips unknown payloads and URLs", () => {
  const secret = "SENSITIVE_PRIVATE_SENTINEL";
  const probe = safeAuthCompletionProbe(
    {
      loaded: secret,
      sessionStatus: secret,
      currentTask: secret,
      subjectMatches: secret,
      email: secret,
    },
    900,
    `http://owned/settings/workspaces?${secret}#${secret}`,
    "http://owned",
  );
  assert.deepEqual(probe, {
    state: "observed",
    loaded: false,
    sessionStatus: "other",
    currentTask: "other",
    subjectMatches: false,
    organizationChoiceCount: "multiple",
    route: "workspace-settings",
  });
  assert.equal(JSON.stringify(probe).includes(secret), false);
  assert.equal(
    safeAuthCompletionProbe(
      {},
      null,
      "https://foreign.example/private",
      "http://owned",
    ).route,
    "foreign-origin",
  );
  assert.equal(
    safeAuthCompletionProbe({}, -1, "invalid", "http://owned")
      .organizationChoiceCount,
    "unavailable",
  );
});
test("read-only failure probe times out and late completion cannot change retained result", async () => {
  let resolve,
    reads = 0;
  const pending = new Promise((r) => {
    resolve = r;
  });
  const page = {
    evaluate: () => pending,
    getByText: () => {
      reads++;
      return { count: async () => 1 };
    },
    url: () => "http://owned/",
  };
  const result = await readAuthCompletionProbe(
    page,
    { userId: "owned", organizationName: "exact" },
    "http://owned",
    (promise) => promise.catch(() => {}),
    5,
  );
  assert.deepEqual(result, { state: "unavailable" });
  resolve({
    loaded: true,
    sessionStatus: "active",
    currentTask: null,
    subjectMatches: true,
  });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(result, { state: "unavailable" });
  assert.equal(reads, 0);
});
test("diagnostic persistence retains only closed completion fields in existing private ledger", () => {
  const block = source.slice(
    source.indexOf("  function persist() {"),
    source.indexOf("  async function durableAuthBarrier()"),
  );
  assert.match(block, /authCompletionStep: run\.authCompletionStep/);
  assert.match(block, /authCompletionProbe: run\.authCompletionProbe/);
  assert.doesNotMatch(block, /error\.message|page\.url\(|\.content\(/);
});

test("actual browser probe emits only closed fields without raw subject, task or session strings", async () => {
  const secret = "SENSITIVE_EMAIL_TOKEN_URL_ERROR_SENTINEL";
  let browserResult;
  const page = {
    evaluate: async (callback, expected) => {
      browserResult = vm.runInNewContext(`(${callback.toString()})(expected)`, {
        expected,
        Clerk: {
          loaded: true,
          session: {
            user: { id: secret },
            status: secret,
            currentTask: { key: secret },
          },
        },
      });
      return browserResult;
    },
    getByText: () => {
      throw new Error("unrecorded organization must not be inspected");
    },
    url: () => `http://owned/sign-in?email=${secret}`,
  };
  const probe = await readAuthCompletionProbe(
    page,
    { userId: secret },
    "http://owned",
  );
  assert.equal(JSON.stringify(browserResult).includes(secret), false);
  assert.deepEqual(probe, {
    state: "observed",
    loaded: true,
    sessionStatus: "other",
    currentTask: "other",
    subjectMatches: true,
    organizationChoiceCount: "not-recorded",
    route: "sign-in",
  });
});

test("new known organization remounts cached widget once before exact choice", async () => {
  const h = completionHarness(undefined, false, false, {});
  await h.call();
  assert.deepEqual(h.counts(), { reloads: 1, creates: 1, clicks: 1 });
  assert.ok(h.sequence.indexOf("drain") < h.sequence.indexOf("reload"));
  assert.ok(h.sequence.indexOf("reload") < h.sequence.indexOf("click"));
  assert.equal(h.run.authCompletionStep, "workspace-heading");
});

for (const [label, changed] of [
  ["missing session", { sessionId: null }],
  ["different session", { sessionId: "other" }],
  ["different subject", { userId: "other" }],
  ["different task", { task: "other" }],
  ["automatic active", { status: "active", task: null }],
  ["missing loaded state", { loaded: false }],
])
  test(`reload refuses ${label} after navigation`, async () => {
    const h = completionHarness(undefined, false, false, {});
    const evaluate = h.page.evaluate;
    h.page.evaluate = async (...args) => {
      const value = await evaluate(...args);
      return h.counts().reloads &&
        args[1] === undefined &&
        typeof value === "object"
        ? { ...value, ...changed }
        : value;
    };
    await assert.rejects(h.call());
    assert.equal(h.counts().reloads, 1);
    assert.equal(h.counts().clicks, 0);
    assert.equal(h.run.authCompletionStep, "organization-reload-continuity");
  });
for (const when of ["before", "after"])
  test(`reload refuses foreign route ${when}`, async () => {
    const h = completionHarness(undefined, false, false, {});
    const original = h.page.url;
    h.page.url = () =>
      when === "before" || h.counts().reloads
        ? "https://foreign.invalid/sign-up"
        : original();
    await assert.rejects(h.call());
    assert.equal(h.counts().reloads, when === "before" ? 0 : 1);
    assert.equal(h.counts().clicks, 0);
  });
for (const dependency of ["durableAuthBarrier", "drain"])
  test(`${dependency} failure prevents reload`, async () => {
    const h = completionHarness(undefined, false, false, {});
    h.env[dependency] = async () => {
      throw h.primary;
    };
    await assert.rejects(h.call(), (e) => e === h.primary);
    assert.equal(h.counts().reloads, 0);
    assert.equal(h.counts().clicks, 0);
  });
for (const step of [
  "organization-reload-check",
  "organization-reload",
  "organization-reload-continuity",
])
  test(`reload stage ${step} preserves primary failure`, async () => {
    const h = completionHarness(step, false, false, {});
    await assert.rejects(h.call(), (e) => e === h.primary);
    assert.equal(h.run.authCompletionStep, step);
    assert.equal(h.counts().clicks, 0);
    assert.equal(JSON.stringify(h.run).includes(h.secret), false);
  });
test("known existing organization and sign-in completion never gain reload", async () => {
  for (const existing of [true, false]) {
    const h = completionHarness(undefined, false, false, { cached: false });
    if (existing) {
      h.actor.organizationId = "existing-owned";
      h.env.ensureOrg = async () => false;
    }
    await h.env.finishAuth(h.page, h.actor, existing);
    assert.equal(h.counts().reloads, 0);
    assert.equal(h.run.authCompletionStep, "workspace-heading");
  }
});
test("already active completion never creates or reloads organization", async () => {
  const h = completionHarness(undefined, false, false, {});
  const evaluate = h.page.evaluate;
  h.page.evaluate = async (...args) => {
    const value = await evaluate(...args);
    return typeof value === "object"
      ? { ...value, status: "active", task: null }
      : value;
  };
  await h.call();
  assert.deepEqual(h.counts(), { reloads: 0, creates: 0, clicks: 0 });
});
test("unknown organization create never reloads or clicks", async () => {
  const h = completionHarness(undefined, false, false, {});
  h.env.ensureOrg = async () => {
    throw h.primary;
  };
  await assert.rejects(h.call(), (e) => e === h.primary);
  assert.deepEqual(h.counts(), { reloads: 0, creates: 0, clicks: 0 });
});
test("still absent choice after single reload fails without retry", async () => {
  const h = completionHarness(undefined, false, false, {});
  const original = h.env.expect;
  const replacement = (locator) =>
    locator.choice
      ? {
          toBeVisible: async () => {
            throw h.primary;
          },
        }
      : original(locator);
  replacement.poll = original.poll;
  h.env.expect = replacement;
  await assert.rejects(h.call(), (e) => e === h.primary);
  assert.deepEqual(h.counts(), { reloads: 1, creates: 1, clicks: 0 });
});
for (const step of ["organization-choice-click", "active-session-poll"])
  test(`after reload ${step} failure remains failure`, async () => {
    const h = completionHarness(step, false, false, {});
    await assert.rejects(h.call(), (e) => e === h.primary);
    assert.equal(h.counts().reloads, 1);
    assert.equal(h.run.authCompletionStep, step);
  });

test("missing pre-reload pending ID and changed owned route fail closed", async () => {
  for (const pre of [true, false]) {
    const h = completionHarness(undefined, false, false, {});
    if (pre) {
      const evaluate = h.page.evaluate;
      h.page.evaluate = async (...args) => {
        const value = await evaluate(...args);
        return typeof value === "object"
          ? { ...value, sessionId: null }
          : value;
      };
    } else {
      const url = h.page.url;
      h.page.url = () => (h.counts().reloads ? "http://owned/sign-in" : url());
    }
    await assert.rejects(h.call());
    assert.equal(h.counts().reloads, pre ? 0 : 1);
    assert.equal(h.counts().clicks, 0);
  }
});
test("pre-await persistence failure prevents reload", async () => {
  const h = completionHarness(undefined, false, false, {});
  const persist = h.env.persist;
  h.env.persist = async () => {
    if (h.run.authCompletionStep === "organization-reload") throw h.primary;
    await persist();
  };
  await assert.rejects(h.call(), (error) => error === h.primary);
  assert.equal(h.counts().reloads, 0);
  assert.equal(h.counts().clicks, 0);
});
test("second owned signup surface retains its own pending session continuity", async () => {
  const h = completionHarness(undefined, false, false, {});
  h.actor.purpose = "second-B";
  await h.call();
  assert.equal(h.actor.organizationTaskSessionId, "pending-original");
  assert.deepEqual(h.counts(), { reloads: 1, creates: 1, clicks: 1 });
});

for (const step of [
  "organization-reload-check",
  "organization-reload-continuity",
])
  test(`pending identity CDP stall delegates to bounded at ${step}`, async () => {
    const h = completionHarness(undefined, false, false, {});
    const evaluate = h.page.evaluate;
    let release;
    const stalled = new Promise((resolve) => {
      release = resolve;
    });
    let delegated = false;
    h.page.evaluate = (...args) =>
      h.run.authCompletionStep === step && args[1] === undefined
        ? stalled
        : evaluate(...args);
    h.env.bounded = (promise, budget) => {
      if (promise !== stalled) return promise;
      assert.equal(budget, 30000);
      delegated = true;
      // Model existing bounded's tracked rejection without waiting30 seconds.
      promise.then(
        () => {},
        () => {},
      );
      return Promise.reject(h.primary);
    };
    let timer;
    const running = h.call();
    running.catch(() => {});
    try {
      await assert.rejects(
        Promise.race([
          running,
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("identity read bypassed bounded")),
              100,
            );
          }),
        ]),
        (error) => error === h.primary,
      );
      assert.equal(delegated, true);
      assert.equal(h.run.authCompletionStep, step);
      assert.equal(
        h.counts().reloads,
        step === "organization-reload-check" ? 0 : 1,
      );
      assert.equal(h.counts().clicks, 0);
    } finally {
      clearTimeout(timer);
      release({
        loaded: true,
        sessionId: "pending-original",
        userId: "owned-user",
        status: "pending",
        task: "choose-organization",
      });
      await running.catch(() => {});
    }
  });

function repeatReloadHarness(change = {}, second = false) {
  const actions = [],
    budgets = [];
  const a = { userId: "owned-A", sessions: ["known-session-A"] };
  let sdk = {
    loaded: true,
    user: { id: a.userId },
    session: { id: "known-session-A", status: "active" },
  };
  const pending = new Set();
  const pa = {
    url: () => "http://owned/settings/workspaces",
    evaluate: async (fn) => {
      actions.push("capture");
      env.Clerk = sdk;
      return fn();
    },
    reload: async () => {
      actions.push("reload");
      sdk = null;
    },
    waitForFunction: async (predicate, input, options) => {
      actions.push("ready-wait");
      assert.equal(options.timeout, 30000);
      const probe = (value) => {
        env.Clerk = value;
        return predicate(input);
      };
      assert.equal(probe(sdk), false);
      sdk = {
        loaded: true,
        user: { id: a.userId },
        session: { id: "known-session-A", status: "active" },
        ...change,
      };
      if (!probe(sdk)) throw new Error("controlled readiness deadline");
    },
  };
  const env = {
    URL,
    state: { url: "http://owned" },
    requireFact: (fact, code) => {
      if (!fact) throw new Error(code);
    },
    a,
    pa,
    failureStage: null,
    b: a,
    pb: pa,
    Clerk: sdk,
    ownedSession,
    persist: async () => {},
    clerk: {
      sessions: {
        getSession: async (id) => {
          actions.push("backend-session");
          return { id, userId: a.userId, status: "active" };
        },
      },
    },
    bounded: async (promise, budget) => {
      budgets.push(budget);
      pending.add(promise);
      try {
        return await promise;
      } finally {
        pending.delete(promise);
      }
    },
    assertCurrent: async () => {
      actions.push("assert-current");
      await env.captureSession(pa, a);
      actions.push("backend-ownership");
    },
    repeatBootstrap: async () => {
      actions.push("bootstrap");
    },
    snapshot: async () => {
      actions.push("snapshot");
    },
  };
  vm.createContext(env);
  vm.runInContext(
    source.slice(
      source.indexOf("  async function captureSession("),
      source.indexOf("  async function ensureOrg("),
    ),
    env,
  );

  const start = second
    ? source.indexOf("    await repeatBootstrap(pb, b);") +
      "    await repeatBootstrap(pb, b);".length
    : source.indexOf('    failureStage = "repeat-A";');
  const end = second
    ? source.indexOf("    await assertCurrent(pa, a);", start)
    : source.indexOf('    failureStage = "revoke-A";', start);
  vm.runInContext(
    `async function repeatActualFlow() {${source.slice(start, end)}}`,
    env,
  );
  return { env, actions, budgets, pending, call: () => env.repeatActualFlow() };
}
test("actual repeat-A flow waits for delayed SDK before unchanged ownership capture", async () => {
  const h = repeatReloadHarness();
  await h.call();
  assert.deepEqual(h.actions, [
    "capture",
    "backend-session",
    "reload",
    "ready-wait",
    "assert-current",
    "capture",
    "backend-session",
    "backend-ownership",
    "bootstrap",
    "snapshot",
  ]);
  assert.deepEqual(
    h.budgets.filter((value) => value !== undefined),
    [30000, 30000],
  );
  assert.equal(h.pending.size, 0);
});
for (const [label, change] of [
  ["not loaded", { loaded: false }],
  ["wrong actor", { user: { id: "other" } }],
  ["wrong session", { session: { id: "other", status: "active" } }],
  ["missing session", { session: null }],
  [
    "pending session",
    { session: { id: "known-session-A", status: "pending" } },
  ],
])
  test(`repeat-A readiness refuses ${label}`, async () => {
    const h = repeatReloadHarness(change);
    await assert.rejects(h.call(), /controlled readiness deadline/);
    assert.deepEqual(h.actions, [
      "capture",
      "backend-session",
      "reload",
      "ready-wait",
    ]);
    assert.deepEqual(
      h.budgets.filter((value) => value !== undefined),
      [30000, 30000],
    );
    assert.equal(h.pending.size, 0);
  });
test("repeat-A pre-capture and reload failure never advance ownership or bootstrap", async () => {
  for (const before of [true, false]) {
    const h = repeatReloadHarness();
    if (before)
      h.env.captureSession = async () => {
        throw new Error("original capture failure");
      };
    else
      h.env.pa.reload = async () => {
        throw new Error("original reload failure");
      };
    await assert.rejects(h.call(), /original (capture|reload) failure/);
    assert.equal(h.actions.includes("ready-wait"), false);
    assert.equal(h.actions.includes("assert-current"), false);
    assert.equal(h.actions.includes("bootstrap"), false);
  }
});
test("repeat-A stalled readiness delegates explicit deadline and stops continuation", async () => {
  const h = repeatReloadHarness();
  let release;
  const stalled = new Promise((resolve) => {
    release = resolve;
  });
  h.env.pa.waitForFunction = () => stalled;
  const bounded = h.env.bounded;
  h.env.bounded = (promise, timeout) => {
    if (promise !== stalled) return bounded(promise, timeout);
    assert.equal(timeout, 30000);
    promise.catch(() => {});
    return Promise.reject(new Error("controlled tracked deadline"));
  };
  try {
    await assert.rejects(h.call(), /controlled tracked deadline/);
    assert.equal(h.actions.includes("assert-current"), false);
    assert.equal(h.actions.includes("bootstrap"), false);
  } finally {
    release();
    await stalled;
  }
});

test("repeat-A rejects foreign or changed owned route without later operations", async () => {
  for (const pre of [true, false]) {
    const h = repeatReloadHarness();
    const original = h.env.pa.url;
    h.env.pa.url = () =>
      pre
        ? "https://foreign.invalid/settings/workspaces"
        : h.actions.includes("reload")
          ? "http://owned/sign-in"
          : original();
    await assert.rejects(h.call(), /REPEAT_ROUTE/);
    assert.equal(h.actions.includes("assert-current"), false);
    assert.equal(h.actions.includes("bootstrap"), false);
  }
});

const { verifyRevocationUi, revocationStep } = await import(
  "./identity-session-bootstrap.mjs"
);
const revocationSteps = [
  "revocation-reload",
  "revocation-clerk-signed-out",
  "revocation-sign-in-surface",
  "revocation-workspace-heading-absent",
];
function revocationHarness(
  failedStep,
  { probeFails = false, persistFails = false } = {},
) {
  const secret = "PRIVATE_EMAIL_TOKEN_URL_ERROR";
  const primary = new Error(secret);
  const run = { revocationProbe: { stale: true } };
  const persisted = [],
    actions = [],
    deadlines = [];
  let failed = false;
  const action = async () => {
    await Promise.resolve();
    assert.equal(persisted.at(-1), run.revocationStep);
    actions.push(run.revocationStep);
    if (run.revocationStep === failedStep) {
      failed = true;
      throw primary;
    }
  };
  const page = {
    reload: action,
    evaluate: async (callback, expected) => {
      if (failed && probeFails) throw new Error(secret);
      return vm.runInNewContext(`(${callback.toString()})(expected)`, {
        expected,
        Clerk: { loaded: true, user: null, session: null },
      });
    },
    getByText: () => ({ count: async () => 1 }),
    getByRole: (role, options) => ({
      isVisible: async () => role === "textbox",
      count: async () => (options.name === "Your workspaces" ? 0 : 1),
    }),
    url: () => `http://owned/sign-in?private=${secret}`,
  };
  const expect = () => ({
    toHaveCount: async (n) => {
      assert.equal(n, 0);
      await action();
    },
  });
  expect.poll = (callback, options) => ({
    toBe: async (n) => {
      deadlines.push(options.timeout);
      await action();
      assert.equal(await callback(), n);
    },
  });
  const persist = async () => {
    if (failed && persistFails) throw new Error(secret);
    persisted.push(run.revocationStep);
  };
  return {
    run,
    primary,
    persisted,
    actions,
    deadlines,
    page,
    call: () =>
      verifyRevocationUi({
        page,
        actor: { userId: secret, organizationName: secret },
        origin: "http://owned",
        run,
        persist,
        expect,
      }),
  };
}
for (const step of revocationSteps) {
  test(`revocation actual await retains durable ${step} and safe probe`, async () => {
    const h = revocationHarness(step);
    await assert.rejects(h.call, (error) => error === h.primary);
    assert.equal(h.run.revocationStep, step);
    assert.equal(h.run.revocationProbe.state, "observed");
    assert.equal(h.run.revocationProbe.userPresent, false);
    assert.equal(h.run.revocationProbe.sessionPresent, false);
    assert.equal(h.run.revocationProbe.workspaceHeadingCount, 0);
    assert.equal(h.run.revocationProbe.emailVisible, true);
    assert.doesNotMatch(
      JSON.stringify(h.run),
      /PRIVATE_EMAIL_TOKEN_URL_ERROR|http:/,
    );
  });
}
test("revocation success keeps original checks and deadlines with persist before every await", async () => {
  const h = revocationHarness();
  await h.call();
  assert.deepEqual(h.actions, revocationSteps);
  assert.deepEqual(h.persisted, revocationSteps);
  assert.deepEqual(h.deadlines, [15000, 15000]);
  assert.equal(h.run.revocationProbe, undefined);
});
for (const options of [
  { probeFails: true },
  { persistFails: true },
  { probeFails: true, persistFails: true },
]) {
  test(`revocation primary error survives diagnostic failure ${JSON.stringify(options)}`, async () => {
    const h = revocationHarness("revocation-sign-in-surface", options);
    await assert.rejects(h.call, (error) => error === h.primary);
    assert.equal(h.run.revocationStep, "revocation-sign-in-surface");
    assert.doesNotMatch(JSON.stringify(h.run), /PRIVATE_EMAIL_TOKEN_URL_ERROR/);
  });
}
test("revocation step allowlist and durable barrier reject before UI mutation", async () => {
  let effects = 0;
  const run = {};
  await assert.rejects(() =>
    revocationStep(
      run,
      "PRIVATE_EMAIL",
      async () => effects++,
      async () => effects++,
    ),
  );
  assert.equal(effects, 0);
  assert.equal(run.revocationStep, undefined);
  const primary = new Error("private");
  await assert.rejects(
    () =>
      revocationStep(
        run,
        revocationSteps[0],
        async () => {
          throw primary;
        },
        async () => effects++,
      ),
    (e) => e === primary,
  );
  assert.equal(effects, 0);
});
test("revocation probe timeout does not start late locator reads or mutate returned evidence", async () => {
  let release;
  let locators = 0;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const result = await readAuthCompletionProbe(
    {
      evaluate: () => pending,
      getByRole: () => {
        locators++;
        throw new Error("late");
      },
      getByText: () => {
        locators++;
        throw new Error("late");
      },
    },
    { userId: "private", organizationName: "private" },
    "http://owned",
    (p) => p,
    5,
    true,
  );
  assert.deepEqual(result, { state: "unavailable" });
  release({ loaded: true });
  await pending;
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(locators, 0);
  assert.deepEqual(result, { state: "unavailable" });
});
test("revocation diagnostics are durably included in private ledger and actual flow invokes helper", async () => {
  const source = await readFile(
    new URL("./identity-session-bootstrap.mjs", import.meta.url),
    "utf8",
  );
  assert.match(source, /revocationStep: run\.revocationStep/);
  assert.match(source, /revocationProbe: run\.revocationProbe/);
  assert.match(source, /await verifyRevocationUi\(\{[\s\S]*?page: pa/);
});

const cacheId = "a".repeat(42);
test("cache action fixture matches installed Next server reference format", async () => {
  const next = await import(
    "../../../../apps/web/node_modules/next/dist/shared/lib/server-reference-info.js"
  );
  assert.equal(cacheId.length, next.SERVER_REFERENCE_ID_LENGTH);
  assert.equal(next.mightBeServerReferenceId(cacheId), true);
  assert.equal(next.mightBeServerReferenceId("a".repeat(40)), false);
});
const cacheSource =
  "/owned/node_modules/@clerk/nextjs/dist/esm/app-router/server-actions.js";
const cacheHash =
  "0024a67c69cafa514a031efb6d02a84f943ad430820ccc67c2c7201c72d8665b";
function cacheManifest() {
  return {
    node: {
      [cacheId]: {
        exportedName: "invalidateCacheAction",
        filename: cacheSource,
        workers: { "app/sign-in/[[...sign-in]]/page": {} },
      },
    },
    edge: {},
    encryptionKey: "NEVER_RETAIN",
  };
}
test("cache invalidation binds unique exact build action, excludes manifest secrets", () => {
  const binding = cacheActionProjection(
    cacheManifest(),
    cacheId,
    cacheSource,
    cacheHash,
    "b".repeat(64),
  );
  assert.equal(binding.actionId, cacheId);
  assert.equal(JSON.stringify(binding).includes("NEVER_RETAIN"), false);
  assert.equal(
    cacheActionTransport({
      status: 200,
      transport: "finished",
      responseType: "text/x-component",
    }),
    true,
  );
  for (const edit of [
    (m) => (m.node[cacheId].exportedName = "other"),
    (m) => (m.node[cacheId].filename = "/other"),
    (m) => delete m.node[cacheId].workers["app/sign-in/[[...sign-in]]/page"],
    (m) => (m.node["c".repeat(42)] = m.node[cacheId]),
    (m) => (m.edge[cacheId] = m.node[cacheId]),
  ]) {
    const m = cacheManifest();
    edit(m);
    assert.throws(() =>
      cacheActionProjection(m, cacheId, cacheSource, cacheHash, "b".repeat(64)),
    );
  }
  for (const id of [
    null,
    "A".repeat(42),
    "a".repeat(40),
    "a".repeat(41),
    "a".repeat(43),
    "c".repeat(42),
  ])
    assert.throws(() =>
      cacheActionProjection(
        cacheManifest(),
        id,
        cacheSource,
        cacheHash,
        "b".repeat(64),
      ),
    );
  assert.throws(() =>
    cacheActionProjection(
      cacheManifest(),
      cacheId,
      cacheSource,
      "c".repeat(64),
      "b".repeat(64),
    ),
  );
  for (const change of [
    { status: 400 },
    { status: 500 },
    { status: null },
    { transport: "failed" },
    { transport: "awaiting-finish" },
    { responseType: "text/html" },
  ])
    assert.equal(
      cacheActionTransport({
        status: 200,
        transport: "finished",
        responseType: "text/x-component",
        ...change,
      }),
      false,
    );
});

async function cacheLedgerCase({
  url = "http://owned/sign-in",
  id = cacheId,
  accept = "text/x-component",
  type = "text/x-component; charset=utf-8",
  status = 200,
  finish = true,
  fail = false,
  rejectBinding = false,
} = {}) {
  const { env, handlers } = ledgerHarness();
  const tasks = [];
  env.track = (p) => {
    tasks.push(Promise.resolve(p));
    return p;
  };
  env.bounded = (p) => Promise.resolve(p);
  env.requireFact = (ok) => {
    if (!ok) throw new Error("closed-test-failure");
  };
  env.cacheActionTransport = cacheActionTransport;
  env.readCacheActionBinding = async (_scratch, actionId) => {
    if (rejectBinding) throw new Error("missing manifest");
    return cacheActionProjection(
      cacheManifest(),
      actionId,
      cacheSource,
      cacheHash,
      "b".repeat(64),
    );
  };
  const seen = [];
  const request = {
    method: () => "POST",
    url: () => url,
    postData: () => {
      throw new Error("body must not be read");
    },
    headerValue: async (name) => {
      seen.push(name);
      return name === "next-action" ? id : accept;
    },
    failure: () => ({ errorText: "failed" }),
  };
  handlers.request(request);
  handlers.response({
    request: () => request,
    status: () => status,
    headerValue: async (name) => {
      assert.equal(name, "content-type");
      return type;
    },
  });
  if (fail) handlers.requestfailed(request);
  else if (finish) handlers.requestfinished(request);
  await Promise.all(tasks);
  return { env, seen };
}
test("actual ledger only settles exact build-bound finished RSC transport without reading body", async () => {
  const { env, seen } = await cacheLedgerCase();
  assert.equal(env.unknown, undefined);
  assert.equal(env.run.requests[0].state, "settled");
  assert.deepEqual(seen, ["next-action", "accept"]);
});
for (const [label, options] of Object.entries({
  missingId: { id: null },
  wrongId: { id: "c".repeat(42) },
  wrongAccept: { accept: "text/html" },
  wrongType: { type: "text/html" },
  clientError: { status: 400 },
  serverError: { status: 500 },
  transportFailure: { fail: true },
  missingManifest: { rejectBinding: true },
  query: { url: "http://owned/sign-in?unknown=1" },
  foreign: { url: "http://other/sign-in" },
}))
  test(`actual cache ledger fails closed: ${label}`, async () => {
    const { env } = await cacheLedgerCase(options);
    assert.equal(env.unknown, true);
  });
test("actual cache ledger awaits request finish even after 200", async () => {
  const { env } = await cacheLedgerCase({ finish: false });
  assert.equal(env.run.requests[0].state, "unobserved");
});

test("actual auth barrier drains pending action before any next effect", async () => {
  const events = [];
  const env = {
    run: {
      requests: [{ cacheActionCandidate: true, state: "unobserved" }],
      authEffects: [],
    },
    mutationUnknown: false,
    persist: async () => events.push("persist"),
    drain: async (allow) => {
      assert.equal(allow, true);
      events.push("drain");
      throw Error("unknown action");
    },
    requireFact: (ok) => {
      if (!ok) throw Error("unknown");
    },
    bounded: (p) => p,
  };
  vm.createContext(env);
  vm.runInContext(
    source.slice(
      source.indexOf("  async function durableAuthBarrier"),
      source.indexOf("  async function deleteExact"),
    ),
    env,
  );
  await assert.rejects(
    env.authEffect(
      "synthetic",
      { purpose: "second-B" },
      async () => events.push("EFFECT"),
      async () => {},
    ),
  );
  assert.deepEqual(events, ["persist", "drain"]);
  assert.equal(env.run.authEffects[0].state, "pending");
});

test("actual B reload waits for SDK before unchanged ownership capture", async () => {
  const h = repeatReloadHarness({}, true);
  await h.call();
  assert.deepEqual(h.actions, [
    "capture",
    "backend-session",
    "reload",
    "ready-wait",
    "assert-current",
    "capture",
    "backend-session",
    "backend-ownership",
  ]);
  assert.deepEqual(
    h.budgets.filter((v) => v !== undefined),
    [30000, 30000],
  );
  assert.equal(h.pending.size, 0);
});
for (const [label, change] of [
  ["not loaded", { loaded: false }],
  ["wrong actor", { user: { id: "other" } }],
  ["wrong session", { session: { id: "other", status: "active" } }],
  ["missing session", { session: null }],
  [
    "pending session",
    { session: { id: "known-session-A", status: "pending" } },
  ],
])
  test(`actual B reload rejects ${label}`, async () => {
    const h = repeatReloadHarness(change, true);
    await assert.rejects(h.call(), /controlled readiness deadline/);
    assert.equal(h.actions.includes("assert-current"), false);
    assert.equal(h.pending.size, 0);
  });
test("actual B reload refuses changed owned route", async () => {
  const h = repeatReloadHarness({}, true);
  h.env.pb.url = () =>
    h.actions.includes("reload")
      ? "http://owned/sign-in"
      : "http://owned/settings/workspaces";
  await assert.rejects(h.call(), /SECOND_ROUTE_CHANGED/);
  assert.equal(h.actions.includes("assert-current"), false);
});

for (const [status, category] of [
  [429, "http-rate-limited"],
  [403, "http-client-error"],
  [500, "http-server-error"],
  [200, "unclassified"],
  [undefined, "unclassified"],
  ["429", "unclassified"],
  [600, "unclassified"],
  [429.5, "unclassified"],
])
  test(`SDK diagnostic is closed for status ${status}`, () => {
    const error = {
      status,
      message: "SECRET",
      code: "SECRET",
      errors: [{ code: "SECRET" }],
      clerkTraceId: "SECRET",
    };
    const result = safeSdkFailure(error);
    assert.equal(result.category, category);
    assert.equal(
      result.status,
      Number.isInteger(status) && status >= 100 && status <= 599
        ? status
        : null,
    );
    assert.equal(JSON.stringify(result).includes("SECRET"), false);
  });
test("SDK diagnostic ignores accessors and hostile objects", () => {
  let called = false;
  const accessor = {
    get status() {
      called = true;
      throw Error("SECRET");
    },
  };
  for (const value of [
    accessor,
    null,
    undefined,
    new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw Error("SECRET");
        },
      },
    ),
  ])
    assert.deepEqual(safeSdkFailure(value), {
      status: null,
      category: "unclassified",
    });
  assert.equal(called, false);
});
for (const failure of ["sdk", "diagnostic-write", "accept", "result-write"])
  test(`actual authEffect diagnostic preserves ${failure} outcome`, async () => {
    const primary = Object.assign(Error("SECRET"), { status: 429 });
    const env = {
      run: { authEffects: [] },
      fixtureProvisioningUnknown: false,
      safeSdkFailure,
      durableAuthBarrier: async () => {},
      bounded: (p) => p,
      persist: async () => {
        if (failure === "diagnostic-write" || failure === "result-write")
          throw primary;
      },
    };
    vm.createContext(env);
    vm.runInContext(
      source.slice(
        source.indexOf("  async function authEffect("),
        source.indexOf("  async function deleteExact("),
      ),
      env,
    );
    let calls = 0;
    await assert.rejects(
      env.authEffect(
        "synthetic",
        { purpose: "second-B" },
        async () => {
          calls++;
          if (failure === "sdk" || failure === "diagnostic-write")
            throw primary;
          return {};
        },
        async () => {
          if (failure === "accept") throw primary;
        },
      ),
      (error) => error === primary,
    );
    assert.equal(calls, 1);
    assert.equal(env.fixtureProvisioningUnknown, true);
    const entry = env.run.authEffects[0];
    if (failure === "sdk" || failure === "diagnostic-write") {
      assert.deepEqual(entry.sdkFailure, {
        status: 429,
        category: "http-rate-limited",
      });
      assert.equal(entry.state, "pending");
    } else assert.equal(entry.sdkFailure, undefined);
    assert.equal(JSON.stringify(entry).includes("SECRET"), false);
    assert.equal(safeErrorCode(primary), "UNCLASSIFIED_FAILURE");
  });
