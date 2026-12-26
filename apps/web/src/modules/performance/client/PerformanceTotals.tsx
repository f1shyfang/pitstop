import type { AnalyticsSummary } from "./api";
export const platforms = [
  "all",
  "meta",
  "youtube",
  "instagram",
  "tiktok",
  "linkedin",
] as const;

export function formatMinorUnits(amount: string, currency: string): string {
  const formatter = new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
  });
  const places = formatter.resolvedOptions().maximumFractionDigits ?? 0;
  const minor = BigInt(amount);
  const scale = BigInt(10) ** BigInt(places);
  const negative = minor < BigInt(0);
  const absolute = negative ? -minor : minor;
  const whole = absolute / scale;
  const fraction =
    places === 0 ? "" : (absolute % scale).toString().padStart(places, "0");
  const grouped = new Intl.NumberFormat(undefined, {
    useGrouping: true,
    maximumFractionDigits: 0,
  }).format(whole);
  let integerWritten = false;
  return formatter
    .formatToParts(negative ? BigInt(-1) : BigInt(1))
    .map((part) => {
      if (part.type === "integer") {
        if (integerWritten) return "";
        integerWritten = true;
        return grouped;
      }
      if (part.type === "group") return "";
      if (part.type === "fraction") return fraction;
      return part.value;
    })
    .join("");
}

const unavailable = new Map([
  ["no_source", "No active source"],
  ["partial_coverage", "Incomplete coverage"],
  ["currency_bucketed", "No verified spend"],
  ["unsupported", "Unavailable from this source"],
  ["incompatible_definitions", "Different metric definitions"],
  ["cumulative_boundary_unavailable", "Missing counter readings"],
  ["overlapping_intervals", "Overlapping measurement periods"],
  ["unknown_component", "Missing observations"],
]);

export function PerformanceTotals({ summary }: { summary: AnalyticsSummary }) {
  const spend = summary.currencyTotals ?? [];
  return (
    <div className="referral-totals">
      {summary.totals.map((item) => {
        if (item.metric === "spend" && spend.length > 0) return null;
        return (
          <div key={item.metric}>
            <h3>{item.metric}</h3>
            <strong>{item.value ?? "—"}</strong>
            <p>
              {item.value !== null
                ? "Verified total"
                : (unavailable.get(item.reason ?? "") ??
                  "Coverage is incomplete")}
            </p>
            {item.value === null && item.knownSubtotal != null && (
              <p>Known subtotal {item.knownSubtotal}</p>
            )}
          </div>
        );
      })}
      {spend.map((item) => {
        const total = item.coverage === "complete" ? item.amountMinor : null;
        return (
          <div key={JSON.stringify([item.currency, item.definitionVersion])}>
            <h3>
              Spend · {item.currency} · {item.definitionVersion}
            </h3>
            <strong>
              {total == null ? "—" : formatMinorUnits(total, item.currency)}
            </strong>
            <p>
              {total != null
                ? "Verified total"
                : item.knownSubtotalMinor != null
                  ? `Known subtotal ${formatMinorUnits(item.knownSubtotalMinor, item.currency)}`
                  : "Coverage is incomplete"}
            </p>
          </div>
        );
      })}
    </div>
  );
}
