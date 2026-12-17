import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";
import { asPostgresJsTestDatabase } from "./pglite-test-driver";
import { PlanningPostgresRepository } from "./postgres-repository";

const fixture = vi.hoisted(() => ({
  database: undefined as AppDb | undefined,
  clerkUserId: "owner-media",
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!fixture.database) throw Error("owned_media_database_required");
    return fixture.database;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkUserId,
    sessionId: "controlled-media-session",
  }),
  currentUser: async () => null,
}));

const origin = "https://media.test.invalid";
const workspaceId = "10000000-0000-4000-8000-000000000041";
const ownerId = "20000000-0000-4000-8000-000000000041";
const memberId = "20000000-0000-4000-8000-000000000042";
const outsiderId = "20000000-0000-4000-8000-000000000043";
let engine: PGlite;
let routes: typeof import("@/app/api/planning/[...segments]/route");
beforeEach(async () => {
  vi.stubEnv("APP_ORIGIN", origin);
  engine = new PGlite();
  for (const migration of [
    "0000_create_users",
    "0001_sudden_salo",
    "0002_identity_foundation",
    "0003_brand",
    "0005_planning",
    "0006_creative",
    "0013_brand_demo_refresh_admission",
    "0060_planning_message_media_versions",
  ])
    await engine.exec(
      await readFile(
        new URL(`../../../../drizzle/${migration}.sql`, import.meta.url),
        "utf8",
      ),
    );
  // This mounted fixture uses the early modular migrations. The native suite
  // separately exercises the complete registered Pilot and media history.
  await engine.exec(`ALTER TABLE planning_requests ADD COLUMN pilot_protocol text,
  ADD COLUMN pilot_operation_id uuid, ADD COLUMN pilot_request_key uuid,
  ADD COLUMN pilot_request_digest text;`);
  fixture.database = asPostgresJsTestDatabase(
    drizzle(engine, { schema }) as unknown as AppDb,
  );
  for (const [id, subject] of [
    [ownerId, "owner-media"],
    [memberId, "member-media"],
    [outsiderId, "outsider-media"],
  ])
    await engine.query(
      "INSERT INTO users(id,email,clerk_user_id) VALUES($1,$2,$3)",
      [id, `${subject}@test.invalid`, subject],
    );
  await engine.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,'Chat references',$2)",
      [workspaceId, ownerId],
    );
    for (const id of [ownerId, memberId])
      await tx.query(
        "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
        [workspaceId, id],
      );
  });
  await engine.query(
    "INSERT INTO planning_threads(id,workspace_id,title,created_by) VALUES($1,$2,'Ideas',$3)",
    [threadId, workspaceId, memberId],
  );
  fixture.clerkUserId = "member-media";
  routes = await import("@/app/api/planning/[...segments]/route");
}, 30000);
afterEach(async () => {
  fixture.database = undefined;
  if (engine) await engine.close();
  vi.unstubAllEnvs();
});
const threadId = "31111abc-1111-4111-8111-a11111111111";
const route = (suffix = "") =>
  `${origin}/api/planning/threads/${threadId}/messages?workspaceId=${workspaceId}${suffix}`;
