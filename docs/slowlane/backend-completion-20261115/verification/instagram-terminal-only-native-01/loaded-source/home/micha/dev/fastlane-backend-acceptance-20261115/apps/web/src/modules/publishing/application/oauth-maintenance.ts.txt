import { createHash, randomBytes } from "node:crypto";
import { PublishingError } from "../domain/errors";

export type OAuthFlowStatus =
  | "pending"
  | "exchanging"
  | "exchange_unknown"
  | "selecting"
  | "complete"
  | "abandoned"
  | "attention";

export type OAuthFlow = Readonly<{
  id: string;
  workspaceId: string;
  actorUserId: string;
  provider: string;
  stateHash: string;
  status: OAuthFlowStatus;
  leaseUntil: string | null;
  expiresAt: string;
  reservationKey: string;
}>;

export function newOAuthState(): Readonly<{ value: string; hash: string }> {
  const value = randomBytes(32).toString("base64url");
  return { value, hash: createHash("sha256").update(value).digest("hex") };
}

export function hashOAuthState(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function claimOAuthCallback(
  flow: OAuthFlow,
  input: {
    state: string;
    workspaceId: string;
    actorUserId: string;
    provider: string;
    now: Date;
  },
):
  | Readonly<{ status: "claimed"; leaseUntil: string }>
  | Readonly<{
      status: "already_claimed" | "unknown" | "expired" | "mismatch";
    }> {
  if (
    hashOAuthState(input.state) !== flow.stateHash ||
    input.workspaceId !== flow.workspaceId ||
    input.actorUserId !== flow.actorUserId ||
    input.provider !== flow.provider
  )
    return { status: "mismatch" };
  if (new Date(flow.expiresAt).getTime() <= input.now.getTime())
    return { status: "expired" };
  if (
    flow.status === "exchange_unknown" ||
    (flow.status === "exchanging" &&
      flow.leaseUntil &&
      new Date(flow.leaseUntil).getTime() <= input.now.getTime())
  )
    return { status: "unknown" };
  if (flow.status !== "pending") return { status: "already_claimed" };
  return {
    status: "claimed",
    leaseUntil: new Date(input.now.getTime() + 30_000).toISOString(),
  };
}

export function markOAuthExchangeOutcome(
  flow: OAuthFlow,
  outcome: "known_candidate" | "definite_no_effect" | "ambiguous",
): OAuthFlowStatus {
  if (flow.status !== "exchanging")
    throw new PublishingError(
      "CONFLICT",
      "OAuth exchange lease is not current.",
    );
  if (outcome === "known_candidate") return "selecting";
  if (outcome === "definite_no_effect") return "abandoned";
  return "exchange_unknown";
}

export function canReleaseOAuthReservation(flow: OAuthFlow): boolean {
  return flow.status === "abandoned" || flow.status === "complete";
}

export function assertOAuthCandidateSelection(
  flow: OAuthFlow,
  input: {
    candidateProviderSubject: string;
    offeredProviderSubjects: readonly string[];
    ownerStillAuthorized: boolean;
  },
) {
  if (!input.ownerStillAuthorized)
    throw new PublishingError(
      "FORBIDDEN",
      "Current workspace owner authorization is required.",
    );
  if (flow.status !== "selecting")
    throw new PublishingError(
      "CONFLICT",
      "This OAuth selection is no longer available.",
    );
  if (!input.offeredProviderSubjects.includes(input.candidateProviderSubject))
    throw new PublishingError("NOT_FOUND", "Account candidate not found.");
}

export function recoverOAuthAfterRestart(
  flow: OAuthFlow,
  now: Date,
): OAuthFlowStatus {
  if (
    flow.status === "pending" &&
    new Date(flow.expiresAt).getTime() <= now.getTime()
  )
    return "abandoned";
  if (
    flow.status === "exchanging" &&
    flow.leaseUntil &&
    new Date(flow.leaseUntil).getTime() <= now.getTime()
  )
    return "exchange_unknown";
  if (
    flow.status === "selecting" &&
    new Date(flow.expiresAt).getTime() <= now.getTime()
  )
    return "abandoned";
  return flow.status;
}
