import type { PublicationState } from "../contracts";
import { PublishingError } from "./errors";

const transitions: Readonly<
  Record<PublicationState, readonly PublicationState[]>
> = {
  draft: ["scheduled", "cancelled"],
  scheduled: ["dispatching", "blocked", "cancelled"],
  dispatching: [
    "processing",
    "awaiting_user_action",
    "published",
    "failed",
    "outcome_unknown",
    "blocked",
  ],
  processing: ["published", "failed", "outcome_unknown", "blocked"],
  awaiting_user_action: ["published", "outcome_unknown", "failed"],
  published: [],
  blocked: ["scheduled", "cancelled"],
  failed: ["scheduled", "cancelled"],
  outcome_unknown: ["published", "failed", "awaiting_user_action"],
  cancelled: [],
};

export function assertTransition(
  from: PublicationState,
  to: PublicationState,
): void {
  if (!transitions[from].includes(to))
    throw new PublishingError(
      "CONFLICT",
      `Publication cannot move from ${from} to ${to}.`,
    );
}

export function isPublicEvidence(
  state: PublicationState,
  evidence: { public: boolean; externalId: string | null },
): boolean {
  return (
    state === "published" &&
    evidence.public &&
    Boolean(evidence.externalId?.trim())
  );
}
