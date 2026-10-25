import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  publishingAccounts,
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
      })
      .from(publishingAccounts)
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
