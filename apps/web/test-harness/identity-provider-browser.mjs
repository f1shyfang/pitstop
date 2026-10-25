import { mkdirSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "..");
const repository = path.resolve(app, "../..");
const pnpm = path.join(repository, "node_modules/.pnpm");
const esbuildDir = readdirSync(pnpm).find((name) =>
  name.startsWith("esbuild@"),
);
if (!esbuildDir)
  throw new Error("The workspace's pinned esbuild runtime is unavailable.");
const esbuildModule = await import(
  pathToFileURL(path.join(pnpm, esbuildDir, "node_modules/esbuild/lib/main.js"))
);
const { build } = esbuildModule;
const entry = path.join(here, "identity-provider-entry.tsx");
const clerkMock = `
  import React, { useSyncExternalStore } from "react";
  let auth = { isLoaded: false, isSignedIn: false, userId: null };
  const listeners = new Set();
  const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
  const snapshot = () => auth;
  window.__identitySetAuth = (next) => { auth = next; window.__identityAuth = next; for (const listener of listeners) listener(); };
  window.__identityGetAuth = () => auth;
  export function useAuth() { return useSyncExternalStore(subscribe, snapshot, snapshot); }
  export function useClerk() { return { signOut: async () => window.__identitySetAuth({ isLoaded: true, isSignedIn: false, userId: null }) }; }
  export function UserProfile() { return React.createElement('div', null, 'Mock Clerk profile settings'); }
`;
const bundle = await build({
  entryPoints: [entry],
  bundle: true,
  write: false,
  platform: "browser",
  format: "iife",
  target: "es2022",
  tsconfig: path.join(app, "tsconfig.json"),
  plugins: [
    {
      name: "mock-clerk-only",
      setup(build) {
        build.onResolve({ filter: /^@clerk\/nextjs$/ }, () => ({
          path: "clerk-mock",
          namespace: "identity-harness",
        }));
        build.onResolve({ filter: /^next\/link$/ }, () => ({
          path: "link-mock",
          namespace: "identity-harness",
        }));
        build.onLoad(
          { filter: /^clerk-mock$/, namespace: "identity-harness" },
          () => ({ contents: clerkMock, loader: "js", resolveDir: app }),
        );
        build.onLoad(
          { filter: /^link-mock$/, namespace: "identity-harness" },
          () => ({
            contents: `import React from "react"; export default function Link({href,children,...props}) { return React.createElement("a", {href, ...props}, children); }`,
            loader: "js",
            resolveDir: app,
          }),
        );
      },
    },
  ],
});
const playwrightRequire = process.env.PLAYWRIGHT_MODULE
  ? createRequire(path.resolve(process.env.PLAYWRIGHT_MODULE))
  : createRequire(import.meta.url);
const { chromium } = playwrightRequire("playwright");
const launchOptions = {
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--no-proxy-server"],
};
if (process.env.CHROMIUM_EXECUTABLE_PATH)
  launchOptions.executablePath = process.env.CHROMIUM_EXECUTABLE_PATH;
