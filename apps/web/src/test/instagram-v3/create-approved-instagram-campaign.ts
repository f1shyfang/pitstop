/** EXTERNAL TEST SUPPORT ONLY. Uses mounted, unchanged Brand/Planning commands.
 * Caller binds controlled Clerk and the owned native DB through the existing
 * fixture, and calls this OUTSIDE an AppTx. Each real route owns its normal
 * authorization/transaction/audit/idempotency boundary. No SQL is seeded here.
 */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  PATCH as patchBrand,
  GET as readBrand,
} from "@/app/api/brand/[workspaceId]/profile/route";
import { type Actor, requireActor } from "@/lib/auth/actor";
import { resetBrandCompositionForTests } from "@/modules/brand/presentation/runtime";
import { planningIdentityHandler } from "@/modules/planning/infrastructure/identity-runtime";

const uuid = z.string().uuid();
const campaign = z.object({
  id: uuid,
  version: z.number().int().positive(),
  state: z.string(),
});
const accountPage = z.object({
  available: z.literal(true),
  items: z.array(
    z.object({
      id: uuid,
      connected: z.boolean(),
      usable: z.boolean(),
      version: z.string().min(1),
    }),
  ),
});

export async function createApprovedInstagramCampaign(input: {
  actor: Actor;
  workspaceId: string;
  accountId: string;
  accountSourceVersion: string;
}) {
  const workspaceId = uuid.parse(input.workspaceId),
    accountId = uuid.parse(input.accountId);
  const configuredOrigin = process.env.APP_ORIGIN;
  if (
    !configuredOrigin ||
    new URL(configuredOrigin).origin !== configuredOrigin
  )
    throw new Error("owned_fixture_origin_required");
  const origin: string = configuredOrigin;
  async function sameActor() {
    const actual = await requireActor();
    if (
      actual.userId !== input.actor.userId ||
      actual.clerkUserId !== input.actor.clerkUserId ||
      actual.sessionId !== input.actor.sessionId
    )
      throw new Error("fixture_actor_session_changed");
  }
  function request(path: string, method = "GET", body?: unknown) {
    const headers: Record<string, string> = {
      origin,
      "sec-fetch-site": "same-origin",
    };
    if (method !== "GET")
      Object.assign(headers, {
        "content-type": "application/json",
        "Idempotency-Key": randomUUID(),
      });
    return new Request(`${origin}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  }
  async function data(response: Response, step: string): Promise<unknown> {
    const value: unknown = await response.json();
    if (!response.ok) {
      const error = z
        .object({
          error: z
            .object({ code: z.string(), message: z.string().optional() })
            .passthrough(),
        })
        .safeParse(value);
      throw new Error(
        `actual_campaign_fixture_${step}_${response.status}_${error.success ? error.data.error.code + ":" + (error.data.error.message ?? "") : "invalid_response"}`,
      );
    }
    return z.object({ data: z.unknown() }).parse(value).data;
  }
  async function planning(path: string, method = "GET", body?: unknown) {
    await sameActor();
    const url = new URL(`/api/planning/${path}`, origin);
    url.searchParams.set("workspaceId", workspaceId);
    return data(
      await planningIdentityHandler(
        request(url.pathname + url.search, method, body),
      ),
      `planning_${path}`,
    );
  }
  await sameActor();
  // Clear only the documented test cache so a previous owned namespace cannot
  // leave a closed DB in the real production Brand composition.
  resetBrandCompositionForTests();
  const brandContext = { params: Promise.resolve({ workspaceId }) };
  const brand = z
    .object({ revision: z.number().int().nonnegative() })
    .parse(
      await data(
        await readBrand(
          request(`/api/brand/${workspaceId}/profile`),
          brandContext,
        ),
        "brand_read",
      ),
    );
  const label = `V3 native campaign ${randomUUID()}`;
  await data(
    await patchBrand(
      request(`/api/brand/${workspaceId}/profile`, "PATCH", {
        expectedRevision: brand.revision,
        patch: {
          name: label,
          sellingMode: "service",
          serviceDescription:
            "Controlled native integration fixture; no external discovery or provider effect.",
        },
      }),
      brandContext,
    ),
    "brand_patch",
  );
  const currentBrand = z
    .object({ revision: z.number().int().nonnegative() })
    .parse(
      await data(
        await readBrand(
          request(`/api/brand/${workspaceId}/profile`),
          brandContext,
        ),
        "brand_current",
      ),
    );
  const accounts = accountPage.parse(await planning("accounts?kind=organic"));
  const selected = accounts.items.find((item) => item.id === accountId);
  if (
    !selected?.connected ||
    !selected.usable ||
    selected.version !== input.accountSourceVersion
  )
    throw new Error("actual_current_instagram_account_unavailable");
  const audience = z
    .object({ id: uuid })
    .parse(await planning("audiences", "POST", { label }));
  const angleIds: string[] = [];
  for (let index = 0; index < 5; index++) {
    const angle = z.object({ id: uuid, provenance: z.literal("manual") }).parse(
      await planning("angles", "POST", {
        audienceId: audience.id,
        name: `${label} angle ${index + 1}`,
        description: `Distinct actual manually entered native angle ${index + 1}.`,
      }),
    );
    angleIds.push(angle.id);
  }
  const objectiveBefore = await planning("objective");
  const previousObjective = z
    .object({ version: z.number().int().positive() })
    .nullable()
    .parse(objectiveBefore);
  const objectiveText =
    "Verify a genuine current Instagram campaign through the unchanged Planning approval path.";
  await planning("objective", "PATCH", {
    text: objectiveText,
    expectedVersion: previousObjective?.version ?? null,
  });
  const created = campaign.parse(await planning("campaigns", "POST", {}));
  // Real Planning deliberately resets the step and clears angles when the
  // audience changes. Follow that same two-command transition as its wizard;
  // selecting an audience and that audience's angles in one patch is invalid.
  const withAudience = campaign.parse(
    await planning(`campaigns/${created.id}`, "PATCH", {
      expectedVersion: created.version,
      audienceId: audience.id,
      objectiveText,
      currentStep: 1,
    }),
  );
  const patched = campaign.parse(
    await planning(`campaigns/${created.id}`, "PATCH", {
      expectedVersion: withAudience.version,
      angleIds,
      accountRefs: [
        { kind: "organic", id: accountId, sourceVersion: selected.version },
      ],
      channel: "organic",
      format: "video",
      pace: "three_weekly",
      spokenCaptions: true,
      currentStep: 5,
    }),
  );
  const reviewed = z.object({ campaign, briefId: uuid }).parse(
    await planning(`campaigns/${created.id}/review`, "POST", {
      expectedVersion: patched.version,
      brandRef: {
        kind: "current",
        expectedKnowledgeRevision: currentBrand.revision,
      },
    }),
  );
  const approved = z
    .object({ campaign: campaign.extend({ state: z.literal("approved") }) })
    .parse(
      await planning(`campaigns/${created.id}/approve`, "POST", {
        expectedVersion: reviewed.campaign.version,
        briefId: reviewed.briefId,
      }),
    );
  await sameActor();
  return Object.freeze({
    campaignId: approved.campaign.id,
    campaignVersion: approved.campaign.version,
    campaignBriefId: reviewed.briefId,
    audienceId: audience.id,
    angleIds: Object.freeze(angleIds),
    accountSourceVersion: selected.version,
  });
}
