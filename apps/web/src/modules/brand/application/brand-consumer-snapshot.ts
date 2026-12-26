import "server-only";
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { notFound } from "@/lib/api/errors";
import {
  requireWorkspaceInTransaction,
  type WorkspaceContext,
} from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import {
  assertBrandContext,
  assertFactValidity,
  canonical,
  hash,
  sameRef,
} from "@/modules/creative/social-posts/domain/context";
import {
  contextInputSchema,
  factSchema,
  platformSchema,
  type Ref,
  refSchema,
  ruleSchema,
  SocialPostError,
  subjectSchema,
} from "@/modules/creative/social-posts/domain/contracts";
import type {
  BrandConsumerSnapshotV2,
  BrandSnapshotMediaReference,
  BrandSnapshotProduct,
} from "../domain/consumer-snapshot";
import { BrandError } from "../domain/errors";
import type { BrandMediaLink } from "../domain/media";
import { type BrandProfile, pronunciationFingerprint } from "../domain/model";
import type { DrizzleBrandMediaRepository } from "../infrastructure/drizzle-brand-media-repository";
import type {
  BrandAssetInspection,
  BrandReadyAssociationPort,
} from "./brand-media-service";
import type {
  BrandService,
  SocialBrand,
  SocialBrandRequest,
  SocialBrandScope,
} from "./brand-service";

export const BRAND_SNAPSHOT_MAX_BYTES = 2 * 1024 * 1024;
const MEDIA_PAGE_SIZE = 50;

export type BrandSnapshotAuthorizedWorkspace = WorkspaceContext;

export type BrandSnapshotServices = {
  brand: Pick<BrandService, "getProfile">;
  mediaRepository?: Pick<DrizzleBrandMediaRepository, "listPageState">;
  readyAssociation?: Pick<BrandReadyAssociationPort, "inspect">;
};

export type BrandSnapshotCaptureErrorCode =
  | "INVALID_CAPTURE_TIME"
  | "WORKSPACE_MISMATCH"
  | "INCONSISTENT_TRANSACTION"
  | "KNOWLEDGE_CHANGED"
  | "MEDIA_INCOMPLETE"
  | "SNAPSHOT_TOO_LARGE";

export class BrandSnapshotCaptureError extends Error {
  constructor(
    readonly code: BrandSnapshotCaptureErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BrandSnapshotCaptureError";
  }
}

/**
 * Capture in the consumer-owned repeatable-read/serializable AppTx that will
 * persist the intent. The supplied Identity context is rechecked and locked
 * in that same transaction; do not call this from the default READ COMMITTED
 * Brand route wrapper or pass a browser-selected workspace ID.
 */
