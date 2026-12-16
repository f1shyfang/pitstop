import "server-only";
import { sql } from "drizzle-orm";
import { IdentityError } from "@/lib/api/errors";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import { type AppTx, getDb } from "@/lib/db";
import {
  type TikTokCreatorInfo,
  tiktokCreatorInfoSchema,
} from "../application/tiktok-publication-contract";
import { createCredentialVault } from "./credential-vault";
import { queryTikTokCreator } from "./providers/tiktok-publication";
import { publishingKeyringFromEnvironment } from "./secrets";
import {
  createTikTokCreatorBudget,
  type TikTokCreatorBudget,
  withTikTokCreatorTransaction,
} from "./tiktok-creator-budget";
import { deriveTikTokCreatorSessionBinding } from "./tiktok-creator-session";
import { tiktokDirectReviewConfiguration } from "./tiktok-publication-configuration";
import { createProviderTransport } from "./transport";

registerAuditActions("publishing", {
  "tiktok.creator_observed": {
    targetType: "tiktok_creator_review",
    metadata: {},
  },
});
type Account = {
  id: string;
  revision: string;
  provider_subject: string;
  credential_id: string;
  credential_revision: string;
  credential_fingerprint: string;
};
async function account(
  tx: AppTx,
  workspaceId: string,
  accountId: string,
): Promise<Account> {
  const [row] = await tx.execute(
    sql`SELECT a.id,a.revision::text,a.provider_subject,a.credential_id,v.revision::text AS credential_revision,encode(digest(v.sealed_payload,'sha256'),'hex') AS credential_fingerprint FROM publishing_accounts a JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=a.credential_id WHERE a.workspace_id=${workspaceId}::uuid AND a.id=${accountId}::uuid AND a.provider='tiktok' AND a.status='connected' AND a.granted_scopes @> ARRAY['video.publish']::text[] AND v.purpose='publishing' AND v.provider='tiktok' AND v.subject_ref=a.id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp()+interval '60 seconds' FOR UPDATE OF a,v`,
  );
  if (!row)
    throw new IdentityError(
      "CONFLICT",
      "Reconnect this TikTok account before reviewing direct publication.",
    );
  return row as Account;
}
function publicReceipt(row: Record<string, unknown>) {
  return {
    receiptId: String(row.id),
    accountId: String(row.account_id),
    accountRevision: String(row.account_revision),
    digest: String(row.result_hash),
    observedAt: String(row.observed_at_text),
    expiresAt: String(row.expires_at_text),
    creator: tiktokCreatorInfoSchema.parse(row.creator),
  };
}
async function creatorWorkspace<T>(
  budget: TikTokCreatorBudget,
  workspaceId: string,
  run: (tx: AppTx, current: WorkspaceContext) => Promise<T>,
) {
  return withTikTokCreatorTransaction(getDb(), budget, async (tx) => {
    const actor = await requireActor({ tx });
    budget.assert();
    const current = await requireWorkspaceInTransaction(
      tx,
      actor,
      workspaceId,
      "member",
    );
    budget.assert();
    return run(tx, current);
  });
}
/** A read operation, despite POST/idempotency: no post reserve or content call.
 * Provider I/O is outside AppTx; exact current account+Actor/session is checked
 * again before recording the immutable short-lived receipt. */
