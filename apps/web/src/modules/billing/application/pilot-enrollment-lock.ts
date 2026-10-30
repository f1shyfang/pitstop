import "server-only";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/auth/actor";
import type { AppTx } from "@/lib/db";

const witnessBrand: unique symbol = Symbol("PilotEnrollmentLock");
export type PilotEnrollmentLock = Readonly<{
  readonly [witnessBrand]: true;
}>;

type Binding = Readonly<{ tx: AppTx; actorId: string }>;
const bindings = new WeakMap<object, Binding>();

/** Acquire the verified actor's durable preference row before any workspace lock. */
export async function lockPilotEnrollmentActorInTransaction(
  tx: AppTx,
  actor: Actor,
): Promise<PilotEnrollmentLock> {
  await tx.execute(sql`
    INSERT INTO identity_preferences (user_id)
    VALUES (${actor.userId})
    ON CONFLICT (user_id) DO NOTHING
  `);
  const locked = await tx.execute(sql`
    SELECT user_id FROM identity_preferences
    WHERE user_id = ${actor.userId}
    FOR UPDATE
  `);
  if (!rows(locked).length)
    throw new Error("Actor enrollment lock unavailable");
  const witness = Object.freeze({
    [witnessBrand]: true,
  }) as PilotEnrollmentLock;
  bindings.set(witness, { tx, actorId: actor.userId });
  return witness;
}

/** Internal consumer check: a structurally copied value never carries this binding. */
export function assertPilotEnrollmentLock(
  witness: PilotEnrollmentLock,
  tx: AppTx,
  actor: Actor,
): void {
  const binding =
    witness && typeof witness === "object" ? bindings.get(witness) : undefined;
  if (!binding || binding.tx !== tx || binding.actorId !== actor.userId)
    throw new Error(
      "Pilot enrollment requires its same-transaction actor lock",
    );
}

function rows(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  const result = value as { rows?: unknown[] } | null;
  return result?.rows ?? [];
}
