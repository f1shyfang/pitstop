import { sql } from "drizzle-orm";
import type { BillingDatabase } from "./credit-ledger";

export type ProviderEffect = {
  id: string;
  kind: string;
  effectKey: string;
  payload: Record<string, unknown>;
  leaseToken: string;
  attempts: number;
};
export type CaptureDisposition =
  | { disposition: "committed_completed" }
  | { disposition: "retry" }
  | { disposition: "lease_lost" };
export type EffectHandler = (effect: ProviderEffect) => Promise<
  // biome-ignore lint/suspicious/noConfusingVoidType: Existing noncapture handlers resolve normally.
  void | CaptureDisposition
>;
function resultRows<T>(value: unknown): T[] {
  return Array.isArray(value)
    ? (value as T[])
    : ((value as { rows?: T[] }).rows ?? []);
}

/** Claims bounded work with PostgreSQL SKIP LOCKED; each completion is fenced by its lease token. */
export function createBillingOutboxRunner(
  db: BillingDatabase,
  handler: EffectHandler,
) {
  async function claim(
    batchSize = 10,
    leaseSeconds = 45,
  ): Promise<ProviderEffect[]> {
    const boundedBatch = Math.max(1, Math.min(25, Math.floor(batchSize)));
    const boundedLease = Math.max(10, Math.min(120, Math.floor(leaseSeconds)));
    return db.transaction(async (tx) => {
      const result = await tx.execute(sql`
        with candidates as (
          select id from billing_provider_outbox
          where ((state in ('pending','retry') and available_at <= now())
            or (state='processing' and (lease_until is null or lease_until < now())))
          order by available_at asc, created_at asc
          for update skip locked limit ${boundedBatch}
        )
        update billing_provider_outbox o set state='processing', attempts=o.attempts+1,
          lease_token=gen_random_uuid(), lease_until=now()+(${boundedLease} || ' seconds')::interval
        from candidates c where o.id=c.id
        returning o.id, o.kind, o.effect_key, o.payload, o.lease_token, o.attempts`);
      const records = resultRows<{
        id: string;
        kind: string;
        effect_key: string;
        payload: Record<string, unknown>;
        lease_token: string;
        attempts: number;
      }>(result);
      return records.map((row) => ({
        id: row.id,
        kind: row.kind,
        effectKey: row.effect_key,
        payload: row.payload,
        leaseToken: row.lease_token,
        attempts: row.attempts,
      }));
    });
  }

  async function finish(
    effect: ProviderEffect,
    outcome: "completed" | "retry",
    delaySeconds = 15,
  ) {
    return db.transaction(async (tx) => {
      const updated = await tx.execute(sql`
        update billing_provider_outbox set state=${outcome}, lease_token=null, lease_until=null,
          available_at=case when ${outcome}='retry' then now()+(${Math.max(1, Math.min(delaySeconds, 3600))} || ' seconds')::interval else available_at end
        where id=${effect.id} and state='processing' and lease_token=${effect.leaseToken} returning id`);
      return Array.isArray(updated)
        ? updated.length === 1
        : (updated as { rows?: unknown[] }).rows?.length === 1;
    });
  }

  async function runOnce(batchSize = 10) {
    const claimed = await claim(batchSize);
    let completed = 0;
    let retried = 0;
    for (const effect of claimed) {
      try {
        const result = await handler(effect);
        if (result?.disposition === "retry") {
          if (
            await finish(
              effect,
              "retry",
              Math.min(3600, 15 * 2 ** Math.min(8, effect.attempts - 1)),
            )
          )
            retried += 1;
        } else if (result?.disposition === "committed_completed") {
          completed += 1;
        } else if (result?.disposition !== "lease_lost") {
          if (await finish(effect, "completed")) completed += 1;
        }
      } catch {
        if (
          await finish(
            effect,
            "retry",
            Math.min(3600, 15 * 2 ** Math.min(8, effect.attempts - 1)),
          )
        )
          retried += 1;
      }
    }
    return { claimed: claimed.length, completed, retried };
  }
  return { claim, finish, runOnce };
}
