import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { expect, it, vi } from "vitest";
import { POST as preview } from "@/app/api/brand/[workspaceId]/pdf-preview/route";
import { GET, PATCH } from "@/app/api/brand/[workspaceId]/profile/route";
import { closeDb, getDb } from "@/lib/db";
import { fixturePdf } from "../evaluation/pdf-fixture";
import { resetBrandCompositionForTests } from "./runtime";

const session = vi.hoisted(() => ({
  userId: `brand_pdf_${crypto.randomUUID()}`,
  sessionId: "fixture",
}));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => session }));
const control = process.env.TEST_DATABASE_URL_UNPOOLED;
it.runIf(process.env.VERIFY_BRAND_PDF === "1" && !!control)(
  "previews privately, persists a reviewed correction and blocks stale and revoked reads",
  async () => {
    const target = new URL(control ?? "");
    if (
      !["postgres:", "postgresql:"].includes(target.protocol) ||
      target.hostname !== "127.0.0.1" ||
      !target.port ||
      !/^(?:\/test_[a-z0-9_]+)$/.test(target.pathname) ||
      target.search ||
      target.hash
    )
      throw Error("Use an isolated loopback test database");
    const database = `brand_pdf_${randomUUID().replaceAll("-", "")}`;
    const admin = postgres(target.href, { max: 1, onnotice: () => {} });
    const workspaceId = randomUUID();
    const actor = randomUUID();
    const owner = randomUUID();
    const origin = "http://127.0.0.1:3000";
    const base = `${origin}/api/brand/${workspaceId}`;
    const context = { params: Promise.resolve({ workspaceId }) };
    const headers = { origin, "sec-fetch-site": "same-origin" };
    const review = (revision: number) =>
      preview(
        new Request(`${base}/pdf-preview`, {
          method: "POST",
          headers: {
            ...headers,
            "Content-Type": "application/pdf",
            "X-Brand-Pdf-Rights": "confirmed",
            "X-Brand-Revision": String(revision),
          },
          body: fixturePdf([
            "Name: Incorrect",
            "Brand name: Workshop",
            "Summary: Private suggestion",
          ]),
        }),
        context,
      );
    try {
      await admin`create database ${admin(database)} template template0`;
      target.pathname = `/${database}`;
      const db = postgres(target.href, { max: 1, onnotice: () => {} });
      try {
        vi.stubEnv("NODE_ENV", "development");
        vi.stubEnv("APP_ORIGIN", origin);
        vi.stubEnv("BRAND_PDF_WORKSPACE_ID", workspaceId);
        vi.stubEnv("DATABASE_URL", target.href);
        vi.stubEnv("DATABASE_URL_UNPOOLED", target.href);
        vi.stubGlobal(
          "fetch",
          vi.fn().mockRejectedValue(new Error("Unexpected network request")),
        );
        await migrate(getDb(), {
          migrationsFolder: fileURLToPath(
            new URL("../../../../drizzle/", import.meta.url),
          ),
        });
        await db.begin(async (sql) => {
          await sql`insert into users(id,clerk_user_id) values(${actor},${session.userId}),(${owner},${randomUUID()})`;
          await sql`insert into identity_workspaces(id,name,owner_user_id) values(${workspaceId},'Workshop',${owner})`;
          await sql`insert into identity_memberships(workspace_id,user_id) values(${workspaceId},${actor}),(${workspaceId},${owner})`;
        });
        const result = await review(0);
        expect(result.status).toBe(200);
        expect((await result.json()).data.candidates).toEqual([
          { field: "name", options: ["Incorrect", "Workshop"] },
          { field: "whatYouDo", options: ["Private suggestion"] },
        ]);
        expect(await db`select * from brand_profiles`).toHaveLength(0);
        const key = randomUUID();
        for (const replayed of [false, true]) {
          const save = await PATCH(
            new Request(`${base}/profile`, {
              method: "PATCH",
              headers: {
                ...headers,
                "Content-Type": "application/json",
                "Idempotency-Key": key,
              },
              body: JSON.stringify({
                expectedRevision: 0,
                patch: { name: "Workshop Studio" },
              }),
            }),
            context,
          );
          expect(save.status).toBe(200);
          expect((await save.json()).data.replayed).toBe(replayed);
        }
        const current = await GET(new Request(`${base}/profile`), context);
        expect((await current.json()).data.fields).toEqual({
          name: {
            value: "Workshop Studio",
            provenance: { source: "user", actorId: actor },
          },
        });
        expect((await review(0)).status).toBe(409);
        await db`delete from identity_memberships where workspace_id=${workspaceId} and user_id=${actor}`;
        const revoked = await review(1);
        expect(revoked.status).toBe(404);
        expect(await revoked.text()).not.toContain("Private suggestion");
        expect(fetch).not.toHaveBeenCalled();
      } finally {
        resetBrandCompositionForTests();
        await closeDb();
        await db.end();
        await admin`drop database ${admin(database)}`;
      }
    } finally {
      await admin.end();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  },
  90000,
);
