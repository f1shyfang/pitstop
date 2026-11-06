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
import Module, { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import type { AnalysisPayload } from "@repo/datasets/analysis";
import { drizzle } from "drizzle-orm/pglite";
import type { Actor } from "../src/lib/auth/actor";
import type { AppDb } from "../src/lib/db";
import type { SocialPostConfig } from "../src/modules/creative/social-posts/infrastructure/config";
import { userId } from "../src/modules/identity/domain/ids";

const chatMode = process.env.POST_DRAFTING_CHAT === "1";
const app = fileURLToPath(new URL("..", import.meta.url));
const temp = await mkdtemp(path.join(tmpdir(), "post-drafting-browser-"));
const evidence = path.resolve(
  process.env.POST_DRAFTING_EVIDENCE_DIR ??
    path.join(app, "test-harness/artifacts/post-drafting"),
);
await mkdir(evidence, { recursive: true });
const require = createRequire(process.env.PLAYWRIGHT_MODULE || import.meta.url);
const { chromium } = require("playwright");
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH }
    : {}),
});
const pg = new PGlite();
const server = createServer();
const moduleLoader = Module as unknown as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalModuleLoad = moduleLoader._load;
moduleLoader._load = function (request, parent, isMain) {
  if (request === "server-only" || request.endsWith("/server-only/index.js"))
    return {};
  return originalModuleLoad.call(this, request, parent, isMain);
};
const requests: Array<{ method: string; path: string; status: number }> = [];
const errors: string[] = [];
let origin = "";
let passed = false;
let deterministicCalls = 0;
let workerRuns = 0;

const user = randomUUID();
const companyWorkspace = randomUUID();
const datasetWorkspace = randomUUID();
const postId = randomUUID();
const revisionId = randomUUID();
const recordingId = randomUUID();
const analysisId = randomUUID();
const clerkUserId = "clerk-post-drafting-browser-fixture";
const actor = {
  userId: userId(user),
  clerkUserId,
  sessionId: "post-drafting-browser-fixture-session",
} as Actor;
const config: SocialPostConfig = {
  enabled: true,
  workspaceAllowlist: [companyWorkspace],
  generatorModel: "deterministic-generator",
  checkerModel: "deterministic-checker",
  embeddingModel: "deterministic-embedding",
  dimensions: 3,
  maxCalls: 24,
  maxSourceChars: 10000,
  contextWindow: 32000,
  framingTokenReserve: 32,
  modelVersion: "post-drafting-browser-v1",
};
const sourceBody =
  "Start with a smaller launch.\nLearn from one real customer before expanding.";
const analysisPayload: AnalysisPayload = {
  schemaVersion: 1,
  taxonomyVersion: "post-library-v1",
  funnel: {
    stage: "awareness",
    explanation: "Introduces a practical way to learn from a launch.",
    evidence: [],
  },
  contentTypes: [
    {
      type: "educational",
      explanation: "Gives the reader a practical next step.",
      evidence: [],
    },
  ],
  sections: [
    {
      id: "hook",
      role: "hook",
      start: 0,
      end: Array.from("Start with a smaller launch.").length,
      quote: "Start with a smaller launch.",
      purpose: "Open with a concrete recommendation.",
      format: "line",
    },
    {
      id: "takeaway",
      role: "takeaway",
      start: Array.from("Start with a smaller launch.\n").length,
      end: Array.from(sourceBody).length,
      quote: "Learn from one real customer before expanding.",
      purpose: "Give the reader a useful next step.",
      format: "line",
    },
  ],
  requires: [],
};
const variants = [
  "Start with one clear launch.\nLearn from one real customer before you expand.",
  "Try a smaller experiment first.\nLet what you learn guide the next step.",
  "Make the next launch easier to learn from.\nChoose one customer question first.",
];
const modelFactory = () =>
  ({
    async generate() {
      deterministicCalls++;
      return {
        status: "response" as const,
        value: {
          schemaVersion: 1 as const,
          variants: variants.map((text, index) => ({
            slot: index + 1,
            text,
            angle: `Angle ${index + 1}`,
            rationale: "A distinct practical suggestion.",
            proposedFactRefs: [],
            proposedPatternRefs: [],
          })),
        },
        observation: {
          modelId: "deterministic-generator",
          servedModelId: "deterministic-generator",
          responseId: "fixture-generation",
          inputTokens: 1,
          outputTokens: 1,
        },
      };
    },
    async validate(
      context: {
        rules: Array<{ ref: { id: string } }>;
        examples: Array<{ ref: { id: string } }>;
        referenceAdaptation?: {
          structure: Array<{
            role:
              | "hook"
              | "setup"
              | "problem"
              | "insight"
              | "evidence"
              | "takeaway"
              | "cta";
            format: "paragraph" | "list" | "line";
            purpose: string;
          }>;
        };
      },
      text: string,
    ) {
      deterministicCalls++;
      const firstEnd = text.indexOf(".") + 1;
      const sections = (context.referenceAdaptation?.structure ?? []).map(
        (section, index) => {
          const start = index === 0 ? 0 : firstEnd + 1;
          const end = index === 0 ? firstEnd : Array.from(text).length;
          return {
            ...section,
            start,
            end,
            quote: Array.from(text).slice(start, end).join(""),
          };
        },
      );
      return {
        status: "response" as const,
        value: {
          claimsCompleted: true as const,
          rulesCompleted: true as const,
          originalityCompleted: true as const,
          structureCompleted: true as const,
          claims: [],
          rules: context.rules.map((rule) => ({
            ruleId: rule.ref.id,
            verdict: "pass" as const,
            reason: "The confirmed rule is satisfied.",
          })),
          originality: context.examples.map((example) => ({
            exampleId: example.ref.id,
            verdict: "distinct" as const,
            reason: "The candidate uses new wording and subject matter.",
          })),
          structure: { score: 1, notes: [], sections },
        },
        observation: {
          modelId: "deterministic-checker",
          servedModelId: "deterministic-checker",
          responseId: "fixture-check",
          inputTokens: 1,
          outputTokens: 1,
        },
      };
    },
  }) as unknown as ReturnType<
    typeof import("../src/lib/social-post-composition").socialTextModel
  >;