if (process.env.CHROMIUM_RUNTIME_DIR) {
  launchOptions.env = {
    ...process.env,
    LD_LIBRARY_PATH: process.env.CHROMIUM_RUNTIME_DIR,
    FONTCONFIG_PATH: path.join(process.env.CHROMIUM_RUNTIME_DIR, "fonts"),
  };
}
const browser = await chromium.launch(launchOptions);
const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
const browserErrors = [];
page.on("pageerror", (error) =>
  browserErrors.push(`${error.message}\n${error.stack || ""}`),
);
page.on("console", (message) => {
  if (message.type() === "error") browserErrors.push(message.text());
});
await page.setContent('<div id="root"></div>');
await page.evaluate(() => {
  window.__identityAuth = { isLoaded: false, isSignedIn: false, userId: null };
  window.__pendingApi = {};
  window.__fetchLog = [];
  window.__identityResult = null;
  window.__holdNextBootstrap = false;
  window.__holdNextSelection = false;
  window.__canonicalSelection = { a: "workspace-a", b: "workspace-b" };
  window.__workspaceOwner = { "workspace-a": "actor-a" };
  window.__members = [
    {
      id: "actor-a",
      userId: "actor-a",
      displayName: "Fixture a",
      email: "a@example.test",
      joinedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      id: "member-1",
      userId: "member-1",
      displayName: "Member One",
      email: "one@example.test",
      joinedAt: "2026-01-02T00:00:00.000Z",
    },
    {
      id: "member-2",
      userId: "member-2",
      displayName: "Member Two",
      email: "two@example.test",
      joinedAt: "2026-01-03T00:00:00.000Z",
    },
  ];
  window.__invitations = [];
  window.__workspacePreference = {
    language: "English",
    notificationEmailEnabled: true,
    failedPosts: true,
    disclosureReview: true,
    version: 1,
  };
  window.__memberPreference = {
    readyToReview: true,
    dailyDigest: true,
    urgentDecisions: true,
    unfinishedWork: false,
    usageCap: false,
    socialAccounts: true,
    version: 1,
  };
  window.__profilePreference = { timezone: "UTC", region: null, version: 1 };
  window.__activityFailure = false;
  window.fetch = async (url, init = {}) => {
    const value = String(url);
    const method = (init.method || "GET").toUpperCase();
    window.__fetchLog.push({ value, method });
    const envelope = (data) =>
      new Response(
        JSON.stringify({ data, meta: { requestId: "ui-harness" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    if (value.startsWith("/api/identity/bootstrap") && method === "POST") {
      const subject = window.__identityAuth.userId;
      const actorSuffix = subject === "clerk-b" ? "b" : "a";
      const rows =
        actorSuffix === "b"
          ? [
              {
                id: "workspace-b",
                name: "Beta workspace",
                role: "owner",
                joinedAt: "2026-01-01T00:00:00.000Z",
              },
            ]
          : [
              {
                id: "workspace-a",
                name: "Alpha workspace",
                role: "owner",
                joinedAt: "2026-01-01T00:00:00.000Z",
              },
              {
                id: "workspace-b",
                name: "Beta workspace",
                role: "member",
                joinedAt: "2026-01-02T00:00:00.000Z",
              },
            ];
      for (const row of rows)
        row.name = window.__workspaceNames?.[row.id] || row.name;
      for (const row of rows)
        row.role =
          (window.__workspaceOwner[row.id] ||
            (row.id === "workspace-b" ? "actor-b" : "actor-a")) ===
          `actor-${actorSuffix}`
            ? "owner"
            : "member";
      const result = envelope({
        actor: {
          id: `actor-${actorSuffix}`,
          displayName: `Fixture ${actorSuffix}`,
          email: null,
          imageUrl: null,
          timezone: "UTC",
          region: null,
        },
        workspaces: rows,
        selectedWorkspaceId:
          window.__canonicalSelection?.[actorSuffix] || rows[0].id,
        preferenceVersion: 1,
        nextWorkspaceCursor: null,
      });
      if (actorSuffix === "b" && window.__holdNextBootstrap) {
        window.__holdNextBootstrap = false;
        return await new Promise((resolve) => {
          window.__resumeBootstrap = () => resolve(result);
        });
      }
      return result;
    }
    if (
      value.startsWith("/api/identity/me/preferences") &&
      method === "PATCH"
    ) {
      const body = JSON.parse(init.body || "{}");
      if (body.selectedWorkspaceId && window.__failNextSelection) {
        window.__failNextSelection = false;
        return new Response(
          JSON.stringify({
            error: {
              code: "CONFLICT",
              message: "Preference version conflict",
              requestId: "ui-harness",
            },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      }
      if (body.selectedWorkspaceId && window.__holdNextSelection) {
        window.__holdNextSelection = false;
        return await new Promise((resolve) => {
          window.__resumeSelection = () => {
            const suffix =
              window.__identityAuth.userId === "clerk-b" ? "b" : "a";
            window.__canonicalSelection = {
              ...window.__canonicalSelection,
              [suffix]: body.selectedWorkspaceId,
            };
            resolve(
              envelope({
                preferences: {
                  version: 2,
                  selectedWorkspaceId: body.selectedWorkspaceId,
                },
              }),
            );
          };
        });
      }
      if (body.selectedWorkspaceId) {
        const suffix = window.__identityAuth.userId === "clerk-b" ? "b" : "a";
        window.__canonicalSelection = {
          ...window.__canonicalSelection,
          [suffix]: body.selectedWorkspaceId,
        };
      }
      if (body.timezone !== undefined)
        window.__profilePreference.timezone = body.timezone;
      if (body.region !== undefined)
        window.__profilePreference.region = body.region;
      window.__profilePreference.version += 1;
      return envelope({ preferences: { ...window.__profilePreference } });
    }
    if (value === "/api/identity/me" && method === "GET") {
      return envelope({
        actor: {
          timezone: window.__profilePreference.timezone,
          region: window.__profilePreference.region,
        },
        preferenceVersion: window.__profilePreference.version,
      });
    }
    const scoped = value.match(
      /^\/api\/identity\/workspaces\/([^?]+)\/(members|invitations|audit|preferences)(?:\?(.*))?$/,
    );
    if (scoped) {
      const [, workspaceId, collection, query] = scoped;
      if (collection === "preferences" && method === "GET")
        return envelope({
          workspace: { ...window.__workspacePreference },
          member: { ...window.__memberPreference },
        });
      if (collection === "preferences" && method === "PATCH") {
        const body = JSON.parse(init.body || "{}");
        if (body.workspaceVersion !== undefined) {
          for (const key of [
            "language",
            "notificationEmailEnabled",
            "failedPosts",
            "disclosureReview",
          ])
            if (body[key] !== undefined)
              window.__workspacePreference[key] = body[key];
          window.__workspacePreference.version += 1;
          return envelope({
            workspace: { ...window.__workspacePreference },
            member: { ...window.__memberPreference },
          });
        }
        if (body.memberVersion !== undefined) {
          Object.assign(window.__memberPreference, body.personal || {});
          window.__memberPreference.version += 1;
          return envelope({
            workspace: { ...window.__workspacePreference },
            member: { ...window.__memberPreference },
          });
        }
      }
      if (collection === "members" && method === "GET") {
        const owner =
          window.__workspaceOwner[workspaceId] ||
          (workspaceId === "workspace-b" ? "actor-b" : "actor-a");
        const items = window.__members.map((member) => ({
          ...member,
          role: member.userId === owner ? "owner" : "member",
        }));
        return envelope({ items, nextCursor: null });
      }
      if (collection === "invitations" && method === "GET")
        return envelope({ items: window.__invitations, nextCursor: null });
      if (collection === "invitations" && method === "POST") {
        const body = JSON.parse(init.body || "{}");
        const invitation = {
          id: "invite-1",
          email: body.email,
          status: "pending",
          expiresAt: "2026-11-08T00:00:00.000Z",
          createdAt: "2026-10-25T00:00:00.000Z",
          deliveryStatus: "queued",
        };
        window.__invitations = [invitation, ...window.__invitations];
        return envelope({ invitation, outcome: "created" });
      }
      if (collection === "audit" && method === "GET") {
        const cursor = new URLSearchParams(query || "").get("cursor");
        if (cursor === "cursor-3" && window.__activityFailure)
          return new Response(
            JSON.stringify({
              error: {
                code: "INTERNAL_ERROR",
                message: "Activity page temporarily unavailable",
                requestId: "ui-harness",
              },
            }),
            { status: 500, headers: { "content-type": "application/json" } },
          );
        const items =
          cursor === "cursor-2"
            ? [
                {
                  id: "evt-2",
                  action: "identity.member.added",
                  targetType: "member",
                  targetId: "member-1",
                  actor: { id: "actor-a", displayName: "Fixture a" },
                  actorKind: "user",
                  metadata: {},
                  createdAt: "2026-10-24T00:00:00.000Z",
                },
              ]
            : [
                {
                  id: "evt-1",
                  action: "identity.workspace.renamed",
                  targetType: "workspace",
                  targetId: workspaceId,
                  actor: { id: "actor-a", displayName: "Fixture a" },
                  actorKind: "user",
                  metadata: {},
                  createdAt: "2026-10-23T00:00:00.000Z",
                },
              ];
        return envelope({
          items,
          nextCursor:
            cursor === "cursor-2" ? "cursor-3" : cursor ? null : "cursor-2",
        });
      }
    }
    const invitationAction = value.match(
      /^\/api\/identity\/workspaces\/([^?]+)\/invitations\/([^/]+)\/(resend|revoke)$/,
    );
    if (invitationAction && method === "POST") {
      const [, , id, action] = invitationAction;
      window.__invitations = window.__invitations.map((item) =>
        item.id === id && action === "revoke"
          ? { ...item, status: "revoked" }
          : item,
      );
      return envelope({
        invitation: window.__invitations.find((item) => item.id === id),
        possibleDuplicate: false,
      });
    }
    const removal = value.match(
      /^\/api\/identity\/workspaces\/([^?]+)\/members\/([^?]+)$/,
    );
    if (removal && method === "DELETE") {
      window.__members = window.__members.filter(
        (member) => member.userId !== removal[2],
      );
      return envelope({ removed: true });
    }
    const transfer = value.match(
      /^\/api\/identity\/workspaces\/([^?]+)\/transfer$/,
    );
    if (transfer && method === "POST") {
      const body = JSON.parse(init.body || "{}");
      window.__workspaceOwner[transfer[1]] = body.targetUserId;
      return envelope({
        workspaceId: transfer[1],
        ownerUserId: body.targetUserId,
        version: body.version + 1,
      });
    }
    const workspaceDetails = value.match(
      /^\/api\/identity\/workspaces\/([^?]+)$/,
    );
    if (workspaceDetails && method === "GET") {
      const workspaceId = workspaceDetails[1];
      const fallback =
        workspaceId === "workspace-b" ? "Beta workspace" : "Alpha workspace";
      const name = window.__workspaceNames?.[workspaceId] || fallback;
      return envelope({ workspace: { id: workspaceId, name }, version: 1 });
    }
    if (workspaceDetails && method === "PATCH") {
      const workspaceId = workspaceDetails[1];
      const body = JSON.parse(init.body || "{}");
      window.__workspaceNames = {
        ...window.__workspaceNames,
        [workspaceId]: body.name,
      };
      return envelope({
        workspace: { id: workspaceId, name: body.name },
        version: 2,
      });
    }
    if (value.startsWith("/api/test/")) {
      const key =
        value.match(/\/api\/test\/([^?]+)/)?.[1] +
        ":" +
        new URLSearchParams(value.split("?")[1] || "").get("kind");
      return await new Promise((resolve) => {
        window.__pendingApi[key] = (outcome) =>
          outcome === "error"
            ? resolve(
                new Response(
                  JSON.stringify({
                    error: {
                      code: "INTERNAL_ERROR",
                      message: "Late fixture failure",
                      requestId: "ui-harness",
                    },
                  }),
                  {
                    status: 500,
                    headers: { "content-type": "application/json" },
                  },
                ),
              )
            : resolve(envelope({ ok: true }));
      });
    }
    return new Response(
      JSON.stringify({
        error: {
          code: "NOT_FOUND",
          message: "No harness route",
          requestId: "ui-harness",
        },
      }),
      { status: 404, headers: { "content-type": "application/json" } },
    );
  };
});
console.log("Harness HTML loaded");
await page.addScriptTag({ content: bundle.outputFiles[0].text });
console.log("Production provider bundle loaded");
await page
  .waitForFunction(() => typeof window.__identitySetAuth === "function", null, {
    timeout: 5000,
  })
  .catch(async (error) => {
    console.error(
      "Clerk mock initialization failed",
      await page.evaluate(() => document.body.textContent),
      browserErrors,
    );
    throw error;
  });
await page.evaluate(() =>
  window.__identitySetAuth({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-a",
  }),
);
await page
  .waitForFunction(
    () =>
      window.__identitySnapshot?.().status === "ready" &&
      window.__identitySnapshot?.().actorId === "actor-a",
    null,
    { timeout: 5000 },
  )
  .catch(async (error) => {
    console.error(
      "Actor A bootstrap did not complete",
      await page.locator("body").textContent(),
      browserErrors,
      await page.evaluate(() => window.__fetchLog),
    );
    throw error;
  });
const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};
const snapshot = () => page.evaluate(() => window.__identitySnapshot());
const a = await snapshot();
assert(
  a.actorId === "actor-a" && a.workspaceId === "workspace-a",
  "Actor A bootstrap did not become ready.",
);
await page.getByText("Alpha workspace", { exact: true }).first().waitFor();
await page.getByRole("button", { name: "Rename" }).click();
await page.getByLabel("Workspace name").fill("Alpha renamed");
await page.getByRole("button", { name: "Save name" }).click();
await page.waitForFunction(
  () => window.__identityNotice === "Workspace name saved.",
);
await page.waitForFunction(
  () => window.__identitySnapshot?.().status === "ready",
);
await page.getByText("Alpha renamed", { exact: true }).first().waitFor();
await page.getByLabel("Language").selectOption("Japanese");
await page.waitForFunction(
  () => window.__workspacePreference.language === "Japanese",
);
await page.getByRole("switch", { name: "Failed posts" }).click();
await page.waitForFunction(
  () => window.__workspacePreference.failedPosts === false,
);
await page.getByRole("switch", { name: "Daily digest" }).click();
await page.waitForFunction(
  () => window.__memberPreference.dailyDigest === false,
);
await page.getByLabel("Timezone").selectOption("Australia/Sydney");
await page.waitForFunction(
  () => window.__profilePreference.timezone === "Australia/Sydney",
);
await page.getByLabel("Region").selectOption("AU");
await page.waitForFunction(() => window.__profilePreference.region === "AU");
await page.getByRole("button", { name: "Load more activity" }).click();
await page.getByText("identity member added", { exact: true }).waitFor();
await page.evaluate(() => {
  window.__activityFailure = true;
});
await page.getByRole("button", { name: "Load more activity" }).click();
await page
  .getByRole("alert")
  .filter({ hasText: "Activity page temporarily unavailable" })
  .waitFor();
await page.getByLabel("Invite email").fill("invitee@example.test");
await page.getByRole("button", { name: "Send invitation" }).click();
await page.waitForFunction(
  () =>
    window.__identityNotice ===
    "Invitation queued. Delivery is not confirmed yet.",
);
await page.getByText("invitee@example.test", { exact: true }).waitFor();
await page.getByRole("button", { name: "Resend" }).click();
await page.waitForFunction(
  () =>
    window.__identityNotice ===
    "Invitation requeued. Delivery is not confirmed yet.",
);
await page
  .locator(".info-row")
  .filter({ hasText: "Member One" })
  .getByRole("button", { name: "Remove" })
  .click();
await page
  .getByRole("dialog")
  .getByRole("button", { name: "Remove member" })
  .click();
await page.waitForFunction(
  () => !window.__members.some((member) => member.userId === "member-1"),
);
await page
  .locator(".info-row")
  .filter({ hasText: "Member Two" })
  .getByRole("button", { name: "Transfer ownership" })
  .click();
await page
  .getByRole("dialog")
  .getByRole("button", { name: "Transfer ownership" })
  .click();
await page.waitForFunction(
  () => window.__identityNotice === "Ownership transferred.",
);
await page.waitForFunction(
  () =>
    window.__workspaceOwner["workspace-a"] === "member-2" &&
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-a" &&
    window.__identitySnapshot?.().role === "member",
);
assert(
  (await page.getByText("Owner only", { exact: true }).count()) >= 1,
  "Member role did not hide owner-only notification controls.",
);
assert(
  await page.getByLabel("Language").isDisabled(),
  "Member role can still change workspace language.",
);
await page.getByRole("button", { name: "Sign out" }).last().click();
await page
  .waitForFunction(
    () => window.__identitySnapshot?.().status === "signed_out",
    null,
    { timeout: 5000 },
  )
  .catch(async (error) => {
    console.error(
      "Account sign-out did not clear the provider",
      await snapshot(),
      await page.evaluate(() => window.__identityGetAuth()),
      await page.locator("body").textContent(),
      browserErrors,
    );
    throw error;
  });
await page.evaluate(() =>
  window.__identitySetAuth({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-a",
  }),
);
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-a",
);
await page.evaluate(() => window.__identityStartRequest("late-success"));
await page.waitForFunction(
  () => !!window.__pendingApi["workspace-a:late-success"],
);
await page.evaluate(() => {
  window.__holdNextBootstrap = true;
  window.__identitySetAuth({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-b",
  });
});
await page.waitForFunction(
  () => typeof window.__resumeBootstrap === "function",
);
const immediatelyAfterActorSwitch = await snapshot();
console.log(
  "immediate actor switch snapshot:",
  JSON.stringify(immediatelyAfterActorSwitch),
);
assert(
  immediatelyAfterActorSwitch.status === "loading" &&
    immediatelyAfterActorSwitch.actorId === null,
  "Actor A remained visible after Clerk subject changed.",
);
await page.evaluate(() => window.__resumeBootstrap());
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-b",
);
await page.getByText("Beta workspace", { exact: true }).first().waitFor();
await page.evaluate(() =>
  window.__pendingApi["workspace-a:late-success"]("success"),
);
await page.waitForFunction(
  () => window.__identityResult?.kind === "late-success",
);
assert(
  (await page.evaluate(() => window.__identityResult.error)) === "AbortError",
  "Late successful Actor A response was not discarded.",
);
await page.evaluate(() =>
  window.__identitySetAuth({ isLoaded: true, isSignedIn: false, userId: null }),
);
const immediatelyAfterSignOut = await snapshot();
assert(
  immediatelyAfterSignOut.status === "signed_out" &&
    immediatelyAfterSignOut.actorId === null,
  "Signed-in actor remained visible after sign out.",
);
await page.evaluate(() =>
  window.__identitySetAuth({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-a",
  }),
);
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-a",
);
await page.evaluate(() => window.__identityStartRequest("late-error"));
await page.waitForFunction(
  () => !!window.__pendingApi["workspace-a:late-error"],
);
await page.evaluate(() => {
  window.__holdNextSelection = true;
  window.__selectionPromise = window.__identitySelect("workspace-b");
});
await page.waitForFunction(
  () => typeof window.__resumeSelection === "function",
);
const duringSelection = await snapshot();
assert(
  duringSelection.status === "loading" &&
    duringSelection.workspaceId === "workspace-b",
  "Old workspace context remained active while selection was pending.",
);
await page.evaluate(() => window.__resumeSelection());
await page.evaluate(() => window.__selectionPromise);
await page.evaluate(() =>
  window.__pendingApi["workspace-a:late-error"]("error"),
);
await page.waitForFunction(
  () => window.__identityResult?.kind === "late-error",
);
assert(
  (await page.evaluate(() => window.__identityResult.error)) === "AbortError",
  "Late failing Actor A request was not discarded after workspace switch.",
);
await page.evaluate(() => window.__identitySelect("workspace-a"));
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().workspaceId === "workspace-a",
);
await page.evaluate(() => {
  window.__failNextSelection = true;
});
const failedSelection = await page.evaluate(async () => {
  try {
    await window.__identitySelect("workspace-b");
    return "resolved";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
});
assert(
  failedSelection.includes("Preference version conflict"),
  "Failed preference patch did not surface its API conflict.",
);
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().workspaceId === "workspace-a",
);
assert(
  (await page.locator("body").textContent()).includes("Current workspace"),
  "Rendered workspace settings did not show the selected workspace state.",
);
console.log(
  "PASS: production WorkspaceProvider + useWorkspaceApi in isolated mocked-Clerk browser harness",
);
console.log("A->B immediate:", JSON.stringify(immediatelyAfterActorSwitch));
console.log("sign out immediate:", JSON.stringify(immediatelyAfterSignOut));
console.log("workspace selection pending:", JSON.stringify(duringSelection));
console.log(
  "failed selection recovery:",
  failedSelection,
  JSON.stringify(await snapshot()),
);
console.log("browser errors:", JSON.stringify(browserErrors));
const evidenceDirectory = path.resolve(
  process.env.IDENTITY_EVIDENCE_DIR || path.join(here, "artifacts"),
);
mkdirSync(evidenceDirectory, { recursive: true });
await page.screenshot({
  path: path.join(evidenceDirectory, "identity-provider-browser.png"),
  fullPage: true,
});
await page.setViewportSize({ width: 390, height: 844 });
assert(
  await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  ),
  "Rendered workspace settings overflow the mobile viewport.",
);
await page.screenshot({
  path: path.join(evidenceDirectory, "identity-provider-browser-mobile.png"),
  fullPage: true,
});
await browser.close();
