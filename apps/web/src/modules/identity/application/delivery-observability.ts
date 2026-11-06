import "server-only";
import { sql } from "drizzle-orm";
import type { AppDb } from "@/lib/db";
import { identityInvitationAttempts } from "@/lib/db/schema";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type { DeliveryEvent } from "@/modules/identity/infrastructure/observability";

const PURPOSE = "identity.jobs.run";

export type DeliveryQueueSnapshot = Readonly<{
  sampledAt: Date;
  queuedCount: number;
  startedCount: number;
  oldestQueuedAgeSeconds: number;
  expiredStartedCount: number;
  unknownCount: number;
}>;

type RawSnapshot = {
  sampledAt: Date;
  queuedCount: number;
  startedCount: number;
  oldestQueuedAgeSeconds: number;
  expiredStartedCount: number;
  unknownCount: number;
};

export function deliverySnapshotEvents(
  snapshot: DeliveryQueueSnapshot,
): DeliveryEvent[] {
  return [
    {
      action: "delivery_queue",
      count: snapshot.queuedCount,
      ageSeconds:
        snapshot.queuedCount === 0 ? 0 : snapshot.oldestQueuedAgeSeconds,
    },
    { action: "delivery_expired_started", count: snapshot.expiredStartedCount },
    { action: "delivery_unknown", count: snapshot.unknownCount },
  ];
}

/** One service-only, fixed-shape aggregate query. No attempt rows leave this module. */
export async function sampleDeliveryQueueWithDb(
  db: AppDb,
  capability: ServiceCapability,
): Promise<DeliveryQueueSnapshot> {
  assertServiceCapability(capability, PURPOSE);
  const status = identityInvitationAttempts.status;
  const startedExpiry = identityInvitationAttempts.leaseExpiresAt;
  const createdAt = identityInvitationAttempts.createdAt;
  const queued = sql`count(*) filter (where ${status} = 'queued')`;
  const [row] = (await db
    .select({
      sampledAt: sql<Date>`now()`.as("sampled_at"),
      queuedCount: sql<number>`${queued}::int`.as("queued_count"),
      startedCount:
        sql<number>`count(*) filter (where ${status} = 'started')::int`.as(
          "started_count",
        ),
      oldestQueuedAgeSeconds: sql<number>`case
        when ${queued} = 0 then 0::double precision
        else greatest(0::double precision,
          extract(epoch from (now() - min(${createdAt}) filter (where ${status} = 'queued')))
        )
      end`.as("oldest_queued_age_seconds"),
      expiredStartedCount: sql<number>`count(*) filter (
        where ${status} = 'started' and ${startedExpiry} <= now()
      )::int`.as("expired_started_count"),
      unknownCount:
        sql<number>`count(*) filter (where ${status} = 'unknown')::int`.as(
          "unknown_count",
        ),
    })
    .from(identityInvitationAttempts)) as RawSnapshot[];
  // Scope may be disabled while the DB read is in flight. The caller may only
  // emit/use this aggregate if the exact-purpose capability is still enabled.
  assertServiceCapability(capability, PURPOSE);
  return {
    sampledAt: row.sampledAt,
    queuedCount: Math.max(0, Math.trunc(row.queuedCount)),
    startedCount: Math.max(0, Math.trunc(row.startedCount)),
    oldestQueuedAgeSeconds: Math.max(
      0,
      Number(row.oldestQueuedAgeSeconds) || 0,
    ),
    expiredStartedCount: Math.max(0, Math.trunc(row.expiredStartedCount)),
    unknownCount: Math.max(0, Math.trunc(row.unknownCount)),
  };
}
