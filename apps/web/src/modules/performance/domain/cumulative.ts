export type CumulativeBoundary = Readonly<{
  intervalEnd: Date;
  counterEpoch: string | null;
  value: string | null;
  amountMinor: string | null;
  currency: string | null;
}>;

/** Returns a delta only for exact, same-epoch cumulative counter boundaries. */
export function cumulativeBoundaryDelta(input: {
  metric: string;
  from: Date;
  to: Date;
  baseline: CumulativeBoundary | undefined;
  endpoint: CumulativeBoundary | undefined;
}): {
  value: string | null;
  amountMinor: string | null;
  currency: string | null;
} {
  const { baseline, endpoint } = input;
  if (
    !baseline ||
    !endpoint ||
    baseline.intervalEnd.getTime() !== input.from.getTime() ||
    endpoint.intervalEnd.getTime() !== input.to.getTime() ||
    !baseline.counterEpoch ||
    baseline.counterEpoch !== endpoint.counterEpoch
  )
    return { value: null, amountMinor: null, currency: null };

  const isSpend = input.metric === "spend";
  const startValue = isSpend ? baseline.amountMinor : baseline.value;
  const endValue = isSpend ? endpoint.amountMinor : endpoint.value;
  if (
    startValue === null ||
    endValue === null ||
    (isSpend &&
      (!baseline.currency || baseline.currency !== endpoint.currency)) ||
    !/^-?(?:0|[1-9]\d*)$/u.test(startValue) ||
    !/^-?(?:0|[1-9]\d*)$/u.test(endValue)
  )
    return { value: null, amountMinor: null, currency: null };

  const delta = BigInt(endValue) - BigInt(startValue);
  if (delta < BigInt(0))
    return { value: null, amountMinor: null, currency: null };
  return isSpend
    ? {
        value: null,
        amountMinor: delta.toString(),
        currency: endpoint.currency,
      }
    : { value: delta.toString(), amountMinor: null, currency: null };
}
