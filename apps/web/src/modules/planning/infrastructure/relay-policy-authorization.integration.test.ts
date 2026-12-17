import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppDb } from "@/lib/db";
import * as schema from "@/lib/db/schema";

const fixture = vi.hoisted(() => ({
  database: undefined as AppDb | undefined,
  clerkUserId: "owner-policy",
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/db", async (original) => ({
  ...(await original<object>()),
  getDb: () => {
    if (!fixture.database) throw Error("owned_policy_database_required");
    return fixture.database;
  },
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({
    userId: fixture.clerkUserId,
    sessionId: "controlled-policy-session",
  }),
  currentUser: async () => null,
}));

const origin = "https://policy.test.invalid";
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
    "0005_planning",
  ])
    await engine.exec(
      await readFile(
        new URL(`../../../../drizzle/${migration}.sql`, import.meta.url),
        "utf8",
      ),
    );
  fixture.database = drizzle(engine, { schema }) as unknown as AppDb;
  for (const [id, subject] of [
    [ownerId, "owner-policy"],
    [memberId, "member-policy"],
    [outsiderId, "outsider-policy"],
  ])
    await engine.query(
      "INSERT INTO users(id,email,clerk_user_id) VALUES($1,$2,$3)",
      [id, `${subject}@test.invalid`, subject],
    );
  await engine.transaction(async (tx) => {
    await tx.query(
      "INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES($1,'Policy authorization',$2)",
      [workspaceId, ownerId],
    );
    for (const id of [ownerId, memberId])
      await tx.query(
        "INSERT INTO identity_memberships(workspace_id,user_id) VALUES($1,$2)",
        [workspaceId, id],
      );
  });
  fixture.clerkUserId = "owner-policy";
  routes = await import("@/app/api/planning/[...segments]/route");
}, 30000);
afterEach(async () => {
  fixture.database = undefined;
  if (engine) await engine.close();
  vi.unstubAllEnvs();
});
function request(
  method = "GET",
  body?: unknown,
  key = randomUUID(),
  place = "youtube",
) {
  return new Request(
    `${origin}/api/planning/relay-policies${method === "PATCH" ? `/${place}` : ""}?workspaceId=${workspaceId}`,
    {
      method,
      headers:
        method === "PATCH"
          ? {
              "content-type": "application/json",
              origin,
              "sec-fetch-site": "same-origin",
              "Idempotency-Key": key,
            }
          : {},
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    },
  );
}
async function proof() {
  const result: Record<string, unknown> = {};
  for (const table of [
    "planning_relay_policies",
    "planning_idempotency",
    "identity_audit_events",
  ])
    result[table] = (
      await engine.query(
        `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb) AS value FROM ${table} t WHERE workspace_id=$1`,
        [workspaceId],
      )
    ).rows[0];
  return result;
}
describe("mounted owner-only Guido policy authorization", () => {
  it("keeps a member's disabled-policy edit forbidden after an actual owner save", async () => {
    const created = await routes.PATCH(
      request("PATCH", { expectedVersion: 0, enabled: false, dailyLimit: 2 }),
    );
    expect(created.status, await created.clone().text()).toBe(200);
    const before = await proof();
    fixture.clerkUserId = "member-policy";
    const read = await routes.GET(request());
    expect(read.status, await read.clone().text()).toBe(200);
    const denied = await routes.PATCH(
      request("PATCH", { expectedVersion: 1, enabled: false, dailyLimit: 4 }),
    );
    const after = await proof();
    console.info(
      "ACTUAL_MOUNTED_MEMBER_POLICY_EDIT",
      JSON.stringify({
        status: denied.status,
        body: await denied.clone().json(),
        before,
        after,
      }),
    );
    expect(denied.status).toBe(403);
    expect(await denied.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    expect(after).toEqual(before);
  });
  it("keeps exact owner policy replay free of duplicate effects", async () => {
    const key = randomUUID();
    const body = { expectedVersion: 0, enabled: false, dailyLimit: 2 };
    const first = await routes.PATCH(request("PATCH", body, key));
    expect(first.status, await first.clone().text()).toBe(200);
    const expected = (await first.json()).data;
    const saved = await proof();
    const replay = await routes.PATCH(request("PATCH", body, key));
    expect(replay.status, await replay.clone().text()).toBe(200);
    expect((await replay.json()).data).toEqual(expected);
    const afterReplay = await proof();
    console.info(
      "ACTUAL_OWNER_POLICY_REPLAY",
      JSON.stringify({ saved, afterReplay }),
    );
    expect(afterReplay).toEqual(saved);
  });

  it("keeps owner enable unavailable and member or outsider changes denied without persisted effects", async () => {
    const create = await routes.PATCH(
      request("PATCH", { expectedVersion: 0, enabled: false, dailyLimit: 2 }),
    );
    expect(create.status, await create.clone().text()).toBe(200);
    const saved = await proof();
    const enable = await routes.PATCH(
      request("PATCH", { expectedVersion: 1, enabled: true, dailyLimit: 3 }),
    );
    expect(enable.status, await enable.clone().text()).toBe(503);
    expect(await enable.json()).toMatchObject({
      error: { code: "PROVIDER_UNAVAILABLE" },
    });
    expect(await proof()).toEqual(saved);
    fixture.clerkUserId = "member-policy";
    const memberEnable = await routes.PATCH(
      request("PATCH", { expectedVersion: 1, enabled: true, dailyLimit: 3 }),
    );
    expect(memberEnable.status, await memberEnable.clone().text()).toBe(403);
    expect(await proof()).toEqual(saved);
    fixture.clerkUserId = "outsider-policy";
    const read = await routes.GET(request());
    expect(read.status, await read.clone().text()).toBe(404);
    const denied = await routes.PATCH(
      request("PATCH", { expectedVersion: 1, enabled: false, dailyLimit: 3 }),
    );
    expect(denied.status, await denied.clone().text()).toBe(404);
    expect(await proof()).toEqual(saved);
    expect(
      (
        await engine.query(
          "SELECT id FROM planning_requests WHERE workspace_id=$1",
          [workspaceId],
        )
      ).rows,
    ).toHaveLength(0);
    expect(
      (
        await engine.query(
          "SELECT id FROM planning_billing_settlement_outbox WHERE workspace_id=$1",
          [workspaceId],
        )
      ).rows,
    ).toHaveLength(0);
  });
  it("rolls back owner stale CAS and changed-intent receipt reuse without changing persisted originals", async () => {
    const key = randomUUID();
    const body = { expectedVersion: 0, enabled: false, dailyLimit: 2 };
    const first = await routes.PATCH(request("PATCH", body, key));
    expect(first.status, await first.clone().text()).toBe(200);
    const saved = await proof();
    const stale = await routes.PATCH(
      request("PATCH", { ...body, dailyLimit: 3 }),
    );
    expect(stale.status, await stale.clone().text()).toBe(409);
    expect(await proof()).toEqual(saved);
    const reused = await routes.PATCH(
      request("PATCH", { ...body, dailyLimit: 3 }, key),
    );
    expect(reused.status, await reused.clone().text()).toBe(409);
    expect(await proof()).toEqual(saved);
  });

  it("denies a former owner's exact receipt replay after actual ownership transfer", async () => {
    const key = randomUUID();
    const body = { expectedVersion: 0, enabled: false, dailyLimit: 2 };
    const first = await routes.PATCH(request("PATCH", body, key));
    expect(first.status, await first.clone().text()).toBe(200);
    await engine.query(
      "UPDATE identity_workspaces SET owner_user_id=$2 WHERE id=$1",
      [workspaceId, memberId],
    );
    const saved = await proof();
    const read = await routes.GET(request());
    expect(read.status, await read.clone().text()).toBe(200);
    const replay = await routes.PATCH(request("PATCH", body, key));
    expect(replay.status, await replay.clone().text()).toBe(403);
    expect(await proof()).toEqual(saved);
    fixture.clerkUserId = "member-policy";
    const next = await routes.PATCH(
      request("PATCH", { expectedVersion: 1, enabled: false, dailyLimit: 3 }),
    );
    expect(next.status, await next.clone().text()).toBe(200);
    expect((await next.json()).data).toMatchObject({
      enabled: false,
      dailyLimit: 3,
      version: 2,
    });
  });
});

const choices = () =>
  routes.GET(
    new Request(
      `${origin}/api/planning/relay-policy-accounts?workspaceId=${workspaceId}`,
    ),
  );
async function connectPolicyAccount(
  provider = "youtube",
  scopes = [
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/youtube.readonly",
  ],
  mode = "youtube_shorts",
) {
  await engine.exec(
    await readFile(
      new URL("../../../../drizzle/0007_publishing.sql", import.meta.url),
      "utf8",
    ),
  );
  vi.stubEnv("GOOGLE_CLIENT_ID", "policy-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "policy-local");
  vi.stubEnv("PUBLISHING_KEYRING_ACTIVE_ID", "policy-key");
  vi.stubEnv(
    "PUBLISHING_KEYRING_KEYS",
    JSON.stringify({ "policy-key": Buffer.alloc(32, 15).toString("base64") }),
  );
  const { createDurableCredentialVault, publishingKeyringFromEnvironment } =
    await import("@/modules/publishing/infrastructure/secrets");
  const { requireActor } = await import("@/lib/auth/actor");
  const { withWorkspaceMutation } = await import("@/lib/auth/workspace");
  const keyring = publishingKeyringFromEnvironment();
  if (!keyring) throw Error("Expected controlled keyring");
  const id = randomUUID();
  const stored = await withWorkspaceMutation(
    await requireActor(),
    workspaceId,
    "owner",
    (tx, context) =>
      createDurableCredentialVault(keyring).store(
        tx,
        {
          workspaceId,
          provider,
          purpose: "publishing",
          subjectRef: id,
        },
        {
          accessToken: "controlled-policy-access",
          refreshToken: null,
          scopes,
          expiresAt: "2040-01-01T00:00:00.000Z",
        },
        { actorKind: "user", actorUserId: context.actor.userId },
      ),
  );
  await engine.query(
    `INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name,status,granted_scopes,mode_capabilities,credential_id) VALUES($1,$2,$3,'policy-subject','My channel','connected',$4::text[],$5::jsonb,$6)`,
    [
      id,
      workspaceId,
      provider,
      scopes,
      JSON.stringify({ [mode]: true }),
      stored.credentialRef,
    ],
  );
  return id;
}
async function selectedAccount() {
  const id = await connectPolicyAccount();
  const pick = await choices();
  expect(pick.status, await pick.clone().text()).toBe(200);
  expect(pick.headers.get("cache-control")).toContain("no-store");
  const { data } = await pick.json();
  expect(data.items).toEqual([
    {
      id,
      label: "My channel",
      place: "youtube",
      version: expect.stringMatching(/^[a-f0-9]{64}$/),
    },
  ]);
  expect(data.unavailablePlaces).not.toContain("youtube");
  expect(data.unavailablePlaces).toEqual(
    expect.arrayContaining([
      "linkedin",
      "tiktok_inbox",
      "warmed_tiktok",
      "warmed_instagram",
    ]),
  );
  const account = { id, version: data.items[0].version };
  return { expectedVersion: 0, dailyLimit: 3, enabled: true, account };
}
describe("verified owner approval preference", () => {
  it.each([
    [
      "instagram",
      "instagram",
      "instagram_reels",
      ["instagram_basic", "instagram_content_publish"],
      1,
    ],
    ["tiktok", "tiktok_direct", "tiktok_direct", ["video.publish"], 10],
  ] as const)(
    "requires a current %s capability to save the exact preference and limit",
    async (provider, place, mode, grant, limit) => {
      for (const key of [
        "META_APP_ID",
        "META_APP_SECRET",
        "META_GRAPH_VERSION",
        "TIKTOK_CLIENT_KEY",
        "TIKTOK_CLIENT_SECRET",
      ])
        vi.stubEnv(key, "controlled");
      const id = await connectPolicyAccount(provider, [...grant], mode);
      const { data } = await (await choices()).json();
      expect(data.items).toEqual([
        {
          id,
          label: "My channel",
          place,
          version: expect.stringMatching(/^[0-9a-f]{64}$/),
        },
      ]);
      const body = {
        expectedVersion: 0,
        enabled: true,
        dailyLimit: limit,
        account: { id, version: data.items[0].version },
      };
      const save = () =>
        routes.PATCH(request("PATCH", body, randomUUID(), place));
      expect((await save()).status).toBe(200);
      const read = await routes.GET(request());
      const { items } = (await read.json()).data;
      expect(items).toHaveLength(7);
      expect(items.filter((p: { enabled: boolean }) => p.enabled)).toEqual([
        expect.objectContaining({ place, version: 1, dailyLimit: limit }),
      ]);
      const after = await proof();
      await engine.exec("UPDATE publishing_accounts SET status='disabled'");
      expect((await (await choices()).json()).data.items).toEqual([]);
      expect(
        (
          await routes.PATCH(
            request(
              "PATCH",
              { ...body, expectedVersion: 1 },
              randomUUID(),
              place,
            ),
          )
        ).status,
      ).toBe(422);
      expect(await proof()).toEqual(after);
    },
  );
  it("admits one current selection, protects exact replay and needs no Publishing read to disable", async () => {
    const body = await selectedAccount();
    const key = randomUUID();
    const save = (intent = body) => routes.PATCH(request("PATCH", intent, key));
    const response = await save();
    expect(response.status, await response.clone().text()).toBe(200);
    const result = (await response.json()).data;
    expect(result).toMatchObject({
      place: "youtube",
      enabled: true,
      dailyLimit: 3,
      version: 1,
    });
    const saved = await proof();
    expect(JSON.stringify(saved)).not.toContain("controlled-policy-access");
    vi.stubEnv("GOOGLE_CLIENT_ID", "");
    expect((await (await save()).json()).data).toEqual(result);
    expect(
      (await save({ ...body, account: { ...body.account, id: randomUUID() } }))
        .status,
    ).toBe(409);
    expect(
      (await routes.PATCH(request("PATCH", { ...body, expectedVersion: 1 })))
        .status,
    ).toBe(503);
    expect(await proof()).toEqual(saved);
    expect(
      (
        await routes.PATCH(
          request("PATCH", {
            expectedVersion: 1,
            enabled: false,
            dailyLimit: 3,
          }),
        )
      ).status,
    ).toBe(200);
    expect(
      (await engine.query("select * from publishing_policies")).rows,
    ).toEqual([]);
  });
  it("does not trust a stale account, another place or a lost grant", async () => {
    const body = await selectedAccount();
    const before = await proof();
    const save = (intent = body) => routes.PATCH(request("PATCH", intent));
    expect(
      (await save({ ...body, account: { ...body.account, id: randomUUID() } }))
        .status,
    ).toBe(422);
    expect(
      (
        await save({
          ...body,
          account: { ...body.account, version: "f".repeat(64) },
        })
      ).status,
    ).toBe(409);
    expect((await save({ ...body, enabled: false })).status).toBe(422);
    for (const dailyLimit of [0, 1.5, 11])
      expect((await save({ ...body, dailyLimit })).status).toBe(422);
    await engine.exec(
      "UPDATE publishing_accounts SET granted_scopes=ARRAY['https://www.googleapis.com/auth/youtube.readonly']",
    );
    expect((await save()).status).toBe(422);
    expect((await (await choices()).json()).data.items).toEqual([]);
    expect(await proof()).toEqual(before);
  });
  it("rejects missing account data and non-current credentials without creating a policy", async () => {
    const body = await selectedAccount();
    const before = await proof();
    const patch = (account: unknown) =>
      routes.PATCH(request("PATCH", { ...body, account }));
    for (const account of [
      null,
      [],
      { ...body.account, provider: "youtube" },
      { id: body.account.id },
      { ...body.account, version: "later" },
      { ...body.account, id: "missing" },
    ]) {
      expect((await patch(account)).status).toBe(422);
    }
    const verifyAbsent = async () => {
      expect((await (await choices()).json()).data.items).toEqual([]);
      expect((await patch(body.account)).status).toBe(422);
      expect(await proof()).toEqual(before);
    };
    await engine.exec(
      "UPDATE publishing_credential_vault SET expires_at=clock_timestamp()-interval '1 day'",
    );
    await verifyAbsent();
    await engine.exec(
      "UPDATE publishing_credential_vault SET expires_at='2040-01-01',revoked_at=clock_timestamp()",
    );
    await verifyAbsent();
    await engine.exec(
      "UPDATE publishing_credential_vault SET revoked_at=NULL,purpose='performance'",
    );
    await verifyAbsent();
    await engine.exec(
      "UPDATE publishing_credential_vault SET purpose='publishing';UPDATE publishing_accounts SET mode_capabilities='{}'",
    );
    await verifyAbsent();
  });
  it("keeps gated and incompatible modes unavailable even for a real authorized owner", async () => {
    const body = await selectedAccount();
    const before = await proof();
    for (const key of [
      "META_APP_ID",
      "META_APP_SECRET",
      "META_GRAPH_VERSION",
      "LINKEDIN_CLIENT_ID",
      "LINKEDIN_CLIENT_SECRET",
      "LINKEDIN_VERSION",
      "TIKTOK_CLIENT_KEY",
      "TIKTOK_CLIENT_SECRET",
    ])
      vi.stubEnv(key, "controlled");
    const intent = (place: string) =>
      routes.PATCH(request("PATCH", body, randomUUID(), place));
    for (const place of [
      "linkedin",
      "tiktok_inbox",
      "warmed_tiktok",
      "warmed_instagram",
    ])
      expect((await intent(place)).status).toBe(503);
    for (const place of ["instagram", "tiktok_direct"])
      expect((await intent(place)).status).toBe(422);
    expect((await (await choices()).json()).data.unavailablePlaces).toEqual(
      expect.arrayContaining([
        "linkedin",
        "tiktok_inbox",
        "warmed_tiktok",
        "warmed_instagram",
      ]),
    );
    expect(await proof()).toEqual(before);
  });
  it("rolls back the command when account reads fail, then allows the same request to succeed", async () => {
    const body = await selectedAccount();
    const before = await proof();
    const key = randomUUID();
    const submit = () => routes.PATCH(request("PATCH", body, key));
    await engine.exec(
      "ALTER TABLE publishing_accounts RENAME TO temporarily_missing_accounts",
    );
    expect((await choices()).status).toBe(503);
    expect((await submit()).status).toBe(503);
    expect(await proof()).toEqual(before);
    await engine.exec(
      "ALTER TABLE temporarily_missing_accounts RENAME TO publishing_accounts",
    );
    expect((await submit()).status).toBe(200);
  });
  it("withholds compatibility choices and enable from members and outsiders", async () => {
    const body = await selectedAccount();
    const before = await proof();
    for (const [subject, status] of [
      ["member-policy", 403],
      ["outsider-policy", 404],
    ] as const) {
      fixture.clerkUserId = subject;
      expect((await choices()).status).toBe(status);
      expect((await routes.PATCH(request("PATCH", body))).status).toBe(status);
    }
    expect(await proof()).toEqual(before);
  });
});
