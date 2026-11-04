#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
const { chromium, expect } = require("@playwright/test");

// Credentials arrive only through the caller's two-key allowlist. Do not load
// the whole .env.local here: it may contain unrelated provider credentials.
if (
  !process.env.CLERK_SECRET_KEY?.startsWith("sk_test_") ||
  !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_")
)
  throw Error("This browser check requires Clerk development keys.");
process.env.CLERK_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;

const manifestPath = path.resolve(process.argv[2] ?? "");
if (!path.isAbsolute(process.argv[2] ?? ""))
  throw Error("Pass the absolute run.json path.");
const state = JSON.parse(await readFile(manifestPath, "utf8"));
if (state.cleaned) throw Error("Instance already cleaned.");
if (state.producer_fixtures || state.synthetic_producer_environment)
  throw Error("This empty-picker run refuses populated producer fixtures.");
const databaseUrl = new URL(state.database);
if (
  !["127.0.0.1", "localhost", "[::1]"].includes(databaseUrl.hostname) ||
  databaseUrl.pathname !== "/slowlane_verify"
)
  throw Error("Manifest database is not the isolated Slowlane database.");
const postmasterPath = path.join(state.scratch, "pg", "postmaster.pid");
const postmaster = (await readFile(postmasterPath, "utf8")).split("\n");
if (
  Number(postmaster[3]) !== Number(databaseUrl.port) ||
  path.resolve(postmaster[1] ?? "") !== path.resolve(state.scratch, "pg")
)
  throw Error("Manifest database does not match its owned PostgreSQL process.");

