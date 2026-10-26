import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.resolve(here, "..");
const evidenceDirectory = path.resolve(
  process.env.IDENTITY_EVIDENCE_DIR || path.join(here, "artifacts"),
);
mkdirSync(evidenceDirectory, { recursive: true });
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
  export function SignInButton({ children }) { return React.cloneElement(children, { onClick: () => window.__identitySetAuth({ isLoaded: true, isSignedIn: true, userId: "clerk-a" }) }); }
  export function UserProfile() { return React.createElement('div', null, 'Mock Clerk profile settings'); }
`;
const navigationMock = `
  import { useSyncExternalStore } from "react";
  const listeners = new Set();
  const subscribe = (listener) => { listeners.add(listener); return () => listeners.delete(listener); };
  const getPath = () => window.__identityPath || "/home";
  window.__identityNavigate = (path) => { window.__identityPath = path; for (const listener of listeners) listener(); };
  export function usePathname() { return useSyncExternalStore(subscribe, getPath, getPath); }
  export function useRouter() { return { push: window.__identityNavigate, replace: window.__identityNavigate }; }
  export function useSearchParams() { return new URLSearchParams(window.location.search); }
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
        build.onResolve({ filter: /^next\/image$/ }, () => ({
          path: "image-mock",
          namespace: "identity-harness",
        }));
        build.onResolve({ filter: /^next\/navigation$/ }, () => ({
          path: "navigation-mock",
          namespace: "identity-harness",
        }));
        build.onLoad(
          { filter: /^clerk-mock$/, namespace: "identity-harness" },
          () => ({ contents: clerkMock, loader: "js", resolveDir: app }),
        );
        build.onLoad(
          { filter: /^link-mock$/, namespace: "identity-harness" },
          () => ({
            contents: `import React from "react"; export default function Link({href,children,onClick,...props}) { return React.createElement("a", {href, ...props, onClick: (event) => { onClick?.(event); if (!event.defaultPrevented && href?.startsWith("/")) { event.preventDefault(); window.__identityNavigate?.(href); } }}, children); }`,
            loader: "js",
            resolveDir: app,
          }),
        );
        build.onLoad(
          { filter: /^image-mock$/, namespace: "identity-harness" },
          () => ({
            contents: `import React from "react"; export default function Image(props) { return React.createElement("img", props); }`,
            loader: "js",
            resolveDir: app,
          }),
        );
        build.onLoad(
          { filter: /^navigation-mock$/, namespace: "identity-harness" },
          () => ({ contents: navigationMock, loader: "js", resolveDir: app }),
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
await page.addInitScript(() => {
  let nextIdentityOperation = 0;
  Object.defineProperty(window.crypto, "randomUUID", {
    configurable: true,
    value: () =>
      `00000000-0000-4000-8000-${String(++nextIdentityOperation).padStart(12, "0")}`,
  });
});
const browserErrors = [];
page.on("pageerror", (error) =>
  browserErrors.push(`${error.message}\n${error.stack || ""}`),
);
page.on("console", (message) => {
  if (message.type() === "error") browserErrors.push(message.text());
});
await page.route("http://identity.test/**", (route) => {
  const pathname = new URL(route.request().url()).pathname;
  if (pathname.startsWith("/fonts/")) {
    const fontName = path.basename(pathname);
    const fontPath = path.join(app, "public/fonts", fontName);
    try {
      return route.fulfill({
        contentType: "font/ttf",
        body: readFileSync(fontPath),
      });
    } catch {
      return route.fulfill({ status: 404, body: "Font not found" });
    }
  }
  return route.fulfill({
    contentType: "text/html",
    body: '<div id="root"></div><span style="position:fixed;visibility:hidden;font:14px Inter">Slowlane</span>',
  });
});
await page.goto("http://identity.test/settings/identity");
await page.addStyleTag({
  content: readFileSync(path.join(app, "src/app/globals.css"), "utf8"),
});
await page.evaluate(() => document.fonts.ready);
if (!(await page.evaluate(() => document.fonts.check("14px Inter"))))
  throw new Error(
    "The application Inter font did not load in the browser harness.",
  );
await page.evaluate(() => {
  window.__identityPath = "/settings/identity";
  window.__identityAuth = { isLoaded: false, isSignedIn: false, userId: null };
  window.__pendingApi = {};
  window.__fetchLog = [];
  window.__bootstrapCalls = 0;
  window.__identityResult = null;
  window.__holdNextBootstrap = false;
  window.__holdNextSelection = false;
  window.__holdNextCreate = false;
  window.__resumeCreate = null;
  window.__canonicalSelection = { a: "workspace-a", b: "workspace-b" };
  window.__noWorkspaces = false;
  window.__createdWorkspaces = [];
  window.__actorACreatedWorkspaces = [];
  window.__nextCreatedWorkspace = 0;
  window.__workspaceOwner = { "workspace-a": "actor-a" };
  window.__acceptedInvitation = false;
  window.__rejectInvitation = false;
  window.__acceptInvitationCalls = 0;
  window.__removedInvitationReplay = false;
  window.__selectionVersions = [];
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
  window.__invitations = Array.from({ length: 26 }, (_, index) => ({
    id: `invite-${index + 1}`,
    email: `invitation-${index + 1}@example.test`,
    status: "pending",
    expiresAt: "2026-11-08T00:00:00.000Z",
    createdAt: "2026-10-25T00:00:00.000Z",
    deliveryStatus: "queued",
  }));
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
  window.__profilePreferences = {
    a: { timezone: "UTC", region: null, version: 1 },
    b: { timezone: "UTC", region: null, version: 1 },
    new: { timezone: "UTC", region: null, version: 1 },
  };
  window.__profilePreference = window.__profilePreferences.a;
  window.__delayNextProfilePatch = false;
  window.__profilePatchActor = null;
  window.__resumeProfilePatch = null;
  window.__activityFailure = false;
  window.fetch = async (url, init = {}) => {
    const value = String(url);
    const method = (init.method || "GET").toUpperCase();
    window.__fetchLog.push({ value, method });
    const activeActorSuffix = () =>
      window.__identityAuth.userId === "clerk-b"
        ? "b"
        : window.__identityAuth.userId === "clerk-new"
          ? "new"
          : "a";
    const activeProfile = () =>
      window.__profilePreferences[activeActorSuffix()];
    const envelope = (data) =>
      new Response(
        JSON.stringify({ data, meta: { requestId: "ui-harness" } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    if (value.startsWith("/api/identity/bootstrap") && method === "POST") {
      const subject = window.__identityAuth.userId;
      const actorSuffix =
        subject === "clerk-b" ? "b" : subject === "clerk-new" ? "new" : "a";
      const rows =
        actorSuffix === "new"
          ? window.__noWorkspaces
            ? []
            : [...window.__createdWorkspaces]
          : actorSuffix === "b"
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
                ...(window.__acceptedInvitation
                  ? [
                      {
                        id: "workspace-invited",
                        name: "Invited workspace",
                        role: "member",
                        joinedAt: "2026-10-25T00:00:00.000Z",
                      },
                    ]
                  : []),
                ...window.__actorACreatedWorkspaces,
              ];
      window.__bootstrapCalls += 1;
      for (const row of rows)
        row.name = window.__workspaceNames?.[row.id] || row.name;
      for (const row of rows)
        row.role =
          (window.__workspaceOwner[row.id] ||
            (row.id === "workspace-b" || row.id === "workspace-invited"
              ? "actor-b"
              : row.id.startsWith("workspace-created-")
                ? "actor-new"
                : "actor-a")) === `actor-${actorSuffix}`
            ? "owner"
            : "member";
      const result = envelope({
        actor: {
          id: `actor-${actorSuffix}`,
          displayName:
            actorSuffix === "new"
              ? "Synthetic Workspace Owner With A Long Unbroken Identifier 20261026"
              : `Fixture ${actorSuffix}`,
          email:
            actorSuffix === "new"
              ? "synthetic-workspace-owner-20261026-0123456789abcdef0123456789abcdef@clerk_test.example.invalid"
              : null,
          imageUrl: null,
          timezone: "UTC",
          region: null,
        },
        workspaces: rows,
        selectedWorkspaceId:
          rows.find(
            (row) => row.id === window.__canonicalSelection?.[actorSuffix],
          )?.id ||
          rows[0]?.id ||
          null,
        preferenceVersion: window.__profilePreferences[actorSuffix].version,
        nextWorkspaceCursor: null,
      });
      if (window.__holdNextBootstrap) {
        window.__holdNextBootstrap = false;
        return await new Promise((resolve) => {
          window.__resumeBootstrap = () => resolve(result);
        });
      }
      return result;
    }
    if (value === "/api/identity/workspaces" && method === "POST") {
      const body = JSON.parse(init.body || "{}");
      if (window.__holdNextCreate) {
        window.__holdNextCreate = false;
        return await new Promise((resolve) => {
          window.__resumeCreate = () =>
            resolve(
              envelope({
                workspace: {
                  id: "workspace-created-stale",
                  name: body.name,
                },
              }),
            );
        });
      }
      const id = `workspace-created-${++window.__nextCreatedWorkspace}`;
      const actorSuffix = activeActorSuffix();
      const workspace = {
        id,
        name: body.name,
        role: "owner",
        joinedAt: "2026-10-25T00:00:00.000Z",
      };
      if (actorSuffix === "a") {
        window.__actorACreatedWorkspaces = [
          ...window.__actorACreatedWorkspaces,
          workspace,
        ];
        window.__workspaceOwner[id] = "actor-a";
      } else {
        window.__createdWorkspaces = [...window.__createdWorkspaces, workspace];
        window.__workspaceOwner[id] = "actor-new";
        window.__noWorkspaces = false;
      }
      return envelope({ workspace: { id, name: workspace.name } });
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
            const suffix = activeActorSuffix();
            window.__canonicalSelection = {
              ...window.__canonicalSelection,
              [suffix]: body.selectedWorkspaceId,
            };
            window.__profilePreferences[suffix].version += 1;
            resolve(
              envelope({
                preferences: {
                  version: window.__profilePreferences[suffix].version,
                  selectedWorkspaceId: body.selectedWorkspaceId,
                },
              }),
            );
          };
        });
      }
      if (body.selectedWorkspaceId) {
        window.__selectionVersions.push(body.version);
        const suffix = activeActorSuffix();
        if (body.version !== window.__profilePreferences[suffix].version)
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
        window.__canonicalSelection = {
          ...window.__canonicalSelection,
          [suffix]: body.selectedWorkspaceId,
        };
        window.__profilePreferences[suffix].version += 1;
        return envelope({
          preferences: {
            version: window.__profilePreferences[suffix].version,
            selectedWorkspaceId: body.selectedWorkspaceId,
          },
        });
      }
      const suffix = activeActorSuffix();
      if (window.__delayNextProfilePatch) {
        window.__delayNextProfilePatch = false;
        window.__profilePatchActor = suffix;
        return await new Promise((resolve) => {
          window.__resumeProfilePatch = () => {
            window.__resumeProfilePatch = null;
            const profile = window.__profilePreferences[suffix];
            if (body.timezone !== undefined) profile.timezone = body.timezone;
            if (body.region !== undefined) profile.region = body.region;
            profile.version += 1;
            resolve(envelope({ preferences: { ...profile } }));
          };
        });
      }
      const profile = activeProfile();
      if (body.version !== profile.version)
        return new Response(
          JSON.stringify({
            error: {
              code: "CONFLICT",
              message: "Account preference version conflict",
              requestId: "ui-harness",
            },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        );
      if (body.timezone !== undefined) profile.timezone = body.timezone;
      if (body.region !== undefined) profile.region = body.region;
      profile.version += 1;
      window.__profilePreference = profile;
      return envelope({ preferences: { ...profile } });
    }
    if (value === "/api/identity/invitations/accept" && method === "POST") {
      window.__acceptInvitationCalls += 1;
      const body = JSON.parse(init.body || "{}");
      if (body.token !== "fixture-token" || window.__rejectInvitation)
        return new Response(
          JSON.stringify({
            error: {
              code: "INVITATION_INVALID",
              message: "This invitation is invalid or expired.",
              requestId: "ui-harness",
            },
          }),
          { status: 400, headers: { "content-type": "application/json" } },
        );
      if (window.__removedInvitationReplay)
        return envelope({
          workspaceId: "workspace-invited",
          outcome: "already_accepted",
          membershipActive: false,
        });
      window.__acceptedInvitation = true;
      window.__workspaceOwner["workspace-invited"] = "actor-b";
      return envelope({
        workspaceId: "workspace-invited",
        outcome: "joined",
        membershipActive: true,
      });
    }
    if (value === "/api/identity/me" && method === "GET") {
      const profile = activeProfile();
      window.__profilePreference = profile;
      return envelope({
        actor: {
          timezone: profile.timezone,
          region: profile.region,
        },
        preferenceVersion: profile.version,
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
          const owner = window.__workspaceOwner[workspaceId] || "actor-a";
          const ownerOnlyFields = [
            "notificationEmailEnabled",
            "failedPosts",
            "disclosureReview",
          ];
          if (
            owner !== "actor-a" &&
            ownerOnlyFields.some((field) => field in body)
          )
            return new Response(
              JSON.stringify({
                error: {
                  code: "FORBIDDEN",
                  message:
                    "Only a workspace owner can change notification preferences.",
                  requestId: "ui-harness",
                },
              }),
              {
                status: 403,
                headers: { "content-type": "application/json" },
              },
            );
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
        const scopedMembers = workspaceId.startsWith("workspace-created-")
          ? [
              {
                id: "actor-new",
                userId: "actor-new",
                displayName: "Fixture new",
                email: "new@example.test",
                joinedAt: "2026-10-25T00:00:00.000Z",
              },
              {
                id: "member-1",
                userId: "member-1",
                displayName: "Workspace Owner",
                email: "owner@example.test",
                joinedAt: "2026-10-25T00:00:00.000Z",
              },
            ]
          : workspaceId === "workspace-a"
            ? window.__members
            : window.__members.filter((member) => member.userId === "actor-a");
        const items = scopedMembers.map((member) => ({
          ...member,
          role: member.userId === owner ? "owner" : "member",
        }));
        return envelope({ items, nextCursor: null });
      }
      if (collection === "invitations" && method === "GET") {
        const cursor = new URLSearchParams(query || "").get("cursor");
        const items =
          cursor === "invitation-page-2"
            ? window.__invitations.slice(25)
            : window.__invitations.slice(0, 25);
        const nextCursor =
          !cursor && window.__invitations.length > 25
            ? "invitation-page-2"
            : null;
        return envelope({ items, nextCursor });
      }
      if (collection === "invitations" && method === "POST") {
        const body = JSON.parse(init.body || "{}");
        const invitation = {
          id: "invite-created",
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
    const leave = value.match(/^\/api\/identity\/workspaces\/([^?]+)\/leave$/);
    if (leave && method === "POST") {
      const workspaceId = leave[1];
      window.__createdWorkspaces = window.__createdWorkspaces.filter(
        (workspace) => workspace.id !== workspaceId,
      );
      return envelope({ left: true });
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
    const billingSummary = value.match(
      /^\/api\/billing\/workspaces\/([^/?]+)\/summary$/,
    );
    if (billingSummary && method === "GET") {
      const [, workspaceId] = billingSummary;
      const identity = window.__identitySnapshot?.();
      const workspaceIds = window.__identityWorkspaces?.() ?? [];
      if (
        identity?.status !== "ready" ||
        !identity.actorId ||
        !workspaceIds.includes(workspaceId)
      )
        return new Response(
          JSON.stringify({
            error: {
              code: "NOT_FOUND",
              message: "Resource not found.",
              requestId: "ui-harness",
            },
          }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      return envelope({
        availability: {
          state: "unconfigured",
          reason: "workspace_billing_unconfigured",
        },
        scope: "workspace",
        plan: null,
        credits: null,
        capabilities: [
          "creative.dispatch",
          "creative.static",
          "creative.video",
          "storage.write",
          "api.access",
        ].map((capability) => ({
          capability,
          decision: "unavailable",
          reason: "workspace_billing_unconfigured",
        })),
        asOf: new Date().toISOString(),
      });
    }
    if (value.startsWith("/api/test/")) {
      const kind = new URLSearchParams(value.split("?")[1] || "").get("kind");
      const status =
        kind === "unauthorized"
          ? 401
          : kind === "forbidden"
            ? 403
            : kind === "missing"
              ? 404
              : null;
      if (status) {
        return new Response(
          JSON.stringify({
            error: {
              code:
                status === 401
                  ? "UNAUTHENTICATED"
                  : status === 403
                    ? "FORBIDDEN"
                    : "NOT_FOUND",
              message: `Harness ${status} response`,
              requestId: "ui-harness",
            },
          }),
          { status, headers: { "content-type": "application/json" } },
        );
      }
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
assert(
  (await snapshot()).preferenceVersion ===
    (await page.evaluate(() => window.__profilePreferences.a.version)),
  "Account preference save did not synchronize the provider version.",
);
await page.evaluate(() => window.__identitySelect("workspace-b"));
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().workspaceId === "workspace-b",
);
assert(
  (await page.evaluate(() => window.__selectionVersions.at(-1))) === 3,
  "Workspace switch did not use the latest actor preference version.",
);
await page.evaluate(() => window.__identitySelect("workspace-a"));
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().workspaceId === "workspace-a",
);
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
await page.getByRole("button", { name: "Load more invitations" }).click();
await page.getByText("invitation-26@example.test", { exact: true }).waitFor();
await page
  .locator(".info-row")
  .filter({ hasText: "invitation-26@example.test" })
  .getByRole("button", { name: "Resend" })
  .click();
await page.waitForFunction(
  () =>
    window.__identityNotice ===
    "Invitation requeued. Delivery is not confirmed yet.",
);
await page
  .locator(".info-row")
  .filter({ hasText: "invitee@example.test" })
  .getByRole("button", { name: "Resend" })
  .click();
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
  !(await page.getByLabel("Language").isDisabled()),
  "Member role should be able to change workspace language.",
);
await page.getByLabel("Language").selectOption("French");
await page.waitForFunction(
  () => window.__workspacePreference.language === "French",
);
assert(
  (await page.getByRole("switch", { name: "Failed posts" }).count()) === 0,
  "Member role should not see owner-only notification controls.",
);
const memberOwnerOnlyAttempt = await page.evaluate(async () => {
  const response = await window.fetch(
    "/api/identity/workspaces/workspace-a/preferences",
    {
      method: "PATCH",
      body: JSON.stringify({
        workspaceVersion: window.__workspacePreference.version,
        language: "German",
        failedPosts: true,
      }),
    },
  );
  return response.status;
});
assert(
  memberOwnerOnlyAttempt === 403,
  "Mixed member/owner preference patch was not denied.",
);
assert(
  await page.evaluate(
    () =>
      window.__workspacePreference.language === "French" &&
      window.__workspacePreference.failedPosts === false,
  ),
  "Denied owner-only notification patch changed workspace preferences.",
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
for (const kind of ["forbidden", "missing"]) {
  const previousBootstrapCount = await page.evaluate(
    () => window.__bootstrapCalls,
  );
  await page.evaluate((requestKind) => {
    window.__identityStartRequest(requestKind);
  }, kind);
  await page.waitForFunction(
    (requestKind) => window.__identityResult?.kind === requestKind,
    kind,
  );
  await page.waitForFunction(
    (previousCount) =>
      window.__bootstrapCalls > previousCount &&
      window.__identitySnapshot?.().status === "ready",
    previousBootstrapCount,
  );
  assert(
    (await snapshot()).actorId === "actor-a",
    `A ${kind} response did not reconcile workspace identity.`,
  );
}
await page.evaluate(() => window.__identityStartRequest("unauthorized"));
await page.waitForFunction(
  () => window.__identityResult?.kind === "unauthorized",
);
await page.waitForFunction(
  () => window.__identitySnapshot?.().status === "signed_out",
);
assert(
  (await snapshot()).actorId === null,
  "A current 401 response did not clear the actor context.",
);
await page.evaluate(() => window.dispatchEvent(new Event("focus")));
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-a",
);
await page.evaluate(() => {
  window.__delayNextProfilePatch = true;
});
await page.getByLabel("Timezone").selectOption("UTC");
await page.waitForFunction(
  () => typeof window.__resumeProfilePatch === "function",
);
await page.evaluate(() =>
  window.__identitySetAuth({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-b",
  }),
);
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-b",
);
await page.waitForFunction(
  () => document.querySelector("#identity-timezone")?.value === "UTC",
);
await page.evaluate(() => window.__resumeProfilePatch());
await page.waitForFunction(
  () =>
    window.__profilePreferences.a.timezone === "UTC" &&
    !window.__resumeProfilePatch,
);
assert(
  (await page.getByLabel("Timezone").inputValue()) === "UTC",
  "A delayed Actor A profile response overwrote Actor B preferences.",
);
assert(
  !(await page
    .getByRole("alert")
    .filter({ hasText: "Account context changed" })
    .count()),
  "A stale profile response surfaced an account-context error.",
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
await page.evaluate(async () => {
  window.__workspaceOwner["workspace-a"] = "actor-a";
  await window.__identityRefresh?.();
});
await page.waitForFunction(() => {
  const state = window.__identitySnapshot?.();
  const workspaces = window.__identityWorkspaces?.() ?? [];
  return (
    state?.status === "ready" &&
    state.actorId === "actor-a" &&
    state.role === "owner" &&
    state.workspaceId === "workspace-a" &&
    workspaces.includes("workspace-a") &&
    workspaces.includes("workspace-b")
  );
});
await page.screenshot({
  path: path.join(evidenceDirectory, "identity-provider-browser.png"),
  fullPage: true,
});
await page.setViewportSize({ width: 390, height: 844 });
const identityMobileOverflow = await page.evaluate(() => ({
  width: window.innerWidth,
  documentWidth: document.documentElement.scrollWidth,
  offenders: [...document.body.querySelectorAll("*")]
    .map((element) => ({
      tag: element.tagName,
      className: typeof element.className === "string" ? element.className : "",
      text: element.textContent?.trim().slice(0, 48),
      right: Math.ceil(element.getBoundingClientRect().right),
      width: Math.ceil(element.getBoundingClientRect().width),
    }))
    .filter((element) => element.right > window.innerWidth + 1)
    .slice(0, 8),
}));
assert(
  identityMobileOverflow.documentWidth <= identityMobileOverflow.width + 1,
  `Identity settings overflow the mobile viewport: ${JSON.stringify(identityMobileOverflow)}`,
);
await page.screenshot({
  path: path.join(evidenceDirectory, "identity-provider-browser-mobile.png"),
  fullPage: true,
});
await page.setViewportSize({ width: 1280, height: 850 });
await page.evaluate(() => window.__identityOpenShell());
await page.evaluate(() => window.__identityNavigate("/settings/account"));
await page.getByRole("heading", { name: "Profile and security" }).waitFor();
await page
  .getByText("Unavailable. Ad attribution controls are not connected yet.", {
    exact: true,
  })
  .waitFor();
await page
  .getByText("The classic app is unavailable from this release.", {
    exact: true,
  })
  .waitFor();
await page
  .getByText("Account deletion is unavailable in this release.", {
    exact: true,
  })
  .waitFor();
assert(
  (await page.getByRole("switch", { name: "Ad attribution" }).count()) === 0,
  "Unavailable attribution still exposes an enabled setting.",
);
assert(
  (await page
    .getByRole("button", { name: "Back to classic", exact: true })
    .count()) === 0,
  "Unavailable classic app still exposes an action.",
);
assert(
  (await page
    .getByRole("button", { name: "Delete account", exact: true })
    .count()) === 0,
  "Unavailable account deletion still exposes an action.",
);
const accountSettingsCopy = (
  (await page.locator(".settings-page").textContent()) ?? ""
).toLowerCase();
for (const obsoleteClaim of [
  "clears saved click data",
  "stops pending ad events",
  "stays open for this workspace",
  "until its sunset",
  "removes you, and every workspace you own",
  "confirm by typing your email",
]) {
  assert(
    !accountSettingsCopy.includes(obsoleteClaim),
    `Account settings still contain the obsolete claim: ${obsoleteClaim}`,
  );
}
await page.getByText("Mock Clerk profile settings", { exact: true }).waitFor();
await page.getByRole("button", { name: "Sign out", exact: true }).waitFor();
await page.getByLabel("Timezone").waitFor();
await page.getByLabel("Region").waitFor();
await page.evaluate(() => window.__identityNavigate("/settings/members"));
await page.getByRole("heading", { name: "People" }).waitFor();
if (process.env.WORKSPACE_LAYOUT_REGRESSION === "1") {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.evaluate(() => {
    window.__noWorkspaces = true;
    window.__createdWorkspaces = [];
    window.__identitySetAuth({
      isLoaded: true,
      isSignedIn: true,
      userId: "clerk-new",
    });
  });
  await page.waitForFunction(
    () =>
      window.__identitySnapshot?.().status === "ready" &&
      window.__identitySnapshot?.().actorId === "actor-new",
  );
  await page.evaluate(() => window.__identityNavigate("/settings/workspaces"));
  await page.getByRole("heading", { name: "Your workspaces" }).waitFor();
  await page.getByRole("button", { name: "New workspace" }).click();
  await page.getByLabel("Name").fill("Pointer interception regression");
  const submit = page.getByRole("button", {
    name: "Create workspace",
    exact: true,
  });
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 1024, height: 720 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(viewport);
    await submit.waitFor({ state: "visible" });
    const geometry = await submit.evaluate((button) => {
      const rect = button.getBoundingClientRect();
      const hit = document.elementFromPoint(
        rect.x + rect.width / 2,
        rect.y + rect.height / 2,
      );
      const hitButton = hit?.closest("button");
      const sidebar = document.querySelector(".sidebar");
      const describe = (element) =>
        element
          ? {
              tag: element.tagName,
              className: String(element.className),
              text: element.textContent?.slice(0, 90),
            }
          : null;
      return {
        viewport: { width: innerWidth, height: innerHeight },
        submit: {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        },
        hit: describe(hit),
        hitButton: describe(hitButton),
        sidebarScrollWidth: sidebar?.scrollWidth,
      };
    });
    console.log("workspace pointer geometry:", JSON.stringify(geometry));
    if (geometry.hitButton?.className !== "button dark")
      throw new Error("Create workspace is not the direct pointer target.");
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await submit.click();
  console.log(
    "PASS: long synthetic identity did not intercept workspace creation at desktop, tablet, or mobile widths.",
  );
  await browser.close();
  process.exit(0);
}
await page.evaluate(() => window.__identityNavigate("/settings/members"));
await page.getByRole("heading", { name: "People" }).waitFor();
const workspaceSelectorDiagnostics = () =>
  page.evaluate(() => {
    const state = window.__identitySnapshot?.();
    const selector = document.querySelector(".workspace-select");
    const popover = document.querySelector(".workspace-popover");
    return {
      status: state?.status ?? null,
      actorId: state?.actorId ?? null,
      workspaceId: state?.workspaceId ?? null,
      generation: state?.generation ?? null,
      workspaceIds: window.__identityWorkspaces?.() ?? [],
      selectorVisible: !!selector && selector.getClientRects().length > 0,
      selectorDisabled:
        selector instanceof HTMLButtonElement ? selector.disabled : null,
      popoverOpen: !!popover,
      options: popover
        ? [...popover.querySelectorAll("button")].map((button) => ({
            name: button.textContent?.trim() ?? "",
            disabled: button.disabled,
          }))
        : [],
    };
  });
await page
  .waitForFunction(
    () => {
      const state = window.__identitySnapshot?.();
      const selector = document.querySelector(".workspace-select");
      const workspaces = window.__identityWorkspaces?.() ?? [];
      return (
        window.__identityPath === "/settings/members" &&
        state?.status === "ready" &&
        state.actorId === "actor-a" &&
        state.workspaceId === "workspace-a" &&
        workspaces.includes("workspace-a") &&
        workspaces.includes("workspace-b") &&
        selector instanceof HTMLButtonElement &&
        !selector.disabled
      );
    },
    null,
    { timeout: 5000 },
  )
  .catch(async () => {
    throw new Error(
      `Workspace selector prerequisites were not ready: ${JSON.stringify(await workspaceSelectorDiagnostics())}`,
    );
  });
await page.locator(".workspace-select").click();
await page
  .waitForFunction(() => !!document.querySelector(".workspace-popover"), null, {
    timeout: 2000,
  })
  .catch(async () => {
    throw new Error(
      `Workspace popover did not open: ${JSON.stringify(await workspaceSelectorDiagnostics())}`,
    );
  });
const workspaceMenu = await workspaceSelectorDiagnostics();
const betaWorkspaceOption = workspaceMenu.options.find(
  (option) => option.name === "Beta workspace",
);
assert(
  betaWorkspaceOption && !betaWorkspaceOption.disabled,
  `Beta workspace was not an enabled menu option: ${JSON.stringify(workspaceMenu)}`,
);
await page.getByRole("button", { name: "Beta workspace", exact: true }).click();
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().workspaceId === "workspace-b",
);
await page.locator(".workspace-select").click();
await page.getByRole("button", { name: "Alpha renamed", exact: true }).click();
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().workspaceId === "workspace-a",
);
await page.getByRole("heading", { name: "People" }).waitFor();
await page
  .locator(".info-row")
  .filter({ hasText: "Member Two" })
  .getByRole("button", { name: "Remove" })
  .click();
await page.getByRole("dialog").getByText("Member Two").waitFor();
await page.evaluate(() => {
  window.__holdNextSelection = true;
});
await page.evaluate(() => {
  void window.__identitySelect("workspace-b");
});
await page.getByRole("status").getByText("Loading your workspace…").waitFor();
assert(
  (await page.getByRole("dialog").count()) === 0 &&
    !(await page.getByText("two@example.test", { exact: true }).count()),
  "The real Slowlane shell retained A's member dialog while switching tenants.",
);
await page.evaluate(() => window.__resumeSelection());
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().workspaceId === "workspace-b",
);
await page.getByRole("heading", { name: "People" }).waitFor();
assert(
  !(await page.getByText("two@example.test", { exact: true }).count()),
  "The real Slowlane shell exposed an A member after switching to B.",
);
await page.screenshot({
  path: path.join(evidenceDirectory, "slowlane-shell-desktop.png"),
  fullPage: true,
});
await page.setViewportSize({ width: 390, height: 844 });
assert(
  await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  ),
  "The real Slowlane shell overflows the mobile viewport.",
);
await page.screenshot({
  path: path.join(evidenceDirectory, "slowlane-shell-mobile.png"),
  fullPage: true,
});
await page.setViewportSize({ width: 1280, height: 850 });
await page.locator(".account-menu").click();
await page.getByRole("button", { name: "Sign out" }).click();
await page.waitForFunction(
  () => window.__identitySnapshot?.().status === "signed_out",
);
await page.getByRole("heading", { name: "Sign in to continue" }).waitFor();
assert(
  !(await page.getByText("two@example.test", { exact: true }).count()),
  "The real Slowlane shell retained A's member identity after sign out.",
);
await page.evaluate(() => {
  window.history.replaceState(
    null,
    "",
    "/invitations/accept#token=fixture-token",
  );
  window.__identityOpenInvitation();
});
await page
  .getByRole("button", { name: "Sign in to accept invitation" })
  .waitFor();
assert(
  await page.evaluate(() => window.location.hash === ""),
  "Invitation capability was not removed from the address immediately.",
);
assert(
  !(await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .count()),
  "Signed-out recipient could accept before Clerk sign-in and bootstrap.",
);
await page.evaluate(() => {
  window.__holdNextBootstrap = true;
});
await page
  .getByRole("button", { name: "Sign in to accept invitation" })
  .click();
await page.waitForFunction(
  () => typeof window.__resumeBootstrap === "function",
);
assert(
  !(await page
    .getByRole("button", { name: "Accept invitation", exact: true })
    .count()),
  "Invitation acceptance was enabled before authenticated bootstrap completed.",
);
await page.evaluate(() => window.__resumeBootstrap());
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-a",
);
await page
  .getByRole("button", { name: "Accept invitation", exact: true })
  .waitFor();
await page.evaluate(() => {
  window.__rejectInvitation = true;
});
await page
  .getByRole("button", { name: "Accept invitation", exact: true })
  .click();
await page
  .getByRole("alert")
  .getByText("This invitation is invalid or expired.")
  .waitFor();
assert(
  await page.evaluate(() => window.location.hash === ""),
  "Failed acceptance restored the invitation capability to browser history.",
);
assert(
  !(await page
    .getByText("Invitation accepted. Your workspace access is ready.")
    .count()),
  "Failed invitation acceptance displayed success.",
);
await page.evaluate(() => {
  window.__rejectInvitation = false;
});
await page.getByRole("button", { name: "Try again" }).click();
await page
  .getByText("Invitation accepted. Your workspace access is ready.")
  .waitFor();
await page.waitForFunction(() =>
  window.__identityWorkspaces?.().includes("workspace-invited"),
);
assert(
  (await page.evaluate(() => window.__bootstrapCalls)) > 0 &&
    (await page.evaluate(() => window.__acceptInvitationCalls)) === 2,
  "Acceptance did not POST and refresh canonical workspace membership.",
);
await page.evaluate(() => {
  window.__acceptedInvitation = false;
  window.__removedInvitationReplay = true;
  window.__identityOpenShell();
  window.__identityNavigate("/settings/members");
});
await page.getByRole("heading", { name: "People" }).waitFor();
await page.evaluate(() => {
  window.history.replaceState(
    null,
    "",
    "/invitations/accept#token=fixture-token",
  );
  window.__identityOpenInvitation();
});
await page
  .getByRole("button", { name: "Accept invitation", exact: true })
  .waitFor();
const beforeRemovedReplay = await page.evaluate(() => window.__bootstrapCalls);
await page
  .getByRole("button", { name: "Accept invitation", exact: true })
  .click();
await page
  .getByRole("alert")
  .getByText("The invitation did not activate workspace access.")
  .waitFor();
await page.waitForFunction(
  (previousCount) =>
    window.__bootstrapCalls > previousCount &&
    window.__identitySnapshot?.().status === "ready",
  beforeRemovedReplay,
);
assert(
  !(await page
    .getByText("Invitation accepted. Your workspace access is ready.")
    .count()) &&
    !(await page.evaluate(() =>
      window.__identityWorkspaces?.().includes("workspace-invited"),
    )),
  "Removed-member invitation replay claimed active access.",
);
await page.evaluate(() => {
  window.__noWorkspaces = true;
  window.__createdWorkspaces = [];
  window.__workspaceOwner = {};
  window.__identitySetAuth({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-new",
  });
});
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-new" &&
    window.__identityWorkspaces?.().length === 0,
);
await page.evaluate(() => {
  window.__identityOpenShell();
  window.__identityNavigate("/home");
});
await page
  .getByRole("heading", { name: "Create or join a workspace" })
  .waitFor();
assert(
  await page.getByRole("link", { name: "Create a workspace" }).count(),
  "A signed-in account with no workspaces did not get a create-workspace CTA.",
);
assert(
  await page.getByRole("link", { name: "Account and security" }).count(),
  "Account access was unavailable before workspace creation.",
);
await page.evaluate(() => window.__identityNavigate("/settings/account"));
await page.getByRole("heading", { name: "Profile and security" }).waitFor();
await page.getByLabel("Timezone").waitFor();
await page.evaluate(() => window.__identityNavigate("/settings/workspaces"));
await page.getByRole("heading", { name: "Your workspaces" }).waitFor();
await page.getByText("No workspaces", { exact: true }).waitFor();
await page.getByRole("button", { name: "New workspace" }).click();
await page.getByLabel("Name").fill("First workspace");
await page.getByRole("button", { name: "Create workspace" }).click();
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-new" &&
    window.__identitySnapshot?.().workspaceId === "workspace-created-1" &&
    window.__identitySnapshot?.().role === "owner",
);
await page.getByRole("heading", { name: "Workspace details" }).waitFor();
await page.evaluate(() => {
  window.__workspaceOwner["workspace-created-1"] = "member-1";
  void window.__identityRefresh();
});
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().role === "member",
);
await page.evaluate(() => window.__identityNavigate("/settings/members"));
await page.getByRole("button", { name: "Leave workspace" }).click();
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-new" &&
    window.__identitySnapshot?.().workspaceId === null &&
    window.__identityWorkspaces?.().length === 0,
);
await page
  .getByRole("heading", { name: "Create or join a workspace" })
  .waitFor();
