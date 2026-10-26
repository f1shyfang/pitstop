import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import {
  assertServiceCapability,
  type ServiceCapability,
} from "@/lib/jobs/service";
import type {
  ResearchBillingEvidence,
  ResearchEvidenceResolver,
} from "@/modules/billing/infrastructure/research-billing-adapter";
import type { BillingTransaction } from "@/modules/billing/application/credit-ledger";
import type { ResearchType } from "../application/research";
import type { AppTxExecutor } from "./drizzle-repository";
import { researchProviderConfigRevision } from "./provider-config";

function rows<T>(value: unknown): T[] {
  return Array.isArray(value) ? (value as T[]) : ((value as { rows?: T[] }).rows ?? []);
}

/**
 * Resolve only the exact proof written with a successful fenced batch. Billing remains the
 * authority for the accepted quote/catalog and the reservation's operation state.
 */
export const resolveIntelligenceResearchBillingEvidence: ResearchEvidenceResolver<
  AppTx & BillingTransaction
> = async (tx, request, capability): Promise<ResearchBillingEvidence | null> => {
  assertServiceCapability(capability, "intelligence.jobs.run");
  const [proof] = rows<{
    evidence_id: string;
    workspace_id: string;
    job_id: string;
    reservation_id: string;
    batch_id: string;
    catalog_action: string;
    provider: string;
    purpose: string;
    config_revision: string;
    generation: number;
    committed_generation: number;
    fence_token: string;
    fence_version: number;
    provider_request_id: string | null;
    usage_reference: string | null;
    provider_units: string | null;
    outcome: "billable" | "unknown";
    requested_by: string;
    job_provider: string;
    job_type: string;
    billing_reference: string | null;
    job_state: string;
    job_generation: number;
    attempt: number;
    job_config_revision: string;
    job_request_id: string | null;
    current_generation: number;
  }>(
    await (tx as unknown as AppTxExecutor).execute(sql`
      select p.id as evidence_id,p.workspace_id,p.job_id,p.reservation_id,p.batch_id,
        p.catalog_action,p.provider,p.purpose,p.config_revision,p.generation,p.committed_generation,
        p.fence_token,p.fence_version,p.provider_request_id,p.usage_reference,p.provider_units,p.outcome,
        j.requested_by,j.provider as job_provider,j.type as job_type,
        j.billing_reference,j.state as job_state,j.generation as job_generation,
        j.attempt,j.config_revision as job_config_revision,
        j.provider_request_id as job_request_id,s.generation as current_generation
      from intelligence_research_settlement_evidence p
      join intelligence_research_jobs j
        on j.workspace_id=p.workspace_id and j.id=p.job_id
      join intelligence_workspace_state s on s.workspace_id=p.workspace_id
      where p.reservation_id=${request.reservationId}::uuid
      for share of p,j,s
    `),
  )[0];
  if (
    !proof ||
    proof.reservation_id !== request.reservationId ||
    proof.catalog_action !== "intelligence.research" ||
    proof.billing_reference !== proof.reservation_id ||
    proof.job_state !== "succeeded" && proof.job_state !== "partial" ||
    proof.job_generation !== proof.generation ||
    proof.current_generation !== proof.committed_generation ||
    proof.job_config_revision !== proof.config_revision ||
    proof.config_revision !== researchProviderConfigRevision(proof.job_type as ResearchType) ||
    proof.job_provider !== proof.provider ||
    proof.purpose !== proof.job_type ||
    proof.attempt !== proof.fence_version ||
    !proof.provider_request_id ||
    proof.provider_request_id !== proof.job_request_id ||
    !proof.fence_token ||
    proof.fence_version < 1
  )
    return null;

  if (request.intent === "verified_not_dispatched") return null;
  if (
    proof.outcome === "billable" &&
    (!proof.usage_reference ||
      !proof.provider_units ||
      proof.provider_request_id !== proof.usage_reference ||
      (request.usageReference !== undefined &&
        proof.usage_reference !== request.usageReference))
  )
    return null;
  if (request.intent === "capture" && proof.outcome !== "billable") return null;

  return {
    operationId: proof.reservation_id,
    workspaceId: proof.workspace_id,
    initiatorUserId: proof.requested_by,
    providerRequestId: proof.provider_request_id,
    jobId: proof.job_id,
    evidenceId: proof.evidence_id,
    outcome: proof.outcome,
    leaseToken: proof.fence_token,
    fenceVersion: proof.fence_version,
    provider: proof.provider,
    purpose: proof.purpose as ResearchBillingEvidence["purpose"],
    ...(proof.outcome === "billable" && proof.provider_units
      ? { units: proof.provider_units }
      : {}),
    ...(proof.outcome === "unknown" ? { reason: "usage_not_verified" } : {}),
  };
};
