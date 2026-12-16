import "server-only";
import { sql } from "drizzle-orm";
import { appendAudit } from "@/lib/audit";
import type { WorkspaceContext } from "@/lib/auth/workspace";
import type { AppTx } from "@/lib/db";
import { PilotAccountingError } from "@/modules/billing/domain/pilot-accounting";
import { PilotPersistenceError } from "@/modules/billing/infrastructure/pilot-repository";
import { createPilotResearchRuntime } from "@/modules/billing/infrastructure/pilot-runtime";
import { IntelligenceError } from "../domain/errors";
import type {
  IntelligencePilotCompetitorRuntime,
  IntelligencePilotSourceRuntime,
} from "../presentation/handlers";
import { readCompetitorConfiguration } from "./competitor-configuration";
import type {
  AppTxExecutor,
  IntelligenceRepository,
} from "./drizzle-repository";
import {
  admitPilotCompetitorResearch,
  admitPilotSourceResearch,
} from "./pilot-research-admission";
import { createIntelligencePilotResearchEvidenceVerifier } from "./pilot-research-evidence";
import {
  type PublicSourceType,
  readPublicSourceConfiguration,
} from "./public-source-configuration";

export function createDefaultPilotResearchPorts() {
  return createPilotResearchRuntime({
    intelligence: createIntelligencePilotResearchEvidenceVerifier(),
  });
}

function sourceType(type: string): type is PublicSourceType {
  return type === "customer_sources" || type === "trend_sources";
}

export function createPilotSourceRuntime(
  repository: IntelligenceRepository,
): IntelligencePilotSourceRuntime {
  return {
    capabilities() {
      return Object.fromEntries(
        (["customer_sources", "trend_sources"] as const).map((type) => {
          const current = readPublicSourceConfiguration(type);
          return [
            type,
            {
              available: current.ready,
              unavailableReasons: current.unavailableReasons,
            },
          ];
        }),
      ) as ReturnType<IntelligencePilotSourceRuntime["capabilities"]>;
    },
    async admit(tx, current, command, requestKey) {
      if (!sourceType(command.type))
        throw new IntelligenceError("unavailable", "research_type_unavailable");
      const configured = readPublicSourceConfiguration(command.type);
      if (!configured.keyring)
        throw new IntelligenceError(
          "unavailable",
          "research_keyring_unavailable",
        );
      try {
        return await admitPilotSourceResearch({
          tx: tx as unknown as AppTx,
          current,
          ports: createDefaultPilotResearchPorts(),
          command,
          requestKey,
          repository,
          keyring: configured.keyring,
          config: configured.config,
          configRevision: configured.revision,
        });
      } catch (error) {
        return admissionFailure(error);
      }
    },
    async requestCancellation(tx, current, jobId) {
      return requestCancellation(
        tx as unknown as AppTx,
        current,
        repository,
        jobId,
      );
    },
  };
}

export function createPilotCompetitorRuntime(
  repository: IntelligenceRepository,
): IntelligencePilotCompetitorRuntime {
  return {
    capabilities() {
      const current = readCompetitorConfiguration();
      return {
        available: current.ready,
        unavailableReasons: current.unavailableReasons,
      };
    },
    async admit(tx, current, command, requestKey) {
      if (command.type !== "competitor_ads")
        throw new IntelligenceError("unavailable", "research_type_unavailable");
      const configured = readCompetitorConfiguration();
      if (!configured.keyring)
        throw new IntelligenceError(
          "unavailable",
          "research_keyring_unavailable",
        );
      try {
        return await admitPilotCompetitorResearch({
          tx: tx as unknown as AppTx,
          current,
          ports: createDefaultPilotResearchPorts(),
          command,
          requestKey,
          repository,
          keyring: configured.keyring,
          config: configured.config,
          configRevision: configured.revision,
          // Missing wire configuration stays invalid for new work while exact
          // retained-key replay remains available through the coordinator.
          apiVersion: configured.meta.apiVersion ?? "",
          countries: configured.meta.countries ?? [],
        });
      } catch (error) {
        return admissionFailure(error);
      }
    },
    async requestCancellation(tx, current, jobId) {
      return requestCancellation(
        tx as unknown as AppTx,
        current,
        repository,
        jobId,
      );
    },
  };
}

function admissionFailure(error: unknown): never {
  if (error instanceof PilotPersistenceError)
    throw new IntelligenceError("unavailable", "pilot_research_unavailable");
  if (error instanceof PilotAccountingError)
    throw new IntelligenceError(
      "conflict",
      "pilot_research_capacity_unavailable",
    );
  throw error;
}

async function requestCancellation(
  tx: AppTx,
  current: WorkspaceContext,
  repository: IntelligenceRepository,
  jobId: string,
) {
  const executor = tx as unknown as AppTxExecutor;
  const rows = await tx.execute(sql`
    SELECT j.id,j.state,j.type,j.accounting_protocol,o.final_revision_id,(o.cancel_requested_at IS NOT NULL) AS cancel_requested
      FROM intelligence_research_jobs j
      LEFT JOIN intelligence_pilot_research_operations o
        ON o.workspace_id=j.workspace_id AND o.job_id=j.id
     WHERE j.workspace_id=${current.workspaceId}::uuid AND j.id=${jobId}::uuid
  `);
  const row = rows[0];
  if (!row || row.accounting_protocol === "legacy") return null;
  if (
    row.accounting_protocol !== "pilot_research_v1" ||
    !(sourceType(String(row.type)) || row.type === "competitor_ads")
  )
    throw new IntelligenceError("unavailable", "research_type_unavailable");
  // Only record authorized intent in the user's transaction. Billing's worker
  // later takes its own ordered prefix and settles actual non-submission proof.
  const changed = await tx.execute(sql`
    UPDATE intelligence_pilot_research_operations
       SET cancel_requested_at=clock_timestamp()
     WHERE workspace_id=${current.workspaceId}::uuid AND job_id=${jobId}::uuid
       AND final_revision_id IS NULL AND cancel_requested_at IS NULL
     RETURNING job_id
  `);
  if (changed.length)
    await appendAudit(tx, {
      workspaceId: current.workspaceId,
      actorUserId: current.actor.userId,
      actorKind: "user",
      action: "intelligence.research.cancel_requested",
      targetType: "research_job",
      targetId: jobId,
      metadata: { outcome: "requested" },
    });
  const status = await repository.researchStatus(
    executor,
    current.workspaceId,
    jobId,
  );
  return {
    ...status,
    cancelRequested:
      changed.length > 0 ||
      row.cancel_requested === true ||
      status.cancelRequested === true,
  };
}
