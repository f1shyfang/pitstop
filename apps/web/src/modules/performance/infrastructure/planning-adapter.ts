import "server-only";
import { acceptRecommendation } from "@/modules/planning/application/accept-recommendation";
import type { PlanningHandoffPort } from "../domain/contracts";

/** Calls Planning's exact AppTx/context/command API; it never opens a transaction. */
export const performancePlanningHandoff: PlanningHandoffPort = {
  async acceptRecommendation({ transaction, context, command }) {
    return acceptRecommendation(transaction, context, command);
  },
};
