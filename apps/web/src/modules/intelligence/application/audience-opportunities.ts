import type { WorkspaceContext } from "@/lib/auth/workspace";
import { IntelligenceError } from "../domain/errors";
import type { AppTxExecutor } from "../infrastructure/drizzle-repository";

export type OpportunityInput = Readonly<{
  audienceId: string;
  expectedAudienceVersion: number;
  insightId: string;
  expectedInsightVersion: number;
}>;
export type OpportunityReference = Readonly<{
  id: string;
  version: number;
  status: "active" | "stale" | "archived";
  audienceId: string;
  audienceVersion: number;
  insightId: string;
  insightVersion: number;
}>;
export type ResolvedAudienceOpportunity = Readonly<{
  opportunityId: string;
  opportunityVersion: number;
  audienceId: string;
  audienceVersion: number;
  insightId: string;
  insightVersion: number;
  generation: number;
  sources: ReadonlyArray<Readonly<{ evidenceId: string; revision: number }>>;
}>;
export interface OpportunityReadiness {
  requireReady(
    tx: AppTxExecutor,
    workspaceId: string,
    destination: "planning",
  ): Promise<void>;
}
export interface OpportunityRepository {
  lockWorkspace(workspaceId: string, tx: AppTxExecutor): Promise<void>;
  resolveProducers(
    tx: AppTxExecutor,
    workspaceId: string,
    input: OpportunityInput,
  ): Promise<
    Omit<ResolvedAudienceOpportunity, "opportunityId" | "opportunityVersion">
  >;
  read(
    tx: AppTxExecutor,
    workspaceId: string,
    id: string,
    lock?: boolean,
  ): Promise<OpportunityReference>;
  list(tx: AppTxExecutor, workspaceId: string): Promise<OpportunityReference[]>;
  write(
    tx: AppTxExecutor,
    workspaceId: string,
    actorId: string,
    input: OpportunityInput,
    previous?: { id: string; version: number },
  ): Promise<OpportunityReference>;
  archive(
    tx: AppTxExecutor,
    workspaceId: string,
    actorId: string,
    id: string,
    version: number,
  ): Promise<OpportunityReference>;
  requireDestinationDrained(
    tx: AppTxExecutor,
    workspaceId: string,
  ): Promise<void>;
}
const unavailable: OpportunityReadiness = {
  async requireReady() {
    throw new IntelligenceError("unavailable", "planning_consumer_unbound");
  },
};
/** Private composition only: Identity owns the enclosing transaction and workspace lock. */
export function createAudienceOpportunityService(
  repository: OpportunityRepository,
  readiness: OpportunityReadiness = unavailable,
) {
  function owner(current: WorkspaceContext) {
    if (current.role !== "owner")
      throw new IntelligenceError("conflict", "owner_required");
  }
  async function ready(tx: AppTxExecutor, current: WorkspaceContext) {
    await repository.lockWorkspace(current.workspaceId, tx);
    await readiness.requireReady(tx, current.workspaceId, "planning");
    await repository.requireDestinationDrained(tx, current.workspaceId);
  }
  async function resolveAudienceOpportunity(
    tx: AppTxExecutor,
    current: WorkspaceContext,
    input: { id: string; version: number; destination: "planning" },
  ): Promise<ResolvedAudienceOpportunity> {
    if (input.destination !== "planning")
      throw new IntelligenceError("validation", "invalid_destination");
    await ready(tx, current);
    // Nonlocking identity discovery under the workspace fence. Producer locks
    // precede the opportunity row lock in the repository's write paths.
    const ref = await repository.read(tx, current.workspaceId, input.id);
    if (ref.version !== input.version || ref.status !== "active")
      throw new IntelligenceError("conflict", "opportunity_not_current");
    const producers = await repository.resolveProducers(
      tx,
      current.workspaceId,
      {
        audienceId: ref.audienceId,
        expectedAudienceVersion: ref.audienceVersion,
        insightId: ref.insightId,
        expectedInsightVersion: ref.insightVersion,
      },
    );
    const locked = await repository.read(
      tx,
      current.workspaceId,
      input.id,
      true,
    );
    if (
      locked.version !== ref.version ||
      locked.status !== "active" ||
      locked.audienceId !== ref.audienceId ||
      locked.audienceVersion !== ref.audienceVersion ||
      locked.insightId !== ref.insightId ||
      locked.insightVersion !== ref.insightVersion
    )
      throw new IntelligenceError("conflict", "opportunity_not_current");
    return {
      ...producers,
      opportunityId: ref.id,
      opportunityVersion: ref.version,
    };
  }
  async function available(
    tx: AppTxExecutor,
    current: WorkspaceContext,
    ref: OpportunityReference,
  ) {
    try {
      await resolveAudienceOpportunity(tx, current, {
        id: ref.id,
        version: ref.version,
        destination: "planning",
      });
      return { ...ref, available: true };
    } catch (error) {
      if (!(error instanceof IntelligenceError)) throw error;
      return { ...ref, available: false };
    }
  }
  return {
    resolveAudienceOpportunity,
    async linkAudienceOpportunity(
      tx: AppTxExecutor,
      current: WorkspaceContext,
      input: OpportunityInput,
    ) {
      owner(current);
      await ready(tx, current);
      await repository.resolveProducers(tx, current.workspaceId, input);
      return repository.write(
        tx,
        current.workspaceId,
        current.actor.userId,
        input,
      );
    },
    async revalidateAudienceOpportunity(
      tx: AppTxExecutor,
      current: WorkspaceContext,
      input: OpportunityInput & {
        opportunityId: string;
        expectedVersion: number;
      },
    ) {
      owner(current);
      await ready(tx, current);
      await repository.resolveProducers(tx, current.workspaceId, input);
      return repository.write(
        tx,
        current.workspaceId,
        current.actor.userId,
        input,
        { id: input.opportunityId, version: input.expectedVersion },
      );
    },
    async archiveAudienceOpportunity(
      tx: AppTxExecutor,
      current: WorkspaceContext,
      input: { opportunityId: string; expectedVersion: number },
    ) {
      owner(current);
      await repository.lockWorkspace(current.workspaceId, tx);
      return repository.archive(
        tx,
        current.workspaceId,
        current.actor.userId,
        input.opportunityId,
        input.expectedVersion,
      );
    },
    async list(tx: AppTxExecutor, current: WorkspaceContext) {
      await repository.lockWorkspace(current.workspaceId, tx);
      const refs = await repository.list(tx, current.workspaceId);
      const result = [];
      for (const ref of refs) result.push(await available(tx, current, ref));
      return result;
    },
    async read(tx: AppTxExecutor, current: WorkspaceContext, id: string) {
      await repository.lockWorkspace(current.workspaceId, tx);
      return available(
        tx,
        current,
        await repository.read(tx, current.workspaceId, id),
      );
    },
  };
}
