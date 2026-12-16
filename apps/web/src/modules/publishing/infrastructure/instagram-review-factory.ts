import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { assertInstagramResponseAvailable } from "./providers/instagram-response";
import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { requireActor } from "@/lib/auth/actor";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import { type AppTx, getDb } from "@/lib/db";
import { canonicalJson } from "@/modules/billing/domain/pilot-policy";
import type {
  InstagramReviewReceiptHandle,
  InstagramReviewSelection,
} from "../application/instagram-review-contract";
import { instagramReviewSelectionSchema } from "../application/instagram-review-contract";
import type { DuplicateRiskAcknowledgement } from "../application/pilot-publication-risk-contract";
import { intentDigest } from "../application/scheduling";
import type { PlacementSnapshot } from "../contracts";
import { PublishingError } from "../domain/errors";
import {
  inspectInstagramSchedulingMaterial,
  writeInstagramSchedulingReview,
} from "../scheduling-composition";
import type {
  PlacementRescheduleReviewRequest,
  PlacementReviewRequest,
  PlacementReviewResult,
} from "../scheduling-contracts";
import { instagramPublicationPrerequisite } from "./instagram-credential-codec";
import {
  instagramReviewedUseConfiguration,
  instagramReviewedUseHashInTransaction,
} from "./instagram-publication-configuration";
import {
  createInstagramReviewBudget,
  type InstagramReviewBudget,
  withInstagramReviewTransaction,
} from "./instagram-review-budget";
import {
  INSTAGRAM_REVIEW_CONTEXT_KEY,
  instagramMaterialDigest,
  prepareInstagramMaterialInTransaction,
} from "./instagram-review-material";
import {
  type InstagramReviewOriginal,
  prepareInstagramReviewOriginal,
  readInstagramReviewOriginal,
  readInstagramSchedulingCommand,
  writeInstagramReviewReceipt,
} from "./instagram-review-repository";
import { deriveInstagramReviewSession } from "./instagram-review-session";
import {
  instagramReviewGetUrl,
  observeInstagramReview,
} from "./providers/instagram-review";
import {
  createDurableCredentialVault,
  publishingKeyringFromEnvironment,
} from "./secrets";
import { createProviderTransport, responseJson } from "./transport";

type ReviewInput = PlacementReviewRequest | PlacementRescheduleReviewRequest;
type Kind = "create" | "reschedule";
const invalid = () =>
  new IdentityError(
    "FORBIDDEN",
    "A genuine current original Instagram review is required.",
  );
const refresh = (key: string, reason: "expired" | "abandoned") =>
  new PublishingError(
    "CONFLICT",
    "This original Instagram review ended. Start a fresh review to check the current prerequisites.",
    { instagramReview: "refresh_required", requestKey: key, reason },
  );