export async function captureBrandSnapshot(
  transaction: AppTx,
  authorizedWorkspace: BrandSnapshotAuthorizedWorkspace,
  expectedKnowledgeRevision: number,
  captureTime: Date,
  services: BrandSnapshotServices,
): Promise<BrandConsumerSnapshotV2> {
  if (!(captureTime instanceof Date) || !Number.isFinite(captureTime.getTime()))
    throw new BrandSnapshotCaptureError(
      "INVALID_CAPTURE_TIME",
      "Brand snapshot capture time must be a valid date.",
    );

  if (!authorizedWorkspace.actor.userId || !authorizedWorkspace.workspaceId)
    throw new BrandSnapshotCaptureError(
      "WORKSPACE_MISMATCH",
      "Brand snapshots require an authorized Identity workspace context.",
    );

  const currentWorkspace = await requireWorkspaceInTransaction(
    transaction,
    authorizedWorkspace.actor,
    authorizedWorkspace.workspaceId,
    "member",
  );
  if (
    currentWorkspace.workspaceId !== authorizedWorkspace.workspaceId ||
    currentWorkspace.actor.userId !== authorizedWorkspace.actor.userId
  )
    throw new BrandSnapshotCaptureError(
      "WORKSPACE_MISMATCH",
      "Identity returned a different workspace than the requested snapshot scope.",
    );
  const membershipResult = await transaction.execute(sql`
    select user_id as "userId"
      from identity_memberships
     where workspace_id = ${authorizedWorkspace.workspaceId}
       and user_id = ${authorizedWorkspace.actor.userId}
     for share
  `);
  const membershipRow = resultRows(membershipResult)[0];
  if (
    !membershipRow ||
    typeof membershipRow !== "object" ||
    !("userId" in membershipRow) ||
    membershipRow.userId !== authorizedWorkspace.actor.userId
  )
    throw notFound();
  const isolationResult = await transaction.execute(
    sql`select current_setting('transaction_isolation') as isolation`,
  );
  const isolationRow = resultRows(isolationResult)[0];
  const isolation =
    isolationRow &&
    typeof isolationRow === "object" &&
    "isolation" in isolationRow &&
    typeof isolationRow.isolation === "string"
      ? isolationRow.isolation
      : null;
  if (isolation !== "repeatable read" && isolation !== "serializable")
    throw new BrandSnapshotCaptureError(
      "INCONSISTENT_TRANSACTION",
      "Brand snapshot capture requires a repeatable-read or serializable transaction.",
    );

  const { workspaceId } = authorizedWorkspace;
  const profile = await services.brand.getProfile(workspaceId, transaction);
  assertWorkspace(profile, workspaceId);
  if (
    !Number.isSafeInteger(expectedKnowledgeRevision) ||
    profile.revision !== expectedKnowledgeRevision
  )
    throw new BrandSnapshotCaptureError(
      "KNOWLEDGE_CHANGED",
      "Brand knowledge changed. Reload before capturing a consumer snapshot.",
    );
  const media = await readAllMedia(
    transaction,
    workspaceId,
    profile.revision,
    profile.sellingMode === "products",
    services.mediaRepository,
    services.readyAssociation,
  );

  const after = await services.brand.getProfile(workspaceId, transaction);
  assertWorkspace(after, workspaceId);
  if (
    after.revision !== profile.revision ||
    after.revision !== expectedKnowledgeRevision
  )
    throw new BrandSnapshotCaptureError(
      "KNOWLEDGE_CHANGED",
      "Brand knowledge changed while its consumer snapshot was being captured.",
    );

  const capturedAt = captureTime.toISOString();
  const today = capturedAt.slice(0, 10);
  const promotion =
    profile.promotion &&
    (!profile.promotion.lastDay || today <= profile.promotion.lastDay)
      ? profile.promotion
      : null;
  const readyMedia = media.assets;
  const pronunciationAudio = profile.pronunciation.audio
    ? (readyMedia.find(
        (asset) =>
          asset.usage === "pronunciation" &&
          asset.assetId === profile.pronunciation.audio?.assetId &&
          asset.version === profile.pronunciation.audio?.version,
      ) ?? null)
    : null;
  const fingerprintMatches = Boolean(
    profile.pronunciation.text &&
      profile.pronunciation.confirmedFingerprint ===
        pronunciationFingerprint(
          profile.pronunciation.text.value,
          profile.pronunciation.audio,
        ),
  );

  const selectedMode =
    profile.sellingMode === "service"
      ? {
          mode: "service" as const,
          description: profile.serviceDescription,
        }
      : {
          mode: "products" as const,
          products: profile.products
            .filter((product) => !product.archivedAt)
            .map(
              (product) =>
                ({
                  ...product,
                  photos: readyMedia
                    .filter(
                      (asset) =>
                        asset.usage === "product_image" &&
                        asset.productId === product.id,
                    )
                    .sort(
                      (left, right) =>
                        left.ordinal - right.ordinal ||
                        left.assetId.localeCompare(right.assetId),
                    ),
                  demo:
                    readyMedia.find(
                      (asset) =>
                        asset.usage === "demo" &&
                        asset.productId === product.id,
                    ) ?? null,
                }) satisfies BrandSnapshotProduct,
            ),
        };

  const body = {
    schemaVersion: 2 as const,
    workspaceId,
    knowledgeRevision: profile.revision,
    capturedAt,
    timezone: "UTC" as const,
    timezoneSource: "utc-fallback" as const,
    facts: {
      website: profile.website,
      fields: profile.fields,
    },
    rules: profile.rules
      .map(({ id, kind, text, ordinal }) => ({ id, kind, text, ordinal }))
      .sort(
        (left, right) =>
          left.kind.localeCompare(right.kind) ||
          left.ordinal - right.ordinal ||
          left.id.localeCompare(right.id),
      ),
    promotion,
    sellingMode: profile.sellingMode,
    selectedMode,
    pronunciation: {
      text: profile.pronunciation.text,
      confirmed:
        fingerprintMatches &&
        (!profile.pronunciation.audio ||
          (media.completeness === "complete" && pronunciationAudio !== null)),
      audio: pronunciationAudio,
    },
    media,
  };

  const contentHash = createHash("sha256")
    .update(canonicalSnapshotBody(body), "utf8")
    .digest("hex");
  const snapshot: BrandConsumerSnapshotV2 = { ...body, contentHash };
  if (
    Buffer.byteLength(canonicalJson(snapshot), "utf8") >
    BRAND_SNAPSHOT_MAX_BYTES
  )
    throw new BrandSnapshotCaptureError(
      "SNAPSHOT_TOO_LARGE",
      "Brand snapshot exceeds the 2 MiB serialized size limit.",
    );
  return snapshot;
}

