import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  publishingAccounts,
  publishingFeedEvents,
  publishingFeedHeads,
  publishingCredentials,
  publishingOperationCurrent,
  publishingOperationHeaders,
  publishingOperationObservations,
  publishingPlacements,
  publishingPlatformRequests,
  publishingPolicies,
} from "./schema";

export class PublishingRepository {
  constructor(
    private readonly tx: AppTx,
    private readonly workspaceId: string,
  ) {}

  async listAccounts() {
    return this.tx
      .select({
        id: publishingAccounts.id,
        provider: publishingAccounts.provider,
        displayName: publishingAccounts.displayName,
        handle: publishingAccounts.handle,
        status: publishingAccounts.status,
        grantedScopes: publishingAccounts.grantedScopes,
        modeCapabilities: publishingAccounts.modeCapabilities,
        credentialKeyId: publishingCredentials.keyId,
        credentialExpiresAt: publishingCredentials.expiresAt,
        credentialRevokedAt: publishingCredentials.revokedAt,
      })
      .from(publishingAccounts)
      .leftJoin(
        publishingCredentials,
        and(
          eq(publishingCredentials.workspaceId, publishingAccounts.workspaceId),
          eq(publishingCredentials.id, publishingAccounts.credentialId),
        ),
      )
      .where(eq(publishingAccounts.workspaceId, this.workspaceId))
      .orderBy(publishingAccounts.provider, publishingAccounts.displayName);
  }

  async listPlacements() {
    return this.tx
      .select({
        id: publishingPlacements.id,
        state: publishingPlacements.state,
        reason: publishingPlacements.reason,
        updatedAt: publishingPlacements.updatedAt,
      })
      .from(publishingPlacements)
      .where(eq(publishingPlacements.workspaceId, this.workspaceId))
      .orderBy(desc(publishingPlacements.updatedAt));
  }

  async bindRemoteOperation(input: {
    operationKey: string;
    placementId: string;
    bindingDigest: string;
  }) {
    const [created] = await this.tx
      .insert(publishingOperationHeaders)
      .values({
        workspaceId: this.workspaceId,
        operationKey: input.operationKey,
        placementId: input.placementId,
        bindingDigest: input.bindingDigest,
      })
      .onConflictDoNothing()
      .returning({ operationKey: publishingOperationHeaders.operationKey });
    if (created) return { replay: false };
    const [existing] = await this.tx
      .select({
        placementId: publishingOperationHeaders.placementId,
        bindingDigest: publishingOperationHeaders.bindingDigest,
      })
      .from(publishingOperationHeaders)
      .where(
        and(
          eq(publishingOperationHeaders.workspaceId, this.workspaceId),
          eq(publishingOperationHeaders.operationKey, input.operationKey),
        ),
      )
      .limit(1);
    if (
      !existing ||
      existing.placementId !== input.placementId ||
      existing.bindingDigest !== input.bindingDigest
    )
      throw new Error("Remote operation binding is immutable.");
    return { replay: true };
  }

  async appendObservation(input: {
    operationKey: string;
    placementId: string;
    bindingDigest: string;
    observationDigest: string;
    visibility: "processing" | "inbox" | "public" | "private" | "unknown";
    externalId: string | null;
    providerObservedAt: Date | null;
    reason: string | null;
  }) {
    await this.bindRemoteOperation(input);
    const [observation] = await this.tx
      .insert(publishingOperationObservations)
      .values({
        workspaceId: this.workspaceId,
        operationKey: input.operationKey,
        observationDigest: input.observationDigest,
        visibility: input.visibility,
        externalId: input.externalId,
        providerObservedAt: input.providerObservedAt,
      })
      .onConflictDoNothing()
      .returning({ id: publishingOperationObservations.id });
    if (!observation) {
      const [existing] = await this.tx
        .select({ id: publishingOperationObservations.id })
        .from(publishingOperationObservations)
        .where(
          and(
            eq(publishingOperationObservations.workspaceId, this.workspaceId),
            eq(publishingOperationObservations.operationKey, input.operationKey),
            eq(
              publishingOperationObservations.observationDigest,
              input.observationDigest,
            ),
          ),
        )
        .limit(1);
      return { observationId: existing?.id ?? null, duplicate: true };
    }
    await this.tx
      .insert(publishingOperationCurrent)
      .values({
        workspaceId: this.workspaceId,
        operationKey: input.operationKey,
        observationId: observation.id,
      })
      .onConflictDoUpdate({
        target: [
          publishingOperationCurrent.workspaceId,
          publishingOperationCurrent.operationKey,
        ],
        set: { observationId: observation.id },
      });
    await this.tx
      .insert(publishingFeedHeads)
      .values({ workspaceId: this.workspaceId, nextSequence: sql`2` })
      .onConflictDoUpdate({
        target: publishingFeedHeads.workspaceId,
        set: {
          nextSequence: sql`${publishingFeedHeads.nextSequence} + 1`,
        },
      });
    const [head] = await this.tx
      .select({ nextSequence: publishingFeedHeads.nextSequence })
      .from(publishingFeedHeads)
      .where(eq(publishingFeedHeads.workspaceId, this.workspaceId))
      .limit(1);
    if (!head) throw new Error("Publishing feed sequence was not allocated.");
    const sequence = head.nextSequence - BigInt(1);
    await this.tx.insert(publishingFeedEvents).values({
      workspaceId: this.workspaceId,
      sequence,
      placementId: input.placementId,
      observationId: observation.id,
      state: input.visibility,
      reason: input.reason,
    });
    return { observationId: observation.id, duplicate: false, sequence };
  }

