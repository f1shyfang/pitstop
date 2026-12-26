import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  openResearchFixture,
  type ResearchFixture,
} from "@/modules/intelligence/infrastructure/pilot-research-protocol.test-fixture";
import { PILOT_METERS } from "../domain/pilot-policy";

const url = process.env.PILOT_ENROLLMENT_TEST_DATABASE_URL;
if (process.env.PILOT_ENROLLMENT_NATIVE_REQUIRED === "true" && !url)
  throw new Error("PILOT_ENROLLMENT_TEST_DATABASE_URL_required");

describe.skipIf(!url)(
  "genuine pilot enrollment with an application clock behind PostgreSQL",
  () => {
    let h: ResearchFixture;
    beforeAll(async () => {
      if (!url) throw new Error("owned native enrollment database required");
      h = await openResearchFixture(url);
    }, 120_000);
    afterAll(async () => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
      if (h) await h.close();
    });

    it("commits genuine opening projections without moving their database timestamps backwards", async () => {
      const applicationTime = Date.now() - 1_000;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(applicationTime);
      let owner: Awaited<ReturnType<ResearchFixture["ownerFixture"]>>;
      try {
        owner = await h.ownerFixture();
      } finally {
        vi.useRealTimers();
      }
      const [grant] = await h.client`
      SELECT g.state, array_agg(u.meter::text ORDER BY u.meter) AS meters,
        bool_and(u.version >= 1) AS versioned,
        bool_and(u.updated_at > g.created_at) AS database_clock_preserved
      FROM billing_pilot_grants g
      JOIN billing_pilot_usage u ON u.grant_id=g.id AND u.workspace_id=g.workspace_id
      WHERE g.workspace_id=${owner.workspaceId}
      GROUP BY g.state
    `;
      expect(grant).toMatchObject({
        state: "active",
        versioned: true,
        database_clock_preserved: true,
      });
      expect(grant.meters).toEqual([...PILOT_METERS].sort());
    });
  },
);