function assertWorkspace(profile: BrandProfile, workspaceId: string): void {
  if (profile.workspaceId !== workspaceId)
    throw new BrandSnapshotCaptureError(
      "WORKSPACE_MISMATCH",
      "Brand data did not match the authorized workspace.",
    );
}

function resultRows(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (
    value &&
    typeof value === "object" &&
    "rows" in value &&
    Array.isArray(value.rows)
  )
    return value.rows;
  return [];
}

async function readAllMedia(
  transaction: AppTx,
  workspaceId: string,
  knowledgeRevision: number,
  includeProductMedia: boolean,
  mediaRepository: BrandSnapshotServices["mediaRepository"],
  readyAssociation: BrandSnapshotServices["readyAssociation"],
): Promise<BrandConsumerSnapshotV2["media"]> {
  if (!mediaRepository || !readyAssociation)
    return { completeness: "unavailable", assets: [] };

  const links: BrandMediaLink[] = [];
  const seenAfterIds = new Set<string>();
  let afterId: string | undefined;
  const revision = knowledgeRevision;
  let profileId: string | null | undefined;
  do {
    let page: Awaited<ReturnType<DrizzleBrandMediaRepository["listPageState"]>>;
    try {
      page = await mediaRepository.listPageState(workspaceId, transaction, {
        limit: MEDIA_PAGE_SIZE,
        ...(afterId ? { afterId } : {}),
      });
    } catch (error) {
      if (
        error instanceof BrandError &&
        error.code === "dependency_unavailable"
      )
        return { completeness: "unavailable", assets: [] };
      throw new BrandSnapshotCaptureError(
        "MEDIA_INCOMPLETE",
        "Brand media associations could not be completely materialized.",
      );
    }
    if (profileId === undefined) profileId = page.profileId;
    if (page.profileId !== profileId || page.revision !== revision)
      throw new BrandSnapshotCaptureError(
        "KNOWLEDGE_CHANGED",
        "Brand media changed while its consumer snapshot was being captured.",
      );
    links.push(...page.items);
    if (page.hasMore) {
      const last = page.items.at(-1);
      if (!last || seenAfterIds.has(last.id))
        throw new BrandSnapshotCaptureError(
          "MEDIA_INCOMPLETE",
          "Brand media pagination did not advance to a new page.",
        );
      afterId = last.id;
      seenAfterIds.add(last.id);
    } else {
      afterId = undefined;
    }
  } while (afterId);

  const consumerLinks = includeProductMedia
    ? links
    : links.filter((link) => link.productId === null);

  if (consumerLinks.length === 0)
    return { completeness: "complete", assets: [] };

  const uniqueAssets = [
    ...new Map(
      consumerLinks.map((link) => [
        `${link.assetId}:${link.assetVersion}`,
        { assetId: link.assetId, version: link.assetVersion },
      ]),
    ).values(),
  ];
  const inspections: BrandAssetInspection[] = [];
  try {
    for (let offset = 0; offset < uniqueAssets.length; offset += 50) {
      inspections.push(
        ...(await readyAssociation.inspect(
          transaction,
          workspaceId,
          uniqueAssets.slice(offset, offset + 50),
        )),
      );
    }
  } catch (error) {
    if (error instanceof BrandError && error.code === "dependency_unavailable")
      return { completeness: "unavailable", assets: [] };
    throw new BrandSnapshotCaptureError(
      "MEDIA_INCOMPLETE",
      "Creative media could not be completely inspected for the snapshot.",
    );
  }

  if (inspections.length !== uniqueAssets.length)
    throw new BrandSnapshotCaptureError(
      "MEDIA_INCOMPLETE",
      "Creative returned an incomplete media inspection result.",
    );
  const inspectionByKey = new Map<string, (typeof inspections)[number]>();
  for (const inspection of inspections) {
    const key = `${inspection.assetId}:${inspection.version}`;
    if (
      inspection.workspaceId !== workspaceId ||
      inspectionByKey.has(key) ||
      !uniqueAssets.some((asset) => `${asset.assetId}:${asset.version}` === key)
    )
      throw new BrandSnapshotCaptureError(
        "MEDIA_INCOMPLETE",
        "Creative returned a mismatched media inspection result.",
      );
    inspectionByKey.set(key, inspection);
  }

  const assets: BrandSnapshotMediaReference[] = [];
  const readyByProduct = new Set<string>();
  for (const link of consumerLinks) {
    const inspection = inspectionByKey.get(
      `${link.assetId}:${link.assetVersion}`,
    );
    if (!inspection)
      throw new BrandSnapshotCaptureError(
        "MEDIA_INCOMPLETE",
        "Creative omitted a requested media inspection.",
      );
    if (
      inspection.status !== "ready" ||
      inspection.version !== link.assetVersion ||
      !inspection.mimeType ||
      inspection.measuredBytes === null
    ) {
      continue;
    }
    const isMain =
      link.usage === "product_image" &&
      Boolean(link.productId) &&
      !readyByProduct.has(link.productId!);
    if (isMain) readyByProduct.add(link.productId!);
    assets.push({
      assetId: link.assetId,
      version: link.assetVersion,
      usage: link.usage,
      productId: link.productId,
      ordinal: link.ordinal,
      isMain,
      mimeType: inspection.mimeType,
      measuredBytes: inspection.measuredBytes,
      durationSeconds: inspection.durationSeconds,
    });
  }

  return { completeness: "complete", assets };
}

