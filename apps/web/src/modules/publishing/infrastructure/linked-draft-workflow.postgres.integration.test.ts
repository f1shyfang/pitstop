import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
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
    expect(await initialEditor(f, id)).toMatchObject({
      revision: 1,
      state: "draft",
      canCancel: true,
      canReschedule: false,
    });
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
    });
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
        reviewDigest: opened.digest,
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
      expect(await initialEditor(f, id)).toMatchObject({
        state: "draft",
        revision: 3,
        canCancel: true,
        canReschedule: false,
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
        expectedRevision: 3,
        reviewDigest: opened.digest,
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