assert(
  (await page.getByRole("link", { name: "Create a workspace" }).count()) > 0 &&
    (await page.getByRole("link", { name: "Account and security" }).count()) >
      0,
  "Leaving the last workspace did not return the user to actor-scoped setup.",
);
await page.evaluate(() => window.__identityNavigate("/settings/account"));
await page.getByRole("heading", { name: "Profile and security" }).waitFor();
await page.evaluate(() => window.__identityNavigate("/settings/workspaces"));
await page.getByRole("button", { name: "New workspace" }).click();
await page.getByLabel("Name").fill("Second workspace");
await page.getByRole("button", { name: "Create workspace" }).click();
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().workspaceId === "workspace-created-2",
);
await page.evaluate(() => {
  window.__identitySetAuth({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-a",
  });
});
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-a",
);
await page.evaluate(() => window.__identityNavigate("/settings/workspaces"));
await page.getByRole("heading", { name: "Your workspaces" }).waitFor();
await page.getByRole("button", { name: "New workspace" }).click();
await page.getByLabel("Name").fill("Actor A third workspace");
await page.getByRole("button", { name: "Create workspace" }).click();
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-a" &&
    window.__identitySnapshot?.().workspaceId === "workspace-created-3" &&
    window.__identitySnapshot?.().role === "owner",
);
await page.getByRole("status").getByText("Workspace created.").waitFor();
await page.evaluate(() => {
  window.__identitySetAuth({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-b",
  });
});
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-b" &&
    window.__identitySnapshot?.().workspaceId === "workspace-b",
);
await page.locator(".toast").waitFor({ state: "detached" });
await page.evaluate(() => {
  window.__identitySetAuth({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-a",
  });
});
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-a" &&
    window.__identitySnapshot?.().workspaceId === "workspace-created-3",
);
await page.locator(".toast").waitFor({ state: "detached" });
await page.getByRole("button", { name: "New workspace" }).click();
await page.getByLabel("Name").fill("Actor A pending after workspace switch");
await page.evaluate(() => {
  window.__holdNextCreate = true;
});
await page.getByRole("button", { name: "Create workspace" }).click();
await page.waitForFunction(() => typeof window.__resumeCreate === "function");
await page.locator(".workspace-select").click();
await page.getByRole("button", { name: "Beta workspace", exact: true }).click();
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-a" &&
    window.__identitySnapshot?.().workspaceId === "workspace-b",
);
await page.locator(".toast").waitFor({ state: "detached" });
const switchedWorkspaceRequestStart = await page.evaluate(
  () => window.__fetchLog.length,
);
await page.evaluate(() => window.__resumeCreate?.());
await page.waitForTimeout(400);
const delayedSameActorCreateResult = await page.evaluate(
  (start) => ({
    snapshot: window.__identitySnapshot?.(),
    requests: window.__fetchLog.slice(start),
    toast: document.querySelector(".toast")?.textContent || "",
  }),
  switchedWorkspaceRequestStart,
);
assert(
  delayedSameActorCreateResult.snapshot?.actorId === "actor-a" &&
    delayedSameActorCreateResult.snapshot?.workspaceId === "workspace-b" &&
    !delayedSameActorCreateResult.requests.some(
      (request) =>
        request.value.startsWith("/api/identity/bootstrap") ||
        (request.value.includes("/api/identity/me/preferences") &&
          request.method === "PATCH"),
    ) &&
    !delayedSameActorCreateResult.toast.includes("Workspace created."),
  "A delayed create selected into the changed workspace context for the same actor.",
);
await page.getByRole("button", { name: "New workspace" }).click();
await page.getByLabel("Name").fill("Actor A pending after actor switch");
await page.evaluate(() => {
  window.__holdNextCreate = true;
});
await page.getByRole("button", { name: "Create workspace" }).click();
await page.waitForFunction(() => typeof window.__resumeCreate === "function");
await page.evaluate(() => {
  window.__identitySetAuth({
    isLoaded: true,
    isSignedIn: true,
    userId: "clerk-b",
  });
});
await page.waitForFunction(
  () =>
    window.__identitySnapshot?.().status === "ready" &&
    window.__identitySnapshot?.().actorId === "actor-b" &&
    window.__identitySnapshot?.().workspaceId === "workspace-b",
);
const actorBRequestStart = await page.evaluate(() => window.__fetchLog.length);
await page.evaluate(() => window.__resumeCreate?.());
await page.waitForTimeout(400);
const delayedCreateResult = await page.evaluate(
  (start) => ({
    snapshot: window.__identitySnapshot?.(),
    requests: window.__fetchLog.slice(start),
    toast: document.querySelector(".toast")?.textContent || "",
  }),
  actorBRequestStart,
);
assert(
  delayedCreateResult.snapshot?.actorId === "actor-b" &&
    delayedCreateResult.snapshot?.workspaceId === "workspace-b" &&
    !delayedCreateResult.requests.some(
      (request) =>
        request.value.startsWith("/api/identity/bootstrap") ||
        (request.value.includes("/api/identity/me/preferences") &&
          request.method === "PATCH"),
    ) &&
    !delayedCreateResult.toast.includes("Workspace created."),
  "A delayed actor-A workspace creation refreshed or selected into actor B's context.",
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
if (browserErrors.length)
  throw new Error(`Browser reported errors: ${JSON.stringify(browserErrors)}`);
console.log("browser errors:", JSON.stringify(browserErrors));
await browser.close();
