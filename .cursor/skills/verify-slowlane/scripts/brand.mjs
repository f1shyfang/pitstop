#!/usr/bin/env node
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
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
  if (owned.organizationId) {
    await clerk.organizations
      .deleteOrganization(owned.organizationId)
      .catch((e) => {
        if (e.status !== 404) throw e;
      });
    delete owned.organizationId;
    await persistOwned();
  }
  if (owned.userId) {
    await clerk.users.deleteUser(owned.userId).catch((e) => {
      if (e.status !== 404) throw e;
    });
    delete owned.userId;
    await persistOwned();
  }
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
  throw Error("Pending fixture cleanup; run --cleanup-auth first");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}

const runId = randomUUID().slice(0, 8),
  events = [],
  results = [],
  network = [],
  errors = [];
let browser, context, page;
const primaryName = `Brand primary ${runId}`,
  secondaryName = `Brand empty ${runId}`;
async function capture(name) {
  await expect(page.locator("button.workspace-select")).toContainText(/\S+/);
  await expect(page.locator("body")).not.toContainText(
    /Loading (?:workspaces|your workspace|your products)…/,
  );
  await page.screenshot({
    path: path.join(out, `${name}.png`),
    fullPage: true,
  });
  await writeFile(
    path.join(out, `${name}.aria.txt`),
    await page.locator("body").ariaSnapshot(),
  );
}
async function action(label, fn) {
  events.push({ label, phase: "before", path: new URL(page.url()).pathname });
  await fn();
  events.push({ label, phase: "after", path: new URL(page.url()).pathname });
}
async function api(url) {
  const r = await page.evaluate(async (u) => {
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
  const org = await clerk.organizations.createOrganization({
    name: `Verification ${runId}`,
    createdBy: user.id,
  });
  owned.organizationId = org.id;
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
        (await page
          .getByText(org.name, { exact: true })
          .isVisible()
          .catch(() => false)),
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
        (await page
          .getByText(org.name, { exact: true })
          .isVisible()
          .catch(() => false)),
    )
    .toBeTruthy();
  if (new URL(page.url()).pathname.startsWith("/sign-in"))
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
} catch (e) {
  results.push({ id: "brand-setup", status: "failed", error: e.message });
  await writeFile(
    path.join(out, "brand-result.json"),
    JSON.stringify({ results, events }, null, 2),
  );
} finally {
  await writeFile(
    path.join(out, "brand-network.json"),
    JSON.stringify(network, null, 2),
  );
  await writeFile(
    path.join(out, "brand-browser-errors.json"),
    JSON.stringify(errors, null, 2),
  );
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await cleanupAuth();
}
process.exit(results.some((r) => r.status !== "passed") ? 1 : 0);
