#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createFixtureOrganization } from "./clerk-fixture-organization.mjs";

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
// Each route can compile on first use in the isolated dev server. Keep the
// same visibility requirements and deadline as the browser actions.
const expect = playwrightExpect.configure({ timeout: 45_000 });
const clerkEnvKeys = [
  "NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY",
  "CLERK_SECRET_KEY",
  "NEXT_PUBLIC_CLERK_SIGN_IN_URL",
  "NEXT_PUBLIC_CLERK_SIGN_UP_URL",
  "NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL",
  "NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL",
];
const loadClerkEnv = `try { process.loadEnvFile(process.argv[1]); } catch (e) { if (e.code !== "ENOENT") throw e; } console.log(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([key]) => ${JSON.stringify(clerkEnvKeys)}.includes(key)))));`;
const configuredClerkEnv = JSON.parse(
  execFileSync(
    process.execPath,
    ["-e", loadClerkEnv, path.join(root, "apps/web/.env.local")],
    { encoding: "utf8" },
  ),
);
for (const [key, value] of Object.entries(configuredClerkEnv))
  process.env[key] = value;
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
const out = path.dirname(manifestPath),
  ownedPath = path.join(state.scratch, "clerk-fixtures.json");
const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY });
let owned = {};
async function persistOwned() {
  await writeFile(ownedPath, JSON.stringify(owned), { mode: 0o600 });
}
async function cleanupAuth() {
  try {
    owned = JSON.parse(await readFile(ownedPath, "utf8"));
  } catch (e) {
    if (e.code === "ENOENT") return;
    throw e;
  }
  const failures = [];
  if (owned.organizationId) {
    try {
      await clerk.organizations.deleteOrganization(owned.organizationId);
      delete owned.organizationId;
    } catch (e) {
      if (e.status === 404) delete owned.organizationId;
      else failures.push(`organization deletion failed: ${e.message}`);
    }
  }
  if (owned.userId) {
    try {
      await clerk.users.deleteUser(owned.userId);
      delete owned.userId;
    } catch (e) {
      if (e.status === 404) delete owned.userId;
      else failures.push(`test-user deletion failed: ${e.message}`);
    }
  }
  await persistOwned();
  if (failures.length) throw Error(failures.join("; "));
  const { rm } = await import("node:fs/promises");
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

const runId = randomUUID().slice(0, 8),
  events = [],
  results = [],
  network = [],
  errors = [];
let browser, context, page, secondSessionContext, secondSessionPage;
const finalizationErrors = [];
async function finalize(label, fn) {
  try {
    await fn();
  } catch (e) {
    finalizationErrors.push(`${label}: ${e.message}`);
  }
}
const primaryName = `Brand primary ${runId}`,
  secondaryName = `Brand empty ${runId}`;
async function capture(name, targetPage = page, expectedBrand) {
  await expect(targetPage.locator("button.workspace-select")).toContainText(
    /\S+/,
  );
  await expect(targetPage.locator("body")).not.toContainText(
    /Loading (?:workspaces|your workspace|your products|your brand profile)…/,
  );
  if (new URL(targetPage.url()).pathname === "/brand") {
    const brandName = targetPage
        .locator("button.brand-field")
        .filter({ has: targetPage.getByText("Name", { exact: true }) })
        .first(),
      pronunciationSection = targetPage.locator("section").filter({
        has: targetPage.getByRole("heading", {
          name: "How Guido says your names",
          exact: true,
        }),
      }),
      confirmButton = pronunciationSection.getByRole("button", {
        name: "Yes, that’s right",
        exact: true,
      });
    await expect(brandName).toBeVisible();
    await expect(pronunciationSection).toBeVisible();
    await expect(confirmButton).toBeVisible();
    if (expectedBrand) {
      await expect(brandName).toContainText(expectedBrand.name);
      await expect(
        pronunciationSection.getByText(
          expectedBrand.pronunciation || "No pronunciation saved.",
          { exact: true },
        ),
      ).toBeVisible();
      if (expectedBrand.confirmed) {
        await expect(
          pronunciationSection.getByText(
            "Confirmed for the currently available text and audio.",
            { exact: true },
          ),
        ).toBeVisible();
        await expect(confirmButton).toBeDisabled();
      } else {
        await expect(
          pronunciationSection.getByText(
            "Confirmed for the currently available text and audio.",
            { exact: true },
          ),
        ).toHaveCount(0);
        if (expectedBrand.pronunciation)
          await expect(confirmButton).toBeEnabled();
        else await expect(confirmButton).toBeDisabled();
      }
    }
    await pronunciationSection.screenshot({
      path: path.join(out, `${name}-pronunciation.png`),
    });
  }
  await targetPage.screenshot({
    path: path.join(out, `${name}.png`),
    fullPage: true,
  });
  await writeFile(
    path.join(out, `${name}.aria.txt`),
    await targetPage.locator("body").ariaSnapshot(),
  );
}
async function action(label, fn, targetPage = page) {
  events.push({
    label,
    phase: "before",
    path: new URL(targetPage.url()).pathname,
  });
  await fn();
  events.push({
    label,
    phase: "after",
    path: new URL(targetPage.url()).pathname,
  });
}
async function api(url, targetPage = page) {
  const r = await targetPage.evaluate(async (u) => {
    const x = await fetch(u, { cache: "no-store" });
    return { status: x.status, body: await x.json() };
  }, url);
  if (r.status !== 200)
    throw Error(`Read-only ${url}: HTTP ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data ?? r.body;
}
async function createWorkspace(name) {
  await page.goto(`${state.url}/settings/workspaces`);
  const workspaceResponse = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" &&
      new URL(r.url()).pathname === "/api/identity/workspaces",
  );
  await action(`create workspace ${name}`, async () => {
    await page
      .getByRole("button", { name: "New workspace", exact: true })
      .click();
    await page.getByRole("textbox", { name: "Name", exact: true }).fill(name);
    await page
      .getByRole("button", { name: "Create workspace", exact: true })
      .click();
    const response = await workspaceResponse;
    if (!response.ok())
      throw Error(`Workspace create returned HTTP ${response.status()}`);
    await expect(page.locator(".workspace-select")).toContainText(name);
  });
  const me = await api("/api/identity/me");
  if (!me.selectedWorkspaceId)
    throw Error("Created workspace was not selected");
  return me.selectedWorkspaceId;
}
async function test(id, fn) {
  try {
    await fn();
    await capture(id);
    results.push({ id, status: "passed" });
    console.log(`PASS ${id}`);
  } catch (e) {
    await capture(`${id}-failure`).catch(() => {});
    results.push({ id, status: "failed", error: e.message });
    console.log(`FAIL ${id}: ${e.message.slice(0, 240)}`);
  }
  await writeFile(
    path.join(out, "brand-result.json"),
    JSON.stringify({ results, events }, null, 2),
  );
}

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
  await persistOwned();
  const org = await createFixtureOrganization(clerk, {
    name: `Verification ${runId}`,
    createdBy: user.id,
  });
  if (org) {
    owned.organizationId = org.id;
    await persistOwned();
  }
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
  });
  context = await browser.newContext({
    viewport: { width: 1440, height: 1000 },
  });
  page = await context.newPage();
  page.setDefaultTimeout(45000);
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (
      u.origin === state.url &&
      /^\/api\/(?:brand|identity)\//.test(u.pathname)
    )
      network.push({
        method: r.request().method(),
        path: u.pathname,
        status: r.status(),
      });
  });
  await setupClerkTestingToken({ page });
  await page.goto(`${state.url}/sign-in`);
  await page.getByRole("textbox", { name: /email address/i }).fill(email);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("textbox", { name: /password/i }).fill(password);
  await page.getByRole("button", { name: /^(Continue|Sign in)$/i }).click();
  const otp = page.getByRole("textbox", {
    name: "Enter verification code",
    exact: true,
  });
  await expect
    .poll(
      async () =>
        !new URL(page.url()).pathname.startsWith("/sign-in") ||
        (await otp.isVisible().catch(() => false)) ||
        (org &&
          (await page
            .getByText(org.name, { exact: true })
            .isVisible()
            .catch(() => false))),
      { timeout: 45_000 },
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
        (org &&
          (await page
            .getByText(org.name, { exact: true })
            .isVisible()
            .catch(() => false))),
      { timeout: 45_000 },
    )
    .toBeTruthy();
  if (org && new URL(page.url()).pathname.startsWith("/sign-in"))
    await page.getByText(org.name, { exact: true }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/sign-in"));

  let primaryId, secondaryId, profilePath;
  await test("brand-core", async () => {
    primaryId = await createWorkspace(primaryName);
    profilePath = `/api/brand/${primaryId}/profile`;
    await page.goto(`${state.url}/brand`);
    const nameField = page.getByRole("button", { name: /Name\s+Add name/u });
    await expect(nameField).toBeVisible();
    const empty = await api(profilePath);
    if (empty.revision !== 0 || empty.fields.name !== undefined)
      throw Error("New workspace Brand profile was not empty");
    await capture("brand-empty-profile");
    await action("open Name and cancel draft", async () => {
      await nameField.click();
      const d = page.getByRole("dialog");
      await d
        .getByRole("textbox", { name: "Name", exact: true })
        .fill("Canceled draft");
      await d.getByRole("button", { name: "Cancel", exact: true }).click();
    });
    const canceled = await api(profilePath);
    if (canceled.revision !== 0 || canceled.fields.name !== undefined)
      throw Error("Cancel changed saved Brand state");
    await capture("brand-cancel-no-write");
    const savedName = `Saved Brand ${runId}`;
    await action("save Name", async () => {
      await page.getByRole("button", { name: /Name\s+Add name/u }).click();
      const d = page.getByRole("dialog");
      await d
        .getByRole("textbox", { name: "Name", exact: true })
        .fill(savedName);
      await d.getByRole("button", { name: "Save", exact: true }).click();
    });
    await expect(
      page.getByText("Brand details saved.", { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page
        .locator("button.brand-field")
        .filter({ has: page.getByText(savedName, { exact: true }) }),
    ).toBeVisible();
    await capture("brand-profile-saved-reloaded");
    const pronunciationSection = page.locator("section").filter({
      has: page.getByRole("heading", {
        name: "How Guido says your names",
        exact: true,
      }),
    });
    const pronunciation = `zee-ya ${runId}`;
    const savePronunciationResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        new URL(r.url()).pathname.endsWith("/pronunciation"),
    );
    await action("save pronunciation text", async () => {
      await pronunciationSection
        .getByRole("button", { name: "Edit", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "Pronunciation" });
      await dialog
        .getByRole("textbox", { name: "Pronunciation", exact: true })
        .fill(pronunciation);
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      const response = await savePronunciationResponse;
      if (!response.ok())
        throw Error(`Pronunciation save returned HTTP ${response.status()}`);
    });
    await expect(
      page.getByText("Brand details saved.", { exact: true }),
    ).toBeVisible();
    await page.reload();
    let pronunciationState = await api(profilePath);
    if (
      pronunciationState.pronunciation?.text?.value !== pronunciation ||
      pronunciationState.pronunciation?.confirmedFingerprint !== null ||
      pronunciationState.pronunciation?.confirmedAt !== null
    )
      throw Error("Pronunciation text did not persist as unconfirmed");
    await capture("brand-pronunciation-text-saved-reloaded", page, {
      name: savedName,
      pronunciation,
      confirmed: false,
    });

    const confirmPronunciationResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname.endsWith("/pronunciation"),
    );
    await action("confirm pronunciation text", async () => {
      await page
        .getByRole("button", { name: "Yes, that’s right", exact: true })
        .click();
      const response = await confirmPronunciationResponse;
      if (!response.ok())
        throw Error(
          `Pronunciation confirmation returned HTTP ${response.status()}`,
        );
    });
    await expect(
      pronunciationSection.getByText(
        "Confirmed for the currently available text and audio.",
        { exact: true },
      ),
    ).toBeVisible();
    await page.reload();
    pronunciationState = await api(profilePath);
    if (
      pronunciationState.pronunciation?.confirmedFingerprint === null ||
      !pronunciationState.pronunciation?.confirmedAt
    )
      throw Error("Pronunciation confirmation did not persist after reload");
    await expect(
      page.getByText("Confirmed for the currently available text and audio.", {
        exact: true,
      }),
    ).toBeVisible();
    await capture("brand-pronunciation-confirmed-reloaded", page, {
      name: savedName,
      pronunciation,
      confirmed: true,
    });

    const revisedPronunciation = `zee-yah ${runId}`;
    const revisePronunciationResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        new URL(r.url()).pathname.endsWith("/pronunciation"),
    );
    await action("edit confirmed pronunciation text", async () => {
      await pronunciationSection
        .getByRole("button", { name: "Edit", exact: true })
        .click();
      const dialog = page.getByRole("dialog", { name: "Pronunciation" });
      await dialog
        .getByRole("textbox", { name: "Pronunciation", exact: true })
        .fill(revisedPronunciation);
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      const response = await revisePronunciationResponse;
      if (!response.ok())
        throw Error(`Pronunciation edit returned HTTP ${response.status()}`);
    });
    await page.reload();
    pronunciationState = await api(profilePath);
    if (
      pronunciationState.pronunciation?.text?.value !== revisedPronunciation ||
      pronunciationState.pronunciation?.confirmedFingerprint !== null ||
      pronunciationState.pronunciation?.confirmedAt !== null
    )
      throw Error("Editing pronunciation did not invalidate confirmation");
    await expect(
      page.getByText("Confirmed for the currently available text and audio.", {
        exact: true,
      }),
    ).toHaveCount(0);
    await capture("brand-pronunciation-edit-invalidated", page, {
      name: savedName,
      pronunciation: revisedPronunciation,
      confirmed: false,
    });

    const reconfirmPronunciationResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname.endsWith("/pronunciation"),
    );
    await action("reconfirm revised pronunciation", async () => {
      await page
        .getByRole("button", { name: "Yes, that’s right", exact: true })
        .click();
      const response = await reconfirmPronunciationResponse;
      if (!response.ok())
        throw Error(
          `Pronunciation reconfirmation returned HTTP ${response.status()}`,
        );
    });
    await expect(
      page.getByText("Confirmed for the currently available text and audio.", {
        exact: true,
      }),
    ).toBeVisible();
    const renameBrandResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "PATCH" &&
        new URL(r.url()).pathname.endsWith("/profile"),
    );
    await action(
      "change Brand name after pronunciation confirmation",
      async () => {
        await page
          .locator("button.brand-field")
          .filter({ has: page.getByText(savedName, { exact: true }) })
          .click();
        const dialog = page.getByRole("dialog", { name: "Name" });
        await dialog
          .getByRole("textbox", { name: "Name", exact: true })
          .fill(`Renamed Brand ${runId}`);
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        const response = await renameBrandResponse;
        if (!response.ok())
          throw Error(`Brand name save returned HTTP ${response.status()}`);
      },
    );
    await page.reload();
    pronunciationState = await api(profilePath);
    if (
      pronunciationState.fields.name?.value !== `Renamed Brand ${runId}` ||
      pronunciationState.pronunciation?.text?.value !== revisedPronunciation ||
      pronunciationState.pronunciation?.confirmedFingerprint !== null ||
      pronunciationState.pronunciation?.confirmedAt !== null
    )
      throw Error(
        "Changing Brand name did not invalidate pronunciation confirmation",
      );
    await capture("brand-name-edit-invalidated-pronunciation", page, {
      name: `Renamed Brand ${runId}`,
      pronunciation: revisedPronunciation,
      confirmed: false,
    });

    const restoreBrandNameResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "PATCH" &&
        new URL(r.url()).pathname.endsWith("/profile"),
    );
    await action("restore Brand name", async () => {
      await page
        .locator("button.brand-field")
        .filter({
          has: page.getByText(`Renamed Brand ${runId}`, { exact: true }),
        })
        .click();
      const dialog = page.getByRole("dialog", { name: "Name" });
      await dialog
        .getByRole("textbox", { name: "Name", exact: true })
        .fill(savedName);
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      const response = await restoreBrandNameResponse;
      if (!response.ok())
        throw Error(`Brand name restore returned HTTP ${response.status()}`);
    });
    await page.reload();
    pronunciationState = await api(profilePath);
    if (
      pronunciationState.fields.name?.value !== savedName ||
      pronunciationState.pronunciation?.confirmedFingerprint !== null ||
      pronunciationState.pronunciation?.confirmedAt !== null
    )
      throw Error(
        "Restoring Brand name unexpectedly restored pronunciation confirmation",
      );
    await capture("brand-name-restored-pronunciation-unconfirmed", page, {
      name: savedName,
      pronunciation: revisedPronunciation,
      confirmed: false,
    });

    const serviceText = `Service text ${runId}`;
    await page.goto(`${state.url}/brand/products`);
    await page.getByRole("button", { name: "A service", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Describe your service", exact: true })
      .fill(serviceText);
    await action("save service description", () =>
      page
        .getByRole("button", { name: "Save service details", exact: true })
        .click(),
    );
    await expect(
      page.getByText("Service description saved.", { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("textbox", { name: "Describe your service", exact: true }),
    ).toHaveValue(serviceText);
    await capture("brand-service-saved-reloaded");
    await page.goto(`${state.url}/brand`);
    const doRules = page.locator(".rules").first(),
      firstRule = `Keep wording plain ${runId}`,
      secondRule = `Use short sentences ${runId}`;
    for (const rule of [firstRule, secondRule]) {
      await action(`add voice rule ${rule}`, async () => {
        await doRules
          .getByRole("textbox", { name: "Add a do rule", exact: true })
          .fill(rule);
        await doRules.getByRole("button", { name: "Add", exact: true }).click();
        await expect(doRules.getByText(rule, { exact: true })).toBeVisible();
      });
    }
    await expect(doRules.locator(".info-row > span")).toHaveText([
      firstRule,
      secondRule,
    ]);
    await page.reload();
    const rules = await api(profilePath);
    if (
      rules.rules
        .filter((x) => x.kind === "do")
        .sort((a, b) => a.ordinal - b.ordinal)
        .map((x) => x.text)
        .join("|") !== `${firstRule}|${secondRule}`
    )
      throw Error("Ordered voice rules did not persist");
    const deleteRuleResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "DELETE" &&
        new URL(r.url()).pathname.endsWith(
          `/rules/${rules.rules.find((x) => x.text === firstRule)?.id}`,
        ),
    );
    await action(`remove voice rule ${firstRule}`, () =>
      page
        .locator(".rules")
        .first()
        .getByRole("button", { name: `Remove Do: ${firstRule}`, exact: true })
        .click(),
    );
    const deletedRule = await deleteRuleResponse;
    if (!deletedRule.ok())
      throw Error(`Voice-rule delete returned HTTP ${deletedRule.status()}`);
    await expect(page.getByText(firstRule, { exact: true })).toHaveCount(0);
    const afterRuleDelete = await api(profilePath);
    if (
      afterRuleDelete.rules
        .filter((x) => x.kind === "do")
        .map((x) => x.text)
        .join("|") !== secondRule
    )
      throw Error(
        "Voice-rule delete did not persist through the read-only profile API",
      );
    await page.reload();
    await expect(
      page.locator(".rules").first().locator(".info-row > span"),
    ).toHaveText([secondRule]);
    await capture("brand-rules-saved-reordered-and-removed");
    const promotion = page.locator("section").filter({
        has: page.getByRole("heading", {
          name: "Current promotion",
          exact: true,
        }),
      }),
      offer = `Exact launch wording ${runId}`;
    await promotion
      .getByRole("textbox", { name: "Your current offer", exact: true })
      .fill(offer);
    await promotion
      .getByLabel("Last day, optional", { exact: true })
      .fill("2000-01-01");
    const savePromotionResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "PUT" &&
        new URL(r.url()).pathname.endsWith("/promotion"),
    );
    await action("save expired promotion", () =>
      promotion
        .getByRole("button", { name: "Save offer", exact: true })
        .click(),
    );
    const savedPromotionResponse = await savePromotionResponse;
    if (!savedPromotionResponse.ok())
      throw Error(
        `Promotion save returned HTTP ${savedPromotionResponse.status()}`,
      );
    await expect(
      promotion.locator("p").filter({ hasText: offer }),
    ).toContainText("Expired");
    await page.reload();
    await expect(
      page
        .locator("section")
        .filter({
          has: page.getByRole("heading", {
            name: "Current promotion",
            exact: true,
          }),
        })
        .locator("p")
        .filter({ hasText: offer }),
    ).toContainText("Expired");
    const savedOffer = await api(profilePath);
    if (
      savedOffer.promotion?.text !== offer ||
      savedOffer.promotion?.lastDay !== "2000-01-01"
    )
      throw Error("Promotion text/date did not persist");
    await capture("brand-expired-promotion-saved-reloaded");
    const clearPromotionResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "DELETE" &&
        new URL(r.url()).pathname.endsWith("/promotion"),
    );
    await action("clear promotion", () =>
      promotion.getByRole("button", { name: "No offer", exact: true }).click(),
    );
    const clearedPromotion = await clearPromotionResponse;
    if (!clearedPromotion.ok())
      throw Error(`Promotion clear returned HTTP ${clearedPromotion.status()}`);
    if ((await api(profilePath)).promotion !== null)
      throw Error(
        "Promotion clear did not persist through the read-only profile API",
      );
    await page.reload();
    await expect(
      page.getByText("No promotion saved.", { exact: true }),
    ).toBeVisible();
    await capture("brand-promotion-cleared");
    await page.goto(`${state.url}/brand/products`);
    const sellingModeSave = page.waitForResponse(
      (r) =>
        r.request().method() === "PATCH" &&
        new URL(r.url()).pathname.endsWith("/profile"),
    );
    await action("switch selling mode to Products", () =>
      page.getByRole("button", { name: "Products", exact: true }).click(),
    );
    const productsModeResponse = await sellingModeSave;
    if (!productsModeResponse.ok())
      throw Error(
        `Products mode save returned HTTP ${productsModeResponse.status()}`,
      );
    await expect(
      page.getByText("Selling mode saved.", { exact: true }),
    ).toBeVisible();
    if ((await api(profilePath)).sellingMode !== "products")
      throw Error("Products mode did not persist");
    const productName = `Text product ${runId}`;
    await page
      .getByRole("button", { name: "Add product", exact: true })
      .click();
    const d = page.getByRole("dialog");
    await d
      .getByRole("textbox", { name: "Product name", exact: true })
      .fill(productName);
    await d
      .getByRole("textbox", { name: "Description", exact: true })
      .fill(`Description ${runId}`);
    await d
      .getByRole("textbox", { name: "Display price", exact: true })
      .fill("From $12");
    const saveProductResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "POST" &&
        new URL(r.url()).pathname.endsWith("/products"),
    );
    await action("save text product", () =>
      d.getByRole("button", { name: "Save product", exact: true }).click(),
    );
    const savedProductResponse = await saveProductResponse;
    if (!savedProductResponse.ok())
      throw Error(
        `Text product save returned HTTP ${savedProductResponse.status()}`,
      );
    await expect(
      page.getByText("Product saved.", { exact: true }),
    ).toBeVisible();
    await page.reload();
    const productRow = page
      .locator(".info-row")
      .filter({ has: page.getByText(productName, { exact: true }) });
    await expect(
      page.getByRole("heading", { name: "Products", exact: true }),
    ).toBeVisible();
    await expect(productRow).toBeVisible();
    const productData = await api(`/api/brand/${primaryId}/products`),
      product = productData.find((x) => x.name === productName);
    if (!product)
      throw Error("Text-only product missing after reload/API read");
    await capture("brand-text-product-saved-reloaded");
    const row = page
      .locator(".info-row")
      .filter({ has: page.getByText(productName, { exact: true }) });
    const archiveProductResponse = page.waitForResponse(
      (r) =>
        r.request().method() === "DELETE" &&
        new URL(r.url()).pathname.endsWith(`/products/${product.id}`),
    );
    await action(`archive text product ${productName}`, () =>
      row.getByRole("button", { name: "Remove", exact: true }).click(),
    );
    const archivedProductResponse = await archiveProductResponse;
    if (!archivedProductResponse.ok())
      throw Error(
        `Product archive returned HTTP ${archivedProductResponse.status()}`,
      );
    await expect(
      page.getByText("Product removed from active products.", { exact: true }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole("heading", { name: "Products", exact: true }),
    ).toBeVisible();
    await expect(page.getByText(productName, { exact: true })).toHaveCount(0);
    if (
      (await api(`/api/brand/${primaryId}/products`)).some(
        (x) => x.name === productName,
      )
    )
      throw Error("Archived product remains active");
    await capture("brand-text-product-archived");
    secondaryId = await createWorkspace(secondaryName);
    const secondary = await api(`/api/brand/${secondaryId}/profile`);
    if (secondary.revision !== 0 || secondary.fields.name !== undefined)
      throw Error("Second workspace inherited Brand data");
    await page.goto(`${state.url}/brand/products`);
    await expect(
      page.getByRole("heading", { name: "Products", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("No products on file yet.", { exact: true }),
    ).toBeVisible();
    await capture("brand-secondary-workspace-empty");
    await action(`switch back to workspace ${primaryName}`, async () => {
      await page.locator("button.workspace-select").click();
      await page
        .getByRole("button", { name: primaryName, exact: true })
        .click();
      await expect(
        page.getByText(`Switched to ${primaryName}`, { exact: true }),
      ).toBeVisible();
    });
    await page.goto(`${state.url}/brand/products`);
    await expect(
      page.getByRole("heading", { name: "Products", exact: true }),
    ).toBeVisible();
    await expect(page.locator("button.workspace-select")).toContainText(
      primaryName,
    );
    await expect(
      page.getByRole("button", { name: "A service", exact: true }),
    ).toBeVisible();
    await page.getByRole("button", { name: "A service", exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: "Describe your service", exact: true }),
    ).toHaveValue(serviceText);
    await capture("brand-primary-workspace-restored");
    await writeFile(
      path.join(out, "brand-persisted-read.json"),
      JSON.stringify(
        {
          primaryId,
          secondaryId,
          profile: await api(profilePath),
          primaryProducts: await api(`/api/brand/${primaryId}/products`),
          secondaryProfile: secondary,
        },
        null,
        2,
      ),
    );
  });

  if (!primaryId || !profilePath) {
    results.push({
      id: "brand-second-session",
      status: "blocked",
      error: "Primary workspace setup did not complete.",
    });
  } else {
    await test("brand-second-session", async () => {
      secondSessionContext = await browser.newContext({
        viewport: { width: 1440, height: 1000 },
      });
      secondSessionPage = await secondSessionContext.newPage();
      secondSessionPage.setDefaultTimeout(45000);
      secondSessionPage.on("pageerror", (e) => errors.push(e.message));
      secondSessionPage.on("response", (r) => {
        const u = new URL(r.url());
        if (
          u.origin === state.url &&
          /^\/api\/(?:brand|identity)\//.test(u.pathname)
        )
          network.push({
            method: r.request().method(),
            path: u.pathname,
            status: r.status(),
            session: "second",
          });
      });
      await setupClerkTestingToken({ page: secondSessionPage });
      await action(
        "sign in again through a second browser context",
        async () => {
          await secondSessionPage.goto(`${state.url}/sign-in`);
          await secondSessionPage
            .getByRole("textbox", { name: /email address/i })
            .fill(email);
          await secondSessionPage
            .getByRole("button", { name: "Continue", exact: true })
            .click();
          await secondSessionPage
            .getByRole("textbox", { name: /password/i })
            .fill(password);
          await secondSessionPage
            .getByRole("button", { name: /^(Continue|Sign in)$/i })
            .click();
          const secondOtp = secondSessionPage.getByRole("textbox", {
            name: "Enter verification code",
            exact: true,
          });
          await expect
            .poll(
              async () =>
                !new URL(secondSessionPage.url()).pathname.startsWith(
                  "/sign-in",
                ) ||
                (await secondOtp.isVisible().catch(() => false)) ||
                (org &&
                  (await secondSessionPage
                    .getByText(org.name, { exact: true })
                    .isVisible()
                    .catch(() => false))),
              { timeout: 45_000 },
            )
            .toBeTruthy();
          if (await secondOtp.isVisible().catch(() => false)) {
            await secondSessionPage.waitForFunction(() => {
              const verification =
                globalThis.Clerk?.client?.signIn?.secondFactorVerification;
              return (
                verification?.strategy === "email_code" &&
                verification.status === "unverified" &&
                verification.error === null
              );
            });
            await secondOtp.fill("424242");
          }
          await expect
            .poll(
              async () =>
                !new URL(secondSessionPage.url()).pathname.startsWith(
                  "/sign-in",
                ) ||
                (org &&
                  (await secondSessionPage
                    .getByText(org.name, { exact: true })
                    .isVisible()
                    .catch(() => false))),
              { timeout: 45_000 },
            )
            .toBeTruthy();
          if (
            org &&
            new URL(secondSessionPage.url()).pathname.startsWith("/sign-in")
          )
            await secondSessionPage
              .getByText(org.name, { exact: true })
              .click();
          await secondSessionPage.waitForURL(
            (u) => !u.pathname.startsWith("/sign-in"),
          );
        },
        secondSessionPage,
      );
      await secondSessionPage.goto(`${state.url}/brand`);
      await expect(
        secondSessionPage.locator("button.workspace-select"),
      ).toContainText(primaryName);
      const secondSessionProfile = await api(profilePath, secondSessionPage);
      if (
        secondSessionProfile.fields.name?.value !== `Saved Brand ${runId}` ||
        secondSessionProfile.pronunciation?.text?.value !==
          `zee-yah ${runId}` ||
        secondSessionProfile.pronunciation?.confirmedFingerprint !== null ||
        secondSessionProfile.pronunciation?.confirmedAt !== null
      )
        throw Error(
          "A fresh authorized session did not read the saved unconfirmed Brand pronunciation state",
        );
      await expect(
        secondSessionPage.getByText(
          "Confirmed for the currently available text and audio.",
          { exact: true },
        ),
      ).toHaveCount(0);
      await expect(
        secondSessionPage.getByRole("button", {
          name: "Yes, that’s right",
          exact: true,
        }),
      ).toBeEnabled();
      await capture(
        "brand-second-session-pronunciation-unconfirmed",
        secondSessionPage,
        {
          name: `Saved Brand ${runId}`,
          pronunciation: `zee-yah ${runId}`,
          confirmed: false,
        },
      );
      await writeFile(
        path.join(out, "brand-second-session-read.json"),
        JSON.stringify(
          {
            workspaceId: primaryId,
            profile: secondSessionProfile,
            authorizedSession:
              "fresh Clerk sign-in for the same disposable test user",
          },
          null,
          2,
        ),
      );
    });
  }

  if (process.env.VERIFY_BRAND_FIELDS === "1") {
    await test("brand-field-controls", async () => {
      if (
        !primaryId ||
        !profilePath ||
        !secondSessionPage ||
        !results.some(
          (r) => r.id === "brand-second-session" && r.status === "passed",
        )
      )
        throw Error("A verified second Brand session is required");
      const active = secondSessionPage;
      await active.bringToFront();
      const { verifyBrandFields } = await import("./brand-fields.mjs");
      await verifyBrandFields({
        page: active,
        expect,
        api: (url) => api(url, active),
        action: (label, fn, target = active) => action(label, fn, target),
        capture: (name) => capture(name, active),
        profilePath,
        runId,
        out,
      });
    });
  }
  if (state.brand_refresh?.enabled) {
    await test("brand-website-refresh", async () => {
      await page.goto(`${state.url}/brand`);
      await capture("brand-refresh-before", page);
      const manualDescription = `Manual service detail ${runId}`;
      const whatYouDo = page
        .locator("button.brand-field")
        .filter({ has: page.getByText("What you do", { exact: true }) })
        .first();
      await action(
        "save manual What you do before website refresh",
        async () => {
          await whatYouDo.click();
          const dialog = page.getByRole("dialog", { name: "What you do" });
          await dialog
            .getByRole("textbox", { name: "What you do", exact: true })
            .fill(manualDescription);
          const response = page.waitForResponse(
            (r) =>
              r.request().method() === "PATCH" &&
              new URL(r.url()).pathname.endsWith("/profile"),
          );
          await dialog
            .getByRole("button", { name: "Save", exact: true })
            .click();
          const saved = await response;
          if (!saved.ok())
            throw Error(`Manual field save returned HTTP ${saved.status()}`);
        },
      );

      const website = "https://example.com";
      await action("save public website for extraction", async () => {
        await page
          .getByRole("button", { name: "Edit website", exact: true })
          .click();
        const dialog = page.getByRole("dialog", { name: "Website" });
        await dialog
          .getByRole("textbox", { name: "Website", exact: true })
          .fill(website);
        const response = page.waitForResponse(
          (r) =>
            r.request().method() === "PATCH" &&
            new URL(r.url()).pathname.endsWith("/profile"),
        );
        await dialog.getByRole("button", { name: "Save", exact: true }).click();
        const saved = await response;
        if (!saved.ok())
          throw Error(`Website save returned HTTP ${saved.status()}`);
      });

      const before = await api(profilePath);
      if (
        before.website?.value !== "https://example.com/" ||
        before.fields.whatYouDo?.value !== manualDescription
      )
        throw Error("Website or manual field did not persist before refresh");
      const enqueueResponse = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === `/api/brand/${primaryId}/refresh`,
      );
      await action("enqueue refresh from the Brand UI", () =>
        page
          .getByRole("button", { name: "Refresh brand profile", exact: true })
          .click(),
      );
      const queued = await enqueueResponse;
      if (queued.status() !== 202)
        throw Error(`Refresh enqueue returned HTTP ${queued.status()}`);
      const queuedBody = await queued.json();
      const jobId = queuedBody?.data?.jobId;
      if (typeof jobId !== "string")
        throw Error("Refresh enqueue did not return a job ID");
      await expect(
        page.getByText("Review the sourced suggestions below.", {
          exact: true,
        }),
      ).toBeVisible({ timeout: 90_000 });
      const refreshPath = `/api/brand/${primaryId}/refresh/${jobId}`;
      const completedJob = await api(refreshPath);
      if (
        completedJob.status !== "succeeded" ||
        !completedJob.suggestions.some(
          (suggestion) =>
            suggestion.field === "name" &&
            suggestion.value === "Example Domain" &&
            suggestion.sourceUrl === "https://example.com/",
        )
      )
        throw Error(
          "Real public extractor result did not match the reviewed UI suggestion",
        );
      await page.screenshot({
        path: path.join(out, "brand-refresh-suggestions.png"),
        fullPage: true,
      });
      await writeFile(
        path.join(out, "brand-refresh-suggestions.aria.txt"),
        await page.locator("body").ariaSnapshot(),
      );

      const suggestions = page.locator(
        "section[aria-label='Website refresh status'] label",
      );
      const nameSuggestion = suggestions.filter({
        has: page.getByText("Brand name", { exact: true }),
      });
      const nameCheckbox = nameSuggestion.getByRole("checkbox");
      await action("select only the sourced Brand name suggestion", () =>
        nameCheckbox.check(),
      );
      await expect(nameCheckbox).toBeChecked();

      const concurrentDescription = `Concurrent service detail ${runId}`;
      await action(
        "edit What you do in the second signed-in browser session",
        async () => {
          await secondSessionPage.goto(`${state.url}/brand`);
          const concurrentField = secondSessionPage
            .locator("button.brand-field")
            .filter({
              has: secondSessionPage.getByText("What you do", {
                exact: true,
              }),
            })
            .first();
          await expect(concurrentField).toBeVisible();
          await concurrentField.click();
          const dialog = secondSessionPage.getByRole("dialog", {
            name: "What you do",
          });
          await dialog
            .getByRole("textbox", { name: "What you do", exact: true })
            .fill(concurrentDescription);
          const response = secondSessionPage.waitForResponse(
            (r) =>
              r.request().method() === "PATCH" &&
              new URL(r.url()).pathname.endsWith("/profile"),
          );
          await dialog
            .getByRole("button", { name: "Save", exact: true })
            .click();
          const saved = await response;
          if (!saved.ok())
            throw Error(
              `Second-session What you do save returned HTTP ${saved.status()}`,
            );
        },
        secondSessionPage,
      );

      let staleApplyStatus;
      const refreshStatusSection = page.locator(
        "section[aria-label='Website refresh status']",
      );
      if ((await refreshStatusSection.count()) === 0) {
        staleApplyStatus = "review-discarded";
        await expect(page.locator("button.workspace-select")).toContainText(
          primaryName,
        );
        await expect(
          page.locator("button.brand-field").filter({
            has: page.getByText(`Saved Brand ${runId}`, { exact: true }),
          }),
        ).toBeVisible();
        await expect(
          page.getByText("zee-yah " + runId, { exact: true }),
        ).toBeVisible();
        await expect(
          page.getByText("https://example.com/", { exact: true }),
        ).toBeVisible();
        await expect(refreshStatusSection).toHaveCount(0);
        await expect(
          page.getByRole("button", { name: "Apply selected", exact: true }),
        ).toHaveCount(0);
        await expect(
          page.getByRole("button", {
            name: "Refresh brand profile",
            exact: true,
          }),
        ).toBeVisible();
        await capture("brand-refresh-stale-review-discarded", page, {
          name: `Saved Brand ${runId}`,
          pronunciation: `zee-yah ${runId}`,
          confirmed: false,
        });
      } else {
        if (!(await nameCheckbox.isChecked()))
          await action(
            "select Brand name again after the concurrent edit",
            () => nameCheckbox.check(),
          );
        await expect(nameCheckbox).toBeChecked();
        const staleApplyButton = page.getByRole("button", {
          name: "Apply selected",
          exact: true,
        });
        await expect(staleApplyButton).toBeVisible();
        staleApplyStatus = "ui-guarded";
        if (await staleApplyButton.isDisabled()) {
          await expect(staleApplyButton).toBeDisabled();
          await staleApplyButton.screenshot({
            path: path.join(out, "brand-refresh-stale-conflict-guard.png"),
          });
          await action("observe stale suggestion blocked by the UI", async () =>
            expect(staleApplyButton).toBeDisabled(),
          );
        } else {
          const applyResponse = page.waitForResponse(
            (r) =>
              r.request().method() === "POST" &&
              new URL(r.url()).pathname === refreshPath,
          );
          await action(
            "apply stale website suggestion from the original session",
            () => staleApplyButton.click(),
          );
          const conflicted = await applyResponse;
          staleApplyStatus = conflicted.status();
          if (conflicted.status() !== 409)
            throw Error(
              `Stale website suggestion should return HTTP 409, received HTTP ${conflicted.status()}`,
            );
          await expect(
            page.getByText(
              "Brand knowledge or saved website changed. Refresh again before applying.",
              { exact: true },
            ),
          ).toBeVisible();
          const staleAlert = page.getByRole("alert").filter({
            hasText:
              "Brand knowledge or saved website changed. Refresh again before applying.",
          });
          await staleAlert.screenshot({
            path: path.join(out, "brand-refresh-stale-conflict-alert.png"),
          });
        }
      }
      const afterConflict = await api(profilePath);
      const staleJobAfterConflict = await api(refreshPath);
      if (
        afterConflict.revision <= before.revision ||
        afterConflict.fields.name?.value !== `Saved Brand ${runId}` ||
        afterConflict.website?.value !== "https://example.com/" ||
        afterConflict.fields.whatYouDo?.value !== concurrentDescription ||
        afterConflict.pronunciation?.text?.value !==
          before.pronunciation?.text?.value ||
        staleJobAfterConflict.status !== "succeeded"
      )
        throw Error(
          "Stale refresh handling overwrote the concurrent edit or changed its review job",
        );
      if (staleApplyStatus !== "review-discarded")
        await capture("brand-refresh-stale-conflict", page);
      await writeFile(
        path.join(out, "brand-refresh-stale-conflict-read.json"),
        JSON.stringify(
          {
            workspaceId: primaryId,
            staleApplyStatus,
            staleJob: staleJobAfterConflict,
            currentProfile: afterConflict,
            concurrentEdit: concurrentDescription,
            staleReviewUIOutcome: staleApplyStatus,
            mutationPath:
              staleApplyStatus === "review-discarded"
                ? "What you do edited through the second signed-in UI session; the original UI discarded the stale refresh review before an Apply control was available. No stale Apply request was sent."
                : staleApplyStatus === "ui-guarded"
                  ? "What you do edited through the second signed-in UI session; the selected stale suggestion remained visible but its Apply control was disabled. No stale Apply request was sent."
                  : staleApplyStatus === 409
                    ? "What you do edited through the second signed-in UI session; the original UI sent the stale Apply request and received HTTP 409."
                    : "What you do edited through the second signed-in UI session; stale Apply outcome recorded above.",
          },
          null,
          2,
        ),
      );

      await page.reload();
      await expect(
        page.locator("button.brand-field").filter({
          has: page.getByText(concurrentDescription, { exact: true }),
        }),
      ).toBeVisible();
      const freshProfile = await api(profilePath);
      if (freshProfile.fields.whatYouDo?.value !== concurrentDescription)
        throw Error("Reload did not show the concurrent What you do edit");

      const queueRefreshFromCurrentProfile = async () => {
        const currentQueueResponse = page.waitForResponse(
          (r) =>
            r.request().method() === "POST" &&
            new URL(r.url()).pathname === `/api/brand/${primaryId}/refresh`,
        );
        await action("enqueue a fresh refresh from the reloaded profile", () =>
          page
            .getByRole("button", {
              name: "Refresh brand profile",
              exact: true,
            })
            .click(),
        );
        return currentQueueResponse;
      };
      let currentQueueResponse = await queueRefreshFromCurrentProfile();
      let currentQueued = await currentQueueResponse;
      if (currentQueued.status() === 429) {
        await expect(
          page.getByText("Refresh is temporarily limited for this workspace.", {
            exact: true,
          }),
        ).toBeVisible();
        await expect(
          page.getByRole("button", {
            name: "Refresh brand profile",
            exact: true,
          }),
        ).toBeEnabled({ timeout: 90_000 });
        currentQueueResponse = await queueRefreshFromCurrentProfile();
        currentQueued = await currentQueueResponse;
      }
      if (currentQueued.status() !== 202)
        throw Error(
          `Fresh refresh enqueue returned HTTP ${currentQueued.status()}`,
        );
      const freshQueuedBody = await currentQueued.json();
      const freshJobId = freshQueuedBody?.data?.jobId;
      if (typeof freshJobId !== "string")
        throw Error("Fresh refresh enqueue did not return a job ID");
      await expect(
        page.getByText("Review the sourced suggestions below.", {
          exact: true,
        }),
      ).toBeVisible({ timeout: 90_000 });
      const freshRefreshPath = `/api/brand/${primaryId}/refresh/${freshJobId}`;
      const freshCompletedJob = await api(freshRefreshPath);
      if (
        freshCompletedJob.status !== "succeeded" ||
        !freshCompletedJob.suggestions.some(
          (suggestion) =>
            suggestion.field === "name" &&
            suggestion.value === "Example Domain" &&
            suggestion.sourceUrl === "https://example.com/",
        )
      )
        throw Error("Fresh refresh did not return the expected sourced name");
      await page.screenshot({
        path: path.join(out, "brand-refresh-retried-suggestions.png"),
        fullPage: true,
      });
      await writeFile(
        path.join(out, "brand-refresh-retried-suggestions.aria.txt"),
        await page.locator("body").ariaSnapshot(),
      );
      const freshSuggestions = page.locator(
        "section[aria-label='Website refresh status'] label",
      );
      const freshNameSuggestion = freshSuggestions.filter({
        has: page.getByText("Brand name", { exact: true }),
      });
      const freshNameCheckbox = freshNameSuggestion.getByRole("checkbox");
      await action("select the fresh Brand name suggestion", () =>
        freshNameCheckbox.check(),
      );
      await expect(freshNameCheckbox).toBeChecked();
      const freshApplyResponse = page.waitForResponse(
        (r) =>
          r.request().method() === "POST" &&
          new URL(r.url()).pathname === freshRefreshPath,
      );
      await action("apply fresh website suggestion", () =>
        page
          .getByRole("button", { name: "Apply selected", exact: true })
          .click(),
      );
      const freshApplied = await freshApplyResponse;
      if (!freshApplied.ok())
        throw Error(
          `Fresh refresh apply returned HTTP ${freshApplied.status()}`,
        );
      await expect(
        page.getByText("Selected website suggestions applied.", {
          exact: true,
        }),
      ).toBeVisible();
      await page.reload();
      const after = await api(profilePath);
      if (
        after.fields.name?.value !== "Example Domain" ||
        after.fields.whatYouDo?.value !== concurrentDescription ||
        after.pronunciation?.text?.value !==
          before.pronunciation?.text?.value ||
        after.website?.value !== "https://example.com/"
      )
        throw Error(
          "Refresh apply changed a field outside the selected suggestion",
        );
      await expect(
        page.locator("button.brand-field").filter({
          has: page.getByText("Example Domain", { exact: true }),
        }),
      ).toBeVisible();
      await expect(
        page.locator("button.brand-field").filter({
          has: page.getByText(concurrentDescription, { exact: true }),
        }),
      ).toBeVisible();
      await capture("brand-refresh-selected-applied-reloaded", page);
      await writeFile(
        path.join(out, "brand-refresh-persisted-read.json"),
        JSON.stringify(
          {
            workspaceId: primaryId,
            selectedSuggestion: freshCompletedJob.suggestions.find(
              (suggestion) => suggestion.field === "name",
            ),
            conflictedJobId: jobId,
            successfulRetryJobId: freshJobId,
            staleApplyStatus,
            successfulRetryApplyStatus: freshApplied.status(),
            afterConflict,
            before,
            after,
            schedulerMode: state.brand_refresh.schedule_mode,
          },
          null,
          2,
        ),
      );
    });
  }
} catch (e) {
  results.push({ id: "brand-setup", status: "failed", error: e.message });
  if (page) {
    await page
      .screenshot({
        path: path.join(out, "brand-setup-failure.png"),
        fullPage: true,
      })
      .catch(() => {});
    await page
      .locator("body")
      .ariaSnapshot()
      .then((snapshot) =>
        writeFile(path.join(out, "brand-setup-failure.aria.txt"), snapshot),
      )
      .catch(() => {});
  }
  await writeFile(
    path.join(out, "brand-result.json"),
    JSON.stringify({ results, events }, null, 2),
  );
} finally {
  await finalize("write network evidence", () =>
    writeFile(
      path.join(out, "brand-network.json"),
      JSON.stringify(network, null, 2),
    ),
  );
  await finalize("write browser error evidence", () =>
    writeFile(
      path.join(out, "brand-browser-errors.json"),
      JSON.stringify(errors, null, 2),
    ),
  );
  await finalize("close second browser context", async () =>
    secondSessionContext?.close(),
  );
  await finalize("close browser context", async () => context?.close());
  await finalize("close browser", async () => browser?.close());
  await finalize("clean up owned Clerk fixtures", cleanupAuth);
}
if (finalizationErrors.length)
  console.error(`Finalization failed: ${finalizationErrors.join("; ")}`);
process.exit(
  results.some((r) => r.status !== "passed") || finalizationErrors.length
    ? 1
    : 0,
);