function canonicalSnapshotBody(
  body: Omit<BrandConsumerSnapshotV2, "contentHash">,
): string {
  const { capturedAt: _capturedAt, ...content } = body;
  return canonicalJson(content);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object")
    return JSON.stringify(value) ?? "null";
  if (Array.isArray(value))
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const record = value as Record<string, unknown>;
  const entries = Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
  return `{${entries.join(",")}}`;
}

// Existing free-text fields, extraction provenance and pronunciation receipts
// do not attest to either social purpose. Only the Brand owner can supply these
// records, including the current source ref independently of the attested ref.
const key = z.string().max(200).regex(/\S/);
const permission = z.enum(["allowed", "denied", "unknown", "revoked"]);
const grant = z.strictObject({
  workspaceId: key,
  current: refSchema.refine((ref) =>
    Object.values(ref).every((value) => value.trim() !== ""),
  ),
  status: z.enum(["confirmed", "unconfirmed", "revoked"]),
  processing: permission,
  publicOutput: permission,
});
const binding = z.strictObject({
  operationId: key,
  purpose: z.enum([
    "prepare",
    "recovery_prepare",
    "full",
    "refine",
    "validate",
  ]),
  inputHash: key,
  contextId: key,
  use: contextInputSchema.shape.use,
  target: contextInputSchema.shape.target,
});
const evidenceSchema = z.strictObject({
  workspaceId: key,
  actorId: key,
  subject: subjectSchema,
  platform: platformSchema,
  modes: z.array(contextInputSchema.shape.mode).min(1).max(2),
  binding: binding.nullable(),
  facts: z
    .array(grant.extend({ fact: factSchema }))
    .min(2)
    .max(30),
  rulePolicyVersion: key,
  rules: z
    .array(
      grant.extend({
        rule: ruleSchema,
        validFrom: factSchema.shape.validFrom,
        validUntil: factSchema.shape.validUntil,
      }),
    )
    .max(100),
});

export type SocialBrandEvidence = z.infer<typeof evidenceSchema>;

function checkGrant(
  record: z.infer<typeof grant>,
  ref: Ref,
  workspaceId: string,
) {
  if (record.workspaceId !== workspaceId) throw notFound();
  if (
    record.status !== "confirmed" ||
    record.processing !== "allowed" ||
    record.publicOutput !== "allowed"
  )
    throw new SocialPostError("SOURCE_QUARANTINED");
  if (!sameRef(record.current, ref)) throw new SocialPostError("CONTEXT_STALE");
}

function requestBinding(request: SocialBrandRequest) {
  const { operationId, purpose, inputHash, contextId, use, target } = request;
  const parsed = binding.safeParse({
    operationId,
    purpose,
    inputHash,
    contextId,
    use,
    target,
  });
  if (
    !parsed.success ||
    (use === "generation"
      ? target !== null || purpose === "recovery_prepare"
      : target === null ||
        (purpose !== "recovery_prepare" && purpose !== "validate"))
  )
    throw new SocialPostError("CONTEXT_USE_MISMATCH", 422);
  return parsed.data;
}

/**
 * Bind a server-only Brand reader. It must load the selected attestations and
 * complete applicable mandatory set (including an empty set) in tx. For a
 * request, read the stored binding under owner guards, never echo the key.
 * The server input hash binds the original brief, mode and lineage on recovery.
 * A null request is a read-only readiness probe and grants no dispatch rights.
 */
