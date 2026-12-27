import { randomUUID } from "node:crypto";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb } from "@/lib/db";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import {
  configurePaginationTransport,
  observePaginationSelects,
  paginationConnect,
  paginationDisconnect,
  paginationOrigin,
  paginationOwner,
} from "./account-list-pagination.test-fixture";

const bound = vi.hoisted(() => ({
  db: undefined as AppDb | undefined,
  clerkUserId: "",
}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb() {
    if (!bound.db) throw Error("owned_pagination_database_required");
    return bound.db;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: bound.clerkUserId,
    sessionId: "owned-account-pagination-session",
  }),
}));

import { GET as accounts } from "@/app/api/publishing/workspaces/[workspaceId]/accounts/route";
import { POST as startConnection } from "@/app/api/publishing/workspaces/[workspaceId]/connections/[provider]/route";

import { PublishingRepository } from "./repository";

const url = process.env.PILOT_CONNECTION_TEST_DATABASE_URL;
if (process.env.PILOT_CONNECTION_NATIVE_REQUIRED === "true" && !url)
  throw Error("explicit_account_pagination_native_URL_required");
const native = url ? describe : describe.skip;
native("genuine OAuth accounts bounded tenant pagination", () => {
  let h: ResearchFixture;
  let transport: ReturnType<typeof configurePaginationTransport>;
  // Each case enrolls new owners and workspaces. Only the migrated schema
  // is shared. Never reuse the bound actor or provider transport.
  beforeAll(async () => {
    if (!url) throw Error("explicit_URL");
    h = await openResearchFixture(url);
  }, 120000);
  afterAll(async () => {
    if (h) await h.close();
  }, 30000);
  beforeEach(() => {
    bound.db = h.db;
    transport = configurePaginationTransport();
  });
  afterEach(() => {
    bound.db = undefined;
    bound.clerkUserId = "";
    vi.unstubAllGlobals();
  });
  async function owner() {
    return paginationOwner(h, (id) => {
      bound.clerkUserId = id;
    });
  }
  async function list(workspaceId: string, query = "") {
    const response = await accounts(
      new Request(
        `${paginationOrigin}/api/publishing/workspaces/${workspaceId}/accounts${query}`,
      ),
    );
    return { response, body: await response.json() };
  }
  it("serializes owner policy revisions and allows a safe disable after disconnection", async () => {
    const f = await owner();
    const { accountId } = await paginationConnect(f, transport, "policy-a");
    const other = await owner();
    const foreign = await paginationConnect(other, transport, "policy-other");
    bound.clerkUserId = f.actor.clerkUserId;
    const { GET, PUT } = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/policies/route"
    );
    const url = `${paginationOrigin}/api/publishing/workspaces/${f.workspaceId}/policies`;
    const fields = {
      accountId,
      mode: "youtube_shorts",
      automationEnabled: true,
      dailyLimit: 3,
      timeZone: "Australia/Sydney",
    };
    const put = (changes: Record<string, unknown> = {}) =>
      PUT(
        new Request(url, {
          method: "PUT",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
            origin: paginationOrigin,
          },
          body: JSON.stringify({ ...fields, ...changes }),
        }),
      );
    const read = async () => (await (await GET(new Request(url))).json()).data;
    const before = transport.calls();
    expect((await put({ accountId: foreign.accountId })).status).toBe(404);
    expect((await put({ mode: "tiktok_direct" })).status).toBe(409);
    expect((await put({ expectedRevision: 1 })).status).toBe(409);
    expect(await read()).toEqual([]);
    const first = await Promise.all([put(), put({ expectedRevision: 0 })]);
    expect(first.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await read()).toEqual([{ ...fields, revision: 1 }]);
    const edit = { expectedRevision: 1, dailyLimit: 5 };
    const races = await Promise.all([put(edit), put(edit)]);
    expect(races.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await put()).status).toBe(409);
    expect(await read()).toEqual([{ ...fields, dailyLimit: 5, revision: 2 }]);
    const pause = { expectedRevision: 2, automationEnabled: false };
    expect((await put(pause)).status).toBe(200);
    // The account is still healthy. A stale enable cannot undo the pause.
    expect((await put({ expectedRevision: 2 })).status).toBe(409);
    expect(await read()).toEqual([
      { ...fields, automationEnabled: false, revision: 3 },
    ]);
    expect((await put({ expectedRevision: 3 })).status).toBe(200);
    expect(transport.calls()).toBe(before);
    await paginationDisconnect(h, f, accountId);
    const after = transport.calls();
    expect((await put({ expectedRevision: 4 })).status).toBe(409);
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    vi.stubEnv("PUBLISHING_KEYRING_KEYS", "");
    const disable = { expectedRevision: 4, automationEnabled: false };
    expect((await put(disable)).status).toBe(200);
    expect((await put(disable)).status).toBe(409);
    expect(await read()).toEqual([
      { ...fields, automationEnabled: false, revision: 5 },
    ]);
    const [effects] = await h.client`SELECT
      (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND action='publishing.policy.changed') AS audits,
      (SELECT count(*)::int FROM publishing_jobs WHERE workspace_id=${f.workspaceId}) AS jobs,
      (SELECT count(*)::int FROM publishing_placements WHERE workspace_id=${f.workspaceId}) AS placements,
      (SELECT count(*)::int FROM planning_relay_policies WHERE workspace_id=${f.workspaceId}) AS preferences`;
    expect(effects).toEqual({
      audits: 5,
      jobs: 0,
      placements: 0,
      preferences: 0,
    });
    expect(transport.calls()).toBe(after);
  }, 120000);

  it("checks the selected connected account before saving an owner approval preference", async () => {
    const f = await owner();
    const first = await paginationConnect(f, transport, "review-a");
    const second = await paginationConnect(f, transport, "review-b");
    const { GET, PATCH } = await import(
      "@/app/api/planning/[...segments]/route"
    );
    const url = (path: string) =>
      `${paginationOrigin}/api/planning/${path}?workspaceId=${f.workspaceId}`;
    const list = () => GET(new Request(url("relay-policy-accounts")));
    const patch = (body: unknown, key = randomUUID(), place = "youtube") =>
      PATCH(
        new Request(url(`relay-policies/${place}`), {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            "sec-fetch-site": "same-origin",
            origin: paginationOrigin,
            "idempotency-key": key,
          },
          body: JSON.stringify(body),
        }),
      );
    const originalCalls = transport.calls();
    const res = await list();
    expect(res.status, await res.clone().text()).toBe(200);
    const { data } = await res.json();
    type Account = {
      id: string;
      version: string;
      place: string;
      label: string;
    };
    const items: Account[] = data.items;
    expect(items).toHaveLength(2);
    expect(items.map((item) => item.id).sort()).toEqual(
      [first.accountId, second.accountId].sort(),
    );
    const [a, b] = items;
    expect(a.label).toBe(b.label);
    expect(a.place).toBe("youtube");
    expect(a.version).not.toBe(b.version);
    const key = randomUUID();
    const body = {
      expectedVersion: 0,
      enabled: true,
      dailyLimit: 3,
      account: { id: a.id, version: a.version },
    };
    expect(
      (await patch({ ...body, account: { id: b.id, version: a.version } }))
        .status,
    ).toBe(409);
    expect((await patch(body, randomUUID(), "warmed_tiktok")).status).toBe(503);
    const both = await Promise.all([patch(body, key), patch(body, key)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    const confirmed = (await both[0].json()).data;
    expect((await both[1].json()).data).toEqual(confirmed);
    expect(confirmed).toMatchObject({
      place: "youtube",
      version: 1,
      enabled: true,
      dailyLimit: 3,
    });
    const changed = { ...body, account: { id: b.id, version: b.version } };
    expect((await patch(changed, key)).status).toBe(409);
    expect((await patch(changed)).status).toBe(409);
    const member = await h.ownerFixture();
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${member.actor.userId})`;
    bound.clerkUserId = member.actor.clerkUserId;
    expect((await list()).status).toBe(403);
    expect((await patch(body, key)).status).toBe(403);
    bound.clerkUserId = f.actor.clerkUserId;
    expect(transport.calls()).toBe(originalCalls);
    await paginationDisconnect(h, f, a.id);
    const afterDisconnect = transport.calls();
    expect((await (await list()).json()).data.items).toEqual([b]);
    expect(
      (await patch({ ...body, expectedVersion: 1, dailyLimit: 4 })).status,
    ).toBe(422);
    expect((await (await patch(body, key)).json()).data).toEqual(confirmed);
    const [totals] = await h.client`SELECT
      (select count(*)::int FROM planning_relay_policies WHERE workspace_id=${f.workspaceId}) as saved,
      (select count(*)::int FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND action='planning.relay_policy.updated') AS audits,
      (select count(*)::int FROM publishing_policies WHERE workspace_id=${f.workspaceId}) AS policies,
      (select count(*)::int FROM publishing_placements WHERE workspace_id=${f.workspaceId}) AS placements`;
    expect(totals).toEqual({ saved: 1, audits: 1, policies: 0, placements: 0 });
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    expect(
      (await patch({ expectedVersion: 1, enabled: false, dailyLimit: 3 }))
        .status,
    ).toBe(200);
    expect(transport.calls()).toBe(afterDisconnect);
  }, 120000);
  it("serializes a member's platform request and limits saved-only readback to the original member", async () => {
    const f = await h.ownerFixture(),
      member = await h.ownerFixture();
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${member.actor.userId})`;
    bound.clerkUserId = member.actor.clerkUserId;
    const { GET, POST } = await import(
      "@/app/api/publishing/workspaces/[workspaceId]/requests/route"
    );
    const requestUrl = (id: string) =>
      paginationOrigin + "/api/publishing/workspaces/" + id + "/requests";
    const read = async (workspaceId: string = f.workspaceId) =>
      GET(new Request(requestUrl(workspaceId)));
    const command = {
      platform: "other",
      otherName: "Community channel",
      details: "Only for this workspace",
      commandKey: randomUUID(),
    };
    const save = async (body = command) =>
      POST(
        new Request(requestUrl(f.workspaceId), {
          method: "POST",
          headers: {
            origin: paginationOrigin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );
    const [first, second] = await Promise.all([save(), save()]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const receipt = (await first.json()).data;
    expect(receipt).toEqual({
      saved: true,
      sent: false,
      id: expect.any(String),
      commandKey: command.commandKey,
    });
    expect((await second.json()).data).toEqual(receipt);
    const history = await read();
    expect(history.headers.get("cache-control")).toContain("no-store");
    expect((await history.json()).data).toEqual({
      items: [
        {
          id: receipt.id,
          platform: "other",
          createdAt: expect.any(String),
          sent: false,
        },
      ],
    });
    expect((await (await read(member.workspaceId)).json()).data).toEqual({
      items: [],
    });
    expect(
      (await save({ ...command, otherName: "Another channel" })).status,
    ).toBe(409);

    const shared = { ...command, commandKey: randomUUID() };
    const contenders = [
      shared,
      { ...shared, details: "A different description" },
    ];
    const responses = await Promise.all(contenders.map(save));
    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    const winner = responses.findIndex((r) => r.ok);
    expect((await (await save(contenders[winner])).json()).data).toEqual(
      (await responses[winner].json()).data,
    );

    bound.clerkUserId = f.actor.clerkUserId;
    expect((await (await read()).json()).data).toEqual({ items: [] });
    expect((await save()).status).toBe(409);
    await h.client`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${member.actor.userId}`;
    bound.clerkUserId = member.actor.clerkUserId;
    expect((await save()).status).toBe(404);
    expect((await read()).status).toBe(404);
    const [effects] = await h.client`SELECT
      (SELECT count(*)::int FROM publishing_platform_requests WHERE workspace_id=${f.workspaceId}) AS requests,
      (SELECT count(*)::int FROM publishing_commands WHERE workspace_id=${f.workspaceId}) AS receipts,
      (SELECT count(*)::int FROM identity_audit_events WHERE workspace_id=${f.workspaceId} AND action='publishing.platform.requested') AS audits,
      (SELECT count(*)::int FROM publishing_accounts WHERE workspace_id=${f.workspaceId}) AS accounts,
      (SELECT count(*)::int FROM publishing_jobs WHERE workspace_id=${f.workspaceId}) AS jobs`;
    expect(effects).toEqual({
      requests: 2,
      receipts: 2,
      audits: 2,
      accounts: 0,
      jobs: 0,
    });
    const rows =
      await h.client`SELECT p.details,c.response->>'otherName' AS name,a.metadata FROM publishing_platform_requests p
      JOIN publishing_commands c ON c.workspace_id=p.workspace_id AND c.response->>'id'=p.id::text
      JOIN identity_audit_events a ON a.workspace_id=p.workspace_id AND a.target_id=p.id::text AND a.actor_user_id=p.requested_by AND a.action='publishing.platform.requested'
      WHERE p.workspace_id=${f.workspaceId} AND p.requested_by=${member.actor.userId}`;
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.details).sort()).toEqual(
      [command.details, contenders[winner].details].sort(),
    );
    for (const row of rows) {
      expect(row.name).toBe(command.otherName);
      expect(row.metadata).toEqual({ platform: "other" });
    }
    expect(transport.calls()).toBe(0);
  }, 30000);
  it("honors limit1 after two genuine captured account producers", async () => {
    const f = await owner();
    const first = await paginationConnect(
      f,
      transport,
      `owned-first-${randomUUID()}`,
    );
    const second = await paginationConnect(
      f,
      transport,
      `owned-second-${randomUUID()}`,
    );
    expect(transport.calls()).toBe(4);
    expect(
      await h.client`SELECT effect FROM billing_pilot_capacity_effects WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections' AND effect='create'`,
    ).toHaveLength(2);
    const observed = observePaginationSelects(PublishingRepository.prototype);
    let page: Awaited<ReturnType<typeof list>>;
    try {
      page = await list(f.workspaceId, "?limit=1");
    } finally {
      observed.restore();
    }
    expect(observed.observations).toHaveLength(1);
    expect(observed.observations[0].sql).toMatch(/limit \$[0-9]+/i);
    expect(observed.observations[0].params.at(-1)).toBe(2);
    expect(observed.observations[0].rows).toBe(2);
    expect(page.response.status).toBe(200);
    expect(page.body.data.items).toHaveLength(1);
    expect(typeof page.body.data.nextCursor).toBe("string");
    const decoded = JSON.parse(
      Buffer.from(page.body.data.nextCursor, "base64url").toString("utf8"),
    );
    const [boundary] =
      await h.client`SELECT provider,id,to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_at FROM publishing_accounts WHERE workspace_id=${f.workspaceId} AND id=${page.body.data.items[0].id}`;
    expect(decoded).toEqual({
      v: 1,
      workspaceId: f.workspaceId,
      provider: boundary.provider,
      createdAt: boundary.created_at,
      id: boundary.id,
    });
    expect([first.accountId, second.accountId]).toContain(
      page.body.data.items[0].id,
    );
  }, 30000);
  it("uses the default page envelope without an opt-in query parameter", async () => {
    const f = await owner();
    await paginationConnect(f, transport, `owned-default-${randomUUID()}`);
    const page = await list(f.workspaceId);
    expect(page.response.status).toBe(200);
    expect(page.body.data).toMatchObject({
      items: expect.any(Array),
      nextCursor: null,
    });
    expect(page.body.data.items).toHaveLength(1);
  }, 30000);
  it("paginates genuine released history beyond five slots and preserves restore UUID and generation", async () => {
    const f = await owner();
    const ids: string[] = [];
    const subjects: string[] = [];
    for (let i = 0; i < 26; i++) {
      const subject = `owned-history-${randomUUID()}`;
      subjects.push(subject);
      const account = await paginationConnect(f, transport, subject);
      ids.push(account.accountId);
      if (i < 25) await paginationDisconnect(h, f, account.accountId);
    }
    const [usage] =
      await h.client`SELECT used::text,held::text FROM billing_pilot_usage WHERE workspace_id=${f.workspaceId} AND meter='publishing.connections'`;
    expect(usage).toMatchObject({ used: "1", held: "0" });
    const financial = [
      ...(await h.client`SELECT id,effect,domain_operation FROM billing_pilot_capacity_effects WHERE workspace_id=${f.workspaceId} ORDER BY id`),
    ];
    expect(financial.filter((e) => e.effect === "create")).toHaveLength(26);
    expect(financial.filter((e) => e.effect === "archive")).toHaveLength(25);
    const callsBefore = transport.calls();
    const first = await list(f.workspaceId);
    expect(first.response.status).toBe(200);
    expect(first.body.data.items).toHaveLength(25);
    expect(typeof first.body.data.nextCursor).toBe("string");
    const second = await list(
      f.workspaceId,
      `?cursor=${encodeURIComponent(first.body.data.nextCursor)}`,
    );
    expect(second.response.status).toBe(200);
    expect(second.body.data.items).toHaveLength(1);
    expect(second.body.data.nextCursor).toBeNull();
    const ordered =
      await h.client`SELECT id FROM publishing_accounts WHERE workspace_id=${f.workspaceId} ORDER BY provider,created_at,id`;
    expect(
      [...first.body.data.items, ...second.body.data.items].map(
        (a: { id: string }) => a.id,
      ),
    ).toEqual(ordered.map((a) => a.id));
    expect(
      first.body.data.items.filter(
        (a: { status: string }) => a.status === "disabled",
      ),
    ).toHaveLength(25);
    expect(transport.calls()).toBe(callsBefore);
    expect([
      ...(await h.client`SELECT id,effect,domain_operation FROM billing_pilot_capacity_effects WHERE workspace_id=${f.workspaceId} ORDER BY id`),
    ]).toEqual(financial);
    const [disabled] =
      await h.client`SELECT revision::text FROM publishing_accounts WHERE id=${ids[0]}`;
    const restored = await paginationConnect(f, transport, subjects[0], {
      mode: "restore",
      connectionId: ids[0],
      expectedAccountRevision: disabled.revision,
    });
    expect(restored.accountId).toBe(ids[0]);
    expect(
      (
        await h.client`SELECT current_generation::text FROM billing_pilot_resource_allocations WHERE workspace_id=${f.workspaceId} AND resource_id=${ids[0]}`
      )[0].current_generation,
    ).toBe("2");
    const uncapped = await h.db.transaction((tx) =>
      new PublishingRepository(tx, f.workspaceId).listAccounts(),
    );
    expect(uncapped).toHaveLength(26);
    const all = await list(f.workspaceId, "?limit=100");
    expect(all.body.data.items).toHaveLength(26);
    expect(all.body.data.nextCursor).toBeNull();
    expect(
      all.body.data.items.filter((a: { id: string }) => a.id === ids[0]),
    ).toHaveLength(1);
    const beforeProjection = [
      ...(await h.client`SELECT to_jsonb(e) AS value FROM billing_pilot_capacity_effects e WHERE workspace_id=${f.workspaceId} ORDER BY id`),
    ];
    // Real lower-level owner writer: projection coverage, not live provider expiry.
    await h.db.transaction(async (tx) => {
      await requireWorkspaceInTransaction(tx, f.actor, f.workspaceId, "owner");
      await new PublishingRepository(tx, f.workspaceId).updateAccountStatus(
        ids[25],
        "reconnect_required",
      );
    });
    const projected = await list(f.workspaceId, "?limit=100");
    expect(
      projected.body.data.items.find((a: { id: string }) => a.id === ids[25]),
    ).toMatchObject({ status: "reconnect_required" });
    expect([
      ...(await h.client`SELECT to_jsonb(e) AS value FROM billing_pilot_capacity_effects e WHERE workspace_id=${f.workspaceId} ORDER BY id`),
    ]).toEqual(beforeProjection);
  }, 90000);
  it("validates bounded parameters and tenant cursors without provider or capacity work", async () => {
    const f = await owner();
    await paginationConnect(f, transport, `owned-cursor-a-${randomUUID()}`);
    await paginationConnect(f, transport, `owned-cursor-b-${randomUUID()}`);
    const first = await list(f.workspaceId, "?limit=1");
    const cursor = first.body.data.nextCursor;
    expect(typeof cursor).toBe("string");
    const other = await owner();
    const callsBefore = transport.calls();
    const cross = await list(
      other.workspaceId,
      `?cursor=${encodeURIComponent(cursor)}`,
    );
    expect(cross.response.status).toBe(400);
    bound.clerkUserId = f.actor.clerkUserId;
    for (const query of [
      "?limit=0",
      "?limit=101",
      "?limit=-1",
      "?limit=1.5",
      "?limit=1e2",
      "?limit=1&limit=2",
      "?cursor=bad",
      "?cursor=%27%3BDROP%20TABLE%20publishing_accounts%3B--",
      `?cursor=${encodeURIComponent(cursor)}&cursor=${encodeURIComponent(cursor)}`,
    ]) {
      const invalid = await list(f.workspaceId, query);
      expect(invalid.response.status, query).toBe(400);
    }
    expect(transport.calls()).toBe(callsBefore);
    expect(
      await h.client`SELECT id FROM publishing_accounts WHERE workspace_id=${f.workspaceId}`,
    ).toHaveLength(2);
    const continued = await list(
      f.workspaceId,
      `?limit=1&cursor=${encodeURIComponent(cursor)}`,
    );
    expect(continued.response.status).toBe(200);
    expect(continued.body.data.items).toHaveLength(1);
    expect(continued.body.data.nextCursor).toBeNull();
  }, 30000);
  it("requires current membership for every page while keeping writes owner-only", async () => {
    const f = await owner();
    await paginationConnect(f, transport, `owned-member-a-${randomUUID()}`);
    await paginationConnect(f, transport, `owned-member-b-${randomUUID()}`);
    const first = await list(f.workspaceId, "?limit=1");
    const member = await h.ownerFixture();
    await h.client`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${f.workspaceId},${member.actor.userId})`;
    bound.clerkUserId = member.actor.clerkUserId;
    const read = await list(
      f.workspaceId,
      `?limit=1&cursor=${encodeURIComponent(first.body.data.nextCursor)}`,
    );
    expect(read.response.status).toBe(200);
    expect(read.body.data.items).toHaveLength(1);
    const callsBefore = transport.calls();
    const denied = await startConnection(
      new Request(
        `${paginationOrigin}/api/publishing/workspaces/${f.workspaceId}/connections/youtube`,
        {
          method: "POST",
          headers: {
            origin: paginationOrigin,
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
          },
          body: JSON.stringify({ mode: "connect", requestKey: randomUUID() }),
        },
      ),
    );
    expect(denied.status).toBe(403);
    expect(transport.calls()).toBe(callsBefore);
    await h.client`DELETE FROM identity_memberships WHERE workspace_id=${f.workspaceId} AND user_id=${member.actor.userId}`;
    const removed = await list(
      f.workspaceId,
      `?cursor=${encodeURIComponent(first.body.data.nextCursor)}`,
    );
    expect(removed.response.status).toBe(404);
  }, 30000);
});
