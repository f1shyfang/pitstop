import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { notFound } from "@/lib/api/errors";
import type { AppTx } from "@/lib/db";
import type {
  SocialMode,
  SocialSelection,
} from "@/modules/creative/social-posts/application/ports";
import {
  canonical,
  hash,
} from "@/modules/creative/social-posts/domain/context";
import { SocialPostError } from "@/modules/creative/social-posts/domain/contracts";
import { socialOperationBindings } from "@/modules/creative/social-posts/infrastructure/schema";
import { identityMemberships } from "@/modules/identity/infrastructure/schema";
import { validateSocialBrandEvidence } from "../application/brand-consumer-snapshot";
import type {
  SocialBrandEvidence,
  SocialBrandRequest,
  SocialBrandScope,
} from "../application/brand-service";
import {
  brandSources,
  productFingerprint,
  ruleInstruction,
  socialFields,
} from "../application/social-attestations";
import {
  brandSocialDefaults,
  brandSocialAttestations as grants,
} from "./social-schema";

type Principal = { workspaceId: string; actorId: string };
function chosen(row: typeof brandSocialDefaults.$inferSelect): SocialSelection {
  return {
    platform: row.platform,
    subject: {
      brandId: row.profileId,
      productId: row.productId,
      speakerId: row.speakerId,
    },
  };
}
export async function defaultSelection(
  tx: AppTx,
  { workspaceId }: { workspaceId: string },
): Promise<SocialSelection | null> {
  const [row] = await tx
    .select()
    .from(brandSocialDefaults)
    .where(eq(brandSocialDefaults.workspaceId, workspaceId));
  return row ? chosen(row) : null;
}

async function evidence(
  tx: AppTx,
  { actorId, workspaceId }: Principal,
  operationId: string | undefined,
  guard: boolean,
): Promise<SocialBrandEvidence | null> {
  const [membership] = await tx
    .select({ id: identityMemberships.id })
    .from(identityMemberships)
    .where(
      and(
        eq(identityMemberships.workspaceId, workspaceId),
        eq(identityMemberships.userId, actorId),
      ),
    );
  if (!membership) throw notFound();
  const { profile, rules, selection } = await brandSources(
    tx,
    workspaceId,
    guard ? "share" : "read",
  );
  if (!selection || selection.profileId !== profile.id) return null;
  const { platform, subject } = chosen(selection);
  const { mandatoryRuleIds, rulePolicyVersion } = selection;
  if (hash({ rules, mandatoryRuleIds }) !== rulePolicyVersion) return null;
  const product = await productFingerprint(
    tx,
    workspaceId,
    profile.id,
    selection.productId,
  );
  const fields = socialFields(profile.fields);
  const records = await tx
    .select()
    .from(grants)
    .where(
      and(
        eq(grants.workspaceId, workspaceId),
        eq(grants.permissionVersion, selection.version),
        isNull(grants.briefId),
      ),
    )
    .orderBy(grants.sourceId);
  if (records.length !== rules.length + 2) return null;
  const facts: SocialBrandEvidence["facts"] = [];
  const mandatory: SocialBrandEvidence["rules"] = [];
  for (const row of records) {
    if (
      row.platform !== platform ||
      row.profileId !== profile.id ||
      row.productId !== subject.productId ||
      row.speakerId !== subject.speakerId ||
      row.decidedBy !== selection.approvedBy ||
      row.status !== "confirmed"
    )
      return null;
    const assertion = row.assertion;
    const current = {
      id: row.sourceId,
      revision: row.revision,
      permissionVersion: String(row.permissionVersion),
      contentHash: row.sourceFingerprint,
    };
    const validFrom = row.validFrom?.toISOString() ?? null;
    const validUntil = row.validUntil?.toISOString() ?? null;
    if ("mandatory" in assertion) {
      const rule = rules.find((r) => r.id === row.sourceId);
      if (
        !rule ||
        row.kind !== "rule" ||
        hash(rule) !== row.sourceFingerprint ||
        assertion.mandatory !== mandatoryRuleIds.includes(rule.id)
      )
        return null;
      if (!assertion.mandatory) continue;
      if (
        assertion.externalText !== ruleInstruction(rule) ||
        assertion.enforcement !== "semantic" ||
        assertion.literal !== null ||
        row.processing !== "allowed" ||
        row.publicOutput !== "allowed"
      )
        return null;
      mandatory.push({
        workspaceId,
        current,
        rule: assertion,
        validFrom,
        validUntil,
        status: row.status,
        processing: row.processing,
        publicOutput: row.publicOutput,
      });
    } else {
      if (row.kind !== "identity" && row.kind !== "business_summary")
        return null;
      const field = fields[row.kind];
      if (
        row.sourceId !== row.kind ||
        hash({ field, product }) !== row.sourceFingerprint ||
        row.processing !== "allowed" ||
        row.publicOutput !== "allowed"
      )
        return null;
      const body = {
        kind: row.kind,
        subject,
        statement: field.value,
        qualifiers: assertion.qualifiers,
        confirmedBy: row.decidedBy,
        validFrom,
        validUntil,
      };
      current.contentHash = hash(body);
      if (
        canonical(assertion) !==
        canonical({
          ...body,
          ref: current,
          processing: "allowed",
          publicOutput: "allowed",
        })
      )
        return null;
      facts.push({
        workspaceId,
        current,
        fact: assertion,
        status: row.status,
        processing: row.processing,
        publicOutput: row.publicOutput,
      });
    }
  }
  if (mandatory.length !== mandatoryRuleIds.length) return null;
  let binding: SocialBrandEvidence["binding"] = null;
  const modes = selection.modes.filter(
    (m): m is SocialMode => m === "brand_only" || m === "rag",
  );
  if (operationId) {
    const b = socialOperationBindings;
    const [op] = await tx
      .select()
      .from(b)
      .where(
        and(
          eq(b.workspaceId, workspaceId),
          eq(b.actorId, actorId),
          eq(b.operationId, operationId),
        ),
      );
    if (
      !op ||
      op.membershipId !== membership.id ||
      op.platform !== platform ||
      canonical(op.subject) !== canonical(subject) ||
      !modes.includes(op.mode)
    )
      return null;
    binding = {
      operationId: op.operationId,
      purpose: op.purpose,
      inputHash: op.inputHash,
      contextId: op.contextId,
      use: op.use,
      target: op.target,
    };
  }
  return {
    workspaceId,
    actorId,
    platform,
    subject,
    modes,
    rulePolicyVersion,
    facts,
    rules: mandatory,
    binding,
  };
}

export function readBrand(
  tx: AppTx,
  scope: SocialBrandScope,
  request: SocialBrandRequest | null,
) {
  return evidence(
    tx,
    { workspaceId: scope.workspaceId, actorId: scope.actor.userId },
    request?.operationId,
    request !== null,
  );
}

// The caller already holds Identity's user or service guard in this AppTx.
export async function loadSocialBrand(
  tx: AppTx,
  principal: Principal,
  selection: SocialSelection,
  mode: SocialMode,
  operationId?: string,
) {
  const data = await evidence(tx, principal, operationId, true);
  if (
    !data ||
    data.platform !== selection.platform ||
    canonical(data.subject) !== canonical(selection.subject) ||
    !data.modes.includes(mode)
  )
    throw new SocialPostError("SOURCE_QUARANTINED");
  return validateSocialBrandEvidence(
    data,
    { ...principal, brandId: selection.subject.brandId },
    data.binding,
    Date.now(),
  ).export;
}
