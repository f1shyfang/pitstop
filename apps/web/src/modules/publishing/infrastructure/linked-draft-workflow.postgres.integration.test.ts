import { randomUUID } from "node:crypto";
import { type SQL, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb, AppTx } from "@/lib/db";
import type { GeneratedOutputStoragePort } from "@/modules/creative/application/generated-output-storage";
import {
  createDeletionNativeDatabase,
  createDeletionWorkspace,
  type DeletionDatabase,
  mutationRequest,
} from "@/modules/creative/infrastructure/generated-output-deletion.native-fixture";
import {
  configureLinkedWorkflow,
  linkedCaption,
  linkedData,
  linkedRequest,
  observeProducedObjectReads,
  produceLinkedSource,
} from "./linked-draft-workflow.test-fixture";

import {
  configureGeneratedTikTokTransport,
  connectGeneratedTikTokAccount,
} from "./tiktok-generated-content.test-fixture";

const bound = vi.hoisted(() => ({
  database: undefined as AppDb | undefined,
  clerkUserId: "",
  fetch: undefined as typeof fetch | undefined,
  storage: undefined as GeneratedOutputStoragePort | undefined,
  errors: [] as string[],
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!bound.database) throw Error("owned_linked_database_required");
    return new Proxy(bound.database, {
      get(target, key, receiver) {
        const value = Reflect.get(target, key, receiver);
        if (key !== "transaction") return value;
        return (...args: unknown[]) =>
          (Reflect.apply(value, target, args) as Promise<unknown>).catch(
            (error: unknown) => {
              const e = error as {
                message?: string;
                cause?: { message?: string; code?: string };
              };
              bound.errors.push(`${e.message} ${e.cause?.message}`);
              console.info(
                "W06 actual transaction error",
                JSON.stringify({
                  message: e.message,
                  causeMessage: e.cause?.message,
                  causeCode: e.cause?.code,
                }),
              );
              throw error;
            },
          );
      },
    });
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: bound.clerkUserId,
    sessionId: "owned-linked-native",
  }),
}));
vi.mock(
  "@/modules/creative/infrastructure/providers/replicate-provider",
  async (original) => {
    const real =
      await original<
        typeof import("@/modules/creative/infrastructure/providers/replicate-provider")
      >();
    return {
      ...real,
      createReplicateProviderFromEnv: () =>
        new real.ReplicateGenerationProvider({
          apiToken: "controlled-native-token",
          manualUncertaintyReconciliation: true,
          models: [
            {
              key: "replicate-video",
              version: "c".repeat(64),
              operation: "video",
              allowedOptionKeys: [],
            },
          ],
          fetch: bound.fetch,
        }),
    };
  },
);
vi.mock(
  "@/modules/creative/infrastructure/media/r2-generated-output-storage",
  async (original) => ({
    ...(await original<object>()),
    createR2GeneratedOutputStorageFromEnv: () => bound.storage,
  }),
);
// Existing controlled tiny-byte/probe boundary; no decoder/live-media claim.
vi.mock(
  "@/modules/creative/infrastructure/media/configured-media-probe",
  () => ({
    createConfiguredMediaProbe: () => ({
      inspect: async (_bytes: Uint8Array, mime: string) => ({
        kind: "video",
        mime,
        width: 16,
        height: 16,
        durationMs: 1000,
      }),
    }),
  }),
);
const url = process.env.CREATIVE_DELETION_TEST_DATABASE_URL;
if (process.env.CREATIVE_DELETION_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit_linked_workflow_native_URL_required");
const native = url ? describe : describe.skip;
native("genuine ready video to same linked draft workflow", () => {
  let db: DeletionDatabase;
  let transport: ReturnType<typeof configureLinkedWorkflow>;
  beforeEach(async () => {
    if (!url) throw Error("explicit_URL");
    bound.errors = [];
    transport = configureLinkedWorkflow();
    db = await createDeletionNativeDatabase(url);
    bound.database = db.database;
    bound.fetch = transport.fetch;
    bound.storage = transport.generation.storage;
    vi.resetModules();
  }, 120000);
  afterEach(async () => {
    bound.database = undefined;
    bound.fetch = undefined;
    bound.storage = undefined;
    if (db) await db.close();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }, 30000);

  type Source = Awaited<ReturnType<typeof produceLinkedSource>>;
  const source = () =>
    produceLinkedSource(
      db,
      (id) => {
        bound.clerkUserId = id;
      },
      transport,
    );
  const payload = (f: Source, key = randomUUID()) => ({
    requestKey: key,
    caption: f.caption,
    creativeVersionId: f.variantId,
    mediaId: f.mediaId,
    assetVersion: f.assetVersion,
  });
  async function save(f: Source, key = randomUUID()) {
    const route = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
    );
    return route.POST(linkedRequest(f.id, "drafts", payload(f, key)));
  }
  async function detail(f: Source, id: string) {
    const route = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route"
    );
    return route.GET(linkedRequest(f.id, `drafts/${id}`));
  }
  async function patch(f: Source, id: string, body: unknown) {
    const route = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/[draftId]/route"
    );
    return route.PATCH(linkedRequest(f.id, `drafts/${id}`, body, "PATCH"));
  }
  function reviewBody(
    f: Source,
    draft?: { id: string; expectedRevision: number },
  ) {
    return {
      requestKey: randomUUID(),
      ...(draft ? { draft } : {}),
      creativeVersionId: f.variantId,
      mediaId: f.mediaId,
      assetVersion: f.assetVersion,
      campaignId: null,
      accountId: f.accountId,
      mode: "youtube_shorts",
      caption: f.caption,
      audience: "public",
      disclosures: ["synthetic_media"],
      providerOptions: { madeForKids: false, notifySubscribers: false },
      localDateTime: new Date(Date.now() + 3000).toISOString().slice(0, 19),
      timeZone: "UTC",
    };
  }
  async function review(f: Source, body: unknown) {
    const route = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
    );
    return route.POST(linkedRequest(f.id, "placements/review", body));
  }
  async function confirm(f: Source, body: unknown) {
    const route = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/confirm/route"
    );
    return route.POST(linkedRequest(f.id, "placements/confirm", body));
  }
  async function financial(f: Source) {
    const result: Record<string, unknown> = {};
    for (const table of [
      "creative_jobs",
      "creative_quotes",
      "creative_generation_receipts",
      "billing_pilot_creative_operations",
      "billing_pilot_generated_output_allocations",
      "billing_pilot_generated_output_effects",
    ]) {
      result[table] = JSON.parse(
        String(
          (
            await db.client`SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS value FROM ${db.client(table)} t WHERE workspace_id=${f.id}`
          )[0].value,
        ),
      );
    }
    return result;
  }
  async function initialEditor(f: Source, id: string) {
    const route = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/[placementId]/editor/route"
    );
    return linkedData(
      await route.GET(linkedRequest(f.id, `placements/${id}/editor`)),
    );
  }

  async function cancelReview(f: Source, input: unknown) {
    const route = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/cancel/route"
    );
    return route.POST(linkedRequest(f.id, "placements/cancel", input));
  }

  async function expectLocalReviewOnly(f: Source) {
    for (const table of [
      "publishing_reviews",
      "publishing_jobs",
      "publishing_attempts",
      "publishing_operation_headers",
      "publishing_pilot_post_operations",
      "publishing_allowance_reservations",
      "publishing_settlements",
      "publishing_feed_events",
      "creative_distribution_retentions",
    ]) {
      expect(
        await db.client`SELECT 1 FROM ${db.client(table)} WHERE workspace_id=${f.id}`,
        table,
      ).toHaveLength(0);
    }
    expect(
      await db.client`SELECT used::text, held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`,
    ).toEqual([{ used: "0", held: "0" }]);
    expect(transport.publicationCalls).toHaveLength(0);
  }

  it("filters current calendar state before paging and rechecks membership for each continuation", async () => {
    const f = await source();
    const before = await financial(f);
    const start = Date.now() + 3600000;
    const at = (minutes: number) =>
      new Date(start + minutes * 60000).toISOString();
    const place = async (minutes: number) =>
      (
        await linkedData(
          await review(f, {
            ...reviewBody(f),
            localDateTime: at(minutes).slice(0, 19),
          }),
        )
      ).placementId as string;
    const cancel = async (placementId: string) => {
      expect(
        await linkedData(
          await cancelReview(f, {
            requestKey: randomUUID(),
            placementId,
            expectedRevision: 1,
            expectedState: "draft",
          }),
        ),
      ).toEqual({ placementId, revision: 1, state: "cancelled" });
    };
    const first = await place(0);
    await cancel(first);
    const second = await place(1);
    const third = await place(2);
    const calls = transport.generation.storageRequests.length;
    const calendar = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/calendar/route"
    );
    const read = (state?: string, cursor?: string) => {
      const params = new URLSearchParams({
        from: at(-1),
        to: at(3),
        timezone: "UTC",
        limit: "1",
      });
      if (state) params.append("state", state);
      if (cursor) params.append("cursor", cursor);
      return calendar.GET(linkedRequest(f.id, `calendar?${params}`));
    };
    const all = await linkedData(await read());
    expect(all).not.toHaveProperty("state");
    expect(all.items).toMatchObject([
      { placementId: first, state: "cancelled" },
    ]);
    expect(all.nextCursor).toEqual(expect.any(String));
    const drafts = await linkedData(await read("draft"));
    expect(drafts).toMatchObject({
      state: "draft",
      nextCursor: expect.any(String),
      items: [{ placementId: second, state: "draft", revision: 1 }],
    });
    const next = () => read("draft", drafts.nextCursor);
    const last = {
      state: "draft",
      nextCursor: null,
      items: [{ placementId: third, state: "draft", revision: 1 }],
    };
    expect(await linkedData(await next())).toMatchObject(last);
    expect((await read("cancelled", drafts.nextCursor)).status).toBe(400);
    expect((await read(undefined, drafts.nextCursor)).status).toBe(400);
    expect((await read("draft", all.nextCursor)).status).toBe(400);
    const member = await createDeletionWorkspace(db);
    bound.clerkUserId = member.actor.clerkUserId;
    expect((await next()).status).toBe(404);
    await db.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.id},${member.actor.userId})`;
    expect(await linkedData(await next())).toMatchObject(last);
    await db.client`DELETE FROM identity_memberships WHERE workspace_id=${f.id} AND user_id=${member.actor.userId}`;
    expect((await next()).status).toBe(404);
    bound.clerkUserId = f.actor.clerkUserId;
    await cancel(third);
    expect(await linkedData(await next())).toMatchObject({
      state: "draft",
      items: [],
      nextCursor: null,
    });
    const cancelled = await linkedData(await read("cancelled"));
    expect(cancelled).toMatchObject({
      state: "cancelled",
      items: [{ placementId: first, state: "cancelled" }],
      nextCursor: expect.any(String),
    });
    expect(
      await linkedData(await read("cancelled", cancelled.nextCursor)),
    ).toMatchObject({
      state: "cancelled",
      items: [{ placementId: third, state: "cancelled" }],
      nextCursor: null,
    });
    expect(await financial(f)).toEqual(before);
    expect(transport.generation.storageRequests).toHaveLength(calls);
    await expectLocalReviewOnly(f);
  }, 90000);

  it("abandons an initial direct review after reload with member replay, exact history and no dispatch", async () => {
    const f = await source();
    const before = await financial(f);
    const command = {
      ...reviewBody(f),
      localDateTime: new Date(Date.now() + 3600000).toISOString().slice(0, 19),
    };
    const approved = await linkedData(await review(f, command));
    const id = approved.placementId;
    const cancel = {
      requestKey: randomUUID(),
      placementId: id,
      expectedRevision: 1,
      expectedState: "draft",
    };
    const times = async () =>
      db.client`SELECT released_at::text,media_id,revision FROM publishing_review_retentions WHERE workspace_id=${f.id} AND placement_id=${id}`;
    const snapshot = async () =>
      db.client`SELECT to_jsonb(s) AS value FROM publishing_placement_snapshots s WHERE workspace_id=${f.id} AND placement_id=${id}`;
    const original = await snapshot();
    expect(original).toHaveLength(1);
    const receipts = () =>
      db.client`SELECT command_digest,response FROM publishing_commands WHERE workspace_id=${f.id} AND command_key=${cancel.requestKey}`;
    const audits = () =>
      db.client`SELECT actor_user_id FROM identity_audit_events WHERE workspace_id=${f.id} AND action='publishing.placement.changed' AND target_id=${id} AND metadata->>'state'='cancelled'`;
    const mediaCalls = transport.generation.storageRequests.length;
    vi.stubEnv("PUBLISHING_RESCHEDULE_ENABLED", "true");
    vi.resetModules();
    const reopened = await initialEditor(f, id);
    expect(reopened).toMatchObject({
      revision: 1,
      state: "draft",
      canCancel: true,
      canReschedule: false,
      initialApproval: {
        digest: approved.digest,
        expiresAt: approved.expiresAt,
        creativeVersionId: f.variantId,
        madeForKids: false,
        notifySubscribers: false,
        duplicateRiskCount: 0,
        campaignId: null,
      },
    });
    expect(JSON.stringify(reopened)).not.toMatch(
      /objectVersion|immutableObjectVersion|executionApprovalId|requestKey|accountSourceVersion|provenanceApprovalDigest|warningDigest/i,
    );
    expect(await initialEditor(f, id)).toEqual(reopened);
    expect(await times()).toEqual([
      { released_at: null, media_id: f.mediaId, revision: 1 },
    ]);
    const member = await createDeletionWorkspace(db);
    bound.clerkUserId = member.actor.clerkUserId;
    expect((await cancelReview(f, cancel)).status).toBe(404);
    expect((await cancelReview({ ...f, id: member.id }, cancel)).status).toBe(
      404,
    );
    await db.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.id},${member.actor.userId})`;
    const memberEditor = await initialEditor(f, id);
    expect(memberEditor.canCancel).toBe(true);
    expect(memberEditor).not.toHaveProperty("initialApproval");
    expect(
      (
        await confirm(f, {
          requestKey: randomUUID(),
          placementId: id,
          expectedRevision: 1,
          reviewDigest: approved.digest,
        })
      ).status,
    ).toBe(403);
    expect(
      (await cancelReview(f, { ...cancel, expectedRevision: 2 })).status,
    ).toBe(409);
    expect(
      (await cancelReview(f, { ...cancel, expectedState: undefined })).status,
    ).toBe(409);
    expect(
      (await cancelReview(f, { ...cancel, expectedState: "scheduled" })).status,
    ).toBe(409);
    expect(await receipts()).toHaveLength(0);
    expect(await audits()).toHaveLength(0);
    await expectLocalReviewOnly(f);
    vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", "");
    vi.stubEnv("PUBLISHING_RESCHEDULE_ENABLED", "");
    vi.resetModules();
    const first = await linkedData(await cancelReview(f, cancel));
    expect(first).toEqual({ placementId: id, revision: 1, state: "cancelled" });
    const released = await times();
    expect(released).toEqual([
      { released_at: expect.any(String), media_id: f.mediaId, revision: 1 },
    ]);
    expect(await linkedData(await cancelReview(f, cancel))).toEqual(first);
    expect(
      (await cancelReview(f, { ...cancel, expectedRevision: 2 })).status,
    ).toBe(409);
    expect(
      (await cancelReview(f, { ...cancel, requestKey: randomUUID() })).status,
    ).toBe(409);
    bound.clerkUserId = f.actor.clerkUserId;
    expect((await cancelReview(f, cancel)).status).toBe(409);
    vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", "owned-deletion-native");
    vi.resetModules();
    expect(
      (
        await confirm(f, {
          placementId: id,
          expectedRevision: 1,
          requestKey: randomUUID(),
          reviewDigest: approved.digest,
        })
      ).status,
    ).toBe(409);
    expect(await initialEditor(f, id)).toMatchObject({
      state: "cancelled",
      canCancel: false,
      canReschedule: false,
    });
    const at = Date.parse(approved.snapshot.scheduledAt);
    const query = new URLSearchParams({
      from: new Date(at - 1000).toISOString(),
      to: new Date(at + 1000).toISOString(),
      timezone: "UTC",
    });
    const calendar = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/calendar/route"
    );
    const page = await linkedData(
      await calendar.GET(linkedRequest(f.id, `calendar?${query}`)),
    );
    expect(page.items).toMatchObject([
      { placementId: id, state: "cancelled", revision: 1 },
    ]);
    await db.client`DELETE FROM identity_memberships WHERE workspace_id=${f.id} AND user_id=${member.actor.userId}`;
    bound.clerkUserId = member.actor.clerkUserId;
    expect((await cancelReview(f, cancel)).status).toBe(404);
    expect(await receipts()).toEqual([
      { command_digest: expect.any(String), response: first },
    ]);
    expect(await audits()).toEqual([{ actor_user_id: member.actor.userId }]);
    expect(await snapshot()).toEqual(original);
    expect(await times()).toEqual(released);
    expect(await financial(f)).toEqual(before);
    expect(transport.generation.storageRequests).toHaveLength(mediaCalls);
    await expectLocalReviewOnly(f);
  }, 90000);

  it("withdraws a single unconfirmed approval when the exact local media hold has been released", async () => {
    const f = await source();
    const before = await financial(f);
    const opened = await linkedData(
      await review(f, {
        ...reviewBody(f),
        localDateTime: new Date(Date.now() + 3600000)
          .toISOString()
          .slice(0, 19),
      }),
    );
    const id = opened.placementId;
    const current = await initialEditor(f, id);
    expect(current.initialApproval.digest).toBe(opened.digest);
    // Release only the actual review hold, without altering the command or source.
    const released =
      await db.client`UPDATE publishing_review_retentions SET released_at=clock_timestamp()
      WHERE workspace_id=${f.id} AND placement_id=${id} AND revision=${current.revision} AND released_at IS NULL RETURNING revision`;
    expect(released).toHaveLength(1);
    const next = await initialEditor(f, id);
    expect(next).toMatchObject({
      state: "draft",
      canCancel: true,
      canReschedule: false,
    });
    expect(next).not.toHaveProperty("initialApproval");
    expect(
      (
        await confirm(f, {
          requestKey: randomUUID(),
          placementId: id,
          expectedRevision: current.revision,
          reviewDigest: current.initialApproval.digest,
        })
      ).status,
    ).toBe(409);
    await expectLocalReviewOnly(f);
    expect(
      (
        await cancelReview(f, {
          requestKey: randomUUID(),
          placementId: id,
          expectedRevision: current.revision,
          expectedState: "draft",
        })
      ).status,
    ).toBe(200);
    expect(await financial(f)).toEqual(before);
    await expectLocalReviewOnly(f);
  }, 90000);

  it("fences an earlier initial review cancellation when confirmation wins on the same revision", async () => {
    const f = await source();
    const before = await financial(f);
    const opened = await linkedData(
      await review(f, {
        ...reviewBody(f),
        localDateTime: new Date(Date.now() + 3600000)
          .toISOString()
          .slice(0, 19),
      }),
    );
    const id = opened.placementId;
    const editor = await initialEditor(f, id);
    expect(editor).toMatchObject({
      state: "draft",
      revision: 1,
      canCancel: true,
      initialApproval: { digest: opened.digest, expiresAt: opened.expiresAt },
    });
    await expectLocalReviewOnly(f);
    const stale = {
      placementId: id,
      expectedState: editor.state,
      expectedRevision: editor.revision,
      requestKey: randomUUID(),
    };
    const confirmed = await linkedData(
      await confirm(f, {
        requestKey: randomUUID(),
        placementId: id,
        expectedRevision: editor.revision,
        reviewDigest: editor.initialApproval.digest,
      }),
    );
    expect(confirmed).toMatchObject({
      state: "scheduled",
      revision: editor.revision,
    });
    const postState = async () => ({
      rows: await db.client`SELECT p.state,p.current_revision,j.status,o.state AS operation FROM publishing_placements p JOIN publishing_jobs j ON j.placement_id=p.id AND j.workspace_id=p.workspace_id JOIN publishing_pilot_post_operations o ON o.workspace_id=p.workspace_id AND o.placement_id=p.id WHERE p.workspace_id=${f.id} AND p.id=${id}`,
      usage:
        await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`,
      holds:
        await db.client`SELECT to_jsonb(r) AS value FROM creative_distribution_retentions r WHERE workspace_id=${f.id} AND placement_id=${id}`,
    });
    const scheduled = await postState();
    expect(await initialEditor(f, id)).not.toHaveProperty("initialApproval");
    expect(scheduled.rows).toHaveLength(1);
    expect(scheduled.holds).toHaveLength(1);
    expect(scheduled.usage).toEqual([{ used: "0", held: "1" }]);
    const result = await cancelReview(f, stale);
    expect(result.status).toBe(409);
    expect(await postState()).toEqual(scheduled);
    expect(
      await db.client`SELECT 1 FROM publishing_commands WHERE workspace_id=${f.id} AND command_key=${stale.requestKey}`,
    ).toHaveLength(0);
    expect(await financial(f)).toEqual(before);
    expect(transport.publicationCalls).toHaveLength(0);
  }, 90000);

  async function queuedWorkspaceCommands(
    f: Source,
    commands: Array<() => Promise<Response>>,
  ) {
    const rows: Promise<Response>[] = [];
    const waitForWriters = async (pid: number, count: number) => {
      const end = Date.now() + 5000;
      do {
        const [row] = await db.client`WITH RECURSIVE waiting(pid) AS (
          SELECT ${pid}::int
          UNION SELECT a.pid FROM pg_stat_activity a JOIN waiting w ON w.pid=ANY(pg_blocking_pids(a.pid)) WHERE a.datname=current_database()
        ) SELECT count(*)::int - 1 AS n FROM waiting`;
        if (row.n >= count) return;
        await new Promise((resolve) => setTimeout(resolve, 15));
      } while (Date.now() < end);
      throw Error(
        "Expected both placement writers in the workspace lock queue",
      );
    };
    try {
      await db.client.begin(async (tx) => {
        const [gate] =
          await tx`SELECT pg_backend_pid() AS pid FROM identity_workspaces WHERE id=${f.id} FOR UPDATE`;
        for (const start of commands) {
          const response = start();
          response.catch(() => {});
          rows.push(response);
          await waitForWriters(gate.pid, rows.length);
        }
      });
    } finally {
      await Promise.allSettled(rows);
    }
    return Promise.all(rows);
  }

  it("replays one caption creation across source promotion, first review and local cancellation", async () => {
    const f = await source();
    const before = await financial(f);
    const drafts = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
    );
    const input = { requestKey: randomUUID(), caption: "Working caption" };
    const create = () => drafts.POST(linkedRequest(f.id, "drafts", input));
    const [created, replayed] = await queuedWorkspaceCommands(f, [
      create,
      create,
    ]);
    const saved = await linkedData(created);
    expect(saved).toMatchObject({ state: "draft", revision: 1 });
    expect(await linkedData(replayed)).toEqual(saved);
    const id = saved.id;
    const audit = () =>
      db.client`SELECT metadata->>'state' AS state FROM identity_audit_events WHERE workspace_id=${f.id} AND target_id=${id} AND action='publishing.placement.changed'`;
    expect(await audit()).toEqual([{ state: "draft" }]);
    expect(
      await db.client`SELECT p.id FROM publishing_placements p JOIN publishing_commands c ON c.workspace_id=p.workspace_id AND c.command_key=p.request_key AND c.command_digest=p.request_digest WHERE p.workspace_id=${f.id} AND p.request_key=${input.requestKey} AND c.response->>'id'=p.id::text`,
    ).toEqual([{ id }]);
    expect(
      (
        await patch(f, id, {
          ...payload(f, input.requestKey),
          expectedRevision: 1,
        })
      ).status,
    ).toBe(409);
    const attached = await linkedData(
      await patch(f, id, { ...payload(f), expectedRevision: 1 }),
    );
    expect(attached).toEqual({ id, state: "draft", revision: 2 });
    const reviewed = await linkedData(
      await review(f, {
        ...reviewBody(f, { id, expectedRevision: 2 }),
        localDateTime: new Date(Date.now() + 3600000)
          .toISOString()
          .slice(0, 19),
      }),
    );
    expect(reviewed).toMatchObject({ placementId: id, revision: 3 });
    expect(await initialEditor(f, id)).toMatchObject({
      state: "draft",
      revision: 3,
      canCancel: true,
      canReschedule: false,
    });
    expect(await linkedData(await create())).toEqual(saved);
    const cancel = {
      requestKey: randomUUID(),
      placementId: id,
      expectedRevision: 3,
      expectedState: "draft",
    };
    const result = await linkedData(await cancelReview(f, cancel));
    expect(result).toEqual({
      placementId: id,
      revision: 3,
      state: "cancelled",
    });
    const after = await audit();
    expect(await linkedData(await create())).toEqual(saved);
    expect(await linkedData(await cancelReview(f, cancel))).toEqual(result);
    expect(await audit()).toEqual(after);
    expect(
      await db.client`SELECT id,state,current_revision FROM publishing_placements WHERE workspace_id=${f.id}`,
    ).toEqual([{ id, state: "cancelled", current_revision: 3 }]);
    expect(
      await db.client`SELECT revision,released_at IS NOT NULL AS released FROM publishing_review_retentions WHERE workspace_id=${f.id} AND placement_id=${id}`,
    ).toEqual([{ revision: 3, released: true }]);
    expect(
      await db.client`SELECT command_key FROM publishing_commands WHERE workspace_id=${f.id}`,
    ).toHaveLength(4);
    await expectLocalReviewOnly(f);
    expect(await financial(f)).toEqual(before);
  }, 90000);

  it.each(["cancel", "confirm"])(
    "serializes a first edited linked review when %s reaches the workspace first",
    async (winner) => {
      const f = await source(),
        before = await financial(f);
      const saved = await linkedData(await save(f));
      const edited = await linkedData(
        await patch(f, saved.id, { ...payload(f), expectedRevision: 1 }),
      );
      expect(edited).toMatchObject({ id: saved.id, revision: 2 });
      const opened = await linkedData(
        await review(f, {
          ...reviewBody(f, { id: saved.id, expectedRevision: 2 }),
          localDateTime: new Date(Date.now() + 3600000)
            .toISOString()
            .slice(0, 19),
        }),
      );
      const id = opened.placementId;
      const reloaded = await initialEditor(f, id);
      expect(reloaded).toMatchObject({
        state: "draft",
        revision: 3,
        canCancel: true,
        canReschedule: false,
        initialApproval: { digest: opened.digest, expiresAt: opened.expiresAt },
      });
      const cancel = {
        requestKey: randomUUID(),
        placementId: id,
        expectedRevision: 3,
        expectedState: "draft",
      };
      const approval = {
        requestKey: randomUUID(),
        placementId: id,
        expectedRevision: reloaded.revision,
        reviewDigest: reloaded.initialApproval.digest,
      };
      const startCancel = () => cancelReview(f, cancel),
        startConfirm = () => confirm(f, approval);
      const [accepted, refused] = await queuedWorkspaceCommands(
        f,
        winner === "cancel"
          ? [startCancel, startConfirm]
          : [startConfirm, startCancel],
      );
      expect((await linkedData(accepted)).state).toBe(
        winner === "cancel" ? "cancelled" : "scheduled",
      );
      expect(refused.status).toBe(409);
      const actions =
        await db.client`SELECT command_key FROM publishing_commands
      WHERE workspace_id=${f.id} AND command_key IN (${cancel.requestKey},${approval.requestKey})`;
      expect(actions).toEqual([
        {
          command_key:
            winner === "cancel" ? cancel.requestKey : approval.requestKey,
        },
      ]);
      if (winner === "cancel") await expectLocalReviewOnly(f);
      else {
        expect(
          await db.client`SELECT status FROM publishing_jobs WHERE workspace_id=${f.id} AND placement_id=${id}`,
        ).toEqual([{ status: "ready" }]);
        expect(
          await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`,
        ).toEqual([{ used: "0", held: "1" }]);
        expect(
          await db.client`SELECT released_at FROM creative_distribution_retentions WHERE workspace_id=${f.id} AND placement_id=${id}`,
        ).toEqual([{ released_at: null }]);
      }
      expect(await financial(f)).toEqual(before);
      expect(transport.publicationCalls).toHaveLength(0);
    },
    90000,
  );

  async function additionalDestination(f: Source) {
    // Connect another controlled channel through the actual OAuth and slot
    // producers. Both accounts have their own candidate and selection proof.
    const subject = `second-linked-${randomUUID()}`;
    const secondFetch: typeof fetch = async (input, init) => {
      const url = new URL(input instanceof Request ? input.url : String(input));
      if (
        url.origin === "https://www.googleapis.com" &&
        url.pathname === "/youtube/v3/channels"
      )
        return Response.json({
          items: [{ id: subject, snippet: { title: "Second owned channel" } }],
        });
      return transport.fetch(input, init);
    };
    vi.stubGlobal("fetch", secondFetch);
    try {
      const { requireActor } = await import("@/lib/auth/actor");
      const { createDefaultPilotOAuthConnections } = await import(
        "./pilot-oauth-runtime"
      );
      const api = createDefaultPilotOAuthConnections();
      const actor = await requireActor();
      const flow = await api.start(actor, f.id, "youtube", {
        mode: "connect",
        requestKey: randomUUID(),
      });
      const state = new URL(flow.authorizationUrl).searchParams.get("state");
      if (!state) throw Error("missing_second_channel_state");
      await api.callback(actor, "youtube", {
        state,
        code: "controlled-second-code",
      });
      const choices = await api.candidates(actor, f.id, flow.flowId);
      const second = await api.select(actor, f.id, flow.flowId, {
        providerSubject: subject,
        expectedFlowRevision: choices.revision,
      });
      expect(second.accountId).not.toBe(f.accountId);
      return second.accountId;
    } finally {
      vi.stubGlobal("fetch", transport.fetch);
    }
  }

  it("rechecks the real clock when a single post reservation crosses its scheduled time", async () => {
    const f = await source();
    const before = await financial(f);
    const opened = await linkedData(
      await review(f, {
        ...reviewBody(f),
        localDateTime: new Date(Date.now() + 12000).toISOString().slice(0, 19),
      }),
    );
    const command = {
      requestKey: randomUUID(),
      placementId: opened.placementId,
      expectedRevision: opened.revision,
      reviewDigest: opened.digest,
    };
    // A sequence records that admission reached the wait even when AppTx rolls back.
    await db.client.unsafe(`CREATE SEQUENCE ${db.namespace}.w06_observed_wait;
      CREATE FUNCTION ${db.namespace}.w06_reserve_wait() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE due timestamptz;
      BEGIN
        SELECT scheduled_at INTO STRICT due FROM publishing_placement_snapshots
          WHERE workspace_id=NEW.workspace_id AND placement_id=NEW.placement_id AND revision=1;
        IF due <= clock_timestamp() OR due > clock_timestamp()+interval '15 seconds' THEN
          RAISE EXCEPTION 'unexpected_wait_window';
        END IF;
        PERFORM pg_sleep(GREATEST(0,extract(epoch FROM due-clock_timestamp())) + 0.05);
        IF clock_timestamp() >= due THEN PERFORM nextval('${db.namespace}.w06_observed_wait'); END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER w06_reserve_wait AFTER INSERT ON publishing_pilot_post_operations FOR EACH ROW
        EXECUTE FUNCTION ${db.namespace}.w06_reserve_wait();`);
    try {
      const response = await confirm(f, command);
      expect(await db.client`SELECT is_called FROM w06_observed_wait`).toEqual([
        { is_called: true },
      ]);
      expect(response.status, JSON.stringify(await response.json())).toBe(400);
      await expectLocalReviewOnly(f);
      expect(
        await db.client`SELECT state,approved_digest FROM publishing_placements WHERE workspace_id=${f.id} AND id=${opened.placementId}`,
      ).toEqual([{ state: "draft", approved_digest: null }]);
      expect(
        await db.client`SELECT 1 FROM publishing_commands WHERE workspace_id=${f.id} AND command_key=${command.requestKey}`,
      ).toHaveLength(0);
      expect(await financial(f)).toEqual(before);
    } finally {
      await db.client.unsafe(
        "DROP TRIGGER w06_reserve_wait ON publishing_pilot_post_operations; DROP FUNCTION w06_reserve_wait(); DROP SEQUENCE w06_observed_wait;",
      );
    }
  }, 120000);

  async function confirmWithWait(
    f: Source,
    command: { requestKey: string },
    waitMinutes: number,
  ) {
    // Preserve every real read and write. Simulate a long wait only on the
    // database clock read after the receipt is written, before transaction exit.
    const dialect = new PgDialect();
    let advanced = 0;
    const withDelay = <T>(
      run: (tx: AppTx) => Promise<T>,
      options?: Parameters<AppDb["transaction"]>[1],
    ) =>
      db.database.transaction(
        (tx) =>
          run(
            new Proxy(tx, {
              get(target, key, receiver) {
                const value = Reflect.get(target, key, receiver);
                if (key !== "execute") return value;
                return async (statement: SQL) => {
                  if (
                    dialect.sqlToQuery(statement).sql ===
                    "select clock_timestamp() as now"
                  ) {
                    const delayed = await target.execute(sql`
                SELECT clock_timestamp() + make_interval(mins => ${waitMinutes}::int) AS now
                WHERE EXISTS (SELECT 1 FROM publishing_commands
                  WHERE workspace_id=${f.id}::uuid AND command_key=${command.requestKey})
                AND EXISTS (SELECT 1 FROM publishing_pilot_post_operations WHERE workspace_id=${f.id}::uuid)`);
                    if (delayed.length) {
                      advanced += 1;
                      return delayed;
                    }
                  }
                  return target.execute(statement);
                };
              },
            }),
          ),
        options,
      );
    bound.database = new Proxy(db.database, {
      get(target, key, receiver) {
        return key === "transaction"
          ? withDelay
          : Reflect.get(target, key, receiver);
      },
    });

    try {
      const response = await confirm(f, command);
      return { response, advanced };
    } finally {
      bound.database = db.database;
    }
  }

  it.each([
    { boundary: "scheduled instant", minutes: 5, wait: 6, status: 400 },
    { boundary: "review expiry", minutes: 30, wait: 16, status: 409 },
  ])(
    "rolls back every single approval effect at the final $boundary and preserves replay",
    async ({ minutes, wait, status }) => {
      const f = await source();
      const before = await financial(f);
      const reviewed = await linkedData(
        await review(f, {
          ...reviewBody(f),
          localDateTime: new Date(Date.now() + minutes * 60000)
            .toISOString()
            .slice(0, 19),
        }),
      );
      const command = {
        requestKey: randomUUID(),
        placementId: reviewed.placementId,
        expectedRevision: reviewed.revision,
        reviewDigest: reviewed.digest,
      };
      const delayed = await confirmWithWait(f, command, wait);
      expect(
        delayed.response.status,
        JSON.stringify(await delayed.response.json()),
      ).toBe(status);
      expect(delayed.advanced).toBe(1);
      await expectLocalReviewOnly(f);
      expect(
        await db.client`SELECT p.state,p.approved_digest,r.released_at FROM publishing_placements p
      JOIN publishing_review_retentions r ON r.workspace_id=p.workspace_id AND r.placement_id=p.id AND r.revision=p.current_revision
      WHERE p.workspace_id=${f.id} AND p.id=${command.placementId}`,
      ).toEqual([{ state: "draft", approved_digest: null, released_at: null }]);
      expect(
        await db.client`SELECT 1 FROM publishing_commands WHERE workspace_id=${f.id} AND command_key=${command.requestKey}`,
      ).toHaveLength(0);
      expect(
        await db.client`SELECT 1 FROM identity_audit_events WHERE workspace_id=${f.id} AND (action='publishing.post.confirmed' OR
      action='publishing.placement.changed' AND metadata->>'state'='scheduled')`,
      ).toHaveLength(0);
      const accepted = await linkedData(await confirm(f, command));
      expect(accepted).toMatchObject({
        state: "scheduled",
        placementId: command.placementId,
      });
      const replay = await confirmWithWait(f, command, 60);
      expect(await linkedData(replay.response)).toEqual(accepted);
      expect(replay.advanced).toBe(0);
      expect(
        await db.client`SELECT id FROM publishing_jobs WHERE workspace_id=${f.id}`,
      ).toEqual([{ id: accepted.jobId }]);
      expect(
        await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`,
      ).toEqual([{ used: "0", held: "1" }]);
      expect(await financial(f)).toEqual(before);
      expect(transport.publicationCalls).toHaveLength(0);
    },
    180000,
  );

  it("rejects a group if the first creator approval expires during final writes", async () => {
    const tiktok = configureGeneratedTikTokTransport(transport);
    bound.fetch = tiktok.fetch;
    const owner = await createDeletionWorkspace(db);
    bound.clerkUserId = owner.actor.clerkUserId;
    const account = await connectGeneratedTikTokAccount(owner, tiktok.subject);
    const f = await produceLinkedSource(
      db,
      (id) => {
        bound.clerkUserId = id;
      },
      transport,
      { owner, accountId: account.accountId },
    );
    const secondAccount = await additionalDestination(f);
    vi.stubGlobal("fetch", tiktok.fetch);
    const [accountVersion] =
      await db.client`SELECT revision::text FROM publishing_accounts WHERE workspace_id=${f.id} AND id=${account.accountId}`;
    const creator = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/accounts/[accountId]/tiktok-creator-review/route"
    );
    const creatorReceipt = await linkedData(
      await creator.POST(
        linkedRequest(
          f.id,
          `accounts/${account.accountId}/tiktok-creator-review`,
          {
            requestKey: randomUUID(),
            expectedAccountRevision: accountVersion.revision,
          },
        ),
      ),
    );
    const localDateTime = new Date(Date.now() + 30 * 60000)
      .toISOString()
      .slice(0, 19);
    const left = await linkedData(
      await review(f, {
        ...reviewBody(f),
        localDateTime,
        mode: "tiktok_direct",
        providerOptions: {
          disableComments: true,
          disableDuet: true,
          disableStitch: true,
        },
        tiktokDirectConsent: {
          creatorReceiptId: creatorReceipt.receiptId,
          creatorReceiptDigest: creatorReceipt.digest,
          privacyLevel: "PUBLIC_TO_EVERYONE",
          allowComment: false,
          allowDuet: false,
          allowStitch: false,
          commercialContent: false,
          brandOrganic: false,
          brandContent: false,
          musicUsageConfirmed: true,
          brandedContentTermsConfirmed: false,
        },
      }),
    );
    const right = await linkedData(
      await review(f, {
        ...reviewBody(f),
        accountId: secondAccount,
        localDateTime,
      }),
    );
    const command = {
      requestKey: randomUUID(),
      consent: true,
      destinations: [left, right].map((row) => ({
        placementId: row.placementId,
        expectedRevision: row.revision,
        reviewDigest: row.digest,
      })),
    };
    const { response: expired, advanced } = await confirmWithWait(
      f,
      command,
      6,
    );
    expect(advanced).toBe(1);
    expect(expired.status, JSON.stringify(await expired.json())).toBe(409);
    const [facts] = await db.client`SELECT
      (SELECT count(*)::int FROM publishing_placements WHERE workspace_id=${f.id} AND state='scheduled') AS scheduled,
      (SELECT count(*)::int FROM publishing_reviews WHERE workspace_id=${f.id}) AS reviews,
      (SELECT count(*)::int FROM publishing_jobs WHERE workspace_id=${f.id}) AS jobs,
      (SELECT count(*)::int FROM publishing_pilot_post_operations WHERE workspace_id=${f.id}) AS operations,
      (SELECT count(*)::int FROM publishing_review_retentions WHERE workspace_id=${f.id} AND released_at IS NULL) AS pending,
      (SELECT count(*)::int FROM publishing_commands WHERE workspace_id=${f.id} AND command_key=${command.requestKey}) AS receipts,
      (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${f.id} AND action='publishing.post.confirmed') AS audits,
      (SELECT held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts') AS held`;
    expect(facts).toMatchObject({
      scheduled: 0,
      reviews: 0,
      jobs: 0,
      operations: 0,
      pending: 2,
      receipts: 0,
      audits: 0,
      held: "0",
    });
    expect(
      (await linkedData(await confirm(f, command))).placements,
    ).toHaveLength(2);
  }, 180000);

  it("confirms reviewed destinations together and keeps cancellation and admission independent", async () => {
    const f = await source();
    const secondAccount = await additionalDestination(f);
    const generation = await financial(f);
    const at = new Date(Date.now() + 300000).toISOString().slice(0, 19);
    const makeReview = async (accountId: string, time = at) =>
      linkedData(
        await review(f, { ...reviewBody(f), accountId, localDateTime: time }),
      );
    const item = (row: {
      placementId: string;
      revision: number;
      digest: string;
    }) => ({
      placementId: row.placementId,
      expectedRevision: row.revision,
      reviewDigest: row.digest,
    });
    const left = await makeReview(f.accountId);
    const same = await makeReview(f.accountId);
    const right = await makeReview(secondAccount);
    const command = {
      requestKey: randomUUID(),
      consent: true,
      destinations: [item(left), item(right)],
    };
    const observed = async () => {
      const [facts] = await db.client`
        SELECT
        (SELECT count(*)::int FROM publishing_placements WHERE workspace_id=${f.id} AND state='scheduled') AS scheduled,
        (SELECT count(*)::int FROM publishing_reviews WHERE workspace_id=${f.id}) AS approved,
        (SELECT count(*)::int FROM publishing_jobs WHERE workspace_id=${f.id}) AS jobs,
        (SELECT count(*)::int FROM publishing_pilot_post_operations WHERE workspace_id=${f.id}) AS operations,
        (SELECT count(*)::int FROM publishing_review_retentions WHERE workspace_id=${f.id} AND released_at IS NULL) AS pending,
        (SELECT count(*)::int FROM publishing_commands WHERE workspace_id=${f.id} AND command_key=${command.requestKey}) AS receipts,
        (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${f.id} AND action='publishing.post.confirmed') AS audits,
        (SELECT held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts') AS held`;
      return facts;
    };
    const original = await observed();
    expect(original).toMatchObject({
      scheduled: 0,
      approved: 0,
      jobs: 0,
      operations: 0,
      pending: 3,
      receipts: 0,
      audits: 0,
      held: "0",
    });
    expect(
      (await confirm(f, { ...command, destinations: [item(left), item(same)] }))
        .status,
    ).toBe(409);
    expect(await observed()).toEqual(original);
    // The second destination fails after the first admission. The enclosing
    // AppTx must undo approvals, active holds, jobs, audits and Pilot units.
    expect(
      (
        await confirm(f, {
          ...command,
          destinations: [
            item(left),
            { ...item(right), reviewDigest: "f".repeat(64) },
          ],
        })
      ).status,
    ).toBe(409);
    expect(await observed()).toEqual(original);
    expect(
      await db.client`SELECT placement_id FROM creative_distribution_retentions WHERE workspace_id=${f.id} AND released_at IS NULL`,
    ).toHaveLength(0);
    const responses = await Promise.all([
      confirm(f, command),
      confirm(f, command),
    ]);
    const accepted = await linkedData(responses[0]);
    expect(await linkedData(responses[1])).toEqual(accepted);
    expect(accepted.placements).toEqual(
      [left, right].map((r) => ({
        placementId: r.placementId,
        revision: r.revision,
        state: "scheduled",
        scheduledAt: r.snapshot.scheduledAt,
        jobId: expect.any(String),
      })),
    );
    expect(accepted.placements[0].jobId).not.toBe(accepted.placements[1].jobId);
    expect(await observed()).toMatchObject({
      scheduled: 2,
      approved: 2,
      jobs: 2,
      operations: 2,
      pending: 1,
      receipts: 1,
      audits: 2,
      held: "2",
    });
    expect(
      (
        await confirm(f, {
          ...command,
          destinations: [item(right), item(left)],
        })
      ).status,
    ).toBe(409);
    expect(
      (await confirm(f, { ...command, requestKey: randomUUID() })).status,
    ).toBe(409);
    expect(
      (await confirm(f, { requestKey: command.requestKey, ...item(left) }))
        .status,
    ).toBe(409);
    expect(transport.publicationCalls).toEqual([]);
    const cancel = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/cancel/route"
    );
    const cancelled = await linkedData(
      await cancel.POST(
        linkedRequest(f.id, "placements/cancel", {
          requestKey: randomUUID(),
          placementId: right.placementId,
          expectedRevision: right.revision,
        }),
      ),
    );
    expect(cancelled.state).toBe("cancelled");
    expect(await observed()).toMatchObject({
      scheduled: 1,
      operations: 2,
      held: "1",
      receipts: 1,
    });
    vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", "");
    expect(await linkedData(await confirm(f, command))).toEqual(accepted);
    expect(await observed()).toMatchObject({
      scheduled: 1,
      operations: 2,
      held: "1",
      receipts: 1,
    });
    expect(await financial(f)).toEqual(generation);
    const foreign = await createDeletionWorkspace(db);
    bound.clerkUserId = foreign.actor.clerkUserId;
    expect((await confirm(f, command)).status).toBe(404);
    bound.clerkUserId = f.actor.clerkUserId;
    await db.client.begin(async (tx) => {
      await tx`SELECT id FROM identity_workspaces WHERE id=${f.id} FOR UPDATE`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.id},${foreign.actor.userId})`;
      await tx`UPDATE identity_workspaces SET owner_user_id=${foreign.actor.userId} WHERE id=${f.id}`;
      await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.id} AND user_id=${f.actor.userId}`;
    });
    expect((await confirm(f, command)).status).toBe(404);
  }, 180000);

  it("keeps a published sibling and fails only the remaining destination after the review author leaves", async () => {
    const f = await source();
    const other = await additionalDestination(f);
    const replacement = await createDeletionWorkspace(db);
    bound.clerkUserId = f.actor.clerkUserId;
    const { publishDistributionRevision } = await import(
      "./generated-content-revision.test-fixture"
    );
    const first = await linkedData(await review(f, reviewBody(f)));
    const second = await linkedData(
      await review(f, {
        ...reviewBody(f),
        accountId: other,
        localDateTime: new Date(Date.now() + 20000).toISOString().slice(0, 19),
      }),
    );
    const command = {
      requestKey: randomUUID(),
      consent: true,
      destinations: [first, second].map((r) => ({
        placementId: r.placementId,
        expectedRevision: r.revision,
        reviewDigest: r.digest,
      })),
    };
    const confirmed = await linkedData(await confirm(f, command));
    expect(
      confirmed.placements.map((p: { placementId: string }) => p.placementId),
    ).toEqual([first.placementId, second.placementId]);
    const published = await publishDistributionRevision(
      db,
      f,
      transport,
      first,
      f.caption,
    );
    const calls = transport.publicationCalls.length;
    const balances = async () => [
      ...(await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`),
    ];
    expect(await balances()).toEqual([{ used: "1", held: "1" }]);

    await db.client.begin(async (tx) => {
      await tx`SELECT id FROM identity_workspaces WHERE id=${f.id} FOR UPDATE`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.id},${replacement.actor.userId})`;
      await tx`UPDATE identity_workspaces SET owner_user_id=${replacement.actor.userId} WHERE id=${f.id}`;
      await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.id} AND user_id=${f.actor.userId}`;
    });
    expect((await confirm(f, command)).status).toBe(404);
    bound.clerkUserId = replacement.actor.clerkUserId;
    expect((await confirm(f, command)).status).toBe(409);
    // Reload worker module state. Wait for the actual second due instant,
    // leaving the job timestamps and both reservations untouched.
    vi.resetModules();
    const runner = await import("@/app/api/internal/jobs/publishing/run/route");
    const run = () =>
      runner.POST(
        new Request(
          "https://creative-deletion.test.invalid/api/internal/jobs/publishing/run",
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ maxJobs: 2 }),
          },
        ),
      );
    const wait = Math.max(
      0,
      Date.parse(second.snapshot.scheduledAt) - Date.now() + 30,
    );
    expect(wait).toBeLessThan(21000);
    await new Promise((resolve) => setTimeout(resolve, wait));
    await linkedData(await run());
    await linkedData(await run());
    expect(transport.publicationCalls).toHaveLength(calls);
    expect(await balances()).toEqual([{ used: "1", held: "0" }]);
    const rows = await db.client`
      SELECT p.id,p.state,p.reason,o.remote_id,o.final_outcome_id
      FROM publishing_placements p JOIN publishing_pilot_post_operations o
        ON o.workspace_id=p.workspace_id AND o.placement_id=p.id
      WHERE p.workspace_id=${f.id}`;
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.id === first.placementId)).toMatchObject({
      state: "published",
      remote_id: published.remote_id,
      final_outcome_id: published.final_outcome_id,
    });
    expect(rows.find((row) => row.id === second.placementId)).toMatchObject({
      state: "failed",
      reason: "authority_revoked",
      remote_id: null,
      final_outcome_id: expect.any(String),
    });
    const calendar = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/calendar/route"
    );
    const params = new URLSearchParams({
      from: new Date(Date.now() - 3600000).toISOString(),
      to: new Date(Date.now() + 3600000).toISOString(),
      timezone: "UTC",
    });
    const page = await linkedData(
      await calendar.GET(linkedRequest(f.id, `calendar?${params}`)),
    );
    expect(page.items).toMatchObject([
      { placementId: first.placementId, state: "published" },
      {
        placementId: second.placementId,
        state: "failed",
        reason: "authority_revoked",
      },
    ]);
  }, 180000);

  it("attaches a genuine ready source to the same caption-only draft without reopening reviewed history", async () => {
    const f = await source(),
      before = await financial(f);
    const drafts = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
    );
    const saved = await linkedData(
      await drafts.POST(
        linkedRequest(f.id, "drafts", {
          requestKey: randomUUID(),
          caption: "Unlinked working note",
          creativeVersionId: null,
          mediaId: null,
        }),
      ),
    );
    expect(saved).toMatchObject({ state: "draft", revision: 1 });
    const initial = await linkedData(await detail(f, saved.id));
    expect(initial.caption).toBe("Unlinked working note");
    expect(initial.source).toBeUndefined();
    expect(
      (
        await review(f, {
          ...reviewBody(f, { id: saved.id, expectedRevision: 1 }),
          localDateTime: new Date(Date.now() + 120000)
            .toISOString()
            .slice(0, 19),
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await patch(f, saved.id, {
          ...payload(f),
          expectedRevision: 1,
          caption: "Unapproved free override",
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await patch(f, saved.id, {
          ...payload(f),
          expectedRevision: 1,
          assetVersion: "999",
        })
      ).status,
    ).toBe(409);
    const command = { ...payload(f), expectedRevision: 1 };
    const attachedResponse = await patch(f, saved.id, command);
    expect(attachedResponse.status).toBe(200);
    const attached = await linkedData(attachedResponse);
    expect(attached).toEqual({ id: saved.id, state: "draft", revision: 2 });
    expect(await linkedData(await detail(f, saved.id))).toMatchObject({
      id: saved.id,
      revision: 2,
      caption: f.caption,
      source: {
        creativeVersionId: f.variantId,
        mediaId: f.mediaId,
        assetVersion: f.assetVersion,
      },
    });
    expect(await linkedData(await patch(f, saved.id, command))).toEqual(
      attached,
    );
    expect(
      (await patch(f, saved.id, { ...command, caption: "Changed same key" }))
        .status,
    ).toBe(409);
    expect(
      (await patch(f, saved.id, { ...payload(f), expectedRevision: 1 })).status,
    ).toBe(409);
    expect(
      (
        await patch(f, saved.id, {
          requestKey: randomUUID(),
          expectedRevision: 2,
          caption: "Unlink is not admitted",
          creativeVersionId: null,
          mediaId: null,
        })
      ).status,
    ).toBe(409);
    expect(await financial(f)).toEqual(before);
    for (const table of [
      "publishing_placement_snapshots",
      "publishing_reviews",
      "publishing_jobs",
      "publishing_review_retentions",
      "publishing_attempts",
    ])
      expect(
        await db.client`SELECT * FROM ${db.client(table)} WHERE workspace_id=${f.id}`,
      ).toHaveLength(0);
    expect(
      await db.client`SELECT id FROM publishing_placements WHERE workspace_id=${f.id}`,
    ).toHaveLength(1);
    expect(
      await db.client`SELECT command_key FROM publishing_commands WHERE workspace_id=${f.id} AND command_key=${command.requestKey}`,
    ).toHaveLength(1);

    const reviewInput = {
      ...reviewBody(f, { id: saved.id, expectedRevision: 2 }),
      localDateTime: new Date(Date.now() + 120000).toISOString().slice(0, 19),
    };
    const reviewed = await linkedData(await review(f, reviewInput));
    expect(reviewed).toMatchObject({ placementId: saved.id, revision: 3 });
    expect(
      (await patch(f, saved.id, { ...payload(f), expectedRevision: 3 })).status,
    ).toBe(409);
    const confirmation = await linkedData(
      await confirm(f, {
        requestKey: randomUUID(),
        placementId: saved.id,
        expectedRevision: 3,
        reviewDigest: reviewed.digest,
      }),
    );
    expect(confirmation).toMatchObject({
      placementId: saved.id,
      revision: 3,
      state: "scheduled",
    });
    expect(
      await db.client`SELECT placement_id FROM publishing_jobs WHERE workspace_id=${f.id}`,
    ).toEqual([{ placement_id: saved.id }]);
    expect(await linkedData(await patch(f, saved.id, command))).toEqual(
      attached,
    );
    expect(await financial(f)).toEqual(before);
    expect(transport.publicationCalls).toHaveLength(0);

    const foreign = await createDeletionWorkspace(db);
    bound.clerkUserId = foreign.actor.clerkUserId;
    expect(
      (await patch({ ...f, id: foreign.id }, saved.id, command)).status,
    ).toBe(404);
    await db.client.begin(async (tx) => {
      await tx`SELECT id FROM identity_workspaces WHERE id=${f.id} FOR UPDATE`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.id},${foreign.actor.userId})`;
      await tx`UPDATE identity_workspaces SET owner_user_id=${foreign.actor.userId} WHERE id=${f.id}`;
      await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.id} AND user_id=${f.actor.userId}`;
    });
    bound.clerkUserId = f.actor.clerkUserId;
    expect((await patch(f, saved.id, command)).status).toBe(404);
    expect(await financial(f)).toEqual(before);
  }, 90000);

  it("admits actual default direct review then saves the exact genuinely captured source as a linked draft", async () => {
    const f = await produceLinkedSource(
      db,
      (id) => {
        bound.clerkUserId = id;
      },
      transport,
    );
    const review = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/placements/review/route"
    );
    const reviewed = await linkedData(
      await review.POST(
        linkedRequest(f.id, "placements/review", {
          requestKey: randomUUID(),
          creativeVersionId: f.variantId,
          mediaId: f.mediaId,
          assetVersion: f.assetVersion,
          campaignId: null,
          accountId: f.accountId,
          mode: "youtube_shorts",
          caption: linkedCaption,
          audience: "public",
          disclosures: ["synthetic_media"],
          providerOptions: { madeForKids: false, notifySubscribers: false },
          localDateTime: new Date(Date.now() + 3600000)
            .toISOString()
            .slice(0, 19),
          timeZone: "UTC",
        }),
      ),
    );
    expect(reviewed.snapshot).toMatchObject({
      creativeVersionId: f.variantId,
      mediaId: f.mediaId,
      caption: linkedCaption,
      executionApprovalId: expect.any(String),
    });
    const before =
      await db.client`SELECT (SELECT count(*)::int FROM publishing_placements WHERE workspace_id=${f.id}) AS placements,(SELECT count(*)::int FROM publishing_jobs WHERE workspace_id=${f.id}) AS jobs,(SELECT used::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='creative.video') AS generation_used,(SELECT used::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts') AS posts_used,(SELECT held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts') AS posts_held`;
    expect(before[0]).toMatchObject({
      placements: 1,
      jobs: 0,
      generation_used: "1",
      posts_used: "0",
      posts_held: "0",
    });
    const drafts = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
    );
    const response = await drafts.POST(
      linkedRequest(f.id, "drafts", {
        requestKey: randomUUID(),
        caption: linkedCaption,
        creativeVersionId: f.variantId,
        mediaId: f.mediaId,
        assetVersion: f.assetVersion,
      }),
    );
    const body = await response.json();
    console.info(
      "LINKED_NATIVE genuine captured source",
      JSON.stringify({
        workspaceId: f.id,
        creativeId: f.creativeId,
        variantId: f.variantId,
        annotationId: f.annotationId,
        jobId: f.jobId,
        mediaId: f.mediaId,
        directReviewId: reviewed.placementId,
        status: response.status,
        body,
      }),
    );
    expect(response.status, JSON.stringify(body)).toBe(200);

    const at = new Date(reviewed.snapshot.scheduledAt).getTime();
    const query = new URLSearchParams({
      from: new Date(at - 1000).toISOString(),
      to: new Date(at + 1000).toISOString(),
      timezone: "UTC",
    });
    const calendar = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/calendar/route"
    );
    const page = await linkedData(
      await calendar.GET(linkedRequest(f.id, `calendar?${query}`)),
    );
    expect(page.coverage).toMatchObject({
      plannedDrafts: "dated_current_snapshots",
    });
    expect(page.items).toMatchObject([
      {
        placementId: reviewed.placementId,
        revision: reviewed.revision,
        state: "draft",
        scheduledAt: new Date(at).toISOString().replace(/Z$/, "000Z"),
      },
    ]);
    expect(page.items).toHaveLength(1);
    expect(body.data.id).not.toBe(reviewed.placementId);
    expect(
      (
        await db.client`SELECT (SELECT count(*)::int FROM publishing_jobs WHERE workspace_id=${f.id}) AS jobs, (SELECT used::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts') AS posts_used, (SELECT held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts') AS posts_held`
      )[0],
    ).toMatchObject({ jobs: 0, posts_used: "0", posts_held: "0" });
  }, 90000);
  it("replaces with a second genuine source then reviews the same UUID and publishes its exact original caption and bytes", async () => {
    const first = await source();
    const createKey = randomUUID();
    const saved = await linkedData(await save(first, createKey));
    expect(saved).toMatchObject({
      id: expect.any(String),
      revision: 1,
      state: "draft",
    });
    expect(await linkedData(await detail(first, saved.id))).toMatchObject({
      id: saved.id,
      caption: first.caption,
      source: {
        creativeVersionId: first.variantId,
        mediaId: first.mediaId,
        assetVersion: first.assetVersion,
      },
    });
    const drafts = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
    );
    expect(
      (
        await linkedData(await drafts.GET(linkedRequest(first.id, "drafts")))
      ).items.map((x: { id: string }) => x.id),
    ).toContain(saved.id);
    const second = await produceLinkedSource(
      db,
      (id) => {
        bound.clerkUserId = id;
      },
      transport,
      {
        owner: first,
        accountId: first.accountId,
        caption: "Second genuine title\nSecond original annotation caption",
      },
    );
    const edit = { ...payload(second), expectedRevision: 1 };
    const edited = await linkedData(await patch(second, saved.id, edit));
    expect(edited).toMatchObject({ id: saved.id, revision: 2 });
    expect(await linkedData(await patch(second, saved.id, edit))).toEqual(
      edited,
    );
    expect(await linkedData(await save(first, createKey))).toEqual(saved);
    expect(await linkedData(await detail(second, saved.id))).toMatchObject({
      id: saved.id,
      revision: 2,
      caption: second.caption,
      source: {
        creativeVersionId: second.variantId,
        mediaId: second.mediaId,
        assetVersion: second.assetVersion,
      },
    });
    const original = await financial(second),
      command = reviewBody(second, { id: saved.id, expectedRevision: 2 });
    const reviewed = await linkedData(await review(second, command));
    expect(reviewed).toMatchObject({ placementId: saved.id, revision: 3 });
    expect(reviewed.snapshot).toMatchObject({
      creativeVersionId: second.variantId,
      mediaId: second.mediaId,
      caption: second.caption,
    });
    expect(await linkedData(await review(second, command))).toEqual(reviewed);
    vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", "");
    expect(await linkedData(await save(first, createKey))).toEqual(saved);
    expect(await linkedData(await patch(second, saved.id, edit))).toEqual(
      edited,
    );
    expect(await linkedData(await review(second, command))).toEqual(reviewed);
    vi.stubEnv("CREATIVE_MEDIA_R2_BUCKET", "owned-deletion-native");
    expect(
      (
        await patch(second, saved.id, {
          ...payload(second),
          expectedRevision: 3,
        })
      ).status,
    ).toBe(409);
    const confirmation = {
      requestKey: randomUUID(),
      placementId: saved.id,
      expectedRevision: 3,
      reviewDigest: reviewed.digest,
    };
    const member = await createDeletionWorkspace(db);
    await db.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${second.id},${member.actor.userId})`;
    bound.clerkUserId = member.actor.clerkUserId;
    expect((await confirm(second, confirmation)).status).toBe(403);
    expect(
      await db.client`SELECT id FROM publishing_jobs WHERE workspace_id=${second.id}`,
    ).toHaveLength(0);
    bound.clerkUserId = second.actor.clerkUserId;
    const confirmed = await linkedData(await confirm(second, confirmation));
    expect(await linkedData(await confirm(second, confirmation))).toEqual(
      confirmed,
    );
    const [job] =
      await db.client`SELECT id,not_before FROM publishing_jobs WHERE workspace_id=${second.id} AND placement_id=${saved.id}`;
    const runner = await import("@/app/api/internal/jobs/publishing/run/route");
    const run = () =>
      runner.POST(
        new Request(
          "https://creative-deletion.test.invalid/api/internal/jobs/publishing/run",
          {
            method: "POST",
            headers: {
              authorization: `Bearer ${process.env.INTERNAL_JOB_TOKEN}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ maxJobs: 1 }),
          },
        ),
      );
    const reads = observeProducedObjectReads(transport);
    try {
      if (Date.parse(reviewed.snapshot.scheduledAt) > Date.now()) {
        const calls = transport.publicationCalls.length;
        await linkedData(await run());
        expect(transport.publicationCalls).toHaveLength(calls);
      }
      const wait = Math.max(
        0,
        Date.parse(reviewed.snapshot.scheduledAt) - Date.now() + 20,
      );
      expect(wait).toBeLessThan(4000);
      await new Promise((resolve) => setTimeout(resolve, wait));
      for (let attempt = 0; attempt < 5; attempt++) {
        // Existing fixture clock control: only mutable retry timing after approved due instant.
        await db.client`UPDATE publishing_jobs SET not_before=clock_timestamp() WHERE id=${job.id} AND status='waiting'`;
        await linkedData(await run());
        const [op] =
          await db.client`SELECT state,remote_id FROM publishing_pilot_post_operations WHERE workspace_id=${second.id} AND placement_id=${saved.id}`;
        if (op?.state === "published") break;
      }
      const [op] =
        await db.client`SELECT state,remote_id,final_outcome_id FROM publishing_pilot_post_operations WHERE workspace_id=${second.id} AND placement_id=${saved.id}`;
      expect(op).toMatchObject({
        state: "published",
        remote_id: "owned-linked-public-video",
      });
      expect(op.final_outcome_id).toBeTruthy();
      expect(reads.reads.length).toBeGreaterThan(0);
      const [sourceObject] =
        await db.client`SELECT object_key FROM creative_media WHERE workspace_id=${second.id} AND id=${second.mediaId}`;
      expect(
        reads.reads.every((read) => read.key === sourceObject.object_key),
      ).toBe(true);
      const initialization = transport.publicationCalls.find(
        (c) => c.method === "POST",
      );
      expect(JSON.parse(initialization?.body ?? "{}")).toMatchObject({
        snippet: {
          title: second.caption.split("\n")[0],
          description: second.caption,
        },
      });
      const upload = transport.publicationCalls.filter(
        (c) => c.method === "PUT",
      );
      expect(upload).toHaveLength(1);
      const object = [...transport.generation.objects.values()].find(
        (o) =>
          upload[0].bytes &&
          Buffer.from(o.bytes).equals(Buffer.from(upload[0].bytes)),
      );
      expect(object).toBeDefined();
      expect(
        transport.publicationCalls.filter((c) => c.method === "POST"),
      ).toHaveLength(1);
      const count = transport.publicationCalls.length;
      await linkedData(await run());
      expect(transport.publicationCalls).toHaveLength(count);
    } finally {
      reads.restore();
    }
    expect(await financial(second)).toEqual(original);
    expect(
      (
        await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${second.id} AND meter='publishing.posts'`
      )[0],
    ).toMatchObject({ used: "1", held: "0" });
    expect(
      (
        await db.client`SELECT used::text FROM billing_pilot_usage WHERE workspace_id=${second.id} AND meter='creative.video'`
      )[0].used,
    ).toBe("2");
    expect(await linkedData(await detail(second, saved.id))).toMatchObject({
      id: saved.id,
      state: "published",
      caption: second.caption,
    });
    const calendar = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/calendar/route"
    );
    const from = new Date(Date.now() - 3600000).toISOString();
    const to = new Date(Date.now() + 3600000).toISOString();
    const listed = await linkedData(
      await calendar.GET(
        linkedRequest(
          second.id,
          `calendar?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&timezone=UTC`,
        ),
      ),
    );
    expect(JSON.stringify(listed)).toContain(saved.id);
  }, 90000);
  it("denies altered caption/version/tenant and stale commands while current member removal fences replay", async () => {
    const f = await source(),
      key = randomUUID(),
      saved = await linkedData(await save(f, key));
    const before = await financial(f);
    const [head] =
      await db.client`SELECT version FROM creative_annotation_heads WHERE workspace_id=${f.id} AND variant_id=${f.variantId}`;
    const annotations = await import(
      "@/app/api/workspaces/[workspaceId]/creative/variants/[variantId]/annotations/route"
    );
    const changedCaption =
      "Later current head caption is NOT the captured original";
    await linkedData(
      await annotations.PATCH(
        mutationRequest(
          f,
          `variants/${f.variantId}/annotations`,
          {
            expectedVersion: head.version,
            caption: changedCaption,
            feedback: null,
          },
          randomUUID(),
          "PATCH",
        ),
        { params: Promise.resolve({ variantId: f.variantId }) },
      ),
    );
    expect(
      (
        await patch(f, saved.id, {
          ...payload(f),
          caption: changedCaption,
          expectedRevision: 1,
        })
      ).status,
    ).toBe(400);
    expect(await linkedData(await save(f))).toMatchObject({ revision: 1 });
    expect(
      (await patch(f, saved.id, { ...payload(f), expectedRevision: 9 })).status,
    ).toBe(409);
    expect(
      (
        await patch(f, saved.id, {
          ...payload(f),
          caption: "Free replacement caption",
          expectedRevision: 1,
        })
      ).status,
    ).toBe(400);
    const drafts = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/drafts/route"
    );
    expect(
      (
        await drafts.POST(
          linkedRequest(f.id, "drafts", { ...payload(f), assetVersion: "999" }),
        )
      ).status,
    ).toBe(409);
    expect(
      (
        await drafts.POST(
          linkedRequest(f.id, "drafts", {
            ...payload(f, key),
            caption: "Changed same key",
          }),
        )
      ).status,
    ).toBe(409);
    const foreign = await createDeletionWorkspace(db);
    bound.clerkUserId = foreign.actor.clerkUserId;
    expect((await detail({ ...f, id: foreign.id }, saved.id)).status).toBe(404);
    expect(
      (await drafts.POST(linkedRequest(foreign.id, "drafts", payload(f))))
        .status,
    ).toBe(409);
    // Controlled actual Identity state transition respects the owner-membership FK.
    await db.client.begin(async (tx) => {
      await tx`SELECT id FROM identity_workspaces WHERE id=${f.id} FOR UPDATE`;
      await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.id},${foreign.actor.userId})`;
      await tx`UPDATE identity_workspaces SET owner_user_id=${foreign.actor.userId} WHERE id=${f.id}`;
      await tx`DELETE FROM identity_memberships WHERE workspace_id=${f.id} AND user_id=${f.actor.userId}`;
    });
    bound.clerkUserId = f.actor.clerkUserId;
    expect((await save(f, key)).status).toBe(404);
    expect(await financial(f)).toEqual(before);
  }, 90000);
  it("rolls back linked create and same-draft review when the real audit fails, then replays the retry without duplicate histories", async () => {
    const f = await source(),
      before = await financial(f),
      key = randomUUID();
    const install = () =>
      db.client.unsafe(
        `CREATE FUNCTION ${db.namespace}.w06_audit_fault() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.workspace_id='${f.id}'::uuid AND NEW.action='publishing.placement.changed' THEN RAISE EXCEPTION 'controlled_w06_audit_fault'; END IF; RETURN NEW; END $$; CREATE TRIGGER w06_audit_fault BEFORE INSERT ON identity_audit_events FOR EACH ROW EXECUTE FUNCTION ${db.namespace}.w06_audit_fault();`,
      );
    const drop = () =>
      db.client.unsafe(
        "DROP TRIGGER w06_audit_fault ON identity_audit_events; DROP FUNCTION w06_audit_fault();",
      );
    await install();
    expect((await save(f, key)).status).toBe(500);
    expect(
      bound.errors.some((e) => e.includes("controlled_w06_audit_fault")),
    ).toBe(true);
    expect(
      await db.client`SELECT id FROM publishing_placements WHERE workspace_id=${f.id}`,
    ).toHaveLength(0);
    expect(
      await db.client`SELECT * FROM publishing_commands WHERE workspace_id=${f.id}`,
    ).toHaveLength(0);
    await drop();
    const saved = await linkedData(await save(f, key));
    const body = reviewBody(f, { id: saved.id, expectedRevision: 1 });
    await install();
    bound.errors = [];
    expect((await review(f, body)).status).toBe(500);
    expect(
      bound.errors.some((e) => e.includes("controlled_w06_audit_fault")),
    ).toBe(true);
    for (const table of [
      "publishing_placement_snapshots",
      "publishing_reviews",
      "publishing_review_retentions",
    ])
      expect(
        await db.client`SELECT * FROM ${db.client(table)} WHERE workspace_id=${f.id}`,
      ).toHaveLength(0);
    expect(await linkedData(await detail(f, saved.id))).toMatchObject({
      revision: 1,
    });
    expect(await financial(f)).toEqual(before);
    await drop();
    const reviewed = await linkedData(await review(f, body));
    expect(reviewed).toMatchObject({ placementId: saved.id, revision: 2 });
    expect(await linkedData(await review(f, body))).toEqual(reviewed);
    expect(
      await db.client`SELECT * FROM publishing_placement_snapshots WHERE workspace_id=${f.id}`,
    ).toHaveLength(1);
  }, 90000);
  it.each(["archive", "delete"] as const)(
    "revalidates a saved source after actual %s without treating a draft locator as a media hold",
    async (kind) => {
      const f = await source(),
        key = randomUUID(),
        saved = await linkedData(await save(f, key));
      if (kind === "archive") {
        const route = await import(
          "@/app/api/workspaces/[workspaceId]/creative/creatives/[creativeId]/route"
        );
        const [c] =
          await db.client`SELECT version FROM creative_creatives WHERE workspace_id=${f.id} AND id=${f.creativeId}`;
        await linkedData(
          await route.DELETE(
            mutationRequest(
              f,
              `creatives/${f.creativeId}`,
              { expectedVersion: c.version },
              randomUUID(),
              "DELETE",
            ),
            { params: Promise.resolve({ creativeId: f.creativeId }) },
          ),
        );
      } else {
        const route = await import(
          "@/app/api/workspaces/[workspaceId]/creative/media/[mediaId]/route"
        );
        await linkedData(
          await route.DELETE(
            mutationRequest(
              f,
              `media/${f.mediaId}`,
              { expectedVersion: Number(f.assetVersion) },
              randomUUID(),
              "DELETE",
            ),
            {
              params: Promise.resolve({
                workspaceId: f.id,
                mediaId: f.mediaId,
              }),
            },
          ),
        );
      }
      expect(await linkedData(await save(f, key))).toEqual(saved);
      const response = await review(
        f,
        reviewBody(f, { id: saved.id, expectedRevision: 1 }),
      );
      expect([409, 503]).toContain(response.status);
      expect(
        await db.client`SELECT * FROM publishing_jobs WHERE workspace_id=${f.id}`,
      ).toHaveLength(0);
      expect(
        await db.client`SELECT * FROM publishing_reviews WHERE workspace_id=${f.id}`,
      ).toHaveLength(0);
      expect(
        (
          await db.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.id} AND meter='publishing.posts'`
        )[0],
      ).toMatchObject({ used: "0", held: "0" });
    },
    90000,
  );
});