const outputDir = path.dirname(manifestPath);
const ownedPath = path.join(state.scratch, "clerk-fixtures.json");
const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
let owned = {};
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
  if (owned.organizationId) {
    await clerk.organizations
      .deleteOrganization(owned.organizationId)
      .catch((error) => {
        if (error.status !== 404) throw error;
      });
    delete owned.organizationId;
    await persistOwned();
  }
  if (owned.userId) {
    await clerk.users.deleteUser(owned.userId).catch((error) => {
      if (error.status !== 404) throw error;
    });
    delete owned.userId;
    await persistOwned();
  }
  await rm(ownedPath, { force: true });
  await writeFile(
    path.join(outputDir, "brand-existing-media-empty-auth-cleanup.json"),
    JSON.stringify(
      {
        status: "passed",
        ownedTestUserDeleted: true,
        ownedTestOrganizationDeleted: true,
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

const { execFileSync } = await import("node:child_process");
execFileSync(
  process.env.VERIFY_PYTHON || "python3",
  [
    path.join(root, ".cursor/skills/verify-slowlane/scripts/control.py"),
    "doctor",
    manifestPath,
  ],
  { stdio: "pipe" },
);
try {
  await readFile(ownedPath);
  throw Error(
    "Pending Clerk cleanup; run this helper with --cleanup-auth first.",
  );
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}

const runId = randomUUID().slice(0, 8);
const workspaceName = `Media picker ${runId}`;
const events = [];
const network = [];
const requests = [];
const requestRecords = new Map();
const browserErrors = [];
let browser;
let context;
let page;
let workspaceId;
let result;
let phase = "initializing";
let completedEmailOtp = false;

async function capture(name) {
  await page.screenshot({
    path: path.join(outputDir, `${name}.png`),
    fullPage: true,
  });
  await writeFile(
    path.join(outputDir, `${name}.aria.txt`),
    await page.locator("body").ariaSnapshot(),
  );
}
async function action(label, perform) {
  events.push({ label, phase: "before", path: new URL(page.url()).pathname });
  await perform();
  events.push({ label, phase: "after", path: new URL(page.url()).pathname });
}
async function api(pathname) {
  const response = await page.evaluate(async (url) => {
    const result = await fetch(url, { cache: "no-store" });
    return { status: result.status, body: await result.json() };
  }, pathname);
  if (response.status !== 200)
    throw Error(`Read-only API returned HTTP ${response.status}.`);
  return response.body.data ?? response.body;
}
function isMediaRequest(record) {
  return (
    record.path.startsWith(`/api/brand/${workspaceId}/media`) ||
    (record.path.startsWith(`/api/workspaces/${workspaceId}/creative/`) &&
      /media|upload|finalize/i.test(record.path))
  );
}
async function settleMediaRequests(timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  const pending = () =>
    requests.filter(
      (record) => isMediaRequest(record) && record.state === "pending",
    );
  while (pending().length && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 25));
  return {
    pending: pending().map((record) => ({
      method: record.method,
      path: record.path,
    })),
    failed: requests
      .filter((record) => isMediaRequest(record) && record.state === "failed")
      .map((record) => ({
        method: record.method,
        path: record.path,
        failure: record.failure,
      })),
  };
}
async function saveEvidence() {
  await Promise.all([
    writeFile(
      path.join(outputDir, "brand-existing-media-empty-result.json"),
      JSON.stringify(result, null, 2),
    ),
    writeFile(
      path.join(outputDir, "brand-existing-media-empty-actions.json"),
      JSON.stringify(events, null, 2),
    ),
    writeFile(
      path.join(outputDir, "brand-existing-media-empty-network.json"),
      JSON.stringify(network, null, 2),
    ),
    writeFile(
      path.join(outputDir, "brand-existing-media-empty-requests.json"),
      JSON.stringify(
        requests.map(({ method, path, state, status, failure }) => ({
          method,
          path,
          state,
          status,
          failure,
        })),
        null,
        2,
      ),
    ),
    writeFile(
      path.join(outputDir, "brand-existing-media-empty-browser-errors.json"),
      JSON.stringify(browserErrors, null, 2),
    ),
  ]);
}

try {
  phase = "Clerk test setup";
  await clerkSetup();
  const password = `Verify-${randomUUID()}-Aa9!`;
  const email = `slowlane-picker-${runId}+clerk_test@example.com`;
  phase = "create owned Clerk test user";
  const user = await clerk.users.createUser({
    emailAddress: [email],
    emailAddressIdentificationStatus: ["verified"],
    password,
    firstName: "Verification",
    lastName: runId,
  });
  owned.userId = user.id;
  await persistOwned();
  phase = "create owned Clerk test organization";
  const organization = await clerk.organizations.createOrganization({
    name: `Verification ${runId}`,
    createdBy: user.id,
  });
  owned.organizationId = organization.id;
  await persistOwned();

  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  page = await context.newPage();
  page.setDefaultTimeout(45000);
  page.on("pageerror", (error) => browserErrors.push(error.message));
  page.on("framenavigated", (frame) => {
    if (frame === page.mainFrame()) {
      events.push({
        label: "main-frame navigation",
        phase: "observed",
        path: new URL(frame.url()).pathname,
      });
    }
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.origin !== state.url || !url.pathname.startsWith("/api/")) return;
    const record = {
      method: request.method(),
      path: url.pathname,
      state: "pending",
      status: null,
      failure: null,
    };
    requests.push(record);
    requestRecords.set(request, record);
  });
  page.on("requestfinished", (request) => {
    const record = requestRecords.get(request);
    if (record?.state === "pending") record.state = "finished";
  });
  page.on("requestfailed", (request) => {
    const record = requestRecords.get(request);
    if (record) {
      record.state = "failed";
      record.failure = request.failure()?.errorText ?? "request failed";
    }
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (url.origin === state.url && url.pathname.startsWith("/api/")) {
      const record = requestRecords.get(response.request());
      if (record) record.status = response.status();
      network.push({
        method: response.request().method(),
        path: url.pathname,
        status: response.status(),
      });
    }
  });

  phase = "open sign-in page";
  await setupClerkTestingToken({ page });
  await page.goto(`${state.url}/sign-in`);
  phase = "submit Clerk test email";
  await page.getByRole("textbox", { name: /email address/i }).fill(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  phase = "submit Clerk test password";
  await page.getByRole("textbox", { name: /password/i }).fill(password);
  await page.getByRole("button", { name: /^(Continue|Sign in)$/i }).click();
  phase = "wait for Clerk OTP, organization choice, or completed sign-in";
  const otp = page.getByRole("textbox", {
    name: "Enter verification code",
    exact: true,
  });
  await expect
    .poll(
      async () =>
        !new URL(page.url()).pathname.startsWith("/sign-in") ||
        (await otp.isVisible().catch(() => false)) ||
        (await page
          .getByText(organization.name, { exact: true })
          .isVisible()
          .catch(() => false)),
    )
    .toBeTruthy();
  if (await otp.isVisible().catch(() => false)) {
    phase = "complete Clerk test OTP";
    await page.waitForFunction(() => {
      const verification =
        globalThis.Clerk?.client?.signIn?.secondFactorVerification;
      return (
        verification?.strategy === "email_code" &&
        verification.status === "unverified" &&
        verification.error === null
      );
    });
    await otp.fill("424242");
    completedEmailOtp = true;
  }
  // Clerk's real test-email OTP can be accepted before its client-trust
  // server action finishes routing. The observed flow spent just over the
  // default 5s expect.poll window on /sign-in/client-trust, then navigated to
  // /home/new. Bound only this observed post-OTP transition explicitly; other
  // waits retain their normal timeouts and no auth state is bypassed.
  phase = "wait up to 30s for Clerk organization choice or completed sign-in";
  await expect
    .poll(
      async () =>
        !new URL(page.url()).pathname.startsWith("/sign-in") ||
        (await page
          .getByText(organization.name, { exact: true })
          .isVisible()
          .catch(() => false)),
      { timeout: completedEmailOtp ? 30000 : 5000 },
    )
    .toBeTruthy();
  if (new URL(page.url()).pathname.startsWith("/sign-in"))
    await page.getByText(organization.name, { exact: true }).click();
  phase = "wait for authenticated app navigation";
  await page.waitForURL((url) => !url.pathname.startsWith("/sign-in"));

  phase = "create app workspace through Settings UI";
  await page.goto(`${state.url}/settings/workspaces`);
  const workspaceResponse = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      new URL(response.url()).pathname === "/api/identity/workspaces",
  );
  await action(`create owned workspace ${workspaceName}`, async () => {
    await page
      .getByRole("button", { name: "New workspace", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: "Name", exact: true })
      .fill(workspaceName);
    await page
      .getByRole("button", { name: "Create workspace", exact: true })
      .click();
    const response = await workspaceResponse;
    if (!response.ok())
      throw Error(`Workspace creation returned HTTP ${response.status()}.`);
    await expect(page.locator("button.workspace-select")).toContainText(
      workspaceName,
    );
  });

  phase = "verify selected owner workspace through read-only Identity APIs";
  const me = await api("/api/identity/me");
  const workspaces = await api("/api/identity/workspaces?limit=100");
  workspaceId = me.selectedWorkspaceId;
  const workspace = workspaces.items?.find((item) => item.id === workspaceId);
  if (
    !workspaceId ||
    workspace?.name !== workspaceName ||
    workspace?.role !== "owner"
  )
    throw Error(
      "The selected workspace is not owned by this signed-in test user.",
    );
  await expect(page.locator("button.workspace-select")).toContainText(
    workspaceName,
  );

  phase = "verify empty Brand state before picker";
  const profileBefore = await api(`/api/brand/${workspaceId}/profile`);
  const linksBefore = await api(
    `/api/brand/${workspaceId}/media?usage=general_photo`,
  );
  if (profileBefore.revision !== 0 || linksBefore.items?.length !== 0)
    throw Error(
      "New workspace Brand state was not empty before opening the picker.",
    );

  phase = "open Brand photos page";
  await page.goto(`${state.url}/brand/photos`);
  const mediaSection = page
    .locator("section.surface.section-space")
    .filter({ hasText: "Upload files and assign each a purpose." });
  await expect(mediaSection).toHaveCount(1);
  await expect(
    mediaSection.getByRole("heading", {
      name: "Photos and videos",
      exact: true,
    }),
  ).toBeVisible();
  const creativeListResponse = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.origin === state.url &&
      url.pathname === `/api/workspaces/${workspaceId}/creative/media` &&
      response.request().method() === "GET"
    );
  });
  phase = "open existing Creative media picker and read ready-media list";
  await action("open existing Creative media picker", () =>
    page
      .getByRole("button", {
        name: "Browse existing Creative media",
        exact: true,
      })
      .click(),
  );
  const creativeResponse = await creativeListResponse;
  if (!creativeResponse.ok())
    throw Error(
      `Creative ready-media list returned HTTP ${creativeResponse.status()}.`,
    );
  const creativeBody = await creativeResponse.json();
  const creativePage = creativeBody.data ?? creativeBody;
  if (
    !Array.isArray(creativePage.media) ||
    creativePage.media.length !== 0 ||
    creativePage.nextCursor !== null
  )
    throw Error(
      "The new workspace did not return an empty first ready-media page.",
    );
  await expect(
    page.getByRole("region", { name: "Existing Creative media" }),
  ).toBeVisible();
  await expect(
    page
      .getByRole("status")
      .getByText(
        "No ready Creative media can be attached to this Brand library.",
        { exact: true },
      ),
  ).toBeVisible();
  await expect(
    page.getByRole("button", {
      name: "Upload and verify selected files",
      exact: true,
    }),
  ).toBeDisabled();
  await expect(
    page.getByRole("button", {
      name: "Save ready Brand associations",
      exact: true,
    }),
  ).toBeDisabled();
  await capture("brand-existing-media-empty-picker");

  phase = "verify Brand state and media request ledger after picker";
  const profileAfter = await api(`/api/brand/${workspaceId}/profile`);
  const linksAfter = await api(
    `/api/brand/${workspaceId}/media?usage=general_photo`,
  );
  if (
    profileAfter.revision !== profileBefore.revision ||
    linksAfter.items?.length !== 0
  )
    throw Error("Opening the picker changed saved Brand state.");
  const requestDiagnostics = await settleMediaRequests();
  const mediaMutations = requests.filter(
    (record) => isMediaRequest(record) && record.method !== "GET",
  );
  if (mediaMutations.length)
    throw Error(
      "Opening the picker made an unexpected media mutation request.",
    );
  if (requestDiagnostics.pending.length || requestDiagnostics.failed.length)
    throw Error(
      "Media requests did not complete cleanly within the bounded wait.",
    );

  result = {
    status: "passed",
    scope: "empty-picker-only",
    workspace: { id: workspaceId, name: workspace.name, role: workspace.role },
    before: {
      brandRevision: profileBefore.revision,
      savedGeneralPhotos: linksBefore.items.length,
    },
    picker: {
      status: creativeResponse.status(),
      readyMediaCount: creativePage.media.length,
      nextCursor: creativePage.nextCursor,
    },
    after: {
      brandRevision: profileAfter.revision,
      savedGeneralPhotos: linksAfter.items.length,
    },
    mediaMutationRequests: mediaMutations.length,
    mediaRequestDiagnostics: requestDiagnostics,
    mediaRequests: requests
      .filter(isMediaRequest)
      .map(({ method, path, state: requestState, status, failure }) => ({
        method,
        path,
        state: requestState,
        status,
        failure,
      })),
    existingReadySelectionAssociationAndReload:
      "not-run: isolated browser DB has no safe deterministic authenticated upload fixture",
  };
  await saveEvidence();
  console.log("PASS empty-picker-only");
} catch (error) {
  const authDiagnostics = page
    ? await page
        .evaluate(() => {
          const signIn = globalThis.Clerk?.client?.signIn;
          const verification = (factor) =>
            factor
              ? {
                  strategy: factor.strategy ?? null,
                  status: factor.status ?? null,
                  errorCode: factor.error?.code ?? null,
                }
              : null;
          const controls = Array.from(
            document.querySelectorAll("input, button"),
          )
            .filter((element) => {
              const rect = element.getBoundingClientRect();
              return rect.width > 0 && rect.height > 0;
            })
            .map((element) => ({
              tag: element.tagName.toLowerCase(),
              type: element.getAttribute("type"),
              label:
                element.getAttribute("aria-label") ??
                element.getAttribute("placeholder") ??
                element.textContent?.trim().slice(0, 80) ??
                null,
            }))
            .filter((control) => !control.label?.includes("@"));
          return {
            signInStatus: signIn?.status ?? null,
            firstFactor: verification(signIn?.firstFactorVerification),
            secondFactor: verification(signIn?.secondFactorVerification),
            controls,
          };
        })
        .catch(() => null)
    : null;
  const failurePageState = page
    ? {
        path: new URL(page.url()).pathname,
        title: await page.title().catch(() => ""),
      }
    : null;
  if (page) await capture("brand-existing-media-empty-failure").catch(() => {});
  result = {
    status: "failed",
    scope: "empty-picker-only",
    phase,
    page: failurePageState,
    authDiagnostics,
    error: String(error?.message ?? error),
    existingReadySelectionAssociationAndReload: "not-run",
  };
  await saveEvidence().catch(() => {});
  console.log("FAIL empty-picker-only");
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await cleanupAuth();
}
process.exitCode = result?.status === "passed" ? 0 : 1;
