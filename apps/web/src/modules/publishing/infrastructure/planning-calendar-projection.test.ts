import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppTx } from "@/lib/db";
import {
  parsePublishingCalendarCursor,
  parsePublishingCalendarQuery,
} from "../application/calendar";
import { readPlanningCalendarProjection } from "./planning-calendar-projection";

const fixture = vi.hoisted(() => ({ list: vi.fn(), construct: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("./repository", () => ({
  PublishingRepository: class {
    constructor(...args: unknown[]) {
      fixture.construct(...args);
    }
    listCalendar(input: unknown) {
      return fixture.list(input);
    }
  },
}));
const tx = {} as AppTx;
const query = {
  ...parsePublishingCalendarQuery(
    new URLSearchParams({
      from: "2026-10-01T00:00:00Z",
      to: "2026-11-01T00:00:00Z",
      timezone: "UTC",
      limit: "1",
      preferenceVersion: "3",
    }),
    "workspace-a",
  ),
  month: "2026-10",
};
const row = {
  placementId: "00000000-0000-4000-8000-000000000001",
  revision: 4,
  state: "processing",
  reason: "sending",
  scheduledAt: "2026-10-01T12:00:00.123456Z",
  sourceTimeZone: "UTC",
  chosenOffset: "+00:00",
  campaignId: "00000000-0000-4000-8000-000000000003",
  accountId: "00000000-0000-4000-8000-000000000004",
  caption: "  Real selected caption\nwith  spaces  ",
};
beforeEach(() => {
  fixture.construct.mockReset();
  fixture.list.mockReset().mockResolvedValue([row]);
});
describe("owning Planning calendar projection", () => {
  it("projects only safe current snapshot fields using the supplied transaction and owner query", async () => {
    expect(await readPlanningCalendarProjection(tx, query)).toEqual({
      items: [
        {
          source: "publishing",
          id: row.placementId,
          campaignId: row.campaignId,
          scheduledAt: row.scheduledAt,
          status: "processing",
          reason: "sending",
          title: "Real selected caption with spaces",
          accountRef: { kind: "organic", id: row.accountId },
          sourceVersion: "4",
          href: `/strategy/calendar?month=2026-10&placementId=${row.placementId}`,
        },
      ],
      nextCursor: null,
    });
    expect(fixture.construct).toHaveBeenCalledWith(tx, "workspace-a");
    expect(fixture.list).toHaveBeenCalledWith(query);
  });
  it("returns the existing raw owner cursor from the last included microsecond-exact item", async () => {
    fixture.list.mockResolvedValue([
      row,
      { ...row, placementId: "00000000-0000-4000-8000-000000000002" },
    ]);
    const page = await readPlanningCalendarProjection(tx, query);
    expect(page.items).toHaveLength(1);
    if (!page.nextCursor) throw Error("expected_owner_cursor");
    expect(parsePublishingCalendarCursor(page.nextCursor, query)).toEqual({
      scheduledAt: row.scheduledAt,
      placementId: row.placementId,
    });
  });
  it("preserves null campaign, raw cancelled status and compact bounded title without inventing a campaign", async () => {
    fixture.list.mockResolvedValue([
      {
        ...row,
        campaignId: null,
        state: "cancelled",
        reason: "cancelled_by_member",
        caption: "x".repeat(220),
      },
    ]);
    const page = await readPlanningCalendarProjection(tx, query);
    expect(page.items[0]).toMatchObject({
      campaignId: null,
      status: "cancelled",
      reason: "cancelled_by_member",
      title: "x".repeat(200),
    });
  });
  it("keeps empty success distinct and rejects invalid month input before querying", async () => {
    fixture.list.mockResolvedValue([]);
    expect(await readPlanningCalendarProjection(tx, query)).toEqual({
      items: [],
      nextCursor: null,
    });
    fixture.list.mockClear();
    await expect(
      readPlanningCalendarProjection(tx, {
        ...query,
        month: "2026-13&placementId=other",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(fixture.list).not.toHaveBeenCalled();
  });
});
