import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";

const session = vi.hoisted(() => ({ userId: "", sessionId: "" }));
vi.mock("@clerk/nextjs/server", () => ({
  auth: async () => session,
}));

const url = process.env.PLANNING_CAMPAIGN_TEST_DATABASE_URL;
const origin = "https://calendar-native.invalid";
const times = [
  "2026-11-01T05:30:00.000000Z",
  "2026-11-01T05:30:00.000001Z",
  "2026-11-01T06:30:00.000000Z",
];

async function seedCalendar(
  h: ResearchFixture,
  workspaceId: string,
  ownerId: string,
  groupSize: number,
) {
  // Each 101-row tie crosses a page boundary. The last group repeats the
  // first group's local time in New York after the clocks change.
  const rows = times.flatMap((scheduledAt) =>
    Array.from({ length: groupSize }, () => randomUUID())
      .sort()
      .map((id) => ({ id, scheduledAt })),
  );
  const accountId = randomUUID();
  await h.client.begin(async (tx) => {
    await tx`INSERT INTO publishing_accounts(id,workspace_id,provider,provider_subject,display_name)
      VALUES(${accountId},${workspaceId},'youtube',${accountId},'Controlled calendar')`;
    await tx`INSERT INTO publishing_placements(id,workspace_id,request_key,request_digest,state,current_revision,created_by)
      SELECT id,${workspaceId},id,repeat('a',64),'scheduled',1,${ownerId}
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS fixture(id uuid)`;
    await tx`INSERT INTO publishing_placement_snapshots(
      workspace_id,placement_id,revision,creative_version_id,media_id,media_sha256,media_bytes,
      media_content_type,account_id,mode,caption,audience,disclosures,disclosure_policy_revision,
      source_revision,provider_options,scheduled_at,time_zone,chosen_offset,snapshot_digest)
      SELECT ${workspaceId},id,1,gen_random_uuid(),gen_random_uuid(),repeat('b',64),1,
        'video/mp4',${accountId},'youtube_shorts','Controlled calendar','public','[]',1,
        1,'{}',"scheduledAt",'UTC','+00:00',repeat('c',64)
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb) AS fixture(id uuid,"scheduledAt" timestamptz)`;
  });
  return rows;
}

