import "server-only";
import { acceptRecommendation } from "@/modules/planning/application/accept-recommendation";
import { PlanningError } from "@/modules/planning/domain/contracts";
import {
  PerformanceError,
  type PlanningHandoffPort,
} from "../domain/contracts";

/** Calls Planning's exact AppTx/context/command API; it never opens a transaction. */
export const performancePlanningHandoff: PlanningHandoffPort = {
  async acceptRecommendation({ transaction, context, command }) {
    try {
      return await acceptRecommendation(transaction, context, command);
    } catch (error) {
      if (error instanceof PlanningError && error.code === "RATE_LIMITED")
        throw new PerformanceError("RATE_LIMITED", error.message, error.status);
      throw error;
    }
  },
};
