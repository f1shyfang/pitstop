export type AttributionTouchpoint = {
  id: string;
  namespaceId: string;
  tokenHash: string;
  clickedAt: Date;
};
export type AttributionWindow = {
  complete: boolean;
  closedThrough: Date;
  purgedGap: boolean;
};
export type AttributionResult =
  | { state: "attributed"; touchpointId: string }
  | { state: "unattributed"; touchpointId: null }
  | { state: "unknown_history"; touchpointId: string | null }
  | { state: "disabled"; touchpointId: null };

/** Once the earliest eligible click could have expired, a fresh no-match is unknown. */
export function clickWindowStillRetained(occurredAt: Date, now: Date): boolean {
  const clickTtl = 8 * 86400000;
  const lookback = 7 * 86400000;
  return now.getTime() < occurredAt.getTime() + clickTtl - lookback;
}

export function isAttributionHistoryComplete(input: {
  from: Date;
  occurredAt: Date;
  segments: readonly {
    intervalStart: Date;
    intervalEnd: Date;
    closedThrough: Date;
    complete: boolean;
    purgedGap: boolean;
  }[];
}): boolean {
  const segments = [...input.segments].sort(
    (a, b) => a.intervalStart.getTime() - b.intervalStart.getTime(),
  );
  let cursor = input.from.getTime();
  const end = input.occurredAt.getTime();
  for (const segment of segments) {
    const start = segment.intervalStart.getTime();
    const intervalEnd = segment.intervalEnd.getTime();
    if (intervalEnd <= cursor) continue;
    if (
      start > cursor ||
      (cursor > input.from.getTime() && start < cursor) ||
      !segment.complete ||
      segment.purgedGap
    )
      return false;
    if (segment.closedThrough.getTime() < end) return false;
    cursor = Math.min(end, intervalEnd);
    if (cursor >= end) return true;
  }
  return false;
}

export function attributeLastClick(input: {
  enabled: boolean;
  occurredAt: Date;
  namespaceId: string;
  tokenHash: string | null;
  touchpoints: readonly AttributionTouchpoint[];
  window: AttributionWindow;
  tokenRetained: boolean;
}): AttributionResult {
  if (!input.enabled) return { state: "disabled", touchpointId: null };
  if (!input.tokenHash || !input.tokenRetained)
    return { state: "unknown_history", touchpointId: null };
  const start = input.occurredAt.getTime() - 7 * 86400000;
  const eligible = input.touchpoints
    .filter(
      (touchpoint) =>
        touchpoint.namespaceId === input.namespaceId &&
        touchpoint.tokenHash === input.tokenHash &&
        touchpoint.clickedAt.getTime() >= start &&
        touchpoint.clickedAt.getTime() <= input.occurredAt.getTime(),
    )
    .sort(
      (a, b) =>
        b.clickedAt.getTime() - a.clickedAt.getTime() ||
        a.id.localeCompare(b.id),
    );
  const candidate = eligible[0];
  if (
    !input.window.complete ||
    input.window.purgedGap ||
    input.window.closedThrough < input.occurredAt
  ) {
    return { state: "unknown_history", touchpointId: candidate?.id ?? null };
  }
  return candidate
    ? { state: "attributed", touchpointId: candidate.id }
    : { state: "unattributed", touchpointId: null };
}

export function learningWinner<
  T extends { impressions: bigint; engagements: bigint },
>(candidates: readonly T[]): T | null {
  const eligible = candidates.filter(
    (candidate) =>
      candidate.impressions >= BigInt("1000") &&
      candidate.engagements >= BigInt("20"),
  );
  if (eligible.length < 2) return null;
  return (
    [...eligible].sort((a, b) => {
      const left = a.engagements * b.impressions;
      const right = b.engagements * a.impressions;
      return left === right ? 0 : left > right ? -1 : 1;
    })[0] ?? null
  );
}