async function currentInTransaction(tx: AppTx, workspaceId: string) {
  const actor = await requireActor({ tx });
  return requireWorkspaceInTransaction(tx, actor, workspaceId, "member");
}
function reviewKeyringConfigurationFingerprint() {
  const active = process.env.PUBLISHING_KEYRING_ACTIVE_ID,
    keys = process.env.PUBLISHING_KEYRING_KEYS;
  return active && keys
    ? createHash("sha256")
        .update(JSON.stringify([active, keys]))
        .digest("hex")
    : null;
}
async function credential(
  tx: AppTx,
  current: WorkspaceContext,
  accountId: string,
  expectedRevision: string,
) {
  const credentialEntryPhysical = performance.now(),
    keyringFingerprint = reviewKeyringConfigurationFingerprint();
  const keyring = publishingKeyringFromEnvironment();
  if (!keyring)
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "The retained Instagram credential key is unavailable.",
    );
  const [account] =
    await tx.execute(sql`SELECT a.id,a.revision::text AS account_revision,a.provider_subject,a.credential_id,a.granted_scopes,
 v.revision::text AS credential_revision,encode(digest(v.sealed_payload,'sha256'),'hex') AS credential_fingerprint,v.expires_at::text AS outer_expires_at,clock_timestamp()::text AS now
 FROM publishing_accounts a JOIN publishing_credential_vault v ON v.workspace_id=a.workspace_id AND v.id=a.credential_id
 WHERE a.workspace_id=${current.workspaceId}::uuid AND a.id=${accountId}::uuid AND a.provider='instagram' AND a.status='connected'
 AND a.revision=${expectedRevision}::bigint AND v.provider='instagram' AND v.purpose='publishing' AND v.subject_ref=a.id::text AND v.revoked_at IS NULL AND v.expires_at>clock_timestamp() FOR SHARE OF a,v`);
  if (!account) throw invalid();
  const loaded = await createDurableCredentialVault(keyring).load(
    tx,
    {
      workspaceId: current.workspaceId,
      provider: "instagram",
      purpose: "publishing",
      subjectRef: accountId,
    },
    String(account.credential_id),
    { actorUserId: current.actor.userId, actorKind: "user" },
  );
  const prerequisite = instagramPublicationPrerequisite(loaded?.payload, {
    professionalAccountId: String(account.provider_subject),
    appId: process.env.META_APP_ID ?? "",
    graphVersion: process.env.META_GRAPH_VERSION ?? "",
    now: new Date(String(account.now)),
  });
  if (
    prerequisite.state !== "retained_credential" ||
    !loaded ||
    String(loaded.revision) !== String(account.credential_revision) ||
    canonicalJson([...prerequisite.credential.scopes].sort()) !==
      canonicalJson([...(account.granted_scopes as string[])].sort())
  )
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "Reconnect the original Instagram account with the required actual User grants and Page tasks.",
    );
  const value = prerequisite.facebookLogin;
  if (
    !/^[A-Za-z0-9._~+/-]+=*$/u.test(value.userAccessToken) ||
    value.userAccessToken.length > 8192
  )
    throw invalid();
  return {
    metadata: Object.freeze({
      accountId,
      accountRevision: String(account.account_revision),
      credentialId: String(account.credential_id),
      credentialRevision: String(account.credential_revision),
      credentialFingerprint: String(account.credential_fingerprint),
      professionalAccountId: value.professionalAccountId,
      facebookUserId: value.facebookUserId,
      pageId: value.pageId,
      appId: value.appId,
      graphVersion: value.graphVersion,
      userExpiresAt: value.userExpiresAt!,
    }),
    token: value.userAccessToken,
    keyringFingerprint,
    outerExpiresAtMs: Date.parse(String(account.outer_expires_at)),
    // Anchor before awaits; one ms conservatively covers native microsecond truncation.
    credentialPhysicalDeadline:
      credentialEntryPhysical +
      Math.max(
        0,
        Math.min(
          Date.parse(String(account.outer_expires_at)),
          Date.parse(value.userExpiresAt!),
        ) -
          Date.parse(String(account.now)) -
          1,
      ),
  };
}
async function authenticateOriginal(
  tx: AppTx,
  current: WorkspaceContext,
  original: InstagramReviewOriginal,
  schedulingDigest: string,
) {
  const session = await deriveInstagramReviewSession(
    current,
    original.session_key_id,
  );
  if (
    original.actor_user_id !== current.actor.userId ||
    original.actor_session_hash !== session.hash ||
    original.scheduling_intent_digest !== schedulingDigest
  )
    throw invalid();
  return session;
}
const receipts = new WeakMap<
  object,
  {
    tx: AppTx;
    current: WorkspaceContext;
    principal: string;
    original: InstagramReviewOriginal;
    receipt: { id: string; digest: string; expiresAt: string };
    active: boolean;
  }
