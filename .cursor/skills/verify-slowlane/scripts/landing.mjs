#!/usr/bin/env node
import { readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const manifest = JSON.parse(await readFile(process.argv[2], "utf8"));
if (manifest.cleaned) throw new Error("Instance already cleaned");
const out = path.dirname(process.argv[2]);
const require = createRequire(import.meta.url);
const runtime = process.env.PLAYWRIGHT_MODULE || require.resolve("playwright");
const { chromium } = await import(pathToFileURL(runtime).href);
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
});
const context = await browser.newContext({
  viewport: { width: 1440, height: 1000 },
});
const page = await context.newPage();
page.setDefaultTimeout(30000);
const actions = [];
const network = [];
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => {
  const u = new URL(r.url());
  network.push({
    method: r.request().method(),
    origin: u.origin,
    path: u.pathname,
    status: r.status(),
  });
});
async function capture(name) {
  await page.screenshot({
    path: path.join(out, `${name}.png`),
    fullPage: true,
  });
  await writeFile(
    path.join(out, `${name}.aria.txt`),
    await page.locator("body").ariaSnapshot(),
  );
}
try {
  for (const [name, route] of [
    ["Log in", "/sign-in"],
    ["I already have an account", "/sign-in"],
    ["Get started", "/sign-up"],
    ["Start with Relay", "/sign-up"],
  ]) {
    await page.goto(manifest.url, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("heading", {
        name: "Make room for the work that moves you forward.",
        exact: true,
      })
      .waitFor();
    if (name === "Log in") await capture("landing-before");
    const link = page.getByRole("link", { name, exact: true });
    const href = await link.getAttribute("href");
    const expected =
      route === "/sign-up" ? "/sign-up?redirect_url=%2Fhome%2Fnew" : "/sign-in";
    if (href !== expected) throw new Error(`Unexpected ${name} href: ${href}`);
    actions.push({ action: "click", role: "link", name, href });
    await link.click();
    await page.waitForURL((u) => u.pathname.startsWith(route));
    // Prove hosted auth has loaded; navigation alone is insufficient.
    await page.getByRole("textbox").first().waitFor();
    actions.push({
      result: "auth-form-visible",
      path: new URL(page.url()).pathname,
    });
    await capture(name.toLowerCase().replaceAll(" ", "-"));
  }
  await page.goto(`${manifest.url}/home`, { waitUntil: "domcontentloaded" });
  await page.waitForURL((u) => u.pathname.startsWith("/sign-in"));
  await page.getByRole("textbox").first().waitFor();
  actions.push({
    action: "open-protected-route",
    path: "/home",
    result: "redirected-to-sign-in",
  });
  await capture("protected-home");
  if (errors.length) throw new Error(`Browser errors: ${errors.join("; ")}`);
  await writeFile(
    path.join(out, "result.json"),
    JSON.stringify(
      {
        status: "passed",
        feature: "landing-auth",
        actions,
        workspaceFeatures:
          "not-run; require real test account and UI-created workspace",
      },
      null,
      2,
    ),
  );
  console.log(`PASS landing-auth; evidence: ${out}`);
} catch (e) {
  await capture("failure").catch(() => {});
  await writeFile(
    path.join(out, "result.json"),
    JSON.stringify(
      { status: "failed", feature: "landing-auth", error: e.message, actions },
      null,
      2,
    ),
  );
  throw e;
} finally {
  await writeFile(
    path.join(out, "network.json"),
    JSON.stringify(network, null, 2),
  );
  await writeFile(
    path.join(out, "browser-errors.json"),
    JSON.stringify(errors, null, 2),
  );
  await context.close();
  await browser.close();
}
