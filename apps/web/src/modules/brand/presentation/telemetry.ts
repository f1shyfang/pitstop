import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { brandMutationDetails } from "../application/brand-service";
import { type BrandAuditAction, brandActionNames } from "./audit";

const count = z.number().int().nonnegative().safe();
const request = z.object({
  operation: z.enum(brandActionNames),
  requestId: z.string().uuid(),
});

export const brandEventSchema = z.union([
  request
    .extend({
      event: z.literal("request"),
      outcome: z.enum([
        "committed",
        "replayed",
        "validation",
        "conflict",
        "unavailable",
        "failed",
      ]),
      durationMs: count,
      status: count.max(599),
    })
    .strict(),
  request
    .extend({
      event: z.enum([
        "save_committed",
        "media_associated",
        "suggestions_applied",
      ]),
      eventId: z.string().regex(/^[a-f0-9]{64}$/),
      revision: count.optional(),
      acceptedSuggestionCount: count.max(2).optional(),
      correctionCount: count.optional(),
    })
    .strict(),
  z
    .object({
      event: z.literal("refresh_queue"),
      active: count,
      runnable: count,
      delayed: count,
      oldestRunnableMs: count,
    })
    .strict(),
  z
    .object({
      event: z.literal("refresh_sweep"),
      outcome: z.enum(["completed", "unavailable"]),
      claimed: count,
      succeeded: count,
      failed: count,
      fenced: count,
      offeredSuggestionCount: count.max(2).optional(),
    })
    .strict(),
  z.object({ event: z.literal("refresh_queue_unavailable") }).strict(),
]);
type Event = z.infer<typeof brandEventSchema>;

// Receipts are authoritative across processes. This bounded cache only suppresses
// repeated log delivery within a process. Collectors also group by eventId.
export function createBrandEmitter(
  sink: (event: Event) => unknown = (event) =>
    console.info(JSON.stringify({ domain: "brand", ...event })),
  now = Date.now,
) {
  const seen = new Map<string, number>();
  return (input: Event) => {
    try {
      const parsed = brandEventSchema.safeParse(input);
      if (!parsed.success) return;
      const event = parsed.data;
      if ("eventId" in event) {
        const time = now();
        for (const [key, expires] of seen) {
          if (expires > time) break;
          seen.delete(key);
        }
        if (seen.has(event.eventId)) return;
        if (seen.size >= 8192) {
          const oldest = seen.keys().next().value;
          if (oldest) seen.delete(oldest);
        }
        seen.set(event.eventId, time + 86_400_000);
      }
      void Promise.resolve(sink(event)).catch(() => {});
    } catch {
      // Best effort. Logging a sink exception would risk exposing its payload.
    }
  };
}

export const emitBrandEvent = createBrandEmitter();

export type CommittedMutation = {
  workspaceId: string;
  actorId: string;
  value: unknown;
};

export function reportBrandMutation(
  operation: BrandAuditAction,
  request: Request,
  response: Response,
  durationMs: number,
  committed?: CommittedMutation,
) {
  try {
    const requestId = response.headers.get("x-request-id") ?? randomUUID();
    const receipt = committed?.value as
      | {
          replayed?: boolean;
          revision?: number;
          committedRevision?: number;
          result?: { selectedSuggestionIds?: unknown[]; audio?: unknown };
          [brandMutationDetails]?: {
            correctionCount?: number;
            associated?: boolean;
          };
        }
      | undefined;
    const status = response.status;
    const outcome = committed
      ? receipt?.replayed
        ? "replayed"
        : "committed"
      : [400, 413, 415, 422].includes(status)
        ? "validation"
        : status === 409
          ? "conflict"
          : [429, 503].includes(status)
            ? "unavailable"
            : "failed";
    emitBrandEvent({
      event: "request",
      outcome,
      operation,
      requestId,
      durationMs,
      status,
    });

    const key = request.headers.get("Idempotency-Key");
    if (!committed || receipt?.replayed !== false || !key) return;
    const associated =
      receipt[brandMutationDetails]?.associated ||
      (operation === "pronunciation.updated" &&
        receipt.result?.audio != null) ||
      (operation === "media.updated" &&
        (request.method === "POST" ||
          (request.method === "PUT" &&
            new URL(request.url).pathname.endsWith("/demo"))));
    const event =
      operation === "refresh.applied"
        ? "suggestions_applied"
        : associated
          ? "media_associated"
          : "save_committed";
    const eventId = createHash("sha256")
      .update(
        JSON.stringify([
          event,
          operation,
          committed.workspaceId,
          committed.actorId,
          key,
        ]),
      )
      .digest("hex");
    emitBrandEvent({
      event,
      eventId,
      requestId,
      operation,
      revision: receipt.committedRevision ?? receipt.revision,
      acceptedSuggestionCount:
        event === "suggestions_applied"
          ? receipt.result?.selectedSuggestionIds?.length
          : undefined,
      correctionCount: receipt[brandMutationDetails]?.correctionCount,
    });
  } catch {
    // A diagnostics failure must never change a mutation response.
  }
}
