import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";
import { it } from "vitest";
import { z } from "zod";
import {
  checkQuotedBrief,
  checkScope,
  checkSelection,
  evidencePath,
  target,
} from "./pilot";

// This journey requires an isolated, operator-approved staging deployment,
// a real UI-created workspace and a human Clerk sign-in. No session files,
// auth injection, route overrides, automatic retries or fallback generation.
const mode = "brand_only";
const selected = process.env.VERIFY_SOCIAL_BROWSER_MODE === mode;
const base = "/api/creative/social-posts/";
const id = z.string().min(1).max(200);
const quote = z.object({
  operationId: z.uuid(),
  quoteId: z.uuid(),
  units: z.string().regex(/^[1-9]\d{0,18}$/),
  expiresAt: z.iso.datetime({ offset: true }),
});
const preview = z.object({
  previewId: id,
  mode: z.literal(mode),
  brief: z.object({
    workspaceId: z.uuid(),
    platform: z.literal("x"),
    subject: z.unknown(),
  }),
  facts: z.array(z.unknown()).min(2),
  examples: z
    .array(z.object({ body: z.string().min(1).max(10000), platform: id }))
    .length(0),
});
const selection = z.object({ variantId: id, revisionId: id });

// Resolve the verification toolchain outside the app dependency graph.
type Control = {
  click(options?: { timeout: number }): Promise<void>;
  check(): Promise<void>;
  fill(text: string): Promise<void>;
  isChecked(): Promise<boolean>;
  isDisabled(): Promise<boolean>;
  inputValue(): Promise<string>;
  count(): Promise<number>;
  textContent(): Promise<string | null>;
  waitFor(options?: { timeout: number }): Promise<void>;
  ariaSnapshot(): Promise<string>;
  screenshot(): Promise<Buffer>;
};
type Wire = {
  url(): string;
  ok(): boolean;
  json(): Promise<unknown>;
  status(): number;
  request(): { method(): string; postDataJSON(): unknown };
};
type Page = {
  url(): string;
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  on(event: "pageerror", handler: () => void): void;
  waitForURL(
    match: (url: URL) => boolean,
    options: { timeout: number },
  ): Promise<void>;
  waitForResponse(
    match: (wire: Wire) => boolean,
    options: { timeout: number },
  ): Promise<Wire>;
  waitForEvent(event: "download"): Promise<{ path(): Promise<string> }>;
  getByRole(
    role: string,
    options: { name: string | RegExp; exact?: boolean },
  ): Control;
  getByText(text: string, options: { exact: true }): Control;
  locator(selector: string): Control;
  request: {
    get(
      url: string,
      opts: { maxRedirects: 0 },
    ): Promise<Pick<Wire, "ok" | "json">>;
  };
  setDefaultTimeout(ms: number): void;
};
type Chromium = {
  launch(options: { headless: false; executablePath?: string }): Promise<{
    newContext(): Promise<{ newPage(): Promise<Page>; close(): Promise<void> }>;
    close(): Promise<void>;
  }>;
};
function requireCheck(value: unknown): asserts value {
  if (!value) throw new Error("Staged social proof blocked.");
}
it.skipIf(!selected)(
  "reviews zero examples and exports the accepted brand-only draft",
  { timeout: 1100000, retry: 0 },
  async () => {
    const pin = target(process.env);
    const { origin, tools, name, workspaceId } = pin;
    const cap = process.env.VERIFY_SOCIAL_MAX_UNITS;
    requireCheck(
      process.env.VERIFY_SOCIAL_SPEND_APPROVED === "YES" &&
        cap &&
        /^[1-9]\d{0,18}$/.test(cap),
    );
    const maximum = BigInt(cap);
    const output = await evidencePath(pin);
    // A fresh directory is the run guard. An interrupted proof must not be
    // retried automatically, even if no result file was written.
    await mkdir(output, { mode: 0o700 });
    const req = createRequire(join(tools, "package.json"));
    const { chromium } = req("playwright") as { chromium: Chromium };
    const steps: string[] = [];
    let step = "launch",
      approved = BigInt(0),
      errors = 0,
      examples = 0,
      passed = false;
    const statuses: number[] = [];
    const record = (phase: string) => {
      step = phase;
      steps.push(phase);
    };
    try {
      const browser = await chromium.launch({
        headless: false,
        executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined,
      });
      try {
        const context = await browser.newContext();
        try {
          const page = await context.newPage();
          page.setDefaultTimeout(30000);
          const control = (role: string, label: string) =>
            page.getByRole(role, { name: label, exact: true });
          const button = (label: string) => control("button", label);
          function onStage() {
            const url = new URL(page.url());
            requireCheck(
              url.origin === origin && url.pathname === "/studio/create",
            );
          }
          async function get(path: string) {
            onStage();
            const response = await page.request.get(origin + path, {
              maxRedirects: 0,
            });
            requireCheck(response.ok());
            return response.json();
          }
          async function scope() {
            checkScope(await get("/api/identity/me"), pin);
            const workspace = page.locator(".workspace-select");
            await workspace.waitFor();
            requireCheck(
              (await workspace.textContent())?.trim() === name && errors === 0,
            );
          }
          async function action(
            label: string,
            path: RegExp,
            method = "POST",
            timeout = 30000,
          ) {
            record(label);
            await scope();
            const [response] = await Promise.all([
              page.waitForResponse(
                (wire) => {
                  const u = new URL(wire.url());
                  return (
                    u.origin === origin &&
                    u.pathname.startsWith(base) &&
                    path.test(u.pathname.slice(base.length)) &&
                    wire.request().method() === method
                  );
                },
                { timeout },
              ),
              button(label).click({ timeout }),
            ]);
            statuses.push(response.status());
            requireCheck(response.ok());
            const body =
              method === "POST"
                ? z
                    .object({
                      workspaceId: z.uuid(),
                      mode: z.string().optional(),
                      briefRevision: z.uuid().optional(),
                      quoteId: z.uuid().optional(),
                      operationId: z.uuid().optional(),
                      consent: z.boolean().optional(),
                    })
                    .parse(response.request().postDataJSON())
                : null;
            requireCheck(
              (body?.workspaceId ??
                new URL(response.url()).searchParams.get("workspaceId")) ===
                workspaceId,
            );
            const resource = new URL(response.url()).pathname
              .slice(base.length)
              .split("/")[1];
            return { body, resource, json: await response.json() };
          }
          async function verifyTarget() {
            const query = `?workspaceId=${workspaceId}`;
            const { selection } = z
              .object({ selection: z.unknown() })
              .parse(await get(`${base}briefs${query}`));
            checkSelection(selection, pin);
            z.object({
              available: z.literal(true),
              modes: z.tuple([z.literal(mode)]),
            }).parse(await get(`${base}capabilities${query}`));
          }
          async function purchase(contextId?: string) {
            const preparing = contextId === undefined;
            await verifyTarget();
            const result = await action(
              preparing ? "Get preparation quote" : "Get generation quote",
              preparing
                ? /^briefs\/[^/]+\/preparation-quote$/
                : /^contexts\/[^/]+\/generation-quote$/,
            );
            const ticket = quote.parse(result.json);
            requireCheck(
              ticket.operationId === result.body?.operationId &&
                (!preparing || result.body.mode === mode),
            );
            if (!preparing) requireCheck(result.resource === contextId);
            const units = BigInt(ticket.units);
            requireCheck(approved + units <= maximum);
            await page
              .getByText(
                `${ticket.units} ${ticket.units === "1" ? "credit" : "credits"}`,
                { exact: true },
              )
              .waitFor();
            const consent = control(
              "checkbox",
              "I approve this cost and processing",
            );
            const submit = preparing ? "Start preparation" : "Generate 3 posts";
            requireCheck(
              !(await consent.isChecked()) &&
                (await button(submit).isDisabled()),
            );
            await scope();
            await verifyTarget();
            // Current defaults alone cannot attest to the saved brief the UI
            // used for this quote. Verify that exact revision before consent.
            if (preparing) {
              const briefId = z.uuid().parse(result.resource);
              checkQuotedBrief(
                await get(
                  `${base}briefs/${briefId}?workspaceId=${workspaceId}`,
                ),
                pin,
                briefId,
                z.uuid().parse(result.body?.briefRevision),
              );
            }
            requireCheck(Date.parse(ticket.expiresAt) > Date.now());
            approved += units;
            await consent.check();
            const sent = await action(
              submit,
              preparing ? /^briefs\/[^/]+\/preparations$/ : /^runs$/,
            );
            requireCheck(
              sent.body?.quoteId === ticket.quoteId &&
                sent.body.operationId === ticket.operationId &&
                sent.body.consent === true,
            );
            return ticket.operationId;
          }
          record("Sign in and select the staging workspace");
          await page.goto(`${origin}/sign-in`);
          await page.waitForURL(
            (u) => u.origin === origin && u.pathname === "/studio/create",
            { timeout: 180000 },
          );
          const [bootstrap] = await Promise.all([
            page.waitForResponse(
              (w) =>
                w.url() === `${origin}/api/identity/bootstrap` &&
                w.request().method() === "POST",
              { timeout: 30000 },
            ),
            page.reload(),
          ]);
          requireCheck(bootstrap.ok());
          const initial = await bootstrap.json();
          checkScope(initial, pin);
          requireCheck(
            z
              .object({
                data: z.object({
                  workspaces: z.array(z.object({ id: z.uuid(), name: id })),
                }),
              })
              .parse(initial)
              .data.workspaces.some(
                (w) => w.id === workspaceId && w.name === name,
              ),
          );
          page.on("pageerror", () => {
            errors++;
          });
          const capabilities = await action(
            "Create social post",
            /^capabilities$/,
            "GET",
          );
          const { modes } = z
            .object({ available: z.literal(true), modes: z.array(z.string()) })
            .parse(capabilities.json);
          requireCheck(modes.includes(mode) && modes.length === 1);
          await control("radio", "Brand only").check();
          for (const [field, text] of Object.entries({
            Audience: "Busy teams writing short public updates",
            Topic: "Make one point clear in a team update",
            Objective: "Offer one practical editing tip",
            Takeaway: "Lead with the main point and avoid jargon",
          }))
            await control("textbox", field).fill(text);
          const preparation = await purchase();
          await button("Review sources").waitFor({ timeout: 210000 });
          const result = await action(
            "Review sources",
            new RegExp(`^preparations/${preparation}$`),
          );
          const review = preview.parse(result.json);
          checkSelection(review.brief, pin);
          examples = review.examples.length;
          requireCheck(
            review.brief.workspaceId === workspaceId &&
              review.examples.every(
                (e) => e.platform === review.brief.platform,
              ),
          );
          await button("Confirm sources").waitFor();
          requireCheck(
            (await page
              .getByText("Examples for inspiration", { exact: true })
              .count()) === 0,
          );
          const confirmed = await action(
            "Confirm sources",
            /^contexts\/[^/]+\/confirm$/,
          );
          requireCheck(confirmed.resource === review.previewId);
          const { contextId } = z
            .object({ contextId: z.uuid() })
            .parse(confirmed.json);
          requireCheck(contextId === confirmed.body?.operationId);
          const run = await purchase(contextId);
          record("Three independently checked posts");
          await button("Select post 1").waitFor({ timeout: 510000 });
          requireCheck(
            (await page
              .getByRole("textbox", { name: /^Post [0-9]+$/ })
              .count()) === 3,
          );
          const state = z
            .object({
              operationId: z.literal(run),
              purpose: z.literal("full"),
              phase: z.literal("completed"),
              checks: z.record(z.string(), z.string()),
              variants: z
                .array(
                  selection.extend({
                    slot: z.number().int().min(1).max(3),
                    body: z.string().min(1),
                  }),
                )
                .length(3),
            })
            .parse(await get(`${base}runs/${run}?workspaceId=${workspaceId}`));
          requireCheck(
            new Set(state.variants.map((v) => v.variantId)).size === 3 &&
              new Set(state.variants.map((v) => v.revisionId)).size === 3 &&
              new Set(state.variants.map((v) => v.slot)).size === 3,
          );
          for (const item of state.variants) {
            requireCheck(
              item.body ===
                (await control("textbox", `Post ${item.slot}`).inputValue()) &&
                state.checks[item.revisionId] === "valid",
            );
          }
          const first = state.variants.find((v) => v.slot === 1);
          requireCheck(first);
          await action("Select post 1", /^draft-sets\/[^/]+\/selection$/);
          const accepted = await action(
            "Accept revision",
            /^revisions\/[^/]+\/accept$/,
          );
          const chosen = selection
            .extend({ accepted: z.literal(true) })
            .parse(accepted.json);
          requireCheck(
            chosen.revisionId === first.revisionId &&
              chosen.variantId === first.variantId,
          );
          record("Export exact accepted text");
          await scope();
          const downloadButton = button("Export text");
          const [download] = await Promise.all([
            page.waitForEvent("download"),
            downloadButton.click(),
          ]);
          requireCheck(
            (await readFile(await download.path(), "utf8")) === first.body,
          );
          record("Reopen persisted selection");
          await page.reload();
          await scope();
          const saved = selection
            .extend({
              selection,
              accepted: z.literal(true),
              body: z.string(),
              validation: z.object({ state: z.literal("valid") }),
            })
            .parse(
              await get(
                `${base}variants/${encodeURIComponent(first.variantId)}?workspaceId=${workspaceId}`,
              ),
            );
          requireCheck(
            saved.revisionId === first.revisionId &&
              saved.selection.revisionId === first.revisionId &&
              saved.selection.variantId === first.variantId &&
              saved.body === first.body &&
              errors === 0,
          );
          // Limit visual evidence to a public action. Never retain content, identity,
          // request bodies, screenshots of the account or downloaded text.
          const entry = button("Create social post");
          await entry.waitFor();
          const aria = await entry.ariaSnapshot();
          requireCheck(aria.trim() === '- button "Create social post"');
          await writeFile(join(output, "reopened-control.aria.txt"), aria, {
            mode: 0o600,
          });
          await writeFile(
            join(output, "reopened-control.png"),
            await entry.screenshot(),
            { mode: 0o600 },
          );
        } finally {
          await context.close();
        }
      } finally {
        await browser.close();
      }
      passed = true;
    } catch {
      throw new Error(
        `Staged ${mode} proof failed at ${step}. Do not retry without checking prior charges.`,
      );
    } finally {
      await writeFile(
        join(output, "result.json"),
        JSON.stringify({
          completedAt: new Date().toISOString(),
          mode,
          platform: "x",
          steps,
          statuses,
          approvedUnits: approved.toString(),
          examples,
          errors,
          passed,
        }),
        { mode: 0o600 },
      );
    }
  },
);