>();
const contextSchema = z.strictObject({
  protocol: z.literal("instagram_reels_snapshot_v1"),
  reviewReceiptId: z.uuid(),
  reviewReceiptDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  materialDigest: z.string().regex(/^[a-f0-9]{64}$/u),
  selectedHashtag: z.string(),
  hashtagId: z.string(),
  useManifestHash: z.string().regex(/^[a-f0-9]{64}$/u),
  contractRevision: z.string().regex(/^[a-f0-9]{64}$/u),
  expiresAt: z.iso.datetime({ offset: true }),
});
export async function attachInstagramReviewToSnapshot(
  tx: AppTx,
  current: WorkspaceContext,
  snapshot: PlacementSnapshot,
  handle: InstagramReviewReceiptHandle | undefined,
  ack?: DuplicateRiskAcknowledgement,
  excludePlacementId?: string,
) {
  const bound = handle ? receipts.get(handle) : undefined;
  if (
    !bound ||
    !bound.active ||
    bound.tx !== tx ||
    bound.current !== current ||
    bound.principal !== canonicalJson(current)
  )
    throw invalid();
  const original = bound.original;
  const material = await prepareInstagramMaterialInTransaction(
    tx,
    current,
    snapshot,
    {
      selectedHashtag: original.approved_hashtag,
      expectedAccountRevision: original.account_revision,
      derivedApprovalId: original.derived_approval_id,
    },
    ack,
    excludePlacementId,
  );
  if (
    instagramMaterialDigest(material.snapshot) !== original.material_digest ||
    material.technical.receiptId !== original.technical_receipt_id ||
    material.technical.technicalDigest !== original.technical_digest
  )
    throw new PublishingError(
      "CONFLICT",
      "The Instagram review material changed. Request a fresh review.",
    );
  const [receipt] = await tx.execute(
    sql`SELECT id,hashtag_id,result_hash,expires_at>clock_timestamp() AS live FROM publishing_instagram_review_receipts WHERE workspace_id=${current.workspaceId}::uuid AND id=${bound.receipt.id}::uuid AND request_id=${original.id}::uuid AND result_hash=publishing_instagram_review_receipt_hash(publishing_instagram_review_receipts)`,
  );
  if (!receipt || !receipt.live || receipt.result_hash !== bound.receipt.digest)
    throw invalid();
  const context = contextSchema.parse({
    protocol: "instagram_reels_snapshot_v1",
    reviewReceiptId: bound.receipt.id,
    reviewReceiptDigest: bound.receipt.digest,
    materialDigest: original.material_digest,
    selectedHashtag: original.approved_hashtag,
    hashtagId: String(receipt.hashtag_id),
    useManifestHash: original.use_manifest_hash,
    contractRevision: original.contract_revision,
    expiresAt: bound.receipt.expiresAt,
  });
  return {
    ...material.snapshot,
    providerOptions: {
      ...material.snapshot.providerOptions,
      [INSTAGRAM_REVIEW_CONTEXT_KEY]: canonicalJson(context),
    },
  };
}
export function instagramReviewExpiry(
  snapshot: PlacementSnapshot,
  defaultExpiry: Date,
) {
  if (snapshot.mode !== "instagram_reels") return defaultExpiry;
  const raw = snapshot.providerOptions[INSTAGRAM_REVIEW_CONTEXT_KEY];
  const context = contextSchema.parse(
    typeof raw === "string" ? JSON.parse(raw) : null,
  );
  return new Date(
    Math.min(defaultExpiry.getTime(), Date.parse(context.expiresAt)),
  );
}
export async function assertInstagramReviewStillApproved(
  tx: AppTx,
  current: WorkspaceContext,
  snapshot: PlacementSnapshot,
) {
  const raw = snapshot.providerOptions[INSTAGRAM_REVIEW_CONTEXT_KEY],
    context = contextSchema.parse(
      typeof raw === "string" ? JSON.parse(raw) : null,
    );
  const [receipt] = await tx.execute(
    sql`SELECT r.*,r.account_revision::text,r.credential_revision::text,r.expires_at>clock_timestamp() AS live FROM publishing_instagram_review_receipts r WHERE r.workspace_id=${current.workspaceId}::uuid AND r.id=${context.reviewReceiptId}::uuid AND r.result_hash=publishing_instagram_review_receipt_hash(r)`,
  );
  if (
    !receipt ||
    !receipt.live ||
    receipt.actor_user_id !== current.actor.userId ||
    receipt.result_hash !== context.reviewReceiptDigest ||
    receipt.material_digest !== instagramMaterialDigest(snapshot)
  )
    throw new PublishingError(
      "CONFLICT",
      "The original Instagram review expired or changed. Request a fresh review.",
    );
  const session = await deriveInstagramReviewSession(
    current,
    String(receipt.session_key_id),
  );
  if (receipt.actor_session_hash !== session.hash) throw invalid();
  const use = await instagramReviewedUseHashInTransaction(tx);
  if (!use || use.hash !== receipt.use_manifest_hash)
    throw new PublishingError(
      "PROVIDER_UNAVAILABLE",
      "The approved Instagram use prerequisites are unavailable.",
    );
  const actual = await credential(
    tx,
    current,
    snapshot.accountId,
    String(receipt.account_revision),
  );
  if (
    actual.metadata.credentialId !== receipt.credential_id ||
    actual.metadata.credentialRevision !==
      String(receipt.credential_revision) ||
    actual.metadata.credentialFingerprint !== receipt.credential_fingerprint
  )
    throw invalid();
  const prepared = await prepareInstagramMaterialInTransaction(
    tx,
    current,
    snapshot,
    {
      selectedHashtag: String(receipt.approved_hashtag),
      expectedAccountRevision: String(receipt.account_revision),
      derivedApprovalId: String(receipt.derived_approval_id),
    },
    undefined,
    undefined,
    true,
  );
  if (
    prepared.technical.receiptId !== receipt.technical_receipt_id ||
    prepared.technical.technicalDigest !== receipt.technical_digest
  )
    throw invalid();
  return Math.min(
    Date.parse(context.expiresAt),
    actual.outerExpiresAtMs,
    Date.parse(actual.metadata.userExpiresAt),
  );
}
/** Only a definite native serialization rollback before ANY Graph request may
 * retry. The original input/key/physical budget remain unchanged; an ambiguous
 * COMMIT/network/timeout or TxB failure never enters this loop. */
