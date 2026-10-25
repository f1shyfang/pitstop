import { guardMutation } from "@/lib/api/route";
import { appendAudit, registerAuditActions } from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import type { IntelligenceRuntime } from "../presentation/handlers";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import { researchProviderConfigRevision } from "./provider-config";

const auditGlobal = globalThis as typeof globalThis & {
  __intelligenceAuditActionsRegistered?: boolean;
};
if (!auditGlobal.__intelligenceAuditActionsRegistered) {
  registerAuditActions("intelligence", {
    "competitor.created": {
      targetType: "competitor",
      metadata: { outcome: { kind: "enum", values: ["created"] } },
    },
    "competitor.updated": {
      targetType: "competitor",
      metadata: { outcome: { kind: "enum", values: ["updated"] } },
    },
    "competitor.archived": {
      targetType: "competitor",
      metadata: { outcome: { kind: "enum", values: ["archived"] } },
    },
    "audience.replaced": {
      targetType: "audience_set",
      metadata: { outcome: { kind: "enum", values: ["replaced"] } },
    },
    "evidence.created": {
      targetType: "evidence",
      metadata: { outcome: { kind: "enum", values: ["created"] } },
    },
    "evidence.corrected": {
      targetType: "evidence",
      metadata: { outcome: { kind: "enum", values: ["corrected"] } },
    },
    "evidence.redacted": {
      targetType: "evidence",
      metadata: { outcome: { kind: "enum", values: ["redacted"] } },
    },
    "insight.created": {
      targetType: "insight",
      metadata: { outcome: { kind: "enum", values: ["created"] } },
    },
    "insight.edited": {
      targetType: "insight",
      metadata: { outcome: { kind: "enum", values: ["edited"] } },
    },
    "insight.accepted": {
      targetType: "insight",
      metadata: { outcome: { kind: "enum", values: ["accepted"] } },
    },
    "insight.archived": {
      targetType: "insight",
      metadata: { outcome: { kind: "enum", values: ["archived"] } },
    },
    "research.queued": {
      targetType: "research_job",
      metadata: { outcome: { kind: "enum", values: ["queued"] } },
    },
    "research.cancelled": {
      targetType: "research_job",
      metadata: { outcome: { kind: "enum", values: ["cancelled"] } },
    },
    "research.succeeded": {
      targetType: "research_job",
      metadata: { outcome: { kind: "enum", values: ["succeeded"] } },
    },
    "research.partial": {
      targetType: "research_job",
      metadata: { outcome: { kind: "enum", values: ["partial"] } },
    },
    "research.failed": {
      targetType: "research_job",
      metadata: { outcome: { kind: "enum", values: ["failed"] } },
    },
    "research.invalidation_delivered": {
      targetType: "invalidation_event",
      metadata: { outcome: { kind: "enum", values: ["delivered"] } },
    },
  });
  auditGlobal.__intelligenceAuditActionsRegistered = true;
}

/** Production composition uses Identity's verified actor, workspace fence, and transaction. */
export function getIntelligenceRuntime(): IntelligenceRuntime | null {
  const repository = new IntelligenceRepository(async (workspaceId, run) => {
    const actor = await requireActor();
    return withWorkspaceMutation(actor, workspaceId, "owner", (tx) =>
      run(tx as unknown as AppTxExecutor),
    );
  });
  return {
    async requireActor() {
      return requireActor();
    },
    async withWorkspace(actor, workspaceId, required, run) {
      return withWorkspaceMutation(
        actor as Awaited<ReturnType<typeof requireActor>>,
        workspaceId,
        required,
        (tx, context) =>
          run(
            {
              workspaceId: context.workspaceId,
              userId: actor.userId,
              role: context.role,
            },
            tx as unknown as AppTxExecutor,
          ),
      );
    },
    guardMutation,
    repository,
    researchConfigRevision: researchProviderConfigRevision,
    idempotencySecret: process.env.INTELLIGENCE_IDEMPOTENCY_HMAC_KEY,
    config: {
      metaReady: Boolean(
        process.env.META_AD_LIBRARY_ACCESS_TOKEN &&
          process.env.META_AD_LIBRARY_API_VERSION &&
          process.env.META_AD_LIBRARY_COUNTRIES &&
          process.env.META_AD_LIBRARY_RIGHTS_CONFIRMED === "true",
      ),
      tavilyReady: Boolean(process.env.TAVILY_API_KEY),
      analysisReady: false,
      workerReady: Boolean(
        process.env.INTELLIGENCE_RUNNER_ENABLED === "true" &&
          process.env.INTERNAL_JOB_TOKEN &&
          process.env.INTERNAL_JOB_SCOPES?.split(",")
            .map((scope) => scope.trim())
            .includes("intelligence.jobs.run"),
      ),
      billingReady: false,
      privacyReady: false,
      maxCompetitors: 10,
    },
    queueJob: (tx, input) => repository.queueResearchJob(tx, input),
    appendAudit: async (
      tx: AppTxExecutor,
      event: {
        workspaceId: string;
        actorUserId: string;
        action: string;
        targetType: string;
        targetId: string;
        outcome: string;
      },
    ) =>
      appendAudit(tx as AppTx, {
        workspaceId: event.workspaceId as never,
        actorUserId: event.actorUserId as never,
        actorKind: "user",
        action: `intelligence.${event.action}`,
        targetType: event.targetType,
        targetId: event.targetId,
        metadata: { outcome: event.outcome },
      }),
  };
}
