import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import type { AnswerSource, Intelligence, Observation } from "@repo/datasets";
import {
  createOpenAIIntelligence,
  type Database,
  DatasetService,
  DatasetWorker,
  localStore,
  mediaTools,
  type Row,
} from "@repo/datasets-infrastructure";
import { createDatasetHandler } from "../src/modules/datasets/handler";
import { parseDatasetJsonl } from "./dataset-jsonl-replay";

const app = fileURLToPath(new URL("..", import.meta.url));
const live = process.env.DATASET_LIVE_SMOKE === "true";
const jsonlPath = process.env.DATASET_JSONL_FILE;
const jsonlText = jsonlPath ? await readFile(jsonlPath, "utf8") : null;
const validatedRecords =
  jsonlText === null ? null : parseDatasetJsonl(jsonlText);
const selectedIndices = process.env.DATASET_JSONL_INDICES?.split(",").map(
  (value) => Number(value),
);
if (
  selectedIndices &&
  (!validatedRecords ||
    selectedIndices.length > 2 ||
    new Set(selectedIndices).size !== selectedIndices.length ||
    selectedIndices.some(
      (index) =>
        !Number.isInteger(index) ||
        index < 0 ||
        index >= validatedRecords.length,
    ))
)
  throw new Error("Choose at most two distinct valid JSONL record indices.");
const replay = selectedIndices
  ? selectedIndices
      .map((index) => validatedRecords?.[index])
      .filter((record): record is NonNullable<typeof record> => Boolean(record))
  : validatedRecords;
if (replay && replay.length > 2)
  throw new Error(
    "Browser smoke admits at most two posts to keep model calls bounded.",
  );
const inputHash =
  jsonlText === null
    ? null
    : createHash("sha256").update(jsonlText).digest("hex");
const videoSource = process.env.DATASET_VIDEO_FILE;
if (videoSource && (replay || !live))
  throw new Error(
    "Committed-video regression requires live AI and no JSONL replay.",
  );
const videoHash = videoSource
  ? createHash("sha256")
      .update(await readFile(videoSource))
      .digest("hex")
  : null;
if (
  videoSource &&
  videoHash !==
    "ced948f17ec97245db21a4ca9c7861444a1742deee0b90af268e4d95c08040fa"
)
  throw new Error("Expected the committed Git LFS X_posts_only.mp4 fixture.");
let providerAttempts = 0;
if (live && !process.env.OPENAI_API_KEY)
  throw new Error("Live smoke requires secure OpenAI credentials.");
