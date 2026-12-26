import "server-only";
import { z } from "zod";
import { IdentityError } from "@/lib/api/errors";
import { requireActor } from "@/lib/auth/actor";
import { type AppTx, getDb } from "@/lib/db";
import type {
  SocialBilling,
  SocialBillingDependencies,
} from "@/modules/billing/application/consumer-contracts";
import type {
  createSocialBrand,
  SocialBrand,
} from "@/modules/brand/application/brand-service";
import { resolveDatasetBindingInTransaction } from "@/modules/identity/application/dataset-bindings";
import type { ContextInput, SocialScope } from "../domain/contracts";
import type {
  createSocialTextRunner,
  SocialTextRunner,
} from "../domain/operations";
import type { createSocialTextModel } from "../infrastructure/ai";

// Server startup supplies owner readers and model policy, never a readiness flag.
// Share the binding across Next's server bundles, but never cache workspace results.
type Services = {
  readBrand: Parameters<typeof createSocialBrand>[0];
  model: Parameters<typeof createSocialTextModel>[0];
  authorize: Parameters<typeof createSocialTextRunner>[0]["authorize"];
  resolveEvidence: SocialBillingDependencies["resolveEvidence"];
};
const serviceKey = Symbol.for("slowlane.social.generation.services");
export function installSocialGenerationServices(services: Services) {
  Object.defineProperty(globalThis, serviceKey, {
    value: Object.freeze({ ...services }),
  });
}
export function socialGenerationServices() {
  return (globalThis as typeof globalThis & { [serviceKey]?: Services })[
    serviceKey
  ];
}

const owners = [
  "brand_confirmed_purposes",
  "creative_text_runner",
  "billing_social_actions",
] as const;
type Probes = Partial<
  Pick<SocialBrand, "brand_confirmed_purposes"> &
    Pick<SocialTextRunner, "creative_text_runner"> &
    Pick<SocialBilling, "billing_social_actions">
> & { canRetrieve?: () => Promise<boolean> };

function json(status: number, body: unknown) {
  return Response.json(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
function unavailable(missing: readonly string[] = []) {
  return json(503, {
    available: false,
    code: "FOUNDATION_UNAVAILABLE",
    missing,
    modes: [],
  });
}

async function probe(tx: AppTx, scope: SocialScope, ports: Probes) {
  const missing: string[] = [];
  let modes: ContextInput["mode"][] = ["brand_only", "rag"];
  for (const owner of owners) {
    try {
      const supported = await ports[owner]?.(tx, scope);
      if (
        !Array.isArray(supported) ||
        !supported.some((mode) => mode === "brand_only" || mode === "rag")
      ) {
        missing.push(owner);
        continue;
      }
      modes = modes.filter((mode) => supported.includes(mode));
    } catch {
      return unavailable([...missing, owner]);
    }
  }
  if (missing.length || !modes.length) return unavailable(missing);
  if (modes.includes("rag") && (await ports.canRetrieve?.()) !== true)
    modes = modes.filter((mode) => mode !== "rag");
  return modes.length ? json(200, { available: true, modes }) : unavailable();
}

export function createSocialCapabilities(
  user: () => Promise<string | null>,
  bind: (tx: AppTx, scope: SocialScope, datasetWorkspaceId: string) => Probes,
) {
  return async (request: Request) => {
    try {
      const signedIn = await user();
      if (!signedIn)
        return json(401, {
          error: {
            code: "UNAUTHENTICATED",
            message: "Sign in to access creative capabilities.",
          },
        });
      const workspace = z
        .uuid()
        .safeParse(new URL(request.url).searchParams.get("workspaceId"));
      if (!workspace.success)
        return json(400, {
          error: {
            code: "VALIDATION_ERROR",
            message: "A workspace ID is required.",
          },
        });
      return await getDb().transaction(async (tx) => {
        const actor = await requireActor({ tx });
        if (actor.clerkUserId !== signedIn)
          throw new IdentityError("UNAUTHENTICATED", "Sign in to continue.");
        const binding = await resolveDatasetBindingInTransaction(
          tx,
          actor,
          workspace.data,
        );
        if (
          binding.actorId !== actor.userId ||
          binding.workspaceId !== workspace.data ||
          !binding.datasetWorkspaceId
        )
          return unavailable(["identity_workspace_bridge"]);
        const scope = { actor, workspaceId: binding.workspaceId };
        return probe(tx, scope, bind(tx, scope, binding.datasetWorkspaceId));
      });
    } catch (error) {
      if (error instanceof IdentityError)
        return json(error.status, {
          error: { code: error.code, message: error.message },
        });
      return unavailable();
    }
  };
}
