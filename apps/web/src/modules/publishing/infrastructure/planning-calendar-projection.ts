import "server-only";
import type { AppTx } from "@/lib/db";
import {
  encodePublishingCalendarCursor,
  type PublishingCalendarQuery,
  projectPublishingCalendarItem,
} from "../application/calendar";
import { PublishingError } from "../domain/errors";
import { PublishingRepository } from "./repository";

export type PlanningCalendarProjectionItem = Readonly<{
  source: "publishing";
  id: string;
  campaignId: string | null;
  scheduledAt: string;
  status: string;
  reason: string | null;
  title: string;
  accountRef: { kind: "organic"; id: string };
  sourceVersion: string;
  href: string;
}>;

/** Supplied Identity AppTx; the owner query retains tenant/current snapshot/time/keyset authority. */
export async function readPlanningCalendarProjection(
  tx: AppTx,
  input: PublishingCalendarQuery & { month: string },
): Promise<{
  items: PlanningCalendarProjectionItem[];
  nextCursor: string | null;
}> {
  if (!/^(?:20\d{2}|2100)-(?:0[1-9]|1[0-2])$/.test(input.month))
    throw new PublishingError("VALIDATION_ERROR", "Calendar month is invalid.");
  const rows = await new PublishingRepository(
    tx,
    input.workspaceId,
  ).listCalendar(input);
  const items = rows
    .slice(0, input.limit)
    .map((row): PlanningCalendarProjectionItem => {
      const item = projectPublishingCalendarItem(row, input.timeZone);
      const query = new URLSearchParams({
        month: input.month,
        placementId: row.placementId,
      });
      return {
        source: "publishing",
        id: row.placementId,
        campaignId: row.campaignId,
        scheduledAt: item.scheduledAt,
        status: row.state,
        reason: row.reason,
        title:
          row.caption.replace(/\s+/gu, " ").trim().slice(0, 200) ||
          "Untitled placement",
        accountRef: { kind: "organic", id: row.accountId },
        sourceVersion: String(row.revision),
        href: `/strategy/calendar?${query}`,
      };
    });
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      rows.length > input.limit && last
        ? encodePublishingCalendarCursor(input, {
            scheduledAt: last.scheduledAt,
            placementId: last.id,
          })
        : null,
  };
}