function send(
  body: Record<string, unknown>,
  key: string = randomUUID(),
  url = route(),
) {
  return routes.POST(
    new Request(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin,
        "sec-fetch-site": "same-origin",
        "idempotency-key": key,
      },
      body: JSON.stringify(body),
    }),
  );
}
async function page(suffix = "") {
  const response = await routes.GET(new Request(route(suffix)));
  expect(response.status, await response.clone().text()).toBe(200);
  expect(response.headers.get("cache-control")).toContain("no-store");
  return (await response.json()).data.items;
}
async function ready(
  input: {
    workspace?: string;
    bytes?: number;
    context?: string;
    mime?: string;
  } = {},
) {
  const id = randomUUID();
  await engine.query(
    `INSERT INTO creative_media
 (workspace_id,created_by,id,object_key,storage_version,context,declared_bytes,byte_size,mime,checksum_sha256,status,upload_state,quota_state,expires_at,version,width,height,duration_ms)
 VALUES($1,$2,$3,$4,'private-object-version',$5,$6,$6,$7,repeat('a',64),'ready','complete','committed',now(),3,100,100,2000)`,
    [
      input.workspace ?? workspaceId,
      ownerId,
      id,
      `private-original/${id}`,
      input.context ?? "library",
      input.bytes ?? 128,
      input.mime ?? "image/png",
    ],
  );
  return { id, version: 3 };
}
const submission = (mediaRefs: unknown) => ({
  intent: "general",
  text: "Keep this arrangement",
  mediaRefs,
});
async function proof() {
  return (
    await engine.query(
      `SELECT
 (SELECT next_sequence::int FROM planning_threads WHERE id=$1) AS next,
 (SELECT count(*)::int FROM planning_messages) AS messages,
 (SELECT count(*)::int FROM planning_message_media) AS links,
 (SELECT count(*)::int FROM planning_requests) AS requests,
 (SELECT count(*)::int FROM planning_idempotency) AS receipts,
 (SELECT count(*)::int FROM planning_request_attempts) AS attempts,
 (SELECT count(*)::int FROM identity_audit_events WHERE action='planning.message.created') AS audits`,
      [threadId],
    )
  ).rows[0];
}
describe("exact Creative references on workspace messages", () => {
  it("saves ordered versions once, reads both directions and does not dispatch or pin bytes", async () => {
    const still = await ready(),
      movie = await ready({ mime: "video/mp4", context: "composer" });
    const mediaRefs = [movie, still];
    const key = randomUUID();
    const response = await send(submission(mediaRefs), key);
    expect(response.status, await response.clone().text()).toBe(202);
    const result = (await response.json()).data;
    expect(result.request).toMatchObject({
      state: "unavailable",
      error_code: "MEDIA_CONTEXT_UNAVAILABLE",
    });
    const expected = [
      {
        ...movie,
        status: "ready",
        mediaType: "video",
        mimeType: "video/mp4",
        bytes: 128,
      },
      {
        ...still,
        status: "ready",
        mediaType: "image",
        mimeType: "image/png",
        bytes: 128,
      },
    ];
    expect(result.message.media).toEqual(expected);
    const retried = await send(submission(mediaRefs), key);
    expect((await retried.json()).data).toEqual({ ...result, changed: false });
    expect(result.changed).toBe(true);
    expect((await page())[0].media).toEqual(expected);
    expect((await page("&beforeSequence=2"))[0].media).toEqual(expected);
    expect(JSON.stringify(result)).not.toMatch(
      /private-original|private-object-version|signedUrl|checksum_sha256/,
    );
    const once = {
      next: 2,
      messages: 1,
      links: 2,
      requests: 1,
      receipts: 1,
      attempts: 0,
      audits: 1,
    };
    expect(await proof()).toEqual(once);
    expect((await send(submission([still, movie]), key)).status).toBe(409);
    expect(
      (await send(submission([movie, { ...still, version: 4 }]), key)).status,
    ).toBe(409);
    expect(
      (await send({ intent: "general", text: "Keep this arrangement" }, key))
        .status,
    ).toBe(409);
    expect(await proof()).toEqual(once);
    await engine.query(
      "UPDATE creative_media SET version=version+1 WHERE id=$1",
      [still.id],
    );
    await engine.query(
      "UPDATE creative_media SET status='archived' WHERE id=$1",
      [movie.id],
    );
    const unavailable = mediaRefs.map((ref) => ({
      ...ref,
      status: "unavailable",
    }));
    expect((await page())[0].media).toEqual(unavailable);
    const replay = await send(submission(mediaRefs), key);
    expect(replay.status).toBe(202);
    expect((await replay.json()).data).toMatchObject({
      message: { id: result.message.id, media: unavailable },
      request: { id: result.request.id },
      changed: false,
    });
    expect(await proof()).toEqual(once);
  });
});

async function currentRequest(id: string) {
  const repo = new PlanningPostgresRepository({
    async query<T>(statement: string, parameters: readonly unknown[] = []) {
      const { rows } = await engine.query<T>(statement, Array.from(parameters));
      return { rows };
    },
  });
  return repo.getRequestStatus(workspaceId, id);
}
const requestPath = (id: string, action: string) =>
  `${origin}/api/planning/requests/${id}/${action}?workspaceId=${workspaceId}`;

