#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createFixtureOrganization } from "./clerk-fixture-organization.mjs";
import { workspaceAccess } from "./workspace-access.mjs";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const toolsDir =
  process.env.VERIFY_TOOLS_DIR || path.join(root, ".slowlane/e2e-tools");
const require = createRequire(path.join(toolsDir, "package.json"));
const { createClerkClient } = require("@clerk/backend");
const {
  clerkSetup,
  setupClerkTestingToken,
} = require("@clerk/testing/playwright");
const { chromium, expect: baseExpect } = require("@playwright/test");
const expect = baseExpect.configure({ timeout: 45_000 });
const envKeys = [
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "CLERK_SECRET_KEY",
  "NEXT_PUBLIC_CLERK_SIGN_IN_URL",
  "NEXT_PUBLIC_CLERK_SIGN_UP_URL",
  "NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL",
  "NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL",
];
const loadEnv = `try { process.loadEnvFile(process.argv[1]); } catch (e) { if (e.code !== "ENOENT") throw e; } process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([key]) => ${JSON.stringify(envKeys)}.includes(key)))));`;
const configured = JSON.parse(
  execFileSync(
    process.execPath,
    ["-e", loadEnv, path.join(root, "apps/web/.env.local")],
    { encoding: "utf8" },
  ),
);
Object.assign(process.env, configured);
if (
  !process.env.CLERK_SECRET_KEY?.startsWith("sk_test_") ||
  !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_")
)
  throw new Error("Disposable fixtures require Clerk DEVELOPMENT keys.");
process.env.CLERK_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

const manifestPath = path.resolve(process.argv[2] ?? "");
if (!path.isAbsolute(process.argv[2] ?? ""))
  throw new Error("Pass an absolute run manifest path.");
const state = JSON.parse(await readFile(manifestPath, "utf8"));
if (state.cleaned || state.multi_member_verification !== true)
  throw new Error("Launch a new run with VERIFY_MULTI_MEMBER=1.");