async function prepareWithDefiniteSerializationRetry<T>(
  db: ReturnType<typeof getDb>,
  budget: InstagramReviewBudget,
  run: (tx: AppTx) => Promise<T>,
): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    budget.assert();
    try {
      return await withInstagramReviewTransaction(db, budget, run);
    } catch (error) {
      let cause: unknown = error,
        rollback = false;
      for (
        let depth = 0;
        depth < 8 && cause && typeof cause === "object";
        depth++
      ) {
        if ("code" in cause && cause.code === "40001") {
          rollback = true;
          break;
        }
        cause = "cause" in cause ? cause.cause : null;
      }
      if (!rollback || attempt === 2) throw error;
    }
  }
  throw invalid();
}
/** Permanent original review request; this entry owns both real transaction
 * boundaries, so a caller cannot forge a committed dispatch acknowledgement. */
export async function requestInstagramPlacementReview(
  workspaceId: string,
  kind: Kind,
  suppliedInput: ReviewInput,
  options: { signal?: AbortSignal } = {},
) {
  const budget = createInstagramReviewBudget(options.signal),
    db = getDb();
  try {
    const input = captureReviewInput(suppliedInput);
    const selection: InstagramReviewSelection =
      instagramReviewSelectionSchema.parse(input.instagramReview);
    const prepared = await prepareWithDefiniteSerializationRetry(
      db,
      budget,
      async (tx) => {
        const current = await currentInTransaction(tx, workspaceId),
          schedulingDigest = intentDigest(
            kind === "create" ? "review" : "reschedule-review",
            current.actor.userId,
            input,
          );
        const prior = await readInstagramReviewOriginal(
          tx,
          workspaceId,
          input.requestKey,
        );
        const command = await readInstagramSchedulingCommand(
          tx,
          workspaceId,
          input.requestKey,
        );
        if (prior) {
          await authenticateOriginal(tx, current, prior, schedulingDigest);
          if (command) {
            if (
              command.command_digest !== schedulingDigest ||
              prior.execution_state !== "complete"
            )
              throw invalid();
            return { replay: true as const, response: command.response };
          }
          if (prior.execution_state === "abandoned" || !prior.deadline_live)
            throw refresh(
              input.requestKey,
              prior.execution_state === "abandoned" ? "abandoned" : "expired",
            );
          throw new PublishingError(
            "CONFLICT",
            "The original Instagram prerequisite review is still in progress.",
            { instagramReview: "in_progress", requestKey: input.requestKey },
          );
        }
        if (command)
          throw new PublishingError(
            "CONFLICT",
            "This request key already belongs to another command.",
          );
        const use = await instagramReviewedUseHashInTransaction(tx);
        if (!use)
          throw new PublishingError(
            "PROVIDER_UNAVAILABLE",
            "Instagram publication use, retention and version prerequisites are not configured.",
          );
        const inspected = await inspectInstagramSchedulingMaterial(
          tx,
          current,
          kind,
          input,
          selection,
        );
        const actual = await credential(
          tx,
          current,
          inspected.snapshot.accountId,
          selection.expectedAccountRevision,
        );
        const session = await deriveInstagramReviewSession(current),
          materialDigest = instagramMaterialDigest(inspected.snapshot);
        const commandDigest = session.command({
          requestKey: input.requestKey,
          kind,
          placementId: "placementId" in input ? input.placementId : null,
          expectedPlacementRevision:
            "expectedRevision" in input ? input.expectedRevision : null,
          accountId: actual.metadata.accountId,
          expectedAccountRevision: selection.expectedAccountRevision,
          materialDigest,
          selectedHashtag: selection.selectedHashtag,
          schedulingIntentDigest: schedulingDigest,
        });
        const original = await prepareInstagramReviewOriginal(tx, current, {
          requestKey: input.requestKey,
          kind,
          ...("placementId" in input
            ? {
                placementId: input.placementId,
                expectedPlacementRevision: input.expectedRevision,
              }
            : {}),
          commandDigest,
          schedulingIntentDigest: schedulingDigest,
          sessionHash: session.hash,
          sessionKeyId: session.keyId,
          material: inspected.snapshot,
          materialDigest,
          selectedHashtag: selection.selectedHashtag,
          technical: inspected.technical,
          credential: actual.metadata,
          use,
          deadlineAtMs: budget.deadlineAtMs,
        });
        return {
          replay: false as const,
          original,
          schedulingDigest,
          originalCredentialPhysicalDeadline: actual.credentialPhysicalDeadline,
        };
      },
    );
    if (prepared.replay) return prepared.response;
    const original = prepared.original;
    let quotaObservedAt: string | undefined;
    const observed = await observeInstagramReview(
      {
        facebookUserId: original.facebook_user_id,
        professionalAccountId: original.professional_subject,
        pageId: original.page_id,
        selectedHashtag: original.approved_hashtag,
      },
      async (operation) => {
        const actual = await withInstagramReviewTransaction(
          db,
          budget,
          async (tx) => {
            const current = await currentInTransaction(tx, workspaceId),
              row = await readInstagramReviewOriginal(
                tx,
                workspaceId,
                input.requestKey,
              );
            if (
              !row ||
              row.id !== original.id ||
              row.request_hash !== original.request_hash ||
              row.execution_state !== "prepared" ||
              !row.deadline_live
            )
              throw invalid();
            await authenticateOriginal(
              tx,
              current,
              row,
              prepared.schedulingDigest,
            );
            const use = await instagramReviewedUseHashInTransaction(tx);
            if (use?.hash !== original.use_manifest_hash) throw invalid();
            const value = await credential(
              tx,
              current,
              original.account_id,
              original.account_revision,
            );
            if (
              value.metadata.credentialId !== original.credential_id ||
              value.metadata.credentialRevision !==
                original.credential_revision ||
              value.metadata.credentialFingerprint !==
                original.credential_fingerprint ||
              value.metadata.pageId !== original.page_id ||
              value.metadata.facebookUserId !== original.facebook_user_id ||
              value.metadata.professionalAccountId !==
                original.professional_subject
            )
              throw invalid();
            return {
              ...value,
              useManifestCanonical: canonicalJson(use.manifest),
            };
          },
        );
        // COMMIT acknowledgement is an await boundary. This synchronous gate
        // compares parsed JS manifests; it makes no PG/JS hash equivalence claim.
        // No await is introduced between this gate and the actual transport.
        budget.assert();
        const currentUse = instagramReviewedUseConfiguration(),
          now = Date.now();
        if (
          !currentUse ||
          canonicalJson(currentUse) !== actual.useManifestCanonical ||
          currentUse.appId !== actual.metadata.appId ||
          currentUse.graphVersion !== actual.metadata.graphVersion ||
          !publishingKeyringFromEnvironment() ||
          reviewKeyringConfigurationFingerprint() !==
            actual.keyringFingerprint ||
          !Number.isFinite(actual.outerExpiresAtMs) ||
          actual.outerExpiresAtMs <= now ||
          Date.parse(actual.metadata.userExpiresAt) <= now ||
          !Number.isFinite(prepared.originalCredentialPhysicalDeadline) ||
          !Number.isFinite(actual.credentialPhysicalDeadline) ||
          performance.now() >=
            Math.min(
              prepared.originalCredentialPhysicalDeadline,
              actual.credentialPhysicalDeadline,
            )
        )
          throw invalid();
        const response = await createProviderTransport(fetch, {
          deadlineAtMs: budget.deadlineAtMs,
          callerAbortSignal: budget.signal,
        }).request("instagram", {
          url: instagramReviewGetUrl(
            operation,
            original.professional_subject,
          ).toString(),
          method: "GET",
          token: actual.token,
          timeoutMs: budget.remaining(),
        });
        budget.assert();
        if (!response.ok) throw new Error("instagram_review_read_unavailable");
        const raw = await responseJson(response);
        budget.assert();
        if (operation.kind === "quota")
          quotaObservedAt = new Date().toISOString();
        return raw;
      },
    );
    if (observed.kind !== "observed") {
      await abandonOriginal(
        db,
        budget,
        workspaceId,
        original,
        prepared.schedulingDigest,
      ).catch(() => undefined);
      throw new PublishingError(
        "PROVIDER_UNAVAILABLE",
        "The original Instagram prerequisites could not be verified. Start a fresh review.",
        {
          instagramReview: "refresh_required",
          requestKey: input.requestKey,
          reason: observed.reason,
        },
      );
    }
    return await withInstagramReviewTransaction(db, budget, async (tx) => {
      const current = await currentInTransaction(tx, workspaceId),
        row = await readInstagramReviewOriginal(
          tx,
          workspaceId,
          input.requestKey,
        );
      if (
        !row ||
        row.id !== original.id ||
        !row.deadline_live ||
        row.execution_state !== "prepared"
      )
        throw invalid();
      await authenticateOriginal(tx, current, row, prepared.schedulingDigest);
      const inspected = await inspectInstagramSchedulingMaterial(
        tx,
        current,
        kind,
        input,
        selection,
      );
      const use = await instagramReviewedUseHashInTransaction(tx);
      const actual = await credential(
        tx,
        current,
        row.account_id,
        row.account_revision,
      );
      if (
        instagramMaterialDigest(inspected.snapshot) !== row.material_digest ||
        inspected.technical.receiptId !== row.technical_receipt_id ||
        inspected.technical.technicalDigest !== row.technical_digest ||
        use?.hash !== row.use_manifest_hash ||
        actual.metadata.credentialId !== row.credential_id ||
        actual.metadata.credentialRevision !== row.credential_revision ||
        actual.metadata.credentialFingerprint !== row.credential_fingerprint
      )
        throw invalid();
      if (!quotaObservedAt) throw invalid();
      const receipt = await writeInstagramReviewReceipt(
        tx,
        current,
        row,
        observed.facts,
        actual.metadata,
        quotaObservedAt,
      );
      const handle = Object.freeze<InstagramReviewReceiptHandle>({
        kind: "instagram_review_receipt_handle",
      });
      const bound = {
        tx,
        current,
        principal: canonicalJson(current),
        original: row,
        receipt,
        active: true,
      };
      receipts.set(handle, bound);
      try {
        const result = await writeInstagramSchedulingReview(
          tx,
          current,
          kind,
          input,
          handle,
        );
        await tx.execute(
          sql`UPDATE publishing_instagram_review_requests SET execution_state='complete' WHERE workspace_id=${workspaceId}::uuid AND id=${row.id}::uuid`,
        );
        return result;
      } finally {
        bound.active = false;
        receipts.delete(handle);
      }
    });
  } catch (error) {
    // Closed native constraint names only; do not turn arbitrary proof/shape
    // failures into provider availability or disclose cross-tenant counts.
    let native: unknown = error;
    for (
      let depth = 0;
      depth < 5 && native && typeof native === "object";
      depth++
    ) {
      const facts = native as {
        code?: unknown;
        constraint_name?: unknown;
        cause?: unknown;
      };
      if (
        facts.code === "23514" &&
        (facts.constraint_name ===
          "publishing_instagram_hashtag_budget_exhausted" ||
          facts.constraint_name ===
            "publishing_instagram_deployment_app_changed" ||
          facts.constraint_name ===
            "publishing_instagram_hashtag_window_boundary")
      ) {
        throw new PublishingError(
          "PROVIDER_UNAVAILABLE",
          "The original Instagram discovery budget or configured app is unavailable. No new provider request was started.",
        );
      }
      native = facts.cause;
    }
    throw error;
  } finally {
    budget.close();
  }
}
async function abandonOriginal(
  db: ReturnType<typeof getDb>,
  budget: InstagramReviewBudget,
  workspaceId: string,
  original: InstagramReviewOriginal,
  digest: string,
) {
  return withInstagramReviewTransaction(db, budget, async (tx) => {
    const current = await currentInTransaction(tx, workspaceId);
    await authenticateOriginal(tx, current, original, digest);
    await tx.execute(
      sql`UPDATE publishing_instagram_review_requests SET execution_state='abandoned' WHERE workspace_id=${workspaceId}::uuid AND id=${original.id}::uuid AND execution_state='prepared'`,
    );
  });
}