it("never offers or submits a text-only retry or cancellation for saved references", async () => {
  const pair = await ready();
  const result = await send(submission([pair]));
  expect(result.status).toBe(202);
  const { request } = (await result.json()).data;
  expect(await currentRequest(request.id)).toMatchObject({
    state: "unavailable",
    canRetry: false,
    canCancel: false,
    errorCode: "MEDIA_CONTEXT_UNAVAILABLE",
  });
  const before = await proof();
  for (const action of ["cancel", "retry"]) {
    const response = await send(
      {},
      randomUUID(),
      requestPath(request.id, action),
    );
    expect(response.status, await response.clone().text()).toBe(409);
    expect((await response.json()).error.code).toBe("CONFLICT");
    expect(await proof()).toEqual(before);
  }
});

it("validates strict refs before claim, including UUID aliases, payload bounds and competing context", async () => {
  const pair = await ready();
  const before = await proof();
  const refs = Array.from({ length: 11 }, () => ({
    id: randomUUID(),
    version: 1,
  }));
  for (const input of [
    null,
    [],
    {},
    [pair.id],
    [{ id: pair.id }],
    [{ ...pair, id: "not-media" }],
    [{ ...pair, preview: "private" }],
    [pair, pair],
    [pair, { id: pair.id.toUpperCase(), version: 2 }],
    refs,
    ...[null, 0, -1, 0.5, 2147483648, "3"].map((version) => [
      { ...pair, version },
    ]),
  ]) {
    const response = await send(submission(input));
    expect(response.status, await response.clone().text()).toBe(422);
  }
  for (const extra of [
    { datasetQuery: "search" },
    { brandRef: {} },
    { mediaIds: [pair.id] },
    { text: " " },
    { intent: "unknown" },
  ]) {
    expect((await send({ ...submission([pair]), ...extra })).status).toBe(422);
  }
  const oversized = await send({
    ...submission([pair]),
    text: "🚲".repeat(4600),
  });
  expect(oversized.status).toBe(413);
  expect(await proof()).toEqual(before);
});

it("locks only exact eligible workspace assets and rolls all state back on a rejected sibling", async () => {
  const good = await ready();
  const old = await ready(),
    archived = await ready(),
    badVideo = await ready({ mime: "video/mp4", context: "composer" });
  await engine.query(
    "UPDATE creative_media SET status='archived' WHERE id=$1",
    [archived.id],
  );
  await engine.query("UPDATE creative_media SET width=null WHERE id=$1", [
    badVideo.id,
  ]);
  const before = await proof(),
    key = randomUUID();
  for (const bad of [
    { id: randomUUID(), version: 1 },
    { ...old, version: old.version - 1 },
    archived,
    badVideo,
    await ready({ context: "pronunciation_audio", mime: "audio/mpeg" }),
    await ready({ bytes: 10 * 1024 * 1024 + 1 }),
    await ready({
      mime: "video/mp4",
      context: "demo_video",
      bytes: 50 * 1024 * 1024 + 1,
    }),
  ]) {
    const response = await send(submission([good, bad]), key);
    expect(response.status, await response.clone().text()).toBe(409);
    expect((await response.json()).error.code).toBe("CONFLICT");
    expect(await proof()).toEqual(before);
  }
  expect((await send(submission([good]), key)).status).toBe(202);
});

it("uses one durable receipt with no chat body across path and UUID spellings, then enforces current membership", async () => {
  const pair = await ready(),
    key = randomUUID();
  const alternate = route().replace(threadId, threadId.toUpperCase());
  const response = await send(
    submission([{ version: 3, id: pair.id.toUpperCase() }]),
    key,
    alternate,
  );
  expect(response.status).toBe(202);
  const data = (await response.json()).data;
  expect(data.message.media[0]).toMatchObject(pair);
  expect(
    (
      await engine.query(
        `SELECT expires_at='infinity'::timestamptz AS permanent,result FROM planning_idempotency`,
      )
    ).rows,
  ).toEqual([{ permanent: true, result: { id: data.message.id } }]);
  const receipt = await send(submission([pair]), key.toUpperCase());
  expect((await receipt.json()).data).toMatchObject({
    message: { id: data.message.id },
    changed: false,
  });
  const before = await proof();
  expect(
    (await send({ text: "plain", intent: "general" }, key, alternate)).status,
  ).toBe(409);
  fixture.clerkUserId = "owner-media";
  expect((await page())[0].media[0]).toMatchObject(pair);
  await engine.query(
    "DELETE FROM identity_memberships WHERE workspace_id=$1 AND user_id=$2",
    [workspaceId, memberId],
  );
  for (const user of ["member-media", "outsider-media"]) {
    fixture.clerkUserId = user;
    for (const denied of [
      await send(submission([pair]), key),
      await send(submission([pair])),
      await routes.GET(new Request(route())),
    ]) {
      expect([403, 404]).toContain(denied.status);
      expect(await denied.text()).not.toContain(pair.id);
    }
  }
  expect(await proof()).toEqual(before);
});