execFileSync(
  "python3",
  [
    path.join(root, ".cursor/skills/verify-slowlane/scripts/control.py"),
    "doctor",
    manifestPath,
  ],
  { stdio: "ignore" },
);
const out = path.dirname(manifestPath);
const ownedPath = path.join(state.scratch, "clerk-fixtures.json");
const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
let owned = { users: [], organizations: [] };
let browser, ownerContext, ownerPage, memberContext, memberPage;
const evidence = {
  status: "running",
  deliveryBoundary:
    "Production invitation lease/reconcile logic ran; only the external Clerk email provider was replaced by an in-memory isolated link capture.",
  events: [],
  failures: [],
};
const cleanPath = (value) =>
  String(value).replace(/#token=[^\s"'<>]*/g, "#token=[redacted]");
async function persistOwned() {
  await writeFile(ownedPath, JSON.stringify(owned), { mode: 0o600 });
}
async function cleanupAuth() {
  try {
    owned = JSON.parse(await readFile(ownedPath, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  const failures = [];
  for (const id of [...(owned.organizations ?? [])].reverse()) {
    try {
      await clerk.organizations.deleteOrganization(id);
    } catch (error) {
      if (error.status !== 404)
        failures.push(
          `owned organization cleanup failed: ${cleanPath(error.message)}`,
        );
    }
  }
  for (const id of [...(owned.users ?? [])].reverse()) {
    try {
      await clerk.users.deleteUser(id);
    } catch (error) {
      if (error.status !== 404)
        failures.push(
          `owned Clerk user cleanup failed: ${cleanPath(error.message)}`,
        );
    }
  }
  if (failures.length) {
    await persistOwned();
    throw new Error(failures.join("; "));
  }
  const deletedUsers = owned.users?.length ?? 0;
  const deletedOrganizations = owned.organizations?.length ?? 0;
  await rm(ownedPath, { force: true });
  await writeFile(
    path.join(out, "auth-cleanup.json"),
    JSON.stringify(
      {
        status: "passed",
        ownedTestUsersDeleted: deletedUsers,
        ownedTestOrganizationsDeleted: deletedOrganizations,
      },
      null,
      2,
    ),
  );
}
if (process.argv.includes("--cleanup-auth")) {
  await cleanupAuth();
  process.exit(0);
}
try {
  await readFile(ownedPath);
  throw new Error("Pending fixture cleanup; run --cleanup-auth first.");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const checkAccess = process.env.VERIFY_WORKSPACE_ACCESS === "1";
if (
  checkAccess &&
  (state.live_relay ||
    state.producer_fixtures ||
    state.brand_refresh?.enabled ||
    state.performance_jobs)
)
  throw new Error("Use a separate multi-member instance for workspace access.");
const runId = randomUUID().slice(0, 8);
const network = [];
let workspaceId = "";
let ownerActorId = "";
async function newIdentity(label) {
  const email = `slowlane-${label}-${runId}+clerk_test@example.com`;
  const password = `Verify-${randomUUID()}-Aa9!`;
  const user = await clerk.users.createUser({
    emailAddress: [email],
    emailAddressIdentificationStatus: ["verified"],
    password,
    firstName: "Verification",
    lastName: label,
  });
  owned.users.push(user.id);
  await persistOwned();
  const org = await createFixtureOrganization(clerk, {
    name: `Verification ${label} ${runId}`,
    createdBy: user.id,
  });
  if (org) {
    owned.organizations.push(org.id);
    await persistOwned();
  }
  return { email, password, orgName: org?.name ?? null };
}
async function signIn(page, identity) {
  await setupClerkTestingToken({ page });
  await page.goto(`${state.url}/sign-in`);
  await page
    .getByRole("textbox", { name: /email address/i })
    .fill(identity.email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page
    .getByRole("textbox", { name: /password/i })
    .fill(identity.password);
  await page.getByRole("button", { name: /^(Continue|Sign in)$/i }).click();
  const otp = page.getByRole("textbox", {
    name: "Enter verification code",
    exact: true,
  });
  await expect
    .poll(
      async () =>
        !new URL(page.url()).pathname.startsWith("/sign-in") ||
        (await otp.isVisible().catch(() => false)),
      { timeout: 45000 },
    )
    .toBeTruthy();
  if (await otp.isVisible().catch(() => false)) {
    await page.waitForFunction(() => {
      const v = globalThis.Clerk?.client?.signIn?.secondFactorVerification;
      return (
        v?.strategy === "email_code" &&
        v.status === "unverified" &&
        v.error === null
      );
    });
    await otp.fill("424242");
  }
  await expect
    .poll(
      async () =>
        !new URL(page.url()).pathname.startsWith("/sign-in") ||
        (identity.orgName &&
          (await page
            .getByText(identity.orgName, { exact: true })
            .isVisible()
            .catch(() => false))),
      { timeout: 45000 },
    )
    .toBeTruthy();
  if (identity.orgName && new URL(page.url()).pathname.startsWith("/sign-in"))
    await page.getByText(identity.orgName, { exact: true }).click();
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));
}
async function setupNetwork(page) {
  page.setDefaultTimeout(45000);
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (
      url.origin === state.url &&
      (/^\/api\/(?:identity|brand)\//.test(url.pathname) ||
        (checkAccess && url.pathname === "/api/planning/objective"))
    )
      network.push({
        method: response.request().method(),
        path: url.pathname,
        status: response.status(),
      });
  });
  page.on("pageerror", (error) =>
    evidence.failures.push(cleanPath(error.message)),
  );
}
async function createWorkspace(page) {
  await page.goto(`${state.url}/settings/workspaces`);
  const responseWait = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/identity/workspaces",
  );
  await page
    .getByRole("button", { name: "New workspace", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Name", exact: true })
    .fill(`Multi-member ${runId}`);
  await page
    .getByRole("button", { name: "Create workspace", exact: true })
    .click();
  const response = await responseWait;
  if (!response.ok())
    throw new Error(`Workspace creation returned HTTP ${response.status()}.`);
  await expect(page.locator(".workspace-select")).toContainText(
    `Multi-member ${runId}`,
  );
  const read = await page.evaluate(async () => {
    const r = await fetch("/api/identity/me", { cache: "no-store" });
    return { status: r.status, body: await r.json() };
  });
  if (read.status !== 200)
    throw new Error("Could not read UI-created workspace identity.");
  workspaceId = read.body.data?.selectedWorkspaceId;
  ownerActorId = read.body.data?.actor?.id ?? "";
  if (!workspaceId)
    throw new Error("Workspace creation did not select a workspace.");
}
async function capture(label, page) {
  await page.screenshot({
    path: path.join(out, `${label}.png`),
    fullPage: true,
  });
  await writeFile(
    path.join(out, `${label}.aria.txt`),
    (await page.locator("body").ariaSnapshot()).replace(
      /#token=[^\s"'<>]*/g,
      "#token=[redacted]",
    ),
  );
}

try {
  await clerkSetup();
  const owner = await newIdentity("owner");
  const member = await newIdentity("member");
  await writeFile(ownedPath, JSON.stringify(owned), { mode: 0o600 });
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
  });
  ownerContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  ownerPage = await ownerContext.newPage();
  await setupNetwork(ownerPage);
  await signIn(ownerPage, owner);
  await createWorkspace(ownerPage);
  await ownerPage.goto(`${state.url}/brand`);
  await ownerPage.getByRole("button", { name: /Name\s+Add name/u }).click();
  const dialog = ownerPage.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Name", exact: true })
    .fill(`Shared Brand ${runId}`);
  const brandWrite = ownerPage.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/brand/${workspaceId}/profile`,
  );
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  if (!(await brandWrite).ok())
    throw new Error("Brand name save did not succeed through the UI.");
  await ownerPage.reload();
  await expect(
    ownerPage
      .locator("button.brand-field")
      .filter({ hasText: `Shared Brand ${runId}` })
      .first(),
  ).toBeVisible();
  await capture("multimember-owner-brand", ownerPage);
  const access = checkAccess
    ? workspaceAccess({
        expect,
        state,
        workspaceId,
        ownerPage,
        runId,
        capture,
        setupNetwork,
        evidence,
      })
    : null;
  await access?.prepare();

  await ownerPage.goto(`${state.url}/settings/members`);
  await expect(
    ownerPage.getByRole("heading", { name: "Invite someone", exact: true }),
  ).toBeVisible();
  await ownerPage
    .getByRole("textbox", { name: "Invite email", exact: true })
    .fill(member.email);
  const inviteResponseWait = ownerPage.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname ===
        `/api/identity/workspaces/${workspaceId}/invitations`,
  );
  await ownerPage
    .getByRole("button", { name: "Send invitation", exact: true })
    .click();
  const inviteResponse = await inviteResponseWait;
  if (!inviteResponse.ok())
    throw new Error(
      `Invitation creation returned HTTP ${inviteResponse.status()}.`,
    );
  await expect(
    ownerPage.getByText(member.email, { exact: true }),
  ).toBeVisible();
  const captureResult = JSON.parse(
    execFileSync(
      process.env.VERIFY_NODE || process.execPath,
      [
        "--import",
        path.join(
          root,
          ".cursor/skills/verify-slowlane/scripts/server-runtime.mjs",
        ),
        "--import",
        "tsx",
        path.join(
          root,
          ".cursor/skills/verify-slowlane/scripts/capture-invitation-delivery.mjs",
        ),
        manifestPath,
        workspaceId,
        member.email,
      ],
      {
        cwd: path.join(root, "apps/web"),
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          DATABASE_URL: state.database,
          DATABASE_URL_UNPOOLED: state.database,
          APP_ORIGIN: state.url,
        },
      },
    ),
  );
  const inviteUrl = new URL(captureResult.url);
  if (inviteUrl.origin !== state.url || !inviteUrl.hash.startsWith("#token="))
    throw new Error("Captured invite did not target the isolated app.");
  evidence.delivery = {
    acceptedByProductionRunner: captureResult.result.accepted === 1,
    attemptsClaimed: captureResult.result.claimed,
    providerBoundary:
      "in-memory capture; no Clerk invitation API or email was sent",
  };
  await ownerPage.reload();
  await expect(ownerPage.getByText(/Delivery: accepted/)).toBeVisible();
  await capture("multimember-owner-invitation", ownerPage);

  // Next dev can reload both tabs the first time it compiles an API route.
  // Compile before the member opens the single-use link or types a draft.
  // OPTIONS runs no mutation handler. All writes below use browser controls.
  for (const route of [
    "/api/identity/invitations/accept",
    ...(access ? [`/api/identity/workspaces/${workspaceId}/transfer`] : []),
    `/api/identity/workspaces/${workspaceId}/members/${ownerActorId}`,
  ]) {
    const response = await ownerPage.request.fetch(
      new URL(route, state.url).href,
      {
        method: "OPTIONS",
        maxRedirects: 0,
        timeout: 45_000,
      },
    );
    network.push({ method: "OPTIONS", path: route, status: response.status() });
    expect(response.status()).toBe(204);
  }

  memberContext = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  memberPage = await memberContext.newPage();
  await setupNetwork(memberPage);
  await signIn(memberPage, member);
  await access?.beforeAcceptance(memberPage);
  await memberPage.goto(inviteUrl.href);
  await expect(
    memberPage.getByRole("heading", { name: "Join a workspace", exact: true }),
  ).toBeVisible();
  const acceptWait = memberPage.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/identity/invitations/accept",
  );
  await memberPage
    .getByRole("button", { name: "Accept invitation", exact: true })
    .click();
  const accepted = await acceptWait;
  if (!accepted.ok())
    throw new Error(
      `Invitation acceptance returned HTTP ${accepted.status()}.`,
    );
  await expect(
    memberPage.getByText(
      "Invitation accepted. Your workspace access is ready.",
      { exact: true },
    ),
  ).toBeVisible();
  await memberPage.goto(`${state.url}/brand`);
  await expect(
    memberPage
      .locator("button.brand-field")
      .filter({ hasText: `Shared Brand ${runId}` })
      .first(),
  ).toBeVisible();
  await capture("multimember-accepted-brand", memberPage);
  const brandRead = await memberPage.evaluate(async (id) => {
    const response = await fetch(`/api/brand/${id}/profile`, {
      cache: "no-store",
    });
    const body = await response.json();
    return { status: response.status, body: body.data ?? body };
  }, workspaceId);
  if (
    brandRead.status !== 200 ||
    brandRead.body.fields?.name?.value !== `Shared Brand ${runId}`
  )
    throw new Error(
      "Member did not read the owner-saved Brand profile through the browser.",
    );
  const memberMe = await memberPage.evaluate(async () => {
    const response = await fetch("/api/identity/me", { cache: "no-store" });
    const body = await response.json();
    return body.data ?? body;
  });
  if (
    !ownerActorId ||
    !memberMe.actor?.id ||
    ownerActorId === memberMe.actor.id
  )
    throw new Error(
      "Accepted workspace identity did not belong to a distinct Clerk user.",
    );
  await writeFile(
    path.join(out, "multimember-brand-before-revocation.json"),
    JSON.stringify(
      {
        ownerActorId,
        memberActorId: memberMe.actor.id,
        workspaceId,
        profile: brandRead.body,
      },
      null,
      2,
    ),
  );

  await access?.beforeRemoval(memberPage, owner.email, member.email);
  const memberField = memberPage
    .locator("button.brand-field")
    .filter({ has: memberPage.getByText("What you do", { exact: true }) })
    .first();
  await memberField.click();
  const memberEdit = memberPage.getByRole("dialog");
  await memberEdit
    .getByRole("textbox", { name: "What you do", exact: true })
    .fill(`Member pending edit ${runId}`);

  await ownerPage.goto(`${state.url}/settings/members`);
  const peopleSection = ownerPage.locator("section").filter({
    has: ownerPage.getByRole("heading", { name: "People", exact: true }),
  });
  const memberRow = peopleSection
    .locator(".info-row")
    .filter({ hasText: member.email });
  await expect(memberRow).toBeVisible();
  const removeWait = ownerPage.waitForResponse(
    (response) =>
      response.request().method() === "DELETE" &&
      new URL(response.url()).pathname.startsWith(
        `/api/identity/workspaces/${workspaceId}/members/`,
      ),
  );
  await memberRow.getByRole("button", { name: "Remove", exact: true }).click();
  await ownerPage
    .getByRole("button", { name: "Remove member", exact: true })
    .click();
  const removed = await removeWait;
  if (!removed.ok())
    throw new Error(`Member revocation returned HTTP ${removed.status()}.`);
  await expect(memberRow).toHaveCount(0);
  await capture("multimember-owner-revoked", ownerPage);
  const mutationWait = memberPage.waitForResponse(
    (response) =>
      response.request().method() === "PATCH" &&
      new URL(response.url()).pathname === `/api/brand/${workspaceId}/profile`,
  );
  await memberEdit.getByRole("button", { name: "Save", exact: true }).click();
  const mutationDenied = await mutationWait;
  if (mutationDenied.status() !== 404 && mutationDenied.status() !== 403)
    throw new Error(
      `Revoked member's pending Brand save was not denied (HTTP ${mutationDenied.status()}).`,
    );
  evidence.revokedMutationStatus = mutationDenied.status();
  await memberPage.reload();
  await expect(memberPage.locator("body")).not.toContainText(
    /Loading (?:workspaces|your workspace)/,
  );
  await expect(
    memberPage.getByRole("heading", {
      name: "Choose a workspace",
      exact: true,
    }),
  ).toBeVisible();
  await expect(memberPage.locator("button.brand-field")).toHaveCount(0);
  const denied = await memberPage.evaluate(async (id) => {
    const response = await fetch(`/api/brand/${id}/profile`, {
      cache: "no-store",
    });
    return response.status;
  }, workspaceId);
  if (denied !== 404 && denied !== 403)
    throw new Error(
      `Revoked member retained Brand API access (HTTP ${denied}).`,
    );
  evidence.revokedBrandReadStatus = denied;
  await capture("multimember-member-denied", memberPage);
  await access?.afterRemoval();
  const ownerFinal = await ownerPage.evaluate(async (id) => {
    const response = await fetch(`/api/brand/${id}/profile`, {
      cache: "no-store",
    });
    const body = await response.json();
    return { status: response.status, body: body.data ?? body };
  }, workspaceId);
  if (
    ownerFinal.status !== 200 ||
    ownerFinal.body.revision !== brandRead.body.revision ||
    ownerFinal.body.fields?.name?.value !== `Shared Brand ${runId}` ||
    ownerFinal.body.fields?.whatYouDo?.value === `Member pending edit ${runId}`
  )
    throw new Error(
      "Rejected member edit changed the owner's persisted Brand profile.",
    );
  await writeFile(
    path.join(out, "multimember-brand-after-revocation.json"),
    JSON.stringify(
      {
        profile: ownerFinal.body,
        rejectedMemberEditStatus: mutationDenied.status(),
        memberReadStatus: denied,
      },
      null,
      2,
    ),
  );
  evidence.events.push(
    "owner created workspace and Brand through UI",
    "owner invited second verified disposable Clerk development user through UI",
    "production delivery runner reconciled one queued attempt using in-memory external-email capture",
    "second user accepted through invite page and production accept API",
    "second user read the same Brand through browser",
    "owner removed member through UI; fresh Brand read was denied",
  );
  evidence.status = "passed";
} catch (error) {
  evidence.status = "failed";
  evidence.failures.push(cleanPath(error?.message ?? error));
  if (ownerPage)
    await capture("multimember-failure-owner", ownerPage).catch(() => {});
  if (memberPage)
    await capture("multimember-failure-member", memberPage).catch(() => {});
} finally {
  await ownerContext?.close().catch(() => {});
  await memberContext?.close().catch(() => {});
  await browser?.close().catch(() => {});
  try {
    await cleanupAuth();
    evidence.authCleanup = "passed";
  } catch (error) {
    evidence.authCleanup = "failed";
    evidence.failures.push(cleanPath(error.message));
  }
  await writeFile(
    path.join(out, "brand-multimember-result.json"),
    JSON.stringify(evidence, null, 2),
  );
  await writeFile(
    path.join(out, "brand-multimember-network.json"),
    JSON.stringify(network, null, 2),
  );
}
if (
  evidence.status !== "passed" ||
  evidence.authCleanup !== "passed" ||
  evidence.failures.length > 0
)
  process.exitCode = 1;