  async listFeed(input: { after: bigint; limit: number }) {
    return this.tx
      .select({
        sequence: publishingFeedEvents.sequence,
        placementId: publishingFeedEvents.placementId,
        state: publishingFeedEvents.state,
        reason: publishingFeedEvents.reason,
        createdAt: publishingFeedEvents.createdAt,
      })
      .from(publishingFeedEvents)
      .where(
        and(
          eq(publishingFeedEvents.workspaceId, this.workspaceId),
          sql`${publishingFeedEvents.sequence} > ${input.after}`,
        ),
      )
      .orderBy(publishingFeedEvents.sequence)
      .limit(input.limit);
  }

  async createDraft(input: {
    requestKey: string;
    requestDigest: string;
    draftPayload: Record<string, unknown>;
    actorUserId: string;
  }) {
    const [existing] = await this.tx
      .select()
      .from(publishingPlacements)
      .where(
        and(
          eq(publishingPlacements.workspaceId, this.workspaceId),
          eq(publishingPlacements.requestKey, input.requestKey),
        ),
      )
      .limit(1);
    if (existing) {
      if (existing.requestDigest !== input.requestDigest)
        throw new Error(
          "Idempotency key reused with different placement intent.",
        );
      return existing;
    }
    const [created] = await this.tx
      .insert(publishingPlacements)
      .values({
        workspaceId: this.workspaceId,
        requestKey: input.requestKey,
        requestDigest: input.requestDigest,
        draftPayload: input.draftPayload,
        createdBy: input.actorUserId,
      })
      .returning();
    if (!created) throw new Error("Publishing draft was not persisted.");
    return created;
  }

  async createPlatformRequest(input: {
    actorUserId: string;
    platform: string;
    details: string;
  }) {
    const [request] = await this.tx
      .insert(publishingPlatformRequests)
      .values({
        workspaceId: this.workspaceId,
        requestedBy: input.actorUserId,
        platform: input.platform,
        details: input.details,
      })
      .returning({
        id: publishingPlatformRequests.id,
        createdAt: publishingPlatformRequests.createdAt,
      });
    if (!request) throw new Error("Platform request was not persisted.");
    return request;
  }

  async listPolicies() {
    return this.tx
      .select({
        accountId: publishingPolicies.accountId,
        mode: publishingPolicies.mode,
        automationEnabled: publishingPolicies.automationEnabled,
        dailyLimit: publishingPolicies.dailyLimit,
        timeZone: publishingPolicies.timeZone,
        revision: publishingPolicies.revision,
      })
      .from(publishingPolicies)
      .where(eq(publishingPolicies.workspaceId, this.workspaceId));
  }

  async savePolicy(input: {
    accountId: string;
    mode: string;
    automationEnabled: boolean;
    dailyLimit: number;
    timeZone: string;
  }) {
    const [account] = await this.tx
      .select({ id: publishingAccounts.id })
      .from(publishingAccounts)
      .where(
        and(
          eq(publishingAccounts.workspaceId, this.workspaceId),
          eq(publishingAccounts.id, input.accountId),
        ),
      )
      .limit(1);
    if (!account) throw new Error("Account not found.");
    const [policy] = await this.tx
      .insert(publishingPolicies)
      .values({
        workspaceId: this.workspaceId,
        accountId: input.accountId,
        mode: input.mode,
        automationEnabled: input.automationEnabled,
        dailyLimit: input.dailyLimit,
        timeZone: input.timeZone,
      })
      .onConflictDoUpdate({
        target: [
          publishingPolicies.workspaceId,
          publishingPolicies.accountId,
          publishingPolicies.mode,
        ],
        set: {
          automationEnabled: input.automationEnabled,
          dailyLimit: input.dailyLimit,
          timeZone: input.timeZone,
          revision: sql`${publishingPolicies.revision} + 1`,
        },
      })
      .returning({ revision: publishingPolicies.revision });
    if (!policy) throw new Error("Publishing policy was not persisted.");
    return policy;
  }
}