it("keeps a plain message independent and rejects reusing its key with media", async () => {
  const key = randomUUID(),
    body = { text: "A plain chat", intent: "campaign" };
  const plain = await send(body, key);
  expect(plain.status).toBe(202);
  const data = (await plain.json()).data;
  expect(data.message).not.toHaveProperty("media");
  expect(data.request.error_code).toBe("RUNNER_UNAVAILABLE");
  expect(
    (await send({ ...body, mediaRefs: [await ready()] }, key)).status,
  ).toBe(409);
  expect((await page())[0]).not.toHaveProperty("media");
  expect(await proof()).toMatchObject({ messages: 1, links: 0, receipts: 1 });
});

it("paginates whole messages before looking up repeated assets and distinct versions", async () => {
  const refs = await Promise.all(Array.from({ length: 10 }, () => ready()));
  const first = refs[0];
  const current = refs.map((ref, index) =>
    index === 0 ? { ...ref, version: 4 } : ref,
  );
  for (let n = 1; n <= 52; n++) {
    if (n === 4)
      await engine.query("UPDATE creative_media SET version=4 WHERE id=$1", [
        first.id,
      ]);
    const response = await send({
      ...submission(n < 4 ? refs : current),
      text: `Page row ${n}`,
    });
    expect(response.status, await response.clone().text()).toBe(202);
  }
  const last = await page();
  expect(last).toHaveLength(50);
  expect(last[0].text).toBe("Page row 3");
  expect(last.at(-1).text).toBe("Page row 52");
  const after = await page("&afterSequence=1");
  expect(after).toHaveLength(50);
  expect(after[0].text).toBe("Page row 2");
  expect(after.at(-1).text).toBe("Page row 51");
  const before = await page("&beforeSequence=3");
  expect(before).toHaveLength(2);
  for (const entry of [...before, ...after, ...last]) {
    expect(entry.media).toHaveLength(10);
    const stale = Number(entry.sequence) < 4;
    expect(entry.media[0]).toMatchObject(
      stale
        ? { ...first, status: "unavailable" }
        : { ...first, version: 4, status: "ready" },
    );
    expect(entry.media.slice(1).map((ref: { id: string }) => ref.id)).toEqual(
      refs.slice(1).map(({ id }) => id),
    );
    if (stale)
      expect(Object.keys(entry.media[0]).sort()).toEqual([
        "id",
        "status",
        "version",
      ]);
  }
  expect(await proof()).toMatchObject({
    messages: 52,
    links: 520,
    requests: 52,
    receipts: 52,
    attempts: 0,
    audits: 52,
  });
}, 60000);

it("rolls back links, receipt, sequence and request when the ordinary audit cannot be stored", async () => {
  const pair = await ready(),
    key = randomUUID();
  await engine.exec(`CREATE FUNCTION reject_media_audit() RETURNS trigger AS $$
 BEGIN
 IF NEW.action='planning.message.created' THEN RAISE EXCEPTION 'private-audit-cannot-commit'; END IF;
 RETURN NEW;
 END; $$ LANGUAGE plpgsql;
 CREATE TRIGGER reject_media_audit BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION reject_media_audit();`);
  const before = await proof();
  const failed = await send(submission([pair]), key);
  expect(failed.status).toBeGreaterThanOrEqual(500);
  expect(await failed.text()).not.toMatch(
    /private-audit-cannot-commit|private-original|Keep this arrangement/,
  );
  expect(await proof()).toEqual(before);
  await engine.exec("DROP TRIGGER reject_media_audit ON identity_audit_events");
  expect((await send(submission([pair]), key)).status).toBe(202);
  expect(await proof()).toMatchObject({
    messages: 1,
    links: 1,
    receipts: 1,
    audits: 1,
  });
});

