import "server-only";
import { randomUUID } from "node:crypto";
import { IdentityError } from "@/lib/api/errors";
import { requireActor } from "@/lib/auth/actor";
import { requireWorkspaceInTransaction } from "@/lib/auth/workspace";
import type {
  PilotMeterSnapshot,
  PilotPorts,
} from "../application/pilot-ports";
import type { PilotMeter } from "../domain/pilot-policy";
import { PILOT_POLICY_VERSION } from "../domain/pilot-policy";
import { PilotPersistenceError } from "../infrastructure/pilot-repository";
import { withDefaultPilotTransaction } from "../infrastructure/pilot-runtime";

export type PilotSummaryDto = Readonly<
  | {
      state: "unconfigured";
      policyVersion: typeof PILOT_POLICY_VERSION;
      policyHash: null;
      meters: null;
      provisioning: {
        supplierPurchase: {
          state: "deferred";
          reason: "supplier_purchasing_deferred";
        };
        existingAccountSetupMeter: "publishing.connections";
      };
    }
  | {
      state: "active" | "revoked";
      policyVersion: typeof PILOT_POLICY_VERSION;
      policyHash: string;
      meters: PilotMeterSummary;
      provisioning: {
        supplierPurchase: {
          state: "deferred";
          reason: "supplier_purchasing_deferred";
        };
        existingAccountSetupMeter: "publishing.connections";
      };
    }
>;
type PilotMeterSummary = Record<PilotMeter, PilotMeterSnapshot>;

export async function getPilotSummary(
  workspaceId: string,
  composedRuntime?: PilotPorts,
): Promise<{ requestId: string; summary: PilotSummaryDto }> {
  const requestId = randomUUID();
  const actor = await requireActor();
  const summary = await withDefaultPilotTransaction(async (tx, runtime) => {
    const context = await requireWorkspaceInTransaction(
      tx,
      actor,
      workspaceId,
      "member",
    );
    try {
      const decision = await (
        composedRuntime ?? runtime
      ).readPilotUsageInTransaction(tx, context);
      return {
        state: decision.state,
        policyVersion: decision.policyVersion,
        policyHash: decision.policyHash,
        meters: decision.meters,
        provisioning: decision.provisioning,
      } satisfies PilotSummaryDto;
    } catch (error) {
      if (
        error instanceof PilotPersistenceError &&
        error.code === "PILOT_UNCONFIGURED"
      )
        return unconfiguredSummary();
      throw error;
    }
  });
  return { requestId, summary };
}

export function pilotSummaryError(error: unknown, requestId: string): Response {
  const known = error instanceof IdentityError ? error : null;
  const pilot = error instanceof PilotPersistenceError ? error : null;
  const status = known?.status ?? (pilot ? 503 : 500);
  const code = known?.code ?? pilot?.code ?? "INTERNAL_ERROR";
  const message =
    known?.message ??
    (pilot
      ? "Pilot access is unavailable."
      : "Pilot summary could not be read.");
  return Response.json(
    { error: { code, message, requestId } },
    { status, headers: { "cache-control": "private, no-store" } },
  );
}

export function unconfiguredSummary(): PilotSummaryDto {
  return {
    state: "unconfigured",
    policyVersion: PILOT_POLICY_VERSION,
    policyHash: null,
    meters: null,
    provisioning: {
      supplierPurchase: {
        state: "deferred",
        reason: "supplier_purchasing_deferred",
      },
      existingAccountSetupMeter: "publishing.connections",
    },
  };
}
