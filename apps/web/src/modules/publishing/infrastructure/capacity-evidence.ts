import "server-only";
import { and, eq } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import { oauthCandidateMetadataSchema } from "../application/oauth-candidates";
import type { SocialConnectionEvidence } from "../application/ports";
import { PublishingError } from "../domain/errors";
import {
  publishingAccounts,
  publishingCredentialVault,
  publishingOAuthFlows,
} from "./schema";

export type SocialConnectionEvidenceAction =
  | "attached"
  | "definite_failure"
  | "deleted";

/** Validates Publishing-owned evidence before Billing mutates the original allocation. */
export async function validateSocialConnectionEvidence(
  tx: AppTx,
  evidence: SocialConnectionEvidence & {
    action: SocialConnectionEvidenceAction;
  },
): Promise<
  Readonly<{
    connectionId: string;
    workspaceId: string;
    action: SocialConnectionEvidenceAction;
    provider: string | null;
  }>
> {
  if (
    !evidence.workspaceId ||
    !evidence.connectionId ||
    !evidence.evidenceId ||
    !evidence.authority
  )
    throw new PublishingError("FORBIDDEN", "Connection evidence is invalid.");

  if (evidence.action === "attached") {
    if (evidence.authority !== "publishing.oauth-account-connected.v1")
      throw new PublishingError(
        "FORBIDDEN",
        "Connection evidence authority is invalid.",
      );
    const [account] = await tx
      .select({
        id: publishingAccounts.id,
        provider: publishingAccounts.provider,
        providerSubject: publishingAccounts.providerSubject,
        status: publishingAccounts.status,
        credentialId: publishingAccounts.credentialId,
        credentialWorkspaceId: publishingCredentialVault.workspaceId,
        credentialProvider: publishingCredentialVault.provider,
        credentialPurpose: publishingCredentialVault.purpose,
        credentialSubjectRef: publishingCredentialVault.subjectRef,
        credentialRevokedAt: publishingCredentialVault.revokedAt,
        credentialExpiresAt: publishingCredentialVault.expiresAt,
      })
      .from(publishingAccounts)
      .leftJoin(
        publishingCredentialVault,
        and(
          eq(
            publishingCredentialVault.workspaceId,
            publishingAccounts.workspaceId,
          ),
          eq(publishingCredentialVault.id, publishingAccounts.credentialId),
        ),
      )
      .where(
        and(
          eq(publishingAccounts.workspaceId, evidence.workspaceId),
          eq(publishingAccounts.id, evidence.connectionId),
        ),
      )
      .limit(1);
    const [flow] = await tx
      .select({
        id: publishingOAuthFlows.id,
        status: publishingOAuthFlows.status,
        reservationKey: publishingOAuthFlows.reservationKey,
        candidateMetadata: publishingOAuthFlows.candidateMetadata,
      })
      .from(publishingOAuthFlows)
      .where(
        and(
          eq(publishingOAuthFlows.workspaceId, evidence.workspaceId),
          eq(publishingOAuthFlows.id, evidence.evidenceId),
        ),
      )
      .limit(1);
    const candidates = oauthCandidateMetadataSchema.safeParse(
      flow?.candidateMetadata,
    );
    const candidateProved =
      candidates.success &&
      candidates.data.some(
        (candidate) => candidate.providerSubject === account?.providerSubject,
      );
    if (
      !account ||
      account.status !== "connected" ||
      account.credentialId === null ||
      account.credentialWorkspaceId !== evidence.workspaceId ||
      account.credentialProvider !== account.provider ||
      account.credentialPurpose !== "publishing" ||
      account.credentialSubjectRef !== account.id ||
      account.credentialRevokedAt !== null ||
      !account.credentialExpiresAt ||
      account.credentialExpiresAt.getTime() <= Date.now() ||
      flow?.reservationKey !== account.id ||
      !["selecting", "complete"].includes(flow.status) ||
      !candidateProved
    )
      throw new PublishingError(
        "FORBIDDEN",
        "Connection attachment is not supported by persisted evidence.",
      );
    return {
      connectionId: account.id,
      workspaceId: evidence.workspaceId,
      action: evidence.action,
      provider: account.provider,
    };
  }

  if (evidence.action === "definite_failure") {
    if (
      evidence.authority !== "publishing.oauth-definite-failure.v1" &&
      evidence.authority !== "publishing.oauth-user-denial.v1"
    )
      throw new PublishingError(
        "FORBIDDEN",
        "Connection failure authority is invalid.",
      );
    const [flow] = await tx
      .select({
        id: publishingOAuthFlows.id,
        status: publishingOAuthFlows.status,
        reservationKey: publishingOAuthFlows.reservationKey,
      })
      .from(publishingOAuthFlows)
      .where(
        and(
          eq(publishingOAuthFlows.workspaceId, evidence.workspaceId),
          eq(publishingOAuthFlows.id, evidence.evidenceId),
        ),
      )
      .limit(1);
    if (
      !flow ||
      flow.status !== "abandoned" ||
      flow.reservationKey !== evidence.connectionId
    )
      throw new PublishingError(
        "FORBIDDEN",
        "Definitive connection failure is not persisted.",
      );
    return {
      connectionId: evidence.connectionId,
      workspaceId: evidence.workspaceId,
      action: evidence.action,
      provider: null,
    };
  }

  if (
    evidence.authority !== "publishing.account-disconnected.v1" ||
    evidence.evidenceId !== evidence.connectionId
  )
    throw new PublishingError(
      "FORBIDDEN",
      "Connection deletion authority is invalid.",
    );
  const [account] = await tx
    .select({
      id: publishingAccounts.id,
      provider: publishingAccounts.provider,
      status: publishingAccounts.status,
    })
    .from(publishingAccounts)
    .where(
      and(
        eq(publishingAccounts.workspaceId, evidence.workspaceId),
        eq(publishingAccounts.id, evidence.connectionId),
      ),
    )
    .limit(1);
  if (!account || account.status !== "disabled")
    throw new PublishingError(
      "FORBIDDEN",
      "Disconnected account state is not persisted.",
    );
  return {
    connectionId: account.id,
    workspaceId: evidence.workspaceId,
    action: evidence.action,
    provider: account.provider,
  };
}
