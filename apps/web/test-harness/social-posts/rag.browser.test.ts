import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { z } from "zod";

// This journey requires an isolated, operator-approved staging deployment,
// a real UI-created workspace and a human Clerk sign-in. No session files,
// auth injection, route overrides, automatic retries or fallback generation.
const mode = "rag";
const selected = process.env.VERIFY_SOCIAL_BROWSER_MODE === mode;
const base = "/api/creative/social-posts/";
const id = z.string().min(1).max(200);
const quote = z.object({
  operationId: z.uuid(),
  quoteId: z.uuid(),
  units: z.string().regex(/^[1-9]\d{0,18}$/),
  expiresAt: z.iso.datetime({ offset: true }),
});
const identity = z.object({
  data: z.object({
    actor: z.object({ id: z.uuid() }),
    selectedWorkspaceId: z.uuid(),
  }),
});
const source = z.object({
  platform: z.enum(["x", "linkedin"]),
  subject: z.strictObject({
    brandId: z.uuid(),
    productId: z.uuid().nullable(),
    speakerId: z.string().trim().min(1).max(200).nullable(),
  }),
});
const brief = source.extend({ id, revision: id, workspaceId: z.uuid() });
const exampleList = z
  .array(
    z.object({
      sourceId: z.uuid(),
      body: z.string().trim().min(1).max(10000),
      platform: source.shape.platform,
    }),
  )
  .min(2)
  .max(5);
