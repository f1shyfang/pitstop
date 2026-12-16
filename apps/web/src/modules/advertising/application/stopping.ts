import { createHash } from "node:crypto";
import { z } from "zod";

export const localAdvertisingCampaignIdSchema = z.uuid();

const revision = z.number().int().min(1).max(9_000_000_000_000_000);
export const localAdvertisingCancellationSchema = z.strictObject({
  expectedRevision: revision,
  expectedIntentGeneration: revision,
  requestKey: z.string().regex(/^[!-~]{16,128}$/u),
});
export type LocalAdvertisingCancellationCommand = z.infer<
  typeof localAdvertisingCancellationSchema
>;
export type LocalAdvertisingCancellationResult = Readonly<{
  cancellationId: string;
  campaignId: string;
  revision: number;
  intentGeneration: number;
  cancellationState: "local_cancelled";
  remoteStop: "not_required" | "required";
  remotePaused: false;
  cancelledAt: string;
  replayed: boolean;
}>;
/** Stable command identity excludes its lookup key and every provider/config fact. */
export function localAdvertisingCancellationHash(
  principal: { workspaceId: string; actorId: string; campaignId: string },
  command: LocalAdvertisingCancellationCommand,
) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        protocol: "advertising-local-cancel-v1",
        ...principal,
        expectedRevision: command.expectedRevision,
        expectedIntentGeneration: command.expectedIntentGeneration,
      }),
    )
    .digest("hex");
}