const oldOperation = `thread.${threadId.toUpperCase()}.message.create`;
it("an unexpired pre-deploy mixed-case plain receipt replays and rejects attempted conversion", async () => {
  const key = randomUUID(),
    plain = { text: "earlier plain", intent: "campaign" };
  const accepted = await send(plain, key);
  const receipt = (await accepted.json()).data;
  await engine.query("UPDATE planning_idempotency SET operation=$1", [
    oldOperation,
  ]);
  const current = await send(plain, key);
  expect((await current.json()).data).toMatchObject({
    changed: false,
    message: { id: receipt.message.id },
  });
  expect(
    (await send({ ...plain, mediaRefs: [await ready()] }, key)).status,
  ).toBe(409);
  expect(await proof()).toMatchObject({
    audits: 1,
    messages: 1,
    requests: 1,
    receipts: 1,
  });
});
it("a fresh current plain receipt survives Pilot enablement after expiry of a mixed-case legacy operation", async () => {
  const key = randomUUID(),
    plain = { text: "same message", intent: "general" };
  vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "false");
  const old = (await (await send(plain, key)).json()).data;
  await engine.query(
    "UPDATE planning_idempotency SET operation=$1,created_at=now()-interval '25 hours',expires_at=now()-interval '1 hour'",
    [oldOperation],
  );
  const current = (await (await send(plain, key)).json()).data;
  expect(current.message.id).not.toBe(old.message.id);
  expect(current.changed).toBe(true);
  vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "true");
  const replay = await send(plain, key);
  expect(replay.status, await replay.clone().text()).toBe(202);
  const result = (await replay.json()).data;
  expect(result).toMatchObject({
    changed: false,
    message: { id: current.message.id },
  });
});
it("a recycled different plain message stays replayable despite legacy case alias after Pilot enablement", async () => {
  const key = randomUUID(),
    plain = { text: "current plain", intent: "general" };
  vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "false");
  expect((await send({ ...plain, text: "old plain" }, key)).status).toBe(202);
  await engine.query(
    "UPDATE planning_idempotency SET operation=$1,created_at=now()-interval '25 hours',expires_at=now()-interval '1 hour'",
    [oldOperation],
  );
  const current = (await (await send(plain, key)).json()).data;
  expect(current.changed).toBe(true);
  vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "true");
  const replay = await send(plain, key);
  expect(replay.status, await replay.clone().text()).toBe(202);
  expect((await replay.json()).data).toMatchObject({
    changed: false,
    message: { id: current.message.id },
  });
});
it("boundaries still apply to an exact replay and read after ready metadata disappears", async () => {
  const key = randomUUID(),
    image = await ready({ bytes: 10 * 1024 * 1024 }),
    video = await ready({
      context: "composer",
      mime: "video/quicktime",
      bytes: 50 * 1024 * 1024,
    });
  vi.stubEnv("PLANNING_RELAY_PILOT_ADMISSION_ENABLED", "true");
  const body = submission([image, video]);
  const r = await send(body, key);
  expect(r.status, await r.clone().text()).toBe(202);
  const id = (await r.json()).data.message.id;
  await engine.query("UPDATE creative_media SET width=4097 WHERE id=$1", [
    video.id,
  ]);
  await engine.query("DELETE FROM creative_media WHERE id=$1", [image.id]);
  expect((await page())[0].media).toEqual(
    [image, video].map((a) => ({ ...a, status: "unavailable" })),
  );
  const receipt = await send(body, key);
  expect((await receipt.json()).data).toMatchObject({
    changed: false,
    message: {
      id,
      media: [image, video].map((a) => ({ ...a, status: "unavailable" })),
    },
  });
  expect((await send(body)).status).toBe(409);
  expect(await proof()).toMatchObject({
    messages: 1,
    requests: 1,
    links: 2,
    attempts: 0,
    audits: 1,
    receipts: 1,
  });
});
it("same UUID key belongs to each authorized actor and cannot expose the other actor's result", async () => {
  const key = randomUUID(),
    body = submission([await ready()]);
  const first = (await (await send(body, key)).json()).data;
  fixture.clerkUserId = "owner-media";
  const other = (await (await send(body, key)).json()).data;
  expect(other.changed).toBe(true);
  expect(other.message.id).not.toBe(first.message.id);
  fixture.clerkUserId = "member-media";
  expect((await (await send(body, key)).json()).data).toMatchObject({
    changed: false,
    message: { id: first.message.id },
  });
  expect(await proof()).toMatchObject({
    messages: 2,
    requests: 2,
    links: 2,
    attempts: 0,
    audits: 2,
    receipts: 2,
  });
});
