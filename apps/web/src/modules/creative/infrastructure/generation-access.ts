import "server-only";
import {
  type GenerationAccessPort,
  GenerationConflictError,
  type GenerationRequest,
  GenerationValidationError,
} from "../application/generation-jobs";
import {
  captureCreativeBrandSnapshot,
  readCurrentCreativeBrandSnapshot,
} from "./brand-consumer";
import type {
  CreativeSql,
  CreativeSqlTransaction,
} from "./postgres-creative-repository";

type MediaRow = {
  id: string;
  version: number;
  context: string;
  mime: string | null;
  byte_size: number | string | null;
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  checksum_sha256: string | null;
};

/** Resolves only exact workspace-owned snapshots, inside the caller's Identity transaction. */
export function createPostgresGenerationAccess(
  sql: CreativeSql,
): GenerationAccessPort {
  return {
    readCurrentBrand: readCurrentCreativeBrandSnapshot,
    async revalidateInTransaction({ tx, workspaceId, snapshot }) {
      try {
        return await revalidateCapturedBrand(tx, workspaceId, snapshot);
      } catch {
        return false;
      }
    },
    async resolveAndAuthorize({ tx, workspaceId, actorId, request }) {
      const sources = await resolveSources(tx, workspaceId, actorId, request);
      const canonicalInput: Record<string, unknown> = {
        operation: request.operation,
        formatKey: request.formatKey,
        modeKey: request.modeKey,
        model: request.model,
        prompt: request.prompt,
        options: request.options,
        ...(request.creativeId ? { creativeId: request.creativeId } : {}),
        ...(request.variantId ? { variantId: request.variantId } : {}),
        ...(sources.variantVersion !== undefined
          ? { variantVersion: sources.variantVersion }
          : {}),
        ...(sources.variantInputHash
          ? { variantInputHash: sources.variantInputHash }
          : {}),
        ...(request.scriptRevisionId
          ? { scriptRevisionId: request.scriptRevisionId }
          : {}),
        ...(sources.annotationRevisionId
          ? { annotationRevisionId: sources.annotationRevisionId }
          : {}),
      };
      return { canonicalInput, authorizedSources: sources.value };
    },

    async revalidateBeforeDispatch({ workspaceId, actorId, snapshot }) {
      if (!sql.withServiceWorkspace) return false;
      try {
        return await sql.withServiceWorkspace(
          workspaceId,
          actorId,
          async (tx) => {
            const request = requestFromSnapshot(snapshot);
            const resolved = await resolveSources(
              tx,
              workspaceId,
              actorId,
              request,
              snapshot,
            );
            if (resolved.annotationRevisionId !== snapshot.annotationRevisionId)
              return false;
            const prior = snapshot.references as
              | Record<string, unknown>
              | undefined;
            const priorWithoutBrand = prior ? { ...prior } : prior;
            const currentWithoutBrand = { ...resolved.value };
            delete priorWithoutBrand?.brand;
            delete currentWithoutBrand.brand;
            if (
              stableJson(priorWithoutBrand) !== stableJson(currentWithoutBrand)
            )
              return false;
            return await revalidateCapturedBrand(tx, workspaceId, snapshot);
          },
        );
      } catch {
        return false;
      }
    },
  };
}

