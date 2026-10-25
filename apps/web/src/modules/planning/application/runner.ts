import "server-only";
import type {
  PlanningRelayDatabase,
  RelayJobAuthorizer,
} from "../infrastructure/postgres-relay-store";
import { PostgresRelayJobStore } from "../infrastructure/postgres-relay-store";
import type { RelayGateway } from "../infrastructure/relay-gateway";
import { type PlanningBillingPort, runRelayBatch } from "./relay-worker";

export type RelayRunnerRuntime = {
  database: PlanningRelayDatabase;
  authorize: RelayJobAuthorizer;
  billing: PlanningBillingPort;
  gateway: RelayGateway | null;
};

/**
 * Server-only bounded runner factory. The composition root is loaded only when a
 * trusted scheduler/internal route invokes the returned function. All production
 * dependencies are explicit; this factory cannot silently fall back to fake ports.
 */
export function createRelayRunner(input: {
  loadRuntime: () => Promise<RelayRunnerRuntime>;
  maxJobs?: number;
}) {
  const maxJobs = Math.max(1, Math.min(Math.floor(input.maxJobs ?? 5), 5));
  return async () => {
    const runtime = await input.loadRuntime();
    const store = new PostgresRelayJobStore(
      runtime.database,
      runtime.authorize,
    );
    return runRelayBatch({
      store,
      billing: runtime.billing,
      gateway: runtime.gateway,
      maxJobs,
    });
  };
}
