import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { PublishingError } from "../domain/errors";
import { appendPublishingAudit } from "../infrastructure/audit";
import { PublishingRepository } from "../infrastructure/repository";
import {
  publishingCommands,
  publishingPlatformRequests,
} from "../infrastructure/schema";

const platform = z.enum([
  "tiktok",
  "instagram",
  "youtube",
  "linkedin",
  "other",
]);
const otherName = z
  .string()
  .refine((name) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name))
  .pipe(z.string().trim().min(1).max(100));
const details = z
  .string()
  .refine((text) => !/[\p{Cc}\p{Cs}]/u.test(text.replace(/[\n\r\t]/gu, "")))
  .pipe(z.string().trim().min(1).max(1000));
export const platformRequestInput = z
  .strictObject({
    commandKey: z
      .uuid()
      .transform((key) => key.toLowerCase())
      .optional(),
    platform,
    otherName: otherName.optional(),
    details,
  })
  .refine(
    (input) =>
      (input.commandKey !== undefined && input.platform === "other") ===
      (input.otherName !== undefined),
  );
export type PlatformRequestInput = z.infer<typeof platformRequestInput>;

const stored = z.strictObject({
  kind: z.literal("platform-request"),
  id: z.uuid(),
  commandKey: z.uuid(),
  otherName: otherName.nullable(),
  saved: z.literal(true),
  sent: z.literal(false),
});
const conflict = () =>
  new PublishingError(
    "CONFLICT",
    "This platform request cannot be confirmed. Check your recent requests.",
  );

export async function savePlatformRequest(
  tx: AppTx,
  ctx: WorkspaceContext,
  input: PlatformRequestInput,
) {
  const {
    workspaceId,
    actor: { userId },
  } = ctx;
  const { commandKey, platform, details } = input;
  const name = input.otherName ?? null;
  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        "platform-request",
        workspaceId,
        userId,
        commandKey,
        platform,
        name,
        details,
      ]),
    )
    .digest("hex");
  // The workspace mutation lock serializes receipt lookup, creation and audit.
  if (commandKey) {
    const [prior] = await tx
      .select()
      .from(publishingCommands)
      .where(
        and(
          eq(publishingCommands.workspaceId, workspaceId),
          eq(publishingCommands.commandKey, commandKey),
        ),
      )
      .limit(1);
    if (prior) {
      if (prior.commandDigest !== digest) throw conflict();
      const receipt = stored.safeParse(prior.response);
      if (
        !receipt.success ||
        receipt.data.commandKey !== commandKey ||
        receipt.data.otherName !== name
      )
        throw conflict();
      const [original] = await tx
        .select({ id: publishingPlatformRequests.id })
        .from(publishingPlatformRequests)
        .where(
          and(
            eq(publishingPlatformRequests.workspaceId, workspaceId),
            eq(publishingPlatformRequests.id, receipt.data.id),
            eq(publishingPlatformRequests.requestedBy, userId),
            eq(publishingPlatformRequests.platform, platform),
            eq(publishingPlatformRequests.details, details),
          ),
        )
        .limit(1);
      if (!original) throw conflict();
      return { saved: true, sent: false, id: original.id, commandKey };
    }
  }
  const { id } = await new PublishingRepository(
    tx,
    workspaceId,
  ).createPlatformRequest({ actorUserId: userId, platform, details });
  const result = { saved: true, sent: false, id, commandKey };
  if (commandKey) {
    await tx.insert(publishingCommands).values({
      workspaceId,
      commandKey,
      commandDigest: digest,
      response: { ...result, kind: "platform-request", otherName: name },
    });
  }
  await appendPublishingAudit(tx, {
    workspaceId,
    actorUserId: userId,
    actorKind: "user",
    action: "publishing.platform.requested",
    targetType: "platform_request",
    targetId: id,
    metadata: { platform },
  });
  return commandKey ? result : { saved: true, id };
}

export async function recentPlatformRequests(
  tx: AppTx,
  workspaceId: string,
  actorId: string,
) {
  const t = publishingPlatformRequests;
  const items = await tx
    .select({ id: t.id, platform: t.platform, createdAt: t.createdAt })
    .from(t)
    .where(and(eq(t.workspaceId, workspaceId), eq(t.requestedBy, actorId)))
    .orderBy(desc(t.createdAt), desc(t.id))
    .limit(5);
  return {
    items: items.map((row) => ({
      ...row,
      createdAt: row.createdAt.toISOString(),
      sent: false,
    })),
  };
}
