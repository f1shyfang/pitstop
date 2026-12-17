import { IdentityError } from "@/lib/api/errors";
import { advertisingCampaignPublicView } from "../application/campaign-public-view";
import {
  childCreateAdInputSchema as adInput,
  childCreateAdSetInputSchema as adSetInput,
  childCreateAdBodySchema,
  childCreateAdSetBodySchema,
  childCreateRequestKeySchema,
  stableChildCreateJson,
  validateChildCreateRevision,
} from "../application/child-create-contract";
import {
  createChildOnce,
  readChildCreation,
} from "../infrastructure/child-create";
import { readAdvertisingCampaignCapacityActionInTransaction } from "../infrastructure/pilot-campaign-actions";
import "server-only";
import { z } from "zod";
import { guardMutation, identityRoute } from "@/lib/api/route";
import { readJson } from "@/lib/api/validation";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import { recordAdvertisingAudit } from "../application/audit";
import {
  advertisingHttpError,
  pathId,
  workspaceIdFrom,
} from "../application/http";
import {
  archiveAd,
  archiveAdSet,
  archiveCampaign,
  createAd,
  createAdSet,
  createCampaign,
  getCampaign,
  listCampaigns,
  updateAd,
  updateAdSet,
  updateCampaign,
} from "../infrastructure/repository";

const nullableText = z.string().trim().nullable().optional();
const optionalInstant = nullableText.refine(
  (value) =>
    value === undefined ||
    value === null ||
    (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    ) &&
      Number.isFinite(Date.parse(value))),
  "Use an ISO timestamp with Z or an explicit UTC offset.",
);
const campaignInput = z
  .object({
    name: z.string().trim().min(1).max(120),
    objective: z.string().trim().max(80).nullable().optional(),
    accountId: z.string().uuid().nullable().optional(),
    budgetMode: z.enum(["daily", "lifetime"]).nullable().optional(),
    amount: z
      .string()
      .regex(/^(0|[1-9]\d*)(?:\.\d+)?$/)
      .nullable()
      .optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .nullable()
      .optional(),
    startsAt: optionalInstant,
    endsAt: optionalInstant,
    timezone: z.string().trim().max(128).nullable().optional(),
  })
  .strict();
const campaignUpdateInput = campaignInput
  .partial()
  .extend({ acknowledgeBudgetClear: z.boolean().optional() })
  .strict();

const adSetUpdateInput = adSetInput.required();

const adUpdateInput = adInput.required();

function dto<T extends Record<string, unknown>>(row: T): T {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [
      key,
      typeof value === "bigint"
        ? value.toString()
        : value instanceof Date
          ? value.toISOString()
          : value,
    ]),
  ) as T;
}

export const getCampaigns = identityRoute(async (request) => {
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  return withWorkspaceMutation(
    actor,
    workspaceId,
    "member",
    async (tx, ctx) => {
      const rows = await listCampaigns(tx, ctx.workspaceId);
      return rows.map((row) =>
        advertisingCampaignPublicView(
          row as unknown as Record<string, unknown>,
        ),
      );
    },
  );
});

