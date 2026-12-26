import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { conflict, IdentityError, notFound } from "@/lib/api/errors";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import { hash } from "@/modules/creative/social-posts/domain/context";
import type { SocialScope } from "@/modules/creative/social-posts/domain/contracts";
import { socialIdentity } from "@/modules/identity/application/social-access";
import { workspaceId as workspaceKey } from "@/modules/identity/domain/ids";
import { knowledgeFieldSchema } from "../domain/model";
import {
  brandProducts,
  brandProfiles,
  brandRules,
} from "../infrastructure/schema";
import {
  brandSocialAttestations,
  brandSocialDefaults,
} from "../infrastructure/social-schema";

registerAuditActions("brand", {
  "social.decided": {
    targetType: "brand_profile",
    metadata: {
      version: { kind: "integer", min: 1, max: 2147483647 },
      revoked: { kind: "boolean" },
    },
  },
});

const purpose = z.enum(["allowed", "denied"]);
const factDecision = z
  .strictObject({
    processing: purpose,
    publicOutput: purpose,
    qualifiers: z.array(z.string().trim().min(1).max(2000)).max(30),
    validFrom: z.iso
      .datetime()
      .transform((v) => new Date(v).toISOString())
      .nullable(),
    validUntil: z.iso
      .datetime()
      .transform((v) => new Date(v).toISOString())
      .nullable(),
  })
  .refine(
    (v) =>
      !v.validFrom ||
      !v.validUntil ||
      Date.parse(v.validFrom) < Date.parse(v.validUntil),
  );
const expectedVersion = z.number().int().min(0).max(2147483646);
export const socialDecision = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("revoke"), expectedVersion }),
  z.strictObject({
    action: z.literal("confirm"),
    expectedVersion,
    expectedRevision: z.number().int().nonnegative(),
    platform: z.enum(["x", "linkedin"]),
    productId: z.uuid().nullable(),
    speakerId: z.string().trim().min(1).max(200).nullable(),
    modes: z
      .array(z.enum(["brand_only", "rag"]))
      .min(1)
      .max(2)
      .refine((m) => new Set(m).size === m.length),
    identity: factDecision,
    business_summary: factDecision,
    rules: z
      .array(
        z.strictObject({
          id: z.uuid(),
          mandatory: z.boolean(),
          processing: purpose,
          publicOutput: purpose,
        }),
      )
      .max(100),
  }),
]);

export async function brandSources(
  tx: AppTx,
  workspaceId: string,
  guard: "read" | "share" | "update",
) {
  const query = tx
    .select()
    .from(brandProfiles)
    .where(eq(brandProfiles.workspaceId, workspaceId));
  const [profile] = await (guard === "read" ? query : query.for(guard));
  if (!profile) throw notFound();
  const rules = await tx
    .select({ id: brandRules.id, kind: brandRules.kind, text: brandRules.text })
    .from(brandRules)
    .where(
      and(
        eq(brandRules.workspaceId, workspaceId),
        eq(brandRules.profileId, profile.id),
      ),
    )
    .orderBy(brandRules.id);
  const [selection] = await tx
    .select()
    .from(brandSocialDefaults)
    .where(eq(brandSocialDefaults.workspaceId, workspaceId));
  return { profile, rules, selection };
}

export async function productFingerprint(
  tx: AppTx,
  workspaceId: string,
  profileId: string,
  productId: string | null,
) {
  if (!productId) return null;
  const [product] = await tx
    .select()
    .from(brandProducts)
    .where(
      and(
        eq(brandProducts.workspaceId, workspaceId),
        eq(brandProducts.profileId, profileId),
        eq(brandProducts.id, productId),
        isNull(brandProducts.archivedAt),
      ),
    );
  if (!product) throw notFound();
  return hash({ id: product.id, revision: product.revision });
}

export function ruleInstruction(rule: { kind: string; text: string }) {
  return (rule.kind === "do" ? "Do: " : "Do not: ") + rule.text;
}

export function socialFields(fields: unknown) {
  const parsed = z
    .object({ name: knowledgeFieldSchema, whatYouDo: knowledgeFieldSchema })
    .safeParse(fields);
  if (
    !parsed.success ||
    !parsed.data.name.value.trim() ||
    !parsed.data.whatYouDo.value.trim()
  )
    throw conflict("Save a name and business summary before confirming.");
  return {
    identity: parsed.data.name,
    business_summary: parsed.data.whatYouDo,
  };
}

export async function reviewSocialAttestations(tx: AppTx, scope: SocialScope) {
  await socialIdentity.authorize(tx, scope, "manage_grants");
  const { profile, selection } = await brandSources(
    tx,
    scope.workspaceId,
    "read",
  );
  return {
    version: selection?.version ?? 0,
    revision: profile.revision,
    brandId: profile.id,
    platform: selection?.platform ?? null,
  };
}