async function resolveSources(
  tx: CreativeSqlTransaction,
  workspaceId: string,
  actorId: string,
  request: GenerationRequest,
  submittedSnapshot?: Record<string, unknown>,
) {
  if (request.briefRef || request.inspiration.length) {
    throw new GenerationValidationError(
      "Brief and inspiration source adapters are not available.",
    );
  }
  let brandSnapshot: Record<string, unknown> | undefined;
  if (submittedSnapshot) {
    const references = submittedSnapshot.references as
      | Record<string, unknown>
      | undefined;
    if (references?.brand && typeof references.brand === "object")
      brandSnapshot = references.brand as Record<string, unknown>;
  } else if (request.brandRef) {
    if (request.brandRef.id !== workspaceId)
      throw new GenerationValidationError(
        "Selected Brand kit does not belong to this workspace.",
      );
    try {
      brandSnapshot = await captureCreativeBrandSnapshot({
        tx,
        workspaceId,
        actorId,
        expectedRevision: request.brandRef.version,
        capturedAt: new Date(),
      });
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        (error as { code?: unknown }).code === "KNOWLEDGE_CHANGED"
      )
        throw new GenerationConflictError(
          "Brand knowledge changed; reload before quoting.",
        );
      throw error;
    }
  }
  if (request.operation === "persona_training") {
    throw new GenerationValidationError(
      "Persona training requires its dedicated reviewed-base workflow.",
    );
  }

  let creativeId = request.creativeId;
  let attachedScriptRevisionId: string | null = null;
  let variantVersion: number | undefined;
  let variantInputHash: string | undefined;
  if (request.variantId) {
    const [variant] = await tx.unsafe<{
      creative_id: string;
      lifecycle: string;
      script_revision_id: string | null;
      version: number;
      draft_input_hash: string;
      draft_input: Record<string, unknown>;
      submitted_input: Record<string, unknown> | null;
    }>(
      `SELECT creative_id,lifecycle,script_revision_id,version,draft_input_hash,draft_input,submitted_input FROM creative_variants
        WHERE workspace_id=$1 AND id=$2 AND lifecycle <> 'archived'`,
      [workspaceId, request.variantId],
    );
    if (!variant || (creativeId && variant.creative_id !== creativeId))
      throw new GenerationValidationError(
        "Selected creative variant is unavailable.",
      );
    // New draft composition is not an input contract for any configured producer.
    // Existing exact receipts and already-submitted effects keep their original path.
    if (
      !submittedSnapshot &&
      Object.hasOwn(variant.draft_input ?? {}, "slideComposition")
    )
      throw new GenerationValidationError(
        "Slide compositions are draft-only; rendering is unavailable.",
      );
    if (
      !submittedSnapshot &&
      Object.hasOwn(variant.draft_input ?? {}, "staticTextComposition")
    )
      throw new GenerationValidationError(
        "Static text compositions are draft-only. Rendering is unavailable.",
      );
    if (submittedSnapshot) {
      if (
        !["queued", "running"].includes(variant.lifecycle) ||
        !variant.submitted_input ||
        stableJson(variant.submitted_input) !== stableJson(submittedSnapshot)
      ) {
        throw new GenerationValidationError(
          "The approved creative variant changed before dispatch.",
        );
      }
    } else if (variant.lifecycle !== "draft") {
      throw new GenerationValidationError(
        "Create a new variant to generate another version.",
      );
    }
    variantVersion = Number(variant.version);
    variantInputHash = variant.draft_input_hash;
    creativeId = variant.creative_id;
    attachedScriptRevisionId = variant.script_revision_id;
  }
  if (creativeId) {
    const [creative] = await tx.unsafe<{ id: string }>(
      `SELECT id FROM creative_creatives WHERE workspace_id=$1 AND id=$2 AND archived_at IS NULL`,
      [workspaceId, creativeId],
    );
    if (!creative)
      throw new GenerationValidationError("Selected creative is unavailable.");
  }

  const scriptRevisionId =
    request.scriptRevisionId ?? attachedScriptRevisionId ?? undefined;
  if (
    request.scriptRevisionId &&
    attachedScriptRevisionId &&
    request.scriptRevisionId !== attachedScriptRevisionId
  ) {
    throw new GenerationValidationError(
      "Selected script revision does not match the creative variant.",
    );
  }
  let script: Record<string, unknown> | undefined;
  if (scriptRevisionId) {
    if (!creativeId)
      throw new GenerationValidationError(
        "A script revision requires its creative.",
      );
    const [row] = await tx.unsafe<{
      id: string;
      revision: number;
      language: string;
      body: unknown;
    }>(
      `SELECT id,revision,language,body FROM creative_scripts WHERE workspace_id=$1 AND creative_id=$2 AND id=$3`,
      [workspaceId, creativeId, scriptRevisionId],
    );
    if (!row)
      throw new GenerationValidationError(
        "Selected script revision is unavailable.",
      );
    script = {
      id: row.id,
      revision: Number(row.revision),
      language: row.language,
      body: row.body,
    };
  }

  let annotationRevisionId: string | undefined;
  let annotation: Record<string, unknown> | undefined;
  if (request.variantId) {
    const candidate = request.annotationRevisionId
      ? request.annotationRevisionId
      : (
          await tx.unsafe<{ revision_id: string }>(
            `SELECT revision_id FROM creative_annotation_heads WHERE workspace_id=$1 AND variant_id=$2`,
            [workspaceId, request.variantId],
          )
        )[0]?.revision_id;
    if (!candidate)
      throw new GenerationValidationError(
        "Selected variant has no annotation revision.",
      );
    const [row] = await tx.unsafe<{
      id: string;
      revision: number;
      caption: string;
      feedback: "good" | "not_for_us" | null;
    }>(
      `SELECT id,revision,caption,feedback FROM creative_annotation_revisions
        WHERE workspace_id=$1 AND variant_id=$2 AND id=$3`,
      [workspaceId, request.variantId, candidate],
    );
    if (!row)
      throw new GenerationValidationError(
        "Selected annotation revision is unavailable.",
      );
    annotationRevisionId = row.id;
    annotation = {
      id: row.id,
      revision: Number(row.revision),
      caption: row.caption,
      feedback: row.feedback,
    };
  } else if (request.annotationRevisionId) {
    throw new GenerationValidationError(
      "An annotation revision requires its creative variant.",
    );
  }

  const requestedMedia = new Map(
    request.media.map((item) => [item.assetId, item.version]),
  );
  const mediaRows: MediaRow[] = [];
  const allMedia = new Map<string, number>(requestedMedia);
  const resolvedSets: Array<Record<string, unknown>> = [];

  for (const requested of request.sets) {
    const [set] = await tx.unsafe<{
      id: string;
      version: number;
      name: string;
      media_type: string;
    }>(
      `SELECT id,version,name,media_type FROM creative_sets
        WHERE workspace_id=$1 AND id=$2 AND version=$3 AND archived_at IS NULL`,
      [workspaceId, requested.setId, requested.version],
    );
    if (!set)
      throw new GenerationValidationError(
        "Selected media set changed or is unavailable.",
      );
    const members = await tx.unsafe<{
      media_id: string;
      media_version: number;
      position: number;
    }>(
      `SELECT media_id,media_version,position FROM creative_set_members
        WHERE workspace_id=$1 AND set_id=$2 ORDER BY position,media_id`,
      [workspaceId, requested.setId],
    );
    if (
      members.length !== requested.members.length ||
      members.some(
        (member, index) =>
          member.media_id !== requested.members[index]?.assetId ||
          Number(member.media_version) !== requested.members[index]?.version,
      )
    ) {
      throw new GenerationValidationError(
        "Selected media set members changed; reload before quoting.",
      );
    }
    for (const member of members) {
      const prior = allMedia.get(member.media_id);
      if (prior !== undefined && prior !== Number(member.media_version))
        throw new GenerationValidationError(
          "Selected media versions conflict.",
        );
      allMedia.set(member.media_id, Number(member.media_version));
    }
    resolvedSets.push({
      id: set.id,
      version: Number(set.version),
      name: set.name,
      mediaType: set.media_type,
      members: members.map((member) => ({
        id: member.media_id,
        version: Number(member.media_version),
        position: Number(member.position),
      })),
    });
  }

  if (allMedia.size) {
    const ids = [...allMedia.keys()];
    mediaRows.push(
      ...(await tx.unsafe<MediaRow>(
        `SELECT id,version,context,mime,byte_size,width,height,duration_ms,checksum_sha256
         FROM creative_media WHERE workspace_id=$1 AND id=ANY($2::uuid[])
          AND status='ready' AND upload_state='complete' AND quota_state='committed'`,
        [workspaceId, ids],
      )),
    );
    if (
      mediaRows.length !== allMedia.size ||
      mediaRows.some((row) => Number(row.version) !== allMedia.get(row.id))
    ) {
      throw new GenerationValidationError(
        "Selected media changed or is unavailable.",
      );
    }
  }
  const mediaById = new Map(mediaRows.map((row) => [row.id, row]));
  const resolvedMedia = [...requestedMedia].map(([id, version]) =>
    safeMedia(mediaById.get(id)!, version),
  );
  const sets = resolvedSets.map((set) => ({
    ...set,
    members: (
      set.members as Array<{ id: string; version: number; position: number }>
    ).map((member) => safeMedia(mediaById.get(member.id)!, member.version)),
  }));
  const value = {
    media: resolvedMedia,
    sets,
    ...(brandSnapshot ? { brand: brandSnapshot } : {}),
    ...(script ? { script } : {}),
    ...(annotation ? { annotation } : {}),
  };
  return { value, annotationRevisionId, variantVersion, variantInputHash };
}