export function createSocialBrand(
  readCurrent: (
    tx: AppTx,
    scope: SocialBrandScope,
    request: SocialBrandRequest | null,
  ) => Promise<SocialBrandEvidence | null>,
  now: () => number = Date.now,
): SocialBrand {
  async function resolve(
    tx: AppTx,
    { actor, workspaceId }: SocialBrandScope,
    request: SocialBrandRequest | null,
  ) {
    if (!actor.userId || !workspaceId) throw notFound();
    const expected = request && requestBinding(request);
    if (request) {
      const current = await requireWorkspaceInTransaction(
        tx,
        actor,
        workspaceId,
        "member",
      );
      if (
        current.workspaceId !== workspaceId ||
        current.actor.userId !== actor.userId
      )
        throw notFound();
    }
    // Brand mutations lock this aggregate before replacing even an empty rule
    // set. Do not take dispatch locks in a read-only capabilities transaction.
    const rows = await tx.execute(sql`
      select p.id as "brandId", p.workspace_id as "workspaceId"
        from identity_memberships m
        join brand_profiles p on p.workspace_id = m.workspace_id
       where m.workspace_id = ${workspaceId} and m.user_id = ${actor.userId}
       ${request ? sql`for share of m, p` : sql``}
    `);
    const profile = resultRows(rows)[0];
    if (
      !profile ||
      typeof profile !== "object" ||
      !("workspaceId" in profile) ||
      profile.workspaceId !== workspaceId ||
      !("brandId" in profile)
    )
      throw new SocialPostError("BRAND_CONTEXT_REQUIRED", 422);

    return validateSocialBrandEvidence(
      await readCurrent(tx, { actor, workspaceId }, request),
      { workspaceId, actorId: actor.userId, brandId: profile.brandId },
      expected,
      now(),
    );
  }

  return {
    async brand_confirmed_purposes(tx, scope) {
      try {
        return (await resolve(tx, scope, null)).modes;
      } catch (error) {
        if (error instanceof SocialPostError) return [];
        throw error;
      }
    },
    async authorize(tx, request) {
      return (await resolve(tx, request, request)).export;
    },
  };
}

// Also used by service-authorized workers without manufacturing a user session.
export function validateSocialBrandEvidence(
  raw: SocialBrandEvidence | null,
  {
    workspaceId,
    actorId,
    brandId,
  }: { workspaceId: string; actorId: string; brandId: unknown },
  expected: SocialBrandEvidence["binding"],
  instant: number,
) {
  const result = evidenceSchema.safeParse(raw);
  if (!result.success) throw new SocialPostError("SOURCE_QUARANTINED");
  const data = result.data;
  if (
    data.workspaceId !== workspaceId ||
    data.actorId !== actorId ||
    data.subject.brandId !== brandId
  )
    throw notFound();
  if (canonical(data.binding) !== canonical(expected))
    throw new SocialPostError("CONTEXT_USE_MISMATCH");

  const facts = data.facts.map((record) => {
    checkGrant(record, record.fact.ref, workspaceId);
    if (!record.fact.confirmedBy.trim() || !record.fact.statement.trim())
      throw new SocialPostError("SOURCE_QUARANTINED");
    return record.fact;
  });
  const rules = data.rules
    .map((record) => {
      checkGrant(record, record.rule.ref, workspaceId);
      if (
        !record.rule.mandatory ||
        (record.validFrom !== null && Date.parse(record.validFrom) > instant) ||
        (record.validUntil !== null && Date.parse(record.validUntil) <= instant)
      )
        throw new SocialPostError("MANDATORY_RULE_UNAVAILABLE", 503);
      return record.rule;
    })
    .sort((a, b) => (a.ref.id < b.ref.id ? -1 : a.ref.id > b.ref.id ? 1 : 0));
  assertBrandContext(data.subject, facts, rules);
  assertFactValidity(facts, instant);
  const state = ({ current }: z.infer<typeof grant>) => ({
    ref: current,
    permitted: true,
    eligible: true,
  });
  return {
    modes: [...new Set(data.modes)],
    export: {
      facts,
      rules,
      live: {
        workspaceId,
        facts: data.facts.map(state),
        rules: data.rules.map(state),
        mandatoryRuleFingerprint: hash({
          workspaceId,
          subject: data.subject,
          platform: data.platform,
          policy: data.rulePolicyVersion,
          rules,
        }),
      },
    },
  };
}
