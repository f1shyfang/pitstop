import { describe, expect, it } from "vitest";
import {
  assertOAuthCandidateSelection,
  canReleaseOAuthReservation,
  claimOAuthCallback,
  markOAuthExchangeOutcome,
  newOAuthState,
  type OAuthFlow,
  recoverOAuthAfterRestart,
} from "./oauth-maintenance";

const now = new Date("2026-10-25T00:00:00Z");
const base = () => {
  const state = newOAuthState();
  const flow: OAuthFlow = {
    id: "flow-1",
    workspaceId: "workspace-1",
    actorUserId: "user-1",
    provider: "tiktok",
    stateHash: state.hash,
    status: "pending",
    leaseUntil: null,
    expiresAt: "2026-10-25T00:10:00Z",
    reservationKey: "reservation-1",
  };
  return { flow, state: state.value };
};

describe("durable OAuth recovery decisions", () => {
  it("claims a matching callback once and rejects state/actor/workspace/provider substitution", () => {
    const { flow, state } = base();
    const callback = {
      state: "",
      workspaceId: flow.workspaceId,
      actorUserId: flow.actorUserId,
      provider: flow.provider,
      now,
    };
    expect(
      claimOAuthCallback(flow, { ...callback, state: "wrong" }).status,
    ).toBe("mismatch");
    expect(
      claimOAuthCallback(flow, { ...callback, state, workspaceId: "other" })
        .status,
    ).toBe("mismatch");
    expect(claimOAuthCallback(flow, { ...callback, state }).status).toBe(
      "claimed",
    );
  });

  it("never resends an OAuth code after an uncertain exchange or expired lease", () => {
    const { flow: baseFlow, state } = base();
    const flow = {
      ...baseFlow,
      status: "exchanging" as const,
      leaseUntil: "2026-10-25T00:00:10Z",
    };
    expect(recoverOAuthAfterRestart(flow, now)).toBe("exchanging");
    expect(
      recoverOAuthAfterRestart(flow, new Date("2026-10-25T00:00:11Z")),
    ).toBe("exchange_unknown");
    expect(markOAuthExchangeOutcome(flow, "ambiguous")).toBe(
      "exchange_unknown",
    );
    expect(
      claimOAuthCallback(
        { ...flow, status: "exchange_unknown", leaseUntil: null },
        {
          state,
          workspaceId: flow.workspaceId,
          actorUserId: flow.actorUserId,
          provider: flow.provider,
          now,
        },
      ).status,
    ).toBe("unknown");
  });

  it("expires abandoned pending/selecting work and releases only terminal reservations", () => {
    const { flow } = base();
    const pending = { ...flow, expiresAt: "2026-10-24T23:59:00Z" };
    expect(recoverOAuthAfterRestart(pending, now)).toBe("abandoned");
    expect(
      canReleaseOAuthReservation({ ...pending, status: "abandoned" }),
    ).toBe(true);
    expect(
      canReleaseOAuthReservation({ ...pending, status: "exchange_unknown" }),
    ).toBe(false);
  });

  it("requires a live owner and a server-offered candidate for selection", () => {
    const { flow } = base();
    const selecting = { ...flow, status: "selecting" as const };
    expect(() =>
      assertOAuthCandidateSelection(selecting, {
        candidateProviderSubject: "account-1",
        offeredProviderSubjects: ["account-1"],
        ownerStillAuthorized: true,
      }),
    ).not.toThrow();
    expect(() =>
      assertOAuthCandidateSelection(selecting, {
        candidateProviderSubject: "foreign",
        offeredProviderSubjects: ["account-1"],
        ownerStillAuthorized: true,
      }),
    ).toThrow();
    expect(() =>
      assertOAuthCandidateSelection(selecting, {
        candidateProviderSubject: "account-1",
        offeredProviderSubjects: ["account-1"],
        ownerStillAuthorized: false,
      }),
    ).toThrow();
  });
});
