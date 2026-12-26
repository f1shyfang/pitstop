// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { sql } from "drizzle-orm";
import postgres from "postgres";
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
import { POST as bootstrap } from "@/app/api/identity/bootstrap/route";
import { PATCH as select } from "@/app/api/identity/me/preferences/route";
import {
  GET,
  PATCH,
} from "@/app/api/identity/workspaces/[workspaceId]/preferences/route";
import {
  useWorkspace,
  WorkspaceProvider,
} from "@/components/providers/workspace-provider";
import { closeDb, getDb } from "@/lib/db";
import {
  identityNativeTarget,
  migrateIdentitySchema,
} from "../infrastructure/identity-native.test-fixture";
import { IdentityNotifications } from "./settings";

const session = vi.hoisted(() => ({
  userId: "",
  sessionId: "",
  isLoaded: true,
  isSignedIn: true,
}));
vi.mock("@clerk/nextjs", () => ({
  useAuth: () => session,
  useClerk: () => ({}),
  SignInButton: () => null,
}));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => ({ ...session }),
  currentUser: async () => ({ id: session.userId, emailAddresses: [] }),
}));
const target = identityNativeTarget();
const origin = "https://settings.test";
const schema = `settings_${randomUUID().replaceAll("-", "")}`;
const path = (workspace: string) =>
  `/api/identity/workspaces/${workspace}/preferences`;
const signIn = (user: string) => {
  session.userId = user;
  session.sessionId = randomUUID();
};

function Switch({ other }: { other: string }) {
  const context = useWorkspace();
  return (
    <button type="button" onClick={() => void context.selectWorkspace(other)}>
      Switch workspace
    </button>
  );
}

const personal = [
  ["Content ready to review", true],
  ["Daily digest", true],
  ["Urgent decisions", true],
  ["Unfinished work", false],
  ["Usage cap", false],
  ["Social accounts", true],
] as const;
const shared = [
  ["All notification email", true],
  ["Failed posts", true],
  ["Disclosure review", true],
] as const;

