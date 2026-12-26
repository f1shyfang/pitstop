import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { it } from "vitest";
import {
  check,
  checkScope,
  checkSelection,
  checkUnavailable,
  disabledTarget,
  evidencePath,
} from "./pilot";

// Keep this path independent of both purchasing tests. It can inspect the
// disabled surface, but has no quote, consent, dispatch or send action.
interface Control {
  click(): Promise<void>;
  fill(value: string): Promise<void>;
  inputValue(): Promise<string>;
  waitFor(): Promise<void>;
  textContent(): Promise<string | null>;
  count(): Promise<number>;
}
interface Page {
  goto(url: string): Promise<unknown>;
  waitForURL(url: string, options: { timeout: number }): Promise<void>;
  url(): string;
  on(
    event: "request",
    cb: (r: { url(): string; method(): string }) => void,
  ): void;
  on(event: "pageerror", cb: () => void): void;
  getByRole(role: string, options: { name: string; exact: true }): Control;
  getByText(text: string, options: { exact: true }): Control;
  locator(selector: string): Control;
  request: {
    get(
      url: string,
      options: { maxRedirects: 0 },
    ): Promise<{ status(): number; json(): Promise<unknown> }>;
  };
}
interface Browser {
  newContext(): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
  close(): Promise<void>;
}

it.skipIf(process.env.VERIFY_SOCIAL_BROWSER_MODE !== "disabled")(
  "checks the signed-in X workspace with both generation modes unavailable and no chat submission",
  { timeout: 420000, retry: 0 },
  async () => {
    const pin = disabledTarget(process.env);
    const output = await evidencePath(pin);
    await mkdir(output, { mode: 0o700 });
    const stages: string[] = [];
    let writes = 0,
      errors = 0,
      passed = false;
    try {
      const { chromium } = createRequire(join(pin.tools, "package.json"))(
        "playwright",
      );
      const browser: Browser = await chromium.launch({
        headless: false,
        executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
      });
      try {
        const context = await browser.newContext();
        try {
          const page = await context.newPage();
          page.on("request", (r) => {
            const u = new URL(r.url());
            if (
              u.origin === pin.origin &&
              /^\/api\/(creative|billing|planning|chats?)(\/|$)/.test(
                u.pathname,
              ) &&
              !["GET", "HEAD", "OPTIONS"].includes(r.method())
            )
              writes++;
          });
          page.on("pageerror", () => {
            errors++;
          });
          const control = (role: string, name: string) =>
            page.getByRole(role, { name, exact: true });
          const button = (name: string) => control("button", name);
          async function get(path: string, status = 200) {
            check(new URL(page.url()).origin === pin.origin);
            const res = await page.request.get(pin.origin + path, {
              maxRedirects: 0,
            });
            check(res.status() === status);
            return res.json();
          }
          async function scope(path: string) {
            const current = new URL(page.url());
            check(current.origin === pin.origin && current.pathname === path);
            const workspace = page.locator(".workspace-select");
            await workspace.waitFor();
            check((await workspace.textContent())?.trim() === pin.name);
            checkScope(await get("/api/identity/me"), pin);
            check(!writes && !errors);
          }
          await page.goto(`${pin.origin}/sign-in`);
          await page.waitForURL(`${pin.origin}/studio/create`, {
            timeout: 180000,
          });
          await button("Create social post").waitFor();
          await scope("/studio/create");
          stages.push("workspace");
          const query = `?workspaceId=${pin.workspaceId}`;
          async function verifySelection() {
            const defaults = (await get(
              `/api/creative/social-posts/briefs${query}`,
            )) as { selection: unknown };
            checkSelection(defaults.selection, pin);
          }
          await verifySelection();
          stages.push("x-subject");
          const path = `/api/creative/social-posts/capabilities${query}`;
          checkUnavailable(503, await get(path, 503));
          await button("Create social post").click();
          await page
            .getByText(
              "Social posts are unavailable for this workspace right now.",
              { exact: true },
            )
            .waitFor();
          check((await button("Get preparation quote").count()) === 0);
          await scope("/studio/create");
          stages.push("no-social-modes");
          await page.goto(`${pin.origin}/home/planning/new`);
          const draft = control("textbox", "Message Guido");
          await draft.waitFor();
          await scope("/home/planning/new");
          const text = "Release notes for a technical audience.";
          const prompt = "Turn this changelog into a post.";
          check((await draft.inputValue()) === "");
          await draft.fill(text);
          await button("Suggest a prompt").click();
          await button("Campaign").click();
          await button("Plan a launch campaign for this update.").waitFor();
          await button("Campaign").click();
          await button(prompt).click();
          check((await draft.inputValue()) === `${text}\n\n${prompt}`);
          await draft.fill("");
          await verifySelection();
          await scope("/home/planning/new");
          checkUnavailable(503, await get(path, 503));
          stages.push("guido-insert-without-send");
        } finally {
          await context.close();
        }
      } finally {
        await browser.close();
      }
      check(!writes && !errors);
      passed = true;
    } catch {
      throw new Error(
        "Disabled pilot rehearsal failed. Review the private step report.",
      );
    } finally {
      await writeFile(
        join(output, "result.json"),
        JSON.stringify({
          completedAt: new Date().toISOString(),
          kind: "disabled-rehearsal",
          platform: "x",
          stages,
          writes,
          errors,
          passed,
          releaseApproved: false,
        }),
        { mode: 0o600, flag: "wx" },
      );
    }
  },
);