try {
  await pg.waitReady;
  await pg.exec(`
    CREATE TABLE users(id uuid primary key,email varchar(254),clerk_user_id varchar(255) unique,display_name varchar(200),image_url varchar(2048),profile_synced_at timestamptz,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
    CREATE TABLE identity_workspaces(id uuid primary key,name text not null,owner_user_id uuid not null,version int not null default 1);
    CREATE TABLE identity_memberships(id uuid primary key default gen_random_uuid(),workspace_id uuid not null,user_id uuid not null,joined_at timestamptz not null default now(),unique(workspace_id,user_id));
    CREATE TABLE dataset_workspaces(id uuid primary key,name text not null,enabled boolean not null default true,epoch int not null default 0,created_at timestamptz default now());
    CREATE TABLE dataset_memberships(workspace_id uuid not null,user_id text not null,role text not null,enabled boolean not null default true,version int not null default 1,primary key(workspace_id,user_id));
    CREATE TABLE identity_dataset_bindings(workspace_id uuid primary key,dataset_workspace_id uuid not null,enabled boolean not null,version int not null,approved_by uuid not null,created_at timestamptz not null default now(),updated_at timestamptz not null default now());
    CREATE TABLE brand_profiles(id uuid primary key default gen_random_uuid(),workspace_id uuid not null unique,revision int not null,fields jsonb not null,selling_mode varchar(16) not null,service_description jsonb);
    CREATE TABLE brand_products(id uuid primary key,workspace_id uuid not null,profile_id uuid not null,name varchar(200) not null,description varchar(4000) not null default '',price_display varchar(200) not null default '',archived_at timestamptz,revision int not null default 1,created_at timestamptz not null default now());
    CREATE TABLE brand_rules(id uuid primary key,workspace_id uuid not null,profile_id uuid not null,kind varchar(8) not null,text varchar(500) not null,normalized_text varchar(500) not null,ordinal int not null,created_at timestamptz not null default now());
    CREATE TABLE dataset_posts(id uuid primary key,workspace_id uuid not null,current_revision_id uuid,canonical_id uuid,suspended boolean not null default false,deleted_at timestamptz,created_at timestamptz not null default now());
    CREATE TABLE dataset_revisions(id uuid primary key,workspace_id uuid not null,post_id uuid not null,observed jsonb not null,patterns jsonb,state text not null,created_by text not null,model_versions jsonb,created_at timestamptz not null default now());
    CREATE TABLE dataset_recordings(id uuid primary key,workspace_id uuid not null,deleted_at timestamptz,upload_state text not null,permissions jsonb not null,permission_version int not null default 1);
    CREATE TABLE dataset_evidence(workspace_id uuid not null,post_id uuid not null,recording_id uuid not null);
    CREATE TABLE dataset_duplicates(workspace_id uuid not null,left_id uuid not null,right_id uuid not null,state text not null);
    CREATE TABLE dataset_post_analyses(id uuid primary key,workspace_id uuid not null,post_id uuid not null,revision_id uuid not null,version int not null,payload jsonb not null,origin text not null,actor_id text,model text,prompt_version text,created_at timestamptz not null default now());
  `);
  await pg.exec(
    await readFile(
      path.join(app, "drizzle/0017_social_post_drafting.sql"),
      "utf8",
    ),
  );
  const { createPersistedSocialPostFixture } = await import(
    "../src/modules/creative/social-posts/testing/persisted-fixture"
  );
  const db = drizzle(pg) as unknown as AppDb;
  const fixture = createPersistedSocialPostFixture({
    db,
    actor,
    config,
    modelFactory,
  });

  await pg.query("INSERT INTO users(id,clerk_user_id) VALUES($1,$2)", [
    user,
    clerkUserId,
  ]);
  await pg.query(
    "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,'Browser Test Company',$2)",
    [companyWorkspace, user],
  );
  await pg.query(
    "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
    [companyWorkspace, user],
  );
  await pg.query(
    "INSERT INTO dataset_workspaces(id,name) VALUES($1,'Synthetic Post Library')",
    [datasetWorkspace],
  );
  await pg.query(
    "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'consumer')",
    [datasetWorkspace, clerkUserId],
  );
  await pg.query(
    "INSERT INTO identity_dataset_bindings(workspace_id,dataset_workspace_id,enabled,version,approved_by) VALUES($1,$2,true,1,$3)",
    [companyWorkspace, datasetWorkspace, user],
  );
  await pg.query(
    "INSERT INTO brand_profiles(workspace_id,revision,fields,selling_mode) VALUES($1,3,$2,'products')",
    [
      companyWorkspace,
      JSON.stringify({
        name: { value: "Northstar Notes" },
        whatYouDo: { value: "Writing tools for small founder teams." },
        whoBuys: { value: "Founders" },
        voice: { value: "Direct, warm and practical." },
      }),
    ],
  );
  await pg.query(
    "INSERT INTO brand_rules(id,workspace_id,profile_id,kind,text,normalized_text,ordinal) VALUES($1,$2,(SELECT id FROM brand_profiles WHERE workspace_id=$2),'do','Use plain language.','use plain language.',0)",
    [randomUUID(), companyWorkspace],
  );
  await pg.query(
    "INSERT INTO brand_rules(id,workspace_id,profile_id,kind,text,normalized_text,ordinal) VALUES($1,$2,(SELECT id FROM brand_profiles WHERE workspace_id=$2),'dont','Promise guaranteed results.','promise guaranteed results.',1)",
    [randomUUID(), companyWorkspace],
  );
  await pg.query(
    "INSERT INTO dataset_posts(id,workspace_id,current_revision_id) VALUES($1,$2,$3)",
    [postId, datasetWorkspace, revisionId],
  );
  await pg.query(
    "INSERT INTO dataset_revisions(id,workspace_id,post_id,observed,patterns,state,created_by) VALUES($1,$2,$3,$4,'{}','approved',$5)",
    [
      revisionId,
      datasetWorkspace,
      postId,
      JSON.stringify({
        body: sourceBody,
        platform: "x",
        author: "Synthetic Reference Writer",
        completeness: "complete",
      }),
      clerkUserId,
    ],
  );
  await pg.query(
    "INSERT INTO dataset_recordings(id,workspace_id,upload_state,permissions) VALUES($1,$2,'ready',$3)",
    [
      recordingId,
      datasetWorkspace,
      JSON.stringify({
        internalReview: "allowed",
        downstreamUse: "allowed",
        externalModel: "allowed",
      }),
    ],
  );
  await pg.query(
    "INSERT INTO dataset_evidence(workspace_id,post_id,recording_id) VALUES($1,$2,$3)",
    [datasetWorkspace, postId, recordingId],
  );
  await pg.query(
    "INSERT INTO dataset_post_analyses(id,workspace_id,post_id,revision_id,version,payload,origin,model,prompt_version) VALUES($1,$2,$3,$4,1,$5,'human','synthetic-fixture','fixture-v1')",
    [
      analysisId,
      datasetWorkspace,
      postId,
      revisionId,
      JSON.stringify(analysisPayload),
    ],
  );

  const chatId = randomUUID();
  const { createChatHandler } = await import("../src/modules/chat/handler");
  const { createHistoryHandler } = await import("../src/modules/chat/http");
  type SavedChat = import("../src/modules/chat/model").SavedChat;
  let savedChat: SavedChat = {
    id: chatId,
    title: "An X post about smaller launches",
    messages: [],
    version: 0,
    busy: false,
    updatedAt: Date.now(),
  };
  const repository = () =>
    ({
      get: async () => savedChat,
      begin: async (
        _scope: unknown,
        _id: string,
        _version: number,
        messages: SavedChat["messages"],
      ) => {
        savedChat = {
          ...savedChat,
          messages,
          busy: true,
          version: savedChat.version + 1,
        };
      },
      finish: async (
        _scope: unknown,
        _id: string,
        _token: string,
        messages: SavedChat["messages"],
      ) => {
        savedChat = {
          ...savedChat,
          messages,
          busy: false,
          version: savedChat.version + 1,
        };
      },
    }) as unknown as import("../src/modules/chat/repository").ChatRepository;
  const reply: import("../src/modules/chat/library").LibraryReply = {
    workspaceId: datasetWorkspace,
    workspaceName: "Synthetic X post library",
    answer: {
      status: "answered",
      statements: [
        {
          text: "Start with a concrete recommendation, then give the reader a useful next step. Choose this reference to draft your own post.",
          sourceIds: ["S1"],
        },
      ],
      sources: [
        {
          sourceId: "S1",
          postId,
          revisionId,
          platform: "x",
          author: "Synthetic Reference Writer",
          body: sourceBody,
          truncated: false,
        },
      ],
      model: "deterministic-library",
      promptVersion: "fixture-v1",
      usage: null,
    },
  };
  const library = { answer: async () => reply, read: async () => reply };
  const chatHandler = createChatHandler(
    async () => clerkUserId,
    repository,
    library,
  );
  const historyHandler = createHistoryHandler({
    user: async () => clerkUserId,
    repository,
    library,
  });
  const { DatasetService } = await import("@repo/datasets-infrastructure");
  const { createDatasetHandler } = await import(
    "../src/modules/datasets/handler"
  );
  type Database = import("@repo/datasets-infrastructure").Database;
  type Row = import("@repo/datasets-infrastructure").Row;
  const adapt = (client: PGlite): Database => ({
    query: async <T extends Row>(sql: string, params: unknown[] = []) =>
      (await client.query<T>(sql, params)).rows,
    transaction: (fn) =>
      client.transaction((tx) => fn(adapt(tx as unknown as PGlite))),
  });
  const datasetHandler = createDatasetHandler({
    user: async () => clerkUserId,
    service: () =>
      new DatasetService(adapt(pg), {} as never, {} as never, "fixture", 0),
  });

  const pnpm = path.resolve(app, "../../node_modules/.pnpm");
  const esbuildPackage = (await readdir(pnpm)).find((name) =>
    /^esbuild@/.test(name),
  );
  assert.ok(
    esbuildPackage,
    "esbuild must be available from the workspace store",
  );
  const { build } = await import(
    pathToFileURL(
      path.join(pnpm, esbuildPackage, "node_modules/esbuild/lib/main.js"),
    ).href
  );
  type PluginBuild = {
    onResolve(
      options: { filter: RegExp },
      callback: (args: { path: string }) => unknown,
    ): void;
    onLoad(
      options: { filter: RegExp; namespace?: string },
      callback: (args: { path: string }) => unknown,
    ): void;
  };
  const post = {
    id: postId,
    revision_id: revisionId,
    observed: {
      body: sourceBody,
      author: "Synthetic Reference Writer",
      platform: "x",
      completeness: "complete",
    },
    patterns: {},
    analysis: {
      id: analysisId,
      version: 1,
      payload: analysisPayload,
    },
  };
  const bundled = await build({
    stdin: {
      contents: chatMode
        ? `import React from "react";import {createRoot} from "react-dom/client";import {ChatThread} from "./src/components/fastlane/chat";import "./src/app/globals.css";createRoot(document.getElementById("root")).render(<div className="thread-panel"><ChatThread id=${JSON.stringify(chatId)} workspace="demo-company"/></div>);`
        : `import React from "react"; import { createRoot } from "react-dom/client"; import PostDrafting from "./src/components/datasets/post-drafting"; import styles from "./src/components/datasets/post-library.module.css"; createRoot(document.getElementById("root")).render(<div className={styles.library}><PostDrafting post={${JSON.stringify(post)}} datasetWorkspaceId=${JSON.stringify(datasetWorkspace)} /></div>);`,
      resolveDir: app,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    outfile: path.join(temp, "bundle.js"),
    external: ["/fonts/*"],
    platform: "browser",
    format: "iife",
    jsx: "automatic",
    tsconfig: path.join(app, "tsconfig.json"),
    loader: { ".module.css": "local-css" },
    plugins: [
      {
        name: "fixture-providers",
        setup(build: PluginBuild) {
          build.onResolve(
            { filter: /components\/providers\/workspace-provider$/ },
            () => ({ path: "workspace-provider", namespace: "fixture" }),
          );
          build.onResolve(
            { filter: /^(@clerk\/nextjs|next\/navigation|next\/image)$/ },
            (args: { path: string }) => ({
              path: args.path,
              namespace: "fixture",
            }),
          );
          build.onResolve({ filter: /^next\/link$/ }, () => ({
            path: "next-link",
            namespace: "fixture",
          }));
          build.onLoad(
            { filter: /.*/, namespace: "fixture" },
            (args: { path: string }) => ({
              contents:
                args.path === "workspace-provider"
                  ? `export function useWorkspace(){return {status:"ready",generation:1,selectedWorkspace:{id:${JSON.stringify(companyWorkspace)},name:"Browser Test Company"},workspaces:[{id:${JSON.stringify(companyWorkspace)},name:"Browser Test Company"}],selectWorkspace:async()=>{}}}`
                  : args.path === "@clerk/nextjs"
                    ? `export function useUser(){return {user:{id:${JSON.stringify(clerkUserId)}},isLoaded:true}}`
                    : args.path === "next/navigation"
                      ? "export function useRouter(){return {push:url=>{window.location.href=url}}}"
                      : args.path === "next/image"
                        ? 'import React from "react";export default function Image({src,alt,width,height,className}){return <img src={src} alt={alt} width={width} height={height} className={className}/>}'
                        : 'import React from "react"; export default function Link({href,children,...props}){return <a href={href} {...props}>{children}</a>}',
              loader: "jsx",
              resolveDir: app,
            }),
          );
        },
      },
    ],
  });
  server.on("request", async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", origin || "http://127.0.0.1");
      if (
        chatMode &&
        (url.pathname === "/api/chat" ||
          url.pathname.startsWith("/api/chats/") ||
          url.pathname.startsWith("/api/datasets/"))
      ) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const bytes = Buffer.concat(chunks);
        const request = new Request(url, {
          method: req.method,
          headers: req.headers as Record<string, string>,
          ...(bytes.length ? { body: bytes } : {}),
        });
        const response =
          url.pathname === "/api/chat"
            ? await chatHandler(request)
            : url.pathname.startsWith("/api/chats/")
              ? await historyHandler(request, chatId)
              : await datasetHandler(
                  request,
                  url.pathname.slice("/api/datasets/".length).split("/"),
                );
        requests.push({
          method: req.method ?? "GET",
          path: url.pathname,
          status: response.status,
        });
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } else if (url.pathname === "/guido-avatar.webp") {
        res.writeHead(200, { "Content-Type": "image/webp" });
        res.end(await readFile(path.join(app, "public/guido-avatar.webp")));
      } else if (url.pathname.startsWith("/api/creative/social-posts/")) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const bytes = Buffer.concat(chunks);
        const headers: Record<string, string> = {};
        for (const name of ["origin", "content-type", "idempotency-key"])
          if (typeof req.headers[name] === "string")
            headers[name] = req.headers[name] as string;
        const request = new Request(url, {
          method: req.method,
          headers,
          ...(bytes.length ? { body: bytes } : {}),
        });
        const pathParts = url.pathname
          .slice("/api/creative/social-posts/".length)
          .split("/");
        const response = await fixture.handle(request, pathParts);
        requests.push({
          method: req.method ?? "GET",
          path: url.pathname,
          status: response.status,
        });
        const responseBody = Buffer.from(await response.arrayBuffer());
        if (
          response.status === 202 &&
          req.method === "POST" &&
          pathParts[0] === "drafts" &&
          ["generate", "refine"].includes(pathParts[2] ?? "")
        ) {
          workerRuns++;
          const processedJobId = await fixture.worker.runOnce();
          const processed = processedJobId
            ? await pg.query<{
                id: string;
                state: string;
                error: string | null;
              }>(
                "SELECT id,state,error FROM social_post_draft_jobs WHERE id=$1",
                [processedJobId],
              )
            : { rows: [] };
          if (processed.rows[0]?.state !== "succeeded")
            errors.push(
              `Fixture worker ${processed.rows[0]?.state ?? "did not claim job"}: ${processed.rows[0]?.error ?? "unknown error"}`,
            );
        }
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(responseBody);
      } else if (url.pathname.startsWith("/fonts/")) {
        res.writeHead(200, { "Content-Type": "font/ttf" });
        res.end(
          await readFile(
            path.join(app, "public/fonts", path.basename(url.pathname)),
          ),
        );
      } else if (
        url.pathname === "/bundle.js" ||
        url.pathname === "/bundle.css"
      ) {
        const file = bundled.outputFiles.find((item: { path: string }) =>
          item.path.endsWith(url.pathname),
        );
        res.writeHead(200, {
          "Content-Type": url.pathname.endsWith(".css")
            ? "text/css"
            : "application/javascript",
        });
        res.end(file?.contents ?? "");
      } else if (url.pathname === "/favicon.ico") {
        res.writeHead(204);
        res.end();
      } else {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Post drafting browser proof</title><link rel="stylesheet" href="/bundle.css"><style>@font-face{font-family:Inter;src:url(/fonts/Inter-400.ttf)}@font-face{font-family:Inter;font-weight:600;src:url(/fonts/Inter-600.ttf)}*{box-sizing:border-box}body{margin:0;padding:28px;background:#fffdfa;font-family:Inter,Arial,sans-serif}#root{max-width:1120px;margin:0 auto}@media(max-width:600px){body{padding:16px}}</style><aside>Isolated browser harness · synthetic company/source fixtures · deterministic model adapter · zero provider calls</aside><div id="root"></div><script src="/bundle.js"></script></html>`,
        );
      }
    } catch (error) {
      errors.push(
        error instanceof Error ? (error.stack ?? error.message) : String(error),
      );
      res.writeHead(500);
      res.end("Browser fixture request failed.");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;

  const page = await browser.newPage({
    viewport: { width: 1440, height: 1000 },
  });
  page.on("pageerror", (error: Error) =>
    errors.push(error.stack ?? error.message),
  );
  page.on("console", (message: { type(): string; text(): string }) => {
    if (message.type() === "error") errors.push(message.text());
  });
  await page.goto(origin);
  if (chatMode) {
    await page.getByRole("textbox", { name: "Message Guido" }).waitFor();
    await page.getByRole("button", { name: "X post", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Message Guido" })
      .fill("Make launches easier to learn from");
    await page.screenshot({
      path: path.join(evidence, "01-chat-request.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await page.getByRole("link", { name: "Read post source 1" }).click();
    await page.screenshot({
      path: path.join(evidence, "02-chat-reference.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Draft this format" }).click();
  }
  await page
    .getByRole("heading", { name: "Make this format yours", exact: true })
    .waitFor();
  await page.getByRole("heading", { name: "Company writing rules" }).waitFor();
  assert.equal(await page.getByText(/Pilot model calls:/).count(), 1);
  const facts = page.locator('input[type="checkbox"]');
  await facts.nth(0).check();
  await facts.nth(1).check();
  await page
    .getByLabel("Who is this for?")
    .fill("Founders building small teams");
  await page
    .getByLabel("What do you want to say?")
    .fill("Make launches easier to learn from");
  await page
    .getByLabel("What should the reader do?")
    .fill("Try one smaller launch");
  await page
    .getByLabel("What should the reader remember?")
    .fill("Start small and learn");
  await page
    .getByLabel(
      "I confirm the selected company facts and this structure for the draft.",
    )
    .check();
  assert.equal(
    deterministicCalls,
    0,
    "No model adapter call should occur before submission.",
  );
  if (chatMode) {
    page.once(
      "dialog",
      (dialog: { dismiss: () => Promise<void> }) => void dialog.dismiss(),
    );
    await page.getByRole("button", { name: "Close drafting" }).click();
    assert.equal(
      await page.getByLabel("What do you want to say?").inputValue(),
      "Make launches easier to learn from",
    );
  }
  if (chatMode)
    await page.screenshot({
      path: path.join(evidence, "03-chat-context.png"),
      fullPage: true,
    });
  await page
    .getByRole("button", { name: "Save context and draft three alternatives" })
    .click();
  await page
    .getByText("Your alternatives are ready to review.", { exact: true })
    .waitFor({ timeout: 20000 });
  await page.getByLabel("Alternative 1 post text").waitFor();
  for (let slot = 1; slot <= 3; slot++)
    assert.equal(
      await page.getByLabel(`Alternative ${slot} post text`).inputValue(),
      variants[slot - 1],
    );
  assert.equal(
    workerRuns,
    1,
    "The queued job is processed by the injected worker.",
  );
  assert.ok(
    deterministicCalls >= 4,
    "Generator plus three checkers ran in the fixture adapter.",
  );
  await page.getByText("Draft breakdown", { exact: true }).first().waitFor();
  assert.equal(
    (await page.getByText("hook", { exact: true }).count()) >= 3,
    true,
  );
  assert.equal(
    (await page.getByText("takeaway", { exact: true }).count()) >= 3,
    true,
  );

  if (chatMode)
    await page.screenshot({
      path: path.join(evidence, "04-chat-alternatives.png"),
      fullPage: true,
    });
  await page.setViewportSize({ width: 390, height: 844 });
  const editedText =
    "Start with a calmer launch.\nLearn from one real customer first.";
  await page.getByLabel("Alternative 1 post text").fill(editedText);
  if (chatMode) {
    page.once(
      "dialog",
      (dialog: { dismiss: () => Promise<void> }) => void dialog.dismiss(),
    );
    await page.getByRole("button", { name: "Close drafting" }).click();
    assert.equal(
      await page.getByLabel("Alternative 1 post text").inputValue(),
      editedText,
    );
  }
  await page.getByRole("button", { name: "Save edit" }).first().click();
  await page
    .getByText("Text saved. Validate this revision before accepting it.")
    .waitFor();
  assert.equal(
    await page.getByLabel("Alternative 1 post text").inputValue(),
    editedText,
  );
  const focusByKeyboard = async (locator: ReturnType<typeof page.locator>) => {
    for (let tab = 0; tab < 100; tab++) {
      const focused = await locator.evaluate(
        (element: HTMLElement) => document.activeElement === element,
      );
      if (focused) {
        const outline = await locator.evaluate((element: HTMLElement) => {
          const style = getComputedStyle(element);
          return { style: style.outlineStyle, width: style.outlineWidth };
        });
        assert.equal(
          outline.style,
          "solid",
          "Keyboard focus is visibly outlined.",
        );
        assert.ok(Number.parseFloat(outline.width) >= 2);
        return;
      }
      await page.keyboard.press("Tab");
    }
    assert.fail("Keyboard navigation did not reach the requested control.");
  };

  const validateButton = page
    .getByRole("button", { name: "Validate this draft" })
    .first();
  await focusByKeyboard(validateButton);
  await page.keyboard.press("Enter");
  await page
    .getByText("Checked; ready for review", { exact: true })
    .first()
    .waitFor();
  await page.getByText(/Pilot model calls: 5 \/ 24/).waitFor();
  const mobileWidth = await page.evaluate(
    () => document.documentElement.scrollWidth,
  );
  assert.ok(
    mobileWidth <= 390,
    `Mobile page should not overflow horizontally (scrollWidth=${mobileWidth}).`,
  );
  await page.screenshot({
    path: path.join(evidence, "alternatives-mobile.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.getByText("Draft breakdown", { exact: true }).first().waitFor();

  const flattenedText =
    "Try a smaller experiment first. Let what you learn guide the next step.";
  await page.getByLabel("Alternative 2 post text").fill(flattenedText);
  await page.getByRole("button", { name: "Save edit" }).nth(1).click();
  await page
    .getByText("Text saved. Validate this revision before accepting it.")
    .waitFor();
  const secondValidateButton = page
    .getByRole("button", { name: "Validate this draft" })
    .nth(1);
  await focusByKeyboard(secondValidateButton);
  await page.keyboard.press("Enter");
  await page.getByText("Changes required", { exact: true }).waitFor();
  assert.equal(
    await page
      .getByRole("region", { name: "Draft alternatives" })
      .locator("article")
      .nth(1)
      .getByRole("button", { name: "Accept this draft" })
      .isDisabled(),
    true,
    "A flattened draft must not be accepted after validation.",
  );

  await page.getByRole("button", { name: "Accept this draft" }).first().click();
  await page.getByText("This exact text revision is accepted.").waitFor();
  await page.getByText("Accepted", { exact: true }).waitFor();

  const downloadExactText = async () => {
    const button = page.getByRole("button", { name: "Download text" }).first();
    await focusByKeyboard(button);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.keyboard.press("Enter"),
    ]);
    const downloadedPath = await download.path();
    assert.ok(downloadedPath, "The UI should produce a text download.");
    assert.equal(await readFile(downloadedPath, "utf8"), editedText);
  };
  await downloadExactText();
  await page.screenshot({
    path: path.join(evidence, "accepted-desktop.png"),
    fullPage: true,
  });

  await page.reload();
  if (chatMode) {
    await page.getByRole("link", { name: "Read post source 1" }).click();
    await page.getByRole("button", { name: "Draft this format" }).click();
  }
  await page
    .getByRole("heading", { name: "Make this format yours", exact: true })
    .waitFor();
  await page.getByText("Saved drafts (1)").click();
  await page
    .getByRole("button", { name: /Make launches easier to learn from/ })
    .click();
  await page.getByLabel("Alternative 1 post text").waitFor();
  assert.equal(
    await page.getByLabel("Alternative 1 post text").inputValue(),
    editedText,
  );
  await page.getByText("Accepted", { exact: true }).waitFor();
  await downloadExactText();
  await page.screenshot({
    path: path.join(evidence, "reloaded-desktop.png"),
    fullPage: true,
  });

  assert.equal(
    deterministicCalls,
    6,
    "Expected one generator, three job checkers and two manual checkers.",
  );
  assert.equal(workerRuns, 1);
  assert.deepEqual(errors, []);
  assert.ok(
    requests.some(
      (request) => request.path.endsWith("/accept") && request.status === 200,
    ),
  );
  assert.ok(
    requests.filter(
      (request) => request.path.endsWith("/export") && request.status === 200,
    ).length >= 2,
  );
  const persisted = await pg.query<{
    text: string;
    accepted_at: Date | null;
    validation: {
      passed?: boolean;
      structureFidelity?: { sections?: unknown[] };
    } | null;
  }>(
    "SELECT text,accepted_at,validation FROM social_post_draft_slots WHERE slot=1",
  );
  assert.equal(persisted.rows[0].text, editedText);
  assert.ok(persisted.rows[0].accepted_at);
  assert.equal(persisted.rows[0].validation?.passed, true);
  assert.equal(
    persisted.rows[0].validation?.structureFidelity?.sections?.length,
    2,
  );
  await writeFile(
    path.join(evidence, "result.json"),
    JSON.stringify(
      {
        status: "PASS",
        chatMode,
        chatBoundary: chatMode
          ? "Actual ChatThread, SDK transport, chat/history handlers, source selection, dataset reference handler and drafting UI. Chat repository, identity and library answer are fixtures; draft SQL and worker execute on PGlite. No live Clerk or external model calls."
          : undefined,
        boundary:
          "Actual PostDrafting React UI and production presentation handler/worker against PGlite identity, Brand Kit and dataset fixtures. Deterministic model adapter only; no provider calls or live identity.",
        checks: [
          "confirmed two Brand Kit facts and format",
          "rendered inside the production post-library CSS module scope",
          "generated and displayed three alternatives",
          "displayed reference and candidate structure breakdowns",
          "fit all alternatives and structure breakdowns at 390px without horizontal overflow",
          "edited and persisted exact slot text",
          "used keyboard focus-visible navigation and Enter to validate and export",
          "confirmed flattened one-line text is rejected and cannot be accepted",
          "accepted the exact validated revision",
          "downloaded exact accepted text before and after reload",
          "reloaded durable draft and acceptance state",
          "zero external provider calls",
        ],
        requests,
        acceptedText: persisted.rows[0].text,
        validation: persisted.rows[0].validation,
        deterministicModelCalls: deterministicCalls,
        responsiveViewportWidth: 390,
        mobileDocumentScrollWidth: mobileWidth,
        externalProviderCalls: 0,
        workerRuns,
      },
      null,
      2,
    ),
  );
  passed = true;
} finally {
  moduleLoader._load = originalModuleLoad;
  if (!passed)
    await writeFile(
      path.join(evidence, "failure.json"),
      JSON.stringify(
        { status: "FAIL", errors, requests, deterministicCalls, workerRuns },
        null,
        2,
      ),
    );
  await browser.close().catch(() => undefined);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pg.close().catch(() => undefined);
  await rm(temp, { recursive: true, force: true });
}
console.log(`Post drafting browser regression passed. Evidence: ${evidence}`);