function captureReviewInput(input: ReviewInput): ReviewInput {
  const capture = (value: unknown, depth: number): unknown => {
    if (depth > 8) throw invalid();
    if (
      value === null ||
      typeof value === "string" ||
      typeof value === "boolean"
    )
      return value;
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (!value || typeof value !== "object") throw invalid();
    if (Array.isArray(value)) {
      const fields = Object.getOwnPropertyDescriptors(value),
        length = Object.getOwnPropertyDescriptor(value, "length")?.value;
      if (!Number.isSafeInteger(length) || length < 0 || length > 128)
        throw invalid();
      const result: unknown[] = [];
      for (let i = 0; i < length; i++) {
        const field = fields[String(i)];
        if (!field || !("value" in field)) throw invalid();
        result.push(capture(field.value, depth + 1));
      }
      return Object.freeze(result);
    }
    if (
      Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null
    )
      throw invalid();
    const descriptors = Object.getOwnPropertyDescriptors(value),
      keys = Reflect.ownKeys(descriptors);
    if (keys.length > 64) throw invalid();
    const result: Record<string, unknown> = {};
    for (const key of keys) {
      if (typeof key !== "string") throw invalid();
      const property = descriptors[key];
      if (!property || !("value" in property)) throw invalid();
      if (property.value !== undefined)
        Object.defineProperty(result, key, {
          value: capture(property.value, depth + 1),
          enumerable: true,
        });
    }
    return Object.freeze(result);
  };
  const owned = capture(input, 0);
  if (Buffer.byteLength(JSON.stringify(owned), "utf8") > 32768) throw invalid();
  // This is an owned copy of the typed internal command, not a fabricated
  // Actor/context/capability; route schemas still validate its public fields.
  return owned as ReviewInput;
}

export function instagramReviewReceiptIdForSnapshot(
  snapshot: PlacementSnapshot,
) {
  if (snapshot.mode !== "instagram_reels") return null;
  const raw = snapshot.providerOptions[INSTAGRAM_REVIEW_CONTEXT_KEY];
  return contextSchema.parse(typeof raw === "string" ? JSON.parse(raw) : null)
    .reviewReceiptId;
}
