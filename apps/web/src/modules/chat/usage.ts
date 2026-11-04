export type RelayUsage = {
  used: number;
  limit: number;
  remaining: number;
  workspaceName: string;
  dollars?: {
    limitMicrousd: number;
    committedMicrousd: number;
    remainingMicrousd: number;
    minimumRequestMicrousd: number;
    pricing?: {
      status: "verified" | "unverified" | "review_required";
      checkedAt: string | null;
      validUntil: string | null;
      nextCheckAt: string | null;
      automatic: true;
      lastError: string | null;
    };
  };
};

export function createUsageHandler(deps: {
  user: () => Promise<string | null>;
  usage: (user: string) => Promise<RelayUsage | null>;
}) {
  return async () => {
    const headers = { "Cache-Control": "private, no-store" };
    try {
      const user = await deps.user();
      if (!user)
        return Response.json(
          { error: "Sign in to view Relay usage." },
          { status: 401, headers },
        );
      return Response.json({ usage: await deps.usage(user) }, { headers });
    } catch {
      return Response.json(
        { error: "Relay usage is temporarily unavailable." },
        { status: 503, headers },
      );
    }
  };
}
