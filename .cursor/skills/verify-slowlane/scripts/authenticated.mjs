#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createFixtureOrganization } from "./clerk-fixture-organization.mjs";
import {
  fixtureR2BrowserArgs,
  installFixtureR2Browser,
} from "./fixture-r2-browser.mjs";
import { connectInstagramThroughUI } from "./instagram/connect-through-ui.mjs";
import { combinedControlledInstagramBrowserArgs } from "./instagram/controlled-instagram-browser-args.mjs";
import { verifyInstagramCompatibleScheduling } from "./instagram/scheduling.mjs";
import { verifyPerformanceConsent } from "./performance-consent.mjs";
import { verifyPilotUsage } from "./pilot-usage.mjs";
import {
  archiveApprovedBrief,
  challengeApprovedBrief,
  changeCalendarSchedule,
} from "./planning-publishing-followup.mjs";
import {
  verifyPublishingConnections,
  verifyServiceHttpAuthentication,
} from "./publishing-connections.mjs";

import {
  signInFixture,
  verifyGoalReadback,
  verifySecondSession,
} from "./workspace-sessions.mjs";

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
const { chromium, expect: playwrightExpect } = require("@playwright/test");
// Cold next dev route compilation can exceed Playwright's default 5 seconds.
const browserTimeout = 45_000;
const expect = playwrightExpect.configure({ timeout: browserTimeout });
try {
  process.loadEnvFile(path.join(root, "apps/web/.env.local"));
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
if (
  !process.env.CLERK_SECRET_KEY?.startsWith("sk_test_") ||
  !process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY?.startsWith("pk_test_")
)
  throw Error("Disposable fixtures require Clerk DEVELOPMENT keys");
process.env.CLERK_PUBLISHABLE_KEY =
  process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY;
const manifestPath = path.resolve(process.argv[2]);
const state = JSON.parse(await readFile(manifestPath, "utf8"));
if (state.cleaned) throw Error("Instance already cleaned");
const controlledInstagram = state.controlled_meta_transport?.enabled === true;
const out = path.dirname(manifestPath),
  ownedPath = path.join(state.scratch, "clerk-fixtures.json");
const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
let owned = {};
async function persist() {
  await writeFile(ownedPath, JSON.stringify(owned), { mode: 0o600 });
}
async function cleanupAuth() {
  try {
    owned = JSON.parse(await readFile(ownedPath, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  if (owned.organizationId) {
    await clerk.organizations
      .deleteOrganization(owned.organizationId)
      .catch((e) => {
        if (e.status !== 404) throw e;
      });
    delete owned.organizationId;
    await persist();
  }
  if (owned.userId) {
    await clerk.users.deleteUser(owned.userId).catch((e) => {
      if (e.status !== 404) throw e;
    });
    delete owned.userId;
    await persist();
  }
  await rm(ownedPath, { force: true });
  await writeFile(
    path.join(out, "auth-cleanup.json"),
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
  throw Error("Pending fixture cleanup; run --cleanup-auth first");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const results = [],
  actions = [],
  network = [],
  browserErrors = [];
let browser,
  context,
  secondContext,
  secondPage,
  page,
  workspaceId,
  audienceId,
  campaignURL,
  draftId,
  producer,
  producerBrowserTransport,
  scheduledPlacement;
const runId = randomUUID().slice(0, 8),
  firstName = `Verification ${runId}`,
  renamed = `Renamed ${runId}`,
  secondName = `Second ${runId}`,
  draftTitle = `Draft ${runId}`,
  audienceName = `Audience ${runId}`;
async function capture(id, target = page) {
  await target.screenshot({
    path: path.join(out, `${id}.png`),
    fullPage: true,
  });
  await writeFile(
    path.join(out, `${id}.aria.txt`),
    await target.locator("body").ariaSnapshot(),
  );
}
async function action(label, fn, target = page) {
  actions.push({
    label,
    phase: "before",
    path: new URL(target.url()).pathname,
  });
  await fn();
  actions.push({ label, phase: "after", path: new URL(target.url()).pathname });
}
function requirePassed(id) {
  if (!results.some((entry) => entry.id === id && entry.status === "passed")) {
    const blocked = Error(`Required journey did not pass: ${id}`);
    blocked.blocked = true;
    throw blocked;
  }
}
async function test(id, fn) {
  const focus = process.env.VERIFY_FOCUS;
  if (
    focus &&
    !id.startsWith("auth-") &&
    !id.startsWith("workspace-") &&
    !focus.split(",").some((prefix) => id.startsWith(`${prefix}-`))
  ) {
    results.push({
      id,
      status: "not-run",
      reason: `Excluded by VERIFY_FOCUS=${focus}`,
    });
    return;
  }
  try {
    await fn();
    await capture(id);
    results.push({ id, status: "passed" });
    console.log(`PASS ${id}`);
  } catch (e) {
    await capture(`${id}-failure`).catch(() => {});
    results.push({
      id,
      status: e.blocked ? "blocked" : "failed",
      error: e.message,
    });
    console.log(
      `${e.blocked ? "BLOCKED" : "FAIL"} ${id}: ${e.message.slice(0, 220)}`,
    );
  }
  await writeFile(
    path.join(out, "authenticated-result.json"),
    JSON.stringify({ results, actions }, null, 2),
  );
}
async function api(url, target = page) {
  if (url.startsWith("/api/planning/")) {
    if (!workspaceId)
      throw Error("Missing selected workspace for read-only Planning evidence");
    url += `${url.includes("?") ? "&" : "?"}workspaceId=${workspaceId}`;
  }
  const result = await target.evaluate(async (u) => {
    const r = await fetch(u, { cache: "no-store" });
    return { status: r.status, body: await r.json() };
  }, url);
  if (result.status !== 200)
    throw Error(
      `Read-only ${url}: HTTP ${result.status} ${JSON.stringify(result.body)}`,
    );
  return result.body.data ?? result.body;
}
async function saveRead(name, data) {
  await writeFile(
    path.join(out, `${name}.json`),
    JSON.stringify(data, null, 2),
  );
}
const button = (name) => page.getByRole("button", { name, exact: true });
const link = (name) => page.getByRole("link", { name, exact: true });
const textbox = (name) => page.getByRole("textbox", { name, exact: true });
try {
  await clerkSetup();
  const password = `Verify-${randomUUID()}-Aa9!`,
    email = `slowlane-verify-${runId}+clerk_test@example.com`;
  const user = await clerk.users.createUser({
    emailAddress: [email],
    emailAddressIdentificationStatus: ["verified"],
    password,
    firstName: "Verification",
    lastName: runId,
  });
  owned.userId = user.id;
  await persist();
  const organization = await createFixtureOrganization(clerk, {
    name: `Verification ${runId}`,
    createdBy: user.id,
  });
  if (organization) {
    owned.organizationId = organization.id;
    await persist();
  }
  browser = await chromium.launch({
    headless: true,
    args: controlledInstagram
      ? combinedControlledInstagramBrowserArgs(fixtureR2BrowserArgs)
      : state.producer_fixtures
        ? fixtureR2BrowserArgs
        : [],
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  async function signIn(page, session) {
    page.setDefaultTimeout(browserTimeout);
    page.on("pageerror", (e) => browserErrors.push(e.message));
    page.on("response", (r) => {
      const u = new URL(r.url());
      if (u.origin === state.url && u.pathname.startsWith("/api/"))
        network.push({
          method: r.request().method(),
          path: u.pathname,
          status: r.status(),
          ...(session === "second" ? { session } : {}),
        });
    });
    await signInFixture({
      page,
      setupClerkTestingToken,
      state,
      email,
      password,
      organization,
      expect,
    });
  }
  page = await context.newPage();
  await signIn(page, "first");
  await page.goto(`${state.url}/home`);
  await test("auth-bootstrap", async () => {
    await expect(link("Create a workspace")).toBeVisible();
    await capture("authenticated-empty-home");
    await saveRead("workspaces-empty", await api("/api/identity/workspaces"));
  });
  await test("workspace-create-rename", async () => {
    await action("empty Home Create a workspace", () =>
      link("Create a workspace").click(),
    );
    await button("New workspace").click();
    await textbox("Name").fill(firstName);
    await capture("workspace-create-before");
    await action("Create workspace", () => button("Create workspace").click());
    await expect(page.locator(".workspace-select")).toHaveText(
      new RegExp(firstName),
    );
    await expect(button("Rename")).toBeEnabled();
    await button("Rename").click();
    await textbox("Workspace name").fill(renamed);
    await capture("workspace-rename-before");
    await action("Save name", () => button("Save name").click());
    await expect(page.locator(".workspace-select")).toContainText(renamed);
    await page.reload();
    await expect(page.locator(".workspace-select")).toContainText(renamed);
    const data = await api("/api/identity/workspaces");
    workspaceId = data.items?.find((w) => w.name === renamed)?.id;
    await saveRead("workspaces-renamed", data);
    if (!workspaceId) throw Error("Workspace ID missing from bootstrap");
  });
  await test("workspace-selection-both-entries", async () => {
    if (!workspaceId) throw Error("workspace creation failed");
    await button("New workspace").click();
    await textbox("Name").fill(secondName);
    await button("Create workspace").click();
    // Workspace details also displays the selected name. Only list rows
    // have a workspace selection control.
    const rowFor = (name) =>
      page
        .locator(".info-row")
        .filter({ has: page.getByText(name, { exact: true }) })
        .filter({
          has: page.getByRole("button", {
            name: /^(Switch|Current workspace)$/,
          }),
        });
    const secondRow = rowFor(secondName);
    await expect(secondRow).toBeVisible({ timeout: 15_000 });
    const chooseSecond = secondRow.getByRole("button", {
      name: "Switch",
      exact: true,
    });
    if (await chooseSecond.isVisible()) {
      await action("Select the confirmed second workspace", () =>
        chooseSecond.click(),
      );
    }
    await expect(page.locator(".workspace-select")).toContainText(secondName);
    await page.locator(".workspace-select").click();
    await button(renamed).click();
    await expect(page.locator(".workspace-select")).toContainText(renamed);
    await page.locator(".workspace-select").click();
    await link("Manage workspaces").click();
    await chooseSecond.click();
    await expect(page.locator(".workspace-select")).toContainText(secondName);
    const firstRow = rowFor(renamed);
    await firstRow.getByRole("button", { name: "Switch", exact: true }).click();
    await expect(page.locator(".workspace-select")).toContainText(renamed);
    await page.reload();
    await expect(page.locator(".workspace-select")).toContainText(renamed);
    await saveRead("bootstrap-selected", await api("/api/identity/workspaces"));
  });
  if (
    process.env.VERIFY_FOCUS?.split(",").some((value) =>
      ["settings", "support"].includes(value),
    )
  ) {
    const { settingsSupportJourneys } = await import("./settings-support.mjs");
    for (const [id, journey] of settingsSupportJourneys({
      page,
      expect,
      api,
      action,
      saveRead,
      state,
      workspaceId,
      renamed,
      secondName,
      runId,
    })) {
      await test(id, journey);
    }
  }
  const focus = process.env.VERIFY_FOCUS?.split(",") ?? [];
  if (
    focus.includes("goal") ||
    focus.includes("rename") ||
    focus.includes("planner")
  ) {
    await test("auth-second-session", async () => {
      secondContext = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
      });
      await action(
        "Sign in again as the same user in a fresh browser context",
        async () => {
          const other = await secondContext.newPage();
          await signIn(other, "second");
          await verifySecondSession({
            page,
            other,
            state,
            renamed,
            userId: user.id,
            expect,
          });
          await capture("second-session-workspace", other);
          await saveRead("second-session", {
            sameUser: true,
            distinctSessions: true,
            workspaceId,
          });
          secondPage = other;
        },
      );
    });
  }
  if (focus.includes("goal")) {
    const readGoal = (goal, kind) =>
      verifyGoalReadback({
        page,
        secondPage,
        state,
        expect,
        api,
        capture,
        saveRead,
        workspaceId,
        renamed,
        goal,
        kind,
      });
    let freeTextVersion;
    await test("goal-strategy-home-persistence", async () => {
      const goal = `Reach first-time marketers with launch advice ${runId}`;
      await page.goto(`${state.url}/strategy`);
      await expect(page.locator(".workspace-select")).toContainText(renamed);
      await button("Change").click();
      await textbox("Goal").fill(goal);
      await capture("goal-before-save");
      await action("Save free-text workspace goal", () =>
        button("Save goal").click(),
      );
      freeTextVersion = await readGoal(goal, "goal");
    });
    await test("goal-brand-preset", async () => {
      const name = `Market Studio ${runId}`;
      const goal = `Get more leads for ${name}`;
      await page.goto(`${state.url}/brand`);
      await expect(page.locator(".workspace-select")).toContainText(renamed);
      await action("Save a Brand name for the Strategy presets", async () => {
        await page.getByRole("button", { name: /Name\s+Add name/u }).click();
        const dialog = page.getByRole("dialog");
        await dialog
          .getByRole("textbox", { name: "Name", exact: true })
          .fill(name);
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
      });
      await expect(
        page.getByText("Brand details saved.", { exact: true }),
      ).toBeVisible();
      await page.goto(`${state.url}/strategy`);
      await button("Change").click();
      await button(goal).click();
      await expect(textbox("Goal")).toHaveValue(goal);
      await capture("goal-preset-before-save");
      await action("Save Brand goal preset", () => button("Save goal").click());
      expect(await readGoal(goal, "goal-preset")).toBeGreaterThan(
        freeTextVersion,
      );
    });
  }
  if (state.producer_fixtures) {
    await test("workspace-producer-baseline", async () => {
      if (!workspaceId) throw Error("UI workspace creation failed");
      const fixtureEnv = {
        ...Object.fromEntries(
          [
            "PATH",
            "HOME",
            "USER",
            "TMPDIR",
            "LANG",
            "CLERK_SECRET_KEY",
            "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
          ]
            .filter((name) => process.env[name] !== undefined)
            .map((name) => [name, process.env[name]]),
        ),
        ...state.synthetic_producer_environment,
        APP_ORIGIN: state.url,
        DATABASE_URL: state.database,
        DATABASE_URL_UNPOOLED: state.database,
        VERIFY_TOOLS_DIR: toolsDir,
        VERIFY_PRODUCER_SESSION_TOKEN: await page.evaluate(() =>
          window.Clerk.session.getToken({ skipCache: true }),
        ),
      };
      const stdout = execFileSync(
        process.execPath,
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
            ".cursor/skills/verify-slowlane/scripts/seed-producer-fixtures.mjs",
          ),
          manifestPath,
          workspaceId,
        ],
        { cwd: path.join(root, "apps/web"), env: fixtureEnv, encoding: "utf8" },
      );
      producer = JSON.parse(stdout.trim().split("\n").at(-1));
      let installTransport = installFixtureR2Browser;
      if (controlledInstagram) {
        const expected = path.join(
          state.scratch,
          "repo/.cursor/skills/verify-slowlane/scripts/instagram/fixture-r2-browser.mjs",
        );
        if (state.controlled_r2_transport?.browser_module !== expected)
          throw Error(
            "Owned controlled Instagram browser transport is missing.",
          );
        installTransport = (await import(pathToFileURL(expected).href))
          .installFixtureR2Browser;
      }
      producerBrowserTransport = await installTransport({
        context,
        page,
        producer,
        origin: state.url,
        ...(controlledInstagram
          ? {
              objectManifestPath: state.controlled_r2_transport.object_manifest,
            }
          : {}),
      });
      await saveRead("producer-boundary-disclosure", producer.producerBoundary);
    });
  }
  await test("instagram-owner-connection", async () => {
    if (!controlledInstagram || !producer) {
      const error = Error(
        "Requires the explicit isolated controlled Instagram producer profile.",
      );
      error.blocked = true;
      throw error;
    }
    const connected = await connectInstagramThroughUI({
      page,
      expect,
      state,
      workspaceId,
      action,
      capture,
      saveRead,
    });
    producer = { ...producer, accountId: connected.accountId };
    await saveRead("instagram-owner-ui-connection", connected);
  });
  await test("pilot-usage", async () => {
    if (!producer)
      throw Error("Controlled actual producer storage baseline required.");
    await verifyPilotUsage({
      page,
      expect,
      state,
      workspaceId,
      primaryName: renamed,
      secondaryName: secondName,
      api,
      saveRead,
      capture,
    });
  });
  await test("connections-service-http-auth", async () => {
    await verifyServiceHttpAuthentication({ expect, state, saveRead });
  });
  await test("connections-pilot-empty", async () => {
    await verifyPublishingConnections({
      page,
      expect,
      state,
      workspaceId,
      secondaryName: secondName,
      primaryName: renamed,
      api,
      action,
      saveRead,
      capture,
    });
  });
  await test("performance-pilot-consent", async () => {
    await verifyPerformanceConsent({
      page,
      expect,
      state,
      workspaceId,
      secondaryName: secondName,
      primaryName: renamed,
      api,
      action,
      saveRead,
      capture,
    });
  });
  await test("studio-discovery", async () => {
    await page.goto(`${state.url}/studio`);
    await link("Browse configured formats").click();
    await page.waitForURL("**/studio/create");
    await capture("studio-catalog");
    await page
      .locator('a.format-card[href="/studio/create/ai?tab=images"]')
      .click();
    await page.waitForURL("**/studio/create/ai?tab=images");
    await page.goto(`${state.url}/studio`);
    await page
      .locator('a.format-card[href="/studio/create/ai?tab=images"]')
      .first()
      .click();
    await page.waitForURL("**/studio/create/ai?tab=images");
  });
  await test("studio-draft-library", async () => {
    await page.goto(`${state.url}/studio/create/ai?tab=images`);
    await textbox("Draft title").fill(draftTitle);
    await textbox("Prompt").fill("A blue ceramic cup on a wooden desk");
    await capture("studio-draft-before");
    await action("Save draft", () => button("Save draft").click());
    await expect(button("Save a new draft revision")).toBeVisible();
    await page.goto(`${state.url}/studio`);
    await link("Library ›").click();
    await page.waitForURL("**/studio/library");
    const search = page.getByRole("searchbox", {
      name: "Search the Library",
      exact: true,
    });
    await search.fill(draftTitle);
    await expect(
      page.getByRole("button", { name: new RegExp(draftTitle) }),
    ).toBeVisible();
    await button("Image").click();
    await expect(
      page.getByRole("button", { name: new RegExp(draftTitle) }),
    ).toBeVisible();
    await capture("library-found");
    await search.fill(`absent-${runId}`);
    await expect(
      page.getByRole("heading", { name: "No saved drafts", exact: true }),
    ).toBeVisible();
    await search.fill("");
    await expect(
      page.getByRole("button", { name: new RegExp(draftTitle) }),
    ).toBeVisible();
    await page.getByRole("button", { name: new RegExp(draftTitle) }).click();
    await capture("draft-reopened");
    await page.reload();
    await page.getByRole("button", { name: new RegExp(draftTitle) }).click();
    await expect(
      page.getByRole("heading", { name: new RegExp(draftTitle) }),
    ).toBeVisible();
    await page.goto(`${state.url}/studio`);
    await link("Library").click();
    await expect(
      page.getByRole("button", { name: new RegExp(draftTitle) }),
    ).toBeVisible();
    const list = await api(`/api/workspaces/${workspaceId}/creative/creatives`);
    await saveRead("creative-list", list);
    const draft = list.creatives.find((c) => c.title === draftTitle);
    if (draft?.modeKey !== "ai:image")
      throw Error("Saved AI image draft missing from read-only list");
    draftId = draft.id;
    const variants = await api(
      `/api/workspaces/${workspaceId}/creative/creatives/${draftId}/variants`,
    );
    await saveRead("creative-variants", variants);
    if (
      !variants.variants.some(
        (v) => v.input?.prompt === "A blue ceramic cup on a wooden desk",
      )
    )
      throw Error("Saved prompt missing from persisted variant");
  });
  await test("studio-private-video-preview", async () => {
    if (!producer)
      throw Error("A real controlled producer baseline is required.");
    await page.goto(`${state.url}/studio/library`);
    const card = page.locator(".post-card").filter({
      has: page.getByText(`Media ${producer.mediaId}`, { exact: true }),
    });
    await expect(card).toBeVisible();
    const previewPath = `/api/workspaces/${workspaceId}/creative/media/${producer.mediaId}/preview`;
    const responsePromise = page.waitForResponse(
      (response) => new URL(response.url()).pathname === previewPath,
    );
    await action("Preview exact private video", () =>
      card.getByRole("button", { name: "Preview", exact: true }).click(),
    );
    const response = await responsePromise;
    await expect
      .poll(() =>
        producerBrowserTransport.redirects.find(
          (r) => r.fromPath === previewPath,
        ),
      )
      .toBeTruthy();
    const redirect = producerBrowserTransport.redirects.find(
      (r) => r.fromPath === previewPath,
    );
    expect(redirect.status).toBe(302);
    expect(redirect.cacheControl).toBe("no-store");
    expect(redirect.locationHostname).toBe(producer.media.browserInterceptHost);
    expect(decodeURIComponent(redirect.locationPath)).toBe(
      `/slowlane-verify-fixture/${producer.media.objectKey}`,
    );
    const ownedVideo = page.getByLabel(`Workspace video ${producer.mediaId}`, {
      exact: true,
    });
    await expect(ownedVideo).toBeVisible();
    await expect
      .poll(() => ownedVideo.evaluate((element) => element.readyState))
      .toBeGreaterThanOrEqual(2);
    await ownedVideo.press("Space");
    await expect
      .poll(() => ownedVideo.evaluate((element) => element.currentTime))
      .toBeGreaterThan(0);
    const playback = await ownedVideo.evaluate((element) => ({
      width: element.videoWidth,
      height: element.videoHeight,
      duration: element.duration,
      currentTime: element.currentTime,
    }));
    expect(playback.width).toBe(320);
    expect(playback.height).toBe(568);
    expect(playback.duration).toBeGreaterThan(0);
    await capture("private-video-playing");
    const anonymous = await fetch(
      `${state.url}${previewPath}?version=${producer.assetVersion}`,
      { redirect: "manual" },
    );
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get("location")).toBeNull();
    const workspaces = await api("/api/identity/workspaces");
    const secondary = workspaces.items.find((item) => item.name === secondName);
    if (!secondary) throw Error("Secondary UI-created workspace is missing.");
    const foreign = await context.request.get(
      `${state.url}/api/workspaces/${secondary.id}/creative/media/${producer.mediaId}/preview?version=${producer.assetVersion}`,
      { maxRedirects: 0 },
    );
    const foreignBody = await foreign.json();
    await saveRead("private-video-other-workspace-response", {
      status: foreign.status(),
      code: foreignBody.error?.code,
      noRedirect: foreign.headers().location === undefined,
    });
    expect(foreign.status()).toBe(400);
    expect(foreignBody.error.code).toBe("NOT_READY");
    expect(foreign.headers().location).toBeUndefined();
    await page.locator(".workspace-select").click();
    await button(secondName).click();
    await expect(page.locator(".workspace-select")).toContainText(secondName);
    await expect(
      page.getByRole("heading", { name: "No verified media", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByLabel(`Workspace video ${producer.mediaId}`, { exact: true }),
    ).toHaveCount(0);
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "No verified media", exact: true }),
    ).toBeVisible();
    await capture("private-video-secondary-isolated");
    await page.locator(".workspace-select").click();
    await button(renamed).click();
    await expect(page.locator(".workspace-select")).toContainText(renamed);
    await expect(
      page.getByText(`Media ${producer.mediaId}`, { exact: true }),
    ).toBeVisible();
    await saveRead("private-video-preview-proof", {
      previewStatus: redirect.status,
      browserReportedFinalStatus: response.status(),
      noStore: true,
      playback,
      anonymousStatus: anonymous.status,
      otherWorkspaceStatus: foreign.status(),
      workspaceSwitchClearedPreview: true,
      storageBoundary:
        "Owned controlled R2 SDK bytes and browser transport; no live R2 request.",
    });
  });
  const goalText = "Reach first-time marketers with useful launch advice";
  const manualAngles = Array.from({ length: 5 }, (_, index) => ({
    name: `Angle ${runId} ${index + 1}`,
    description: `Distinct verified proposition ${index + 1}`,
    provenance: "manual",
  }));
  const campaignPath = () => new URL(campaignURL).pathname;
  const campaignDetail = () =>
    api(`/api/planning/campaigns/${campaignPath().split("/").pop()}`);
  let selectedAngles, reviewTab;
  await test("planning-create-audience-campaign", async () => {
    await page.goto(`${state.url}/strategy`);
    await button("Change").click();
    await textbox("Goal").fill(goalText);
    await button("Save goal").click();
    await expect(textbox("Goal")).not.toBeVisible();
    await link("New campaign").click();
    await textbox("New audience").fill(audienceName);
    await action("Add audience", () => button("Add audience").click());
    const row = page
      .locator(".info-row")
      .filter({ has: page.getByText(audienceName, { exact: true }) });
    await expect(row).toBeVisible();
    await row
      .getByRole("button", { name: "Plan for this audience", exact: true })
      .click();
    await page.waitForURL("**/strategy/campaign/*");
    campaignURL = page.url();
    const select = page.getByRole("combobox", {
      name: "Audience",
      exact: true,
    });
    await expect(select).toBeVisible();
    audienceId = await select.inputValue();
    await saveRead("campaign-created", await api("/api/planning/campaigns"));
  });
  await test("planning-five-angles-persist", async () => {
    if (!campaignURL) throw Error("campaign creation failed");
    await page.goto(campaignURL);
    for (const [index, { name, description }] of manualAngles.entries()) {
      await expect(button("Save and continue")).toBeDisabled();
      await textbox("Angle name").fill(name);
      await textbox("What it says").fill(description);
      await action(`Add angle ${index + 1}`, () => button("Add angle").click());
      const check = page.getByRole("checkbox", { name: new RegExp(name) });
      await expect(check).toBeVisible();
      await expect(check).toBeChecked();
      await expect(check).toBeEnabled();
    }
    await expect(button("Save and continue")).toBeEnabled();
    await capture("five-angles-before-save");
    await action("Save and continue", () =>
      button("Save and continue").click(),
    );
    await expect(
      page.getByRole("heading", {
        name: "Where should this campaign run?",
        exact: true,
      }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("heading", {
        name: "Where should this campaign run?",
        exact: true,
      }),
    ).toBeVisible();
    const detail = await campaignDetail();
    const angles = await api(`/api/planning/angles?audienceId=${audienceId}`);
    await saveRead("campaign-five-angles", detail);
    await saveRead("manual-angles", angles);
    expect(detail).toMatchObject({
      audienceId,
      currentStep: 2,
      state: "draft",
    });
    expect(new Set(detail.angleIds).size).toBe(5);
    selectedAngles = detail.angleIds.map((id) =>
      angles.items.find((item) => item.id === id),
    );
    expect(selectedAngles).toMatchObject(
      manualAngles.map((angle) => ({ ...angle, audienceId, active: true })),
    );
  });
  await test("planning-review-draft-resume", async () => {
    if (!campaignURL) throw Error("campaign missing");
    await page.goto(campaignURL);
    await button("organic").click();
    await button("Save and continue").click();
    await expect(
      page.getByRole("heading", {
        name: "Choose real connected accounts",
        exact: true,
      }),
    ).toBeVisible();
    if (producer) {
      await page
        .getByRole("checkbox", {
          name: controlledInstagram
            ? /Controlled browser Page/
            : /Synthetic YouTube channel/,
        })
        .check();
      await capture("planning-connected-account-selected");
    } else await capture("planning-no-connected-accounts");
    await button("Save and continue").click();
    await expect(
      page.getByRole("heading", {
        name: "Choose format and pace",
        exact: true,
      }),
    ).toBeVisible();
    await button("mix").click();
    await button("three_weekly").click();
    await page
      .getByRole("switch", { name: "Spoken captions", exact: true })
      .click();
    await button("Save and continue").click();
    await expect(
      page.getByRole("heading", { name: "Review your draft", exact: true }),
    ).toBeVisible();
    const choices = page.locator(".planner-step dl dd");
    const verifyChoices = async () => {
      await expect(choices).toHaveCount(8);
      await expect(choices.nth(0)).toHaveText(goalText);
      await expect(choices.nth(1)).toHaveText(audienceName);
      await expect(choices.nth(2).getByRole("listitem")).toContainText(
        manualAngles.map(({ name, description }) => `${name}: ${description}`),
      );
      await expect(choices.nth(3)).toHaveText("organic");
      if (producer) {
        await expect(choices.nth(4)).toContainText(
          controlledInstagram
            ? "Controlled browser Page"
            : "Synthetic YouTube channel",
        );
      }
      await expect(choices.nth(5)).toHaveText("mix");
      await expect(choices.nth(6)).toHaveText("three_weekly");
      await expect(choices.nth(7)).toHaveText("On");
    };
    await verifyChoices();
    await capture("review-ordered-draft");
    const [saved] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "PATCH" &&
          new URL(r.url()).pathname ===
            `/api/planning/campaigns/${campaignPath().split("/").pop()}`,
      ),
      action("Save draft at Review", () => button("Save draft").click()),
    ]);
    expect(saved.status()).toBe(200);
    const { version } = (await saved.json()).data;
    await page.goto(`${state.url}/strategy`);
    const draftLink = page.locator(`a[href="${campaignPath()}"]`);
    await expect(draftLink).toContainText(`draft · version ${version}`);
    await capture("campaign-draft-list");
    await action("Resume saved draft from Strategy", () => draftLink.click());
    await page.waitForURL(campaignURL);
    await verifyChoices();
    await page.reload();
    await verifyChoices();
    const detail = await campaignDetail();
    await saveRead("resumed-draft", detail);
    expect(detail).toMatchObject({
      state: "draft",
      version,
      audienceId,
      currentStep: 5,
      objectiveText: goalText,
      channel: "organic",
      format: "mix",
      pace: "three_weekly",
      spokenCaptions: true,
      angleIds: selectedAngles.map((angle) => angle.id),
    });
    if (producer?.accountId) {
      expect(detail.accountRefs).toMatchObject([
        { kind: "organic", id: producer.accountId },
      ]);
    }
  });
  await test("planning-review-completion", async () => {
    if (!campaignURL) throw Error("campaign missing");
    await page.goto(campaignURL);
    await expect(button("Submit brief for review")).toBeEnabled();
    const profile = await api(`/api/brand/${workspaceId}/profile`);
    await saveRead("brand-profile-before-review", profile);
    const responsePromise = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname.endsWith("/review"),
    );
    await action("Submit brief for review", () =>
      button("Submit brief for review").click(),
    );
    const response = await responsePromise;
    const body = await response.json();
    const submitted = response.request().postDataJSON();
    await saveRead("planning-review-response", {
      status: response.status(),
      submitted,
      body,
    });
    expect(submitted.brandRef).toEqual({
      kind: "current",
      expectedKnowledgeRevision: profile.revision,
    });
    results.push({ id: "planning-brand-reference", status: "passed" });
    const saved = await api(
      "/api/planning/campaigns/" +
        new URL(campaignURL).pathname.split("/").pop(),
    );
    await saveRead("planning-review-state", saved);
    if (response.status() !== 200)
      throw Error(
        `Brief review failed: HTTP ${response.status()} ${JSON.stringify(body.error)}`,
      );
    expect(saved.state).toBe("review");
    expect(saved.reviewBriefId).toBeTruthy();
    expect(saved.reviewBriefId).toBe(body.data.briefId);
    const brief = await api(`/api/planning/briefs/${saved.reviewBriefId}`);
    await saveRead("immutable-brief", brief);
    expect(brief).toMatchObject({
      id: saved.reviewBriefId,
      campaignId: saved.id,
      sourceCampaignVersion: submitted.expectedVersion,
      brandKnowledgeRevision: profile.revision,
      snapshot: {
        audience: { id: audienceId, label: audienceName },
        objective: { text: goalText },
        angles: manualAngles.map((angle, i) => ({
          ...angle,
          id: saved.angleIds[i],
        })),
        accounts: saved.accountRefs,
        channel: saved.channel,
        format: saved.format,
        pace: saved.pace,
        spokenCaptions: saved.spokenCaptions,
      },
    });
    await expect(
      page.getByRole("heading", { name: "Brief submitted for review" }),
    ).toBeVisible();
    await expect(page.locator(".planner-step ol li strong")).toHaveText(
      manualAngles.map((angle) => angle.name),
    );
    await capture("brief-before-navigation");
    await page.goto(`${state.url}/home`);
    await expect(
      page.getByRole("heading", { name: "1 campaign brief to review" }),
    ).toBeVisible();
    await capture("home-needs-review");
    await action("Open Strategy from Home", () =>
      link("Open Strategy").click(),
    );
    await link("Calendar").click();
    const queue = page.getByRole("region", { name: "Undated review queue" });
    const queued = queue.locator(`a[href="${campaignPath()}"]`);
    await expect(queued).toBeVisible();
    await page.reload();
    await expect(queued).toBeVisible();
    await expect(queue).toContainText(`Revision ${brief.revision}`);
    const queuedBriefs = await api("/api/planning/review-queue?view=calendar");
    await saveRead("review-queue", queuedBriefs);
    expect(queuedBriefs.items).toMatchObject([
      { id: brief.id, campaignId: saved.id },
    ]);
    await capture("calendar-review-queue");
    await action("Open queued brief", () => queued.click());
    await page.waitForURL(campaignURL);
    await page.reload();
    await expect(
      page.getByText(
        `Immutable brief revision ${brief.revision} from campaign version ${brief.sourceCampaignVersion}`,
        { exact: false },
      ),
    ).toBeVisible();
    expect(await api(`/api/planning/briefs/${brief.id}`)).toEqual(brief);
  });
  await test("planning-approval-availability", async () => {
    requirePassed("planning-review-completion");
    if (!campaignURL) throw Error("campaign missing");
    await page.goto(campaignURL);
    const saved = await api(
      `/api/planning/campaigns/${new URL(campaignURL).pathname.split("/").pop()}`,
    );
    await saveRead("approval-precondition", saved);
    if (saved.state !== "review") {
      await expect(button("Approve brief")).toHaveCount(0);
      const blocked = Error(
        "Approval cannot be driven because this run did not create an immutable brief. Inspect the preceding review failure; do not inject a review state or brief ID.",
      );
      blocked.blocked = true;
      throw blocked;
    }
    if (state.publishing_reschedule) {
      reviewTab = await context.newPage();
      reviewTab.setDefaultTimeout(browserTimeout);
      await reviewTab.goto(campaignURL);
      await expect(
        reviewTab.getByRole("button", { name: "Approve brief" }),
      ).toBeEnabled();
    }
    const [approval] = await Promise.all([
      page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname ===
            `/api/planning/campaigns/${saved.id}/approve`,
      ),
      action("Approve brief", () => button("Approve brief").click()),
    ]);
    expect(approval.status()).toBe(200);
    expect(approval.request().postDataJSON()).toMatchObject({
      expectedVersion: saved.version,
      briefId: saved.reviewBriefId,
    });
    await expect(
      page.getByRole("heading", { name: "Brief approved" }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Brief approved" }),
    ).toBeVisible();
    const approved = await api(`/api/planning/campaigns/${saved.id}`);
    await saveRead("approved-campaign", approved);
    expect(approved.state).toBe("approved");
    expect(approved.reviewBriefId).toBe(saved.reviewBriefId);
  });
  // Compiling another route in next dev may reload the original review tab.
  // Challenge the stale approval before navigating away from Planning.
  if (state.publishing_reschedule) {
    await test("planning-revise-reject-stale", async () => {
      try {
        requirePassed("planning-approval-availability");
        if (!reviewTab) throw Error("Missing original brief review tab");
        await challengeApprovedBrief({
          page,
          reviewTab,
          expect,
          api,
          action,
          capture,
          saveRead,
          campaignDetail,
        });
      } finally {
        await reviewTab?.close();
      }
    });
  }
  await test("planning-audience-entry-incomplete-calendar", async () => {
    if (!audienceId) throw Error("audience missing");
    await page.goto(`${state.url}/strategy/${audienceId}/plan`);
    await action("Open planner", () => button("Open planner").click());
    await page.waitForURL("**/strategy/campaign/*");
    await button("Save incomplete draft at Angles").click();
    await page.reload();
    await expect(
      page.getByRole("combobox", { name: "Audience", exact: true }),
    ).toHaveValue(audienceId);
    await capture("incomplete-draft-reloaded");
    await page.goto(`${state.url}/strategy`);
    await expect(
      page.locator('a[href*="/strategy/campaign/"]').first(),
    ).toBeVisible();
    await page.locator(`a[href="${new URL(campaignURL).pathname}"]`).click();
    await expect(
      page.getByRole("heading", { name: "Brief approved", exact: true }),
    ).toBeVisible();
    await page.goto(`${state.url}/strategy`);
    await link("Calendar").click();
    await page.waitForURL("**/strategy/calendar");
    await saveRead("campaign-final-list", await api("/api/planning/campaigns"));
  });
  await test("instagram-compatible-copy-schedule", async () => {
    if (!controlledInstagram) {
      const error = Error(
        "Requires the explicit isolated controlled Instagram profile.",
      );
      error.blocked = true;
      throw error;
    }
    scheduledPlacement = await verifyInstagramCompatibleScheduling({
      page,
      expect,
      state,
      producer,
      workspaceId,
      campaignURL,
      api,
      action,
      capture,
      saveRead,
      root,
    });
  });
  if (!controlledInstagram) {
    await test("publishing-review-confirm-calendar", async () => {
      if (state.publishing_reschedule)
        requirePassed("planning-revise-reject-stale");
      if (!producer)
        throw Error(
          "Relaunch with VERIFY_POPULATED_PRODUCERS=1 for the full scheduling journey",
        );
      const campaignId = new URL(campaignURL).pathname.split("/").pop();
      const approved = await api(`/api/planning/campaigns/${campaignId}`);
      expect(approved.state).toBe("approved");
      await page.goto(`${state.url}/studio/library`);
      await page
        .getByRole("button", { name: new RegExp(producer.title) })
        .click();
      await action("Open Schedule post", () => button("Schedule post").click());
      const modal = page.getByRole("dialog", {
        name: "Schedule post",
        exact: true,
      });
      await expect(
        modal.getByRole("combobox", { name: "Ready video", exact: true }),
      ).toBeVisible();
      await modal
        .getByRole("combobox", { name: "Publishing account", exact: true })
        .selectOption(producer.accountId);
      await modal
        .getByRole("combobox", { name: "Publishing mode", exact: true })
        .selectOption("youtube_shorts");
      await modal
        .getByRole("combobox", {
          name: "Approved campaign (optional)",
          exact: true,
        })
        .selectOption(campaignId);
      await modal
        .getByRole("textbox", { name: "Caption", exact: true })
        .fill("A carefully reviewed launch announcement");
      await modal
        .getByRole("checkbox", {
          name: "I understand this post will be public.",
          exact: true,
        })
        .check();
      await modal
        .getByRole("checkbox", { name: "AI-generated media", exact: true })
        .check();
      const local = new Date(Date.now() + 60 * 60 * 1000)
        .toISOString()
        .slice(0, 16);
      await modal
        .getByLabel("Local date and time", { exact: true })
        .fill(local);
      await modal
        .getByRole("textbox", { name: "IANA time zone", exact: true })
        .fill("UTC");
      await capture("schedule-inputs-before-review");
      await action("Review schedule", () =>
        modal
          .getByRole("button", { name: "Review schedule", exact: true })
          .click(),
      );
      await expect(modal.getByRole("alert")).toHaveText(
        "Choose whether this video is made for kids.",
      );
      await modal
        .getByRole("combobox", { name: "Made for kids", exact: true })
        .selectOption("no");
      await modal
        .getByRole("checkbox", { name: "Notify subscribers", exact: true })
        .uncheck();
      await action("Review explicit YouTube audience", () =>
        modal
          .getByRole("button", { name: "Review schedule", exact: true })
          .click(),
      );
      await expect(
        modal.getByRole("button", {
          name: "Approve and schedule",
          exact: true,
        }),
      ).toBeVisible();
      await capture("schedule-first-review");
      await modal
        .getByRole("textbox", { name: "Caption", exact: true })
        .fill("Edited launch announcement — approved for the selected channel");
      await expect(
        modal.getByRole("button", {
          name: "Approve and schedule",
          exact: true,
        }),
      ).toHaveCount(0);
      const reviewReply = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname.endsWith("/placements/review"),
      );
      await action("Review edited schedule", () =>
        modal
          .getByRole("button", { name: "Review schedule", exact: true })
          .click(),
      );
      const reviewed = await (await reviewReply).json();
      expect(reviewed.data.snapshot).toMatchObject({
        campaignId,
        accountId: producer.accountId,
        mode: "youtube_shorts",
        audience: "public",
        disclosures: ["synthetic_media"],
        timeZone: "UTC",
        providerOptions: { madeForKids: false, notifySubscribers: false },
      });
      expect(reviewed.data.snapshot.scheduledAt.slice(0, 16)).toBe(local);
      expect(reviewed.data.snapshot.caption).toBe(
        "Edited launch announcement — approved for the selected channel",
      );
      await saveRead("placement-reviewed", reviewed.data);
      await expect(
        modal.getByRole("button", {
          name: "Approve and schedule",
          exact: true,
        }),
      ).toBeVisible();
      await capture("schedule-edited-review");
      const confirmedReply = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname.endsWith("/placements/confirm"),
      );
      await action("Approve and schedule", () =>
        modal
          .getByRole("button", { name: "Approve and schedule", exact: true })
          .click(),
      );
      const confirmResponse = await confirmedReply,
        confirmBody = await confirmResponse.json();
      expect(confirmResponse.status()).toBe(200);
      scheduledPlacement = confirmBody.data;
      await saveRead("placement-confirmed", scheduledPlacement);
      await expect(modal.getByText(/Scheduled for /)).toBeVisible();
      await capture("scheduled-result");
      await modal
        .getByRole("link", { name: "Open Calendar", exact: true })
        .click();
      await page.waitForURL("**/strategy/calendar");
      await page
        .getByRole("combobox", { name: "Display timezone" })
        .selectOption("UTC");
      await page.reload();
      await page
        .getByRole("combobox", { name: "Display timezone" })
        .selectOption("UTC");
      const date = scheduledPlacement.scheduledAt.slice(0, 10);
      if (date.slice(0, 7) !== new Date().toISOString().slice(0, 7))
        await page.getByTitle("Next month").click();
      const day = page.getByRole("button", {
        name: new RegExp(`^${date}(, Today)?$`),
      });
      await expect(day).toContainText(/placement/);
      await day.click();
      await expect(page.getByText(/· scheduled/)).toBeVisible();
      await capture("scheduled-calendar-reloaded");
      await saveRead(
        "publishing-drafts-after",
        await api(`/api/publishing/workspaces/${workspaceId}/drafts`),
      );
      const appRequire = createRequire(
        path.join(root, "apps/web/package.json"),
      );
      const postgres = appRequire("postgres");
      const db = postgres(state.database, { max: 1, prepare: false });
      try {
        const rows = await db.unsafe(
          `SELECT p.id,p.state,p.current_revision,p.approved_digest,s.snapshot_digest,s.caption,s.campaign_id,s.creative_version_id,s.asset_version,s.immutable_object_version,j.id AS job_id,j.status AS job_status,j.not_before,j.placement_revision,j.snapshot_digest AS job_digest,j.execution_deadline,j.required_role,(SELECT count(*)::int FROM publishing_jobs k WHERE k.workspace_id=p.workspace_id AND k.placement_id=p.id) AS job_count,(SELECT count(*)::int FROM publishing_reviews r WHERE r.workspace_id=p.workspace_id AND r.placement_id=p.id) AS approval_count,(SELECT count(*)::int FROM creative_distribution_retentions r WHERE r.workspace_id=p.workspace_id AND r.placement_id=p.id AND r.released_at IS NULL) AS retention_count FROM publishing_placements p JOIN publishing_placement_snapshots s ON s.workspace_id=p.workspace_id AND s.placement_id=p.id AND s.revision=p.current_revision JOIN publishing_jobs j ON j.workspace_id=p.workspace_id AND j.placement_id=p.id WHERE p.workspace_id=$1::uuid AND p.id=$2::uuid`,
          [workspaceId, scheduledPlacement.placementId],
        );
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          state: "scheduled",
          job_status: "ready",
          job_count: 1,
          approval_count: 1,
          retention_count: 1,
          campaign_id: campaignId,
          creative_version_id: producer.variantId,
          required_role: "member",
        });
        expect(rows[0].approved_digest).toBe(rows[0].snapshot_digest);
        expect(rows[0].job_digest).toBe(rows[0].snapshot_digest);
        expect(rows[0].placement_revision).toBe(rows[0].current_revision);
        expect(new Date(rows[0].not_before).getTime()).toBeGreaterThan(
          Date.now(),
        );
        await saveRead("scheduled-database-proof", rows);
        const original = await db.unsafe(
          `SELECT o.protocol,o.state AS operation_state,o.job_id,r.state AS reservation_state,
            l.requested::text,l.committed::text,l.held::text,l.released::text,
            u.meter_limit::text,u.used::text,u.held::text AS total_held
           FROM publishing_pilot_post_operations o
           JOIN billing_pilot_reservations r ON r.id=o.reservation_id AND r.workspace_id=o.workspace_id
           JOIN billing_pilot_reservation_lines l ON l.reservation_id=r.id AND l.meter='publishing.posts'
           JOIN billing_pilot_usage u ON u.grant_id=o.grant_id AND u.meter=l.meter
           WHERE o.workspace_id=$1::uuid AND o.placement_id=$2::uuid`,
          [workspaceId, scheduledPlacement.placementId],
        );
        expect(original).toHaveLength(1);
        expect(original[0]).toMatchObject({
          protocol: "pilot_publishing_post_v1",
          operation_state: "ready",
          job_id: rows[0].job_id,
          reservation_state: "held",
          requested: "1",
          committed: "0",
          held: "1",
          released: "0",
          meter_limit: "50",
          used: "0",
          total_held: "1",
        });
        await saveRead("scheduled-original-pilot-reservation", original);
      } finally {
        await db.end();
      }
    });
  } else {
    results.push({
      id: "publishing-review-confirm-calendar",
      status: "not-run",
      reason:
        "Controlled Instagram profile drives the distinct actual Instagram UI journey; no synthetic YouTube account is supplied.",
    });
  }
  if (state.publishing_reschedule) {
    await test("publishing-calendar-reschedule-cancel", async () => {
      requirePassed("publishing-review-confirm-calendar");
      await changeCalendarSchedule({
        page,
        expect,
        api,
        action,
        capture,
        saveRead,
        scheduledPlacement,
        workspaceId,
      });
    });
    await test("planning-archive-read-only", async () => {
      requirePassed("planning-revise-reject-stale");
      requirePassed("publishing-calendar-reschedule-cancel");
      await archiveApprovedBrief({
        page,
        expect,
        action,
        saveRead,
        campaignURL,
        campaignDetail,
      });
    });
  }
  if (focus.includes("planner")) {
    let planner;
    await test("planner-audience-workspace-resume", async () => {
      requirePassed("auth-second-session");
      requirePassed("planning-five-angles-persist");
      const { plannerNavigation } = await import("./planner-navigation.mjs");
      planner = plannerNavigation({
        page,
        other: secondPage,
        expect,
        state,
        workspaceId,
        renamed,
        secondName,
        audienceName,
        audienceId,
        selectedAngles,
        api,
        action,
        capture,
        saveRead,
      });
      await planner.navigation();
    });
    await test("planner-format-pace-stale-save", async () => {
      requirePassed("planner-audience-workspace-resume");
      await planner.preferences();
    });
    await test("planner-ordered-older-angles", async () => {
      requirePassed("planner-format-pace-stale-save");
      await planner.olderAngles();
    });
  }
  await test("relay-home-send-reopen", async () => {
    if (!state.live_relay)
      throw Error(
        "Live Relay key omitted; relaunch with VERIFY_LIVE_RELAY=1 after reuse authorization",
      );
    await page.goto(`${state.url}/home`);
    await textbox("Message Relay").fill(
      "Reply with one short sentence welcoming a new marketer.",
    );
    await capture("relay-home-before");
    await action("Home Send", () => button("Send").click());
    await page.waitForURL((u) =>
      /^\/home\/(?!new|planning)[^/]+$/.test(u.pathname),
    );
    const log = page.getByRole("log", { name: "Conversation with Relay" });
    await expect(log.locator(".chat-message-assistant")).toBeVisible({
      timeout: 120000,
    });
    await expect(log).toHaveAttribute("aria-busy", "false", {
      timeout: 120000,
    });
    const reply = await log
      .locator(".chat-message-assistant .chat-message-text")
      .textContent();
    if (reply.length < 8) throw Error("No substantive assistant reply");
    const chatURL = page.url();
    await capture("relay-complete");
    await page.reload();
    await expect(
      log.locator(".chat-message-assistant .chat-message-text"),
    ).toHaveText(reply);
    await saveRead(
      "relay-saved",
      await api(
        `/api/chats/${new URL(chatURL).pathname.split("/").pop()}?workspace=${encodeURIComponent(renamed)}`,
      ),
    );
    await page.goto(`${state.url}/home`);
    await page
      .locator(`a[href="${new URL(chatURL).pathname}"]`)
      .first()
      .click();
    await expect(
      log.locator(".chat-message-assistant .chat-message-text"),
    ).toHaveText(reply);
  });
  await test("relay-new-chat-stop", async () => {
    if (!state.live_relay)
      throw Error(
        "Live Relay key omitted; successful streaming/cancellation is unavailable",
      );
    await page.goto(`${state.url}/home`);
    await link("Start a chat with Relay").click();
    await page.waitForURL("**/home/new");
    await textbox("Message Relay").fill(
      "Write a detailed 100-point marketing checklist, with a full explanatory paragraph for every point.",
    );
    await capture("relay-stop-before");
    await button("Send").click();
    const log = page.getByRole("log", { name: "Conversation with Relay" });
    await expect
      .poll(
        async () =>
          (
            await log
              .locator(".chat-message-assistant .chat-message-text")
              .textContent()
              .catch(() => "")
          ).length,
        { timeout: 120000 },
      )
      .toBeGreaterThan(40);
    await capture("relay-partial-before-stop");
    await action("Stop streaming reply", () => button("Stop").click());
    await expect(log).toHaveAttribute("aria-busy", "false");
    await capture("relay-stopped");
    const stoppedURL = page.url();
    await expect
      .poll(
        async () => {
          const saved = await api(
            `/api/chats/${new URL(stoppedURL).pathname.split("/").pop()}?workspace=${encodeURIComponent(renamed)}`,
          );
          return saved.messages.some(
            (m) =>
              m.role === "assistant" &&
              m.parts?.some((p) => p.type === "text" && p.text.length > 0),
          );
        },
        { timeout: 30000 },
      )
      .toBeTruthy();
    await saveRead(
      "relay-stopped-saved",
      await api(
        `/api/chats/${new URL(stoppedURL).pathname.split("/").pop()}?workspace=${encodeURIComponent(renamed)}`,
      ),
    );
    await page.reload();
    await expect(log.locator(".chat-message-user")).toContainText("100-point");
    await expect(log.locator(".chat-message-assistant")).toBeVisible();
    await link("New chat").click();
    await page.waitForURL("**/home/new");
    await expect(textbox("Message Relay")).toHaveValue("");
    await capture("relay-header-new-chat-entry");
  });
  // This changes the primary workspace name used by other journeys. Run it last.
  if (focus.includes("rename")) {
    await test("rename-two-session-conflict", async () => {
      if (!secondPage) throw Error("Second session sign-in failed");
      const other = secondPage;
      const draft = `Reviewed ${runId}`;
      const competing = `Other session ${runId}`;
      await page.goto(`${state.url}/settings/workspaces`);
      await expect(page.locator(".workspace-select")).toContainText(renamed);
      await button("Rename").click();
      await textbox("Workspace name").fill(draft);
      await other.goto(`${state.url}/settings/workspaces`);
      await expect(other.locator(".workspace-select")).toContainText(renamed);
      await other.getByRole("button", { name: "Rename", exact: true }).click();
      await other
        .getByRole("textbox", { name: "Workspace name" })
        .fill(competing);
      const submitName = async (target, label, status) => {
        const save = target.getByRole("button", {
          name: "Save name",
          exact: true,
        });
        await expect(save).toBeEnabled();
        const [response] = await Promise.all([
          target.waitForResponse(
            (r) =>
              r.request().method() === "PATCH" &&
              r.url() === `${state.url}/api/identity/workspaces/${workspaceId}`,
          ),
          action(label, () => save.click(), target),
        ]);
        expect(response.status()).toBe(status);
      };
      await submitName(other, "Save a competing workspace name", 200);
      await expect(other.locator(".workspace-select")).toContainText(competing);
      await capture("rename-second-session-competing", other);
      await expect(textbox("Workspace name")).toHaveValue(draft);
      await submitName(page, "Submit the stale workspace name", 409);
      await expect(
        page.getByText(
          "The workspace changed. Reload its current name before reviewing your draft.",
          { exact: true },
        ),
      ).toBeVisible();
      await expect(button("Save name")).toBeDisabled();
      await button("Reload current workspace name").click();
      await expect(
        page.getByText(`Current saved name: ${competing}.`, { exact: false }),
      ).toBeVisible();
      await expect(textbox("Workspace name")).toHaveValue(draft);
      await capture("rename-before-review");
      await button("Use current version for this draft").click();
      await submitName(page, "Save the reviewed draft", 200);
      await expect(page.locator(".workspace-select")).toContainText(draft);
      await page.reload();
      await expect(page.locator(".workspace-select")).toContainText(draft);
      const saved = (await api("/api/identity/workspaces")).items.find(
        (w) => w.id === workspaceId,
      );
      expect(saved.name).toBe(draft);
      await other.reload();
      await expect(other.locator(".workspace-select")).toContainText(draft);
      await capture("rename-second-session-reviewed", other);
      await saveRead("rename-after-conflict", {
        workspaceId,
        name: saved.name,
      });
    });
  }
} catch (e) {
  if (page) await capture("authentication-failure").catch(() => {});
  results.push({
    id: "authentication-or-setup",
    status: "failed",
    error: e.message,
  });
  console.log(`FAIL setup: ${e.message.slice(0, 300)}`);
} finally {
  if (secondContext) await secondContext.close();
  if (context) await context.close();
  if (browser) await browser.close();
  await cleanupAuth();
  await saveRead("authenticated-result", {
    results,
    actions,
    externalBoundaries: {
      clerk:
        "real development instance; disposable fixture user; organization only when enabled",
      openai: state.live_relay ? "existing authorized key" : "omitted",
      producers: producer
        ? controlledInstagram
          ? "actual owner UI Instagram connection with controlled Meta consent/HTTP; synthetic paid Billing and genuine controlled generated parent, no free-Pilot generation claim"
          : "synthetic external account/Billing/ready-video baseline; see producer-fixtures.json"
        : "omitted",
      storage: producer
        ? "production R2 SDK serialization and private object claims with controlled PUT/HEAD/GET; isolated server and browser serve only owned fixture bytes; direct R2 network blocked"
        : "omitted",
      publishing: state.publishing_reschedule
        ? "isolated future schedule, rescheduling and cancellation enabled; no worker or live social dispatch"
        : "durable future job only; no worker or live social dispatch",
    },
    focus: process.env.VERIFY_FOCUS || "all",
    notRun: ["external media generation/publication"],
  });
  await saveRead("authenticated-network", network);
  await saveRead("authenticated-browser-errors", browserErrors);
  if (producerBrowserTransport)
    await saveRead(
      "controlled-r2-browser-transports",
      producerBrowserTransport.records,
    );
  if (producerBrowserTransport)
    await saveRead(
      "controlled-r2-browser-redirects",
      producerBrowserTransport.redirects,
    );
}
if (results.some((r) => r.status === "failed" || r.status === "blocked"))
  process.exitCode = 1;