function checkExamples(
  examples: z.infer<typeof exampleList>,
  platform: z.infer<typeof source>["platform"],
) {
  const canonical = examples.map((e) =>
    e.body.normalize("NFKC").replace(/\s+/gu, " ").trim().toLowerCase(),
  );
  requireCheck(
    examples.every((e) => e.platform === platform) &&
      new Set(examples.map((e) => e.sourceId)).size === examples.length &&
      new Set(canonical).size === examples.length,
  );
}
const preview = z.object({
  previewId: id,
  signature: id,
  mode: z.literal(mode),
  brief,
  facts: z.array(z.unknown()).min(2),
  examples: exampleList,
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
  on(
    event: "request",
    handler: (request: { url(): string; method(): string }) => void,
  ): void;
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
function config(env: Record<string, string | undefined> = process.env) {
  const nullable = (value: string | undefined) =>
    value === "none" ? null : value;
  const approved = source.safeParse({
    platform: env.VERIFY_SOCIAL_PLATFORM,
    subject: {
      brandId: env.VERIFY_SOCIAL_BRAND_ID,
      productId: nullable(env.VERIFY_SOCIAL_PRODUCT_ID),
      speakerId: nullable(env.VERIFY_SOCIAL_SPEAKER_ID),
    },
  });
  const reference = z.string().regex(/^[A-Za-z0-9_.-]{1,120}$/);
  const record = z
    .object({
      approvalRef: reference,
      deploymentId: reference,
      buildSha: z.string().regex(/^[a-f0-9]{40}$/),
    })
    .safeParse({
      approvalRef: env.VERIFY_SOCIAL_APPROVAL_REF,
      deploymentId: env.VERIFY_SOCIAL_DEPLOYMENT_ID,
      buildSha: env.VERIFY_SOCIAL_BUILD_SHA,
    });
  requireCheck(approved.success && record.success);
  const origin = env.VERIFY_SOCIAL_STAGE_ORIGIN;
  const host = env.VERIFY_SOCIAL_STAGE_HOST;
  const tools = env.VERIFY_TOOLS_DIR;
  const directory = env.VERIFY_SOCIAL_EVIDENCE_DIR;
  const name = env.VERIFY_SOCIAL_WORKSPACE_NAME ?? "";
  const cap = env.VERIFY_SOCIAL_MAX_UNITS;
  const actorId = env.VERIFY_SOCIAL_ACTOR_ID;
  const workspaceId = env.VERIFY_SOCIAL_WORKSPACE_ID;
  requireCheck(
    env.VERIFY_SOCIAL_SPEND_APPROVED === "YES" &&
      env.VERIFY_SOCIAL_CORPUS_APPROVED === "YES" &&
      env.VERCEL_ENV !== "production" &&
      env.NODE_TLS_REJECT_UNAUTHORIZED !== "0" &&
      origin &&
      host &&
      origin === `https://${host}` &&
      /(^|[.-])(stage|staging|preview|test)([.-]|$)/.test(host) &&
      new URL(origin).hostname === host &&
      tools &&
      isAbsolute(tools) &&
      directory &&
      isAbsolute(directory) &&
      name &&
      name.trim() === name &&
      cap &&
      /^[1-9]\d{0,18}$/.test(cap) &&
      z.uuid().safeParse(actorId).success &&
      z.uuid().safeParse(workspaceId).success,
  );
  return {
    approved: approved.data,
    record: record.data,
    origin,
    tools,
    directory,
    name,
    actorId,
    workspaceId,
    maximum: BigInt(cap),
  };
}

function checkSource(
  actual: z.infer<typeof source>,
  expected: z.infer<typeof source>,
) {
  requireCheck(
    actual.platform === expected.platform &&
      actual.subject.brandId === expected.subject.brandId &&
      actual.subject.productId === expected.subject.productId &&
      actual.subject.speakerId === expected.subject.speakerId,
  );
}

it.each(["x", "linkedin"])(
  "requires exact %s approval before launching the paid journey",
  (platform) => {
    const env = {
      VERIFY_SOCIAL_PLATFORM: platform,
      VERIFY_SOCIAL_BRAND_ID: crypto.randomUUID(),
      VERIFY_SOCIAL_SPEAKER_ID: "none",
      VERIFY_SOCIAL_PRODUCT_ID: "none",
      VERIFY_SOCIAL_APPROVAL_REF: "approval-1",
      VERIFY_SOCIAL_DEPLOYMENT_ID: "candidate",
      VERIFY_SOCIAL_BUILD_SHA: "a".repeat(40),
      VERIFY_SOCIAL_STAGE_ORIGIN: "https://stage.example.test",
      VERIFY_SOCIAL_STAGE_HOST: "stage.example.test",
      VERIFY_TOOLS_DIR: "/tools",
      VERIFY_SOCIAL_EVIDENCE_DIR: "/evidence",
      VERIFY_SOCIAL_WORKSPACE_NAME: "test",
      VERIFY_SOCIAL_WORKSPACE_ID: crypto.randomUUID(),
      VERIFY_SOCIAL_ACTOR_ID: crypto.randomUUID(),
      VERIFY_SOCIAL_MAX_UNITS: "1",
      VERIFY_SOCIAL_SPEND_APPROVED: "YES",
      VERIFY_SOCIAL_CORPUS_APPROVED: "YES",
    };
    const { approved } = config(env);
    checkSource(approved, approved);
    expect(() => config({ ...env, VERCEL_ENV: "production" })).toThrow();
    expect(() =>
      config({ ...env, VERIFY_SOCIAL_WORKSPACE_NAME: " test " }),
    ).toThrow();
    const first = {
      sourceId: crypto.randomUUID(),
      body: "First thought",
      platform: approved.platform,
    };
    const second = {
      sourceId: crypto.randomUUID(),
      body: "Second thought",
      platform: approved.platform,
    };
    checkExamples(exampleList.parse([first, second]), approved.platform);
    expect(() => exampleList.parse([first])).toThrow();
    expect(() => exampleList.parse(Array(6).fill(first))).toThrow();
    for (const other of [
      { ...second, sourceId: first.sourceId },
      { ...second, body: " ＦIRST  THOUGHT " },
      { ...second, platform: platform === "x" ? "linkedin" : "x" },
    ]) {
      expect(() =>
        checkExamples(exampleList.parse([first, other]), approved.platform),
      ).toThrow();
    }
    for (const key of Object.keys(env))
      expect(() => config({ ...env, [key]: undefined })).toThrow();
    for (const change of [
      { brandId: crypto.randomUUID() },
      { productId: crypto.randomUUID() },
      { speakerId: "different" },
    ])
      expect(() =>
        checkSource(
          { ...approved, subject: { ...approved.subject, ...change } },
          approved,
        ),
      ).toThrow();
    expect(() =>
      checkSource(
        { ...approved, platform: platform === "x" ? "linkedin" : "x" },
        approved,
      ),
    ).toThrow();
  },
);

it.skipIf(!selected)(
  "reviews permitted same-platform examples and exports the accepted RAG draft",
  { timeout: 1100000, retry: 0 },
  async () => {
    const {
      origin,
      tools,
      directory,
      name,
      actorId,
      workspaceId,
      maximum,
      approved: approvedSource,
      record: approval,
    } = config();
    const root = await realpath(
      fileURLToPath(new URL("../../../../", import.meta.url)),
    );
    const parent = await realpath(dirname(directory));
    const owner = await stat(parent);
    requireCheck(
      owner.isDirectory() &&
        owner.uid === process.getuid?.() &&
        (owner.mode & 0o077) === 0 &&
        ![".", ".."].includes(basename(directory)),
    );
    const output = resolve(parent, basename(directory));
    requireCheck(output !== root && !output.startsWith(root + sep));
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
          function expected(raw: unknown) {
            const { data } = identity.parse(raw);
            requireCheck(
              data.actor.id === actorId &&
                data.selectedWorkspaceId === workspaceId,
            );
          }
          async function scope() {
            expected(await get("/api/identity/me"));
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
                      quoteId: z.uuid().optional(),
                      operationId: z.uuid().optional(),
                      consent: z.boolean().optional(),
                      briefRevision: id.optional(),
                      briefProcessing: z.literal("allowed").optional(),
                      exclusions: z.array(id).optional(),
                      signature: id.optional(),
                      confirmed: z.literal(true).optional(),
                    })
                    .parse(response.request().postDataJSON())
                : null;
            requireCheck(
              (body?.workspaceId ??
                new URL(response.url()).searchParams.get("workspaceId")) ===
                workspaceId,
            );
            return {
              body,
              path: new URL(response.url()).pathname.slice(base.length),
              json: await response.json(),
            };
          }
          async function verifyDefault() {
            const { selection } = z
              .object({ selection: source })
              .parse(await get(`${base}briefs?workspaceId=${workspaceId}`));
            checkSource(selection, approvedSource);
          }
          let savedBrief: z.infer<typeof brief> | undefined;
          async function purchase(contextId?: string) {
            const preparing = contextId === undefined;
            await verifyDefault();
            const [saved, result] = await Promise.all([
              preparing
                ? page.waitForResponse(
                    (w) =>
                      w.url() === `${origin}${base}briefs` &&
                      w.request().method() === "POST",
                    { timeout: 30000 },
                  )
                : undefined,
              action(
                preparing ? "Get preparation quote" : "Get generation quote",
                preparing
                  ? /^briefs\/[^/]+\/preparation-quote$/
                  : /^contexts\/[^/]+\/generation-quote$/,
              ),
            ]);
            const ticket = quote.parse(result.json);
            requireCheck(
              ticket.operationId === result.body?.operationId &&
                (!preparing || result.body.mode === mode),
            );
            if (preparing) {
              requireCheck(saved);
              requireCheck(saved.ok());
              savedBrief = brief.parse(await saved.json());
              checkSource(savedBrief, approvedSource);
              requireCheck(
                savedBrief.workspaceId === workspaceId &&
                  result.path === `briefs/${savedBrief.id}/preparation-quote` &&
                  result.body?.briefRevision === savedBrief.revision &&
                  result.body.briefProcessing === "allowed" &&
                  result.body.exclusions?.length === 0,
              );
            } else
              requireCheck(
                result.path === `contexts/${contextId}/generation-quote`,
              );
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
            await verifyDefault();
            requireCheck(Date.parse(ticket.expiresAt) > Date.now());
            approved += units;
            await consent.check();
            const sent = await action(
              submit,
              preparing ? /^briefs\/[^/]+\/preparations$/ : /^runs$/,
            );
            requireCheck(
              sent.path ===
                (preparing
                  ? `briefs/${savedBrief?.id}/preparations`
                  : "runs") &&
                sent.body?.quoteId === ticket.quoteId &&
                sent.body.operationId === ticket.operationId &&
                sent.body.consent === true,
            );
            z.object({
              operationId: z.literal(ticket.operationId),
              purpose: z.literal(preparing ? "prepare" : "full"),
            }).parse(sent.json);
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
          expected(initial);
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
          requireCheck(
            modes.includes(mode) &&
              new Set(modes).size === modes.length &&
              modes.every((m) => m === mode || m === "brand_only"),
          );
          await verifyDefault();
          const choice = control("radio", "Brand + examples");
          await choice.check();
          requireCheck(await choice.isChecked());
          for (const [field, text] of Object.entries({
            Audience: "makers",
            Topic: "work",
            Objective: "inspire",
            Takeaway: "start small",
          }))
            await control("textbox", field).fill(text);
          const preparation = await purchase();
          await button("Review sources").waitFor({ timeout: 210000 });
          const result = await action(
            "Review sources",
            new RegExp(`^preparations/${preparation}$`),
          );
          const review = preview.parse(result.json);
          examples = review.examples.length;
          checkSource(review.brief, approvedSource);
          checkExamples(review.examples, approvedSource.platform);
          requireCheck(
            review.brief.workspaceId === workspaceId &&
              review.brief.id === savedBrief?.id &&
              review.brief.revision === savedBrief.revision &&
              review.previewId === `preview-${preparation}`,
          );
          await button("Confirm sources").waitFor();
          requireCheck(
            (await page
              .getByText("Examples for inspiration", { exact: true })
              .count()) === 1,
          );
          for (const [index, example] of review.examples.entries()) {
            requireCheck(
              (await page.getByText(example.body, { exact: true }).count()) >=
                1 &&
                !(await control(
                  "checkbox",
                  `Exclude example ${index + 1}`,
                ).isChecked()),
            );
          }
          const confirmed = await action(
            "Confirm sources",
            /^contexts\/[^/]+\/confirm$/,
          );
          const { contextId } = z
            .object({ contextId: z.uuid() })
            .parse(confirmed.json);
          requireCheck(
            confirmed.path === `contexts/${review.previewId}/confirm` &&
              confirmed.body?.signature === review.signature &&
              confirmed.body.confirmed === true &&
              confirmed.body.operationId === contextId,
          );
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
              setId: z.literal(run),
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
          const selectedPost = await action(
            "Select post 1",
            /^draft-sets\/[^/]+\/selection$/,
          );
          const selectedHead = selection
            .extend({
              setId: z.literal(state.setId),
              selection: selection.extend({ version: z.int().positive() }),
            })
            .parse(selectedPost.json);
          requireCheck(
            selectedHead.revisionId === first.revisionId &&
              selectedHead.variantId === first.variantId &&
              selectedHead.selection.revisionId === first.revisionId &&
              selectedHead.selection.variantId === first.variantId,
          );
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
          record("Verify the selection persisted after reload");
          let recoveryWrites = 0;
          page.on("request", (request) => {
            const url = new URL(request.url());
            if (
              url.origin === origin &&
              url.pathname.startsWith(base) &&
              request.method() !== "GET"
            )
              recoveryWrites++;
          });
          await page.reload();
          await scope();
          const saved = selection
            .extend({
              selection: selection.extend({
                version: z.literal(selectedHead.selection.version),
              }),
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
          record("Restore the accepted post in Studio");
          await entry.click();
          const restored = control("textbox", `Post ${first.slot}`);
          await restored.waitFor();
          await control("heading", `Post ${first.slot} · Accepted`).waitFor();
          requireCheck(
            (await restored.inputValue()) === first.body &&
              !(await button("Export text").isDisabled()) &&
              recoveryWrites === 0 &&
              errors === 0,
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
          // These labels are supplied by the release operator, never inferred
          // from a signed-in browser or copied from request bodies.
          operatorEvidence: approval,
          platform: approvedSource.platform,
          mode,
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
