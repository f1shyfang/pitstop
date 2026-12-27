import { isLinkedDraftPayload } from "../application/linked-drafts";
import "server-only";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type { AccountListQuery } from "../application/account-list";
import type { PublishingCalendarQuery } from "../application/calendar";
import type {
  DraftListQuery,
  DraftListStoredRow,
} from "../application/draft-list";
import type { DraftDetail, PublicationState } from "../contracts";
import { PublishingError } from "../domain/errors";
import {
  publishingAccounts,
  publishingCredentialVault,
  publishingEvidenceInbox,
  publishingFeedEvents,
  publishingFeedHeads,
  publishingJobs,
  publishingOAuthFlows,
  publishingOperationCurrent,
  publishingOperationHeaders,
  publishingOperationObservations,
  publishingPlacementSnapshots,
  publishingPlacements,
  publishingPlatformRequests,
  publishingPolicies,
} from "./schema";

export class PublishingRepository {
  constructor(
    private readonly tx: AppTx,
    private readonly workspaceId: string,
  ) {}

  private accountRows() {
    return this.tx
      .select({
        id: publishingAccounts.id,
        createdAtExact: sql<string>`to_char(${publishingAccounts.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        revision: sql<string>`${publishingAccounts}.revision::text`,
        provider: publishingAccounts.provider,
        displayName: publishingAccounts.displayName,
        handle: publishingAccounts.handle,
        status: publishingAccounts.status,
        grantedScopes: publishingAccounts.grantedScopes,
        modeCapabilities: publishingAccounts.modeCapabilities,
        credentialKeyId: publishingCredentialVault.keyId,
        credentialExpiresAt: publishingCredentialVault.expiresAt,
        credentialRevokedAt: publishingCredentialVault.revokedAt,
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
          eq(publishingCredentialVault.provider, publishingAccounts.provider),
          eq(publishingCredentialVault.purpose, "publishing"),
          sql`${publishingCredentialVault.subjectRef} = ${publishingAccounts.id}::text`,
        ),
      );
  }

  async listAccounts() {
    return this.accountRows()
      .where(eq(publishingAccounts.workspaceId, this.workspaceId))
      .orderBy(publishingAccounts.provider, publishingAccounts.displayName);
  }

  async listAccountPage(query: AccountListQuery) {
    if (query.workspaceId !== this.workspaceId)
      throw new PublishingError(
        "VALIDATION_ERROR",
        "Account list query is invalid.",
      );
    const cursor = query.cursor;
    return this.accountRows()
      .where(
        and(
          eq(publishingAccounts.workspaceId, this.workspaceId),
          cursor
            ? sql`(${publishingAccounts.provider},${publishingAccounts.createdAt},${publishingAccounts.id}) > (${cursor.provider}::text,${cursor.createdAt}::timestamptz,${cursor.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(
        asc(publishingAccounts.provider),
        asc(publishingAccounts.createdAt),
        asc(publishingAccounts.id),
      )
      .limit(query.limit + 1);
  }

  async listPlanningAccountOptions() {
    return this.tx
      .select({
        id: publishingAccounts.id,
        provider: publishingAccounts.provider,
        displayName: publishingAccounts.displayName,
        handle: publishingAccounts.handle,
        status: publishingAccounts.status,
        grantedScopes: publishingAccounts.grantedScopes,
        modeCapabilities: publishingAccounts.modeCapabilities,
        accountUpdatedAt: sql<string>`to_char(${publishingAccounts.updatedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        accountCredentialId: publishingAccounts.credentialId,
        credentialVaultId: publishingCredentialVault.id,
        credentialProvider: publishingCredentialVault.provider,
        credentialPurpose: publishingCredentialVault.purpose,
        credentialSubjectRef: publishingCredentialVault.subjectRef,
        credentialKeyId: publishingCredentialVault.keyId,
        credentialRevision: publishingCredentialVault.revision,
        credentialExpiresAt: publishingCredentialVault.expiresAt,
        credentialExpiresAtExact: sql<
          string | null
        >`to_char(${publishingCredentialVault.expiresAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        credentialRevokedAt: publishingCredentialVault.revokedAt,
        credentialRevokedAtExact: sql<
          string | null
        >`to_char(${publishingCredentialVault.revokedAt} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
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
          eq(publishingCredentialVault.provider, publishingAccounts.provider),
          eq(publishingCredentialVault.purpose, "publishing"),
          sql`${publishingCredentialVault.subjectRef} = ${publishingAccounts.id}::text`,
        ),
      )
      .where(eq(publishingAccounts.workspaceId, this.workspaceId))
      .orderBy(publishingAccounts.provider, publishingAccounts.displayName);
  }

  async listDrafts(
    query: Omit<DraftListQuery, "workspaceId">,
  ): Promise<readonly DraftListStoredRow[]> {
    const conditions = [eq(publishingPlacements.workspaceId, this.workspaceId)];
    if (query.cursor) {
      conditions.push(sql`(
        ${publishingPlacements.updatedAt} < ${query.cursor.updatedAt}::timestamptz
        OR (
          ${publishingPlacements.updatedAt} = ${query.cursor.updatedAt}::timestamptz
          AND ${publishingPlacements.id} < ${query.cursor.id}::uuid
        )
      )`);
    }
    return this.tx
      .select({
        id: publishingPlacements.id,
        state: publishingPlacements.state,
        updatedAt: sql<string | null>`CASE
          WHEN isfinite(${publishingPlacements.updatedAt})
            AND ${publishingPlacements.updatedAt} >= TIMESTAMPTZ '0001-01-01 00:00:00+00'
            AND ${publishingPlacements.updatedAt} < TIMESTAMPTZ '10000-01-01 00:00:00+00'
          THEN to_char(
            ${publishingPlacements.updatedAt} AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
          )
          ELSE NULL
        END`,
      })
      .from(publishingPlacements)
      .where(and(...conditions))
      .orderBy(
        desc(publishingPlacements.updatedAt),
        desc(publishingPlacements.id),
      )
      .limit(query.limit + 1);
  }

  async getDraftDetail(draftId: string): Promise<DraftDetail> {
    const [row] = await this.tx
      .select({
        id: publishingPlacements.id,
        state: publishingPlacements.state,
        revision: publishingPlacements.currentRevision,
        updatedAt: publishingPlacements.updatedAt,
        approvedDigest: publishingPlacements.approvedDigest,
        automationRequested: publishingPlacements.automationRequested,
        reason: publishingPlacements.reason,
        draftPayload: publishingPlacements.draftPayload,
        snapshotRevision: publishingPlacementSnapshots.revision,
        snapshotCaption: publishingPlacementSnapshots.caption,
        hasSnapshotHistory: sql<boolean>`EXISTS (
          SELECT 1 FROM publishing_placement_snapshots history
          WHERE history.workspace_id = ${this.workspaceId}
            AND history.placement_id = ${publishingPlacements.id}
        )`,
      })
      .from(publishingPlacements)
      .leftJoin(
        publishingPlacementSnapshots,
        and(
          eq(publishingPlacementSnapshots.workspaceId, this.workspaceId),
          eq(publishingPlacementSnapshots.placementId, publishingPlacements.id),
          eq(
            publishingPlacementSnapshots.revision,
            publishingPlacements.currentRevision,
          ),
        ),
      )
      .where(
        and(
          eq(publishingPlacements.workspaceId, this.workspaceId),
          eq(publishingPlacements.id, draftId),
        ),
      )
      .limit(1);

    if (!row) throw new PublishingError("NOT_FOUND", "Draft was not found.");

    const validStates = new Set<PublicationState>([
      "draft",
      "scheduled",
      "dispatching",
      "processing",
      "awaiting_user_action",
      "published",
      "blocked",
      "failed",
      "outcome_unknown",
      "cancelled",
    ]);
    const timestamp = row.updatedAt;
    if (
      !validStates.has(row.state as PublicationState) ||
      !Number.isInteger(row.revision) ||
      row.revision < 1 ||
      row.revision > 2_147_483_647 ||
      !(timestamp instanceof Date) ||
      !Number.isFinite(timestamp.getTime()) ||
      timestamp.getUTCFullYear() < 1 ||
      timestamp.getUTCFullYear() > 9999
    )
      throw new PublishingError("CONFLICT", "Draft detail is unavailable.");

    let caption: unknown;
    let source: import("../contracts").DraftSource | undefined;
    if (row.snapshotRevision !== null) {
      caption = row.snapshotCaption;
      if (isLinkedDraftPayload(row.draftPayload))
        source = {
          creativeVersionId: row.draftPayload.creativeVersionId,
          mediaId: row.draftPayload.mediaId,
          assetVersion: row.draftPayload.assetVersion,
          ...(row.draftPayload.distributionRevisionId
            ? {
                distributionRevisionId: row.draftPayload.distributionRevisionId,
                distributionContentDigest:
                  row.draftPayload.distributionContentDigest,
              }
            : {}),
        };
    } else {
      if (row.hasSnapshotHistory)
        throw new PublishingError("CONFLICT", "Draft detail is unavailable.");
      const payload = row.draftPayload;
      if (
        row.state !== "draft" ||
        row.approvedDigest !== null ||
        row.automationRequested !== false ||
        row.reason !== null ||
        !payload ||
        typeof payload !== "object" ||
        Array.isArray(payload) ||
        (!isLinkedDraftPayload(payload) &&
          (Object.keys(payload).sort().join(",") !==
            "caption,creativeVersionId,mediaId" ||
            (payload as Record<string, unknown>).creativeVersionId !== null ||
            (payload as Record<string, unknown>).mediaId !== null))
      )
        throw new PublishingError("CONFLICT", "Draft detail is unavailable.");
      caption = (payload as Record<string, unknown>).caption;
      if (isLinkedDraftPayload(payload))
        source = {
          creativeVersionId: payload.creativeVersionId,
          mediaId: payload.mediaId,
          assetVersion: payload.assetVersion,
          ...(payload.distributionRevisionId
            ? {
                distributionRevisionId: payload.distributionRevisionId,
                distributionContentDigest: payload.distributionContentDigest,
              }
            : {}),
        };
    }

    if (typeof caption !== "string" || caption.length > 5000)
      throw new PublishingError("CONFLICT", "Draft detail is unavailable.");

    return {
      id: row.id,
      state: row.state as PublicationState,
      revision: row.revision,
      caption,
      updatedAt: timestamp.toISOString(),
      ...(source ? { source } : {}),
    };
  }

  async listCalendar(input: PublishingCalendarQuery) {
    const conditions = [
      eq(publishingPlacements.workspaceId, this.workspaceId),
      eq(publishingPlacementSnapshots.workspaceId, this.workspaceId),
      eq(publishingPlacementSnapshots.placementId, publishingPlacements.id),
      eq(
        publishingPlacementSnapshots.revision,
        publishingPlacements.currentRevision,
      ),
      sql`${publishingPlacementSnapshots.scheduledAt} >= ${input.from}::timestamptz`,
      sql`${publishingPlacementSnapshots.scheduledAt} < ${input.to}::timestamptz`,
    ];
    if (input.cursor) {
      conditions.push(sql`(
        ${publishingPlacementSnapshots.scheduledAt} > ${input.cursor.scheduledAt}::timestamptz
        OR (
          ${publishingPlacementSnapshots.scheduledAt} = ${input.cursor.scheduledAt}::timestamptz
          AND ${publishingPlacements.id} > ${input.cursor.placementId}::uuid
        )
      )`);
    }
    const rows = await this.tx
      .select({
        placementId: publishingPlacements.id,
        revision: publishingPlacements.currentRevision,
        state: publishingPlacements.state,
        reason: publishingPlacements.reason,
        scheduledAt: sql<string | null>`CASE
          WHEN isfinite(${publishingPlacementSnapshots.scheduledAt})
            AND ${publishingPlacementSnapshots.scheduledAt} >= TIMESTAMPTZ '0001-01-01 00:00:00+00'
            AND ${publishingPlacementSnapshots.scheduledAt} < TIMESTAMPTZ '10000-01-01 00:00:00+00'
          THEN to_char(
            ${publishingPlacementSnapshots.scheduledAt} AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'
          )
          ELSE NULL
        END`,
        sourceTimeZone: publishingPlacementSnapshots.timeZone,
        chosenOffset: publishingPlacementSnapshots.chosenOffset,
        campaignId: publishingPlacementSnapshots.campaignId,
        accountId: publishingPlacementSnapshots.accountId,
        caption: publishingPlacementSnapshots.caption,
      })
      .from(publishingPlacements)
      .innerJoin(
        publishingPlacementSnapshots,
        and(
          eq(
            publishingPlacementSnapshots.workspaceId,
            publishingPlacements.workspaceId,
          ),
          eq(publishingPlacementSnapshots.placementId, publishingPlacements.id),
          eq(
            publishingPlacementSnapshots.revision,
            publishingPlacements.currentRevision,
          ),
        ),
      )
      .where(and(...conditions))
      .orderBy(
        asc(publishingPlacementSnapshots.scheduledAt),
        asc(publishingPlacements.id),
      )
      .limit(input.limit + 1);
    if (rows.some((row) => row.scheduledAt === null)) {
      throw new PublishingError(
        "CONFLICT",
        "A calendar timestamp cannot be represented safely.",
      );
    }
    return rows;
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
            eq(
              publishingOperationObservations.operationKey,
              input.operationKey,
            ),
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
    const [head] = await this.tx
      .select({
        nextSequence: publishingFeedHeads.nextSequence,
        oldestSequence: publishingFeedHeads.oldestSequence,
      })
      .from(publishingFeedHeads)
      .where(eq(publishingFeedHeads.workspaceId, this.workspaceId))
      .limit(1);
    const watermark = head ? head.nextSequence - BigInt(1) : BigInt(0);
    const oldest = head?.oldestSequence ?? BigInt(1);
    if (input.after < oldest - BigInt(1)) {
      const snapshot = await this.tx
        .select({
          id: publishingPlacements.id,
          state: publishingPlacements.state,
          reason: publishingPlacements.reason,
          updatedAt: publishingPlacements.updatedAt,
        })
        .from(publishingPlacements)
        .where(eq(publishingPlacements.workspaceId, this.workspaceId))
        .orderBy(desc(publishingPlacements.updatedAt));
      return {
        resyncRequired: true as const,
        watermark,
        events: [],
        snapshot,
      };
    }
    const events = await this.tx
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
    return {
      resyncRequired: false as const,
      watermark,
      events,
      snapshot: null,
    };
  }

  async pruneFeed(input: { beforeSequence: bigint }) {
    const [head] = await this.tx
      .select({ nextSequence: publishingFeedHeads.nextSequence })
      .from(publishingFeedHeads)
      .where(eq(publishingFeedHeads.workspaceId, this.workspaceId))
      .limit(1);
    const maxWatermark = head ? head.nextSequence : BigInt(1);
    const safeBefore =
      input.beforeSequence > maxWatermark ? maxWatermark : input.beforeSequence;
    await this.tx
      .delete(publishingFeedEvents)
      .where(
        and(
          eq(publishingFeedEvents.workspaceId, this.workspaceId),
          sql`${publishingFeedEvents.sequence} < ${safeBefore}`,
        ),
      );
    await this.tx
      .insert(publishingFeedHeads)
      .values({
        workspaceId: this.workspaceId,
        nextSequence: BigInt(1),
        oldestSequence: safeBefore,
      })
      .onConflictDoUpdate({
        target: publishingFeedHeads.workspaceId,
        set: { oldestSequence: safeBefore },
      });
    return { oldestSequence: safeBefore };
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

  async createOAuthFlow(input: {
    id: string;
    actorUserId: string;
    provider: "tiktok" | "instagram" | "youtube" | "linkedin";
    stateHash: string;
    reservationKey: string;
    expiresAt: Date;
  }) {
    const [flow] = await this.tx
      .insert(publishingOAuthFlows)
      .values({
        id: input.id,
        workspaceId: this.workspaceId,
        actorUserId: input.actorUserId,
        provider: input.provider,
        stateHash: input.stateHash,
        status: "pending",
        reservationKey: input.reservationKey,
        expiresAt: input.expiresAt,
      })
      .returning({ id: publishingOAuthFlows.id });
    if (!flow) throw new Error("OAuth connection state was not persisted.");
    return flow;
  }

  async findOAuthFlow(stateHash: string) {
    const [flow] = await this.tx
      .select()
      .from(publishingOAuthFlows)
      .where(
        and(
          eq(publishingOAuthFlows.workspaceId, this.workspaceId),
          eq(publishingOAuthFlows.stateHash, stateHash),
        ),
      )
      .limit(1);
    return flow ?? null;
  }

  async getOAuthFlow(flowId: string) {
    const [flow] = await this.tx
      .select()
      .from(publishingOAuthFlows)
      .where(
        and(
          eq(publishingOAuthFlows.workspaceId, this.workspaceId),
          eq(publishingOAuthFlows.id, flowId),
        ),
      )
      .limit(1);
    return flow ?? null;
  }

  /** Atomically consumes the state and grants one short exchange lease. */
  async claimOAuthFlow(input: {
    stateHash: string;
    actorUserId: string;
    provider: string;
    now: Date;
    leaseUntil: Date;
  }) {
    const [claimed] = await this.tx
      .update(publishingOAuthFlows)
      .set({ status: "exchanging", leaseUntil: input.leaseUntil })
      .where(
        and(
          eq(publishingOAuthFlows.workspaceId, this.workspaceId),
          eq(publishingOAuthFlows.stateHash, input.stateHash),
          eq(publishingOAuthFlows.actorUserId, input.actorUserId),
          eq(publishingOAuthFlows.provider, input.provider),
          eq(publishingOAuthFlows.status, "pending"),
          sql`${publishingOAuthFlows.expiresAt} > ${input.now.toISOString()}`,
        ),
      )
      .returning();
    return claimed ?? null;
  }

  async transitionOAuthFlow(input: {
    flowId: string;
    expectedStatus: string;
    status: string;
    leaseUntil?: Date | null;
    candidateMetadata?: unknown;
  }) {
    const values: {
      status: string;
      leaseUntil?: Date | null;
      candidateMetadata?: unknown;
    } = { status: input.status };
    if (input.leaseUntil !== undefined) values.leaseUntil = input.leaseUntil;
    if (input.candidateMetadata !== undefined)
      values.candidateMetadata = input.candidateMetadata;
    const [updated] = await this.tx
      .update(publishingOAuthFlows)
      .set(values)
      .where(
        and(
          eq(publishingOAuthFlows.workspaceId, this.workspaceId),
          eq(publishingOAuthFlows.id, input.flowId),
          eq(publishingOAuthFlows.status, input.expectedStatus),
        ),
      )
      .returning({ id: publishingOAuthFlows.id });
    return Boolean(updated);
  }

  async createConnectedAccount(input: {
    id: string;
    provider: string;
    providerSubject: string;
    displayName: string;
    handle: string | null;
    grantedScopes: string[];
    modeCapabilities: Record<string, boolean>;
    credentialId: string;
  }) {
    const [account] = await this.tx
      .insert(publishingAccounts)
      .values({
        id: input.id,
        workspaceId: this.workspaceId,
        provider: input.provider,
        providerSubject: input.providerSubject,
        displayName: input.displayName,
        handle: input.handle,
        status: "connected",
        grantedScopes: input.grantedScopes,
        modeCapabilities: input.modeCapabilities,
        credentialId: input.credentialId,
      })
      .returning({ id: publishingAccounts.id });
    if (!account) throw new Error("Connected account was not persisted.");
    return account;
  }

  async findAccount(accountId: string) {
    const [account] = await this.tx
      .select()
      .from(publishingAccounts)
      .where(
        and(
          eq(publishingAccounts.workspaceId, this.workspaceId),
          eq(publishingAccounts.id, accountId),
        ),
      )
      .limit(1);
    return account ?? null;
  }

  async updateAccountStatus(accountId: string, status: string) {
    const [account] = await this.tx
      .update(publishingAccounts)
      .set({
        status,
        revision: sql`${publishingAccounts.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(publishingAccounts.workspaceId, this.workspaceId),
          eq(publishingAccounts.id, accountId),
        ),
      )
      .returning({ id: publishingAccounts.id });
    return Boolean(account);
  }

  /** Claim one eligible job. The enclosing Identity helper must lock workspace first. */
  async claimJob(input: { jobId: string; now: Date; leaseUntil: Date }) {
    const [job] = await this.tx
      .update(publishingJobs)
      .set({
        status: "leased",
        leaseUntil: input.leaseUntil,
        fence: sql`${publishingJobs.fence} + 1`,
        attempts: sql`${publishingJobs.attempts} + 1`,
      })
      .where(
        and(
          eq(publishingJobs.workspaceId, this.workspaceId),
          eq(publishingJobs.id, input.jobId),
          sql`${publishingJobs.notBefore} <= ${input.now.toISOString()}`,
          sql`${publishingJobs.effectStartedAt} IS NULL`,
          sql`(${publishingJobs.status} IN ('ready','waiting') OR (${publishingJobs.status} = 'leased' AND ${publishingJobs.leaseUntil} <= ${input.now.toISOString()}))`,
        ),
      )
      .returning({
        id: publishingJobs.id,
        placementId: publishingJobs.placementId,
        initiatorUserId: publishingJobs.initiatorUserId,
        kind: publishingJobs.jobKind,
        fence: publishingJobs.fence,
      });
    if (job) return job;
    await this.tx
      .update(publishingJobs)
      .set({ status: "attention", reason: "effect_requires_reconciliation" })
      .where(
        and(
          eq(publishingJobs.workspaceId, this.workspaceId),
          eq(publishingJobs.id, input.jobId),
          eq(publishingJobs.status, "leased"),
          sql`${publishingJobs.leaseUntil} <= ${input.now.toISOString()}`,
          sql`${publishingJobs.effectStartedAt} IS NOT NULL`,
        ),
      );
    return null;
  }

  /** Commit this marker before making any provider request. */
  async markJobEffectStarted(input: {
    jobId: string;
    fence: number;
    now: Date;
  }) {
    const [job] = await this.tx
      .update(publishingJobs)
      .set({ effectStartedAt: input.now })
      .where(
        and(
          eq(publishingJobs.workspaceId, this.workspaceId),
          eq(publishingJobs.id, input.jobId),
          eq(publishingJobs.fence, input.fence),
          eq(publishingJobs.status, "leased"),
          sql`${publishingJobs.leaseUntil} > ${input.now.toISOString()}`,
          sql`${publishingJobs.effectStartedAt} IS NULL`,
        ),
      )
      .returning({ id: publishingJobs.id });
    return Boolean(job);
  }

  /** Finish only after locking this exact job and checking its live lease. */
  async finishJob(input: {
    jobId: string;
    fence: number;
    status: "waiting" | "complete" | "attention";
    reason: string | null;
    notBefore?: Date;
  }) {
    const [locked] = await this.tx
      .select({ id: publishingJobs.id })
      .from(publishingJobs)
      .where(
        and(
          eq(publishingJobs.workspaceId, this.workspaceId),
          eq(publishingJobs.id, input.jobId),
        ),
      )
      .for("update")
      .limit(1);
    if (!locked) return false;

    const [job] = await this.tx
      .update(publishingJobs)
      .set({
        status: input.status,
        reason: input.reason,
        leaseUntil: null,
        ...(input.notBefore ? { notBefore: input.notBefore } : {}),
      })
      .where(
        and(
          eq(publishingJobs.workspaceId, this.workspaceId),
          eq(publishingJobs.id, input.jobId),
          eq(publishingJobs.fence, input.fence),
          eq(publishingJobs.status, "leased"),
          sql`${publishingJobs.leaseUntil} > clock_timestamp()`,
        ),
      )
      .returning({ id: publishingJobs.id });
    return Boolean(job);
  }

  async recordStaleEvidence(input: {
    jobId: string;
    fence: number;
    evidenceDigest: string;
    redactedEvidence: Record<string, unknown>;
  }) {
    await this.tx
      .insert(publishingEvidenceInbox)
      .values({
        workspaceId: this.workspaceId,
        jobId: input.jobId,
        fence: input.fence,
        evidenceDigest: input.evidenceDigest,
        redactedEvidence: input.redactedEvidence,
      })
      .onConflictDoNothing();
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

  // Planning preferences and Publishing policy changes use the same lock
  // order. Read the capability projection only after both locks are held.
  async lockPolicyAccount(accountId: string, includeCredential = true) {
    const [account] = await this.tx
      .select({ credentialId: publishingAccounts.credentialId })
      .from(publishingAccounts)
      .where(
        and(
          eq(publishingAccounts.workspaceId, this.workspaceId),
          eq(publishingAccounts.id, accountId),
        ),
      )
      .for("update");
    if (!account) return false;
    if (includeCredential && account.credentialId)
      await this.tx
        .select({ id: publishingCredentialVault.id })
        .from(publishingCredentialVault)
        .where(
          and(
            eq(publishingCredentialVault.workspaceId, this.workspaceId),
            eq(publishingCredentialVault.id, account.credentialId),
          ),
        )
        .for("update");
    return true;
  }

  async getPolicyAccount(accountId: string) {
    const [account] = await this.accountRows().where(
      and(
        eq(publishingAccounts.workspaceId, this.workspaceId),
        eq(publishingAccounts.id, accountId),
      ),
    );
    return account;
  }

  async savePolicy(input: {
    accountId: string;
    mode: string;
    expectedRevision: number;
    automationEnabled: boolean;
    dailyLimit: number;
    timeZone: string;
  }) {
    const { accountId, mode, expectedRevision, ...values } = input;
    const returning = { revision: publishingPolicies.revision };
    const [policy] =
      expectedRevision === 0
        ? await this.tx
            .insert(publishingPolicies)
            .values({
              workspaceId: this.workspaceId,
              accountId,
              mode,
              ...values,
            })
            .onConflictDoNothing()
            .returning(returning)
        : await this.tx
            .update(publishingPolicies)
            .set({
              ...values,
              revision: sql`${publishingPolicies.revision} + 1`,
              updatedAt: sql`clock_timestamp()`,
            })
            .where(
              and(
                eq(publishingPolicies.workspaceId, this.workspaceId),
                eq(publishingPolicies.accountId, accountId),
                eq(publishingPolicies.mode, mode),
                eq(publishingPolicies.revision, expectedRevision),
              ),
            )
            .returning(returning);
    if (!policy)
      throw new PublishingError(
        "CONFLICT",
        "The publishing policy changed. Reload and review the current revision.",
      );
    return policy;
  }
}