export async function requestTikTokCreatorReview(
  workspaceId: string,
  accountId: string,
  input: { requestKey: string; expectedAccountRevision: string },
  options: { signal?: AbortSignal } = {},
) {
  const budget = createTikTokCreatorBudget(options.signal);
  try {
    const prepared = await creatorWorkspace(
      budget,
      workspaceId,
      async (tx, current) => {
        const actor = current.actor;
        const [prior] = await tx.execute(
          sql`SELECT *,account_revision::text,to_char(observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at_text,to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at_text FROM publishing_tiktok_creator_reviews WHERE workspace_id=${workspaceId}::uuid AND id=${input.requestKey}::uuid`,
        );
        if (prior) {
          const binding = await deriveTikTokCreatorSessionBinding(
            current,
            String(prior.session_key_id),
          );
          if (
            prior.actor_user_id !== actor.userId ||
            prior.actor_session_hash !== binding.hash ||
            prior.account_id !== accountId ||
            prior.account_revision !== input.expectedAccountRevision
          )
            throw new IdentityError(
              "CONFLICT",
              "This TikTok review key belongs to another request.",
            );
          return { replay: true as const, value: publicReceipt(prior) };
        }
        const keyring = publishingKeyringFromEnvironment();
        if (!keyring || !tiktokDirectReviewConfiguration())
          throw new IdentityError(
            "PROVIDER_UNAVAILABLE",
            "TikTok direct publication prerequisites have not been configured and reviewed.",
          );
        const original = await account(tx, workspaceId, accountId);
        if (original.revision !== input.expectedAccountRevision)
          throw new IdentityError(
            "CONFLICT",
            "The TikTok account changed. Reload its review.",
          );
        const binding = await deriveTikTokCreatorSessionBinding(current);
        const token = await createCredentialVault(
          keyring,
        ).withAuthorizedTransaction(
          tx,
          actor,
          workspaceId,
          "member",
          async ({ vault }) => {
            const loaded = await vault.load(
              {
                provider: "tiktok",
                purpose: "publishing",
                subjectRef: accountId,
              },
              original.credential_id,
            );
            if (
              !loaded?.payload.accessToken ||
              !loaded.payload.scopes.includes("video.publish") ||
              String(loaded.revision) !== original.credential_revision
            )
              throw new IdentityError(
                "CONFLICT",
                "The original TikTok publishing grant is unavailable.",
              );
            return loaded.payload.accessToken;
          },
        );
        return { replay: false as const, original, binding, token, actor };
      },
    );
    if (prepared.replay) return prepared.value;
    await creatorWorkspace(budget, workspaceId, async (tx, current) => {
      if (
        current.actor.userId !== prepared.actor.userId ||
        current.actor.sessionId !== prepared.actor.sessionId
      )
        throw new IdentityError(
          "UNAUTHENTICATED",
          "The original review session changed.",
        );
      const actual = await account(tx, workspaceId, accountId);
      if (JSON.stringify(actual) !== JSON.stringify(prepared.original))
        throw new IdentityError(
          "CONFLICT",
          "The TikTok account changed before creator information was requested.",
        );
    });
    budget.assert();
    let creator: TikTokCreatorInfo;
    try {
      creator = await queryTikTokCreator(
        createProviderTransport(fetch, {
          deadlineAtMs: budget.deadlineAtMs,
          callerAbortSignal: budget.signal,
        }),
        prepared.token,
      );
    } catch {
      throw new IdentityError(
        "PROVIDER_UNAVAILABLE",
        "The latest TikTok creator details could not be read. Try reading them again; no video was sent.",
      );
    }
    budget.assert();
    return await creatorWorkspace(budget, workspaceId, async (tx, current) => {
      const actor = current.actor;
      if (
        actor.userId !== prepared.actor.userId ||
        actor.sessionId !== prepared.actor.sessionId
      )
        throw new IdentityError(
          "UNAUTHENTICATED",
          "The original review session changed.",
        );
      const actual = await account(tx, workspaceId, accountId),
        binding = await deriveTikTokCreatorSessionBinding(
          current,
          prepared.binding.keyId,
        );
      if (
        JSON.stringify(actual) !== JSON.stringify(prepared.original) ||
        binding.hash !== prepared.binding.hash
      )
        throw new IdentityError(
          "CONFLICT",
          "The TikTok account or session changed while creator information was loading.",
        );
      const [concurrent] = await tx.execute(
        sql`SELECT *,account_revision::text,to_char(observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at_text,to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at_text FROM publishing_tiktok_creator_reviews WHERE workspace_id=${workspaceId}::uuid AND id=${input.requestKey}::uuid`,
      );
      if (concurrent) {
        if (
          concurrent.actor_user_id !== actor.userId ||
          concurrent.actor_session_hash !== binding.hash ||
          concurrent.account_id !== accountId ||
          concurrent.account_revision !== input.expectedAccountRevision
        )
          throw new IdentityError(
            "CONFLICT",
            "This TikTok review key belongs to another request.",
          );
        return publicReceipt(concurrent);
      }
      const audit = await appendAuditReturningId(tx, {
        workspaceId: current.workspaceId,
        actorUserId: current.actor.userId,
        actorKind: "user",
        action: "publishing.tiktok.creator_observed",
        targetType: "tiktok_creator_review",
        targetId: input.requestKey,
        metadata: {},
      });
      const [row] = await tx.execute(
        sql`INSERT INTO publishing_tiktok_creator_reviews(id,workspace_id,actor_user_id,account_id,account_revision,credential_id,credential_revision,credential_fingerprint,actor_session_hash,session_key_id,provider_subject,creator,observed_at,expires_at,audit_id,result_hash) SELECT ${input.requestKey}::uuid,${workspaceId}::uuid,${actor.userId}::uuid,${accountId}::uuid,${actual.revision}::bigint,${actual.credential_id}::uuid,${actual.credential_revision}::bigint,${actual.credential_fingerprint},${binding.hash},${binding.keyId},${actual.provider_subject},${JSON.stringify(creator)}::jsonb,t.observed,t.observed+interval '5 minutes',${audit}::uuid,${"0".repeat(64)} FROM (SELECT clock_timestamp() AS observed) t RETURNING *,account_revision::text,to_char(observed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS observed_at_text,to_char(expires_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS expires_at_text`,
      );
      if (!row) throw new Error("tiktok_creator_receipt_missing");
      return publicReceipt(row);
    });
  } finally {
    budget.close();
  }
}