const require = createRequire(process.env.PLAYWRIGHT_MODULE || import.meta.url);
const { chromium } = require("playwright");
const root = await mkdtemp(path.join(tmpdir(), "relay-e2e-"));
const evidence = path.resolve(
  process.env.DATASET_EVIDENCE_DIR ||
    path.join(app, "test-harness/artifacts/relay"),
);
await import("node:fs/promises").then(({ mkdir }) =>
  mkdir(evidence, { recursive: true }),
);
const pg = new PGlite({ extensions: { vector } });
const browser = await chromium.launch({ headless: true });
const server = createServer();
let origin = "";
try {
  await pg.waitReady;
  await pg.exec(
    await readFile(path.join(app, "drizzle/0002_wakeful_mongu.sql"), "utf8"),
  );
  type Conn = {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: Row[] }>;
  };
  const adapt = (conn: Conn): Database => ({
    query: async <T extends Row>(sql: string, params: unknown[] = []) =>
      (await conn.query(sql, params)).rows as T[],
    transaction: (fn) => pg.transaction((tx) => fn(adapt(tx))),
  });
  const db = adapt(pg),
    workspace = randomUUID(),
    user = "user_relay_fixture";
  await db.query(
    "INSERT INTO dataset_workspaces(id,name) VALUES($1,'X research · test fixture')",
    [workspace],
  );
  await db.query(
    "INSERT INTO dataset_memberships(workspace_id,user_id,role) VALUES($1,$2,'administrator')",
    [workspace, user],
  );
  const observed: Observation = {
    platform: "x",
    postType: "text",
    platformId: null,
    author: videoSource ? "Natalie Sportelli" : "Maya Chen",
    handle: videoSource ? "@N_Sportelli" : "@maya_fixture",
    body: videoSource
      ? "if you’re in your 20s right now choosing between going into venture or joining a startup: go build"
      : "A strong opening starts with a concrete detail. Tell readers what changed, then show them the lesson. Skip the vague promise.",
    publicationLabel: "2h",
    hashtags: [],
    links: [],
    metrics: [],
    mediaType: "none",
    completeness: "complete",
    incompleteReasons: [],
    threadComplete: null,
    relationship: null,
    evidence: [
      { frameId: "f000000", field: "body", confidence: null, box: null },
    ],
  };
  const patterns = {
    hook: "lesson",
    topic: "writing",
    niche: null,
    audience: null,
    tone: "direct",
    narrative: null,
    emotion: null,
    cta: null,
    format: "text",
    persuasion: null,
    explanation: "Concrete details introduce a writing lesson.",
  };
  const fixtureAi: Intelligence = {
    extract: async (frames) => ({
      value: (replay?.map((record) => record.observed) ?? [observed]).map(
        (observation) => ({
          ...observation,
          evidence: [
            {
              frameId: frames[0].id,
              field: "body",
              confidence: null,
              box: null,
            },
          ],
        }),
      ),
      model: "fixture/vision",
      promptVersion: "fixture",
    }),
    classify: async (observation) => ({
      value:
        replay?.find((record) => record.observed.body === observation.body)
          ?.patterns ?? patterns,
      model: "fixture/text",
      promptVersion: "fixture",
    }),
    embed: async () => ({ vector: [1, 0, 0], model: "fixture/embed" }),
    answer: async (_question, sources: AnswerSource[]) => ({
      value: {
        status: "answered",
        statements: [
          {
            text: replay
              ? sources[0].body
              : "The author recommends starting with a concrete detail, showing what changed, and ending with the lesson.",
            sourceIds: [sources[0].sourceId],
          },
        ],
      },
      model: "fixture/answer",
      promptVersion: "fixture",
      usage: { inputTokens: 30, outputTokens: 20 },
    }),
  };
  const baseAi = live
    ? createOpenAIIntelligence({
        apiKey: process.env.OPENAI_API_KEY as string,
        visionId: process.env.DATASET_VISION_MODEL || "gpt-6-luna",
        classificationId:
          process.env.DATASET_CLASSIFICATION_MODEL || "gpt-6-luna",
        embeddingId:
          process.env.DATASET_EMBEDDING_MODEL || "text-embedding-3-small",
        answerId: process.env.DATASET_ANSWER_MODEL || "gpt-6-luna",
        enabled: true,
      })
    : fixtureAi;
  const ai: Intelligence = {
    extract: async (...args) => {
      if (replay) return fixtureAi.extract(...args);
      if (live) providerAttempts++;
      return baseAi.extract(...args);
    },
    classify: async (...args) => {
      if (replay) return fixtureAi.classify(...args);
      if (live) providerAttempts++;
      return baseAi.classify(...args);
    },
    embed: async (...args) => {
      if (live) providerAttempts++;
      return baseAi.embed(...args);
    },
    answer: async (...args) => {
      assert.ok(baseAi.answer);
      if (live) providerAttempts++;
      return baseAi.answer(...args);
    },
  };
  const service = new DatasetService(
    db,
    localStore(path.join(root, "storage")),
    ai,
    live
      ? process.env.DATASET_EMBEDDING_MODEL || "text-embedding-3-small"
      : "fixture/embed",
    10,
  );
  const handler = createDatasetHandler({
    service: () => service,
    user: async () => user,
  });
  const pnpm = path.resolve(app, "../../node_modules/.pnpm");
  const esbuildDir = (await readdir(pnpm))
    .filter((name) => name.startsWith("esbuild@"))
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
  assert.ok(esbuildDir);
  const { build } = await import(
    pathToFileURL(
      path.join(pnpm, esbuildDir, "node_modules/esbuild/lib/main.js"),
    ).href
  );
  const bundle = await build({
    stdin: {
      contents:
        'import React from "react"; import {createRoot} from "react-dom/client"; import Workspace from "./src/components/datasets/workspace"; createRoot(document.getElementById("root")).render(<Workspace initialView="search" />);',
      resolveDir: app,
      loader: "tsx",
    },
    bundle: true,
    write: false,
    outfile: path.join(root, "bundle.js"),
    format: "iife",
    platform: "browser",
    jsx: "automatic",
    tsconfig: path.join(app, "tsconfig.json"),
    plugins: [
      {
        name: "fixture-next-link",
        setup(build: {
          onResolve: (
            options: { filter: RegExp },
            callback: () => { path: string; namespace: string },
          ) => void;
          onLoad: (
            options: { filter: RegExp; namespace: string },
            callback: (args: { path: string }) => {
              contents: string;
              loader: string;
              resolveDir: string;
            },
          ) => void;
        }) {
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
                ? 'export function useWorkspace(){return {status:"ready",actor:{id:"user_relay_fixture"},generation:1,selectedWorkspace:null,workspaces:[]}}'
                : 'import React from "react"; export default function Link({href,children,...props}) {return <a href={href} {...props}>{children}</a>}',
            loader: "jsx",
            resolveDir: app,
          }));
        },
      },
    ],
  });
  server.on("request", async (req, res) => {
    try {
      const pathname = new URL(req.url || "/", origin).pathname;
      if (pathname.startsWith("/api/datasets/")) {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        const body = Buffer.concat(chunks);
        const abort = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) abort.abort();
        });
        const response = await handler(
          new Request(origin + req.url, {
            method: req.method,
            headers: req.headers as Record<string, string>,
            body: body.length ? body : undefined,
            signal: abort.signal,
          }),
          pathname.slice("/api/datasets/".length).split("/"),
        );
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      } else if (pathname === "/bundle.js" || pathname === "/bundle.css") {
        const output = bundle.outputFiles.find((f: { path: string }) =>
          f.path.endsWith(pathname),
        );
        res.writeHead(200, {
          "Content-Type": pathname.endsWith("css")
            ? "text/css"
            : "application/javascript",
        });
        res.end(output?.contents);
      } else {
        res.writeHead(200, { "Content-Type": "text/html" });
        res.end(
          '<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Relay isolated E2E fixture</title><link rel="stylesheet" href="/bundle.css"><style>body{margin:0;background:#f1eee8}*{box-sizing:border-box}</style><div id="root"></div><script src="/bundle.js"></script></html>',
        );
      }
    } catch {
      res.writeHead(500);
      res.end("Harness request failed.");
    }
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  origin = `http://127.0.0.1:${address.port}`;
  const call = async (endpoint: string, method = "GET", body?: unknown) => {
    const response = await fetch(`${origin}/api/datasets/${endpoint}`, {
      method,
      headers: {
        origin,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    assert.ok(response.ok, `${endpoint}: ${JSON.stringify(result)}`);
    return result;
  };
  const page = await browser.newPage({
    viewport: { width: 1280, height: 900 },
  });
  const errors: string[] = [];
  page.on("pageerror", (error: Error) => errors.push(error.message));
  const escapeHtml = (text: string) =>
    text
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  const sourceObservations = replay?.map((record) => record.observed) ?? [
    observed,
  ];
  await page.setContent(
    `<html><body style="margin:0;background:white;font:20px Arial;color:#111"><main style="width:700px;margin:auto;border:1px solid #ddd;padding:24px"><header style="font-size:28px;border-bottom:1px solid #ddd;padding-bottom:12px">X &nbsp; Replay fixture</header>${sourceObservations.map((source) => `<article style="padding:16px 0;border-bottom:1px solid #ddd"><strong>${escapeHtml(source.author ?? "Unknown author")}</strong> <span style="color:#555">${escapeHtml(source.handle ?? "")}</span><p style="line-height:1.5;white-space:pre-wrap">${escapeHtml(source.body ?? "")}</p></article>`).join("")}</main></body></html>`,
  );
  const screenshot = path.join(root, "feed.png");
  await page.screenshot({ path: screenshot });
  const video = path.join(root, "feed.mp4");
  await promisify(execFile)(
    "ffmpeg",
    videoSource
      ? [
          "-nostdin",
          "-v",
          "error",
          "-i",
          videoSource,
          "-t",
          "1",
          "-an",
          "-r",
          "2",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          video,
        ]
      : [
          "-nostdin",
          "-v",
          "error",
          "-loop",
          "1",
          "-i",
          screenshot,
          "-t",
          "1",
          "-r",
          "2",
          "-c:v",
          "libx264",
          "-pix_fmt",
          "yuv420p",
          video,
        ],
    { timeout: 30000 },
  );
  const bytes = await readFile(video);
  const recording = await call("recordings", "POST", {
    workspaceId: workspace,
    filename: videoSource ? "X_posts_only-first-second.mp4" : "fixture.mp4",
    bytes: bytes.length,
    mediaType: "video/mp4",
    declaration: videoSource
      ? "User-authorized isolated ingestion test of a bounded excerpt of the committed source recording."
      : "Synthetic test fixture created for this integration check.",
  });
  await call(`recordings/${recording.id}/permissions`, "PUT", {
    expectedVersion: 1,
    permissions: {
      internalReview: "allowed",
      externalModel: "allowed",
      downstreamUse: "allowed",
    },
    reason: videoSource
      ? "User requested ingestion and RAG verification using their committed recording."
      : "Synthetic fixture owned by this test.",
  });
  const upload = await fetch(
    `${origin}/api/datasets/recordings/${recording.id}/upload`,
    { method: "PUT", headers: { origin }, body: bytes },
  );
  assert.equal(upload.status, 200);
  await call(`recordings/${recording.id}/complete`, "POST");
  const worker = new DatasetWorker(service, mediaTools(service.storage));
  for (let i = 0; i < 8 && (await worker.tick()); i++) {
    const failed = await db.query(
      "SELECT stage,error FROM dataset_jobs WHERE status IN ('failed','pending') AND error IS NOT NULL",
    );
    assert.deepEqual(
      failed,
      [],
      "No worker error or automatic retry allowed in smoke",
    );
  }
  const posts = await call(`posts?workspaceId=${workspace}`);
  if (videoSource) {
    assert.ok(
      posts.items.length >= 1,
      "Live vision extracts posts from the committed recording",
    );
    await writeFile(
      path.join(evidence, "extracted-posts.json"),
      JSON.stringify(posts, null, 2),
    );
  } else
    assert.equal(
      posts.items.length,
      sourceObservations.length,
      "Each supplied record enters the normal review queue",
    );
  const normalizeBody = (text: string) =>
    text.replaceAll("’", "'").replace(/\s+/g, " ").trim();
  const unapproved = await call("search", "POST", {
    workspaceId: workspace,
    query: "",
    mode: "keyword",
  });
  assert.deepEqual(
    unapproved.items,
    [],
    "JSONL replay does not make unreviewed posts searchable",
  );
  const beforeReviewAttempts = providerAttempts;
  const unapprovedAnswer = await call("answers", "POST", {
    workspaceId: workspace,
    question: "What do these posts recommend?",
    platform: "x",
    mode: "hybrid",
  });
  assert.equal(unapprovedAnswer.status, "insufficient_evidence");
  assert.equal(
    providerAttempts,
    beforeReviewAttempts,
    "Unreviewed JSONL never reaches a provider",
  );
  for (const source of sourceObservations) {
    const post = posts.items.find(
      (item: { observed: Observation }) =>
        normalizeBody(item.observed.body ?? "") ===
        normalizeBody(source.body ?? ""),
    );
    assert.ok(post, "Preserve each exported body exactly");
    assert.equal(post.observed.platform, "x");
    assert.equal(post.observed.completeness, "complete");
    assert.equal(
      post.state,
      "needs_review",
      "Export metadata must not bypass review",
    );
    if (!videoSource) assert.deepEqual(post.observed.metrics, source.metrics);
    await call(`posts/${post.id}/review`, "POST", {
      expectedRevision: post.revision_id,
      action: "approve",
      reason: videoSource
        ? "Compared Natalie Sportelli’s complete extracted post against the actual committed recording frame."
        : "Compared replayed observations with the supplied JSONL for isolated integration approval; this does not approve the original dataset.",
    });
  }
  for (let i = 0; i < 4 && (await worker.tick()); i++) {}
  const post = posts.items.find(
    (item: { observed: Observation }) =>
      normalizeBody(item.observed.body ?? "") ===
      normalizeBody(sourceObservations[0].body ?? ""),
  );
  assert.ok(post);
  const keyword = await call("search", "POST", {
    workspaceId: workspace,
    query:
      process.env.DATASET_KEYWORD_QUERY ??
      (videoSource
        ? "venture startup"
        : replay
          ? "weekly idea walk"
          : "concrete detail"),
    mode: "keyword",
    filters: { platform: "x" },
  });
  assert.equal(keyword.items.length, 1);
  const semantic = await call("search", "POST", {
    workspaceId: workspace,
    query:
      process.env.DATASET_SEMANTIC_QUERY ??
      (videoSource
        ? "Advice for young people weighing venture capital against a startup job"
        : replay
          ? "Finding new stories by taking a short walk outside"
          : "How to begin with a specific observation"),
    mode: "semantic",
    filters: { platform: "x" },
  });
  assert.ok(semantic.items.length > 0);
  if (replay && live) {
    if (process.env.DATASET_EXPECTED_SEMANTIC_POST_ID) {
      const expected = replay.find(
        (record) =>
          record.originalPostId ===
          process.env.DATASET_EXPECTED_SEMANTIC_POST_ID,
      );
      assert.ok(expected);
      assert.equal(semantic.items[0].observed.body, expected.observed.body);
    } else assert.match(semantic.items[0].observed.body, /weekly idea walk/);
  }
  const beforeEmpty = providerAttempts;
  const empty = await call("answers", "POST", {
    workspaceId: workspace,
    question: "quasarzzunmatched",
    mode: "keyword",
    platform: "x",
  });
  assert.equal(empty.status, "insufficient_evidence");
  assert.equal(
    providerAttempts,
    beforeEmpty,
    "Empty retrieval makes no provider call",
  );
  await page.goto(origin);
  assert.equal(
    await page
      .locator("main")
      .evaluate((node: Element) => getComputedStyle(node).paddingTop),
    "32px",
    "Production CSS modules are active",
  );
  await page
    .getByRole("button", { name: "Search", exact: true })
    .last()
    .click();
  await page.getByText(post.observed.body, { exact: true }).waitFor();
  await page.getByRole("button", { name: "Ask Relay", exact: true }).click();
  await page
    .getByLabel("What would you like to find out?")
    .fill(
      videoSource
        ? "What does Natalie Sportelli recommend for someone in their twenties choosing between venture capital and a startup job?"
        : replay
          ? (process.env.DATASET_QUESTION ??
            `What specific ideas or actions are described by ${replay.map((record) => record.observed.author ?? "the author").join(" and ")}? Summarize each separately.`)
          : "What does the author recommend for writing a strong opening?",
    );
  const answerHttp = page.waitForResponse((response: { url: () => string }) =>
    response.url().endsWith("/api/datasets/answers"),
  );
  await page
    .getByRole("button", { name: "Ask Relay", exact: true })
    .last()
    .click();
  const answerResponse = await answerHttp;
  assert.equal(answerResponse.status(), 200);
  const groundedAnswer = await answerResponse.json();
  assert.equal(groundedAnswer.status, "answered");
  for (const source of groundedAnswer.sources) {
    const matchingPost = posts.items.find(
      (item: { id: string }) => item.id === source.postId,
    );
    assert.ok(matchingPost);
    assert.equal(source.revisionId, matchingPost.revision_id);
    assert.equal(source.body, matchingPost.observed.body);
  }
  assert.ok(groundedAnswer.sources.length > 0);
  if (videoSource) {
    assert.match(
      groundedAnswer.statements
        .map((statement: { text: string }) => statement.text)
        .join(" "),
      /build/i,
    );
    assert.equal(groundedAnswer.sources.length, 1);
    assert.match(groundedAnswer.sources[0].author, /Natalie Sportelli/);
  }
  if (replay && live) {
    assert.equal(
      groundedAnswer.sources.length,
      2,
      "A question naming both authors must cite both source posts",
    );
    const answerText = groundedAnswer.statements
      .map((statement: { text: string }) => statement.text)
      .join(" ")
      .toLowerCase();
    const terms = process.env.DATASET_ANSWER_TERMS?.split(",") ?? [
      "daily",
      "walk",
    ];
    for (const term of terms)
      assert.ok(
        answerText.includes(term.toLowerCase()),
        `Answer must address ${term}`,
      );
  }
  await writeFile(
    path.join(evidence, "answer.json"),
    JSON.stringify(groundedAnswer, null, 2),
  );
  await page
    .getByRole("heading", { name: "Sources", exact: true })
    .waitFor({ timeout: 60000 });
  await page.getByRole("link", { name: "Read source 1" }).first().click();
  assert.equal(
    await page.locator("details").first().getAttribute("open"),
    "",
    "Citation opens the source excerpt",
  );
  await page
    .getByText(groundedAnswer.sources[0].body, { exact: true })
    .waitFor();
  await page.screenshot({
    path: path.join(evidence, "desktop.png"),
    fullPage: true,
  });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.equal(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
    false,
    "No mobile horizontal overflow",
  );
  await page.screenshot({
    path: path.join(evidence, "mobile.png"),
    fullPage: true,
  });
  assert.deepEqual(errors, []);
  const [budget] = await db.query(
    "SELECT calls,call_limit FROM dataset_budget WHERE workspace_id=$1",
    [workspace],
  );
  assert.ok(
    Number(budget.calls) <= (videoSource ? 10 : replay ? 9 : 7),
    "Bounded model calls through ingestion and answer",
  );
  const proof = {
    status: "VERIFIED",
    liveModels: live,
    database: "isolated PGlite with pgvector",
    identity: "fixture user, production handler",
    checks: [
      "real MP4 upload",
      "ffprobe validation",
      "OpenCV sampling",
      replay
        ? "JSONL observation replay into worker ingestion"
        : "X extraction",
      replay ? "existing exported patterns" : "classification",
      "unreviewed posts excluded without provider spend",
      "review approval",
      "embedding",
      "keyword and semantic search",
      "empty answer without spend",
      "browser search",
      "browser hybrid question",
      "cited answer",
      "source inspection",
      "desktop/mobile layout",
    ],
    input: videoSource
      ? {
          path: videoSource,
          sha256: videoHash,
          sourceCommit: "6d17469c5ad349054c394639ac24e74f3d71d62e",
          excerptStartSeconds: 0,
          excerptDurationSeconds: 1,
          extractedPosts: posts.items.length,
          reviewedPosts: 1,
        }
      : replay
        ? {
            path: jsonlPath,
            sha256: inputHash,
            validatedRecords: validatedRecords?.length,
            records: replay.length,
            selectedIndices,
            originalPostIds: replay.map((record) => record.originalPostId),
            sourceRef: process.env.DATASET_INPUT_REF ?? null,
          }
        : null,
    extractionMode: videoSource
      ? "live vision extraction on a one-second excerpt of the committed Git LFS recording"
      : replay
        ? "schema-validated JSONL replay adapter; no vision or classification provider calls"
        : "vision extraction",
    providerAttempts,
    allowanceUnits: budget.calls,
    callLimit: budget.call_limit,
  };
  await writeFile(
    path.join(evidence, "result.json"),
    JSON.stringify(proof, null, 2),
  );
  console.log(JSON.stringify(proof));
} finally {
  await browser.close();
  await new Promise<void>((done) => server.close(() => done()));
  await pg.close();
  await rm(root, { recursive: true, force: true });
}