it.skipIf(!url)(
  "pages a large month across the DST fold and reloads changed statuses through both Calendar routes",
  async () => {
    if (!url) throw new Error("Missing Planning test database URL");
    const h = await openResearchFixture(url);
    try {
      vi.stubEnv("APP_ORIGIN", origin);
      vi.stubEnv(
        "PLANNING_CURSOR_SECRET",
        "controlled-calendar-cursor-proof-0001",
      );
      // Import the mounted routes against the guarded Drizzle instance.
      vi.stubGlobal("__slowlaneDb", h.db);
      const outbound = vi.fn(async () => {
        throw new Error("Calendar must not contact providers");
      });
      vi.stubGlobal("fetch", outbound);
      vi.resetModules();
      expect((await import("@/lib/db")).getDb()).toBe(h.db);
      const { GET: planning } = await import(
        "@/app/api/planning/[...segments]/route"
      );
      const { GET: publishing } = await import(
        "@/app/api/publishing/workspaces/[workspaceId]/calendar/route"
      );
      const owner = await h.ownerFixture();
      const other = await h.ownerFixture();
      const { workspaceId, actor } = owner;
      session.userId = actor.clerkUserId;
      session.sessionId = "first-calendar-session";
      const timezone = "America/New_York";
      await h.client`UPDATE identity_preferences SET timezone=${timezone},version=7
        WHERE user_id IN (${actor.userId},${other.actor.userId})`;
      const rows = await seedCalendar(h, workspaceId, actor.userId, 101);
      await seedCalendar(h, other.workspaceId, other.actor.userId, 1);
      const readMonth = (cursor?: string) =>
        planning(
          new Request(
            origin +
              "/api/planning/calendar?" +
              new URLSearchParams({
                workspaceId,
                month: "2026-11",
                pageSize: "100",
                ...(cursor ? { cursor } : {}),
              }),
          ),
        );
      const readRange = (cursor?: string) =>
        publishing(
          new Request(
            origin +
              `/api/publishing/workspaces/${workspaceId}/calendar?` +
              new URLSearchParams({
                from: "2026-11-01T04:00:00Z",
                to: "2026-12-01T05:00:00Z",
                timezone,
                limit: "100",
                preferenceVersion: "7",
                ...(cursor ? { cursor } : {}),
              }),
          ),
        );
      const cancelled = new Set<string>([rows[99].id, rows[100].id]);
      let monthCursor: string | undefined;
      let rangeCursor: string | undefined;
      for (let offset = 0; offset < rows.length; offset += 100) {
        const monthResponse = await readMonth(monthCursor);
        const rangeResponse = await readRange(rangeCursor);
        expect(monthResponse.status).toBe(200);
        expect(rangeResponse.status).toBe(200);
        const month = (await monthResponse.json()).data;
        const range = (await rangeResponse.json()).data;
        const expected = rows.slice(offset, offset + 100);
        const state = (id: string) =>
          offset > 0 && cancelled.has(id) ? "cancelled" : "scheduled";
        expect(month.items).toMatchObject(
          expected.map(({ id, scheduledAt }) => ({
            id,
            scheduledAt,
            status: state(id),
          })),
        );
        expect(range.items).toMatchObject(
          expected.map(({ id, scheduledAt }) => ({
            placementId: id,
            scheduledAt,
            state: state(id),
            displayOffset: scheduledAt === times[2] ? "-05:00" : "-04:00",
          })),
        );
        if (offset === 0) {
          // Change the last row already seen and the first row still to come.
          await h.client`UPDATE publishing_placements SET state='cancelled'
          WHERE workspace_id=${workspaceId} AND id IN (${rows[99].id},${rows[100].id})`;
        }
        if (offset + 100 < rows.length) {
          expect(month.nextCursor).toEqual(expect.any(String));
          expect(range.nextCursor).toEqual(expect.any(String));
          monthCursor = month.nextCursor;
          rangeCursor = range.nextCursor;
        } else {
          expect(month.nextCursor).toBeNull();
          expect(range.nextCursor).toBeNull();
        }
      }
      session.sessionId = "second-calendar-session";
      const monthReload = (await (await readMonth()).json()).data;
      const rangeReload = (await (await readRange()).json()).data;
      expect(monthReload.items[99]).toMatchObject({
        id: rows[99].id,
        status: "cancelled",
      });
      expect(rangeReload.items[99]).toMatchObject({
        placementId: rows[99].id,
        state: "cancelled",
      });
      const { requireActor } = await import("@/lib/auth/actor");
      const { removeMemberWithDb } = await import(
        "@/modules/identity/application/workspaces"
      );
      const ownerActor = await requireActor();
      session.userId = other.actor.clerkUserId;
      session.sessionId = "other-calendar-session";
      expect((await readMonth(monthReload.nextCursor)).status).toBe(404);
      expect((await readRange(rangeReload.nextCursor)).status).toBe(404);

      // Obtain a member's own cursors before revoking access through Identity.
      await h.client`INSERT INTO identity_memberships(workspace_id,user_id)
        VALUES(${workspaceId},${other.actor.userId})`;
      const memberMonth = (await (await readMonth()).json()).data;
      const memberRange = (await (await readRange()).json()).data;
      expect(memberMonth.nextCursor).toEqual(expect.any(String));
      expect(memberRange.nextCursor).toEqual(expect.any(String));
      expect(
        await removeMemberWithDb(
          h.db,
          ownerActor,
          workspaceId,
          other.actor.userId,
        ),
      ).toEqual({ removed: true });
      expect((await readMonth(memberMonth.nextCursor)).status).toBe(404);
      expect((await readRange(memberRange.nextCursor)).status).toBe(404);
      expect(outbound).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      vi.resetModules();
      await h.close();
    }
  },
  120_000,
);
