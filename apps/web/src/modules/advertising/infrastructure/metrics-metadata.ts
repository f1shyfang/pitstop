import "server-only";

import { createHash, createHmac, randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import { appendAuditReturningId, registerAuditActions } from "@/lib/audit";
import type { Actor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type { AppDb, AppTx } from "@/lib/db";
import type { KeyringPort } from "@/modules/publishing/application/ports";
import { createAdvertisingCredentialReference } from "@/modules/publishing/infrastructure/advertising-credential-reference";
import { inspectCredentialMetadataForOwner } from "@/modules/publishing/infrastructure/credential-metadata-reference";
import { CredentialVaultError } from "@/modules/publishing/infrastructure/secrets";
import {
  createMetricsMetadataBudget,
  type MetricsMetadataBudget,
  withMetricsMetadataTransaction,
} from "./metrics-metadata-budget";
import { createReviewedMetaMetricsVersionPolicy } from "./metrics-owner";
import {
  advertisingAccounts,
  advertisingConnections,
  advertisingMetricsMetadataEvidence,
} from "./schema";

registerAuditActions("advertising", {
  "metrics.metadata_refreshed": {
    targetType: "account",
    metadata: { evidence_id: { kind: "uuid" } },
  },
});
const providerResponse = z
  .object({
    id: z.string().regex(/^(?:act_)?[0-9]+$/),
    account_status: z.number().int().min(0).max(2_147_483_647),
    currency: z.string().regex(/^[A-Z]{3}$/),
    timezone_name: z
      .string()
      .min(1)
      .max(128)
      .regex(/^[A-Za-z][A-Za-z0-9._+-]*(?:\/[A-Za-z0-9._+-]+)*$/),
  })
  .strict();
const identifier = z.uuid();
const unavailable = () =>
  new IdentityError(
    "PROVIDER_UNAVAILABLE",
    "Read-only account metadata could not be verified. Check the connection and try again.",
  );
type Observation = {
  availability: "available" | "unavailable";
  reason: "account_unavailable" | "provider_rejected" | null;
  httpStatus: number;
  providerStatus: number | null;
  reportingTimeZone: string | null;
  currency: string | null;
  responseHash: string;
};
function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
async function bounded<T>(
  promise: PromiseLike<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw unavailable();
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(unavailable());
    signal.addEventListener("abort", abort, { once: true });
    void Promise.resolve(promise).then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      () => {
        signal.removeEventListener("abort", abort);
        reject(unavailable());
      },
    );
  });
}
async function readResponse(
  response: Response,
  signal: AbortSignal,
  budget: MetricsMetadataBudget,
): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw unavailable();
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    while (true) {
      budget.remaining();
      const part = await bounded(reader.read(), signal);
      if (part.done) break;
      length += part.value.byteLength;
      if (length > 65_536) throw unavailable();
      chunks.push(part.value);
    }
    budget.remaining();
    return JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
  } catch {
    throw unavailable();
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export function createAdvertisingMetricsMetadataRefresher(input: {
  db: AppDb;
  keyring: KeyringPort | null;
  transport?: typeof fetch;
  budgetMs?: number;
}) {
  const transport = input.transport ?? fetch;
  const credentials = createAdvertisingCredentialReference({
    keyring: input.keyring ?? { getKey: async () => null },
  });
  const policy = createReviewedMetaMetricsVersionPolicy();

  async function capture(
    tx: AppTx,
    actor: Actor,
    workspaceId: string,
    accountId: string,
  ) {
    const context = await requireWorkspaceInTransaction(
      tx,
      actor,
      workspaceId,
      "owner",
    );
    const [row] = await tx
      .select({
        accountId: advertisingAccounts.id,
        accountRevision: advertisingAccounts.revision,
        connectionId: advertisingConnections.id,
        providerSubject: advertisingConnections.providerSubject,
        connectionRevision: advertisingConnections.revision,
        externalAccountId: advertisingAccounts.externalAccountId,
        accountState: advertisingAccounts.state,
        connectionState: advertisingConnections.state,
        revokedAt: advertisingConnections.revokedAt,
        credentialRef: advertisingConnections.secretRef,
      })
      .from(advertisingAccounts)
      .innerJoin(
        advertisingConnections,
        and(
          eq(
            advertisingAccounts.workspaceId,
            advertisingConnections.workspaceId,
          ),
          eq(advertisingAccounts.connectionId, advertisingConnections.id),
        ),
      )
      .where(
        and(
          eq(advertisingAccounts.workspaceId, context.workspaceId),
          eq(advertisingAccounts.id, accountId),
        ),
      )
      .limit(1)
      .for("share");
    if (!row) throw notFound();
    if (
      !policy.supports("v26.0") ||
      !["connected", "error"].includes(row.accountState) ||
      row.connectionState !== "connected" ||
      row.revokedAt ||
      !row.credentialRef ||
      !/^(?:act_)?[0-9]+$/.test(row.externalAccountId) ||
      !Number.isSafeInteger(row.accountRevision) ||
      row.accountRevision >= 9_000_000_000_000_000 ||
      !Number.isSafeInteger(row.connectionRevision)
    )
      throw unavailable();
    const metadata = await inspectCredentialMetadataForOwner({
      tx,
      actor,
      workspaceId,
      binding: {
        credentialRef: row.credentialRef,
        provider: "meta",
        purpose: "advertising",
      },
    });
    if (metadata?.state !== "current") throw unavailable();
    return {
      ...row,
      credentialRef: row.credentialRef,
      credentialFingerprint: metadata.fingerprint,
      workspaceId: context.workspaceId,
    };
  }

  async function observe(
    snapshot: Awaited<ReturnType<typeof capture>>,
    token: string,
    budget: MetricsMetadataBudget,
  ): Promise<Observation> {
    const left = budget.remaining();
    if (left <= 1000) throw unavailable();
    const signal = AbortSignal.any([
      budget.signal,
      AbortSignal.timeout(Math.min(8000, left - 500)),
    ]);
    const target = `act_${snapshot.externalAccountId.replace(/^act_/, "")}`;
    const url = new URL(`https://graph.facebook.com/v26.0/${target}`);
    url.searchParams.set("fields", "id,account_status,currency,timezone_name");
    const secret = process.env.META_ADS_APP_SECRET;
    if (secret)
      url.searchParams.set(
        "appsecret_proof",
        createHmac("sha256", secret).update(token).digest("hex"),
      );
    budget.remaining();
    const response = await bounded(
      Promise.resolve().then(() => {
        budget.remaining();
        if (signal.aborted) throw unavailable();
        return transport(url, {
          method: "GET",
          headers: {
            authorization: `Bearer ${token}`,
            accept: "application/json",
          },
          cache: "no-store",
          redirect: "error",
          signal,
        });
      }),
      signal,
    );
    budget.remaining();
    if (response.status === 401 || response.status === 403) {
      void response.body?.cancel().catch(() => {});
      return {
        availability: "unavailable",
        reason: "provider_rejected",
        httpStatus: response.status,
        providerStatus: null,
        reportingTimeZone: null,
        currency: null,
        responseHash: digest(["meta-metrics-read-v1", target, response.status]),
      };
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      throw unavailable();
    }
    const parsed = providerResponse.safeParse(
      await readResponse(response, signal, budget),
    );
    if (
      !parsed.success ||
      parsed.data.id.replace(/^act_/, "") !== target.slice(4)
    )
      throw unavailable();
    try {
      new Intl.DateTimeFormat("en", {
        timeZone: parsed.data.timezone_name,
      }).format(0);
    } catch {
      throw unavailable();
    }
    const available = parsed.data.account_status === 1;
    return {
      availability: available ? "available" : "unavailable",
      reason: available ? null : "account_unavailable",
      httpStatus: 200,
      providerStatus: parsed.data.account_status,
      reportingTimeZone: parsed.data.timezone_name,
      currency: parsed.data.currency,
      responseHash: digest([
        "meta-metrics-read-v1",
        target,
        parsed.data.account_status,
        parsed.data.timezone_name,
        parsed.data.currency,
      ]),
    };
  }

  return {
    async refresh(request: {
      actor: Actor;
      workspaceId: string;
      accountId: string;
      signal?: AbortSignal;
    }) {
      if (
        !identifier.safeParse(request.workspaceId).success ||
        !identifier.safeParse(request.accountId).success
      )
        throw new IdentityError(
          "VALIDATION_ERROR",
          "Account identifier is invalid.",
        );
      request = {
        ...request,
        workspaceId: request.workspaceId.toLowerCase(),
        accountId: request.accountId.toLowerCase(),
      };
      const duration = Math.min(15_000, Math.max(1, input.budgetMs ?? 15_000));
      if (!Number.isSafeInteger(duration)) throw unavailable();
      const budget = createMetricsMetadataBudget(request.signal, duration);
      const snapshot = await withMetricsMetadataTransaction(
        input.db,
        budget,
        async (tx) => {
          const current = await capture(
            tx,
            request.actor,
            request.workspaceId,
            request.accountId,
          );
          if (!input.keyring) throw unavailable();
          const token = await credentials
            .readForOwner({
              tx,
              actor: request.actor,
              workspaceId: request.workspaceId,
              credentialRef: current.credentialRef,
              requiredScope: "ads_read",
            })
            .catch((error) => {
              if (error instanceof CredentialVaultError) throw unavailable();
              throw error;
            });
          if (!token) throw unavailable();
          const verified = await capture(
            tx,
            request.actor,
            request.workspaceId,
            request.accountId,
          );
          if (verified.credentialFingerprint !== current.credentialFingerprint)
            throw conflict();
          return { ...verified, accessToken: token.accessToken };
        },
      );
      budget.remaining();
      const observation = await observe(snapshot, snapshot.accessToken, budget);
      return withMetricsMetadataTransaction(input.db, budget, async (tx) => {
        const current = await capture(
          tx,
          request.actor,
          request.workspaceId,
          request.accountId,
        );
        if (
          current.accountRevision !== snapshot.accountRevision ||
          current.connectionId !== snapshot.connectionId ||
          current.providerSubject !== snapshot.providerSubject ||
          current.connectionRevision !== snapshot.connectionRevision ||
          current.externalAccountId !== snapshot.externalAccountId ||
          current.credentialFingerprint !== snapshot.credentialFingerprint
        )
          throw conflict(
            "The account connection changed during metadata refresh. Review it again.",
          );
        const [clock] = await tx.execute(
          sql`select clock_timestamp()::text as observed_at`,
        );
        const verifiedAt = new Date(String(clock?.observed_at));
        if (!Number.isFinite(verifiedAt.getTime())) throw unavailable();
        const id = randomUUID();
        const auditId = await appendAuditReturningId(tx, {
          workspaceId: current.workspaceId,
          actorKind: "user",
          actorUserId: request.actor.userId,
          action: "advertising.metrics.metadata_refreshed",
          targetType: "account",
          targetId: request.accountId,
          metadata: { evidence_id: id },
        });
        await tx.insert(advertisingMetricsMetadataEvidence).values({
          id,
          workspaceId: current.workspaceId,
          accountId: current.accountId,
          accountRevision: current.accountRevision + 1,
          connectionId: current.connectionId,
          connectionRevision: current.connectionRevision,
          connectionSubjectHash: createHash("sha256")
            .update(current.providerSubject)
            .digest("hex"),
          initiatorUserId: request.actor.userId,
          credentialFingerprint: current.credentialFingerprint,
          externalAccountId: current.externalAccountId,
          apiVersion: "v26.0",
          ...observation,
          auditId,
          verifiedAt,
        });
        const [updated] = await tx
          .update(advertisingAccounts)
          .set({ revision: current.accountRevision + 1 })
          .where(
            and(
              eq(advertisingAccounts.workspaceId, current.workspaceId),
              eq(advertisingAccounts.id, current.accountId),
              eq(advertisingAccounts.revision, current.accountRevision),
            ),
          )
          .returning({ id: advertisingAccounts.id });
        if (!updated) throw conflict();
        return {
          accountId: current.accountId,
          accountRevision: current.accountRevision + 1,
          availability: observation.availability,
          verifiedAt: verifiedAt.toISOString(),
        };
      });
    },
  };
}
