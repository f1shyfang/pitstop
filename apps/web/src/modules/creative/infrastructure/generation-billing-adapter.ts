import type { AppTx } from "@/lib/db";
import type { createBillingConsumerRuntime } from "@/modules/billing/infrastructure/consumer-runtime";
import type { CreativeTransaction } from "../domain/contracts";
import {
  generationBillingInputs,
  GenerationUnavailableError,
  type GenerationBillingPort,
} from "../application/generation-jobs";

type BillingConsumer = ReturnType<typeof createBillingConsumerRuntime>;

function actionFor(operation: string): "creative.static" | "creative.video" {
  if (operation === "image" || operation === "persona_base")
    return "creative.static";
  if (operation === "video") return "creative.video";
  throw new GenerationUnavailableError(
    "This Creative operation has no registered Billing action.",
  );
}

/** Bridges member-scoped Creative quote preparation to Billing's public AppTx consumer API. */
export function createGenerationBillingAdapter(
  billing: BillingConsumer,
): GenerationBillingPort {
  return {
    async quote(input) {
      const context = input.tx.workspaceContext;
      const tx = input.tx.appTx as AppTx | undefined;
      if (
        !context ||
        !tx ||
        context.workspaceId !== input.workspaceId ||
        context.actor.userId !== input.actorId
      )
        throw new GenerationUnavailableError(
          "An authorized Identity workspace transaction is required for Billing.",
        );

      const quote = await billing.generation.quote(
        tx,
        {
          kind: "identity",
          actor: context.actor,
          workspaceId: input.workspaceId,
        },
        {
          action: actionFor(input.operation),
          inputs: generationBillingInputs(input),
        },
      );
      return {
        quoteId: quote.quoteId,
        price: {
          units: quote.units,
          catalogVersion: quote.catalogVersion,
        },
        expiresAt: new Date(quote.expiresAt),
      };
    },
    async reserveForApproval(input) {
      const context = input.tx.workspaceContext;
      const tx = input.tx.appTx as AppTx | undefined;
      if (
        !context ||
        !tx ||
        context.workspaceId !== input.workspaceId ||
        context.actor.userId !== input.actorId
      )
        throw new GenerationUnavailableError(
          "An authorized Identity workspace transaction is required for Billing reservation.",
        );

      const result = await billing.generation.reserve(
        tx,
        {
          kind: "identity",
          actor: context.actor,
          workspaceId: input.workspaceId,
        },
        {
          action: actionFor(input.operation),
          quoteId: input.billingQuoteId,
          inputs: generationBillingInputs(input),
          idempotencyKey: input.idempotencyKey,
        },
      );
      return result.state === "reserved"
        ? { status: "reserved" as const, reservationId: result.operationId }
        : { status: "unknown" as const };
    },
    async reserve() {
      throw new GenerationUnavailableError(
        "Generation reservation requires the runner's verified service transaction.",
      );
    },
    async capture() {
      throw new GenerationUnavailableError(
        "Generation settlement requires persisted terminal evidence.",
      );
    },
    async release() {
      throw new GenerationUnavailableError(
        "Generation settlement requires persisted terminal evidence.",
      );
    },
    async lookup() {
      throw new GenerationUnavailableError(
        "Generation reconciliation requires the runner's verified service transaction.",
      );
    },
  };
}
