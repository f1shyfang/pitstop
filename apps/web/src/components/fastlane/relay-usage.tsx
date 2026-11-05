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
        if (!controller.signal.aborted)
          setSnapshot((previous) => ({
            userId,
            usage: previous?.userId === userId ? previous.usage : undefined,
            error: true,
          }));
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
  if (snapshot.error && !snapshot.usage)
    return (
      <p className="keyboard-hint" role="status">
        Guido usage unavailable. Your allowance is still enforced.
      </p>
    );
  const usage = snapshot.usage;
  if (!usage) return null;
  const usd = (micros: number) => `US$${(micros / 1_000_000).toFixed(2)}`;
  const money = usage.dollars;
  const pricing = money?.pricing;
  const pricingWarning =
    pricing && (pricing.lastError || pricing.status !== "verified");
  return (
    <div>
      {snapshot.error && (
        <p className="keyboard-hint" role="status">
          Guido usage unavailable. Showing the last known status; your allowance
          is still enforced.
        </p>
      )}
      {pricingWarning && (
        <div
          className="relay-pricing-warning"
          role="status"
          aria-label="Pricing warning"
        >
          <strong>
            {pricing.status === "review_required"
              ? "Pricing changed and needs review."
              : pricing.lastError
                ? "Automatic pricing refresh failed."
                : "Pricing verification unavailable."}
          </strong>
          <p>
            {pricing.status === "verified"
              ? `The previous approval is still valid${pricing.validUntil ? ` until ${new Date(pricing.validUntil).toLocaleString()}` : ""}. Paid requests stop if it expires before verification succeeds.`
              : "Paid requests are paused until pricing is verified. No paid request can bypass this check."}
          </p>
          <p>
            {pricing.status === "review_required"
              ? "An administrator must review the pricing change. Automatic checks cannot approve higher prices or changed billing terms."
              : `Guido retries automatically${pricing.nextCheckAt ? ` after ${new Date(pricing.nextCheckAt).toLocaleString()}` : " when the next check is due"}. This warning clears after successful verification; status updates every minute while Guido is idle.`}
          </p>
          <p>The US$5.00 cap and low-cost models stay fixed.</p>
        </div>
      )}
      <details className="relay-usage">
        <summary aria-live="polite">
          {busy
            ? "Updating usage…"
            : `${money ? `${usd(money.remainingMicrousd)} budget · ` : ""}${usage.remaining} of ${usage.limit} AI calls remaining`}
        </summary>
        <p>
          Shared {usage.workspaceName} allowance · {usage.used} calls used. A
          response can use up to 3 calls. Reusing earlier sources can use up to
          2. This allowance does not reset automatically. Guido stops at the
          cap. Checking usage and reopening saved answers use no AI calls.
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
        {pricing && !pricingWarning && (
          <p>
            {`Pricing verified automatically${pricing.checkedAt ? ` on ${new Date(pricing.checkedAt).toLocaleString()}` : ""}. Checked daily and before paid requests when due; the US$5.00 cap and low-cost models stay fixed.`}
          </p>
        )}
        {money && money.remainingMicrousd < money.minimumRequestMicrousd && (
          <p role="status">
            Dollar budget too low for another request. Guido will stop before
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
    </div>
  );
}