async function revalidateCapturedBrand(
  tx: CreativeSqlTransaction,
  workspaceId: string,
  snapshot: Record<string, unknown>,
): Promise<boolean> {
  const references = snapshot.references as Record<string, unknown> | undefined;
  const brand = references?.brand as Record<string, unknown> | undefined;
  if (!brand) return true;
  if (
    brand.schemaVersion !== 2 ||
    brand.workspaceId !== workspaceId ||
    !Number.isSafeInteger(brand.knowledgeRevision) ||
    typeof brand.contentHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(brand.contentHash) ||
    (brand.media as { completeness?: unknown } | undefined)?.completeness !==
      "complete" ||
    !Array.isArray((brand.media as { assets?: unknown[] } | undefined)?.assets)
  )
    return false;
  const promotion = brand.promotion as { lastDay?: unknown } | null;
  if (
    promotion &&
    typeof promotion.lastDay === "string" &&
    new Date().toISOString().slice(0, 10) > promotion.lastDay
  )
    return false;
  const assets = (
    brand.media as { assets: Array<{ assetId?: unknown; version?: unknown }> }
  ).assets;
  if (assets.length === 0) return true;
  if (
    assets.some(
      (asset) =>
        typeof asset.assetId !== "string" || typeof asset.version !== "string",
    )
  )
    return false;
  const versionsById = new Map<string, string>();
  for (const asset of assets) {
    const assetId = asset.assetId as string;
    const version = asset.version as string;
    const prior = versionsById.get(assetId);
    if (prior !== undefined && prior !== version) return false;
    versionsById.set(assetId, version);
  }
  const rows = await tx.unsafe<{ id: string; version: number }>(
    `SELECT id,version FROM creative_media WHERE workspace_id=$1 AND id=ANY($2::uuid[])
      AND status='ready' AND upload_state='complete' AND quota_state='committed'`,
    [workspaceId, [...versionsById.keys()]],
  );
  return (
    rows.length === versionsById.size &&
    rows.every((row) => versionsById.get(row.id) === String(row.version))
  );
}

