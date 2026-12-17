import "server-only";
import { sql } from "drizzle-orm";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import { loadTikTokDistributionDurationInTransaction } from "@/modules/creative/infrastructure/tiktok-distribution-media";
import {
  type TikTokDirectConsent,
  tiktokApprovedContextSchema,
  tiktokCreatorInfoSchema,
  tiktokDirectConsentSchema,
} from "../application/tiktok-publication-contract";
import type { PlacementSnapshot } from "../contracts";
import { PublishingError } from "../domain/errors";
import { assertTikTokDirectPayload } from "./providers/tiktok-publication";
import { deriveTikTokCreatorSessionBinding } from "./tiktok-creator-session";
import { tiktokDirectReviewConfiguration } from "./tiktok-publication-configuration";
export const TIKTOK_APPROVED_CONTEXT_KEY = "_slowlane_tiktok_direct_v1";
export function approvedTikTokContext(snapshot: PlacementSnapshot) {
  try {
    if (snapshot.mode !== "tiktok_direct" || snapshot.audience !== "public")
      throw new Error("unsupported");
    const raw = snapshot.providerOptions[TIKTOK_APPROVED_CONTEXT_KEY],
      value = tiktokApprovedContextSchema.parse(
        typeof raw === "string" ? JSON.parse(raw) : null,
      );
    assertTikTokDirectPayload({
      caption: snapshot.caption,
      disclosures: snapshot.disclosures,
      creator: value.creator,
      consent: value.consent,
      durationMs: value.durationMs,
    });
    if (
      snapshot.providerOptions.disableComments !==
        !value.consent.allowComment ||
      snapshot.providerOptions.disableDuet !== !value.consent.allowDuet ||
      snapshot.providerOptions.disableStitch !== !value.consent.allowStitch
    )
      throw new Error("options_changed");
    return value;
  } catch {
    throw new PublishingError(
      "CONFLICT",
      "The approved TikTok public audience, interactions or disclosures are unavailable. Request a fresh creator review.",
    );
  }
}
async function validateTikTokDirectReview(
  tx: AppTx,
  current: WorkspaceContext,
  snapshot: PlacementSnapshot,
  raw: TikTokDirectConsent | undefined,
) {
  const config = tiktokDirectReviewConfiguration();
  if (!config)
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "TikTok direct audit and scheduling prerequisites have not been configured and reviewed.",
    );
  const parsed = tiktokDirectConsentSchema.safeParse(raw);
  if (!parsed.success)
    throw new PublishingError(
      "VALIDATION_ERROR",
      "Read the latest TikTok creator details and explicitly confirm the public audience, interactions and required terms.",
    );
  const consent = parsed.data;
  const [row] = await tx.execute(
    sql`SELECT r.*,r.account_revision::text,r.credential_revision::text,r.expires_at>clock_timestamp() AS live,
    floor(extract(epoch FROM least(r.expires_at, v.expires_at - interval '60 seconds')) * 1000)::bigint AS valid_until_ms
    FROM publishing_tiktok_creator_reviews r JOIN publishing_accounts a ON a.workspace_id=r.workspace_id AND a.id=r.account_id AND a.provider='tiktok' AND a.status='connected' AND a.revision=r.account_revision AND a.credential_id=r.credential_id AND a.provider_subject=r.provider_subject JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=a.credential_id AND v.revision=r.credential_revision AND encode(digest(v.sealed_payload,'sha256'),'hex')=r.credential_fingerprint AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp()+interval '60 seconds' WHERE r.workspace_id=${current.workspaceId}::uuid AND r.id=${consent.creatorReceiptId}::uuid AND r.account_id=${snapshot.accountId}::uuid AND r.actor_user_id=${current.actor.userId}::uuid AND r.result_hash=${consent.creatorReceiptDigest} AND r.result_hash=publishing_tiktok_creator_hash(r) FOR SHARE OF r,a,v`,
  );
  if (!row || row.live !== true)
    throw new PublishingError(
      "CONFLICT",
      "The creator details expired or the original account changed. Read the latest creator details again.",
    );
  const session = await deriveTikTokCreatorSessionBinding(
    current,
    String(row.session_key_id),
  );
  if (session.hash !== row.actor_session_hash)
    throw new PublishingError(
      "CONFLICT",
      "The original creator-review session changed. Read the latest creator details again.",
    );
  if (!snapshot.assetVersion)
    throw new PublishingError(
      "CONFLICT",
      "The approved media version is unavailable.",
    );
  const durationMs = await loadTikTokDistributionDurationInTransaction(
    tx,
    { kind: "user", actor: current.actor, workspace: current },
    {
      creativeVersionId: snapshot.creativeVersionId,
      assetId: snapshot.mediaId,
      assetVersion: snapshot.assetVersion,
    },
  );
  const creator = tiktokCreatorInfoSchema.parse(row.creator),
    context = tiktokApprovedContextSchema.parse({
      protocol: "tiktok_direct_snapshot_v1",
      creatorReceiptId: consent.creatorReceiptId,
      creatorReceiptDigest: consent.creatorReceiptDigest,
      creator,
      consent,
      durationMs,
      ...config,
    });
  try {
    assertTikTokDirectPayload({
      caption: snapshot.caption,
      disclosures: snapshot.disclosures,
      creator,
      consent,
      durationMs,
    });
  } catch {
    throw new PublishingError(
      "VALIDATION_ERROR",
      "The video or selected public audience/interactions/disclosures do not meet the latest TikTok creator requirements.",
    );
  }
  const result = {
    ...snapshot,
    providerOptions: {
      ...snapshot.providerOptions,
      [TIKTOK_APPROVED_CONTEXT_KEY]: canonicalJson(context),
    },
  };
  approvedTikTokContext(result);
  return { snapshot: result, validUntilMs: Number(row.valid_until_ms) };
}
export async function prepareTikTokDirectReview(
  tx: AppTx,
  current: WorkspaceContext,
  snapshot: PlacementSnapshot,
  raw: TikTokDirectConsent | undefined,
) {
  return (await validateTikTokDirectReview(tx, current, snapshot, raw))
    .snapshot;
}
export async function assertTikTokReviewStillApproved(
  tx: AppTx,
  current: WorkspaceContext,
  snapshot: PlacementSnapshot,
) {
  const original = approvedTikTokContext(snapshot),
    fresh = await validateTikTokDirectReview(
      tx,
      current,
      snapshot,
      original.consent,
    );
  if (
    fresh.snapshot.providerOptions[TIKTOK_APPROVED_CONTEXT_KEY] !==
    snapshot.providerOptions[TIKTOK_APPROVED_CONTEXT_KEY]
  )
    throw new PublishingError(
      "CONFLICT",
      "TikTok creator or reviewed prerequisites changed. Request a fresh review.",
    );
  return fresh.validUntilMs;
}
