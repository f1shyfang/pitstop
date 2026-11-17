import { z } from "zod";

export const PILOT_PUBLICATION_PROTOCOL = "pilot_publishing_post_v1" as const;
export const publicationBatchSchema = z.strictObject({
  maxJobs: z.number().int().min(1).max(25).default(10),
  maxRuntimeMs: z.number().int().min(100).max(25_000).default(20_000),
});
export type PublicationBatchInput = z.input<typeof publicationBatchSchema>;
export type PublicationBudget = Readonly<{
  deadlineAtMs: number;
  monotonicDeadlineAtMs?: number;
  signal?: AbortSignal;
}>;
export function assertPublicationBudget(budget: PublicationBudget): number {
  const deadlineAtMs = budget.deadlineAtMs,
    monotonicDeadlineAtMs = budget.monotonicDeadlineAtMs,
    signal = budget.signal;
  const remaining = Math.floor(
    Math.min(
      deadlineAtMs - Date.now(),
      monotonicDeadlineAtMs === undefined
        ? Infinity
        : monotonicDeadlineAtMs - performance.now(),
    ),
  );
  if (
    !Number.isSafeInteger(deadlineAtMs) ||
    !Number.isFinite(remaining) ||
    (monotonicDeadlineAtMs !== undefined &&
      !Number.isFinite(monotonicDeadlineAtMs)) ||
    (signal !== undefined && !(signal instanceof AbortSignal)) ||
    signal?.aborted ||
    remaining <= 0
  )
    throw new PublicationBudgetError();
  return remaining;
}
export class PublicationBudgetError extends Error {
  constructor() {
    super("Publication worker budget exhausted.");
  }
}
export type PublicationPhase =
  | "initialize"
  | "upload"
  | "probe"
  | "verify"
  | "recover";
const sha = z.string().regex(/^[a-f0-9]{64}$/u);
const remote = z.string().min(1).max(256);
const session = z.object({
  sealedSession: z.instanceof(Uint8Array),
  sessionKeyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/u),
});
/** Closed protocol outcomes. Only public can capture; only verified local
 * nonsubmission/cancellation can release. A remote failure remains held until
 * an additional exact non-delivery proof is implemented. */
export const publicationOutcomeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("session"), ...session.shape }),
  z.strictObject({
    kind: z.literal("progress"),
    nextOffset: z.number().int().nonnegative().max(52_428_800),
  }),
  z.strictObject({ kind: z.literal("video"), remoteId: remote }),
  z.strictObject({
    kind: z.literal("public"),
    remoteId: remote,
    evidenceHash: sha,
  }),
  z.strictObject({
    kind: z.literal("unknown"),
    reason: z.enum([
      "request_uncertain",
      "evidence_unavailable",
      "provider_failed",
      "authority_unavailable",
      "configuration_unavailable",
    ]),
  }),
  z.strictObject({
    kind: z.literal("nonsubmitted"),
    reason: z.literal("deadline_before_dispatch"),
  }),
  z.strictObject({
    kind: z.literal("unsent"),
    reason: z.enum(["authority_revoked", "grant_revoked", "schedule_overdue"]),
  }),
  z.strictObject({
    kind: z.literal("cancelled"),
    reason: z.literal("cancelled_before_claim"),
  }),
]);
export type PublicationOutcome = z.infer<typeof publicationOutcomeSchema>;
export function assertPhaseOutcome(
  phase: PublicationPhase | null,
  outcome: PublicationOutcome,
): void {
  const legal =
    phase === "initialize"
      ? ["session", "unknown", "nonsubmitted"]
      : phase === "upload"
        ? ["progress", "video", "unknown", "nonsubmitted"]
        : phase === "probe"
          ? ["progress", "video", "unknown", "nonsubmitted"]
          : phase === "verify"
            ? ["public", "unknown", "nonsubmitted"]
            : phase === "recover"
              ? ["session", "video", "public"]
              : ["cancelled", "unsent"];
  if (!legal.includes(outcome.kind))
    throw new Error("publication_phase_outcome_mismatch");
}
