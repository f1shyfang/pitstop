import "server-only";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import type { AppTx } from "@/lib/db";
import type { UserId, WorkspaceId } from "@/modules/identity/domain/ids";

const registrationKey = Symbol.for("slowlane.brand.audit-actions.registered");
type AuditGlobal = typeof globalThis & {
  [registrationKey]?: WeakSet<typeof registerAuditActions>;
};

const actions = {
  "profile.updated": { targetType: "brand_profile", metadata: {} },
  "rule.added": { targetType: "brand_profile", metadata: {} },
  "rule.removed": { targetType: "brand_profile", metadata: {} },
  "promotion.updated": { targetType: "brand_profile", metadata: {} },
  "promotion.cleared": { targetType: "brand_profile", metadata: {} },
  "pronunciation.updated": { targetType: "brand_profile", metadata: {} },
  "pronunciation.confirmed": { targetType: "brand_profile", metadata: {} },
  "product.created": { targetType: "brand_profile", metadata: {} },
  "product.archived": { targetType: "brand_profile", metadata: {} },
  "refresh.queued": { targetType: "brand_profile", metadata: {} },
  "refresh.applied": { targetType: "brand_profile", metadata: {} },
  "refresh.dismissed": { targetType: "brand_profile", metadata: {} },
  "media.updated": { targetType: "brand_profile", metadata: {} },
  "refresh.job_updated": { targetType: "brand_profile", metadata: {} },
  "refresh.admission_cleanup": {
    targetType: "brand_profile",
    metadata: {
      reason: {
        kind: "enum",
        values: ["authorization_lost", "queue_expired"],
      },
    },
  },
} as const;

export type BrandAuditAction = keyof typeof actions;

function registerActionsOnce(registerer: typeof registerAuditActions): void {
  const state = globalThis as AuditGlobal;
  const registered =
    state[registrationKey] ?? new WeakSet<typeof registerAuditActions>();
  if (registered.has(registerer)) return;
  registerer("brand", actions);
  registered.add(registerer);
  state[registrationKey] = registered;
}

export function registerBrandAuditActions(): void {
  registerActionsOnce(registerAuditActions);
}

/** Test seam for simulating a freshly loaded shared audit registry. */
export function registerBrandAuditActionsForTests(
  registerer: typeof registerAuditActions,
): void {
  registerActionsOnce(registerer);
}

export function appendBrandUserAudit(
  tx: AppTx,
  input: {
    workspaceId: string;
    actorId: string;
    action: BrandAuditAction;
    metadata?: Record<string, unknown>;
  },
): Promise<void> {
  return appendAudit(tx, {
    workspaceId: input.workspaceId as WorkspaceId,
    actorUserId: input.actorId as UserId,
    actorKind: "user",
    action: `brand.${input.action}`,
    targetType: "brand_profile",
    targetId: input.workspaceId,
    metadata: input.metadata ?? {},
  });
}

export function appendBrandSystemAudit(
  tx: AppTx,
  input: { workspaceId: string; action: "refresh.job_updated" },
): Promise<void> {
  return appendAudit(tx, {
    workspaceId: input.workspaceId as WorkspaceId,
    actorUserId: null,
    actorKind: "system",
    action: `brand.${input.action}`,
    targetType: "brand_profile",
    targetId: input.workspaceId,
    metadata: {},
  });
}

export function brandAuditAction(request: Request): BrandAuditAction | null {
  const path = new URL(request.url).pathname.split("/").filter(Boolean);
  const route = path.slice(3).join("/"); // /api/brand/:workspaceId/<domain route>
  const method = request.method.toUpperCase();
  if (route === "profile" && method === "PATCH") return "profile.updated";
  if (route === "rules" && method === "POST") return "rule.added";
  if (/^rules\/[^/]+$/u.test(route) && method === "DELETE")
    return "rule.removed";
  if (route === "promotion" && method === "PUT") return "promotion.updated";
  if (route === "promotion" && method === "DELETE") return "promotion.cleared";
  if (route === "pronunciation" && method === "PUT")
    return "pronunciation.updated";
  if (route === "pronunciation" && method === "POST")
    return "pronunciation.confirmed";
  if (route === "products" && method === "POST") return "product.created";
  if (/^products\/[^/]+$/u.test(route) && method === "DELETE")
    return "product.archived";
  if (
    /^products\/[^/]+\/demo$/u.test(route) &&
    ["PUT", "DELETE"].includes(method)
  )
    return "media.updated";
  if (route === "refresh" && method === "POST") return "refresh.queued";
  if (/^refresh\/[^/]+$/u.test(route) && method === "POST")
    return "refresh.applied";
  if (/^refresh\/[^/]+$/u.test(route) && method === "DELETE")
    return "refresh.dismissed";
  if (route === "media" && method === "POST") return "media.updated";
  if (route === "media/order" && method === "PUT") return "media.updated";
  if (/^media\/[^/]+$/u.test(route) && ["PATCH", "DELETE"].includes(method))
    return "media.updated";
  return null;
}
