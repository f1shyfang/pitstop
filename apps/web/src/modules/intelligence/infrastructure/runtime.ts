import { guardMutation } from "@/lib/api/route";
import {
  appendAudit,
  appendAuditReturningId,
  registerAuditActions,
} from "@/lib/audit";
import { requireActor } from "@/lib/auth/actor";
import { withWorkspaceMutation } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { PilotPersistenceError } from "@/modules/billing/infrastructure/pilot-repository";
import { withIntelligencePilotOwnerCapacityInTransaction } from "@/modules/billing/infrastructure/pilot-runtime";
import { IntelligenceError } from "../domain/errors";
import type {
  IntelligencePilotOwnerWorkflowPorts,
  IntelligenceRuntime,
} from "../presentation/handlers";
import {
  type AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import { createIntelligenceErasurePort } from "./erasure-repository";
import { readIntelligencePilotCapacityEvidenceInTransaction } from "./pilot-capacity-evidence";
import {
  createPilotCompetitorRuntime,
  createPilotSourceRuntime,
} from "./pilot-research-composition";
import { researchProviderConfigRevision } from "./provider-config";

registerAuditActions("intelligence", {
  "opportunity.created": {
    targetType: "audience_opportunity",
    metadata: { outcome: { kind: "enum", values: ["created"] } },
  },
  "opportunity.updated": {
    targetType: "audience_opportunity",
    metadata: { outcome: { kind: "enum", values: ["updated"] } },
  },
  "opportunity.archived": {
    targetType: "audience_opportunity",
    metadata: { outcome: { kind: "enum", values: ["archived"] } },
  },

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
  "research.cancel_requested": {
    targetType: "research_job",
    metadata: { outcome: { kind: "enum", values: ["requested"] } },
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

/** Production composition uses Identity's verified actor, workspace fence, and transaction. */
export function getIntelligenceRuntime(): IntelligenceRuntime | null {
  const repository = new IntelligenceRepository(async (workspaceId, run) => {
    const actor = await requireActor();
    return withWorkspaceMutation(actor, workspaceId, "owner", (tx) =>
      run(tx as unknown as AppTxExecutor),
    );
  }, createIntelligenceErasurePort());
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
            context,
          ),
      );
    },
    guardMutation,
    repository,
    pilotSources: createPilotSourceRuntime(repository),
    pilotCompetitors: createPilotCompetitorRuntime(repository),
    withPilotOwnerCapacity(tx, current, run) {
      return withIntelligencePilotOwnerCapacityInTransaction(
        tx as unknown as AppTx,
        current,
        async (ports) => {
          const workflow: IntelligencePilotOwnerWorkflowPorts = Object.freeze({
            prepare: (input) =>
              ports.prepareOwnerCapacityInTransaction(
                tx as unknown as AppTx,
                current,
                input,
              ),
            inspect: (prepared) =>
              ports.inspectPreparedOwnerCapacityInTransaction(
                tx as unknown as AppTx,
                current,
                prepared,
              ),
            readEvidence: (prepared) =>
              readIntelligencePilotCapacityEvidenceInTransaction(
                tx as unknown as AppTx,
                current,
                prepared,
              ),
            verify: (prepared, evidence, auditId) =>
              ports.verifyPreparedOwnerCapacityInTransaction(
                tx as unknown as AppTx,
                current,
                prepared,
                evidence,
                auditId,
              ),
            commit: (prepared, proof) =>
              ports.commitPilotOwnerCapacityInTransaction(
                tx as unknown as AppTx,
                current,
                prepared,
                proof,
              ),
            release: (prepared, proof) =>
              ports.releasePilotOwnerCapacityInTransaction(
                tx as unknown as AppTx,
                current,
                prepared,
                proof,
              ),
          });
          return run(workflow);
        },
      ).catch((error: unknown) => {
        if (
          error instanceof PilotPersistenceError &&
          (error.code === "PILOT_UNCONFIGURED" ||
            error.code === "PILOT_BASELINE_UNAVAILABLE")
        )
          throw new IntelligenceError("unavailable", "pilot_owner_unavailable");
        throw error;
      });
    },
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
    appendAuditReturningId: async (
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
      appendAuditReturningId(tx as AppTx, {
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