function safeMedia(row: MediaRow | undefined, version: number) {
  if (
    !row ||
    !row.mime ||
    !row.checksum_sha256 ||
    !Number.isSafeInteger(Number(row.byte_size))
  ) {
    throw new GenerationValidationError(
      "Selected media metadata is unavailable.",
    );
  }
  return {
    id: row.id,
    version,
    context: row.context,
    mime: row.mime,
    byteSize: Number(row.byte_size),
    checksumSha256: row.checksum_sha256,
    width: row.width,
    height: row.height,
    durationMs: row.duration_ms,
  };
}

function requestFromSnapshot(
  snapshot: Record<string, unknown>,
): GenerationRequest {
  const references = snapshot.references as
    | {
        media?: Array<{ id: string; version: number }>;
        sets?: Array<{
          id: string;
          version: number;
          members: Array<{ id: string; version: number }>;
        }>;
        brand?: { workspaceId?: string; knowledgeRevision?: number };
      }
    | undefined;
  return {
    operation: snapshot.operation as GenerationRequest["operation"],
    creativeId:
      typeof snapshot.creativeId === "string" ? snapshot.creativeId : undefined,
    variantId:
      typeof snapshot.variantId === "string" ? snapshot.variantId : undefined,
    formatKey: String(snapshot.formatKey ?? ""),
    modeKey: snapshot.modeKey as GenerationRequest["modeKey"],
    model: String(snapshot.model ?? ""),
    prompt: String(snapshot.prompt ?? ""),
    options: (snapshot.options && typeof snapshot.options === "object"
      ? snapshot.options
      : {}) as GenerationRequest["options"],
    scriptRevisionId:
      typeof snapshot.scriptRevisionId === "string"
        ? snapshot.scriptRevisionId
        : undefined,
    annotationRevisionId:
      typeof snapshot.annotationRevisionId === "string"
        ? snapshot.annotationRevisionId
        : undefined,
    brandRef: references?.brand
      ? {
          id: String(references.brand.workspaceId ?? ""),
          version: String(references.brand.knowledgeRevision ?? ""),
        }
      : undefined,
    inspiration: [],
    media: (references?.media ?? []).map((item) => ({
      assetId: item.id,
      version: item.version,
    })),
    sets: (references?.sets ?? []).map((item) => ({
      setId: item.id,
      version: item.version,
      members: item.members.map((member) => ({
        assetId: member.id,
        version: member.version,
      })),
    })),
  };
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableJson(item)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
