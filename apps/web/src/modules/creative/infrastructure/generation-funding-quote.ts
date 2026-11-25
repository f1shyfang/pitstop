import "server-only";
import { sql } from "drizzle-orm";
import type { AppTx } from "@/lib/db";
import type {
  GenerationFundingQuote,
  PilotCreativeOperation,
} from "@/modules/billing/application/pilot-creative-action-contract";
import { selectGenerationFundingInTransaction } from "@/modules/billing/infrastructure/pilot-creative-funding-selection";
import {
  type GenerationBillingPort,
  GenerationUnavailableError,
} from "../application/generation-jobs";

type QuoteInput = Parameters<GenerationBillingPort["quote"]>[0];
function dataField(object: object, key: string, optional = false): unknown {
  const field = Object.getOwnPropertyDescriptor(object, key);
  if (!field && optional) return undefined;
  if (!field || !("value" in field))
    throw new GenerationUnavailableError(
      "Generation funding requires owned data fields.",
    );
  return field.value;
}
function captureInput(raw: QuoteInput): QuoteInput {
  const snapshot = dataField(raw, "snapshot");
  return Object.freeze({
    tx: dataField(raw, "tx"),
    workspaceId: dataField(raw, "workspaceId"),
    actorId: dataField(raw, "actorId"),
    operation: dataField(raw, "operation"),
    inputHash: dataField(raw, "inputHash"),
    capabilityVersion: dataField(raw, "capabilityVersion"),
    snapshot,
    idempotencyKey: dataField(raw, "idempotencyKey", true),
  }) as QuoteInput;
}

/** This returns funding data for the real Creative quote; it creates no action reservation. */
export function createGenerationFundingQuotePort(
  legacy: GenerationBillingPort,
) {
  return Object.freeze({
    async quote(raw: QuoteInput): Promise<GenerationFundingQuote> {
      const input = captureInput(raw);
      const context = input.tx.workspaceContext;
      const tx = input.tx.appTx as AppTx | undefined;
      if (
        !tx ||
        !context ||
        context.workspaceId !== input.workspaceId ||
        context.actor.userId !== input.actorId
      )
        throw new GenerationUnavailableError(
          "The original member transaction is required for generation funding.",
        );
      if (
        !["image", "persona_base", "video"].includes(input.operation) ||
        !/^[a-f0-9]{64}$/.test(input.inputHash) ||
        !input.capabilityVersion
      )
        throw new GenerationUnavailableError(
          "The prepared generation input is unavailable.",
        );
      const funding = await selectGenerationFundingInTransaction(
        tx,
        context,
        input.operation as PilotCreativeOperation,
      );
      if (funding.protocol === "credit_v1") {
        const quote = await legacy.quote(input);
        return Object.freeze({
          protocol: "credit_v1",
          billingQuoteId: quote.quoteId,
          price: quote.price,
          expiresAt: quote.expiresAt,
        });
      }
      const [clock] = await tx.execute(
        sql`SELECT clock_timestamp()+interval '5 minutes' AS expires_at`,
      );
      const expiresAt = new Date(String(clock?.expires_at));
      if (!Number.isFinite(expiresAt.getTime()))
        throw new GenerationUnavailableError(
          "The database quote clock is unavailable.",
        );
      return Object.freeze({
        protocol: "pilot_creative_v1",
        funding,
        price: Object.freeze({
          kind: "included",
          action: funding.action,
          units: "1",
        }),
        expiresAt,
      });
    },
  });
}
