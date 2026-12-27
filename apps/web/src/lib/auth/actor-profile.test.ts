import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { POST as bootstrap } from "@/app/api/identity/bootstrap/route";
import { GET as me } from "@/app/api/identity/me/route";
import * as schema from "@/lib/db/schema";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  currentUser: vi.fn(),
  getDb: vi.fn(),
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: mocks.auth,
  currentUser: mocks.currentUser,
}));
vi.mock("@/lib/db", () => ({ getDb: mocks.getDb }));

const origin = "https://actor.example.test";
const database = new PGlite();
const image = "https://img.clerk.com/profile.png";
const profile = {
  id: "user_profile",
  primaryEmailAddressId: "primary",
  emailAddresses: [
    {
      id: "primary",
      emailAddress: "Member@Example.Test",
      verification: { status: "verified" },
    },
  ],
  firstName: "Renée",
  lastName: "Taylor",
  username: "r_taylor",
  imageUrl: image,
};
function refresh() {
  return bootstrap(
    new Request(`${origin}/api/identity/bootstrap`, {
      method: "POST",
      headers: {
        origin,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: "{}",
    }),
  );
}
async function savedActor() {
  const response = await refresh();
  expect(response.status).toBe(200);
  return (await response.json()).data.actor;
}
async function snapshot() {
  return (
    await database.query(`SELECT
      (SELECT jsonb_agg(u) FROM users u) AS users,
      (SELECT jsonb_agg(p) FROM identity_preferences p) AS preferences`)
  ).rows;
}

describe("Identity bootstrap profile mirror", () => {
  beforeAll(async () => {
    vi.stubEnv("APP_ORIGIN", origin);
    for (const migration of [
      "0000_create_users",
      "0001_sudden_salo",
      "0002_identity_foundation",
    ]) {
      await database.exec(
        await readFile(
          new URL(`../../../drizzle/${migration}.sql`, import.meta.url),
          "utf8",
        ),
      );
    }
    mocks.getDb.mockReturnValue(drizzle(database, { schema }));
  }, 30000);
  beforeEach(async () => {
    await database.exec("DELETE FROM users");
    mocks.auth.mockResolvedValue({
      userId: profile.id,
      sessionId: "active_session",
    });
    mocks.currentUser.mockReset().mockResolvedValue(profile);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    await database.close();
  });

  it.each(["first visit", "return visit"])(
    "returns a safe retryable profile failure without writing on %s",
    async (visit) => {
      const old = visit === "return visit" ? await savedActor() : null;
      const before = await snapshot();
      mocks.currentUser.mockRejectedValueOnce(
        new Error("private provider detail"),
      );
      const response = await refresh();
      expect(response.status).toBe(503);
      const body = await response.json();
      expect(body.error.code).toBe("PROVIDER_UNAVAILABLE");
      expect(JSON.stringify(body)).not.toContain("private provider detail");
      expect(await snapshot()).toEqual(before);
      if (old) {
        const persisted = await me(new Request(`${origin}/api/identity/me`));
        expect((await persisted.json()).data.actor).toEqual(old);
        expect(mocks.currentUser).toHaveBeenCalledTimes(2);
      }
      const retried = await savedActor();
      expect(retried.displayName).toBe("Renée Taylor");
      if (old) expect(retried.id).toBe(old.id);
    },
  );

  it("trims the full name, falls back to username, then clears removed profile fields", async () => {
    mocks.currentUser.mockResolvedValueOnce({
      ...profile,
      fullName: "  Renée Taylor  ",
      firstName: "  Renée",
      lastName: "Taylor  ",
    });
    const first = await savedActor();
    expect(first).toMatchObject({
      displayName: "Renée Taylor",
      email: "member@example.test",
      imageUrl: image,
    });
    mocks.currentUser.mockResolvedValueOnce({
      ...profile,
      fullName: " ",
      firstName: " ",
      lastName: null,
      username: "  r_taylor  ",
    });
    expect(await savedActor()).toMatchObject({
      id: first.id,
      displayName: "r_taylor",
    });
    mocks.currentUser.mockResolvedValueOnce({
      ...profile,
      firstName: null,
      lastName: null,
      username: " ",
      imageUrl: null,
    });
    expect(await savedActor()).toMatchObject({
      id: first.id,
      displayName: null,
      email: "member@example.test",
      imageUrl: null,
    });
  });

  it("bounds the stored display name by Unicode characters", async () => {
    const name = `${"a".repeat(199)}🌿`;
    mocks.currentUser.mockResolvedValueOnce({
      ...profile,
      firstName: `${name}x`,
      lastName: null,
    });
    expect((await savedActor()).displayName).toBe(name);
  });

  it.each([
    "invalid",
    "http://img.clerk.com/profile.png",
    "https://login:password@img.clerk.com/profile.png",
    `${image}${"x".repeat(2048)}`,
    `${image}${"🌿".repeat(180)}`,
  ])(
    "drops an invalid profile image without blocking sign-in (%#)",
    async (imageUrl) => {
      const previous = await savedActor();
      mocks.currentUser.mockResolvedValueOnce({ ...profile, imageUrl });
      expect(await savedActor()).toMatchObject({
        id: previous.id,
        imageUrl: null,
      });
    },
  );

  it("still rejects absent and mismatched subjects before any refresh", async () => {
    await savedActor();
    const before = await snapshot();
    for (const invalid of [null, { ...profile, id: "other" }]) {
      mocks.currentUser.mockResolvedValueOnce(invalid);
      expect((await refresh()).status).toBe(401);
      expect(await snapshot()).toEqual(before);
    }
  });
});
