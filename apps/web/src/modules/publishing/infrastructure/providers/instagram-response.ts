import "server-only";

function usageOpen(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  const fields = ["call_count", "total_cputime", "total_time"].filter(
    (key) => key in data,
  );
  return (
    fields.length > 0 &&
    fields.every(
      (key) =>
        typeof data[key] === "number" &&
        Number.isFinite(data[key]) &&
        Number(data[key]) >= 0 &&
        Number(data[key]) < 100,
    )
  );
}
function headersOpen(response: Response) {
  for (const name of ["x-app-usage", "x-business-use-case-usage"]) {
    const raw = response.headers.get(name);
    if (!raw) continue;
    try {
      const value: unknown = JSON.parse(raw);
      if (name === "x-app-usage") {
        if (!usageOpen(value)) return false;
      } else {
        if (!value || typeof value !== "object" || Array.isArray(value))
          return false;
        const groups = Object.values(value);
        if (
          !groups.length ||
          groups.some(
            (group) =>
              !Array.isArray(group) ||
              !group.length ||
              group.some((item) => !usageOpen(item)),
          )
        )
          return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}
/** Rate data affects only this bounded request plan. It never authorizes an
 * app/use, creates provider capacity or persists third-party business IDs. */
export function assertInstagramResponseAvailable(response: Response) {
  if (response.ok && response.status !== 429 && headersOpen(response)) return;
  try {
    void response.body?.cancel().catch(() => undefined);
  } catch {}
  throw new Error("instagram_provider_response_unavailable");
}
