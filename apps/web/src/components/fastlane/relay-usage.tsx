"use client";

import { useUser } from "@clerk/nextjs";
import { useEffect, useState } from "react";
import type { RelayUsage as Usage } from "@/modules/chat/usage";

export function RelayUsage({ busy }: { busy: boolean }) {
  const { user } = useUser();
  const userId = user?.id;
  const [snapshot, setSnapshot] = useState<{
    userId: string;
    usage?: Usage | null;
    error?: boolean;
  }>();
  useEffect(() => {
    if (!userId || busy) return;
    const controller = new AbortController();
    let loading = false;
    const refresh = async () => {
      if (loading || document.visibilityState === "hidden") return;
      loading = true;
      try {
        const response = await fetch("/api/chat/usage", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("Usage unavailable");
        const data = (await response.json()) as { usage: Usage | null };
        if (!controller.signal.aborted)
          setSnapshot({ userId, usage: data.usage });
      } catch {
        if (!controller.signal.aborted) setSnapshot({ userId, error: true });
      } finally {
        loading = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 60000);
    window.addEventListener("focus", refresh);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [userId, busy]);
  if (!userId || snapshot?.userId !== userId || snapshot.usage === null)
    return null;
  if (snapshot.error)
    return (
      <p className="keyboard-hint" role="status">
        Relay usage unavailable. Your allowance is still enforced.
      </p>
    );
  const usage = snapshot.usage;
  if (!usage) return null;
  const usd = (micros: number) => `US$${(micros / 1_000_000).toFixed(4)}`;
  const money = usage.dollars;
  return (
    <details className="relay-usage">
      <summary aria-live="polite">
        {busy
          ? "Updating usage…"
          : `${money ? `${usd(money.remainingMicrousd)} budget · ` : ""}${usage.remaining} of ${usage.limit} AI calls remaining`}
      </summary>
      <p>
        Shared {usage.workspaceName} allowance · {usage.used} calls used. A
        response can use up to 3 calls. Reusing earlier sources can use up to 2.
        This allowance does not reset automatically. Relay stops at the cap.
        Checking usage and reopening saved answers use no AI calls.
      </p>
      {money && (
        <p>
          {usd(money.remainingMicrousd)} of {usd(money.limitMicrousd)} remains
          in the shared USD budget, starting from activation. Charges
          conservatively cover token costs and pending or uncertain requests;
          your provider invoice may be lower. A text request needs up to{" "}
          {usd(money.minimumRequestMicrousd)} available before it starts.
          Neither allowance resets automatically.
        </p>
      )}
      {money?.pricing && (
        <p role={money.pricing.status === "verified" ? undefined : "status"}>
          {money.pricing.status === "verified"
            ? `Pricing verified automatically${money.pricing.checkedAt ? ` on ${new Date(money.pricing.checkedAt).toLocaleString()}` : ""}. Checked daily and before paid requests when due; the US$5 cap and low-cost models stay fixed.`
            : "Pricing has not been verified. Paid requests are blocked until verification succeeds."}
        </p>
      )}
      {money && money.remainingMicrousd < money.minimumRequestMicrousd && (
        <p role="status">
          Dollar budget too low for another request. Relay will stop before
          contacting the model.
        </p>
      )}
      {usage.remaining < 3 && (
        <p role="status">
          {usage.remaining === 0
            ? "AI allowance exhausted."
            : "Low allowance: a new answer may need more calls than remain."}{" "}
          Ask your administrator to review the cap.
        </p>
      )}
    </details>
  );
}