export async function decideSocialAttestations(
  tx: AppTx,
  scope: SocialScope,
  raw: unknown,
) {
  const parsed = socialDecision.safeParse(raw);
  if (!parsed.success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Review both purposes and the current Brand rules.",
    );
  const input = parsed.data;
  const { workspaceId, actor } = await socialIdentity.authorize(
    tx,
    scope,
    "manage_grants",
  );
  const { profile, rules, selection } = await brandSources(
    tx,
    workspaceId,
    "update",
  );
  if ((selection?.version ?? 0) !== input.expectedVersion)
    throw conflict("Brand decisions changed. Reload the review.");
  const version = input.expectedVersion + 1;
  const grants = brandSocialAttestations;
  const revoked = input.action === "revoke";
  if (revoked) {
    if (!selection) throw notFound();
    const previous = await tx
      .select()
      .from(grants)
      .where(
        and(
          eq(grants.workspaceId, workspaceId),
          eq(grants.permissionVersion, selection.version),
          isNull(grants.briefId),
        ),
      );
    if (!previous.length) throw notFound();
    await tx.insert(grants).values(
      previous.map((row) => ({
        ...row,
        permissionVersion: version,
        decidedBy: actor.userId,
        decidedAt: new Date(),
        status: "revoked",
        processing: "revoked",
        publicOutput: "revoked",
      })),
    );
    await tx
      .update(brandSocialDefaults)
      .set({ version, approvedBy: actor.userId, updatedAt: new Date() })
      .where(eq(brandSocialDefaults.workspaceId, workspaceId));
  } else {
    const decisions = new Map(input.rules.map((r) => [r.id, r]));
    if (
      input.expectedRevision !== profile.revision ||
      decisions.size !== input.rules.length ||
      decisions.size !== rules.length ||
      rules.some((rule) => !decisions.has(rule.id))
    )
      throw conflict("Brand profile or rules changed. Reload the review.");
    const { productId, speakerId, platform, modes } = input;
    const subject = { brandId: profile.id, productId, speakerId };
    const product = await productFingerprint(
      tx,
      workspaceId,
      profile.id,
      productId,
    );
    const fields = socialFields(profile.fields);
    const base = {
      workspaceId,
      profileId: profile.id,
      productId,
      speakerId,
      platform,
      decidedBy: actor.userId,
      permissionVersion: version,
      revision: String(version),
      status: "confirmed",
    };
    const assertions: (typeof grants.$inferInsert)[] = [];
    for (const kind of ["identity", "business_summary"] as const) {
      const { processing, publicOutput, qualifiers, validFrom, validUntil } =
        input[kind];
      const field = fields[kind];
      const sourceFingerprint = hash({ field, product });
      const body = {
        kind,
        subject,
        statement: field.value,
        qualifiers,
        validFrom,
        validUntil,
        confirmedBy: actor.userId,
      };
      assertions.push({
        ...base,
        kind,
        processing,
        publicOutput,
        sourceId: kind,
        sourceFingerprint,
        validFrom: validFrom ? new Date(validFrom) : null,
        validUntil: validUntil ? new Date(validUntil) : null,
        assertion: {
          ...body,
          processing: "allowed",
          publicOutput: "allowed",
          ref: {
            id: kind,
            revision: base.revision,
            permissionVersion: String(version),
            contentHash: hash(body),
          },
        },
      });
    }
    const mandatoryRuleIds: string[] = [];
    for (const rule of rules) {
      const decision = decisions.get(rule.id);
      if (!decision) throw conflict("Brand rule was omitted.");
      const { mandatory, processing, publicOutput } = decision;
      if (mandatory) mandatoryRuleIds.push(rule.id);
      const sourceFingerprint = hash(rule);
      assertions.push({
        ...base,
        kind: "rule",
        processing,
        publicOutput,
        sourceId: rule.id,
        sourceFingerprint,
        assertion: {
          ref: {
            id: rule.id,
            revision: base.revision,
            permissionVersion: String(version),
            contentHash: sourceFingerprint,
          },
          mandatory,
          enforcement: "semantic",
          literal: null,
          externalText: processing === "allowed" ? ruleInstruction(rule) : null,
        },
      });
    }
    await tx.insert(grants).values(assertions);
    const decision = {
      workspaceId,
      profileId: profile.id,
      platform,
      productId,
      speakerId,
      modes,
      mandatoryRuleIds,
      rulePolicyVersion: hash({ rules, mandatoryRuleIds }),
      approvedBy: actor.userId,
      version,
    };
    await tx
      .insert(brandSocialDefaults)
      .values(decision)
      .onConflictDoUpdate({
        target: brandSocialDefaults.workspaceId,
        set: { ...decision, updatedAt: new Date() },
      });
  }
  await appendAudit(tx, {
    workspaceId: workspaceKey(workspaceId),
    actorKind: "user",
    actorUserId: actor.userId,
    action: "brand.social.decided",
    targetType: "brand_profile",
    targetId: profile.id,
    metadata: { version, revoked },
  });
  return { version, revoked };
}
