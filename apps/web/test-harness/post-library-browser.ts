import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import type { Intelligence } from "@repo/datasets";
import type { AnalysisPayload } from "@repo/datasets/analysis";
import {
  type Database,
  DatasetService,
  localStore,
  type Row,
} from "@repo/datasets-infrastructure";
import { createDatasetHandler } from "../src/modules/datasets/handler";

const app = fileURLToPath(new URL("..", import.meta.url));
const root = await mkdtemp(path.join(tmpdir(), "post-library-browser-"));
const evidence = path.resolve(
  process.env.POST_LIBRARY_EVIDENCE_DIR ??
    path.join(app, "test-harness/artifacts/post-library"),
);
await mkdir(evidence, { recursive: true });
const require = createRequire(process.env.PLAYWRIGHT_MODULE || import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_EXECUTABLE_PATH,
});
const pg = new PGlite({ extensions: { vector } });
const server = createServer();
const errors: string[] = [];
const requests: Array<{ method: string; path: string; status: number }> = [];
let origin = "";
let passed = false;
try {
  await pg.waitReady;
  for (const name of ["0002_wakeful_mongu", "0024_post_library_analysis"])
    await pg.exec(
      await readFile(path.join(app, `drizzle/${name}.sql`), "utf8"),
    );
  type Conn = {
    query: (sql: string, values?: unknown[]) => Promise<{ rows: Row[] }>;
  };
  const adapt = (conn: Conn): Database => ({
    query: async <T extends Row>(sql: string, values: unknown[] = []) =>
      (await conn.query(sql, values)).rows as T[],
    transaction: (fn) => pg.transaction((tx) => fn(adapt(tx))),
  });
  const db = adapt(pg),
    workspaceId = randomUUID(),
    user = "post_library_browser_fixture";
  await db.query(
    "INSERT INTO dataset_workspaces(id,name) VALUES($1,'Browser fixture library')",
    [workspaceId],
  );
  await db.query(
    "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'curator')",
    [workspaceId, user],
  );
  const source = async (
    body: string,
    author: string,
    type: "educational" | "opinion",
  ) => {
    const postId = randomUUID(),
      revisionId = randomUUID(),
      recordingId = randomUUID();
    const split = body.indexOf("\n"),
      first = body.slice(0, split),
      last = body.slice(split + 1);
    const payload: AnalysisPayload = {
      schemaVersion: 1,
      taxonomyVersion: "post-library-v1",
      funnel: {
        stage: "awareness",
        explanation: "Introduces a practical approach without a sales offer.",
        evidence: [{ start: 0, end: Array.from(first).length, quote: first }],
      },
      contentTypes: [
        {
          type,
          explanation:
            type === "educational"
              ? "Explains a next step the reader can try."
              : "States a point of view.",
          evidence: [{ start: split + 1, end: body.length, quote: last }],
        },
      ],
      sections: [
        {
          id: "opening",
          role: "hook",
          start: 0,
          end: split,
          quote: first,
          purpose: "Open with a concrete recommendation.",
          format: "line",
        },
        {
          id: "lesson",
          role: "takeaway",
          start: split + 1,
          end: body.length,
          quote: last,
          purpose: "Give the reader a useful next step.",
          format: "line",
        },
      ],
      requires: [],
    };
    await db.query(
      "INSERT INTO dataset_recordings(id,workspace_id,uploader_id,filename,media_type,bytes,object_key,upload_state,permissions,declaration) VALUES($1::uuid,$2,$3,'browser-fixture.mp4','video/mp4',1,($1::uuid)::text,'ready',$4::jsonb,'Synthetic browser fixture; no real source or provider use.')",
      [
        recordingId,
        workspaceId,
        user,
        JSON.stringify({
          internalReview: "allowed",
          externalModel: "allowed",
          downstreamUse: "allowed",
        }),
      ],
    );
    await db.query(
      "INSERT INTO dataset_posts(id,workspace_id,current_revision_id) VALUES($1,$2,$3)",
      [postId, workspaceId, revisionId],
    );
    await db.query(
      "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by) VALUES($1,$2,$3,$4::jsonb,$5::jsonb,'approved',$6)",
      [
        revisionId,
        workspaceId,
        postId,
        JSON.stringify({
          body,
          author,
          platform: "x",
          completeness: "complete",
          metrics: [
            { kind: "likes", raw: "120", value: 120, precision: "exact" },
          ],
        }),
        JSON.stringify({
          hook: "Practical advice",
          topic: "launches",
          audience: "founders",
          format: "Two lines",
          tone: "direct",
          explanation: "A short practical lesson.",
        }),
        user,
      ],
    );
    await db.query(
      "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id,generation,occurrence_key,frames,metrics) VALUES($1,$2,$3,1,'fixture','[]'::jsonb,'[]'::jsonb)",
      [workspaceId, postId, recordingId],
    );
    await db.query(
      "INSERT INTO dataset_post_analyses(workspace_id,post_id,revision_id,version,payload,origin,model,prompt_version) VALUES($1,$2,$3,1,$4::jsonb,'model','deterministic-fixture','fixture-v1')",
      [workspaceId, postId, revisionId, JSON.stringify(payload)],
    );
  };
  await source(
    "Start with a smaller launch.\nLearn from one real customer before expanding.",
    "Maya · synthetic example",
    "educational",
  );
  await source(
    "A busy calendar is not a strategy.\nLeave enough space to act on what you learn.",
    "Alex · synthetic example",
    "opinion",
  );
  let providerCalls = 0;
  const unavailable = async (): Promise<never> => {
    providerCalls++;
    throw new Error("This browser regression must not call a provider.");
  };
  const ai = {
    embed: unavailable,
    extract: unavailable,
    classify: unavailable,
  } as Intelligence;
  const service = new DatasetService(db, localStore(root), ai, "fixture", 0);
  const handler = createDatasetHandler({
    user: async () => user,
    service: () => service,
  });
  const pnpm = path.resolve(app, "../../node_modules/.pnpm");
  const esbuildDir = (await readdir(pnpm))
    .filter((f) => /^esbuild@/.test(f))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
  assert.ok(esbuildDir);
  const { build } = await import(
    pathToFileURL(
      path.join(pnpm, esbuildDir, "node_modules/esbuild/lib/main.js"),
    ).href
  );
  type BuildHooks = {
    onResolve(
      options: { filter: RegExp },
      callback: () => { path: string; namespace: string },
    ): void;
    onLoad(
      options: { filter: RegExp; namespace: string },
      callback: (args: { path: string }) => {
        contents: string;
        loader: string;
        resolveDir: string;
      },
    ): void;
  };
  const bundle = await build({
    stdin: {
      contents: `import React from "react";import{createRoot}from"react-dom/client";import PostLibrary from"./src/components/datasets/post-library";createRoot(document.getElementById("root")).render(<PostLibrary workspaceId=${JSON.stringify(workspaceId)} membershipRole="curator"/>);`,
      resolveDir: app,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    outfile: path.join(root, "bundle.js"),
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    tsconfig: path.join(app, "tsconfig.json"),
    plugins: [
      {
        name: "fixture-shell",
        setup(build: BuildHooks) {
          build.onResolve(
            { filter: /components\/providers\/workspace-provider$/ },
            () => ({ path: "workspace", namespace: "fixture" }),
          );
          build.onResolve({ filter: /^next\/link$/ }, () => ({
            path: "link",
            namespace: "fixture",
          }));
          build.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
            contents:
              args.path === "workspace"
                ? 'export function useWorkspace(){return {status:"loading",generation:1,selectedWorkspace:null,workspaces:[]}}'
                : 'import React from"react";export default function Link({href,children,...props}){return <a href={href} {...props}>{children}</a>}',
            loader: "jsx",
            resolveDir: app,
          }));
        },
      },
    ],
  });
  server.on("request", async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", origin);
      if (url.pathname.startsWith("/api/datasets/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const response = await handler(
          new Request(url, {
            method: req.method,
            headers: req.headers as Record<string, string>,
            ...(body.length ? { body } : {}),
          }),
          url.pathname.slice("/api/datasets/".length).split("/"),
        );
        requests.push({
          method: req.method ?? "GET",
          path: url.pathname,
          status: response.status,
        });
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } else if (url.pathname.startsWith("/fonts/")) {
        const filename = path.basename(url.pathname);
        res.writeHead(200, { "Content-Type": "font/ttf" });
        res.end(await readFile(path.join(app, "public/fonts", filename)));
      } else if (
        url.pathname === "/bundle.js" ||
        url.pathname === "/bundle.css"
      ) {
        const file = bundle.outputFiles.find((f: { path: string }) =>
          f.path.endsWith(url.pathname),
        );
        res.writeHead(200, {
          "Content-Type": url.pathname.endsWith("css")
            ? "text/css"
            : "application/javascript",
        });
        res.end(file?.contents);
      } else {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Post library browser regression</title><link rel="stylesheet" href="/bundle.css"><style>@font-face{font-family:Inter;src:url(/fonts/Inter-400.ttf)}@font-face{font-family:Inter;font-weight:600;src:url(/fonts/Inter-600.ttf)}*{box-sizing:border-box}body{margin:0;padding:28px;background:#fffdfa;font-family:Inter,Arial,sans-serif}aside{font-size:12px;color:#696865;margin-bottom:22px}@media(max-width:600px){body{padding:16px}}</style><aside>Isolated browser regression · synthetic source data and fixture identity · no model calls</aside><div id="root"></div><script src="/bundle.js"></script></html>',
        );
      }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e));
      res.writeHead(500);
      res.end("Fixture server request failed.");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (e: Error) => errors.push(e.message));
  await page.goto(`${origin}/datasets`);
  await page.getByRole("button", { name: "View breakdown" }).first().waitFor();
  await page
    .getByRole("button", { name: "Educational 1", exact: true })
    .click();
  await page.getByText("1 matching post", { exact: false }).waitFor();
  assert.ok(page.url().includes("contentTypes=educational"));
  await page.reload();
  await page.getByText("1 matching post", { exact: false }).waitFor();
  await page.getByRole("button", { name: "View breakdown" }).click();
  await page
    .getByRole("heading", { name: "Structure, in source order" })
    .waitFor();
  await page.getByRole("button", { name: "Correct classifications" }).click();
  await page
    .getByLabel("Funnel stage", { exact: true })
    .selectOption("consideration");
  await page
    .getByLabel("Funnel explanation", { exact: true })
    .fill("Offers a practical way to evaluate a launch approach.");
  await page.getByRole("button", { name: "Save correction" }).click();
  await page
    .getByRole("heading", { name: "Middle of funnel", exact: true })
    .waitFor();
  await page
    .getByRole("button", { name: "Middle of funnel 1", exact: true })
    .waitFor();
  await page.screenshot({
    path: path.join(evidence, "desktop.png"),
    fullPage: true,
  });
  await page.reload();
  await page.getByRole("button", { name: "View breakdown" }).click();
  await page
    .getByRole("heading", { name: "Middle of funnel", exact: true })
    .waitFor();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: path.join(evidence, "mobile.png"),
    fullPage: true,
  });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    ),
    false,
    "Mobile content must not overflow horizontally",
  );
  const persisted = await db.query(
    "SELECT version,origin,actor_id FROM dataset_post_analyses WHERE workspace_id=$1 ORDER BY version DESC LIMIT 1",
    [workspaceId],
  );
  assert.equal(Number(persisted[0].version), 2);
  assert.equal(persisted[0].actor_id, user);
  assert.equal(providerCalls, 0);
  assert.deepEqual(errors, []);
  await writeFile(
    path.join(evidence, "result.json"),
    JSON.stringify(
      {
        status: "PASS",
        boundary:
          "Real React components and dataset HTTP/service/SQL on PGlite; synthetic source records and injected fixture identity. Company drafting, live Clerk, native concurrency and model quality not exercised.",
        checks: [
          "classification filters",
          "URL and reload",
          "source breakdown",
          "curator correction",
          "persisted version and attribution",
          "desktop and mobile",
          "no horizontal overflow",
          "zero provider calls",
        ],
        requests,
        persisted,
        providerCalls,
      },
      null,
      2,
    ),
  );
  passed = true;
} finally {
  if (!passed)
    await writeFile(
      path.join(evidence, "failure.json"),
      JSON.stringify({ status: "FAIL", errors, requests }, null, 2),
    );
  await browser.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pg.close();
  await rm(root, { recursive: true, force: true });
}
console.log(`Post library browser regression passed. Evidence: ${evidence}`);