export const postCampaign = identityRoute(async (request) => {
  guardMutation(request);
  const input = await readJson(request, campaignInput);
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx, ctx) => {
    try {
      const row = await createCampaign(tx, ctx.workspaceId, input);
      await recordAdvertisingAudit(tx, {
        actor,
        workspaceId: ctx.workspaceId,
        action: "campaign.created",
        targetType: "campaign",
        targetId: row.id,
        metadata: { unattached: row.accountId === null },
      });
      return advertisingCampaignPublicView(
        row as unknown as Record<string, unknown>,
      );
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});

export const getCampaignRoute = identityRoute(async (request) => {
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  return withWorkspaceMutation(
    actor,
    workspaceId,
    "member",
    async (tx, ctx) => {
      try {
        const row = await getCampaign(tx, ctx.workspaceId, campaignId);
        return {
          ...advertisingCampaignPublicView(
            row as unknown as Record<string, unknown>,
          ),
          capacityLifecycle:
            await readAdvertisingCampaignCapacityActionInTransaction(
              tx,
              ctx,
              campaignId,
            ),
          adSets: row.adSets.map((set) => ({
            ...dto(set as unknown as Record<string, unknown>),
            ads: set.ads.map((ad) =>
              dto(ad as unknown as Record<string, unknown>),
            ),
          })),
        };
      } catch (error) {
        return advertisingHttpError(error);
      }
    },
  );
});

export const putCampaign = identityRoute(async (request) => {
  guardMutation(request);
  const body = z
    .object({
      expectedRevision: z.number().int().positive(),
      campaign: campaignUpdateInput,
    })
    .strict();
  const input = await readJson(request, body);
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx, ctx) => {
    try {
      const row = await updateCampaign(
        tx,
        ctx.workspaceId,
        campaignId,
        input.expectedRevision,
        input.campaign,
      );
      await recordAdvertisingAudit(tx, {
        actor,
        workspaceId: ctx.workspaceId,
        action: "campaign.updated",
        targetType: "campaign",
        targetId: row.id,
        metadata: {
          fields: ["account", "budget", "name", "objective", "schedule"],
        },
      });
      return advertisingCampaignPublicView(
        row as unknown as Record<string, unknown>,
      );
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});

export const deleteCampaign = identityRoute(async (request) => {
  guardMutation(request);
  const input = await readJson(
    request,
    z.object({ expectedRevision: z.number().int().positive() }).strict(),
  );
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx, ctx) => {
    try {
      const row = await archiveCampaign(
        tx,
        ctx.workspaceId,
        campaignId,
        input.expectedRevision,
      );
      await recordAdvertisingAudit(tx, {
        actor,
        workspaceId: ctx.workspaceId,
        action: "campaign.archived",
        targetType: "campaign",
        targetId: row.id,
        metadata: {},
      });
      return advertisingCampaignPublicView(
        row as unknown as Record<string, unknown>,
      );
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});

export const postAdSet = identityRoute(async (request) => {
  guardMutation(request);
  const body = await readJson(request, childCreateAdSetBodySchema);
  const requestKey = childCreationKey(request);
  if (requestKey) validateKeyedChildBody(body);
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx, ctx) => {
    try {
      if (requestKey)
        return dto(
          await createChildOnce(
            tx,
            ctx,
            {
              operation: "adset.create",
              requestKey,
              campaignId,
              adSetId: null,
            },
            body,
          ),
        );
      const row = await createAdSet(
        tx,
        ctx.workspaceId,
        campaignId,
        body.expectedRevision,
        body.adSet,
      );
      await recordAdvertisingAudit(tx, {
        actor,
        workspaceId: ctx.workspaceId,
        action: "adset.created",
        targetType: "ad_set",
        targetId: row.id,
        metadata: {},
      });
      return dto(row as unknown as Record<string, unknown>);
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});

export const putAdSet = identityRoute(async (request) => {
  guardMutation(request);
  const body = await readJson(
    request,
    z
      .object({
        expectedRevision: z.number().int().positive(),
        adSet: adSetUpdateInput,
      })
      .strict(),
  );
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  const adSetId = pathId(request, "ad-sets");
  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx, ctx) => {
    try {
      const row = await updateAdSet(
        tx,
        ctx.workspaceId,
        campaignId,
        body.expectedRevision,
        adSetId,
        body.adSet,
      );
      await recordAdvertisingAudit(tx, {
        actor,
        workspaceId: ctx.workspaceId,
        action: "adset.updated",
        targetType: "ad_set",
        targetId: row.id,
        metadata: {},
      });
      return dto(row as unknown as Record<string, unknown>);
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});

export const deleteAdSet = identityRoute(async (request) => {
  guardMutation(request);
  const input = await readJson(
    request,
    z.object({ expectedRevision: z.number().int().positive() }).strict(),
  );
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  const adSetId = pathId(request, "ad-sets");
  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx, ctx) => {
    try {
      const row = await archiveAdSet(
        tx,
        ctx.workspaceId,
        campaignId,
        adSetId,
        input.expectedRevision,
      );
      await recordAdvertisingAudit(tx, {
        actor,
        workspaceId: ctx.workspaceId,
        action: "adset.archived",
        targetType: "ad_set",
        targetId: row.id,
        metadata: {},
      });
      return dto(row as unknown as Record<string, unknown>);
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});

export const postAd = identityRoute(async (request) => {
  guardMutation(request);
  const body = await readJson(request, childCreateAdBodySchema);
  const requestKey = childCreationKey(request);
  if (requestKey) validateKeyedChildBody(body);
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  const adSetId = pathId(request, "ad-sets");
  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx, ctx) => {
    try {
      if (requestKey)
        return dto(
          await createChildOnce(
            tx,
            ctx,
            { operation: "ad.create", requestKey, campaignId, adSetId },
            body,
          ),
        );
      const row = await createAd(
        tx,
        ctx.workspaceId,
        campaignId,
        adSetId,
        body.expectedRevision,
        body.ad,
      );
      await recordAdvertisingAudit(tx, {
        actor,
        workspaceId: ctx.workspaceId,
        action: "ad.created",
        targetType: "ad",
        targetId: row.id,
        metadata: {},
      });
      return dto(row as unknown as Record<string, unknown>);
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});

export const putAd = identityRoute(async (request) => {
  guardMutation(request);
  const body = await readJson(
    request,
    z
      .object({
        expectedRevision: z.number().int().positive(),
        ad: adUpdateInput,
      })
      .strict(),
  );
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  const adSetId = pathId(request, "ad-sets");
  const adId = pathId(request, "ads");
  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx, ctx) => {
    try {
      const row = await updateAd(
        tx,
        ctx.workspaceId,
        campaignId,
        adSetId,
        adId,
        body.expectedRevision,
        body.ad,
      );
      await recordAdvertisingAudit(tx, {
        actor,
        workspaceId: ctx.workspaceId,
        action: "ad.updated",
        targetType: "ad",
        targetId: row.id,
        metadata: {},
      });
      return dto(row as unknown as Record<string, unknown>);
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});

export const deleteAd = identityRoute(async (request) => {
  guardMutation(request);
  const input = await readJson(
    request,
    z.object({ expectedRevision: z.number().int().positive() }).strict(),
  );
  const actor = await requireActor();
  const workspaceId = workspaceIdFrom(request);
  const campaignId = pathId(request, "campaigns");
  const adSetId = pathId(request, "ad-sets");
  const adId = pathId(request, "ads");
  return withWorkspaceMutation(actor, workspaceId, "owner", async (tx, ctx) => {
    try {
      const row = await archiveAd(
        tx,
        ctx.workspaceId,
        campaignId,
        adSetId,
        adId,
        input.expectedRevision,
      );
      await recordAdvertisingAudit(tx, {
        actor,
        workspaceId: ctx.workspaceId,
        action: "ad.archived",
        targetType: "ad",
        targetId: row.id,
        metadata: {},
      });
      return dto(row as unknown as Record<string, unknown>);
    } catch (error) {
      return advertisingHttpError(error);
    }
  });
});

function childCreationKey(request: Request, required = false) {
  const key = request.headers.get("Idempotency-Key");
  if (key === null && !required) return null;
  const parsed = childCreateRequestKeySchema.safeParse(key);
  if (!parsed.success)
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Use a valid Idempotency-Key for this creation request.",
    );
  return parsed.data;
}
function validateKeyedChildBody(body: { expectedRevision: number }) {
  try {
    validateChildCreateRevision(body.expectedRevision);
    stableChildCreateJson(body);
  } catch {
    throw new IdentityError(
      "VALIDATION_ERROR",
      "Use a supported JSON creation command and revision.",
    );
  }
}
function childReceiptRead(operation: "adset.create" | "ad.create") {
  return identityRoute(async (request) => {
    if (new URL(request.url).searchParams.size || request.body !== null)
      throw new IdentityError(
        "VALIDATION_ERROR",
        "Use only the Idempotency-Key header to read a creation receipt.",
      );
    const requestKey = childCreationKey(request, true);
    if (requestKey === null)
      throw new IdentityError(
        "VALIDATION_ERROR",
        "A creation key is required.",
      );
    const actor = await requireActor();
    const workspaceId = workspaceIdFrom(request);
    const campaignId = pathId(request, "campaigns");
    const adSetId =
      operation === "ad.create" ? pathId(request, "ad-sets") : null;
    return withWorkspaceMutation(actor, workspaceId, "owner", (tx, ctx) =>
      readChildCreation(tx, ctx, {
        operation,
        requestKey,
        campaignId,
        adSetId,
      }),
    );
  });
}
export const getAdSetCreation = childReceiptRead("adset.create");
export const getAdCreation = childReceiptRead("ad.create");