describe.skipIf(!target)(
  "notification controls through Identity routes and PostgreSQL",
  () => {
    let db: ReturnType<typeof postgres>;
    let created = false;
    let owner: string, member: string, workspace: string, other: string;
    const writes: number[] = [];
    async function dispatch(url: string, init: RequestInit = {}) {
      const request = new Request(origin + url, {
        method: init.method,
        body: init.body,
        headers: { ...init.headers, origin, "sec-fetch-site": "same-origin" },
      });
      if (url === "/api/identity/bootstrap") return bootstrap(request);
      if (url === "/api/identity/me/preferences") return select(request);
      if (url !== path(workspace) && url !== path(other))
        throw new Error("Unexpected request");
      if (request.method === "GET") return GET(request);
      if (request.method !== "PATCH") throw new Error("Unexpected method");
      const response = await PATCH(request);
      writes.push(response.status);
      return response;
    }
    function patch(body: unknown) {
      return dispatch(path(workspace), {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    }
    async function read() {
      const result = await dispatch(path(workspace));
      expect(result.status).toBe(200);
      return (await result.json()).data;
    }
    beforeAll(async () => {
      if (!target) throw new Error("Missing Identity target");
      db = postgres(target.raw, {
        max: 1,
        prepare: false,
        connection: { search_path: schema, statement_timeout: 15000 },
        onnotice: () => {},
      });
      await target.attest(db);
      await db.unsafe(`CREATE SCHEMA "${schema}"`);
      created = true;
      await migrateIdentitySchema(db, schema);
      const url = new URL(target.raw);
      url.searchParams.set("options", `-c search_path=${schema}`);
      vi.stubEnv("DATABASE_URL", url.toString());
      vi.stubEnv("DATABASE_URL_UNPOOLED", undefined);
      vi.stubEnv("APP_ORIGIN", origin);
      const [app] = await getDb().execute(
        sql`SELECT current_schema() AS namespace`,
      );
      expect(app.namespace).toBe(schema);
      vi.stubGlobal("fetch", dispatch);
    }, 120000);
    afterAll(async () => {
      try {
        await closeDb();
        if (created && target) {
          await target.attest(db);
          await db.unsafe(`DROP SCHEMA "${schema}" CASCADE`);
          expect(
            await db`SELECT to_regnamespace(${schema}) IS NULL AS absent`,
          ).toEqual([{ absent: true }]);
        }
      } finally {
        await db?.end({ timeout: 5 });
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      }
    });
    beforeEach(async () => {
      owner = randomUUID();
      member = randomUUID();
      workspace = randomUUID();
      other = randomUUID();
      signIn(owner);
      writes.length = 0;
      await db.begin(async (tx) => {
        await tx`INSERT INTO users(id,clerk_user_id) VALUES(${owner},${owner}),(${member},${member})`;
        await tx`INSERT INTO identity_workspaces(id,name,owner_user_id) VALUES(${workspace},'Alpha',${owner}),(${other},'Beta',${owner})`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id,joined_at) VALUES
        (${workspace},${owner},now()-interval '1 day'),(${workspace},${member},now()-interval '1 day'),(${other},${owner},now()),(${other},${member},now())`;
      });
    });
    afterEach(() => cleanup());

    it.each(["workspace", "member"] as const)(
      "advances a missing %s preference row past the version already shown to competing sessions",
      async (kind) => {
        const initial = await read();
        const version = initial[kind].version;
        const save = (value: boolean) =>
          patch(
            kind === "workspace"
              ? { workspaceVersion: version, failedPosts: value }
              : { memberVersion: version, personal: { dailyDigest: value } },
          );
        const results = await Promise.all([save(false), save(true)]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
        const current = await read();
        expect(current[kind].version).toBe(version + 1);
        expect(
          kind === "workspace"
            ? current.workspace.failedPosts
            : current.member.dailyDigest,
        ).toBe(results[1].status === 200);
        expect(
          await db`SELECT count(*)::int AS n FROM identity_audit_events WHERE workspace_id=${workspace} AND action='identity.preferences.updated'`,
        ).toEqual([{ n: 1 }]);
      },
    );
    function mount() {
      return render(
        <WorkspaceProvider>
          <Switch other={other} />
          <IdentityNotifications />
        </WorkspaceProvider>,
      );
    }
    const checked = async (name: string, value: boolean) => {
      await waitFor(() =>
        expect(
          screen.getByRole("switch", { name }).getAttribute("aria-checked"),
        ).toBe(String(value)),
      );
    };
    const toggle = async (name: string, final: boolean) => {
      fireEvent.click(screen.getByRole("switch", { name }));
      await checked(name, final);
    };

    it("persists all nine switches through a fresh session and keeps personal choices scoped to actor and workspace", async () => {
      const permission = vi.fn();
      vi.stubGlobal("Notification", {
        permission: "denied",
        requestPermission: permission,
      });
      mount();
      await checked("Failed posts", true);
      expect(screen.getByText(/Email delivery is not confirmed/)).toBeTruthy();
      expect(
        screen.getByText(
          /Delivery depends on configured notification services/,
        ),
      ).toBeTruthy();
      for (const [name, initial] of [...shared, ...personal])
        await toggle(name, !initial);
      expect(writes).toEqual(Array(9).fill(200));
      const saved = await read();
      expect(saved.workspace).toEqual({
        language: "English",
        notificationEmailEnabled: false,
        failedPosts: false,
        disclosureReview: false,
        version: 4,
      });
      expect(saved.member).toEqual({
        readyToReview: false,
        dailyDigest: false,
        urgentDecisions: false,
        unfinishedWork: true,
        usageCap: true,
        socialAccounts: false,
        version: 7,
      });
      cleanup();
      signIn(owner);
      mount();
      for (const [name, initial] of [...shared, ...personal])
        await checked(name, !initial);
      fireEvent.click(screen.getByRole("button", { name: "Switch workspace" }));
      for (const [name, initial] of [...shared, ...personal])
        await checked(name, initial);
      await toggle("Daily digest", false);
      cleanup();
      signIn(member);
      mount();
      for (const [name, initial] of personal) await checked(name, initial);
      for (const [name] of shared)
        expect(screen.queryByRole("switch", { name })).toBeNull();
      expect((await read()).workspace).toEqual(saved.workspace);
      await toggle("Usage cap", true);
      signIn(owner);
      expect(await read()).toEqual(saved);
      expect(permission).not.toHaveBeenCalled();
    });

    it.each(["workspace", "member"] as const)(
      "reconciles a stale %s choice and requires deliberate retry with the confirmed version",
      async (kind) => {
        mount();
        const label = kind === "workspace" ? "Failed posts" : "Daily digest";
        await checked(label, true);
        const initial = await read();
        const race =
          kind === "workspace"
            ? {
                workspaceVersion: initial.workspace.version,
                disclosureReview: false,
              }
            : {
                memberVersion: initial.member.version,
                personal: { urgentDecisions: false },
              };
        expect((await patch(race)).status).toBe(200);
        fireEvent.click(screen.getByRole("switch", { name: label }));
        await screen.findByRole("alert");
        expect(writes).toEqual([200, 409]);
        fireEvent.click(
          screen.getByRole("button", { name: "Reload current preferences" }),
        );
        await screen.findByText(/Current saved preferences loaded/);
        await checked(
          kind === "workspace" ? "Disclosure review" : "Urgent decisions",
          false,
        );
        expect(writes).toEqual([200, 409]);
        await toggle(label, false);
        expect(writes).toEqual([200, 409, 200]);
        expect((await read())[kind].version).toBe(3);
      },
    );

    it("rejects owner-only edits by a member and keeps both scopes atomic across a stale mixed save", async () => {
      signIn(member);
      const initial = await read();
      for (const key of [
        "notificationEmailEnabled",
        "failedPosts",
        "disclosureReview",
      ]) {
        expect(
          (
            await patch({
              workspaceVersion: 1,
              [key]: false,
              memberVersion: 1,
              personal: { dailyDigest: false },
            })
          ).status,
        ).toBe(403);
      }
      expect(await read()).toEqual(initial);
      expect(
        (await patch({ workspaceVersion: 1, language: "French" })).status,
      ).toBe(200);
      signIn(owner);
      const before = await read();
      expect(before.workspace).toMatchObject({
        language: "French",
        version: 2,
      });
      expect(
        (
          await patch({
            workspaceVersion: 2,
            failedPosts: false,
            memberVersion: 7,
            personal: { dailyDigest: false },
          })
        ).status,
      ).toBe(409);
      expect(await read()).toEqual(before);
      expect(
        await db`SELECT count(*)::int AS n FROM identity_audit_events WHERE workspace_id=${workspace} AND action='identity.preferences.updated'`,
      ).toEqual([{ n: 1 }]);
    });

    it("rechecks an open owner's controls after demotion and discards the denied save", async () => {
      mount();
      await checked("All notification email", true);
      await db`UPDATE identity_workspaces SET owner_user_id=${member} WHERE id=${workspace}`;
      fireEvent.click(
        screen.getByRole("switch", { name: "All notification email" }),
      );
      await screen.findByText(/Only the workspace owner can change/);
      expect(
        screen.queryByRole("switch", { name: "All notification email" }),
      ).toBeNull();
      expect(writes).toEqual([403]);
      expect((await read()).workspace.notificationEmailEnabled).toBe(true);
      await toggle("Urgent decisions", false);
      expect(writes).toEqual([403, 200]);
    });

    it("rejects a personal save captured under another workspace or actor even when both version numbers match", async () => {
      const prior = await read();
      const body = {
        memberVersion: prior.member.version,
        membershipId: prior.membershipId,
        personal: { dailyDigest: false },
      };
      const result = await dispatch(path(other), {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      expect(result.status).toBe(409);
      signIn(member);
      expect((await patch(body)).status).toBe(409);
      expect(
        await db`SELECT count(*)::int AS n FROM identity_member_preferences WHERE workspace_id IN (${workspace},${other})`,
      ).toEqual([{ n: 0 }]);
    });

    it("denies stale reads and writes after revocation while preserving access elsewhere", async () => {
      signIn(member);
      const prior = await read();
      expect(
        (await patch({ memberVersion: 1, personal: { dailyDigest: false } }))
          .status,
      ).toBe(200);
      await db`DELETE FROM identity_memberships WHERE workspace_id=${workspace} AND user_id=${member}`;
      expect((await dispatch(path(workspace))).status).toBe(404);
      expect(
        (
          await patch({
            membershipId: prior.membershipId,
            memberVersion: 2,
            personal: { dailyDigest: true },
          })
        ).status,
      ).toBe(404);
      expect(
        await db`SELECT count(*)::int AS n FROM identity_member_preferences WHERE workspace_id=${workspace} AND user_id=${member}`,
      ).toEqual([{ n: 0 }]);
      expect((await dispatch(path(other))).status).toBe(200);
    });

    it("does not apply an old session’s pending choice to a replacement membership with the same version", async () => {
      signIn(member);
      mount();
      await checked("Daily digest", true);
      await db.begin(async (tx) => {
        await tx`DELETE FROM identity_memberships WHERE workspace_id=${workspace} AND user_id=${member}`;
        await tx`INSERT INTO identity_memberships(workspace_id,user_id) VALUES(${workspace},${member})`;
        await tx`INSERT INTO identity_member_preferences(workspace_id,user_id) VALUES(${workspace},${member})`;
      });
      fireEvent.click(screen.getByRole("switch", { name: "Daily digest" }));
      await waitFor(() => expect(writes).toEqual([409]));
      expect((await read()).member.dailyDigest).toBe(true);
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Reload current preferences",
        }),
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Refresh workspace" }),
      );
      await checked("Daily digest", true);
      await toggle("Daily digest", false);
      expect(writes).toEqual([409, 200]);
      expect((await read()).member.version).toBe(2);
    });
  },
);
